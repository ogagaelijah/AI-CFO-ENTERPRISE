// mobile/src/screens/RecordSaleScreen.js
// v4.0.2 — M6 Step 4: replica-sourced picker + offline outbox + sale replica upsert.
//          FIX vs v4.0.1:
//           1. Picker refetches on EVERY focus (useFocusEffect), not just on mount.
//              Was: useEffect [] — if you opened Record Sale once, then added an
//              item offline, then came back, the picker still showed the old
//              list and the temp item was missing. Now temp items appear.
//           2. fetchInventory: noCacheOffline now uses the replica just read,
//              not stale `inventory` state (was always one render behind).
//          Preserves v4.0.1: temp -> local_ rewrite, temp forces queue path,
//          optimistic stock decrement, pull -> replica when online,
//          _displayTotal/_displayItems, clientId, packs, decimals,
//          paid/partial/dueDays, readOnly guard.

import React, { useState, useCallback } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ScrollView, Alert, ActivityIndicator, Modal, FlatList, KeyboardAvoidingView, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { useTheme } from '../context/ThemeContext';
import { generateUUID } from '../db/localDB';
import { getDb } from '../db/sqlite';
import { getInventoryFromReplica, pullInventory } from '../db/replicaRepository';

async function upsertSaleReplica(sale) {
  if (!sale || sale.id == null) return;
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO sales_history
       (id, client_id, business_id, customer_name, customer_id, customer_type,
        item_name, items, quantity, unit_price, total_price, unit_cost, cogs,
        gross_profit, margin_percentage, amount_paid, balance_remaining,
        payment_status, sale_date, invoice_no, notes, base_qty, sold_unit,
        unit_multiplier, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       customer_name = excluded.customer_name,
       items = excluded.items,
       total_price = excluded.total_price,
       cogs = excluded.cogs,
       gross_profit = excluded.gross_profit,
       amount_paid = excluded.amount_paid,
       balance_remaining = excluded.balance_remaining,
       payment_status = excluded.payment_status,
       sale_date = excluded.sale_date,
       notes = excluded.notes,
       updated_at = excluded.updated_at`,
    [
      sale.id,
      sale.client_id ?? sale.clientId ?? null,
      sale.business_id ?? null,
      sale.customer_name ?? null,
      sale.customer_id ?? null,
      sale.customer_type ?? 'CUSTOMER',
      sale.item_name ?? '',
      typeof sale.items === 'string' ? sale.items : JSON.stringify(sale.items || []),
      Number(sale.quantity) || 0,
      Number(sale.unit_price) || 0,
      Number(sale.total_price) || 0,
      Number(sale.unit_cost) || 0,
      Number(sale.cogs) || 0,
      Number(sale.gross_profit) || 0,
      Number(sale.margin_percentage) || 0,
      Number(sale.amount_paid) || 0,
      Number(sale.balance_remaining) || 0,
      sale.payment_status ?? 'UNPAID',
      sale.sale_date ?? null,
      sale.invoice_no ?? null,
      sale.notes ?? null,
      Number(sale.base_qty) || 0,
      sale.sold_unit ?? 'Piece',
      Number(sale.unit_multiplier) || 1,
      sale.updated_at ?? new Date().toISOString(),
    ]
  );
}

function saleInventoryRef(invRow) {
  if (!invRow) return null;
  const idNum = Number(invRow.id);
  if (Number.isFinite(idNum) && idNum > 0) return idNum;
  const cid = invRow.client_id || invRow.clientId || null;
  if (cid) return `local_${cid}`;
  return null;
}

function resolveMultiplier(invRow, soldUnit) {
  const baseUnit = invRow?.base_unit || 'Piece';
  if (!soldUnit || soldUnit === baseUnit) return 1;
  const pack = (invRow?.packs || []).find(p => (p.pack_name || p.packName) === soldUnit);
  return Number(pack?.multiplier) || 1;
}

async function applyReplicaSaleDelta(saleItems, inventoryRows) {
  const db = await getDb();
  for (const it of saleItems) {
    const ref = it.inventoryId;
    if (ref == null) continue;
    let row = null;
    if (typeof ref === 'number' || /^-?\d+$/.test(String(ref))) {
      row = inventoryRows.find(r => String(r.id) === String(ref));
    } else if (typeof ref === 'string' && ref.startsWith('local_')) {
      const cid = ref.slice(6);
      row = inventoryRows.find(r => String(r.client_id || r.clientId || '') === cid);
    }
    if (!row) continue;
    const mult = resolveMultiplier(row, it.soldUnit || 'Piece');
    const baseQty = (Number(it.quantity) || 0) * mult;
    const newQty = Math.max(0, (Number(row.quantity) || 0) - baseQty);
    await db.runAsync(
      `UPDATE inventory SET quantity = ?, updated_at = ?, synced = 0 WHERE id = ?`,
      [newQty, new Date().toISOString(), row.id]
    );
  }
}

export const RecordSaleScreen = ({ navigation }) => {
  const { user, isReadOnly } = useAuth();
  const { addSaleToQueue, isOnline } = useOffline();
  const { theme } = useTheme();
  const [inventory, setInventory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [usingCache, setUsingCache] = useState(false);
  const [noCacheOffline, setNoCacheOffline] = useState(false);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');

  const [paymentStatus, setPaymentStatus] = useState('PAID');
  const [amountPaid, setAmountPaid] = useState('');
  const [dueDays, setDueDays] = useState(3);
  const [items, setItems] = useState([{ name: '', quantity: '', price: '', soldUnit: 'Piece', inventoryId: null }]);

  const [showItemModal, setShowItemModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeItemIndex, setActiveItemIndex] = useState(null);

  const fetchInventory = useCallback(async () => {
    try {
      if (isOnline) {
        try { await pullInventory(); } catch (e) { console.log('[RecordSale] pull failed, using replica:', e.message); }
      }
      const replica = await getInventoryFromReplica();
      if (Array.isArray(replica) && replica.length > 0) {
        setInventory(replica);
        setUsingCache(true);
        // ★ v4.0.2: use replica just read, not stale inventory state.
        setNoCacheOffline(false);
      } else {
        setInventory([]);
        setNoCacheOffline(!isOnline);
      }
    } catch (e) {
      console.log('[RecordSale] replica read failed:', e.message);
      setNoCacheOffline(!isOnline);
    } finally {
      setLoading(false);
    }
  }, [isOnline]);

  // ★ v4.0.2 FIX: refetch on every focus — temp items added offline since last
  // visit now appear in the picker. Was useEffect [] (mount only).
  useFocusEffect(
    useCallback(() => {
      if (!isReadOnly) {
        fetchInventory();
      } else {
        setLoading(false);
      }
    }, [isReadOnly, fetchInventory])
  );

  const findMatchedItem = (typedName) => {
    if (!typedName) return null;
    const cleanTyped = typedName.trim().toLowerCase();
    return inventory.find(i => i.item_name?.trim().toLowerCase() === cleanTyped);
  };

  const handleItemChange = (index, field, value) => {
    const newItems = [...items];
    newItems[index][field] = value;
    if (field === 'name') {
      const matchedItem = findMatchedItem(value);
      if (matchedItem) {
        const baseUnit = matchedItem.base_unit || 'Piece';
        newItems[index].inventoryId = saleInventoryRef(matchedItem);
        newItems[index].price = String(matchedItem.selling_price || '');
        newItems[index].soldUnit = baseUnit;
      } else {
        newItems[index].inventoryId = null;
        newItems[index].soldUnit = 'Piece';
      }
    }
    setItems(newItems);
  };

  const handlePackSelect = (index, unitName, packPrice) => {
    const newItems = [...items];
    const matchedItem = findMatchedItem(newItems[index].name);
    const baseUnit = matchedItem?.base_unit || 'Piece';
    newItems[index].soldUnit = unitName;
    if (unitName === baseUnit) {
      newItems[index].price = String(matchedItem?.selling_price || '');
    } else {
      newItems[index].price = String(packPrice || '');
    }
    setItems(newItems);
  };

  const addItem = () => setItems([...items, { name: '', quantity: '', price: '', soldUnit: 'Piece', inventoryId: null }]);
  const removeItem = (index) => items.length > 1 && setItems(items.filter((_, i) => i !== index));

  const getEffectivePrice = (item) => {
    const p = parseFloat(item.price);
    if (!isNaN(p)) return p;
    const matched = findMatchedItem(item.name);
    if (!matched) return 0;
    const baseUnit = matched.base_unit || 'Piece';
    if (item.soldUnit && item.soldUnit !== baseUnit) {
      const pack = (matched.packs || []).find(x => x.pack_name === item.soldUnit);
      if (pack) return Number(pack.selling_price) || 0;
    }
    return Number(matched.selling_price) || 0;
  };
  const calculateTotal = () => items.reduce((sum, item) => sum + ((parseFloat(item.quantity) || 0) * getEffectivePrice(item)), 0);

  const openItemSelector = (index) => {
    setActiveItemIndex(index);
    setSearchQuery('');
    setShowItemModal(true);
  };

  const handleSelectItem = (selectedInventoryItem) => {
    if (activeItemIndex === null) return;
    const baseUnit = selectedInventoryItem.base_unit || 'Piece';
    const newItems = [...items];
    newItems[activeItemIndex].name = selectedInventoryItem.item_name;
    newItems[activeItemIndex].inventoryId = saleInventoryRef(selectedInventoryItem);
    newItems[activeItemIndex].price = String(selectedInventoryItem.selling_price || '');
    newItems[activeItemIndex].soldUnit = baseUnit;
    setItems(newItems);
    setShowItemModal(false);
    setActiveItemIndex(null);
  };

  const filteredInventory = inventory.filter(item =>
    item.item_name?.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleSubmit = async () => {
    if (isReadOnly) return Alert.alert('Expired', 'Your subscription has expired.');
    if (!customerName.trim()) return Alert.alert('Error', 'Customer name is required');
    const validItems = items.filter(i => i.name.trim() && parseFloat(i.quantity) > 0);
    if (validItems.length === 0) return Alert.alert('Error', 'Add at least one valid item');
    const total = calculateTotal();
    const paid = paymentStatus === 'PAID' ? total : (parseFloat(amountPaid) || 0);
    if (paymentStatus === 'PARTIAL' && (paid <= 0 || paid >= total)) {
      return Alert.alert('Error', 'For partial payment, amount paid must be greater than 0 and less than the total.');
    }

    try {
      setLoading(true);
      const clientId = generateUUID();
      const saleItems = validItems.map(i => ({
        name: i.name.trim(),
        quantity: parseFloat(i.quantity) || 1,
        sellingPrice: (i.price === '' || i.price === null || i.price === undefined)
          ? null
          : parseFloat(i.price),
        inventoryId: i.inventoryId || null,
        soldUnit: i.soldUnit || 'Piece',
      }));
      const payload = {
        clientId,
        _displayTotal: total,
        _displayItems: validItems.map(i => ({
          name: i.name.trim(),
          quantity: parseFloat(i.quantity) || 1,
          sellingPrice: getEffectivePrice(i),
          soldUnit: i.soldUnit || 'Piece',
        })),
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || null,
        paymentStatus,
        amountPaid: paid,
        dueDays: (paymentStatus === 'UNPAID' || paymentStatus === 'PARTIAL') ? dueDays : null,
        items: saleItems,
      };

      const hasTempItem = saleItems.some(it => typeof it.inventoryId === 'string' && it.inventoryId.startsWith('local_'));

      if (!isOnline || hasTempItem) {
        await addSaleToQueue(payload);
        await applyReplicaSaleDelta(saleItems, inventory);
        Alert.alert('Saved Offline', hasTempItem && isOnline
          ? 'Sale saved. It will apply after the new item syncs.'
          : 'No network. Sale saved and will sync when you are back online.');
        navigation.navigate('Main', { screen: 'History' });
        return;
      }

      try {
        const res = await api.post('/sales', payload);
        if (res.data?.success) {
          const savedSale = res.data?.data?.sale;
          if (savedSale && savedSale.id != null) {
            try { await upsertSaleReplica(savedSale); } catch (e) { console.log('[RecordSale] replica upsert failed:', e.message); }
          }
          try { await pullInventory(); } catch { await applyReplicaSaleDelta(saleItems, inventory); }
          Alert.alert('Success', 'Sale recorded successfully!');
          navigation.navigate('Main', { screen: 'History' });
        }
      } catch (networkError) {
        if (!networkError.response) {
          await addSaleToQueue(payload);
          await applyReplicaSaleDelta(saleItems, inventory);
          Alert.alert('Saved Offline', 'No network. Sale saved and will sync when you are back online.');
          navigation.navigate('Main', { screen: 'History' });
          return;
        }
        throw networkError;
      }

      setCustomerName('');
      setCustomerPhone('');
      setItems([{ name: '', quantity: '', price: '', soldUnit: 'Piece', inventoryId: null }]);
      setAmountPaid('');
      setPaymentStatus('PAID');
    } catch (error) {
      Alert.alert('Error', error.response?.data?.message || 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  if (loading && inventory.length === 0 && !isReadOnly) {
    return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator size="large" color={theme.primary} /></View>;
  }

  if (isReadOnly) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background, padding: 24 }]}>
        <View style={{ backgroundColor: theme.cardBg, padding: 24, borderRadius: 20, alignItems: 'center', borderWidth: 1, borderColor: theme.border, width: '100%' }}>
          <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: theme.warning + '20', justifyContent: 'center', alignItems: 'center', marginBottom: 16 }}>
            <Ionicons name="lock-closed" size={32} color={theme.warning} />
          </View>
          <Text style={{ fontSize: 20, fontWeight: 'bold', color: theme.text, textAlign: 'center', marginBottom: 8 }}>
            Subscription Expired
          </Text>
          <Text style={{ fontSize: 14, color: theme.textMuted, textAlign: 'center', marginBottom: 24, lineHeight: 20 }}>
            You cannot record new sales while your account is in read-only mode. Please renew your plan to continue.
          </Text>
          <TouchableOpacity
            style={{ backgroundColor: theme.primary, paddingVertical: 14, borderRadius: 12, width: '100%', alignItems: 'center' }}
            onPress={() => navigation.navigate('Profile')}
          >
            <Text style={{ color: '#fff', fontSize: 16, fontWeight: 'bold' }}>Renew Subscription</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const totalAmount = calculateTotal();
  const balanceRemaining = totalAmount - (parseFloat(amountPaid) || 0);

  return (
    <ScrollView style={[styles.container, { backgroundColor: theme.background }]} keyboardShouldPersistTaps="handled">
      {!isOnline && !noCacheOffline && (
        <View style={{ backgroundColor: theme.warning + '20', borderColor: theme.warning, borderWidth: 1, padding: 10, borderRadius: 10, marginTop: 8, marginBottom: 4 }}>
          <Text style={{ color: theme.warning, fontSize: 13, fontWeight: '600', textAlign: 'center' }}>
            Offline — using local inventory{usingCache ? ' (from replica)' : ''}. Sale will auto-sync.
          </Text>
        </View>
      )}
      {noCacheOffline && (
        <View style={{ backgroundColor: theme.danger + '20', borderColor: theme.danger, borderWidth: 1, padding: 10, borderRadius: 10, marginTop: 8, marginBottom: 4 }}>
          <Text style={{ color: theme.danger, fontSize: 13, fontWeight: '600', textAlign: 'center' }}>
            Offline — no local inventory. You can still type items manually. Go online once to sync inventory.
          </Text>
        </View>
      )}

      <Text style={[styles.sectionTitle, { color: theme.text }]}>Customer Details</Text>
      <TextInput style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]} placeholder="Customer Name *" placeholderTextColor={theme.textMuted} value={customerName} onChangeText={setCustomerName} />

      <TextInput
        style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
        placeholder="Phone Number (Optional)"
        placeholderTextColor={theme.textMuted}
        keyboardType="phone-pad"
        value={customerPhone}
        onChangeText={setCustomerPhone}
      />

      <View style={styles.statusRow}>
        {['PAID', 'PARTIAL', 'UNPAID'].map(status => (
          <TouchableOpacity key={status} style={[styles.statusBtn, { backgroundColor: theme.cardBg, borderColor: theme.border }, paymentStatus === status && { backgroundColor: theme.primary, borderColor: theme.primary }]} onPress={() => setPaymentStatus(status)}>
            <Text style={[{ fontSize: 12, fontWeight: '600', color: theme.textMuted }, paymentStatus === status && { color: '#fff' }]}>{status}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {(paymentStatus === 'UNPAID' || paymentStatus === 'PARTIAL') && (
        <View style={{ marginBottom: 16 }}>
          <Text style={{ fontSize: 14, fontWeight: '600', color: theme.text, marginBottom: 8 }}>When is this payment due?</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {[3, 7, 14, 30].map(days => (
              <TouchableOpacity
                key={days}
                onPress={() => setDueDays(days)}
                style={[{ flex: 1, padding: 12, borderRadius: 8, borderWidth: 1, alignItems: 'center', backgroundColor: theme.cardBg, borderColor: theme.border }, dueDays === days && { backgroundColor: theme.warning, borderColor: theme.warning }]}
              >
                <Text style={[{ fontSize: 14, fontWeight: 'bold', color: theme.text }, dueDays === days && { color: '#fff' }]}>{days} Days</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      )}

      <Text style={[styles.sectionTitle, { color: theme.text }]}>Items</Text>
      {items.map((item, index) => {
        const matchedItem = findMatchedItem(item.name);
        const baseUnit = matchedItem?.base_unit || 'Piece';
        return (
          <View key={index} style={[styles.itemCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
            <TouchableOpacity
              style={[styles.input, { backgroundColor: theme.inputBg, borderColor: theme.border, justifyContent: 'center' }]}
              onPress={() => openItemSelector(index)}
            >
              <Text style={{ color: item.name ? theme.text : theme.textMuted }}>
                {item.name || "Select Item..."}
              </Text>
            </TouchableOpacity>

            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={[{ fontSize: 12, color: theme.textMuted, marginBottom: 4 }]}>Qty</Text>
                <TextInput style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]} placeholder="0" placeholderTextColor={theme.textMuted} keyboardType="decimal-pad" value={item.quantity} onChangeText={(val) => handleItemChange(index, 'quantity', val)} />
              </View>
              <View style={{ flex: 1, marginLeft: 8 }}>
                <Text style={[{ fontSize: 12, color: theme.textMuted, marginBottom: 4 }]}>Price (₦)</Text>
                <TextInput style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]} placeholder="0.00" placeholderTextColor={theme.textMuted} keyboardType="decimal-pad" value={item.price} onChangeText={(val) => handleItemChange(index, 'price', val)} />
              </View>
            </View>

            {matchedItem && (
              <View style={styles.packRow}>
                <Text style={{ fontSize: 12, width: '100%', marginBottom: 6, color: theme.textMuted, fontWeight: '600' }}>Sell by:</Text>
                <TouchableOpacity
                  style={[styles.packBtn, { backgroundColor: theme.background, borderColor: theme.border }, item.soldUnit === baseUnit && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                  onPress={() => handlePackSelect(index, baseUnit, matchedItem.selling_price)}
                >
                  <Text style={[{ fontSize: 12, color: theme.text, fontWeight: '500' }, item.soldUnit === baseUnit && { color: '#fff' }]}>
                    1 {baseUnit} — ₦{Number(matchedItem.selling_price || 0).toLocaleString()}
                  </Text>
                </TouchableOpacity>
                {(matchedItem.packs || []).map(p => (
                  <TouchableOpacity
                    key={p.id || p.pack_name}
                    style={[styles.packBtn, { backgroundColor: theme.background, borderColor: theme.border }, item.soldUnit === p.pack_name && { backgroundColor: '#2563EB', borderColor: '#2563EB' }]}
                    onPress={() => handlePackSelect(index, p.pack_name, p.selling_price)}
                  >
                    <Text style={[{ fontSize: 12, color: theme.text, fontWeight: '500' }, item.soldUnit === p.pack_name && { color: '#fff' }]}>
                      {p.pack_name} ({p.multiplier} {baseUnit}) — ₦{Number(p.selling_price || 0).toLocaleString()}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            {items.length > 1 && (
              <TouchableOpacity onPress={() => removeItem(index)} style={styles.removeBtn}>
                <Ionicons name="trash" size={16} color={theme.danger} />
                <Text style={{ color: theme.danger, fontSize: 12 }}>Remove Item</Text>
              </TouchableOpacity>
            )}
          </View>
        );
      })}

      <TouchableOpacity style={styles.addBtn} onPress={addItem}>
        <Ionicons name="add-circle" size={20} color={theme.primary} />
        <Text style={{ color: theme.primary, fontWeight: '600' }}>Add Another Item</Text>
      </TouchableOpacity>

      <View style={[styles.totalCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
        <Text style={{ fontSize: 16, color: theme.textMuted }}>Total Amount</Text>
        <Text style={{ fontSize: 24, fontWeight: 'bold', color: theme.text }}>₦{totalAmount.toLocaleString()}</Text>
      </View>

      {paymentStatus === 'PARTIAL' && (
        <View style={[styles.partialCard, { backgroundColor: theme.isDark ? '#451a03' : '#FFF9E5', borderColor: theme.warning }]}>
          <Text style={[{ fontSize: 14, fontWeight: '600', color: theme.warning, marginBottom: 8 }]}>How much are they paying?</Text>
          <TextInput style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]} placeholder="Enter Amount Paid (₦) *" placeholderTextColor={theme.textMuted} keyboardType="decimal-pad" value={amountPaid} onChangeText={setAmountPaid} />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
            <Text style={{ color: theme.textMuted }}>Balance Remaining:</Text>
            <Text style={{ color: theme.danger, fontWeight: 'bold' }}>₦{Math.max(0, balanceRemaining).toLocaleString()}</Text>
          </View>
        </View>
      )}

      <TouchableOpacity style={[styles.submitBtn, { backgroundColor: theme.success }]} onPress={handleSubmit} disabled={loading}>
        <Text style={{ color: '#fff', fontSize: 18, fontWeight: 'bold' }}>{loading ? 'Recording...' : 'Record Sale'}</Text>
      </TouchableOpacity>
      <View style={{ height: 40 }} />

      <Modal visible={showItemModal} animationType="slide" transparent={true}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
            <View style={{ backgroundColor: theme.cardBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, height: '80%', padding: 20, paddingBottom: 60 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <Text style={{ fontSize: 20, fontWeight: 'bold', color: theme.text }}>Select Item</Text>
                <TouchableOpacity onPress={() => setShowItemModal(false)}>
                  <Ionicons name="close" size={24} color={theme.textMuted} />
                </TouchableOpacity>
              </View>
              <TextInput
                style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
                placeholder="Search inventory..."
                placeholderTextColor={theme.textMuted}
                value={searchQuery}
                onChangeText={setSearchQuery}
                autoFocus={true}
              />
              <FlatList
                data={filteredInventory}
                keyExtractor={(item) => String(item.id)}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingBottom: 40 }}
                ListEmptyComponent={
                  <Text style={{ textAlign: 'center', marginTop: 20, color: theme.textMuted }}>
                    {noCacheOffline ? 'No local inventory — type item name manually.' : 'No items found.'}
                  </Text>
                }
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={{ paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: theme.border, flexDirection: 'row', justifyContent: 'space-between' }}
                    onPress={() => handleSelectItem(item)}
                  >
                    <View>
                      <Text style={{ fontSize: 16, fontWeight: '600', color: theme.text }}>{item.item_name}</Text>
                      <Text style={{ fontSize: 12, color: theme.textMuted }}>{item.quantity} {item.base_unit || 'Pieces'} in stock{item.id < 0 ? ' · pending' : ''}</Text>
                    </View>
                    <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.primary }}>₦{Number(item.selling_price).toLocaleString()}</Text>
                  </TouchableOpacity>
                )}
              />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  sectionTitle: { fontSize: 18, fontWeight: 'bold', marginTop: 16, marginBottom: 8 },
  input: { padding: 12, borderRadius: 8, borderWidth: 1, marginBottom: 8 },
  statusRow: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  statusBtn: { flex: 1, padding: 10, borderRadius: 8, borderWidth: 1, alignItems: 'center' },
  itemCard: { padding: 12, borderRadius: 12, marginBottom: 12, borderWidth: 1, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2 },
  row: { flexDirection: 'row', marginTop: 8 },
  packRow: { flexDirection: 'row', gap: 6, marginTop: 10, flexWrap: 'wrap' },
  packBtn: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, marginBottom: 6 },
  removeBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8 },
  addBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 12, marginBottom: 16 },
  totalCard: { padding: 16, borderRadius: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, borderWidth: 1 },
  submitBtn: { padding: 16, borderRadius: 12, alignItems: 'center' },
  partialCard: { padding: 16, borderRadius: 12, marginBottom: 16, borderWidth: 1 },
});