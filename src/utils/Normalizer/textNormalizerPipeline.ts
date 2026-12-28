/**
 * Modul Normalizer: Pipeline Terpadu Normalisasi Typo OCR
 * Menjalankan normalisasi kata typo secara ringan, deterministik, dan 100% offline
 * untuk header/pembayaran, nama menu, bumbu/modifier, serta opsional label Stock Opname.
 */

import {normalizeHeaderAndPaymentTypos} from './headerAndPaymentNormalizer';
import {normalizeMenuWordTypos} from './menuNameNormalizer';
import {normalizeBumbuAndModifierText} from './bumbuAndModifierNormalizer';
import {normalizeStockOpnameWords} from './stockOpnameWordNormalizer';

export interface OcrTypoNormalizeOptions {
  /** Sertakan aturan normalisasi kata Stock Opname (default: false). */
  includeStockOpname?: boolean;
  /** Normalkan kata menu penjualan (default: true). */
  normalizeMenuWords?: boolean;
  /** Normalkan header & kanal pembayaran POS (default: true). */
  normalizeHeadersAndPayments?: boolean;
  /** Normalkan bumbu, topping & modifier (default: true). */
  normalizeBumbuAndModifiers?: boolean;
}

export interface OcrTypoNormalizeResult {
  text: string;
  changedLines: number;
  totalLines: number;
}

/**
 * Menormalkan seluruh kata typo umum pada teks OCR dalam satu pipeline ringan.
 * Tidak pernah mengubah nominal rupiah, qty, atau mengarang nama cabang.
 */
export function normalizeOcrTypos(
  rawText: string,
  options: OcrTypoNormalizeOptions = {},
): string {
  if (!rawText) return '';
  const {
    includeStockOpname = false,
    normalizeMenuWords = true,
    normalizeHeadersAndPayments = true,
    normalizeBumbuAndModifiers = true,
  } = options;

  let out = rawText.replace(/\r\n/g, '\n');

  if (normalizeHeadersAndPayments) {
    out = normalizeHeaderAndPaymentTypos(out);
  }
  if (normalizeMenuWords) {
    out = normalizeMenuWordTypos(out);
  }
  if (normalizeBumbuAndModifiers) {
    out = normalizeBumbuAndModifierText(out);
  }
  if (includeStockOpname) {
    out = normalizeStockOpnameWords(out);
  }

  return out;
}

/**
 * Sama seperti `normalizeOcrTypos`, sekaligus melaporkan berapa baris yang berubah
 * (berguna untuk audit/pengecekan kualitas hasil normalisasi).
 */
export function normalizeOcrTyposWithStats(
  rawText: string,
  options: OcrTypoNormalizeOptions = {},
): OcrTypoNormalizeResult {
  if (!rawText) {
    return {text: '', changedLines: 0, totalLines: 0};
  }
  const normalized = normalizeOcrTypos(rawText, options);
  const beforeLines = rawText.replace(/\r\n/g, '\n').split('\n');
  const afterLines = normalized.split('\n');
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  let changedLines = 0;

  for (let i = 0; i < maxLen; i++) {
    if ((beforeLines[i] ?? '').trim() !== (afterLines[i] ?? '').trim()) {
      changedLines++;
    }
  }

  return {
    text: normalized,
    changedLines,
    totalLines: afterLines.length,
  };
}
