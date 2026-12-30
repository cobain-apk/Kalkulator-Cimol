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
  worker: Tesseract.Worker;
  lang: string;
  disableEnglishDict: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const WORKER_IDLE_TTL_MS = 45_000;
let cachedWorkerEntry: CachedWorkerEntry | null = null;
let cachedWorkerInUse = false;

function clearCachedWorkerTimer(entry: CachedWorkerEntry | null) {
  if (entry?.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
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
 * Mengambil worker Tesseract yang sudah hangat dari cache jika tersedia & menganggur,
 * sehingga pemindaian foto berikutnya langsung berjalan tanpa menunggu reload WASM/traineddata.
 */
export async function acquireReusableTesseractWorker(
  lang = 'eng',
  opts?: LocalTesseractWorkerOptions,
): Promise<{worker: Tesseract.Worker; isCached: boolean}> {
  const wantNoDict = Boolean(opts?.disableEnglishDict);
  if (
    cachedWorkerEntry &&
    !cachedWorkerInUse &&
    cachedWorkerEntry.lang === lang &&
    cachedWorkerEntry.disableEnglishDict === wantNoDict
  ) {
    clearCachedWorkerTimer(cachedWorkerEntry);
    cachedWorkerInUse = true;
    return {worker: cachedWorkerEntry.worker, isCached: true};
  }
  const worker = await createLocalTesseractWorker(lang, opts);
  if (!cachedWorkerInUse) {
    if (cachedWorkerEntry) {
      const old = cachedWorkerEntry;
      cachedWorkerEntry = null;
      clearCachedWorkerTimer(old);
      void terminateTesseractWorkerSafely(old.worker);
    }
    cachedWorkerEntry = {worker, lang, disableEnglishDict: wantNoDict, idleTimer: null};
    cachedWorkerInUse = true;
    return {worker, isCached: true};
  }
  return {worker, isCached: false};
}

/**
 * Mengembalikan worker ke cache (atau langsung terminate jika error / bukan worker cache).
 * Worker di cache otomatis dihentikan setelah idle 45 detik agar tetap hemat RAM di HP kecil.
 */
export async function releaseReusableTesseractWorker(
  worker: Tesseract.Worker | null | undefined,
  isCached: boolean,
  hadError = false,
): Promise<void> {
  if (!worker) return;
  if (!isCached || cachedWorkerEntry?.worker !== worker) {
    await terminateTesseractWorkerSafely(worker);
    return;
  }
  cachedWorkerInUse = false;
  if (hadError) {
    const stale = cachedWorkerEntry;
    cachedWorkerEntry = null;
    clearCachedWorkerTimer(stale);
    await terminateTesseractWorkerSafely(stale.worker);
    return;
  }
  clearCachedWorkerTimer(cachedWorkerEntry);
  cachedWorkerEntry.idleTimer = setTimeout(() => {
    if (!cachedWorkerInUse && cachedWorkerEntry?.worker === worker) {
      const expired = cachedWorkerEntry;
      cachedWorkerEntry = null;
      void terminateTesseractWorkerSafely(expired.worker);
    }
  }, WORKER_IDLE_TTL_MS);
  if (typeof cachedWorkerEntry.idleTimer === 'object' && 'unref' in cachedWorkerEntry.idleTimer) {
    (cachedWorkerEntry.idleTimer as {unref: () => void}).unref();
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
