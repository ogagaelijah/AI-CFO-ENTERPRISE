// mobile/src/screens/AdjustStockScreen.js
// v4.0.4 — M6: offline outbox + replica for ADJUST.
//          FIX vs v4.0.3: online SET is now exact.
//          v4.0.3 computed adjustment = target - replicaQty (fresh at screen open
//          but can go stale while the user fills the 2-step form). Now, right
//          before the online PATCH, re-fetch the item's current quantity and
//          recompute adjustment = target - freshQty. Falls back to the replica
//          delta if the GET fails.
//          Preserves v4.0.3: queued SET sends { targetQty, adjustType:'set' } (syncService
//          v2.1.4 re-fetches fresh qty at sync time), ADD/REMOVE absolute delta,
//          temp always queues, fetchDetail temp reads replica, upsert deletes temp row,
//          pull -> replica picker, 2-step confirm.

import React, { useState, useEffect, useMemo } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ScrollView, Alert, ActivityIndicator, Platform, KeyboardAvoidingView, Modal, FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import api from '../services/api';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { getDb } from '../db/sqlite';
import { getInventoryFromReplica, pullInventory } from '../db/replicaRepository';

function itemOrigin(item) {
  const idNum = Number(item?.id);
  if (Number.isFinite(idNum) && idNum > 0) {
    return { serverId: idNum, localId: null, isTemp: false };
  }
  const cid = item?.client_id || item?.clientId || null;
  return { serverId: null, localId: cid ? `local_${cid}` : null, isTemp: true };
}

async function applyReplicaQuantityDelta(itemId, newQuantity) {
  const db = await getDb();
  await db.runAsync(
    `UPDATE inventory SET quantity = ?, updated_at = ?, synced = 0 WHERE id = ?`,
    [Number(newQuantity) || 0, new Date().toISOString(), itemId]
  );
}

async function upsertReplicaFromServer(saved) {
  if (!saved || saved.id == null) return;
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO inventory
       (id, business_id, item_name, base_unit, quantity, cost_price,
        selling_price, reorder_level, packs, client_id, updated_at, deleted_at, synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)
     ON CONFLICT(id) DO UPDATE SET
       business_id = excluded.business_id,
       item_name = excluded.item_name,
       base_unit = excluded.base_unit,
       quantity = excluded.quantity,
       cost_price = excluded.cost_price,
       selling_price = excluded.selling_price,
       reorder_level = excluded.reorder_level,
       packs = excluded.packs,
       client_id = excluded.client_id,
       updated_at = excluded.updated_at,
       deleted_at = NULL,
       synced = 1`,
    [
      saved.id,
      saved.business_id ?? null,
      saved.item_name ?? '',
      saved.base_unit ?? 'Piece',
      Number(saved.quantity) || 0,
      Number(saved.cost_price) || 0,
      Number(saved.selling_price) || 0,
      Number(saved.reorder_level ?? 5) || 0,
      JSON.stringify(saved.packs || []),
      saved.client_id ?? saved.clientId ?? null,
      saved.updated_at ?? new Date().toISOString(),
    ]
  );
  const cid = saved.client_id ?? saved.clientId ?? null;
  if (cid) {
    await db.runAsync('DELETE FROM inventory WHERE id < 0 AND client_id = ?', [cid]);
  }
}

export const AdjustStockScreen = ({ navigation, route }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { addInventoryToQueue, isOnline } = useOffline();
  const canEdit = user?.role !== 'CASHIER';
  const preselected = route.params?.item || null;

  const [items, setItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(!preselected);
  const [selectedId, setSelectedId] = useState(preselected?.id || '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [detailItem, setDetailItem] = useState(null);

  const [adjustType, setAdjustType] = useState('add');
  const [quantity, setQuantity] = useState('');
  const [soldUnit, setSoldUnit] = useState(preselected?.base_unit || 'Piece');
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (preselected) {
      setDetailItem(preselected);
      if (!preselected.packs || preselected.packs.length === 0) {
        fetchDetail(preselected.id);
      }
      return;
    }
    fetchInventory();
  }, []);

  const fetchDetail = async (id) => {
    if (Number(id) < 0) {
      try {
        const list = await getInventoryFromReplica();
        const row = list.find(i => String(i.id) === String(id));
        if (row) setDetailItem(row);
      } catch (e) {
        console.error('Adjust detail replica read error:', e.message);
      }
      return;
    }
    try {
      if (!isOnline) {
        const list = await getInventoryFromReplica();
        const row = list.find(i => String(i.id) === String(id));
        if (row) setDetailItem(row);
        return;
      }
      const res = await api.get(`/inventory/${id}`);
      const data = res.data?.data || res.data;
      if (data) setDetailItem(data);
    } catch (e) {
      console.error('Adjust detail fetch error:', e);
      try {
        const list = await getInventoryFromReplica();
        const row = list.find(i => String(i.id) === String(id));
        if (row) setDetailItem(row);
      } catch { /* ignore */ }
    }
  };

  const fetchInventory = async () => {
    try {
      if (isOnline) {
        try { await pullInventory(); } catch (e) { console.log('[Adjust] pull failed, using replica:', e.message); }
      }
      const replica = await getInventoryFromReplica();
      setItems(replica);
    } catch (e) {
      console.error(e);
      try {
        const replica = await getInventoryFromReplica();
        setItems(replica);
      } catch {
        Alert.alert('Error', 'Failed to load inventory');
      }
    } finally {
      setLoadingItems(false);
    }
  };

  const selectedItem = useMemo(() => {
    if (detailItem && String(detailItem.id) === String(selectedId)) return detailItem;
    if (preselected && String(preselected.id) === String(selectedId)) return preselected;
    return items.find(i => String(i.id) === String(selectedId));
  }, [items, selectedId, preselected, detailItem]);

  const baseUnit = selectedItem?.base_unit || 'Piece';
  const currentQty = Number(selectedItem?.quantity) || 0;

  const unitOptions = useMemo(() => {
    if (!selectedItem) return [];
    return [
      { name: baseUnit, label: `1 ${baseUnit} (Base)`, multiplier: 1 },
      ...(selectedItem.packs || []).map(p => ({
        name: p.pack_name || p.packName,
        label: `${p.pack_name || p.packName} (${p.multiplier} ${baseUnit})`,
        multiplier: Number(p.multiplier) || 1,
      })),
    ];
  }, [selectedItem, baseUnit]);

  const selectedMultiplier = unitOptions.find(o => o.name === soldUnit)?.multiplier || 1;

  const getBaseQty = () => {
    const qty = Math.abs(parseFloat(quantity)) || 0;
    if (adjustType === 'set') return qty;
    return qty * selectedMultiplier;
  };

  const getNewQuantity = () => {
    const qty = Math.abs(parseFloat(quantity)) || 0;
    if (adjustType === 'add') return currentQty + qty * selectedMultiplier;
    if (adjustType === 'remove') return currentQty - qty * selectedMultiplier;
    return qty;
  };

  const newQuantity = getNewQuantity();

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(i => String(i.item_name || '').toLowerCase().includes(q));
  }, [items, searchQuery]);

  const handleSelectItem = (item) => {
    setSelectedId(item.id);
    setDetailItem(item);
    setSoldUnit(item.base_unit || 'Piece');
    setQuantity('');
    setAdjustType('add');
    setStep(1);
    setSearchQuery('');
    setPickerOpen(false);
    if (!item.packs || item.packs.length === 0) fetchDetail(item.id);
  };

  const handleNext = () => {
    const qty = parseFloat(quantity);
    if (!quantity || !Number.isFinite(qty) || qty <= 0) return Alert.alert('Error', 'Quantity must be greater than 0');
    if (adjustType === 'set' && soldUnit !== baseUnit) return Alert.alert('Error', '"Set Exact" only works with the Base Unit. Use Add/Remove for packs.');
    if (adjustType === 'remove') {
      const baseToRemove = qty * selectedMultiplier;
      if (baseToRemove > currentQty) return Alert.alert('Error', `Cannot remove ${qty} ${soldUnit} (= ${baseToRemove} ${baseUnit}). Only ${currentQty} ${baseUnit} available.`);
    }
    setStep(2);
  };

  const handleSubmit = async () => {
    if (!canEdit) return Alert.alert('Access Denied', 'Cashiers cannot modify inventory.');
    if (!selectedId) return Alert.alert('Error', 'Please select a product to adjust');
    const qty = Math.abs(parseFloat(quantity));
    let adjustment = 0;
    if (adjustType === 'add') adjustment = qty;
    else if (adjustType === 'remove') adjustment = -qty;
    else if (adjustType === 'set') {
      if (soldUnit !== baseUnit) return Alert.alert('Error', '"Set Exact" only works with the Base Unit.');
      adjustment = qty - currentQty;
    }

    const onlinePayload = {
      adjustment,
      soldUnit,
      reason: `Manual adjustment: ${adjustType} ${qty} ${soldUnit}`,
    };
    const queuedPayload = adjustType === 'set'
      ? {
          adjustment: 0,
          targetQty: qty,
          adjustType: 'set',
          soldUnit,
          reason: `Manual adjustment: set ${qty} ${soldUnit}`,
        }
      : onlinePayload;

    const { serverId, localId, isTemp } = itemOrigin(selectedItem);

    setLoading(true);
    try {
      if (!isOnline || isTemp) {
        await addInventoryToQueue(queuedPayload, { op: 'ADJUST', serverId, localId });
        await applyReplicaQuantityDelta(selectedItem.id, newQuantity);
        Alert.alert('Saved Offline', isTemp
          ? 'Adjustment saved. It will apply after the item syncs.'
          : 'Adjustment saved and will sync when you are back online.');
        navigation.goBack();
        return;
      }

      try {
        // ★ v4.0.4 FIX: online SET is exact — re-fetch fresh qty and recompute delta.
        if (adjustType === 'set') {
          try {
            const freshRes = await api.get(`/inventory/${selectedId}`);
            const freshQty = Number(freshRes?.data?.data?.quantity) || 0;
            onlinePayload.adjustment = qty - freshQty;
          } catch (e) {
            console.log('[Adjust] fresh qty fetch failed, using replica qty:', e.message);
          }
        }
        await api.patch(`/inventory/${selectedId}/stock`, onlinePayload);
        try {
          const res = await api.get(`/inventory/${selectedId}`);
          const saved = res?.data?.data;
          if (saved?.id != null) await upsertReplicaFromServer(saved);
          else await applyReplicaQuantityDelta(selectedItem.id, newQuantity);
        } catch {
          await applyReplicaQuantityDelta(selectedItem.id, newQuantity);
        }
        Alert.alert('Success', 'Stock adjusted successfully');
        navigation.goBack();
      } catch (networkError) {
        if (!networkError.response) {
          await addInventoryToQueue(queuedPayload, { op: 'ADJUST', serverId, localId });
          await applyReplicaQuantityDelta(selectedItem.id, newQuantity);
          Alert.alert('Saved Offline', 'No network. Adjustment saved and will sync when online.');
          navigation.goBack();
          return;
        }
        throw networkError;
      }
    } catch (error) {
      console.error(error);
      Alert.alert('Error', error.response?.data?.message || 'Failed to adjust');
    } finally {
      setLoading(false);
    }
  };

  if (!canEdit) {
    return <View style={[styles.center, { backgroundColor: theme.background, padding: 24 }]}><Text style={{ color: theme.text }}>Cashiers cannot modify inventory.</Text></View>;
  }

  if (loadingItems) {
    return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator size="large" color={theme.primary} /></View>;
  }

  if (!selectedItem) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.background, padding: 20 }}>
        <View style={styles.header}>
          <Text style={[styles.title, { color: theme.text }]}>Adjust Stock</Text>
          <TouchableOpacity onPress={() => navigation.goBack()}><Ionicons name="close" size={28} color={theme.text} /></TouchableOpacity>
        </View>
        <Text style={[styles.label, { color: theme.text }]}>Select Product *</Text>
        <TouchableOpacity
          style={[styles.input, { backgroundColor: theme.inputBg, borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}
          onPress={() => setPickerOpen(true)}
        >
          <Text style={{ color: theme.textMuted }}>Select product...</Text>
          <Ionicons name="chevron-down" size={18} color={theme.textMuted} />
        </TouchableOpacity>
        <ProductPicker
          visible={pickerOpen}
          onClose={() => { setPickerOpen(false); setSearchQuery(''); }}
          items={filteredItems}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onSelect={handleSelectItem}
          theme={theme}
        />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView style={[styles.container, { backgroundColor: theme.background }]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 80 }}>
        <View style={styles.header}>
          <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
            {step === 1 ? `Adjust Stock: ${selectedItem.item_name}` : 'Confirm Adjustment'}
          </Text>
          <TouchableOpacity onPress={() => navigation.goBack()}><Ionicons name="close" size={28} color={theme.text} /></TouchableOpacity>
        </View>

        {step === 1 && (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 13, color: theme.textMuted }}>
                Current Quantity: <Text style={{ fontWeight: 'bold', color: theme.text }}>{currentQty} {baseUnit}</Text>
              </Text>
              {!preselected && (
                <TouchableOpacity onPress={() => setPickerOpen(true)}>
                  <Text style={{ fontSize: 13, color: theme.primary, fontWeight: '600' }}>Change Product</Text>
                </TouchableOpacity>
              )}
            </View>

            <Text style={[styles.label, { color: theme.text }]}>Adjustment Type</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 8 }}>
              {['add', 'remove', 'set'].map(type => (
                <TouchableOpacity
                  key={type}
                  onPress={() => setAdjustType(type)}
                  style={[
                    styles.typeBtn,
                    { backgroundColor: theme.inputBg, borderColor: theme.border },
                    adjustType === type && { backgroundColor: theme.primary, borderColor: theme.primary },
                  ]}
                >
                  <Text style={{ fontSize: 13, color: adjustType === type ? '#fff' : theme.text, fontWeight: '600' }}>
                    {type === 'add' ? 'Add' : type === 'remove' ? 'Remove' : 'Set Exact'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.label, { color: theme.text }]}>{adjustType === 'set' ? 'Set quantity to' : 'Quantity'}</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
              placeholder="0"
              placeholderTextColor={theme.textMuted}
              keyboardType="decimal-pad"
              value={quantity}
              onChangeText={setQuantity}
            />

            <Text style={[styles.label, { color: theme.text }]}>Unit</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              {unitOptions.map(opt => (
                <TouchableOpacity
                  key={opt.name}
                  onPress={() => setSoldUnit(opt.name)}
                  style={[
                    styles.unitBtn,
                    { backgroundColor: theme.inputBg, borderColor: theme.border },
                    soldUnit === opt.name && { backgroundColor: theme.primary, borderColor: theme.primary },
                  ]}
                >
                  <Text style={{ fontSize: 12, color: soldUnit === opt.name ? '#fff' : theme.text, fontWeight: '500' }}>{opt.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={{ fontSize: 11, color: theme.textMuted, marginBottom: 8 }}>
              Backend converts packs to base units. You don't need to do math.
            </Text>

            <TouchableOpacity style={[styles.submitBtn, { backgroundColor: theme.primary }]} onPress={handleNext}>
              <Text style={{ color: '#fff', fontSize: 16, fontWeight: 'bold' }}>Next</Text>
            </TouchableOpacity>
          </>
        )}

        {step === 2 && (
          <>
            <View style={[styles.confirmBox, { backgroundColor: theme.inputBg, borderColor: theme.border }]}>
              <Text style={{ fontSize: 13, color: theme.textMuted, marginBottom: 8 }}>Confirm stock adjustment:</Text>
              <Text style={{ fontSize: 13, color: theme.text }}>Item: {selectedItem.item_name}</Text>
              <Text style={{ fontSize: 13, color: theme.text }}>Current Quantity: {currentQty} {baseUnit}</Text>
              <Text style={{ fontSize: 13, color: theme.text }}>
                Action: {adjustType === 'add' ? 'Add' : adjustType === 'remove' ? 'Remove' : 'Set to'} {Math.abs(parseFloat(quantity))} {soldUnit}
              </Text>
              {soldUnit !== baseUnit && (
                <Text style={{ fontSize: 13, color: theme.text }}>In base units: {getBaseQty()} {baseUnit}</Text>
              )}
              <Text style={{ fontSize: 13, color: theme.text, fontWeight: 'bold', marginTop: 6 }}>
                New Quantity: <Text style={{ color: theme.primary }}>{newQuantity} {baseUnit}</Text>
              </Text>
            </View>

            <View style={{ flexDirection: 'row', gap: 12, marginTop: 20 }}>
              <TouchableOpacity style={[styles.halfBtn, { backgroundColor: theme.inputBg, borderColor: theme.border, borderWidth: 1 }]} onPress={() => setStep(1)}>
                <Text style={{ color: theme.text, fontWeight: '600' }}>Back</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.halfBtn, { backgroundColor: theme.success }, loading && { opacity: 0.6 }]} onPress={handleSubmit} disabled={loading}>
                {loading ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: 'bold' }}>Confirm Adjustment</Text>}
              </TouchableOpacity>
            </View>
          </>
        )}
      </ScrollView>
      <ProductPicker
        visible={pickerOpen}
        onClose={() => { setPickerOpen(false); setSearchQuery(''); }}
        items={filteredItems}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onSelect={handleSelectItem}
        theme={theme}
      />
    </KeyboardAvoidingView>
  );
};

const ProductPicker = ({ visible, onClose, items, searchQuery, onSearchChange, onSelect, theme }) => (
  <Modal visible={visible} animationType="slide" transparent={true}>
    <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
      <View style={{ backgroundColor: theme.cardBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '80%', padding: 20, paddingBottom: 40 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <Text style={{ fontSize: 18, fontWeight: 'bold', color: theme.text }}>Select Product</Text>
          <TouchableOpacity onPress={onClose}><Ionicons name="close" size={24} color={theme.textMuted} /></TouchableOpacity>
        </View>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="Search product..."
          placeholderTextColor={theme.textMuted}
          value={searchQuery}
          onChangeText={onSearchChange}
        />
        <FlatList
          data={items}
          keyExtractor={(item) => String(item.id)}
          renderItem={({ item }) => (
            <TouchableOpacity style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.border }} onPress={() => onSelect(item)}>
              <Text style={{ fontSize: 15, fontWeight: '600', color: theme.text }}>{item.item_name}</Text>
              <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>{Number(item.quantity) || 0} {item.base_unit || 'Piece'} in stock</Text>
            </TouchableOpacity>
          )}
          ListEmptyComponent={<Text style={{ textAlign: 'center', marginTop: 20, color: theme.textMuted }}>No products found.</Text>}
        />
      </View>
    </View>
  </Modal>
);

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  container: { flex: 1, padding: 20 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, marginTop: 20 },
  title: { fontSize: 18, fontWeight: 'bold', flex: 1, marginRight: 8 },
  label: { fontSize: 14, fontWeight: '600', marginBottom: 8, marginTop: 16 },
  input: { padding: 14, borderRadius: 8, borderWidth: 1, marginBottom: 8 },
  typeBtn: { flex: 1, paddingVertical: 10, borderRadius: 8, borderWidth: 1, alignItems: 'center' },
  unitBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1 },
  confirmBox: { padding: 14, borderRadius: 10, borderWidth: 1, marginBottom: 8 },
  submitBtn: { padding: 16, borderRadius: 12, alignItems: 'center', marginTop: 24 },
  halfBtn: { flex: 1, padding: 14, borderRadius: 10, alignItems: 'center' },
});