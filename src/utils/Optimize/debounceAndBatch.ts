/**
 * Modul Optimize: Debounce, Shallow Equality & Chunked Batching
 * Mengurangi frekuensi penulisan/perhitungan berulang sekaligus memecah iterasi
 * item besar menjadi batch kecil agar frame UI tetap halus.
 */

import {yieldToMainThread} from './deviceMemoryProfile';

export interface DebouncedTask<TArgs extends unknown[]> {
  run: (...args: TArgs) => void;
  flush: () => void;
  cancel: () => void;
  pending: () => boolean;
}

/**
 * Membungkus callback dengan debounce yang mendukung `.flush()` dan `.cancel()`.
 */
export function createDebouncedTask<TArgs extends unknown[]>(
  fn: (...args: TArgs) => void,
  waitMs = 250,
): DebouncedTask<TArgs> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: TArgs | null = null;
  const safeWait = Math.max(0, Math.round(waitMs));

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    lastArgs = null;
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (lastArgs !== null) {
      const argsToInvoke = lastArgs;
      lastArgs = null;
      fn(...argsToInvoke);
    }
  };

  const run = (...args: TArgs) => {
    lastArgs = args;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      const argsToInvoke = lastArgs;
      lastArgs = null;
      if (argsToInvoke !== null) {
        fn(...argsToInvoke);
      }
    }, safeWait);
  };

  const pending = () => timer !== null;

  return {run, flush, cancel, pending};
}

/**
 * Perbandingan dangkal (shallow equality) 1-level untuk mencegah pembaruan state
 * atau penulisan draft yang tidak berubah nilainya.
 */
export function shallowEqualRecord<T extends Record<string, unknown>>(
  a: T | null | undefined,
  b: T | null | undefined,
): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b) return false;

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;

  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) {
      return false;
    }
  }
  return true;
}

/**
 * Memproses array item secara bertahap per batch agar thread utama tetap responsif.
 */
export async function runInChunkedBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  worker: (item: T, index: number) => R | Promise<R>,
  options?: {yieldBetweenBatches?: boolean},
): Promise<R[]> {
  if (items.length === 0) return [];
  const safeBatchSize = Math.max(1, Math.floor(batchSize));
  const shouldYield = options?.yieldBetweenBatches ?? true;
  const results: R[] = new Array<R>(items.length);

  for (let start = 0; start < items.length; start += safeBatchSize) {
    const end = Math.min(items.length, start + safeBatchSize);
    for (let i = start; i < end; i += 1) {
      results[i] = await worker(items[i], i);
    }
    if (shouldYield && end < items.length) {
      await yieldToMainThread();
    }
  }

  return results;
}
