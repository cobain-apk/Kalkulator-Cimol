/**
 * Pintu Ekspor Terpadu Modul Optimize
 * Mengumpulkan utilitas efisiensi RAM, ObjectURL pool, cache LRU, profil perangkat,
 * serta penjadwalan tugas ringan agar aplikasi sangat ringan namun fitur tetap utuh.
 */

export {
  getDeviceResourceProfile,
  getRecommendedOcrConcurrency,
  scheduleIdleTask,
  yieldToMainThread,
  type DeviceMemoryTier,
  type DeviceProfileOverrides,
  type DeviceResourceProfile,
} from './deviceMemoryProfile';

export {
  ObjectUrlPool,
  type UrlApiAdapter,
} from './objectUrlPool';

export {
  BoundedLruCache,
  resetStorageWriteCache,
  safeReadStorage,
  safeRemoveStorage,
  writeStorageIfChanged,
  type BoundedLruCacheOptions,
  type StorageLike,
} from './boundedCache';

export {
  createDebouncedTask,
  runInChunkedBatches,
  shallowEqualRecord,
  type DebouncedTask,
} from './debounceAndBatch';

export {
  SO_DRAFT_STORAGE_PREFIX,
  estimateStorageUsageBytes,
  pruneOrphanSoDrafts,
  type PruneOrphanDraftsOptions,
  type PruneOrphanDraftsResult,
} from './storageHygiene';

export {
  CURRENT_STORAGE_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION_KEY,
  clearActiveSoId,
  getSoDraftKey,
  migrateLegacyStorageIfNeeded,
  readActiveSoId,
  readSoDraftRaw,
  readStorageJson,
  readStorageString,
  readTrimmedStorageString,
  removeSoDraft,
  removeStorageKey,
  writeActiveSoId,
  writeSoDraft,
  writeStorageWithQuotaRecovery,
} from './sessionDraftStore';

export {
  getOfflineReceiptCanvasBudget,
  releaseCanvasMemory,
  type OfflineCanvasBudget,
} from '../PendukungOCRoffline/canvasMemoryBudget';
