/**
 * Modul Optimize: Store Terpusat Sesi, Draf Stock Opname & Pemulihan Kuota
 * Menyediakan satu pintu aman untuk baca/tulis JSON & string, migrasi skema lama,
 * serta pemulihan otomatis saat kuota penyimpanan penuh (`QuotaExceededError`).
 * 100% offline tanpa ketergantungan jaringan atau modul UI.
 */

import {
  safeReadStorage,
  safeRemoveStorage,
  writeStorageIfChanged,
  type StorageLike,
} from './boundedCache';
import {
  SO_DRAFT_STORAGE_PREFIX,
  pruneOrphanSoDrafts,
} from './storageHygiene';

export const STORAGE_SCHEMA_VERSION_KEY = 'hitung_cimol_storage_schema_v1';
export const CURRENT_STORAGE_SCHEMA_VERSION = '1';

const DEFAULT_HISTORY_KEY = 'hitung_cimol_history_v1';
const DEFAULT_ACTIVE_SO_ID_KEY = 'hitung_cimol_active_so_id_v1';
const LEGACY_PRICES_V1_KEY = 'hitung_cimol_prices_v1';
const CURRENT_PRICES_V2_KEY = 'hitung_cimol_prices_v2';

type EnumerableStorage = StorageLike & {
  length: number;
  key: (index: number) => string | null;
};

let migratedDefaultStorageOnce = false;

function isQuotaOrWriteError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return true;
  const name = (err as {name?: string}).name ?? '';
  if (/QuotaExceeded|NS_ERROR_DOM_QUOTA_REACHED/i.test(name)) return true;
  return true;
}

function resolveEnumerableStorage(
  storageOverride?: StorageLike | null,
): EnumerableStorage | null {
  const candidate =
    storageOverride !== undefined
      ? storageOverride
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (
    candidate &&
    typeof candidate.getItem === 'function' &&
    typeof candidate.setItem === 'function' &&
    typeof (candidate as EnumerableStorage).length === 'number' &&
    typeof (candidate as EnumerableStorage).key === 'function'
  ) {
    return candidate as EnumerableStorage;
  }
  return null;
}

function extractActiveIdsFromHistoryStorage(storage?: StorageLike | null): string[] {
  const rawHistory = safeReadStorage(DEFAULT_HISTORY_KEY, storage);
  if (!rawHistory) return [];
  try {
    const parsed = JSON.parse(rawHistory);
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const item of parsed) {
      if (item && typeof item === 'object' && typeof (item as {id?: unknown}).id === 'string') {
        const id = (item as {id: string}).id.trim();
        if (id) ids.push(id);
      }
    }
    return ids;
  } catch {
    return [];
  }
}

/**
 * Menjalankan migrasi kunci penyimpanan versi lama secara idempoten (sekali pakai per penyimpanan).
 */
export function migrateLegacyStorageIfNeeded(storageOverride?: StorageLike | null): boolean {
  if (storageOverride === undefined && migratedDefaultStorageOnce) {
    return false;
  }
  if (storageOverride === null) return false;

  const currentVersion = safeReadStorage(STORAGE_SCHEMA_VERSION_KEY, storageOverride);
  if (currentVersion === CURRENT_STORAGE_SCHEMA_VERSION) {
    if (storageOverride === undefined) migratedDefaultStorageOnce = true;
    return false;
  }

  let migrated = false;
  const legacyPricesRaw = safeReadStorage(LEGACY_PRICES_V1_KEY, storageOverride);
  const v2PricesRaw = safeReadStorage(CURRENT_PRICES_V2_KEY, storageOverride);
  if (legacyPricesRaw && !v2PricesRaw) {
    if (writeStorageIfChanged(CURRENT_PRICES_V2_KEY, legacyPricesRaw, {storage: storageOverride})) {
      migrated = true;
    }
  }

  writeStorageIfChanged(STORAGE_SCHEMA_VERSION_KEY, CURRENT_STORAGE_SCHEMA_VERSION, {
    storage: storageOverride,
  });
  if (storageOverride === undefined) {
    migratedDefaultStorageOnce = true;
  }
  return migrated;
}

/**
 * Membaca nilai string mentah secara aman dari penyimpanan lokal.
 */
export function readStorageString(
  key: string,
  storageOverride?: StorageLike | null,
): string | null {
  return safeReadStorage(key, storageOverride);
}

/**
 * Membaca nilai string yang sudah di-trim secara aman (kosong jika tidak ada/error).
 */
export function readTrimmedStorageString(
  key: string,
  storageOverride?: StorageLike | null,
): string {
  return safeReadStorage(key, storageOverride)?.trim() || '';
}

/**
 * Membaca dan mem-parse payload JSON secara aman dengan nilai cadangan `fallback`.
 */
export function readStorageJson<T>(
  key: string,
  fallback: T,
  storageOverride?: StorageLike | null,
): T {
  const raw = safeReadStorage(key, storageOverride);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Menulis payload ke penyimpanan menggunakan dedupe cache `writeStorageIfChanged`,
 * dengan pemulihan kuota otomatis (`pruneOrphanSoDrafts` + retry) jika terjadi `QuotaExceededError`.
 */
export function writeStorageWithQuotaRecovery(
  key: string,
  value: unknown,
  options?: {
    storage?: StorageLike | null;
    force?: boolean;
    activeRecordIds?: readonly string[];
    keepActiveSoId?: string | null;
  },
): boolean {
  let writeError: unknown = null;
  const wrote = writeStorageIfChanged(key, value, {
    storage: options?.storage,
    force: options?.force,
    onError: (err) => {
      writeError = err;
    },
  });

  if (wrote || !writeError || !isQuotaOrWriteError(writeError)) {
    return wrote;
  }

  const enumStorage = resolveEnumerableStorage(options?.storage);
  if (!enumStorage) return false;

  const activeIds =
    options?.activeRecordIds ?? extractActiveIdsFromHistoryStorage(options?.storage);
  const activeSoId =
    options?.keepActiveSoId ??
    (safeReadStorage(DEFAULT_ACTIVE_SO_ID_KEY, options?.storage)?.trim() || null);

  const pruneResult = pruneOrphanSoDrafts(activeIds, {
    storage: enumStorage,
    keepLastActiveId: activeSoId,
  });

  if (pruneResult.removedKeys.length === 0) {
    return false;
  }

  return writeStorageIfChanged(key, value, {
    storage: options?.storage,
    force: true,
  });
}

/**
 * Menghapus kunci penyimpanan sekaligus membersihkan cache dedupe penulisan.
 */
export function removeStorageKey(
  key: string,
  storageOverride?: StorageLike | null,
): void {
  safeRemoveStorage(key, storageOverride);
}

/**
 * Mengembalikan kunci penyimpanan draf Stock Opname untuk ID riwayat tertentu.
 */
export function getSoDraftKey(recordId: string): string {
  return `${SO_DRAFT_STORAGE_PREFIX}${recordId}`;
}

export function readSoDraftRaw(
  recordId: string,
  storageOverride?: StorageLike | null,
): string | null {
  if (!recordId) return null;
  return readStorageString(getSoDraftKey(recordId), storageOverride);
}

export function writeSoDraft(
  recordId: string,
  payload: unknown,
  options?: {
    storage?: StorageLike | null;
    force?: boolean;
    activeRecordIds?: readonly string[];
  },
): boolean {
  if (!recordId) return false;
  return writeStorageWithQuotaRecovery(getSoDraftKey(recordId), payload, {
    storage: options?.storage,
    force: options?.force,
    activeRecordIds: options?.activeRecordIds,
    keepActiveSoId: recordId,
  });
}

export function removeSoDraft(
  recordId: string,
  storageOverride?: StorageLike | null,
): void {
  if (!recordId) return;
  removeStorageKey(getSoDraftKey(recordId), storageOverride);
}

export function readActiveSoId(storageOverride?: StorageLike | null): string | null {
  return readStorageString(DEFAULT_ACTIVE_SO_ID_KEY, storageOverride);
}

export function writeActiveSoId(
  recordId: string,
  storageOverride?: StorageLike | null,
): boolean {
  if (!recordId) return false;
  return writeStorageWithQuotaRecovery(DEFAULT_ACTIVE_SO_ID_KEY, recordId, {
    storage: storageOverride,
    keepActiveSoId: recordId,
  });
}

export function clearActiveSoId(storageOverride?: StorageLike | null): void {
  removeStorageKey(DEFAULT_ACTIVE_SO_ID_KEY, storageOverride);
}
