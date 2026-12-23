// mobile/src/screens/PurchasesHistoryScreen.js
// v2.1.1 — GUARD ONLY. Full offline purchases DEFERRED to full offline replica phase.
// FIXED vs v2.1.0:
//  1. Cache-first — list cached in AsyncStorage (purchasesHistoryCache_v1).
//     Offline -> cache, no Alert, no empty list. Online -> API + overwrite cache.
//  2. No Alert on network failure — falls back to cache silently.
//  3. Auto-refresh on reconnect — useFocusEffect + isOnline transition refetch.
//  4. Preserved: pagination, page sizes, search on current page, detail modal, Number() hardening.
//  5. NO pending merge, NO queue — purchases are NOT queued offline yet. Guard lives in PurchasesScreen.

import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert, ActivityIndicator, Modal, RefreshControl, FlatList, TextInput, ScrollView } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import api from '../services/api';
import { useTheme } from '../context/ThemeContext';
import { useOffline } from '../context/OfflineContext';

const PAGE_SIZES = [10, 25, 50, 75, 100];
const LIST_CACHE_KEY = 'purchasesHistoryCache_v1';

const n = (v) => Number(v) || 0;

export const PurchasesHistoryScreen = ({ navigation }) => {
  const { theme } = useTheme();
  const { isOnline } = useOffline();

  const [purchases, setPurchases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [usingCache, setUsingCache] = useState(false);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPurchase, setSelectedPurchase] = useState(null);

  const prevOnlineRef = useRef(isOnline);

  const listCacheKey = (p, l) => `${LIST_CACHE_KEY}:${p}:${l}`;

  const readCache = async (p, l) => {
    try {
      const raw = await AsyncStorage.getItem(listCacheKey(p, l));
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  };

  const saveCache = async (p, l, payload) => {
    try { await AsyncStorage.setItem(listCacheKey(p, l), JSON.stringify(payload)); }
    catch (e) { console.log('[PurchasesHistory] cache save failed:', e.message); }
  };

  const fetchPurchases = useCallback(async (pageNum = 1, currentLimit = limit, showSpinner = true) => {
    if (showSpinner) setLoading(true);
    try {
      if (!isOnline) {
        const cached = await readCache(pageNum, currentLimit);
        if (cached) {
          setPurchases(cached.purchases || []);
          setTotalPages(cached.pagination?.totalPages || 1);
          setTotalItems(cached.pagination?.total || 0);
        }
        setUsingCache(true);
        return;
      }
      const res = await api.get(`/purchases?page=${pageNum}&limit=${currentLimit}`);
      if (res.data?.success) {
        const list = res.data.data.purchases || [];
        const pagination = res.data.data.pagination;
        setPurchases(list);
        setUsingCache(false);
        if (pagination) {
          setTotalPages(pagination.totalPages || 1);
          setTotalItems(pagination.total || 0);
        }
        await saveCache(pageNum, currentLimit, { purchases: list, pagination: pagination || null });
      }
    } catch (error) {
      console.log('[PurchasesHistory] fetch error:', error.message);
      if (!error.response) {
        // Network failure -> cache, no Alert
        const cached = await readCache(pageNum, currentLimit);
        if (cached) {
          setPurchases(cached.purchases || []);
          setTotalPages(cached.pagination?.totalPages || 1);
          setTotalItems(cached.pagination?.total || 0);
        }
        setUsingCache(true);
      } else {
        Alert.alert('Error', error.response?.data?.message || 'Failed to load purchases history');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isOnline, limit]);

  useFocusEffect(
    useCallback(() => {
      fetchPurchases(page, limit);
    }, [fetchPurchases, page, limit])
  );

  // Auto-refresh when coming back online while staying on History
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = isOnline;
    if (!wasOnline && isOnline) {
      fetchPurchases(page, limit, false);
    }
  }, [isOnline, fetchPurchases, page, limit]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchPurchases(page, limit);
  };

  const handleLimitChange = (newLimit) => {
    if (newLimit === limit) return;
    setLimit(newLimit);
    setPage(1);
  };

  const handleNextPage = () => { if (page < totalPages) setPage(prev => prev + 1); };
  const handlePrevPage = () => { if (page > 1) setPage(prev => prev - 1); };

  const filteredPurchases = useMemo(() => {
    if (!searchQuery.trim()) return purchases;
    const lowerQuery = searchQuery.toLowerCase();
    return purchases.filter(p =>
      p.supplier_name?.toLowerCase().includes(lowerQuery) ||
      p.item_name?.toLowerCase().includes(lowerQuery)
    );
  }, [purchases, searchQuery]);

  const handleViewPurchase = (purchase) => {
    let items = [];
    if (purchase.items) {
      try { items = typeof purchase.items === 'string' ? JSON.parse(purchase.items) : purchase.items; } catch (e) { items = []; }
    }
    setSelectedPurchase({ ...purchase, items });
  };

  const renderPaginationControls = () => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16, borderTopWidth: 1, borderTopColor: theme.border, marginTop: 8 }}>
      <TouchableOpacity onPress={handlePrevPage} disabled={page === 1} style={{ flexDirection: 'row', alignItems: 'center', padding: 8, opacity: page === 1 ? 0.3 : 1 }}>
        <Ionicons name="chevron-back" size={20} color={theme.primary} />
        <Text style={{ color: theme.primary, fontWeight: 'bold' }}>Prev</Text>
      </TouchableOpacity>
      <Text style={{ fontSize: 13, color: theme.textMuted, fontWeight: '600' }}>Page {page} of {totalPages} ({totalItems} total)</Text>
      <TouchableOpacity onPress={handleNextPage} disabled={page >= totalPages} style={{ flexDirection: 'row', alignItems: 'center', padding: 8, opacity: page >= totalPages ? 0.3 : 1 }}>
        <Text style={{ color: theme.primary, fontWeight: 'bold' }}>Next</Text>
        <Ionicons name="chevron-forward" size={20} color={theme.primary} />
      </TouchableOpacity>
    </View>
  );

  if (loading && purchases.length === 0) return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator size="large" color={theme.primary} /></View>;

  return (
    <>
      <View style={{ flex: 1, backgroundColor: theme.background }}>
        {(!isOnline || usingCache) && (
          <View style={{ backgroundColor: theme.warning + '20', borderColor: theme.warning, borderWidth: 1, marginHorizontal: 16, marginTop: 12, padding: 10, borderRadius: 10 }}>
            <Text style={{ color: theme.warning, fontSize: 12, fontWeight: '600', textAlign: 'center' }}>
              {!isOnline ? 'Offline — showing cached purchases.' : 'Showing cached purchases.'}
            </Text>
          </View>
        )}

        <View style={styles.header}>
          <TouchableOpacity onPress={() => navigation.goBack()}>
            <Ionicons name="chevron-back" size={28} color={theme.text} />
          </TouchableOpacity>
          <Text style={[styles.title, { color: theme.text }]}>Purchases History</Text>
          <View style={{ width: 28 }} />
        </View>

        <View style={{ padding: 16, paddingBottom: 0 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: theme.inputBg, borderRadius: 8, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 12, marginBottom: 12 }}>
            <Ionicons name="search" size={20} color={theme.textMuted} />
            <TextInput style={{ flex: 1, paddingVertical: 12, paddingHorizontal: 8, color: theme.text }} placeholder="Search current page..." placeholderTextColor={theme.textMuted} value={searchQuery} onChangeText={setSearchQuery} />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery('')}>
                <Ionicons name="close-circle" size={20} color={theme.textMuted} />
              </TouchableOpacity>
            )}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text style={{ fontSize: 12, color: theme.textMuted, fontWeight: '600' }}>Items per page:</Text>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {PAGE_SIZES.map(size => (
                <TouchableOpacity key={size} style={[{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.cardBg }, limit === size && { backgroundColor: theme.primary, borderColor: theme.primary }]} onPress={() => handleLimitChange(size)}>
                  <Text style={[{ fontSize: 11, fontWeight: 'bold', color: theme.textMuted }, limit === size && { color: '#fff' }]}>{size}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        </View>

        <FlatList
          style={{ flex: 1, padding: 16 }}
          data={filteredPurchases}
          keyExtractor={(item) => String(item.id)}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} />}
          ListFooterComponent={renderPaginationControls}
          ListEmptyComponent={
            <Text style={{ textAlign: 'center', marginTop: 20, color: theme.textMuted }}>
              {searchQuery ? 'No purchases match your search.' : (usingCache && !isOnline ? 'No cached purchases available.' : 'No purchases recorded yet.')}
            </Text>
          }
          renderItem={({ item }) => (
            <TouchableOpacity style={[styles.purchaseCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]} onPress={() => handleViewPurchase(item)} activeOpacity={0.7}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.text }}>{item.supplier_name}</Text>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.warning }}>₦{n(item.total_cost).toLocaleString()}</Text>
              </View>
              <Text style={{ fontSize: 13, color: theme.textMuted, marginBottom: 8 }}>{item.item_name}</Text>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 11, color: theme.textMuted }}>{new Date(item.purchase_date || Date.now()).toLocaleDateString()}</Text>
                <View style={[{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4 }, item.payment_status === 'PAID' ? { backgroundColor: theme.badgeGreen } : item.payment_status === 'PARTIAL' ? { backgroundColor: theme.badgeOrange } : { backgroundColor: theme.badgeRed }]}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: theme.text }}>{item.payment_status}</Text>
                </View>
              </View>
              {item.payment_status === 'PARTIAL' && (
                <Text style={{ fontSize: 12, color: theme.danger, marginTop: 8, fontWeight: '600' }}>Balance: ₦{n(item.balance_remaining).toLocaleString()}</Text>
              )}
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 8 }}>
                <Text style={{ fontSize: 12, color: theme.primary, fontWeight: '600' }}>Tap to view details</Text>
              </View>
            </TouchableOpacity>
          )}
        />
      </View>

      <Modal visible={!!selectedPurchase} animationType="slide" transparent={true}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: theme.cardBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, height: '85%', padding: 20 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <Text style={{ fontSize: 20, fontWeight: 'bold', color: theme.text }}>Purchase Details</Text>
              <TouchableOpacity onPress={() => setSelectedPurchase(null)}>
                <Ionicons name="close" size={24} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            {selectedPurchase && (
              <ScrollView showsVerticalScrollIndicator={false}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16 }}>
                  <View>
                    <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 4 }}>Supplier</Text>
                    <Text style={{ fontSize: 16, fontWeight: '600', color: theme.text }}>{selectedPurchase.supplier_name || 'Unknown'}</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 4 }}>Date</Text>
                    <Text style={{ fontSize: 14, color: theme.text }}>{new Date(selectedPurchase.purchase_date || Date.now()).toLocaleDateString()}</Text>
                  </View>
                </View>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.text, marginTop: 16, marginBottom: 12 }}>Items Purchased</Text>
                <View style={{ borderWidth: 1, borderColor: theme.border, borderRadius: 12, overflow: 'hidden' }}>
                  <View style={{ flexDirection: 'row', backgroundColor: theme.inputBg, padding: 12 }}>
                    <Text style={{ flex: 2, fontSize: 12, fontWeight: 'bold', color: theme.textMuted }}>Item</Text>
                    <Text style={{ flex: 1, fontSize: 12, fontWeight: 'bold', color: theme.textMuted, textAlign: 'center' }}>Qty</Text>
                    <Text style={{ flex: 1.5, fontSize: 12, fontWeight: 'bold', color: theme.textMuted, textAlign: 'right' }}>Unit Cost</Text>
                    <Text style={{ flex: 1.5, fontSize: 12, fontWeight: 'bold', color: theme.textMuted, textAlign: 'right' }}>Total</Text>
                  </View>
                  {selectedPurchase.items.length === 0 ? (
                    <Text style={{ padding: 16, textAlign: 'center', color: theme.textMuted }}>No item breakdown available.</Text>
                  ) : (
                    selectedPurchase.items.map((item, idx) => {
                      const qty = n(item.quantity);
                      const unitCost = n(item.unitCost ?? item.unit_cost);
                      const lineTotal = n(item.total ?? (qty * unitCost));
                      return (
                        <View key={idx} style={{ flexDirection: 'row', padding: 12, borderTopWidth: 1, borderTopColor: theme.border }}>
                          <Text style={{ flex: 2, fontSize: 14, color: theme.text }}>{item.name}</Text>
                          <Text style={{ flex: 1, fontSize: 14, color: theme.text, textAlign: 'center' }}>{qty}</Text>
                          <Text style={{ flex: 1.5, fontSize: 14, color: theme.text, textAlign: 'right' }}>₦{unitCost.toLocaleString()}</Text>
                          <Text style={{ flex: 1.5, fontSize: 14, fontWeight: 'bold', color: theme.text, textAlign: 'right' }}>₦{lineTotal.toLocaleString()}</Text>
                        </View>
                      );
                    })
                  )}
                </View>
                <View style={{ marginTop: 16, padding: 16, backgroundColor: theme.background, borderRadius: 12 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                    <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.text }}>Total Purchase Cost</Text>
                    <Text style={{ fontSize: 20, fontWeight: 'bold', color: theme.warning }}>₦{n(selectedPurchase.total_cost).toLocaleString()}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                    <Text style={{ fontSize: 14, color: theme.textMuted }}>Amount Paid</Text>
                    <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.success }}>₦{n(selectedPurchase.amount_paid).toLocaleString()}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                    <Text style={{ fontSize: 14, color: theme.textMuted }}>Balance Owed</Text>
                    <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.danger }}>₦{n(selectedPurchase.balance_remaining).toLocaleString()}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontSize: 14, color: theme.textMuted }}>Status</Text>
                    <Text style={{ fontSize: 14, fontWeight: 'bold', color: selectedPurchase.payment_status === 'PAID' ? theme.success : theme.danger }}>{selectedPurchase.payment_status}</Text>
                  </View>
                </View>
                <View style={{ height: 40 }} />
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 20, paddingTop: 50 },
  title: { fontSize: 20, fontWeight: 'bold' },
  purchaseCard: { padding: 16, borderRadius: 12, marginBottom: 12, borderWidth: 1, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2 },
});