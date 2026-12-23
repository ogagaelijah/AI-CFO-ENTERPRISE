// mobile/src/db/replicaRepository.js
// v1.2.0 — M7: pull debtors (incremental, same pattern as inventory/customers).
//          - pullDebtors: GET /debtors?since=&limit= (expanding window) → upsert debtors;
//            tombstone (deleted_at) → DELETE row. Watermark = serverTime.
//            Response shape is { success, data: { debtors }, serverTime } — NO hasMore
//            (debtorRoutes v1.4.1 removed it). Termination: returned.length < limit.
//          - Read helpers: getDebtorsFromReplica, getDebtorByIdFromReplica.
//          - upsertDebtorIntoReplica(debtor): single-row upsert for syncService /
//            DebtorsScreen to apply data.debtor from a payment response.
//          Preserves v1.1.0: pullInventory / pullCustomers / pullSales (incl. their
//          existing hasMore handling — those routes still send it), all normalize /
//          apply helpers, all existing read helpers, EPOCH first pull, watermark
//          only after full pull, packs JSON.

import { getDb, getSyncMeta, setSyncMeta } from './sqlite';
import api from '../services/api';

const INITIAL_LIMIT = 500;
const MAX_LIMIT = 10000;
const EPOCH = '1970-01-01T00:00:00.000Z';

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
    packs: (() => {
      try {
        const p = typeof row.packs === 'string' ? JSON.parse(row.packs) : row.packs;
        return Array.isArray(p) ? p.map(pack => ({
          ...pack,
          multiplier: Number(pack.multiplier) || 1,
          selling_price: Number(pack.selling_price) || 0,
        })) : [];
      } catch { return []; }
    })(),
    client_id: row.client_id,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

async function applyInventoryPage(db, items) {
  if (!items || items.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.withTransactionAsync(async () => {
    for (const item of items) {
      if (item.deleted_at) {
        await db.runAsync('DELETE FROM inventory WHERE id = ?', [item.id]);
        deleted++;
        continue;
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
          item.updated_at ?? null,
        ]
      );
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullInventory() {
  const db = await getDb();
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

    const { upserted, deleted } = await applyInventoryPage(db, fresh);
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
  const db = await getDb();
  const term = String(search || '').trim();
  let rows;
  if (term) {
    rows = await db.getAllAsync(
      `SELECT * FROM inventory WHERE deleted_at IS NULL AND item_name LIKE ? ORDER BY item_name ASC`,
      [`%${term}%`]
    );
  } else {
    rows = await db.getAllAsync(
      `SELECT * FROM inventory WHERE deleted_at IS NULL ORDER BY item_name ASC`
    );
  }
  return rows.map(normalizeItem);
}

export async function getInventoryItemFromReplica(id) {
  const db = await getDb();
  const row = await db.getFirstAsync(
    `SELECT * FROM inventory WHERE id = ? AND deleted_at IS NULL`,
    [id]
  );
  return row ? normalizeItem(row) : null;
}

export async function getLowStockFromReplica(threshold = 5) {
  const db = await getDb();
  const rows = await db.getAllAsync(
    `SELECT * FROM inventory WHERE deleted_at IS NULL AND quantity <= ? ORDER BY quantity ASC`,
    [threshold]
  );
  return rows.map(normalizeItem);
}

// ───────────────────────────── Customers ─────────────────────────────
function normalizeCustomer(row) {
  let metadata = {};
  try { metadata = row.metadata ? (typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata) : {}; } catch { metadata = {}; }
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
  };
}

async function applyCustomersPage(db, customers) {
  if (!customers || customers.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.withTransactionAsync(async () => {
    for (const c of customers) {
      if (c.deleted_at) {
        await db.runAsync('DELETE FROM customers WHERE id = ?', [c.id]);
        deleted++;
        continue;
      }
      await db.runAsync(
        `INSERT INTO customers
           (id, business_id, name, phone, email, address, type, notes, metadata,
            client_id, updated_at, deleted_at, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)
         ON CONFLICT(id) DO UPDATE SET
           business_id = excluded.business_id,
           name = excluded.name,
           phone = excluded.phone,
           email = excluded.email,
           address = excluded.address,
           type = excluded.type,
           notes = excluded.notes,
           metadata = excluded.metadata,
           client_id = excluded.client_id,
           updated_at = excluded.updated_at,
           deleted_at = NULL,
           synced = 1`,
        [
          c.id,
          c.business_id ?? null,
          c.name ?? '',
          c.phone ?? null,
          c.email ?? null,
          c.address ?? null,
          c.type || 'CUSTOMER',
          c.notes ?? '',
          JSON.stringify(c.metadata || {}),
          c.client_id ?? c.clientId ?? null,
          c.updated_at ?? null,
        ]
      );
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullCustomers() {
  const db = await getDb();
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

    const { upserted, deleted } = await applyCustomersPage(db, fresh);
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
  const db = await getDb();
  const rows = await db.getAllAsync(
    `SELECT * FROM customers WHERE deleted_at IS NULL ORDER BY name ASC`
  );
  return rows.map(normalizeCustomer);
}

export async function getCustomerByIdFromReplica(id) {
  const db = await getDb();
  const row = await db.getFirstAsync(
    `SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL`,
    [id]
  );
  return row ? normalizeCustomer(row) : null;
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
    updated_at: row.updated_at,
  };
}

async function applySalesPage(db, sales) {
  if (!sales || sales.length === 0) return { upserted: 0 };
  let upserted = 0;

  await db.withTransactionAsync(async () => {
    for (const s of sales) {
      await db.runAsync(
        `INSERT INTO sales_history
           (id, client_id, business_id, customer_name, customer_id, customer_type,
            item_name, items, quantity, unit_price, total_price, unit_cost, cogs,
            gross_profit, margin_percentage, amount_paid, balance_remaining,
            payment_status, sale_date, invoice_no, notes, base_qty, sold_unit,
            unit_multiplier, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           client_id = excluded.client_id,
           customer_name = excluded.customer_name,
           customer_id = excluded.customer_id,
           customer_type = excluded.customer_type,
           item_name = excluded.item_name,
           items = excluded.items,
           quantity = excluded.quantity,
           unit_price = excluded.unit_price,
           total_price = excluded.total_price,
           unit_cost = excluded.unit_cost,
           cogs = excluded.cogs,
           gross_profit = excluded.gross_profit,
           margin_percentage = excluded.margin_percentage,
           amount_paid = excluded.amount_paid,
           balance_remaining = excluded.balance_remaining,
           payment_status = excluded.payment_status,
           sale_date = excluded.sale_date,
           invoice_no = excluded.invoice_no,
           notes = excluded.notes,
           base_qty = excluded.base_qty,
           sold_unit = excluded.sold_unit,
           unit_multiplier = excluded.unit_multiplier,
           updated_at = excluded.updated_at`,
        [
          s.id,
          s.client_id ?? s.clientId ?? null,
          s.business_id ?? null,
          s.customer_name ?? null,
          s.customer_id ?? null,
          s.customer_type ?? 'CUSTOMER',
          s.item_name ?? '',
          typeof s.items === 'string' ? s.items : JSON.stringify(s.items || []),
          Number(s.quantity) || 0,
          Number(s.unit_price) || 0,
          Number(s.total_price) || 0,
          Number(s.unit_cost) || 0,
          Number(s.cogs) || 0,
          Number(s.gross_profit) || 0,
          Number(s.margin_percentage) || 0,
          Number(s.amount_paid) || 0,
          Number(s.balance_remaining) || 0,
          s.payment_status ?? 'UNPAID',
          s.sale_date ?? null,
          s.invoice_no ?? null,
          s.notes ?? null,
          Number(s.base_qty) || 0,
          s.sold_unit ?? 'Piece',
          Number(s.unit_multiplier) || 1,
          s.updated_at ?? null,
        ]
      );
      upserted++;
    }
  });

  return { upserted };
}

export async function pullSales() {
  const db = await getDb();
  const meta = await getSyncMeta('sales_history');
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

    const { upserted } = await applySalesPage(db, fresh);
    totalUpserted += upserted;

    if (!hasMore) break;
    if (limit >= MAX_LIMIT) {
      throw new Error('Sales pull exceeded max window (10000). Retry later.');
    }
    limit = Math.min(limit * 2, MAX_LIMIT);
  }

  if (serverTime) {
    await setSyncMeta('sales_history', { last_pull_at: serverTime });
  }

  return { upserted: totalUpserted, serverTime };
}

export async function getSalesHistoryFromReplica({ page = 1, limit = 20 } = {}) {
  const db = await getDb();
  const totalRow = await db.getFirstAsync(`SELECT COUNT(*) AS c FROM sales_history`);
  const total = Number(totalRow?.c) || 0;
  const offset = (page - 1) * limit;
  const rows = await db.getAllAsync(
    `SELECT * FROM sales_history ORDER BY sale_date DESC, id DESC LIMIT ? OFFSET ?`,
    [limit, offset]
  );
  return {
    sales: rows.map(normalizeSale),
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function getSaleDetailFromReplica(id) {
  const db = await getDb();
  const row = await db.getFirstAsync(`SELECT * FROM sales_history WHERE id = ?`, [id]);
  return row ? normalizeSale(row) : null;
}

// ───────────────────────────── Debtors (M7) ─────────────────────────────
function normalizeDebtor(row) {
  return {
    id: row.id,
    business_id: row.business_id,
    customer_name: row.customer_name,
    customer_id: row.customer_id,
    customer_type: row.customer_type || 'CUSTOMER',
    total_owed: Number(row.total_owed) || 0,
    amount_paid: Number(row.amount_paid) || 0,
    balance_remaining: Number(row.balance_remaining) || 0,
    status: row.status || 'ACTIVE',
    due_date: row.due_date,
    last_payment_date: row.last_payment_date,
    reference_type: row.reference_type,
    reference_id: row.reference_id,
    notes: row.notes || '',
    client_id: row.client_id,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

async function applyDebtorsPage(db, debtors) {
  if (!debtors || debtors.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.withTransactionAsync(async () => {
    for (const d of debtors) {
      if (d.deleted_at) {
        await db.runAsync('DELETE FROM debtors WHERE id = ?', [d.id]);
        deleted++;
        continue;
      }
      await db.runAsync(
        `INSERT INTO debtors
           (id, business_id, customer_name, customer_id, customer_type,
            total_owed, amount_paid, balance_remaining, status, due_date,
            last_payment_date, reference_type, reference_id, notes,
            client_id, updated_at, deleted_at, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)
         ON CONFLICT(id) DO UPDATE SET
           business_id = excluded.business_id,
           customer_name = excluded.customer_name,
           customer_id = excluded.customer_id,
           customer_type = excluded.customer_type,
           total_owed = excluded.total_owed,
           amount_paid = excluded.amount_paid,
           balance_remaining = excluded.balance_remaining,
           status = excluded.status,
           due_date = excluded.due_date,
           last_payment_date = excluded.last_payment_date,
           reference_type = excluded.reference_type,
           reference_id = excluded.reference_id,
           notes = excluded.notes,
           client_id = excluded.client_id,
           updated_at = excluded.updated_at,
           deleted_at = NULL,
           synced = 1`,
        [
          d.id,
          d.business_id ?? null,
          d.customer_name ?? '',
          d.customer_id ?? null,
          d.customer_type || 'CUSTOMER',
          Number(d.total_owed) || 0,
          Number(d.amount_paid) || 0,
          Number(d.balance_remaining) || 0,
          d.status || 'ACTIVE',
          d.due_date ?? null,
          d.last_payment_date ?? null,
          d.reference_type ?? null,
          d.reference_id ?? null,
          d.notes ?? '',
          d.client_id ?? d.clientId ?? null,
          d.updated_at ?? null,
        ]
      );
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullDebtors() {
  const db = await getDb();
  const meta = await getSyncMeta('debtors');
  const since = meta.last_pull_at || EPOCH;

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

    const { upserted, deleted } = await applyDebtorsPage(db, fresh);
    totalUpserted += upserted;
    totalDeleted += deleted;

    // Termination: last page is short. No hasMore on this route.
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
  const db = await getDb();
  const term = String(search || '').trim();
  let rows;
  if (term) {
    rows = await db.getAllAsync(
      `SELECT * FROM debtors WHERE deleted_at IS NULL AND customer_name LIKE ? ORDER BY balance_remaining DESC, customer_name ASC`,
      [`%${term}%`]
    );
  } else {
    rows = await db.getAllAsync(
      `SELECT * FROM debtors WHERE deleted_at IS NULL ORDER BY balance_remaining DESC, customer_name ASC`
    );
  }
  return rows.map(normalizeDebtor);
}

export async function getDebtorByIdFromReplica(id) {
  const db = await getDb();
  const row = await db.getFirstAsync(
    `SELECT * FROM debtors WHERE id = ? AND deleted_at IS NULL`,
    [id]
  );
  return row ? normalizeDebtor(row) : null;
}

// Single-row upsert — apply data.debtor from a payment response without a full pull.
// Tombstone → DELETE, same rule as applyDebtorsPage.
export async function upsertDebtorIntoReplica(debtor) {
  if (!debtor || debtor.id == null) return null;
  const db = await getDb();
  await applyDebtorsPage(db, [debtor]);
  return getDebtorByIdFromReplica(debtor.id);
}