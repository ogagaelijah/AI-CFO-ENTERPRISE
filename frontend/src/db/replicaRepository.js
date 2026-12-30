// frontend/src/db/replicaRepository.js
// v1.2.0 — Expenses replica (localDB v4): pullExpenses (?since=
//          incremental, watermark key 'expenses', tombstone deletes
//          local row), getExpensesFromReplica (page/limit/category/
//          date-range + summary computed over all local rows),
//          upsertExpenseIntoReplica, deleteExpenseFromReplica.
// v1.1.2 — Debtors: carry last_payment_amount through applyDebtorsPage
//          and normalizeDebtor. pullDebtors backfills once when a
//          debtor has last_payment_date but last_payment_amount is
//          undefined (pre-v1.1.2 rows); null = truly no payment.
// v1.1.1 — Debtors: carry created_at + phone through applyDebtorsPage
//          and normalizeDebtor (were dropped, Created showed N/A).
//          pullDebtors self-heals: if any local debtor lacks
//          created_at, pull once from epoch to backfill, then
//          incremental resumes. normalizeDebtor exposes synced.
// v1.1.0 — Sale void/reversal (migration 045): lifecycle fields carried
//          through applySalesPage + normalizeSale (lifecycle_status
//          defaults ACTIVE for pre-v3 replica rows, void_reason,
//          voided_at/by, reversed_at/by, reversal_payment_id).
//          Adds upsertSaleIntoReplica for void/approve responses.
// v1.0.3 — Inventory packs canonicalized to snake_case
//          (pack_name/selling_price) in normalizeItem and
//          applyInventoryPage; normalizeItem exposes synced.
//          Fixes offline pack selling price showing 0 in sale modal.
// v1.0.2 — Customers: delete temp replica row when real row with same
//          client_id arrives in pull; self-heal stale temp on read;
//          normalizeCustomer now exposes synced.
// v1.0.1 — Phase M6-W: web replica read/pull layer. Mirrors mobile
//          replicaRepository.js v1.2.0, translated to Dexie.
//          - pullInventory / pullCustomers / pullSales / pullDebtors:
//            ?since= incremental, expanding window (500 → 10000), serverTime
//            watermark (set only after the full pull), tombstone (deleted_at)
//            deletes the local row, seenIds dedupe.
//          - Sales watermark key = 'sales' (web) — table = salesHistory.
//          - Debtors: no hasMore on the since path (debtorRoutes v1.4.1) →
//            terminate on returned.length < limit.
//          - Read helpers + upsertDebtorIntoReplica.
//          - v1.0.1 fixes: parse string-JSON packs/metadata/items on apply
//            (mobile parity, no silent [] / {}), id type coercion in getById
//            helpers (Dexie "5" !== 5, SQLite coerced), numeric id tie-break
//            in sales history sort.
//          No optimistic delta helpers here (inline in screens/syncService).

import api from '../services/api';
import { db, getSyncMeta, setSyncMeta } from './localDB';

const INITIAL_LIMIT = 500;
const MAX_LIMIT = 10000;
const EPOCH = '1970-01-01T00:00:00.000Z';

// ── Helpers (v1.0.1) ──────────────────────────────────────────────────
// Server may return JSON fields as string or parsed — mobile handled both.
function parseJsonArray(value) {
  try {
    const v = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function parseJsonObject(value) {
  try {
    const v = typeof value === 'string' ? JSON.parse(value) : value;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
// Canonical pack shape: snake_case, matching server rows.
// Accepts camelCase from offline temp rows (packName/sellingPrice).
function normalizePacks(value) {
  return parseJsonArray(value).map((p) => ({
    ...(p?.id != null ? { id: p.id } : {}),
    pack_name: p?.pack_name ?? p?.packName ?? '',
    multiplier: Number(p?.multiplier) || 1,
    selling_price: Number(p?.selling_price ?? p?.sellingPrice) || 0,
  }));
}
// Dexie primary key is type-sensitive: get("5") misses numeric id 5.
// SQLite coerced, so mobile never hit this. Try both.
async function getByIdCoerced(table, id) {
  let row = await table.get(id);
  if (!row && id != null && String(id).trim() !== '' && !Number.isNaN(Number(id))) {
    row = await table.get(Number(id));
  }
  if (!row && typeof id === 'number') {
    row = await table.get(String(id));
  }
  return row || null;
}

// ───────────────────────────── Inventory ─────────────────────────────
function normalizeItem(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    item_name: row.item_name,
    base_unit: row.base_unit,
    quantity: Number(row.quantity) || 0,
    cost_price: Number(row.cost_price) || 0,
    selling_price: Number(row.selling_price) || 0,
    reorder_level: Number(row.reorder_level ?? 5) || 0,
    packs: normalizePacks(row.packs),
    client_id: row.client_id,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
    synced: row.synced ?? 1,
  };
}

async function applyInventoryPage(items) {
  if (!items || items.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.transaction('rw', db.inventory, async () => {
    for (const item of items) {
      if (item.deleted_at) {
        await db.inventory.delete(item.id);
        deleted++;
        continue;
      }
      await db.inventory.put({
        id: item.id,
        business_id: item.business_id ?? null,
        item_name: item.item_name ?? '',
        base_unit: item.base_unit ?? 'Piece',
        quantity: Number(item.quantity) || 0,
        cost_price: Number(item.cost_price) || 0,
        selling_price: Number(item.selling_price) || 0,
        reorder_level: Number(item.reorder_level ?? 5) || 0,
        packs: normalizePacks(item.packs),
        client_id: item.client_id ?? item.clientId ?? null,
        updated_at: item.updated_at ?? null,
        deleted_at: null,
        synced: 1,
      });
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullInventory() {
  const meta = await getSyncMeta('inventory');
  const since = meta.last_pull_at || EPOCH;

  let limit = INITIAL_LIMIT;
  let totalUpserted = 0, totalDeleted = 0;
  let serverTime = null;
  const seenIds = new Set();

  while (true) {
    const response = await api.get(
      `/inventory?since=${encodeURIComponent(since)}&limit=${limit}&offset=0`
    );
    const res = response.data;
    if (!res?.success) throw new Error(res?.message || 'Inventory pull failed');

    const items = Array.isArray(res.data) ? res.data : [];
    serverTime = res.serverTime || serverTime;

    const fresh = items.filter((it) => {
      if (it?.deleted_at) return true;
      if (seenIds.has(it.id)) return false;
      seenIds.add(it.id);
      return true;
    });

    const { upserted, deleted } = await applyInventoryPage(fresh);
    totalUpserted += upserted;
    totalDeleted += deleted;

    if (!res.hasMore) break;
    if (limit >= MAX_LIMIT) {
      throw new Error('Inventory pull exceeded max window (10000). Retry later.');
    }
    limit = Math.min(limit * 2, MAX_LIMIT);
  }

  if (serverTime) {
    await setSyncMeta('inventory', { last_pull_at: serverTime });
  }

  return { upserted: totalUpserted, deleted: totalDeleted, serverTime };
}

export async function getInventoryFromReplica({ search = '' } = {}) {
  const term = String(search || '').trim().toLowerCase();
  const rows = await db.inventory.toArray();
  const filtered = rows
    .filter(r => !r.deleted_at)
    .filter(r => !term || String(r.item_name || '').toLowerCase().includes(term));
  filtered.sort((a, b) => String(a.item_name || '').localeCompare(String(b.item_name || '')));
  return filtered.map(normalizeItem);
}

export async function getInventoryItemFromReplica(id) {
  const row = await getByIdCoerced(db.inventory, id);
  if (!row || row.deleted_at) return null;
  return normalizeItem(row);
}

export async function getLowStockFromReplica(threshold = 5) {
  const rows = await db.inventory.toArray();
  const filtered = rows
    .filter(r => !r.deleted_at)
    .filter(r => (Number(r.quantity) || 0) <= threshold);
  filtered.sort((a, b) => (Number(a.quantity) || 0) - (Number(b.quantity) || 0));
  return filtered.map(normalizeItem);
}

// ───────────────────────────── Customers ─────────────────────────────
function normalizeCustomer(row) {
  let metadata = {};
  try {
    metadata = row.metadata
      ? (typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata)
      : {};
  } catch { metadata = {}; }
  return {
    id: row.id,
    business_id: row.business_id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    address: row.address,
    type: row.type || 'CUSTOMER',
    notes: row.notes || '',
    metadata,
    client_id: row.client_id,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
    synced: row.synced ?? 1,
  };
}

async function applyCustomersPage(customers) {
  if (!customers || customers.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.transaction('rw', db.customers, async () => {
    for (const c of customers) {
      if (c.deleted_at) {
        await db.customers.delete(c.id);
        deleted++;
        continue;
      }
      const cid = c.client_id ?? c.clientId ?? null;
      if (cid) {
        const temps = await db.customers.where('client_id').equals(cid).toArray();
        for (const t of temps) {
          if (t.id !== c.id && (Number(t.id) < 0 || Number(t.synced) === 0)) {
            await db.customers.delete(t.id);
          }
        }
      }
      await db.customers.put({
        id: c.id,
        business_id: c.business_id ?? null,
        name: c.name ?? '',
        phone: c.phone ?? null,
        email: c.email ?? null,
        address: c.address ?? null,
        type: c.type || 'CUSTOMER',
        notes: c.notes ?? '',
        metadata: parseJsonObject(c.metadata),
        client_id: c.client_id ?? c.clientId ?? null,
        updated_at: c.updated_at ?? null,
        deleted_at: null,
        synced: 1,
      });
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullCustomers() {
  const meta = await getSyncMeta('customers');
  const since = meta.last_pull_at || EPOCH;

  let limit = INITIAL_LIMIT;
  let totalUpserted = 0, totalDeleted = 0;
  let serverTime = null;
  const seenIds = new Set();

  while (true) {
    const response = await api.get(
      `/customers?since=${encodeURIComponent(since)}&limit=${limit}&offset=0`
    );
    const res = response.data;
    if (!res?.success) throw new Error(res?.message || 'Customers pull failed');

    const customers = Array.isArray(res.customers) ? res.customers
      : (Array.isArray(res.data) ? res.data
      : (Array.isArray(res.data?.customers) ? res.data.customers : []));

    serverTime = res.serverTime || serverTime;

    const fresh = customers.filter((c) => {
      if (c?.deleted_at) return true;
      if (seenIds.has(c.id)) return false;
      seenIds.add(c.id);
      return true;
    });

    const { upserted, deleted } = await applyCustomersPage(fresh);
    totalUpserted += upserted;
    totalDeleted += deleted;

    if (!res.hasMore) break;
    if (limit >= MAX_LIMIT) {
      throw new Error('Customers pull exceeded max window (10000). Retry later.');
    }
    limit = Math.min(limit * 2, MAX_LIMIT);
  }

  if (serverTime) {
    await setSyncMeta('customers', { last_pull_at: serverTime });
  }

  return { upserted: totalUpserted, deleted: totalDeleted, serverTime };
}

export async function getCustomersFromReplica() {
  const rows = await db.customers.toArray();
  const realClientIds = new Set(
    rows
      .filter(r => !r.deleted_at && Number(r.id) > 0 && r.client_id)
      .map(r => r.client_id)
  );
  const staleTemps = rows.filter(r =>
    r.client_id &&
    realClientIds.has(r.client_id) &&
    (Number(r.id) < 0 || Number(r.synced) === 0)
  );
  for (const t of staleTemps) {
    await db.customers.delete(t.id);
  }
  const staleIds = new Set(staleTemps.map(t => t.id));
  const filtered = rows.filter(r => !r.deleted_at && !staleIds.has(r.id));
  filtered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  return filtered.map(normalizeCustomer);
}

export async function getCustomerByIdFromReplica(id) {
  const row = await getByIdCoerced(db.customers, id);
  if (!row || row.deleted_at) return null;
  return normalizeCustomer(row);
}

// ───────────────────────────── Sales ─────────────────────────────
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

// Single-row upsert — apply data.sale from a void/approve response
// without a full pull, so badges update immediately.
export async function upsertSaleIntoReplica(sale) {
  if (!sale || sale.id == null) return null;
  await applySalesPage([sale]);
  return getSaleDetailFromReplica(sale.id);
}

// ───────────────────────────── Debtors ─────────────────────────────
function normalizeDebtor(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    customer_name: row.customer_name,
    customer_id: row.customer_id,
    customer_type: row.customer_type || 'CUSTOMER',
    phone: row.phone ?? null,
    total_owed: Number(row.total_owed) || 0,
    amount_paid: Number(row.amount_paid) || 0,
    balance_remaining: Number(row.balance_remaining) || 0,
    status: row.status || 'ACTIVE',
    due_date: row.due_date,
    last_payment_date: row.last_payment_date,
    // ★ v1.1.2
    last_payment_amount:
      row.last_payment_amount != null ? Number(row.last_payment_amount) : null,
    reference_type: row.reference_type,
    reference_id: row.reference_id,
    notes: row.notes || '',
    client_id: row.client_id,
    created_at: row.created_at ?? row.createdAt ?? null,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
    synced: row.synced ?? 1,
  };
}

async function applyDebtorsPage(debtors) {
  if (!debtors || debtors.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.transaction('rw', db.debtors, async () => {
    for (const d of debtors) {
      if (d.deleted_at) {
        await db.debtors.delete(d.id);
        deleted++;
        continue;
      }
      await db.debtors.put({
        id: d.id,
        business_id: d.business_id ?? null,
        customer_name: d.customer_name ?? '',
        customer_id: d.customer_id ?? null,
        customer_type: d.customer_type || 'CUSTOMER',
        phone: d.phone ?? null,
        total_owed: Number(d.total_owed) || 0,
        amount_paid: Number(d.amount_paid) || 0,
        balance_remaining: Number(d.balance_remaining) || 0,
        status: d.status || 'ACTIVE',
        due_date: d.due_date ?? null,
        last_payment_date: d.last_payment_date ?? null,
        // ★ v1.1.2
        last_payment_amount:
          d.last_payment_amount != null ? Number(d.last_payment_amount) : null,
        reference_type: d.reference_type ?? null,
        reference_id: d.reference_id ?? null,
        notes: d.notes ?? '',
        client_id: d.client_id ?? d.clientId ?? null,
        created_at: d.created_at ?? d.createdAt ?? null,
        updated_at: d.updated_at ?? null,
        deleted_at: null,
        synced: 1,
      });
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullDebtors() {
  const meta = await getSyncMeta('debtors');

  // v1.1.1 self-heal: rows saved before created_at was carried
  // will never re-arrive on incremental pull. Backfill once.
  // ★ v1.1.2: same for last_payment_amount (undefined = old row,
  // null = backfilled, truly no payment).
  const localRows = await db.debtors.toArray();
  const needsBackfill = localRows.some(
    (r) =>
      !r.deleted_at &&
      (!r.created_at ||
        (r.last_payment_date && r.last_payment_amount === undefined))
  );

  const since = needsBackfill ? EPOCH : meta.last_pull_at || EPOCH;

  let limit = INITIAL_LIMIT;
  let totalUpserted = 0, totalDeleted = 0;
  let serverTime = null;
  const seenIds = new Set();

  while (true) {
    const response = await api.get(
      `/debtors?since=${encodeURIComponent(since)}&limit=${limit}&offset=0`
    );
    const res = response.data;
    if (!res?.success) throw new Error(res?.message || 'Debtors pull failed');

    // debtorRoutes v1.4.1: { data: { debtors }, serverTime } — no hasMore.
    const debtors = Array.isArray(res.data?.debtors) ? res.data.debtors
      : (Array.isArray(res.data) ? res.data : []);
    serverTime = res.serverTime || serverTime;

    const fresh = debtors.filter((d) => {
      if (d?.deleted_at) return true;
      if (seenIds.has(d.id)) return false;
      seenIds.add(d.id);
      return true;
    });

    const { upserted, deleted } = await applyDebtorsPage(fresh);
    totalUpserted += upserted;
    totalDeleted += deleted;

    // Termination: last page is short (no hasMore on this route).
    if (debtors.length < limit) break;
    if (limit >= MAX_LIMIT) {
      throw new Error('Debtors pull exceeded max window (10000). Retry later.');
    }
    limit = Math.min(limit * 2, MAX_LIMIT);
  }

  if (serverTime) {
    await setSyncMeta('debtors', { last_pull_at: serverTime });
  }

  return { upserted: totalUpserted, deleted: totalDeleted, serverTime };
}

export async function getDebtorsFromReplica({ search = '' } = {}) {
  const term = String(search || '').trim().toLowerCase();
  const rows = await db.debtors.toArray();
  const filtered = rows
    .filter(r => !r.deleted_at)
    .filter(r => !term || String(r.customer_name || '').toLowerCase().includes(term));
  filtered.sort((a, b) => {
    const balCmp = (Number(b.balance_remaining) || 0) - (Number(a.balance_remaining) || 0);
    if (balCmp !== 0) return balCmp;
    return String(a.customer_name || '').localeCompare(String(b.customer_name || ''));
  });
  return filtered.map(normalizeDebtor);
}

export async function getDebtorByIdFromReplica(id) {
  const row = await getByIdCoerced(db.debtors, id);
  if (!row || row.deleted_at) return null;
  return normalizeDebtor(row);
}

// Single-row upsert — apply data.debtor from a payment response without a full pull.
// Tombstone → DELETE, same rule as applyDebtorsPage.
export async function upsertDebtorIntoReplica(debtor) {
  if (!debtor || debtor.id == null) return null;
  await applyDebtorsPage([debtor]);
  return getDebtorByIdFromReplica(debtor.id);
}

// ───────────────────────────── Expenses (v1.2.0) ─────────────────────────────
function normalizeExpense(row) {
  return {
    id: row.id,
    client_id: row.client_id ?? null,
    business_id: row.business_id,
    user_id: row.user_id ?? null,
    category: row.category || 'OTHER',
    amount: Number(row.amount) || 0,
    description: row.description || '',
    date: row.date,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    deleted_at: row.deleted_at ?? null,
    synced: row.synced ?? 1,
  };
}

async function applyExpensesPage(expenses) {
  if (!expenses || expenses.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.transaction('rw', db.expenses, async () => {
    for (const e of expenses) {
      if (e.deleted_at) {
        await db.expenses.delete(e.id);
        deleted++;
        continue;
      }
      await db.expenses.put({
        id: e.id,
        client_id: e.client_id ?? e.clientId ?? null,
        business_id: e.business_id ?? null,
        user_id: e.user_id ?? null,
        category: e.category ?? 'OTHER',
        amount: Number(e.amount) || 0,
        description: e.description ?? null,
        date: e.date ?? null,
        created_at: e.created_at ?? null,
        updated_at: e.updated_at ?? null,
        deleted_at: null,
        synced: 1,
      });
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullExpenses() {
  const meta = await getSyncMeta('expenses');
  const since = meta.last_pull_at || EPOCH;

  let limit = INITIAL_LIMIT;
  let totalUpserted = 0, totalDeleted = 0;
  let serverTime = null;
  const seenIds = new Set();

  while (true) {
    const response = await api.get(
      `/expenses?since=${encodeURIComponent(since)}&limit=${limit}`
    );
    const res = response.data;
    if (!res?.success) throw new Error(res?.message || 'Expenses pull failed');

    // expenseRoutes v1.3.0: { data: { expenses, hasMore }, serverTime }
    const expenses = Array.isArray(res.data?.expenses) ? res.data.expenses
      : (Array.isArray(res.data) ? res.data : []);
    const hasMore = !!(res.data?.hasMore ?? res.hasMore);
    serverTime = res.serverTime || serverTime;

    const fresh = expenses.filter((e) => {
      if (e?.deleted_at) return true;
      if (seenIds.has(e.id)) return false;
      seenIds.add(e.id);
      return true;
    });

    const { upserted, deleted } = await applyExpensesPage(fresh);
    totalUpserted += upserted;
    totalDeleted += deleted;

    if (!hasMore) break;
    if (limit >= MAX_LIMIT) {
      throw new Error('Expenses pull exceeded max window (10000). Retry later.');
    }
    limit = Math.min(limit * 2, MAX_LIMIT);
  }

  if (serverTime) {
    await setSyncMeta('expenses', { last_pull_at: serverTime });
  }

  return { upserted: totalUpserted, deleted: totalDeleted, serverTime };
}

export async function getExpensesFromReplica({ page = 1, limit = 50, category, startDate, endDate } = {}) {
  const rows = (await db.expenses.toArray()).filter((r) => !r.deleted_at);

  const totalAmount = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const summary = {
    total_entries: rows.length,
    total_amount: totalAmount,
    average_amount: rows.length ? totalAmount / rows.length : 0,
    categories_used: new Set(rows.map((r) => r.category)).size,
  };

  let filtered = rows;
  if (category) filtered = filtered.filter((r) => r.category === category);
  if (startDate) filtered = filtered.filter((r) => String(r.date || '') >= startDate);
  if (endDate) filtered = filtered.filter((r) => String(r.date || '') <= endDate);

  const sorted = filtered.sort((a, b) => {
    const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateCmp !== 0) return dateCmp;
    const aNum = Number(a.id), bNum = Number(b.id);
    if (!Number.isNaN(aNum) && !Number.isNaN(bNum)) return bNum - aNum;
    return String(b.id).localeCompare(String(a.id));
  });

  const total = sorted.length;
  const offset = (page - 1) * limit;
  return {
    expenses: sorted.slice(offset, offset + limit).map(normalizeExpense),
    summary,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function getExpenseByIdFromReplica(id) {
  const row = await getByIdCoerced(db.expenses, id);
  if (!row || row.deleted_at) return null;
  return normalizeExpense(row);
}

// Single-row upsert — apply data from a POST/PUT response without a full pull.
// Tombstone → DELETE, same rule as applyExpensesPage.
export async function upsertExpenseIntoReplica(expense) {
  if (!expense || expense.id == null) return null;
  await applyExpensesPage([expense]);
  return getExpenseByIdFromReplica(expense.id);
}

export async function deleteExpenseFromReplica(id) {
  await db.expenses.delete(id);
  if (id != null && String(id).trim() !== '' && !Number.isNaN(Number(id))) {
    await db.expenses.delete(Number(id));
  }
  if (typeof id === 'number') {
    await db.expenses.delete(String(id));
  }
}