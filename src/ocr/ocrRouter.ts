// @LOCKED-MODULE: PASSIVE ROUTER ONLY — NO CANVAS, NO TESSERACT, NO AI PROMPTS
import type {OcrMode, OcrResult} from './ocrContract';
import {runOnlineAiOcr} from './onlineAiOcr';
import {runOfflineTesseractOcr} from './offlineTesseractOcr';

export async function routeOcr(file: File, mode: OcrMode): Promise<OcrResult> {
  if (mode === 'online') {
    return runOnlineAiOcr(file);
  } else {
    return runOfflineTesseractOcr(file);
  }
}
