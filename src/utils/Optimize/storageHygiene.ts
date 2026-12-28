/**
 * Modul Optimize: Kebersihan Penyimpanan Lokal (Storage Hygiene)
 * Membersihkan draf Stock Opname yatim (record yang sudah dihapus dari Riwayat)
 * serta menghitung perkiraan pemakaian kuota localStorage secara aman dan 100% offline.
 */

import type {StorageLike} from './boundedCache';

export const SO_DRAFT_STORAGE_PREFIX = 'hitung_cimol_so_draft_';

export interface PruneOrphanDraftsOptions {
  storage?: StorageLike & {
    length?: number;
    key?: (index: number) => string | null;
  };
  keys?: readonly string[];
  keepLastActiveId?: string | null;
}

export interface PruneOrphanDraftsResult {
  removedKeys: string[];
  keptCount: number;
}

function collectStorageKeys(
  storage: StorageLike & {length?: number; key?: (index: number) => string | null},
): string[] {
  if (typeof storage.length === 'number' && typeof storage.key === 'function') {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k) keys.push(k);
    }
    return keys;
  }
  return Object.keys(storage);
}

/**
 * Menghapus entri `hitung_cimol_so_draft_<id>` yang id-nya sudah tidak ada di daftar Riwayat,
 * kecuali bila cocok dengan `keepLastActiveId` yang sedang aktif dibuka.
 */
export function pruneOrphanSoDrafts(
  activeRecordIds: Iterable<string>,
  options?: PruneOrphanDraftsOptions,
): PruneOrphanDraftsResult {
  const storage =
    options?.storage ??
    (typeof localStorage !== 'undefined'
      ? (localStorage as StorageLike & {length: number; key: (index: number) => string | null})
      : null);

  if (!storage || typeof storage.removeItem !== 'function') {
    return {removedKeys: [], keptCount: 0};
  }

  const validIds = new Set<string>(activeRecordIds);
  if (options?.keepLastActiveId) {
    validIds.add(options.keepLastActiveId);
  }

  const removedKeys: string[] = [];
  let keptCount = 0;

  try {
    const keys = options?.keys ? [...options.keys] : collectStorageKeys(storage);
    for (const key of keys) {
      if (!key.startsWith(SO_DRAFT_STORAGE_PREFIX)) continue;
      const recordId = key.slice(SO_DRAFT_STORAGE_PREFIX.length);
      if (!recordId || validIds.has(recordId)) {
        keptCount += 1;
        continue;
      }
      try {
        storage.removeItem(key);
        removedKeys.push(key);
      } catch {
        // Abaikan error penghapusan agar proses tetap aman
      }
    }
  } catch {
    return {removedKeys, keptCount};
  }

  return {removedKeys, keptCount};
}

/**
 * Menghitung perkiraan pemakaian byte (UTF-16) pada localStorage secara aman.
 */
export function estimateStorageUsageBytes(
  storageOverride?: (StorageLike & {length?: number; key?: (index: number) => string | null}) | null,
  keysOverride?: readonly string[],
): number {
  const storage =
    storageOverride !== undefined
      ? storageOverride
      : typeof localStorage !== 'undefined'
        ? (localStorage as StorageLike & {length: number; key: (index: number) => string | null})
        : null;

  if (!storage) return 0;

  try {
    const keys = keysOverride ? [...keysOverride] : collectStorageKeys(storage);
    let totalBytes = 0;
    for (const key of keys) {
      const value = storage.getItem(key) ?? '';
      totalBytes += (key.length + value.length) * 2;
    }
    return totalBytes;
  } catch {
    return 0;
  }
}
