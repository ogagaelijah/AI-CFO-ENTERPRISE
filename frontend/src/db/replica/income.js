// frontend/src/db/replica/income.js
// v1.0.0 - Split from replicaRepository v1.3.0, verbatim.
//          pullIncome (?since= incremental, watermark 'income'),
//          read helpers + summary, upsert/delete single row.

import api from '../../services/api';
import { db, getSyncMeta, setSyncMeta } from '../localDB';
import { INITIAL_LIMIT, MAX_LIMIT, EPOCH, getByIdCoerced } from './helpers';

function normalizeIncome(row) {
  return {
    id: row.id,
    client_id: row.client_id ?? null,
    business_id: row.business_id,
    user_id: row.user_id ?? null,
    source: row.source || 'OTHER',
    amount: Number(row.amount) || 0,
    category: row.category || 'Other',
    description: row.description || '',
    payment_status: row.payment_status || 'PAID',
    date: row.date,
    due_date: row.due_date ?? null,
    reference_type: row.reference_type ?? null,
    reference_id: row.reference_id ?? null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    deleted_at: row.deleted_at ?? null,
    synced: row.synced ?? 1,
  };
}

async function applyIncomePage(incomes) {
  if (!incomes || incomes.length === 0) return { upserted: 0, deleted: 0 };
  let upserted = 0, deleted = 0;

  await db.transaction('rw', db.income, async () => {
    for (const inc of incomes) {
      if (inc.deleted_at) {
        await db.income.delete(inc.id);
        deleted++;
        continue;
      }
      await db.income.put({
        id: inc.id,
        client_id: inc.client_id ?? inc.clientId ?? null,
        business_id: inc.business_id ?? null,
        user_id: inc.user_id ?? null,
        source: inc.source ?? 'OTHER',
        amount: Number(inc.amount) || 0,
        category: inc.category ?? 'Other',
        description: inc.description ?? null,
        payment_status: inc.payment_status ?? 'PAID',
        date: inc.date ?? null,
        due_date: inc.due_date ?? null,
        reference_type: inc.reference_type ?? null,
        reference_id: inc.reference_id ?? null,
        created_at: inc.created_at ?? null,
        updated_at: inc.updated_at ?? null,
        deleted_at: null,
        synced: 1,
      });
      upserted++;
    }
  });

  return { upserted, deleted };
}

export async function pullIncome() {
  const meta = await getSyncMeta('income');
  const since = meta.last_pull_at || EPOCH;

  let limit = INITIAL_LIMIT;
  let totalUpserted = 0, totalDeleted = 0;
  let serverTime = null;
  const seenIds = new Set();

  while (true) {
    const response = await api.get(
      `/income?since=${encodeURIComponent(since)}&limit=${limit}`
    );
    const res = response.data;
    if (!res?.success) throw new Error(res?.message || 'Income pull failed');

    // incomeRoutes v1.2.0: { data: { incomes, hasMore }, serverTime }
    const incomes = Array.isArray(res.data?.incomes) ? res.data.incomes
      : (Array.isArray(res.data) ? res.data : []);
    const hasMore = !!(res.data?.hasMore ?? res.hasMore);
    serverTime = res.serverTime || serverTime;

    const fresh = incomes.filter((inc) => {
      if (inc?.deleted_at) return true;
      if (seenIds.has(inc.id)) return false;
      seenIds.add(inc.id);
      return true;
    });

    const { upserted, deleted } = await applyIncomePage(fresh);
    totalUpserted += upserted;
    totalDeleted += deleted;

    if (!hasMore) break;
    if (limit >= MAX_LIMIT) {
      throw new Error('Income pull exceeded max window (10000). Retry later.');
    }
    limit = Math.min(limit * 2, MAX_LIMIT);
  }

  if (serverTime) {
    await setSyncMeta('income', { last_pull_at: serverTime });
  }

  return { upserted: totalUpserted, deleted: totalDeleted, serverTime };
}

export async function getIncomeFromReplica({ page = 1, limit = 50, source, startDate, endDate } = {}) {
  const rows = (await db.income.toArray()).filter((r) => !r.deleted_at);

  const totalAmount = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const summary = {
    total_entries: rows.length,
    total_amount: totalAmount,
    average_amount: rows.length ? totalAmount / rows.length : 0,
    sources_used: new Set(rows.map((r) => r.source)).size,
  };

  let filtered = rows;
  if (source) filtered = filtered.filter((r) => r.source === source);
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
    incomes: sorted.slice(offset, offset + limit).map(normalizeIncome),
    summary,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function getIncomeByIdFromReplica(id) {
  const row = await getByIdCoerced(db.income, id);
  if (!row || row.deleted_at) return null;
  return normalizeIncome(row);
}

// Single-row upsert, apply data from a POST response without a full pull.
// Tombstone deletes, same rule as applyIncomePage.
export async function upsertIncomeIntoReplica(income) {
  if (!income || income.id == null) return null;
  await applyIncomePage([income]);
  return getIncomeByIdFromReplica(income.id);
}

export async function deleteIncomeFromReplica(id) {
  await db.income.delete(id);
  if (id != null && String(id).trim() !== '' && !Number.isNaN(Number(id))) {
    await db.income.delete(Number(id));
  }
  if (typeof id === 'number') {
    await db.income.delete(String(id));
  }
}