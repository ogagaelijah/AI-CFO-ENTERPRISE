// frontend/src/db/replica/debtors.js
// v1.1.0 - Offline create: delete temp replica row when real row
//          with same client_id arrives; self-heal stale temp on
//          read; backfill check ignores temp rows.
// v1.0.0 - Split from replicaRepository v1.3.0, verbatim.
//          pullDebtors (?since= incremental, no hasMore, short page
//          terminates, created_at/last_payment_amount backfill),
//          read helpers, upsertDebtorIntoReplica.

import api from '../../services/api';
import { db, getSyncMeta, setSyncMeta } from '../localDB';
import { INITIAL_LIMIT, MAX_LIMIT, EPOCH, getByIdCoerced } from './helpers';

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
    // v1.1.2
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
      // v1.1.0: real row replaces offline temp row (same client_id).
      const cid = d.client_id ?? d.clientId ?? null;
      if (cid) {
        const temps = await db.debtors.where('client_id').equals(cid).toArray();
        for (const t of temps) {
          if (t.id !== d.id && (Number(t.id) < 0 || Number(t.synced) === 0)) {
            await db.debtors.delete(t.id);
          }
        }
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
        // v1.1.2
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
  // v1.1.2: same for last_payment_amount (undefined = old row,
  // null = backfilled, truly no payment).
  // v1.1.0: ignore offline temp rows, they have no server created_at yet.
  const localRows = await db.debtors.toArray();
  const needsBackfill = localRows.some(
    (r) =>
      !r.deleted_at &&
      Number(r.id) > 0 &&
      Number(r.synced ?? 1) !== 0 &&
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

    // debtorRoutes v1.4.1: { data: { debtors }, serverTime }, no hasMore.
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
  // v1.1.0: self-heal stale temp when real row already landed.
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
    await db.debtors.delete(t.id);
  }
  const staleIds = new Set(staleTemps.map(t => t.id));
  const filtered = rows
    .filter(r => !r.deleted_at && !staleIds.has(r.id))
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

// Single-row upsert, apply data.debtor from a payment response without a full pull.
// Tombstone deletes, same rule as applyDebtorsPage.
export async function upsertDebtorIntoReplica(debtor) {
  if (!debtor || debtor.id == null) return null;
  await applyDebtorsPage([debtor]);
  return getDebtorByIdFromReplica(debtor.id);
}