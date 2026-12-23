// mobile/src/screens/RestockScreen.js
// v4.0.2 — M6: offline outbox + replica for RESTOCK.
//          FIX vs v4.0.1: fetchInventory no longer calls api.get('/inventory?limit=1000').
//          That endpoint is cached 30s server-side, so the picker could show
//          30s-stale stock. Now: pullInventory() (if online) -> getInventoryFromReplica().
//          Replica is the single source of truth for the picker.
//          Preserves v4.0.1: inventoryItem unwrap, fetchDetail temp reads replica,
//          online POST add-stock, offline queue RESTOCK + optimistic delta,
//          temp always queues, cost>selling guard.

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

function resolveMultiplier(item, soldUnit) {
  const baseUnit = item?.base_unit || 'Piece';
  if (!soldUnit || soldUnit === baseUnit) return 1;
  const pack = (item?.packs || []).find(p => (p.pack_name || p.packName) === soldUnit);
  return Number(pack?.multiplier) || 1;
}

async function applyReplicaRestockDelta(itemId, newQuantity, patch = {}) {
  const db = await getDb();
  const sets = ['quantity = ?', 'updated_at = ?', 'synced = 0'];
  const params = [Number(newQuantity) || 0, new Date().toISOString()];
  if (patch.cost_price !== undefined) { sets.push('cost_price = ?'); params.push(patch.cost_price); }
  if (patch.selling_price !== undefined) { sets.push('selling_price = ?'); params.push(patch.selling_price); }
  params.push(itemId);
  await db.runAsync(`UPDATE inventory SET ${sets.join(', ')} WHERE id = ?`, params);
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

export const RestockScreen = ({ navigation, route }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { addInventoryToQueue, isOnline } = useOffline();
  const canEdit = user?.role !== 'CASHIER';
  const preselected = route.params?.item || null;
  const isDark = !!theme.isDark;

  const [items, setItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(!preselected);
  const [selectedId, setSelectedId] = useState(preselected?.id || '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [detailItem, setDetailItem] = useState(null);

  const [quantity, setQuantity] = useState('');
  const [soldUnit, setSoldUnit] = useState('');
  const [costPrice, setCostPrice] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (preselected) {
      setSelectedId(preselected.id);
      setSoldUnit(preselected.base_unit || 'Piece');
      if (!preselected.packs || preselected.packs.length === 0) {
        fetchDetail(preselected.id);
      } else {
        setDetailItem(preselected);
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
        else setDetailItem(preselected);
      } catch {
        setDetailItem(preselected);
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
      console.error('Restock detail fetch error:', e);
      try {
        const list = await getInventoryFromReplica();
        const row = list.find(i => String(i.id) === String(id));
        if (row) setDetailItem(row);
        else setDetailItem(preselected);
      } catch {
        setDetailItem(preselected);
      }
    }
  };

  // ★ v4.0.2 FIX: pull -> replica. No direct GET /inventory?limit=1000 (cached 30s).
  const fetchInventory = async () => {
    try {
      if (isOnline) {
        try { await pullInventory(); } catch (e) { console.log('[Restock] pull failed, using replica:', e.message); }
      }
      const replica = await getInventoryFromReplica();
      setItems(replica);
    } catch (e) {
      console.error('Restock inventory fetch error:', e);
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
  const oldCost = Number(selectedItem?.cost_price ?? 0);
  const oldSelling = Number(selectedItem?.selling_price ?? 0);
  const currentQty = Number(selectedItem?.quantity) || 0;

  const unitOptions = useMemo(() => {
    if (!selectedItem) return [];
    const list = [baseUnit];
    for (const p of (selectedItem.packs || [])) {
      const name = p.pack_name || p.packName;
      if (name && !list.includes(name)) list.push(name);
    }
    return list;
  }, [selectedItem, baseUnit]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(i => String(i.item_name || '').toLowerCase().includes(q));
  }, [items, searchQuery]);

  const effectiveCost = costPrice === '' ? oldCost : parseFloat(costPrice);
  const effectiveSelling = sellingPrice === '' ? oldSelling : parseFloat(sellingPrice);
  const costExceedsSelling = Number.isFinite(effectiveCost) && Number.isFinite(effectiveSelling) && effectiveSelling > 0 && effectiveCost > effectiveSelling;
  const profitPerUnit = Number.isFinite(effectiveCost) && Number.isFinite(effectiveSelling) ? effectiveSelling - effectiveCost : null;

  const handleSelectItem = (item) => {
    setSelectedId(item.id);
    setDetailItem(item);
    setSoldUnit(item.base_unit || 'Piece');
    setCostPrice('');
    setSellingPrice('');
    setSearchQuery('');
    setPickerOpen(false);
    if (!item.packs || item.packs.length === 0) fetchDetail(item.id);
  };

  const handleSubmit = async () => {
    if (!canEdit) return Alert.alert('Access Denied', 'Cashiers cannot modify inventory.');
    if (!selectedId) return Alert.alert('Error', 'Please select a product to restock');
    const qty = parseFloat(quantity);
    if (!Number.isFinite(qty) || qty <= 0) return Alert.alert('Error', 'Quantity must be greater than 0');
    if (costPrice !== '' && (!Number.isFinite(parseFloat(costPrice)) || parseFloat(costPrice) < 0)) return Alert.alert('Error', 'Cost price cannot be negative');
    if (sellingPrice !== '' && (!Number.isFinite(parseFloat(sellingPrice)) || parseFloat(sellingPrice) < 0)) return Alert.alert('Error', 'Selling price cannot be negative');
    if (costExceedsSelling) return Alert.alert('Error', `New cost ₦${effectiveCost.toLocaleString()} is higher than selling ₦${effectiveSelling.toLocaleString()}. Raise selling price first.`);

    const payload = {
      quantity: qty,
      soldUnit: soldUnit || baseUnit,
      costPrice: costPrice === '' ? null : parseFloat(costPrice),
      sellingPrice: sellingPrice === '' ? null : parseFloat(sellingPrice),
      reason: reason || 'Restock — added stock',
    };

    const multiplier = resolveMultiplier(selectedItem, payload.soldUnit);
    const deltaBase = qty * multiplier;
    const newQuantity = currentQty + deltaBase;
    const patch = {};
    if (payload.costPrice !== null) patch.cost_price = payload.costPrice;
    if (payload.sellingPrice !== null) patch.selling_price = payload.sellingPrice;

    const { serverId, localId, isTemp } = itemOrigin(selectedItem);

    setLoading(true);
    try {
      if (!isOnline || isTemp) {
        await addInventoryToQueue(payload, { op: 'RESTOCK', serverId, localId });
        await applyReplicaRestockDelta(selectedItem.id, newQuantity, patch);
        Alert.alert('Saved Offline', isTemp
          ? 'Restock saved. It will apply after the item syncs.'
          : 'Restock saved and will sync when you are back online.');
        navigation.goBack();
        return;
      }

      try {
        const res = await api.post(`/inventory/${selectedId}/add-stock`, payload);
        let raw = res?.data?.data;
        let saved = raw?.inventoryItem || raw;
        if (!saved || saved.id == null) {
          try {
            const refresh = await api.get(`/inventory/${selectedId}`);
            const raw2 = refresh?.data?.data;
            saved = raw2?.inventoryItem || raw2;
          } catch { saved = null; }
        }
        if (saved && saved.id != null) {
          await upsertReplicaFromServer(saved);
        } else {
          await applyReplicaRestockDelta(selectedItem.id, newQuantity, patch);
        }
        Alert.alert('Success', 'Stock restocked successfully');
        navigation.goBack();
      } catch (networkError) {
        if (!networkError.response) {
          await addInventoryToQueue(payload, { op: 'RESTOCK', serverId, localId });
          await applyReplicaRestockDelta(selectedItem.id, newQuantity, patch);
          Alert.alert('Saved Offline', 'No network. Restock saved and will sync when online.');
          navigation.goBack();
          return;
        }
        throw networkError;
      }
    } catch (error) {
      console.error(error);
      Alert.alert('Error', error.response?.data?.message || 'Failed to restock');
    } finally {
      setLoading(false);
    }
  };

  if (!canEdit) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background, padding: 24 }]}>
        <Text style={{ color: theme.text, textAlign: 'center' }}>Cashiers cannot modify inventory.</Text>
      </View>
    );
  }

  if (loadingItems) {
    return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator size="large" color={theme.primary} /></View>;
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView style={[styles.container, { backgroundColor: theme.background }]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 80 }}>
        <View style={styles.header}>
          <View>
            <Text style={[styles.title, { color: theme.text }]}>Restock</Text>
            <Text style={{ fontSize: 13, color: theme.textMuted, marginTop: 2 }}>Add quantity to an existing product</Text>
          </View>
          <TouchableOpacity onPress={() => navigation.goBack()}>
            <Ionicons name="close" size={28} color={theme.text} />
          </TouchableOpacity>
        </View>

        <Text style={[styles.label, { color: theme.text }]}>Product *</Text>
        <TouchableOpacity
          style={[styles.input, { backgroundColor: theme.inputBg, borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}
          onPress={() => { if (!preselected) setPickerOpen(true); }}
          activeOpacity={preselected ? 1 : 0.7}
        >
          <Text style={{ color: selectedItem ? theme.text : theme.textMuted, flex: 1 }} numberOfLines={1}>
            {selectedItem ? `${selectedItem.item_name} — ${Number(selectedItem.quantity) || 0} ${baseUnit} in stock` : 'Select product...'}
          </Text>
          {!preselected && <Ionicons name="chevron-down" size={18} color={theme.textMuted} />}
        </TouchableOpacity>
        <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -4, marginBottom: 8 }}>
          If product is not here, use Add New Item or Purchase instead.
        </Text>

        {selectedItem && (
          <View style={[styles.infoBox, { backgroundColor: theme.inputBg, borderColor: theme.border }]}>
            <Text style={{ fontSize: 13, color: theme.text }}>Current: {Number(selectedItem.quantity) || 0} {baseUnit}</Text>
            <Text style={{ fontSize: 13, color: theme.text }}>Cost: ₦{oldCost.toLocaleString()}</Text>
            <Text style={{ fontSize: 13, color: theme.text }}>Selling: ₦{oldSelling.toLocaleString()}</Text>
            <Text style={{ fontSize: 13, color: theme.text }}>Base Unit: {baseUnit} <Text style={{ color: theme.textMuted }}>(locked — cannot change in Restock)</Text></Text>
          </View>
        )}

        <Text style={[styles.label, { color: theme.text }]}>Sold Unit — pack you are adding in</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
          {unitOptions.map(u => (
            <TouchableOpacity
              key={u}
              onPress={() => setSoldUnit(u)}
              style={[
                styles.unitBtn,
                { backgroundColor: theme.inputBg, borderColor: theme.border },
                (soldUnit || baseUnit) === u && { backgroundColor: theme.primary, borderColor: theme.primary },
              ]}
            >
              <Text style={{ fontSize: 12, color: (soldUnit || baseUnit) === u ? '#fff' : theme.text, fontWeight: '500' }}>
                {u === baseUnit ? `Base (${baseUnit})` : u}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={{ fontSize: 11, color: theme.textMuted, marginBottom: 8 }}>
          e.g. Add 2 Cartons = 24 Pieces if 1 Carton = 12. Backend converts it. Base unit stays {baseUnit}.
        </Text>

        <Text style={[styles.label, { color: theme.text }]}>Quantity to Add *</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="e.g. 10"
          placeholderTextColor={theme.textMuted}
          keyboardType="decimal-pad"
          value={quantity}
          onChangeText={setQuantity}
        />

        <Text style={[styles.label, { color: theme.text }]}>New Cost Price (Optional)</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="Leave empty to keep current cost"
          placeholderTextColor={theme.textMuted}
          keyboardType="decimal-pad"
          value={costPrice}
          onChangeText={setCostPrice}
        />

        <Text style={[styles.label, { color: theme.text }]}>New Selling Price (Optional)</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="Leave empty to keep current selling price"
          placeholderTextColor={theme.textMuted}
          keyboardType="decimal-pad"
          value={sellingPrice}
          onChangeText={setSellingPrice}
        />
        <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -4, marginBottom: 8 }}>
          Fill this if your new cost is higher than old selling price.
        </Text>

        {selectedItem && profitPerUnit !== null && (
          <View style={[styles.profitBox, { backgroundColor: costExceedsSelling ? (isDark ? '#450a0a' : '#FEF2F2') : (isDark ? '#052e16' : '#F0FDF4'), borderColor: costExceedsSelling ? theme.danger : theme.success }]}>
            <Ionicons name="warning" size={16} color={costExceedsSelling ? theme.danger : theme.success} style={{ marginRight: 6, marginTop: 2 }} />
            <Text style={{ flex: 1, fontSize: 12, color: costExceedsSelling ? theme.danger : theme.success }}>
              {costExceedsSelling
                ? `After restock: Cost ₦${effectiveCost.toLocaleString()} > Selling ₦${effectiveSelling.toLocaleString()} = LOSS of ₦${Math.abs(profitPerUnit).toLocaleString()} / unit. Raise Selling Price to at least ₦${effectiveCost.toLocaleString()}.`
                : `After restock: Cost ₦${effectiveCost.toLocaleString()} / Selling ₦${effectiveSelling.toLocaleString()} = Profit ₦${profitPerUnit.toLocaleString()} / unit.`}
            </Text>
          </View>
        )}

        <Text style={[styles.label, { color: theme.text }]}>Reason (Optional)</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="e.g. Restock from market"
          placeholderTextColor={theme.textMuted}
          value={reason}
          onChangeText={setReason}
        />

        <TouchableOpacity
          style={[styles.submitBtn, { backgroundColor: theme.success }, (loading || costExceedsSelling) && { opacity: 0.5 }]}
          onPress={handleSubmit}
          disabled={loading || costExceedsSelling}
        >
          {loading ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontSize: 16, fontWeight: 'bold' }}>Add Stock</Text>}
        </TouchableOpacity>
      </ScrollView>

      <Modal visible={pickerOpen} animationType="slide" transparent={true}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: theme.cardBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '80%', padding: 20, paddingBottom: 40 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 18, fontWeight: 'bold', color: theme.text }}>Select Product</Text>
              <TouchableOpacity onPress={() => { setPickerOpen(false); setSearchQuery(''); }}>
                <Ionicons name="close" size={24} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            <TextInput
              style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
              placeholder="Search product..."
              placeholderTextColor={theme.textMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoFocus={false}
            />
            <FlatList
              data={filteredItems}
              keyExtractor={(item) => String(item.id)}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.border }}
                  onPress={() => handleSelectItem(item)}
                >
                  <Text style={{ fontSize: 15, fontWeight: '600', color: theme.text }}>{item.item_name}</Text>
                  <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                    {Number(item.quantity) || 0} {item.base_unit || 'Piece'} in stock
                  </Text>
                </TouchableOpacity>
              )}
              ListEmptyComponent={<Text style={{ textAlign: 'center', marginTop: 20, color: theme.textMuted }}>No products found.</Text>}
            />
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  container: { flex: 1, padding: 20 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, marginTop: 20 },
  title: { fontSize: 20, fontWeight: 'bold' },
  label: { fontSize: 14, fontWeight: '600', marginBottom: 8, marginTop: 16 },
  input: { padding: 14, borderRadius: 8, borderWidth: 1, marginBottom: 8 },
  infoBox: { padding: 12, borderRadius: 8, borderWidth: 1, marginBottom: 8 },
  unitBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1 },
  profitBox: { flexDirection: 'row', padding: 12, borderRadius: 8, borderWidth: 1, marginBottom: 8 },
  submitBtn: { padding: 16, borderRadius: 12, alignItems: 'center', marginTop: 24 },
});