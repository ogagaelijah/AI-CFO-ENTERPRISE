// frontend/src/db/replica/sales.js
// v1.0.0 - Split from replicaRepository v1.3.0, verbatim.
//          pullSales (?since= incremental, watermark key 'sales',
//          table salesHistory), history/detail reads,
//          upsertSaleIntoReplica for void/approve responses.

import api from '../../services/api';
import { db, getSyncMeta, setSyncMeta } from '../localDB';
import { INITIAL_LIMIT, MAX_LIMIT, EPOCH, parseJsonArray, getByIdCoerced } from './helpers';

function normalizeSale(row) {
  let items = [];
  try {
    items = row.items
      ? (typeof row.items === 'string' ? JSON.parse(row.items) : row.items)
      : [];
    if (!Array.isArray(items)) items = [];
  } catch { items = []; }

  return {
    id: row.id,
    client_id: row.client_id,
    business_id: row.business_id,
    customer_name: row.customer_name,
    customer_id: row.customer_id,
    customer_type: row.customer_type || 'CUSTOMER',
    item_name: row.item_name,
    items,
    quantity: Number(row.quantity) || 0,
    unit_price: Number(row.unit_price) || 0,
    total_price: Number(row.total_price) || 0,
    unit_cost: Number(row.unit_cost) || 0,
    cogs: Number(row.cogs) || 0,
    gross_profit: Number(row.gross_profit) || 0,
    margin_percentage: Number(row.margin_percentage) || 0,
    amount_paid: Number(row.amount_paid) || 0,
    balance_remaining: Number(row.balance_remaining) || 0,
    payment_status: row.payment_status || 'UNPAID',
    sale_date: row.sale_date,
    invoice_no: row.invoice_no,
    notes: row.notes || '',
    base_qty: Number(row.base_qty) || 0,
    sold_unit: row.sold_unit || 'Piece',
    unit_multiplier: Number(row.unit_multiplier) || 1,
    lifecycle_status: row.lifecycle_status || 'ACTIVE',
    void_reason: row.void_reason ?? null,
    voided_at: row.voided_at ?? null,
    voided_by: row.voided_by ?? null,
    reversed_at: row.reversed_at ?? null,
    reversed_by: row.reversed_by ?? null,
    reversal_payment_id: row.reversal_payment_id ?? null,
    updated_at: row.updated_at,
  };
}

async function applySalesPage(sales) {
  if (!sales || sales.length === 0) return { upserted: 0 };
  let upserted = 0;

  await db.transaction('rw', db.salesHistory, async () => {
    for (const s of sales) {
      await db.salesHistory.put({
        id: s.id,
        client_id: s.client_id ?? s.clientId ?? null,
        business_id: s.business_id ?? null,
        customer_name: s.customer_name ?? null,
        customer_id: s.customer_id ?? null,
        customer_type: s.customer_type ?? 'CUSTOMER',
        item_name: s.item_name ?? '',
        items: parseJsonArray(s.items),
        quantity: Number(s.quantity) || 0,
        unit_price: Number(s.unit_price) || 0,
        total_price: Number(s.total_price) || 0,
        unit_cost: Number(s.unit_cost) || 0,
        cogs: Number(s.cogs) || 0,
        gross_profit: Number(s.gross_profit) || 0,
        margin_percentage: Number(s.margin_percentage) || 0,
        amount_paid: Number(s.amount_paid) || 0,
        balance_remaining: Number(s.balance_remaining) || 0,
        payment_status: s.payment_status ?? 'UNPAID',
        sale_date: s.sale_date ?? null,
        invoice_no: s.invoice_no ?? null,
        notes: s.notes ?? null,
        base_qty: Number(s.base_qty) || 0,
        sold_unit: s.sold_unit ?? 'Piece',
        unit_multiplier: Number(s.unit_multiplier) || 1,
        lifecycle_status: s.lifecycle_status ?? 'ACTIVE',
        void_reason: s.void_reason ?? null,
        voided_at: s.voided_at ?? null,
        voided_by: s.voided_by ?? null,
        reversed_at: s.reversed_at ?? null,
        reversed_by: s.reversed_by ?? null,
        reversal_payment_id: s.reversal_payment_id ?? null,
        updated_at: s.updated_at ?? null,
      });
      upserted++;
    }
  });

  return { upserted };
}

export async function pullSales() {
  const meta = await getSyncMeta('sales');
  const since = meta.last_pull_at || EPOCH;

  let limit = INITIAL_LIMIT;
  let totalUpserted = 0;
  let serverTime = null;
  const seenIds = new Set();

  while (true) {
    const response = await api.get(
      `/sales?since=${encodeURIComponent(since)}&limit=${limit}&offset=0`
    );
    const res = response.data;
    if (!res?.success) throw new Error(res?.message || 'Sales pull failed');

    const sales = Array.isArray(res.data?.sales) ? res.data.sales
      : (Array.isArray(res.data) ? res.data : []);
    const hasMore = !!(res.data?.hasMore ?? res.hasMore);
    serverTime = res.serverTime || serverTime;

    const fresh = sales.filter((s) => {
      if (seenIds.has(s.id)) return false;
      seenIds.add(s.id);
      return true;
    });

    const { upserted } = await applySalesPage(fresh);
    totalUpserted += upserted;

    if (!hasMore) break;
    if (limit >= MAX_LIMIT) {
      throw new Error('Sales pull exceeded max window (10000). Retry later.');
    }
    limit = Math.min(limit * 2, MAX_LIMIT);
  }

  if (serverTime) {
    await setSyncMeta('sales', { last_pull_at: serverTime });
  }

  return { upserted: totalUpserted, serverTime };
}

export async function getSalesHistoryFromReplica({ page = 1, limit = 20 } = {}) {
  const rows = await db.salesHistory.toArray();
  const sorted = rows.sort((a, b) => {
    const dateCmp = String(b.sale_date || '').localeCompare(String(a.sale_date || ''));
    if (dateCmp !== 0) return dateCmp;
    const aNum = Number(a.id), bNum = Number(b.id);
    if (!Number.isNaN(aNum) && !Number.isNaN(bNum)) return bNum - aNum;
    return String(b.id).localeCompare(String(a.id));
  });
  const total = sorted.length;
  const offset = (page - 1) * limit;
  const pageRows = sorted.slice(offset, offset + limit);
  return {
    sales: pageRows.map(normalizeSale),
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function getSaleDetailFromReplica(id) {
  const row = await getByIdCoerced(db.salesHistory, id);
  return row ? normalizeSale(row) : null;
}

// Single-row upsert, apply data.sale from a void/approve response
// without a full pull, so badges update immediately.
export async function upsertSaleIntoReplica(sale) {
  if (!sale || sale.id == null) return null;
  await applySalesPage([sale]);
  return getSaleDetailFromReplica(sale.id);
}