// mobile/src/screens/AddEditInventoryScreen.js
// v4.0.1 — M6: offline outbox + replica for EDIT and DELETE.
//          FIX vs v4.0.0: temp item (id < 0) never calls API directly.
//          v4.0.0 did PUT /inventory/-123 / DELETE /inventory/-123 -> 404.
//          Now: temp item always queues EDIT/DELETE with localId, even online.
//          DELETE of temp item deletes replica row outright (never existed
//          on server), not tombstone. DELETE of real item also deletes
//          replica row outright (server soft-delete + pull confirms).
//          Preserves v4.0.0: online PUT/DELETE + replica upsert for real items,
//          offline queue + optimistic replica, base unit locked, pack validation.

import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ScrollView, Alert, ActivityIndicator, Platform, KeyboardAvoidingView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import api from '../services/api';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { getDb } from '../db/sqlite';

const BASE_UNITS = [
  { value: 'Piece', label: 'Piece' },
  { value: 'Roll', label: 'Roll' },
  { value: 'Kg', label: 'Kilogram (Kg)' },
  { value: 'Litre', label: 'Litre' },
  { value: 'Sachet', label: 'Sachet' },
  { value: 'Pack', label: 'Pack' },
  { value: 'Carton', label: 'Carton' },
  { value: 'Bag', label: 'Bag' },
  { value: 'Box', label: 'Box' },
  { value: 'Bottle', label: 'Bottle' },
  { value: 'Crate', label: 'Crate' },
];

function itemOrigin(item) {
  const idNum = Number(item?.id);
  if (Number.isFinite(idNum) && idNum > 0) {
    return { serverId: idNum, localId: null, isTemp: false };
  }
  const cid = item?.client_id || item?.clientId || null;
  return { serverId: null, localId: cid ? `local_${cid}` : null, isTemp: true };
}

async function applyReplicaEdit(itemId, payload) {
  const db = await getDb();
  await db.runAsync(
    `UPDATE inventory SET item_name = ?, cost_price = ?, selling_price = ?,
       reorder_level = ?, packs = ?, updated_at = ?, synced = 0
     WHERE id = ?`,
    [
      payload.itemName ?? '',
      Number(payload.costPrice) || 0,
      Number(payload.sellingPrice) || 0,
      Number(payload.reorderLevel ?? 5) || 0,
      JSON.stringify(payload.packs || []),
      new Date().toISOString(),
      itemId,
    ]
  );
}

// ★ v4.0.1 FIX: delete row outright. Temp row never existed on server;
// real row is soft-deleted on server, pull confirms. Tombstoning locally
// + pull tombstone caused reappear in one case.
async function applyReplicaDelete(itemId) {
  const db = await getDb();
  await db.runAsync('DELETE FROM inventory WHERE id = ?', [itemId]);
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

export const AddEditInventoryScreen = ({ navigation, route }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { addInventoryToQueue, isOnline } = useOffline();
  const existingItem = route.params?.item;
  const isEditing = !!existingItem;

  const canEdit = user?.role !== 'CASHIER';

  const [itemName, setItemName] = useState(existingItem?.item_name || '');
  const [costPrice, setCostPrice] = useState(existingItem?.cost_price?.toString() || '');
  const [sellingPrice, setSellingPrice] = useState(existingItem?.selling_price?.toString() || '');
  const [reorderLevel, setReorderLevel] = useState(existingItem?.reorder_level?.toString() || '5');
  const [baseUnit, setBaseUnit] = useState(existingItem?.base_unit || 'Piece');

  const [packs, setPacks] = useState(
    (existingItem?.packs || []).map(p => ({
      packName: p.pack_name || p.packName || '',
      multiplier: p.multiplier?.toString() || '',
      sellingPrice: (p.selling_price ?? p.sellingPrice ?? '').toString(),
    }))
  );

  const [loading, setLoading] = useState(false);

  const handleAddPack = () => setPacks([...packs, { packName: '', multiplier: '', sellingPrice: '' }]);
  const handleRemovePack = (index) => setPacks(packs.filter((_, i) => i !== index));
  const handlePackChange = (index, field, value) => {
    const newPacks = [...packs];
    newPacks[index][field] = value;
    setPacks(newPacks);
  };

  const validatePacks = () => {
    const seen = new Set();
    for (const p of packs) {
      const name = String(p.packName || '').trim();
      const mult = parseFloat(p.multiplier);
      if (p.packName || p.multiplier || p.sellingPrice) {
        if (!name) return 'Each pack must have a name';
        if (!Number.isFinite(mult) || mult <= 0) return `Pack "${name}" must have a multiplier greater than 0`;
        if (name.toLowerCase() === String(baseUnit).toLowerCase()) return `Pack "${name}" cannot be the same as base unit "${baseUnit}"`;
        if (seen.has(name.toLowerCase())) return `Duplicate pack name "${name}"`;
        seen.add(name.toLowerCase());
        if (p.sellingPrice !== '' && p.sellingPrice !== null && parseFloat(p.sellingPrice) < 0) return `Pack "${name}" selling price cannot be negative`;
      }
    }
    return null;
  };

  const handleSave = async () => {
    if (!canEdit) return Alert.alert('Access Denied', 'Cashiers cannot modify inventory.');
    if (!itemName.trim()) return Alert.alert('Error', 'Item name is required');
    if (costPrice === '' || parseFloat(costPrice) < 0) return Alert.alert('Error', 'Valid cost price is required');
    if (sellingPrice === '' || parseFloat(sellingPrice) < 0) return Alert.alert('Error', 'Valid selling price is required');
    if (reorderLevel === '' || parseFloat(reorderLevel) < 0) return Alert.alert('Error', 'Reorder level cannot be negative');
    if (!Number.isFinite(parseFloat(costPrice)) || !Number.isFinite(parseFloat(sellingPrice)) || !Number.isFinite(parseFloat(reorderLevel))) {
      return Alert.alert('Error', 'Cost, selling price and reorder level must be valid numbers');
    }
    if (parseFloat(costPrice) > parseFloat(sellingPrice)) return Alert.alert('Error', 'Cost price cannot be greater than selling price');

    const packErr = validatePacks();
    if (packErr) return Alert.alert('Error', packErr);

    const validPacks = packs
      .filter(p => p.packName && p.multiplier)
      .map(p => ({
        packName: String(p.packName).trim(),
        multiplier: parseFloat(p.multiplier),
        sellingPrice: parseFloat(p.sellingPrice) || 0,
      }));

    if (!isEditing) {
      Alert.alert('Error', 'Use "Add New Item" to create inventory.');
      return;
    }

    const payload = {
      itemName: itemName.trim(),
      costPrice: parseFloat(costPrice),
      sellingPrice: parseFloat(sellingPrice),
      reorderLevel: parseFloat(reorderLevel),
      baseUnit,
      packs: validPacks,
    };

    const { serverId, localId, isTemp } = itemOrigin(existingItem);

    setLoading(true);
    try {
      // ★ v4.0.1 FIX: temp item never calls API — queue even when online.
      if (!isOnline || isTemp) {
        await addInventoryToQueue(payload, { op: 'EDIT', serverId, localId });
        await applyReplicaEdit(existingItem.id, payload);
        Alert.alert('Saved Offline', isTemp
          ? 'Changes saved. They will apply after the item syncs.'
          : 'Changes saved and will sync when you are back online.');
        navigation.goBack();
        return;
      }

      try {
        const res = await api.put(`/inventory/${existingItem.id}`, payload);
        const saved = res?.data?.data;
        if (saved?.id != null) await upsertReplicaFromServer(saved);
        Alert.alert('Success', 'Item updated successfully');
        navigation.goBack();
      } catch (networkError) {
        if (!networkError.response) {
          await addInventoryToQueue(payload, { op: 'EDIT', serverId, localId });
          await applyReplicaEdit(existingItem.id, payload);
          Alert.alert('Saved Offline', 'No network. Changes saved and will sync when online.');
          navigation.goBack();
          return;
        }
        throw networkError;
      }
    } catch (error) {
      console.error(error);
      Alert.alert('Error', error.response?.data?.message || 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = () => {
    if (!canEdit) return Alert.alert('Access Denied', 'Cashiers cannot delete inventory.');
    Alert.alert(
      'Delete Item',
      `Are you sure you want to permanently delete "${itemName}"? This action cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const { serverId, localId, isTemp } = itemOrigin(existingItem);
            setLoading(true);
            try {
              // ★ v4.0.1 FIX: temp item never calls API — queue + delete temp row.
              if (!isOnline || isTemp) {
                await addInventoryToQueue({}, { op: 'DELETE', serverId, localId });
                await applyReplicaDelete(existingItem.id);
                Alert.alert('Deleted Offline', isTemp
                  ? 'Item removed. It will not be created on the server.'
                  : 'Item will be deleted on the server when you are back online.');
                navigation.goBack();
                return;
              }

              try {
                await api.delete(`/inventory/${existingItem.id}`);
                await applyReplicaDelete(existingItem.id);
                Alert.alert('Deleted', 'Item removed from inventory');
                navigation.goBack();
              } catch (networkError) {
                if (!networkError.response) {
                  await addInventoryToQueue({}, { op: 'DELETE', serverId, localId });
                  await applyReplicaDelete(existingItem.id);
                  Alert.alert('Deleted Offline', 'No network. Item will be deleted when online.');
                  navigation.goBack();
                  return;
                }
                throw networkError;
              }
            } catch (error) {
              Alert.alert('Error', error.response?.data?.message || 'Failed to delete item');
              setLoading(false);
            }
          },
        },
      ]
    );
  };

  if (!isEditing) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background, padding: 24 }]}>
        <Text style={{ color: theme.text, textAlign: 'center' }}>
          This screen is for editing existing items. Use "Add New Item" to create inventory.
        </Text>
      </View>
    );
  }

  const selectedUnitLabel = BASE_UNITS.find(u => u.value === baseUnit)?.label || baseUnit;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView style={[styles.container, { backgroundColor: theme.background }]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 80 }}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => navigation.goBack()}>
            <Ionicons name="close" size={28} color={theme.text} />
          </TouchableOpacity>
          <Text style={[styles.title, { color: theme.text }]}>Edit Item</Text>
          <View style={{ width: 28 }} />
        </View>

        <Text style={[styles.label, { color: theme.text }]}>Item Name</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="e.g. Milo Sachet"
          placeholderTextColor={theme.textMuted}
          value={itemName}
          onChangeText={setItemName}
          editable={canEdit}
        />

        <Text style={[styles.label, { color: theme.text }]}>Base Unit (unit stock is counted in)</Text>
        <TouchableOpacity
          style={[styles.input, { backgroundColor: theme.inputBg, borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', opacity: 0.7 }]}
          onPress={() => { if (canEdit) Alert.alert('Locked', 'Base unit cannot be changed after creation. Create a new item instead.'); }}
          activeOpacity={1}
        >
          <Text style={{ color: theme.text }}>{selectedUnitLabel}</Text>
          <Ionicons name="lock-closed" size={16} color={theme.textMuted} />
        </TouchableOpacity>
        <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -4, marginBottom: 8 }}>
          Locked after creation — create a new item to change base unit.
        </Text>

        <View style={styles.row}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.label, { color: theme.text }]}>Cost Price / {baseUnit} (₦)</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
              placeholder="0.00"
              placeholderTextColor={theme.textMuted}
              keyboardType="decimal-pad"
              value={costPrice}
              onChangeText={setCostPrice}
              editable={canEdit}
            />
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={[styles.label, { color: theme.text }]}>Selling Price / {baseUnit} (₦)</Text>
            <TextInput
              style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
              placeholder="0.00"
              placeholderTextColor={theme.textMuted}
              keyboardType="decimal-pad"
              value={sellingPrice}
              onChangeText={setSellingPrice}
              editable={canEdit}
            />
          </View>
        </View>

        <Text style={[styles.label, { color: theme.text }]}>Reorder Level</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="5"
          placeholderTextColor={theme.textMuted}
          keyboardType="decimal-pad"
          value={reorderLevel}
          onChangeText={setReorderLevel}
          editable={canEdit}
        />

        <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 16, marginTop: 20 }}>
          <Text style={[styles.label, { color: theme.text, marginTop: 0 }]}>Wholesale Packs</Text>
          <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 12 }}>
            e.g. Carton, Half Carton, Quarter Carton — multiplier is how many base units in 1 pack. Half = 0.5, Quarter = 0.25.
          </Text>

          {packs.length === 0 && (
            <Text style={{ fontSize: 12, color: theme.textMuted, fontStyle: 'italic', marginBottom: 8 }}>No packs defined yet.</Text>
          )}

          {packs.map((pack, index) => (
            <View key={index} style={[styles.packRow, { backgroundColor: theme.inputBg, borderColor: theme.border }]}>
              <View style={{ flex: 2, marginRight: 6 }}>
                <Text style={{ fontSize: 10, color: theme.textMuted, marginBottom: 2 }}>Pack Name</Text>
                <TextInput
                  style={[styles.packInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.cardBg }]}
                  placeholder="Carton"
                  placeholderTextColor={theme.textMuted}
                  value={pack.packName}
                  onChangeText={(v) => handlePackChange(index, 'packName', v)}
                  editable={canEdit}
                />
              </View>
              <View style={{ flex: 1, marginRight: 6 }}>
                <Text style={{ fontSize: 10, color: theme.textMuted, marginBottom: 2 }}>Multiplier</Text>
                <TextInput
                  style={[styles.packInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.cardBg }]}
                  placeholder="0.5"
                  placeholderTextColor={theme.textMuted}
                  keyboardType="decimal-pad"
                  value={pack.multiplier}
                  onChangeText={(v) => handlePackChange(index, 'multiplier', v)}
                  editable={canEdit}
                />
              </View>
              <View style={{ flex: 1.5, marginRight: 6 }}>
                <Text style={{ fontSize: 10, color: theme.textMuted, marginBottom: 2 }}>Price ₦</Text>
                <TextInput
                  style={[styles.packInput, { color: theme.text, borderColor: theme.border, backgroundColor: theme.cardBg }]}
                  placeholder="35000"
                  placeholderTextColor={theme.textMuted}
                  keyboardType="decimal-pad"
                  value={pack.sellingPrice}
                  onChangeText={(v) => handlePackChange(index, 'sellingPrice', v)}
                  editable={canEdit}
                />
              </View>
              {canEdit && (
                <TouchableOpacity onPress={() => handleRemovePack(index)} style={{ padding: 6, marginTop: 12 }}>
                  <Ionicons name="trash" size={18} color={theme.danger} />
                </TouchableOpacity>
              )}
            </View>
          ))}

          {canEdit && (
            <TouchableOpacity style={[styles.addPackBtn, { borderColor: theme.primary }]} onPress={handleAddPack}>
              <Ionicons name="add" size={18} color={theme.primary} />
              <Text style={{ color: theme.primary, fontWeight: '600', marginLeft: 6 }}>Add Wholesale Pack</Text>
            </TouchableOpacity>
          )}
        </View>

        {canEdit && (
          <TouchableOpacity
            style={[styles.saveBtn, { backgroundColor: theme.primary }, loading && { opacity: 0.7 }]}
            onPress={handleSave}
            disabled={loading}
          >
            {loading ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontSize: 16, fontWeight: 'bold' }}>Save Changes</Text>}
          </TouchableOpacity>
        )}

        {isEditing && canEdit && (
          <TouchableOpacity
            style={[styles.deleteBtn, { backgroundColor: theme.danger + '15', borderColor: theme.danger }]}
            onPress={handleDelete}
            disabled={loading}
          >
            <Ionicons name="trash-outline" size={20} color={theme.danger} />
            <Text style={{ color: theme.danger, fontSize: 16, fontWeight: 'bold', marginLeft: 8 }}>Delete Item</Text>
          </TouchableOpacity>
        )}
      </ScrollView>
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
  row: { flexDirection: 'row' },
  saveBtn: { padding: 16, borderRadius: 12, alignItems: 'center', marginTop: 32 },
  deleteBtn: { flexDirection: 'row', padding: 16, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 16, marginBottom: 40, borderWidth: 1 },
  packRow: { flexDirection: 'row', alignItems: 'flex-start', padding: 8, borderRadius: 8, borderWidth: 1, marginBottom: 8 },
  packInput: { padding: 8, borderRadius: 6, borderWidth: 1, fontSize: 13 },
  addPackBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 10, borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 8, marginTop: 8, marginBottom: 8 },
});