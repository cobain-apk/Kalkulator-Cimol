/**
 * Modul Optimize: Bounded LRU Cache & Penyimpanan Aman
 * Membatasi jumlah entri cache di memori sekaligus menghindari penulisan
 * localStorage berulang apabila payload serialized masih identik.
 */

export interface BoundedLruCacheOptions<K, V> {
  maxEntries: number;
  onEvict?: (key: K, value: V) => void;
}

/**
 * Cache LRU terikat kapasitas berbasis Map bawaan JS (tanpa alokasi ekstra berat).
 */
export class BoundedLruCache<K, V> {
  private readonly store = new Map<K, V>();
  private readonly maxEntries: number;
  private readonly onEvict?: (key: K, value: V) => void;

  constructor(options: BoundedLruCacheOptions<K, V>) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.store.size;
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  /**
   * Mengambil nilai sekaligus menyegarkan posisi LRU ke urutan paling baru.
   */
  get(key: K): V | undefined {
    if (!this.store.has(key)) return undefined;
    const value = this.store.get(key) as V;
    this.store.delete(key);
    this.store.set(key, value);
    return value;
  }

  /**
   * Menyimpan pasangan key/value dan mengeluarkan entri terlama bila penuh.
   */
  set(key: K, value: V): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    this.store.set(key, value);
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value as K | undefined;
      if (oldestKey === undefined) break;
      const oldestVal = this.store.get(oldestKey) as V;
      this.store.delete(oldestKey);
      this.onEvict?.(oldestKey, oldestVal);
    }
  }

  delete(key: K): boolean {
    if (!this.store.has(key)) return false;
    const val = this.store.get(key) as V;
    this.store.delete(key);
    this.onEvict?.(key, val);
    return true;
  }

  clear(): void {
    if (this.store.size === 0) return;
    if (this.onEvict) {
      for (const [k, v] of this.store.entries()) {
        this.onEvict(k, v);
      }
    }
    this.store.clear();
  }
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

const lastWrittenPayloadCache = new BoundedLruCache<string, string>({
  maxEntries: 64,
});

function resolveStorage(storageOverride?: StorageLike | null): StorageLike | null {
  if (storageOverride !== undefined) return storageOverride;
  if (typeof localStorage === 'undefined') return null;
  return localStorage;
}

/**
 * Membaca string dari penyimpanan secara aman tanpa crash bila storage diblokir.
 */
export function safeReadStorage(
  key: string,
  storageOverride?: StorageLike | null,
): string | null {
  const storage = resolveStorage(storageOverride);
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Menulis payload ke penyimpanan hanya jika string terbarunya berbeda dari yang terakhir
 * ditulis ke kunci tersebut, sehingga mengurangi kerja I/O dan GC pada perangkat mobile.
 * Mengembalikan `true` bila penulisan dilakukan dan berhasil, atau `false` jika dilewati/gagal.
 */
export function writeStorageIfChanged(
  key: string,
  value: unknown,
  options?: {
    storage?: StorageLike | null;
    force?: boolean;
    onError?: (error: unknown) => void;
  },
): boolean {
  const storage = resolveStorage(options?.storage);
  if (!storage) return false;

  let serialized: string;
  try {
    serialized = typeof value === 'string' ? value : JSON.stringify(value);
  } catch (err) {
    options?.onError?.(err);
    return false;
  }

  if (!options?.force && lastWrittenPayloadCache.get(key) === serialized) {
    return false;
  }

  try {
    storage.setItem(key, serialized);
    lastWrittenPayloadCache.set(key, serialized);
    return true;
  } catch (err) {
    options?.onError?.(err);
    return false;
  }
}

/**
 * Menghapus kunci dari penyimpanan secara aman sekaligus menghapus jejak cache tulisnya.
 */
export function safeRemoveStorage(
  key: string,
  storageOverride?: StorageLike | null,
): void {
  lastWrittenPayloadCache.delete(key);
  const storage = resolveStorage(storageOverride);
  if (!storage || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(key);
  } catch {
    // Abaikan error penghapusan storage
  }
}

/**
 * Menghapus cache jejak penulisan penyimpanan (berguna saat reset/uji coba).
 */
export function resetStorageWriteCache(key?: string): void {
  if (key !== undefined) {
    lastWrittenPayloadCache.delete(key);
  } else {
    lastWrittenPayloadCache.clear();
  }
}
