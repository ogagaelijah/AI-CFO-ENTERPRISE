// mobile/src/screens/AddStockScreen.js
// v4.0.2 — M6 Step 3: offline outbox + replica.
//          FIX vs v4.0.1:
//           1. POST response unwrap: saved = raw?.inventoryItem || raw.
//              CREATE returns { data: item } today, but same unwrap as Restock
//              so a { inventoryItem } wrapper never silently skips the upsert.
//           2. Temp id: -(Date.now() * 1000 + random(0-999)) instead of
//              -(Date.now() % 2e9) - random(0-1000). Two creates in the same
//              millisecond could collide on PK -> INSERT failed -> queued
//              but invisible. Now unique per millisecond.
//           3. Removed unused syncQueue from useOffline() destructure.
//          Preserves v4.0.1: plain INSERT (no ON CONFLICT(client_id)), local
//          upsert + temp-row delete, online POST with clientId, offline queue
//          CREATE + temp replica row, clientId reused, 4-step wizard,
//          pack validation, Cost>Selling guard.

import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ScrollView, Alert, ActivityIndicator, Platform, KeyboardAvoidingView, Modal, FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import api from '../services/api';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { getDb, generateUUID } from '../db/sqlite';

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

async function upsertInventoryReplica(item) {
  if (!item || item.id == null) return;
  const db = await getDb();
  if (item.deleted_at) {
    await db.runAsync('DELETE FROM inventory WHERE id = ?', [item.id]);
    return;
  }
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
      item.id,
      item.business_id ?? null,
      item.item_name ?? '',
      item.base_unit ?? 'Piece',
      Number(item.quantity) || 0,
      Number(item.cost_price) || 0,
      Number(item.selling_price) || 0,
      Number(item.reorder_level ?? 5) || 0,
      JSON.stringify(item.packs || []),
      item.client_id ?? item.clientId ?? null,
      item.updated_at ?? new Date().toISOString(),
    ]
  );
  const cid = item.client_id ?? item.clientId ?? null;
  if (cid) {
    await db.runAsync('DELETE FROM inventory WHERE id < 0 AND client_id = ?', [cid]);
  }
}

async function insertLocalPendingInventory({ localId, payload }) {
  const db = await getDb();
  // ★ v4.0.2 FIX: unique per millisecond — was Date.now() % 2e9 + random(0-1000),
  // two creates in the same ms could collide on PK and fail the INSERT.
  const tempId = -(Date.now() * 1000 + Math.floor(Math.random() * 1000));
  await db.runAsync(
    `INSERT INTO inventory
       (id, business_id, item_name, base_unit, quantity, cost_price,
        selling_price, reorder_level, packs, client_id, updated_at, deleted_at, synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)`,
    [
      tempId,
      null,
      payload.itemName ?? '',
      payload.baseUnit ?? 'Piece',
      Number(payload.quantity) || 0,
      Number(payload.costPrice) || 0,
      Number(payload.sellingPrice) || 0,
      Number(payload.reorderLevel ?? 5) || 0,
      JSON.stringify(payload.packs || []),
      payload.clientId,
      new Date().toISOString(),
    ]
  );
  return tempId;
}

export const AddStockScreen = ({ navigation }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  // ★ v4.0.2: removed unused syncQueue from destructure.
  const { addInventoryToQueue, isOnline } = useOffline();
  const canEdit = user?.role !== 'CASHIER';

  const [step, setStep] = useState(1);
  const [itemName, setItemName] = useState('');
  const [baseUnit, setBaseUnit] = useState('Piece');
  const [quantity, setQuantity] = useState('');
  const [costPrice, setCostPrice] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [reorderLevel, setReorderLevel] = useState('5');
  const [packs, setPacks] = useState([]);
  const [unitModal, setUnitModal] = useState(false);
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

  const handleNext = () => {
    if (step === 1 && !itemName.trim()) return Alert.alert('Error', 'Item name is required');
    if (step === 2 && (!quantity || !Number.isFinite(parseFloat(quantity)) || parseFloat(quantity) <= 0)) return Alert.alert('Error', 'Quantity must be greater than 0');
    if (step === 3 && (costPrice === '' || !Number.isFinite(parseFloat(costPrice)) || parseFloat(costPrice) < 0)) return Alert.alert('Error', 'Valid cost price is required');
    setStep(step + 1);
  };

  const handleBack = () => setStep(step - 1);

  const handleSubmit = async () => {
    if (!canEdit) return Alert.alert('Access Denied', 'Cashiers cannot modify inventory.');
    if (sellingPrice === '' || !Number.isFinite(parseFloat(sellingPrice)) || parseFloat(sellingPrice) < 0) return Alert.alert('Error', 'Valid selling price is required');
    if (reorderLevel === '' || !Number.isFinite(parseFloat(reorderLevel)) || parseFloat(reorderLevel) < 0) return Alert.alert('Error', 'Reorder level cannot be negative');
    if (!Number.isFinite(parseFloat(quantity)) || !Number.isFinite(parseFloat(costPrice))) return Alert.alert('Error', 'Quantity and cost price must be valid numbers');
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

    const clientId = generateUUID();
    const payload = {
      clientId,
      itemName: itemName.trim(),
      baseUnit,
      quantity: parseFloat(quantity),
      costPrice: parseFloat(costPrice),
      sellingPrice: parseFloat(sellingPrice),
      reorderLevel: parseFloat(reorderLevel),
      packs: validPacks,
    };

    setLoading(true);
    try {
      if (!isOnline) {
        const localId = `local_${clientId}`;
        await addInventoryToQueue(payload, { op: 'CREATE', localId });
        await insertLocalPendingInventory({ localId, payload });
        Alert.alert('Saved Offline', 'Item saved and will sync when you are back online.');
        navigation.goBack();
        return;
      }

      try {
        const res = await api.post('/inventory', payload);
        // ★ v4.0.2 FIX: unwrap inventoryItem || raw (same as Restock).
        const raw = res?.data?.data;
        const saved = raw?.inventoryItem || raw;
        if (saved?.id != null) await upsertInventoryReplica(saved);
        Alert.alert('Success', 'Item added successfully');
        navigation.goBack();
      } catch (networkError) {
        if (!networkError.response) {
          const localId = `local_${clientId}`;
          await addInventoryToQueue(payload, { op: 'CREATE', localId });
          await insertLocalPendingInventory({ localId, payload });
          Alert.alert('Saved Offline', 'No network. Item saved and will sync when you are back online.');
          navigation.goBack();
          return;
        }
        throw networkError;
      }
    } catch (error) {
      console.error(error);
      Alert.alert('Error', error.response?.data?.message || 'Failed to add item');
    } finally {
      setLoading(false);
    }
  };

  const getStepTitle = () => {
    switch (step) {
      case 1: return 'Enter Item Name & Unit';
      case 2: return 'Enter Quantity';
      case 3: return 'Enter Cost Price';
      case 4: return 'Prices & Packs';
      default: return '';
    }
  };

  const selectedUnitLabel = BASE_UNITS.find(u => u.value === baseUnit)?.label || baseUnit;

  const renderStep = () => {
    if (step === 1) {
      return (
        <>
          <Text style={[styles.label, { color: theme.text }]}>Item Name *</Text>
          <TextInput
            style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
            placeholder="e.g. Milo"
            placeholderTextColor={theme.textMuted}
            value={itemName}
            onChangeText={setItemName}
            autoFocus
          />
          <Text style={[styles.label, { color: theme.text }]}>Base Unit (unit stock is counted in) *</Text>
          <TouchableOpacity
            style={[styles.input, { backgroundColor: theme.inputBg, borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}
            onPress={() => setUnitModal(true)}
          >
            <Text style={{ color: theme.text }}>{selectedUnitLabel}</Text>
            <Ionicons name="chevron-down" size={18} color={theme.textMuted} />
          </TouchableOpacity>
          <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -4, marginBottom: 8 }}>
            Choose what you count as 1 unit. E.g. Noodles = Carton, Fabric = Roll, Milk = Pack, Biscuits = Piece, Rice = Kg.
          </Text>
        </>
      );
    }
    if (step === 2) {
      return (
        <>
          <Text style={[styles.label, { color: theme.text }]}>Opening Stock Quantity ({baseUnit}s) *</Text>
          <TextInput
            style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
            placeholder="e.g. 100.5"
            placeholderTextColor={theme.textMuted}
            keyboardType="decimal-pad"
            value={quantity}
            onChangeText={setQuantity}
          />
          <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -4 }}>
            How many {baseUnit}s do you have in total?
          </Text>
        </>
      );
    }
    if (step === 3) {
      return (
        <>
          <Text style={[styles.label, { color: theme.text }]}>Cost Price per {baseUnit} *</Text>
          <TextInput
            style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
            placeholder="0.00"
            placeholderTextColor={theme.textMuted}
            keyboardType="decimal-pad"
            value={costPrice}
            onChangeText={setCostPrice}
          />
        </>
      );
    }
    const qty = parseFloat(quantity) || 0;
    const cost = parseFloat(costPrice) || 0;
    const totalCost = qty * cost;
    return (
      <>
        <View style={[styles.confirmBox, { backgroundColor: theme.inputBg, borderColor: theme.border }]}>
          <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 6 }}>Confirm base stock:</Text>
          <Text style={{ fontSize: 13, color: theme.text }}>Item: {itemName}</Text>
          <Text style={{ fontSize: 13, color: theme.text }}>Quantity: {qty} {baseUnit}s</Text>
          <Text style={{ fontSize: 13, color: theme.text }}>Total Cost: ₦{totalCost.toLocaleString()}</Text>
        </View>
        <Text style={[styles.label, { color: theme.text }]}>Base Selling Price per {baseUnit} *</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="0.00"
          placeholderTextColor={theme.textMuted}
          keyboardType="decimal-pad"
          value={sellingPrice}
          onChangeText={setSellingPrice}
        />
        <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -4, marginBottom: 8 }}>
          This is the price for 1 {baseUnit}.
        </Text>
        <Text style={[styles.label, { color: theme.text }]}>Reorder Level</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.inputBg, color: theme.text, borderColor: theme.border }]}
          placeholder="5"
          placeholderTextColor={theme.textMuted}
          keyboardType="decimal-pad"
          value={reorderLevel}
          onChangeText={setReorderLevel}
        />
        <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -4, marginBottom: 8 }}>
          Alert when stock falls to this level. 0 means alert only when out of stock.
        </Text>
        <View style={{ borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 16, marginTop: 12 }}>
          <Text style={[styles.label, { color: theme.text, marginTop: 0 }]}>Wholesale Packs (Optional)</Text>
          <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 12 }}>
            e.g. Carton, Half Carton, Quarter Carton — multiplier is how many base units in 1 pack. Half = 0.5, Quarter = 0.25.
          </Text>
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
                />
              </View>
              <TouchableOpacity onPress={() => handleRemovePack(index)} style={{ padding: 6, marginTop: 12 }}>
                <Ionicons name="trash" size={18} color={theme.danger} />
              </TouchableOpacity>
            </View>
          ))}
          <TouchableOpacity style={[styles.addPackBtn, { borderColor: theme.primary }]} onPress={handleAddPack}>
            <Ionicons name="add" size={18} color={theme.primary} />
            <Text style={{ color: theme.primary, fontWeight: '600', marginLeft: 6 }}>Add Wholesale Pack</Text>
          </TouchableOpacity>
        </View>
      </>
    );
  };

  if (!canEdit) {
    return (
      <View style={[styles.center, { backgroundColor: theme.background, padding: 24 }]}>
        <Text style={{ color: theme.text, textAlign: 'center' }}>Cashiers cannot add inventory.</Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView style={[styles.container, { backgroundColor: theme.background }]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 80 }}>
        <View style={styles.header}>
          <View>
            <Text style={[styles.title, { color: theme.text }]}>Add Stock</Text>
            <Text style={{ fontSize: 13, color: theme.textMuted, marginTop: 2 }}>{getStepTitle()} ({step}/4)</Text>
          </View>
          <TouchableOpacity onPress={() => navigation.goBack()}>
            <Ionicons name="close" size={28} color={theme.text} />
          </TouchableOpacity>
        </View>
        {renderStep()}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 24, paddingTop: 16, borderTopWidth: 1, borderTopColor: theme.border }}>
          <TouchableOpacity
            onPress={handleBack}
            disabled={step === 1}
            style={{ padding: 12, opacity: step === 1 ? 0.3 : 1 }}
          >
            <Text style={{ color: theme.text, fontWeight: '600' }}>Back</Text>
          </TouchableOpacity>
          {step < 4 ? (
            <TouchableOpacity style={[styles.nextBtn, { backgroundColor: theme.primary }]} onPress={handleNext}>
              <Text style={{ color: '#fff', fontWeight: 'bold' }}>Next</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={[styles.nextBtn, { backgroundColor: theme.success }, loading && { opacity: 0.7 }]} onPress={handleSubmit} disabled={loading}>
              {loading ? <ActivityIndicator color="#fff" /> : <Text style={{ color: '#fff', fontWeight: 'bold' }}>Add Stock</Text>}
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
      <Modal visible={unitModal} animationType="slide" transparent={true}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: theme.cardBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '70%', padding: 20, paddingBottom: 40 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 18, fontWeight: 'bold', color: theme.text }}>Select Base Unit</Text>
              <TouchableOpacity onPress={() => setUnitModal(false)}>
                <Ionicons name="close" size={24} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            <FlatList
              data={BASE_UNITS}
              keyExtractor={(u) => u.value}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
                  onPress={() => { setBaseUnit(item.value); setUnitModal(false); }}
                >
                  <Text style={{ fontSize: 16, color: baseUnit === item.value ? theme.primary : theme.text, fontWeight: baseUnit === item.value ? 'bold' : 'normal' }}>
                    {item.label}
                  </Text>
                  {baseUnit === item.value && <Ionicons name="checkmark" size={20} color={theme.primary} />}
                </TouchableOpacity>
              )}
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
  nextBtn: { paddingHorizontal: 24, paddingVertical: 12, borderRadius: 10, alignItems: 'center', justifyContent: 'center', minWidth: 100 },
  confirmBox: { padding: 14, borderRadius: 10, borderWidth: 1, marginBottom: 8 },
  packRow: { flexDirection: 'row', alignItems: 'flex-start', padding: 8, borderRadius: 8, borderWidth: 1, marginBottom: 8 },
  packInput: { padding: 8, borderRadius: 6, borderWidth: 1, fontSize: 13 },
  addPackBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 10, borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 8, marginTop: 8, marginBottom: 8 },
});