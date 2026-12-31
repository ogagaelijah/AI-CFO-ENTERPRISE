// frontend/src/db/replica/expenses.js
// v1.0.0 - Split from replicaRepository v1.3.0, verbatim.
//          pullExpenses (?since= incremental, watermark 'expenses'),
//          read helpers + summary, upsert/delete single row.

import api from '../../services/api';
import { db, getSyncMeta, setSyncMeta } from '../localDB';
import { INITIAL_LIMIT, MAX_LIMIT, EPOCH, getByIdCoerced } from './helpers';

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

// Single-row upsert, apply data from a POST/PUT response without a full pull.
// Tombstone deletes, same rule as applyExpensesPage.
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