// frontend/src/db/replica/customers.js
// v1.0.0 - Split from replicaRepository v1.3.0, verbatim.
//          pullCustomers (?since= incremental, temp row cleanup by
//          client_id), read helpers with stale-temp self-heal.

import api from '../../services/api';
import { db, getSyncMeta, setSyncMeta } from '../localDB';
import { INITIAL_LIMIT, MAX_LIMIT, EPOCH, parseJsonObject, getByIdCoerced } from './helpers';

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