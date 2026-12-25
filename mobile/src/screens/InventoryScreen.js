// mobile/src/screens/InventoryScreen.js
// v4.1.0 — Delete item with pending sales: dialog warns, offers
//          keep sales (M7.1 order: sales sync, then delete) or
//          cancel item + pending sales before sync. Cancel only
//          offered when every pending sale contains only this
//          item. Temp cancel also removes pending inventory ops.
//          Mirrors web Inventory v2.1.0.
// v4.0.1 — M6: offline-first replica read + outbox delete.
//          FIX vs v4.0.0: loadList no longer fetches /inventory?page=... directly.
//          That endpoint is cached 30s server-side, so it overwrote the fresh
//          replica list with stale data (deleted item flickered back).
//          Now: pullInventory() (if online) -> read replica only. Replica is
//          the single source of truth for the list. Summary still does
//          replica -> API refresh (summary endpoint is not paginated).
//          Preserves v4.0.0: replica summary, delete queue + outright row
//          delete, header actions, row actions, card layout, cashier guard.

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, RefreshControl, FlatList, TextInput, TouchableOpacity, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import api from '../services/api';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { getDb } from '../db/sqlite';
import { getInventoryFromReplica, pullInventory } from '../db/replicaRepository';

const PAGE_SIZES = [10, 25, 50, 75, 100];
const SEARCH_DEBOUNCE_MS = 400;

const fmt = (n) => (n === undefined || n === null ? '…' : Number(n).toLocaleString());

function itemOrigin(item) {
  const idNum = Number(item?.id);
  if (Number.isFinite(idNum) && idNum > 0) {
    return { serverId: idNum, localId: null, isTemp: false };
  }
  const cid = item?.client_id || item?.clientId || null;
  return { serverId: null, localId: cid ? `local_${cid}` : null, isTemp: true };
}

// v4.1.0 — pending sales / inventory ops touching this item.
function findPendingForItem(queue, item) {
  const { serverId, localId } = itemOrigin(item);
  const matches = (inventoryId) =>
    inventoryId != null &&
    ((serverId != null && String(inventoryId) === String(serverId)) ||
      (localId && String(inventoryId) === localId) ||
      String(inventoryId) === String(item?.id));

  const pendingSales = (queue || []).filter((q) => {
    if (q._table !== 'pending_sales') return false;
    const data = q.data || q;
    const items = Array.isArray(data.items) ? data.items : [];
    return items.some((it) => matches(it?.inventoryId));
  });

  const cancellable =
    pendingSales.length > 0 &&
    pendingSales.every((q) => {
      const data = q.data || q;
      const items = Array.isArray(data.items) ? data.items : [];
      return items.length > 0 && items.every((it) => matches(it?.inventoryId));
    });

  const pendingInventory = (queue || []).filter((q) => {
    if (q._table !== 'pending_inventory') return false;
    const data = q.data || {};
    const cid = item?.client_id || item?.clientId || null;
    return (
      (localId && (q.localId === localId || data.localId === localId)) ||
      (cid && (data.clientId === cid || data.client_id === cid))
    );
  });

  return { pendingSales, cancellable, pendingInventory };
}

async function computeReplicaSummary() {
  const db = await getDb();
  const totals = await db.getFirstAsync(
    `SELECT
       COUNT(*) AS total_items,
       COALESCE(SUM(quantity), 0) AS total_quantity,
       COALESCE(SUM(quantity * cost_price), 0) AS total_cost_value,
       COALESCE(SUM(quantity * selling_price), 0) AS total_selling_value,
       COALESCE(SUM(quantity * (selling_price - cost_price)), 0) AS total_profit
     FROM inventory
     WHERE deleted_at IS NULL`
  );
  const lowRows = await db.getAllAsync(
    `SELECT id, item_name, quantity, COALESCE(reorder_level, 5) AS reorder_level, base_unit
     FROM inventory
     WHERE deleted_at IS NULL AND quantity <= COALESCE(reorder_level, 5)
     ORDER BY quantity ASC
     LIMIT 20`
  );
  const lowCount = await db.getFirstAsync(
    `SELECT COUNT(*) AS c FROM inventory
     WHERE deleted_at IS NULL AND quantity <= COALESCE(reorder_level, 5)`
  );
  return {
    items: Number(totals?.total_items) || 0,
    qty: Number(totals?.total_quantity) || 0,
    costValue: Number(totals?.total_cost_value) || 0,
    value: Number(totals?.total_selling_value) || 0,
    profit: Number(totals?.total_profit) || 0,
    lowStock: Number(lowCount?.c) || 0,
    lowStockItems: lowRows.map(r => ({
      id: r.id, item_name: r.item_name, quantity: Number(r.quantity) || 0,
      reorder_level: Number(r.reorder_level) || 5, base_unit: r.base_unit || 'Piece',
    })),
  };
}

export const InventoryScreen = ({ navigation }) => {
  const { theme } = useTheme();
  const { isReadOnly, user } = useAuth();
  const { isOnline, queue, addInventoryToQueue, cancelPendingRecords } = useOffline();

  const canEdit = user?.role !== 'CASHIER' && !isReadOnly;

  const [inventory, setInventory] = useState([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [summaryData, setSummaryData] = useState(null);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const reqIdRef = useRef(0);

  const loadSummary = async () => {
    try {
      const s = await computeReplicaSummary();
      setSummaryData(s);
    } catch (e) {
      console.log('[Inventory] replica summary failed:', e.message);
    }
    if (isOnline) {
      try {
        const r = await api.get(`/inventory/summary?_t=${Date.now()}`);
        const invSummary = r.data?.data;
        if (invSummary) {
          const n = (v) => Number(v) || 0;
          setSummaryData({
            items: n(invSummary.total_items),
            qty: n(invSummary.total_quantity),
            costValue: n(invSummary.total_cost_value),
            value: n(invSummary.total_selling_value),
            profit: n(invSummary.total_profit),
            lowStock: n(invSummary.low_stock_count),
            lowStockItems: Array.isArray(invSummary.lowStockItems) ? invSummary.lowStockItems : [],
          });
        }
      } catch (e) {
        console.log('[Inventory] summary API refresh failed:', e.message);
      }
    }
  };

  // ★ v4.0.1 FIX: pull (if online) -> read replica only. No direct API list.
  const loadList = async (pageNum, currentLimit, query) => {
    const reqId = ++reqIdRef.current;
    // 1. replica first (instant, offline works)
    try {
      const all = await getInventoryFromReplica({ search: query });
      if (reqId !== reqIdRef.current) return;
      const total = all.length;
      const tpages = Math.max(1, Math.ceil(total / currentLimit));
      const start = (pageNum - 1) * currentLimit;
      setInventory(all.slice(start, start + currentLimit));
      setTotalItems(total);
      setTotalPages(tpages);
      setInitialLoading(false);
    } catch (e) {
      console.log('[Inventory] replica list failed:', e.message);
    }

    if (!isOnline) {
      setLoading(false);
      setRefreshing(false);
      setInitialLoading(false);
      return;
    }

    // 2. online: pull delta, then re-read replica (single source of truth).
    setLoading(true);
    try {
      try { await pullInventory(); } catch (e) { console.log('[Inventory] pull failed, using replica:', e.message); }
      if (reqId !== reqIdRef.current) return;
      const all = await getInventoryFromReplica({ search: query });
      if (reqId !== reqIdRef.current) return;
      const total = all.length;
      const tpages = Math.max(1, Math.ceil(total / currentLimit));
      const start = (pageNum - 1) * currentLimit;
      setInventory(all.slice(start, start + currentLimit));
      setTotalItems(total);
      setTotalPages(tpages);
    } catch (e) {
      console.log('[Inventory] pull+replica list failed:', e.message);
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
        setRefreshing(false);
        setInitialLoading(false);
      }
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      const q = searchQuery.trim();
      if (q !== debouncedSearch) {
        setDebouncedSearch(q);
        setPage(1);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [searchQuery, debouncedSearch]);

  useEffect(() => {
    loadList(page, limit, debouncedSearch);
  }, [page, limit, debouncedSearch, isOnline]);

  useEffect(() => {
    loadSummary();
    const unsubscribe = navigation.addListener('focus', () => {
      loadList(page, limit, debouncedSearch);
      loadSummary();
    });
    return unsubscribe;
  }, [navigation]);

  const onRefresh = () => {
    setRefreshing(true);
    loadList(page, limit, debouncedSearch);
    loadSummary();
  };

  const handleLimitChange = (newLimit) => {
    if (newLimit === limit) return;
    setLimit(newLimit);
    setPage(1);
  };

  const handleNextPage = () => setPage(prev => (prev < totalPages ? prev + 1 : prev));
  const handlePrevPage = () => setPage(prev => (prev > 1 ? prev - 1 : prev));

  // Existing delete flow. Pending sales, if any, sync before DELETE (M7.1).
  const performDelete = async (item) => {
    const { serverId, localId, isTemp } = itemOrigin(item);
    const db = await getDb();
    try {
      if (!isOnline || isTemp) {
        await addInventoryToQueue({}, { op: 'DELETE', serverId, localId });
        await db.runAsync('DELETE FROM inventory WHERE id = ?', [item.id]);
        loadList(page, limit, debouncedSearch);
        loadSummary();
        return;
      }
      try {
        await api.delete(`/inventory/${item.id}`);
        await db.runAsync('DELETE FROM inventory WHERE id = ?', [item.id]);
        loadList(page, limit, debouncedSearch);
        loadSummary();
      } catch (networkError) {
        if (!networkError.response) {
          await addInventoryToQueue({}, { op: 'DELETE', serverId, localId });
          await db.runAsync('DELETE FROM inventory WHERE id = ?', [item.id]);
          loadList(page, limit, debouncedSearch);
          loadSummary();
          return;
        }
        throw networkError;
      }
    } catch (error) {
      Alert.alert('Error', error.response?.data?.message || 'Failed to delete item');
    }
  };

  const handleDeleteCancelSales = async (item, pending) => {
    const { isTemp } = itemOrigin(item);
    const db = await getDb();
    try {
      await cancelPendingRecords({
        pending_sales: pending.pendingSales.map((q) => q.id),
        ...(isTemp
          ? { pending_inventory: pending.pendingInventory.map((q) => q.id) }
          : {}),
      });
      if (isTemp) {
        await db.runAsync('DELETE FROM inventory WHERE id = ?', [item.id]);
        loadList(page, limit, debouncedSearch);
        loadSummary();
        Alert.alert('Cancelled', 'Item and pending sale(s) cancelled. Nothing will sync.');
        return;
      }
      await performDelete(item);
    } catch (error) {
      Alert.alert('Error', error?.message || 'Failed to cancel pending sales');
    }
  };

  const handleDelete = (item) => {
    const pending = findPendingForItem(queue, item);
    const count = pending.pendingSales.length;
    const message =
      count === 0
        ? `Are you sure you want to permanently delete "${item.item_name}"? This action cannot be undone.`
        : pending.cancellable
          ? `"${item.item_name}" has ${count} pending sale${count === 1 ? '' : 's'} not yet synced. Keep them and they will sync before the item is deleted, or cancel them with the item.`
          : `"${item.item_name}" is in ${count} pending sale${count === 1 ? '' : 's'} with other items, so those sales cannot be cancelled here. They will sync before the item is deleted.`;

    const buttons = [{ text: 'Cancel', style: 'cancel' }];
    if (pending.cancellable) {
      buttons.push({
        text: `Delete + cancel ${count} sale${count === 1 ? '' : 's'}`,
        style: 'destructive',
        onPress: () => handleDeleteCancelSales(item, pending),
      });
    }
    buttons.push({
      text: count > 0 ? 'Delete, keep sales' : 'Delete',
      style: 'destructive',
      onPress: () => performDelete(item),
    });

    Alert.alert('Delete Item', message, buttons);
  };

  const filteredInventory = useMemo(() => {
    if (!searchQuery.trim()) return inventory;
    const lowerQuery = searchQuery.trim().toLowerCase();
    return inventory.filter(item => item.item_name?.toLowerCase().includes(lowerQuery));
  }, [inventory, searchQuery]);

  const renderPaginationControls = () => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16, borderTopWidth: 1, borderTopColor: theme.border, marginTop: 8 }}>
      <TouchableOpacity onPress={handlePrevPage} disabled={page <= 1} style={{ flexDirection: 'row', alignItems: 'center', padding: 8, opacity: page <= 1 ? 0.3 : 1 }}>
        <Ionicons name="chevron-back" size={20} color={theme.primary} />
        <Text style={{ color: theme.primary, fontWeight: 'bold' }}>Prev</Text>
      </TouchableOpacity>
      <Text style={{ fontSize: 13, color: theme.textMuted, fontWeight: '600' }}>
        Page {page} of {totalPages} ({totalItems} {debouncedSearch ? 'found' : 'total'})
      </Text>
      <TouchableOpacity onPress={handleNextPage} disabled={page >= totalPages} style={{ flexDirection: 'row', alignItems: 'center', padding: 8, opacity: page >= totalPages ? 0.3 : 1 }}>
        <Text style={{ color: theme.primary, fontWeight: 'bold' }}>Next</Text>
        <Ionicons name="chevron-forward" size={20} color={theme.primary} />
      </TouchableOpacity>
    </View>
  );

  if (initialLoading) {
    return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator size="large" color={theme.primary} /></View>;
  }

  const displayTotalItems = summaryData ? summaryData.items : '…';
  const displayTotalQty = summaryData ? summaryData.qty : '…';
  const displayInventoryValue = summaryData ? summaryData.costValue : undefined;
  const displayProfit = summaryData ? summaryData.profit : undefined;
  const displayLowStockCount = summaryData?.lowStock !== undefined ? summaryData.lowStock : 0;
  const displayLowStockItems = summaryData?.lowStockItems || [];

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      {!isOnline && (
        <View style={{ backgroundColor: theme.warning + '20', borderColor: theme.warning, borderWidth: 1, marginHorizontal: 16, marginTop: 8, padding: 8, borderRadius: 8 }}>
          <Text style={{ color: theme.warning, fontSize: 12, fontWeight: '600', textAlign: 'center' }}>
            Offline — showing local data. Changes will sync when online.
          </Text>
        </View>
      )}

      <View style={{ padding: 16, paddingBottom: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <View>
          <Text style={{ fontSize: 24, fontWeight: 'bold', color: theme.text }}>Inventory</Text>
          <Text style={{ fontSize: 13, color: theme.textMuted, marginTop: 2 }}>Stock on hand and valuation</Text>
        </View>
        {canEdit && (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TouchableOpacity
              style={{ backgroundColor: theme.success, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 4 }}
              onPress={() => navigation.navigate('Restock', {})}
            >
              <Ionicons name="add-circle-outline" size={16} color="#fff" />
              <Text style={{ color: '#fff', fontSize: 12, fontWeight: 'bold' }}>Restock</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ backgroundColor: theme.primary, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 4 }}
              onPress={() => navigation.navigate('AddStock')}
            >
              <Ionicons name="add" size={16} color="#fff" />
              <Text style={{ color: '#fff', fontSize: 12, fontWeight: 'bold' }}>Add New</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: theme.inputBg, borderRadius: 8, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 12, marginBottom: 12 }}>
          <Ionicons name="search" size={20} color={theme.textMuted} />
          <TextInput
            style={{ flex: 1, paddingVertical: 10, paddingHorizontal: 8, color: theme.text }}
            placeholder="Search all inventory..."
            placeholderTextColor={theme.textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
            autoCorrect={false}
            returnKeyType="search"
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={20} color={theme.textMuted} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      <FlatList
        style={{ flex: 1, paddingHorizontal: 16 }}
        data={filteredInventory}
        keyExtractor={(item) => String(item.id)}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} />}
        ListFooterComponent={renderPaginationControls}
        contentContainerStyle={{ paddingBottom: 100 }}
        ListHeaderComponent={
          <>
            {displayLowStockCount > 0 && (
              <View style={{ backgroundColor: theme.isDark ? '#3f2a00' : '#fffbeb', borderColor: theme.warning, borderWidth: 1, borderRadius: 8, padding: 12, marginBottom: 16 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
                  <Ionicons name="warning" size={18} color={theme.warning} />
                  <Text style={{ fontSize: 14, fontWeight: 'bold', color: theme.warning, marginLeft: 6 }}>
                    {displayLowStockCount} items below reorder level
                  </Text>
                </View>
                <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 8 }}>Consider reordering soon to avoid stockouts.</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {displayLowStockItems.slice(0, 10).map((item, idx) => (
                    <View key={item.id || idx} style={{ backgroundColor: theme.warning + '20', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4 }}>
                      <Text style={{ fontSize: 12, color: theme.warning, fontWeight: '600' }}>{item.item_name} ({item.quantity})</Text>
                    </View>
                  ))}
                  {displayLowStockItems.length > 10 && (
                    <Text style={{ fontSize: 12, color: theme.textMuted, alignSelf: 'center' }}>+{displayLowStockItems.length - 10} more</Text>
                  )}
                </View>
              </View>
            )}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginBottom: 16 }}>
              <View style={[styles.statCard, { backgroundColor: theme.isDark ? '#1e293b' : '#eef2ff', borderColor: theme.primary + '40' }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Text style={{ fontSize: 12, color: theme.isDark ? '#818cf8' : '#4f46e5', fontWeight: '600' }}>Total Items</Text>
                  <Ionicons name="cube-outline" size={18} color={theme.primary} />
                </View>
                <Text style={{ fontSize: 22, fontWeight: 'bold', color: theme.primary, marginTop: 8 }}>{displayTotalItems}</Text>
              </View>

              <View style={[styles.statCard, { backgroundColor: theme.isDark ? '#1e1b4b' : '#f5f3ff', borderColor: '#8b5cf640' }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Text style={{ fontSize: 12, color: theme.isDark ? '#a78bfa' : '#7c3aed', fontWeight: '600' }}>Total Qty</Text>
                  <Ionicons name="layers-outline" size={18} color="#8b5cf6" />
                </View>
                <Text style={{ fontSize: 22, fontWeight: 'bold', color: '#8b5cf6', marginTop: 8 }}>{displayTotalQty}</Text>
              </View>

              <View style={[styles.statCard, { backgroundColor: theme.isDark ? '#064e3b' : '#ecfdf5', borderColor: '#10b98140' }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Text style={{ fontSize: 12, color: theme.isDark ? '#34d399' : '#059669', fontWeight: '600' }}>Inventory Value</Text>
                  <Ionicons name="cash-outline" size={18} color="#10b981" />
                </View>
                <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#10b981', marginTop: 8 }} numberOfLines={1} adjustsFontSizeToFit>
                  ₦{fmt(displayInventoryValue)}
                </Text>
              </View>

              <View style={[styles.statCard, { backgroundColor: theme.isDark ? '#3b0764' : '#faf5ff', borderColor: '#d8b4fe40' }]}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Text style={{ fontSize: 12, color: theme.isDark ? '#d8b4fe' : '#9333ea', fontWeight: '600' }}>Potential Profit</Text>
                  <Ionicons name="trending-up" size={18} color="#d8b4fe" />
                </View>
                <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#d8b4fe', marginTop: 8 }} numberOfLines={1} adjustsFontSizeToFit>
                  ₦{fmt(displayProfit)}
                </Text>
              </View>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={[styles.sectionTitle, { color: theme.text, marginTop: 0 }]}>
                  {debouncedSearch ? 'Search Results' : 'All Items'}
                </Text>
                {loading && <ActivityIndicator size="small" color={theme.primary} />}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ fontSize: 12, color: theme.textMuted }}>Show:</Text>
                {PAGE_SIZES.map(size => (
                  <TouchableOpacity
                    key={size}
                    style={[{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.cardBg }, limit === size && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                    onPress={() => handleLimitChange(size)}
                  >
                    <Text style={[{ fontSize: 11, fontWeight: 'bold', color: theme.textMuted }, limit === size && { color: '#fff' }]}>{size}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </>
        }
        ListEmptyComponent={
          <Text style={{ textAlign: 'center', marginTop: 20, color: theme.textMuted }}>
            {loading ? 'Loading...' : searchQuery ? 'No items match your search.' : 'No items in inventory'}
          </Text>
        }
        renderItem={({ item }) => {
          const qty = Number(item.quantity) || 0;
          const cost = Number(item.cost_price) || 0;
          const sell = Number(item.selling_price) || 0;
          const profit = sell - cost;
          const marginPct = cost > 0 ? (profit / cost) * 100 : 0;
          const reorder = Number(item.reorder_level ?? 5);
          const status =
            qty <= 0 ? { label: 'Out of Stock', color: theme.danger, icon: '🚫' } :
            qty <= reorder ? { label: 'Low Stock', color: theme.warning, icon: '⚠️' } :
            { label: 'In Stock', color: theme.success, icon: '✅' };
          const packs = item.packs || [];

          return (
            <View style={[styles.invCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, fontWeight: '600', color: theme.text }}>{item.item_name}</Text>
                  <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                    {qty} {item.base_unit || 'Piece'}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>
                      Cost: <Text style={{ color: theme.text, fontWeight: '600' }}>₦{cost.toLocaleString()}</Text>
                    </Text>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>
                      Sell: <Text style={{ color: theme.text, fontWeight: '600' }}>₦{sell.toLocaleString()}</Text>
                    </Text>
                    <Text style={{ fontSize: 12, color: theme.textMuted }}>
                      Profit:{' '}
                      <Text style={{ color: profit > 0 ? theme.success : profit < 0 ? theme.danger : theme.textMuted, fontWeight: '600' }}>
                        ₦{profit.toLocaleString()}{profit > 0 ? ` (${marginPct.toFixed(1)}%)` : ''}
                      </Text>
                    </Text>
                  </View>
                  {packs.length > 0 && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                      {packs.slice(0, 3).map((p, idx) => (
                        <View key={p.id || idx} style={{ backgroundColor: '#2563EB15', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                          <Text style={{ fontSize: 10, color: '#2563EB', fontWeight: '600' }}>
                            {p.pack_name} x{p.multiplier} — ₦{Number(p.selling_price).toLocaleString()}
                          </Text>
                        </View>
                      ))}
                      {packs.length > 3 && (
                        <View style={{ paddingHorizontal: 6, paddingVertical: 2 }}>
                          <Text style={{ fontSize: 10, color: theme.textMuted }}>+{packs.length - 3} more</Text>
                        </View>
                      )}
                    </View>
                  )}
                </View>
                <View style={{ backgroundColor: status.color + '20', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12, marginLeft: 8 }}>
                  <Text style={{ fontSize: 10, color: status.color, fontWeight: '700' }}>{status.icon} {status.label}</Text>
                </View>
              </View>

              {canEdit && (
                <View style={{ flexDirection: 'row', gap: 6, marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.border }}>
                  <TouchableOpacity
                    style={{ flex: 1, paddingVertical: 8, borderRadius: 6, backgroundColor: theme.primary + '15', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 4 }}
                    onPress={() => navigation.navigate('AdjustStock', { item })}
                  >
                    <Ionicons name="swap-vertical" size={14} color={theme.primary} />
                    <Text style={{ fontSize: 11, color: theme.primary, fontWeight: '600' }}>Adjust</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={{ flex: 1, paddingVertical: 8, borderRadius: 6, backgroundColor: theme.primary + '15', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 4 }}
                    onPress={() => navigation.navigate('AddEditInventory', { item })}
                  >
                    <Ionicons name="create-outline" size={14} color={theme.primary} />
                    <Text style={{ fontSize: 11, color: theme.primary, fontWeight: '600' }}>Edit</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={{ flex: 1, paddingVertical: 8, borderRadius: 6, backgroundColor: theme.danger + '15', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 4 }}
                    onPress={() => handleDelete(item)}
                  >
                    <Ionicons name="trash-outline" size={14} color={theme.danger} />
                    <Text style={{ fontSize: 11, color: theme.danger, fontWeight: '600' }}>Delete</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          );
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  sectionTitle: { fontSize: 16, fontWeight: 'bold', marginTop: 16, marginBottom: 8 },
  invCard: { padding: 16, borderRadius: 12, marginBottom: 8, borderWidth: 1 },
  statCard: { width: '48%', padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 12 },
});