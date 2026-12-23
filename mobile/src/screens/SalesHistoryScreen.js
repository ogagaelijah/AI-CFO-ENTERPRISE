// mobile/src/screens/SalesHistoryScreen.js
// v3.0.2 — M6: History reads the sqlite sales_history replica (offline-first)
//          + v2.5.2 pending fixes merged.
//          FIX vs v3.0.1: list card now shows Balance for UNPAID as well as
//          PARTIAL (was PARTIAL only). UNPAID owes the full total — hiding it
//          made the biggest debtors look like they owed nothing. Industry
//          standard: PAID → no balance, PARTIAL/UNPAID → show balance_remaining.
//          Preserves v3.0.1: replica list/detail, pullSales on refresh,
//          pending merge, dedupe by clientId, auto-reload, search, pagination,
//          share receipt, COGS/profit/soldUnit detail.

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert, ActivityIndicator, Modal, RefreshControl, FlatList, TextInput } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { shareReceipt } from '../utils/shareReceipt';
import {
  getSalesHistoryFromReplica,
  getSaleDetailFromReplica,
  pullSales,
} from '../db/replicaRepository';

const PAGE_SIZES = [10, 25, 50, 75, 100];

const num = (v) => Number(v) || 0;
const n = (v) => Number(v) || 0;

export const SalesHistoryScreen = () => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { isOnline, queue } = useOffline();

  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);

  const [searchQuery, setSearchQuery] = useState('');

  const [selectedSale, setSelectedSale] = useState(null);
  const [isDetailLoading, setIsDetailLoading] = useState(false);

  const businessName = user?.businessName || user?.business_name || 'AI CFO ENTERPRISE';
  const prevOnlineRef = useRef(isOnline);
  const prevQueueLenRef = useRef(queue.length);

  const fetchSales = useCallback(async (pageNum = 1, currentLimit = limit, showSpinner = true) => {
    if (showSpinner) setLoading(true);
    try {
      if (isOnline) {
        try { await pullSales(); } catch (e) { console.log('[History] pullSales failed, using replica:', e.message); }
      }
      const res = await getSalesHistoryFromReplica({ page: pageNum, limit: currentLimit });
      setSales(res.sales || []);
      setTotalPages(res.totalPages || 1);
      setTotalItems(res.total || 0);
    } catch (e) {
      console.log('[History] replica read failed:', e.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isOnline, limit]);

  useFocusEffect(
    useCallback(() => {
      fetchSales(page, limit);
    }, [fetchSales, page, limit])
  );

  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    const prevQueueLen = prevQueueLenRef.current;
    prevOnlineRef.current = isOnline;
    prevQueueLenRef.current = queue.length;
    if (wasOnline === isOnline && prevQueueLen === queue.length) return;
    if ((!wasOnline && isOnline) || queue.length < prevQueueLen) {
      console.log('[History] Auto-reload: online transition or queue shrank, refetching...');
      fetchSales(page, limit, false);
    }
  }, [isOnline, queue.length, fetchSales, page, limit]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchSales(page, limit);
  };

  const handleLimitChange = (newLimit) => {
    if (newLimit === limit) return;
    setLimit(newLimit);
    setPage(1);
  };

  const handleNextPage = () => { if (page < totalPages) setPage(prev => prev + 1); };
  const handlePrevPage = () => { if (page > 1) setPage(prev => prev - 1); };

  const pendingAsSales = useMemo(() => {
    return (queue || [])
      .filter(q => (q._table || 'pending_sales') === 'pending_sales')
      .map(q => {
        const data = q.data || q;
        const firstItem = (data.items || data._displayItems || [])[0] || {};
        const total = data._displayTotal ?? q._displayTotal ?? data.amountPaid ?? 0;
        const paid = Number(data.amountPaid ?? 0) || 0;
        const status = data.paymentStatus || data.payment_status || 'PAID';
        return {
          id: `pending-${q.id || data.clientId || data.client_id || Math.random()}`,
          _isPending: true,
          customer_name: data.customerName || data.customer_name || 'Walk-in',
          item_name: (data.items || data._displayItems || []).map(i => i.name).join(', ') || firstItem.name || 'Sale',
          total_price: total,
          sale_date: q.createdAt || q.created_at || data.createdAt || new Date().toISOString(),
          payment_status: status,
          balance_remaining: status === 'PAID' ? 0 : Math.max(0, Number(total) - paid),
          amount_paid: paid,
          _pendingRaw: q,
        };
      });
  }, [queue]);

  const combinedSales = useMemo(() => {
    if (page !== 1) return sales;
    const apiClientIds = new Set(sales.map(s => s.client_id || s.clientId).filter(Boolean));
    const filteredPending = pendingAsSales.filter(p => {
      const cid = p._pendingRaw?.data?.clientId || p._pendingRaw?.data?.client_id || p._pendingRaw?.clientId;
      return !cid || !apiClientIds.has(cid);
    });
    return [...filteredPending, ...sales];
  }, [sales, pendingAsSales, page]);

  const filteredSales = useMemo(() => {
    if (!searchQuery.trim()) return combinedSales;
    const lowerQuery = searchQuery.toLowerCase();
    return combinedSales.filter(sale =>
      sale.customer_name?.toLowerCase().includes(lowerQuery) ||
      sale.item_name?.toLowerCase().includes(lowerQuery)
    );
  }, [combinedSales, searchQuery]);

  const handleViewSale = async (saleId) => {
    if (String(saleId).startsWith('pending-')) {
      const pending = combinedSales.find(s => String(s.id) === String(saleId));
      if (pending?._pendingRaw) {
        const data = pending._pendingRaw.data || pending._pendingRaw;
        const displayItems = data._displayItems || data.items || [];
        setSelectedSale({
          id: saleId,
          customer_name: pending.customer_name,
          sale_date: pending.sale_date,
          total_price: pending.total_price,
          payment_status: pending.payment_status,
          balance_remaining: pending.balance_remaining,
          amount_paid: pending.amount_paid,
          items: displayItems.map(i => ({
            name: i.name,
            quantity: i.quantity,
            sellingPrice: i.sellingPrice,
            soldUnit: i.soldUnit,
          })),
          _isPending: true,
        });
        return;
      }
    }

    setIsDetailLoading(true);
    setSelectedSale({ id: saleId });
    try {
      let detail = await getSaleDetailFromReplica(saleId);
      if (!detail && isOnline) {
        try { await pullSales(); } catch (e) { console.log('[History] pullSales (detail) failed:', e.message); }
        detail = await getSaleDetailFromReplica(saleId);
      }
      setSelectedSale(detail || null);
      if (!detail) {
        const row = sales.find(s => String(s.id) === String(saleId));
        setSelectedSale(row ? { ...row, items: row.items || [] } : null);
      }
    } catch (e) {
      console.log('[History] detail error:', e.message);
      const row = sales.find(s => String(s.id) === String(saleId));
      setSelectedSale(row ? { ...row, items: row.items || [] } : null);
    } finally {
      setIsDetailLoading(false);
    }
  };

  const handleShare = () => {
    if (!selectedSale) return;
    shareReceipt(selectedSale, { businessName });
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

  if (loading && sales.length === 0 && pendingAsSales.length === 0) return <View style={[styles.center, { backgroundColor: theme.background }]}><ActivityIndicator size="large" color={theme.primary} /></View>;

  return (
    <>
      <View style={{ flex: 1, backgroundColor: theme.background }}>
        {!isOnline && (
          <View style={{ backgroundColor: theme.warning + '20', borderColor: theme.warning, borderWidth: 1, marginHorizontal: 16, marginTop: 12, padding: 10, borderRadius: 10 }}>
            <Text style={{ color: theme.warning, fontSize: 12, fontWeight: '600', textAlign: 'center' }}>
              Offline — showing local sales.
            </Text>
          </View>
        )}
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
          data={filteredSales}
          keyExtractor={(item) => String(item.id)}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} />}
          ListFooterComponent={renderPaginationControls}
          ListEmptyComponent={
            <Text style={{ textAlign: 'center', marginTop: 20, color: theme.textMuted }}>
              {searchQuery ? 'No sales match your search.' : 'No sales recorded yet.'}
            </Text>
          }
          renderItem={({ item: sale }) => (
            <TouchableOpacity style={[styles.saleCard, { backgroundColor: theme.cardBg, borderColor: sale._isPending ? theme.warning : theme.border, borderWidth: sale._isPending ? 2 : 1 }]} onPress={() => handleViewSale(sale.id)} activeOpacity={0.7}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.text }}>{sale.customer_name}</Text>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.primary }}>₦{num(sale.total_price).toLocaleString()}</Text>
              </View>
              <Text style={{ fontSize: 13, color: theme.textMuted, marginBottom: 8 }}>{sale.item_name}</Text>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontSize: 11, color: theme.textMuted }}>{new Date(sale.sale_date).toLocaleDateString()} {new Date(sale.sale_date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
                <View style={[{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 4 }, sale._isPending ? { backgroundColor: theme.warning } : sale.payment_status === 'PAID' ? { backgroundColor: theme.badgeGreen } : sale.payment_status === 'PARTIAL' ? { backgroundColor: theme.badgeOrange } : { backgroundColor: theme.badgeRed }]}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: sale._isPending ? '#fff' : theme.text }}>{sale._isPending ? 'PENDING • WILL SYNC' : sale.payment_status}</Text>
                </View>
              </View>
              {/* ★ v3.0.2 FIX: show Balance for UNPAID as well as PARTIAL (was PARTIAL only). */}
              {(sale.payment_status === 'PARTIAL' || sale.payment_status === 'UNPAID') && num(sale.balance_remaining) > 0 && (
                <Text style={{ fontSize: 12, color: theme.danger, marginTop: 8, fontWeight: '600' }}>Balance: ₦{num(sale.balance_remaining).toLocaleString()}</Text>
              )}
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 8 }}>
                <Text style={{ fontSize: 12, color: theme.primary, fontWeight: '600' }}>Tap to view items</Text>
              </View>
            </TouchableOpacity>
          )}
        />
      </View>
      <Modal visible={!!selectedSale} animationType="slide" transparent={true}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: theme.cardBg, borderTopLeftRadius: 24, borderTopRightRadius: 24, height: '85%', padding: 20 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <Text style={{ fontSize: 20, fontWeight: 'bold', color: theme.text }}>Sale Details</Text>
              <TouchableOpacity onPress={() => setSelectedSale(null)}>
                <Ionicons name="close" size={24} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
            {isDetailLoading ? (
              <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}><ActivityIndicator size="large" color={theme.primary} /></View>
            ) : selectedSale && selectedSale.customer_name ? (
              <FlatList
                data={selectedSale.items || []}
                keyExtractor={(item, idx) => idx.toString()}
                showsVerticalScrollIndicator={false}
                ListHeaderComponent={
                  <>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16 }}>
                      <View>
                        <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 4 }}>Customer</Text>
                        <Text style={{ fontSize: 16, fontWeight: '600', color: theme.text }}>{selectedSale.customer_name || 'Walk-in'}</Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 12, color: theme.textMuted, marginBottom: 4 }}>Date</Text>
                        <Text style={{ fontSize: 14, color: theme.text }}>{new Date(selectedSale.sale_date).toLocaleDateString()}</Text>
                      </View>
                    </View>
                    {selectedSale._isPending && (
                      <View style={{ backgroundColor: theme.warning + '20', padding: 10, borderRadius: 10, marginBottom: 12 }}>
                        <Text style={{ color: theme.warning, fontSize: 12, fontWeight: '600', textAlign: 'center' }}>Pending — saved offline, will sync when online.</Text>
                      </View>
                    )}
                    {selectedSale.sold_unit && selectedSale.sold_unit !== 'Mixed' && (
                      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                        <View style={{ backgroundColor: theme.primary + '15', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                          <Text style={{ fontSize: 11, color: theme.primary, fontWeight: '600' }}>Sold as: {selectedSale.sold_unit}{num(selectedSale.unit_multiplier) && num(selectedSale.unit_multiplier) !== 1 ? ` (${num(selectedSale.unit_multiplier)}× base)` : ''}</Text>
                        </View>
                        {selectedSale.base_qty !== undefined && selectedSale.base_qty !== null && (
                          <View style={{ backgroundColor: theme.success + '15', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }}>
                            <Text style={{ fontSize: 11, color: theme.success, fontWeight: '600' }}>Base qty: {Number(selectedSale.base_qty)}</Text>
                          </View>
                        )}
                      </View>
                    )}
                    <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.text, marginTop: 16, marginBottom: 12 }}>Items Sold</Text>
                    <View style={{ flexDirection: 'row', backgroundColor: theme.inputBg, padding: 12, borderTopLeftRadius: 12, borderTopRightRadius: 12 }}>
                      <Text style={{ flex: 2, fontSize: 12, fontWeight: 'bold', color: theme.textMuted }}>Item</Text>
                      <Text style={{ flex: 1, fontSize: 12, fontWeight: 'bold', color: theme.textMuted, textAlign: 'center' }}>Qty</Text>
                      <Text style={{ flex: 1.5, fontSize: 12, fontWeight: 'bold', color: theme.textMuted, textAlign: 'right' }}>Price</Text>
                      <Text style={{ flex: 1.5, fontSize: 12, fontWeight: 'bold', color: theme.textMuted, textAlign: 'right' }}>Total</Text>
                    </View>
                  </>
                }
                ListEmptyComponent={<Text style={{ padding: 16, textAlign: 'center', color: theme.textMuted }}>No item details found.</Text>}
                renderItem={({ item }) => {
                  const qty = n(item.quantity);
                  const mult = n(item.unitMultiplier ?? item.unit_multiplier ?? 1);
                  const soldUnit = item.soldUnit || item.sold_unit || null;
                  const unitPrice = n(item.sellingPrice ?? item.selling_price ?? item.unitPrice ?? 0);
                  const lineTotal = item.total !== undefined && item.total !== null ? n(item.total) : qty * unitPrice;
                  const lineCogs = item.cogs !== undefined && item.cogs !== null ? n(item.cogs) : n(item.unitCost ?? item.costPerBase ?? item.cost_price) * (mult || 1) * qty;
                  const lineProfit = item.profit !== undefined && item.profit !== null ? n(item.profit) : lineTotal - lineCogs;
                  return (
                    <View style={{ padding: 12, borderBottomWidth: 1, borderBottomColor: theme.border }}>
                      <View style={{ flexDirection: 'row' }}>
                        <View style={{ flex: 2 }}>
                          <Text style={{ fontSize: 14, color: theme.text }}>{item.name}</Text>
                          {soldUnit && <Text style={{ fontSize: 10, color: '#3B82F6', marginTop: 2 }}>{soldUnit}{mult !== 1 ? ` × ${mult} base` : ''}</Text>}
                        </View>
                        <Text style={{ flex: 1, fontSize: 14, color: theme.text, textAlign: 'center' }}>{qty}</Text>
                        <Text style={{ flex: 1.5, fontSize: 14, color: theme.text, textAlign: 'right' }}>₦{unitPrice.toLocaleString()}</Text>
                        <Text style={{ flex: 1.5, fontSize: 14, fontWeight: 'bold', color: theme.text, textAlign: 'right' }}>₦{lineTotal.toLocaleString()}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
                        <Text style={{ fontSize: 10, color: theme.textMuted }}>{mult !== 1 ? `${qty} × ${mult} = ${qty * mult} base` : `${qty} base`}</Text>
                        <Text style={{ fontSize: 10, color: theme.textMuted }}>COGS ₦{lineCogs.toLocaleString()} · Profit ₦{lineProfit.toLocaleString()}</Text>
                      </View>
                    </View>
                  );
                }}
                ListFooterComponent={
                  <>
                    <View style={{ marginTop: 16, padding: 16, backgroundColor: theme.background, borderRadius: 12 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                        <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.text }}>Total Amount</Text>
                        <Text style={{ fontSize: 20, fontWeight: 'bold', color: theme.primary }}>₦{num(selectedSale.total_price).toLocaleString()}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                        <Text style={{ fontSize: 14, color: theme.textMuted }}>Total COGS</Text>
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: theme.warning }}>₦{n(selectedSale.cogs).toLocaleString()}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                        <Text style={{ fontSize: 14, color: theme.textMuted }}>Profit</Text>
                        <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.success }}>₦{n(selectedSale.gross_profit).toLocaleString()}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                        <Text style={{ fontSize: 14, color: theme.textMuted }}>Status</Text>
                        <Text style={{ fontSize: 14, fontWeight: 'bold', color: selectedSale.payment_status === 'PAID' ? theme.success : theme.danger }}>{selectedSale.payment_status}</Text>
                      </View>
                    </View>
                    <TouchableOpacity style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: theme.primary, paddingVertical: 14, borderRadius: 12, marginTop: 16 }} onPress={handleShare} activeOpacity={0.8}>
                      <Ionicons name="share-social" size={20} color="#fff" />
                      <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 16 }}>Share Receipt</Text>
                    </TouchableOpacity>
                    <Text style={{ fontSize: 16, fontWeight: 'bold', color: theme.text, marginTop: 24, marginBottom: 12 }}>Notes</Text>
                    {selectedSale.notes ? (
                      <View style={{ padding: 16, backgroundColor: theme.inputBg, borderRadius: 8 }}><Text style={{ fontSize: 14, color: theme.text }}>{selectedSale.notes}</Text></View>
                    ) : (<Text style={{ fontSize: 14, color: theme.textMuted }}>No notes added to this sale.</Text>)}
                    <View style={{ height: 40 }} />
                  </>
                }
              />
            ) : (
              <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 }}>
                <Ionicons name="cloud-offline-outline" size={48} color={theme.textMuted} />
                <Text style={{ marginTop: 12, color: theme.textMuted, textAlign: 'center' }}>{isOnline ? 'Could not load sale details.' : 'Sale details not available offline.'}</Text>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  saleCard: { padding: 16, borderRadius: 12, marginBottom: 12, borderWidth: 1, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 4, elevation: 2 },
});