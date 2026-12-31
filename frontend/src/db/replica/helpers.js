// frontend/src/db/replica/helpers.js
// v1.0.0 - Split from replicaRepository v1.3.0, verbatim.
//          Shared constants + JSON/pack/id helpers for replica modules.

export const INITIAL_LIMIT = 500;
export const MAX_LIMIT = 10000;
export const EPOCH = '1970-01-01T00:00:00.000Z';

// Server may return JSON fields as string or parsed, mobile handled both.
export function parseJsonArray(value) {
  try {
    const v = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
export function parseJsonObject(value) {
  try {
    const v = typeof value === 'string' ? JSON.parse(value) : value;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
// Canonical pack shape: snake_case, matching server rows.
// Accepts camelCase from offline temp rows (packName/sellingPrice).
export function normalizePacks(value) {
  return parseJsonArray(value).map((p) => ({
    ...(p?.id != null ? { id: p.id } : {}),
    pack_name: p?.pack_name ?? p?.packName ?? '',
    multiplier: Number(p?.multiplier) || 1,
    selling_price: Number(p?.selling_price ?? p?.sellingPrice) || 0,
  }));
}
// Dexie primary key is type-sensitive: get("5") misses numeric id 5.
// SQLite coerced, so mobile never hit this. Try both.
export async function getByIdCoerced(table, id) {
  let row = await table.get(id);
  if (!row && id != null && String(id).trim() !== '' && !Number.isNaN(Number(id))) {
    row = await table.get(Number(id));
  }
  if (!row && typeof id === 'number') {
    row = await table.get(String(id));
  }
  return row || null;
}