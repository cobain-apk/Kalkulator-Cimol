import {createWorker} from 'tesseract.js';
import type Tesseract from 'tesseract.js';
import {resolveTesseractAssetBase} from './apiConfig';

export async function createLocalTesseractWorker(lang = 'eng'): Promise<Tesseract.Worker> {
  const tesseractBase = resolveTesseractAssetBase();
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
