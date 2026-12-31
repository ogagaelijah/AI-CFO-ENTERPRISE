// frontend/src/db/replica/inventory.js
// v1.0.0 - Split from replicaRepository v1.3.0, verbatim.
//          pullInventory (?since= incremental, expanding window,
//          serverTime watermark, tombstone deletes), read helpers.

import api from '../../services/api';
import { db, getSyncMeta, setSyncMeta } from '../localDB';
import { INITIAL_LIMIT, MAX_LIMIT, EPOCH, normalizePacks, getByIdCoerced } from './helpers';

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