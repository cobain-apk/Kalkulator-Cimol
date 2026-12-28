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

export async function createLocalTesseractWorker(lang = 'eng'): Promise<Tesseract.Worker> {
  const [{createWorker}, tesseractBase] = await Promise.all([
    import('tesseract.js'),
    Promise.resolve(resolveTesseractAssetBase()),
  ]);
  return createWorker(lang, 1, {
    workerPath: `${tesseractBase}/worker.min.js`,
    corePath: tesseractBase,
    langPath: tesseractBase,
    workerBlobURL: false,
  });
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
