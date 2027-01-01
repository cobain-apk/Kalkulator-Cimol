import type {default as Tesseract, PSM} from 'tesseract.js';
import {resolveTesseractAssetBase} from './apiConfig';

export type OcrPsmMode = PSM;

/**
 * Nilai string mode segmentasi halaman Tesseract (`PSM`) tanpa mengimpor `tesseract.js` secara statis,
 * agar bundle `tesseract.js` baru dimuat dinamis saat Offline OCR benar-benar dijalankan.
 */
export const OCR_PSM = {
  AUTO: '3' as PSM,
  SINGLE_COLUMN: '4' as PSM,
  SINGLE_BLOCK: '6' as PSM,
  SINGLE_LINE: '7' as PSM,
} as const;

export interface LocalTesseractWorkerOptions {
  /** Nonaktifkan kamus bahasa Inggris agar kata Indonesia (Cimol, Bojot, Mozza, Pratinjau, Selisih) tidak dipaksa berubah. */
  disableEnglishDict?: boolean;
}

interface CachedWorkerEntry {
  key: string;
  worker: Tesseract.Worker;
  lang: string;
  disableEnglishDict: boolean;
  inUse: boolean;
  lastUsedAt: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const WORKER_IDLE_TTL_MS = 120_000;
const cachedWorkerPool = new Map<string, CachedWorkerEntry>();
const workerLastParamsMap = new WeakMap<object, Record<string, string>>();

function getMaxCachedWorkers(): number {
  if (typeof navigator !== 'undefined') {
    const devMem = (navigator as {deviceMemory?: number}).deviceMemory;
    if (typeof devMem === 'number' && devMem > 0 && devMem < 3) {
      return 1;
    }
  }
  return 2;
}

function makeWorkerCacheKey(lang: string, disableEnglishDict: boolean): string {
  return `${lang}|${disableEnglishDict ? 'nodict' : 'dict'}`;
}

function clearCachedWorkerTimer(entry: CachedWorkerEntry | null | undefined) {
  if (entry?.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

function evictIdleWorkerIfNeeded(excludeKey: string, maxEntries: number) {
  if (cachedWorkerPool.size < maxEntries) return;
  let oldestIdle: CachedWorkerEntry | null = null;
  for (const entry of cachedWorkerPool.values()) {
    if (entry.key === excludeKey || entry.inUse) continue;
    if (!oldestIdle || entry.lastUsedAt < oldestIdle.lastUsedAt) {
      oldestIdle = entry;
    }
  }
  if (oldestIdle) {
    cachedWorkerPool.delete(oldestIdle.key);
    clearCachedWorkerTimer(oldestIdle);
    void terminateTesseractWorkerSafely(oldestIdle.worker);
  }
}

export type TesseractImageInput = Uint8Array & Tesseract.ImageLike;

/**
 * Mengenkode buffer grayscale 8-bit langsung ke byte PGM binary (`P5`) tanpa
 * membuat DOM kanvas, konversi RGBA 4x, kompresi PNG, Blob URL, maupun FileReader.
 */
export function encodeGrayAsPgmBytes(
  w: number,
  h: number,
  gray: Uint8Array,
): TesseractImageInput {
  const safeW = Math.max(1, Math.round(w));
  const safeH = Math.max(1, Math.round(h));
  const headerStr = `P5\n${safeW} ${safeH}\n255\n`;
  const hLen = headerStr.length;
  const pixelLen = safeW * safeH;
  const out = new Uint8Array(hLen + pixelLen);
  for (let i = 0; i < hLen; i++) {
    out[i] = headerStr.charCodeAt(i);
  }
  if (gray.length >= pixelLen) {
    out.set(gray.subarray(0, pixelLen), hLen);
  } else {
    out.fill(255, hLen);
    out.set(gray, hLen);
  }
  return out as unknown as TesseractImageInput;
}

/**
 * Mengenkode buffer RGBA (`ImageData.data`) langsung ke byte PPM binary (`P6`) tanpa
 * membuat DOM kanvas baru atau kompresi PNG.
 */
export function encodeRgbaAsPpmBytes(
  w: number,
  h: number,
  rgba: Uint8ClampedArray | Uint8Array,
): TesseractImageInput {
  const safeW = Math.max(1, Math.round(w));
  const safeH = Math.max(1, Math.round(h));
  const headerStr = `P6\n${safeW} ${safeH}\n255\n`;
  const hLen = headerStr.length;
  const totalPx = safeW * safeH;
  const out = new Uint8Array(hLen + totalPx * 3);
  for (let i = 0; i < hLen; i++) {
    out[i] = headerStr.charCodeAt(i);
  }
  const maxPx = Math.min(totalPx, Math.floor(rgba.length / 4));
  let dst = hLen;
  for (let p = 0, src = 0; p < maxPx; p++, src += 4, dst += 3) {
    out[dst] = rgba[src];
    out[dst + 1] = rgba[src + 1];
    out[dst + 2] = rgba[src + 2];
  }
  return out as unknown as TesseractImageInput;
}

/**
 * Hanya mengirim `worker.setParameters` bila ada parameter yang berubah dibanding
 * pemanggilan terakhir pada worker yang sama (menghilangkan overhead IPC berulang).
 */
export async function setWorkerParametersCached(
  worker: Tesseract.Worker,
  params: Record<string, string>,
): Promise<void> {
  const prev = workerLastParamsMap.get(worker);
  if (prev) {
    let allSame = true;
    for (const k of Object.keys(params)) {
      if (prev[k] !== params[k]) {
        allSame = false;
        break;
      }
    }
    if (allSame) return;
  }
  const nextState: Record<string, string> = prev ? {...prev} : {};
  for (const k of Object.keys(params)) {
    nextState[k] = params[k];
  }
  workerLastParamsMap.set(worker, nextState);
  await worker.setParameters(params as Partial<Tesseract.WorkerParams>);
}

export async function createLocalTesseractWorker(
  lang = 'eng',
  opts?: LocalTesseractWorkerOptions,
): Promise<Tesseract.Worker> {
  const [{createWorker}, tesseractBase] = await Promise.all([
    import('tesseract.js'),
    Promise.resolve(resolveTesseractAssetBase()),
  ]);
  const initConfig = opts?.disableEnglishDict
    ? {
        load_system_dawg: '0',
        load_freq_dawg: '0',
        load_bigram_dawg: '0',
        load_number_dawg: '1',
        load_punc_dawg: '1',
      }
    : undefined;
  return createWorker(
    lang,
    1,
    {
      workerPath: `${tesseractBase}/worker.min.js`,
      corePath: tesseractBase,
      langPath: tesseractBase,
      workerBlobURL: false,
    },
    initConfig,
  );
}

/**
 * Mengambil worker Tesseract yang sudah hangat dari cache LRU multi-key jika tersedia & menganggur,
 * sehingga pemindaian Sales, Payment, dan Stock Opname tidak menunggu reload WASM/traineddata.
 */
export async function acquireReusableTesseractWorker(
  lang = 'eng',
  opts?: LocalTesseractWorkerOptions,
): Promise<{worker: Tesseract.Worker; isCached: boolean}> {
  const wantNoDict = Boolean(opts?.disableEnglishDict);
  const key = makeWorkerCacheKey(lang, wantNoDict);
  const existing = cachedWorkerPool.get(key);
  if (existing && !existing.inUse) {
    clearCachedWorkerTimer(existing);
    existing.inUse = true;
    existing.lastUsedAt = Date.now();
    return {worker: existing.worker, isCached: true};
  }

  const worker = await createLocalTesseractWorker(lang, opts);
  const curExisting = cachedWorkerPool.get(key);
  if (!curExisting) {
    evictIdleWorkerIfNeeded(key, getMaxCachedWorkers());
    cachedWorkerPool.set(key, {
      key,
      worker,
      lang,
      disableEnglishDict: wantNoDict,
      inUse: true,
      lastUsedAt: Date.now(),
      idleTimer: null,
    });
    return {worker, isCached: true};
  }
  return {worker, isCached: false};
}

/**
 * Mengembalikan worker ke cache (atau langsung terminate jika error / bukan worker cache).
 * Worker di cache otomatis dihentikan setelah idle 120 detik agar tetap hemat RAM.
 */
export async function releaseReusableTesseractWorker(
  worker: Tesseract.Worker | null | undefined,
  isCached: boolean,
  hadError = false,
): Promise<void> {
  if (!worker) return;
  let matchedEntry: CachedWorkerEntry | null = null;
  for (const entry of cachedWorkerPool.values()) {
    if (entry.worker === worker) {
      matchedEntry = entry;
      break;
    }
  }
  if (!isCached || !matchedEntry) {
    await terminateTesseractWorkerSafely(worker);
    return;
  }
  matchedEntry.inUse = false;
  matchedEntry.lastUsedAt = Date.now();
  if (hadError) {
    cachedWorkerPool.delete(matchedEntry.key);
    clearCachedWorkerTimer(matchedEntry);
    await terminateTesseractWorkerSafely(matchedEntry.worker);
    return;
  }
  clearCachedWorkerTimer(matchedEntry);
  const entryKey = matchedEntry.key;
  matchedEntry.idleTimer = setTimeout(() => {
    const cur = cachedWorkerPool.get(entryKey);
    if (cur && !cur.inUse && cur.worker === worker) {
      cachedWorkerPool.delete(entryKey);
      void terminateTesseractWorkerSafely(cur.worker);
    }
  }, WORKER_IDLE_TTL_MS);
  if (typeof matchedEntry.idleTimer === 'object' && 'unref' in matchedEntry.idleTimer) {
    (matchedEntry.idleTimer as {unref: () => void}).unref();
  }
}

export async function terminateTesseractWorkerSafely(
  worker: Tesseract.Worker | null | undefined,
): Promise<void> {
  if (!worker) return;
  try {
    await worker.terminate();
  } catch {
    // Ignore worker cleanup failure
  }
}
