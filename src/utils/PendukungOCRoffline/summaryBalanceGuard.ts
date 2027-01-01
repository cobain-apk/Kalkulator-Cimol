import {isSingleDigitConfusableInt} from './categoryPriceGuard';

/**
 * Modul Pendukung OCR Offline: Summary Balance Guard
 * Mengekstrak nominal ringkasan penjualan, memeriksa keseimbangan aritmetika
 * (ITEM SALES - DISCOUNT = OMSET = CASH + QR BCA + TIKTOK GO), dan memberi skor
 * kualitas antar-pass OCR tanpa pernah memalsukan digit angka.
 */

export interface ItemsSummaryTargets {
  targetItemSales: number;
  targetTotalQty: number;
}

export interface SummaryBalanceSnapshot {
  itemSales: number;
  discount: number;
  omsetCandidates: number[];
  cash: number;
  qrBca: number;
  tiktokGo: number;
  settlementCash: number;
  jumlahUang: number;
  payOk: boolean;
  salesOk: boolean;
  settlementMismatch: boolean;
  isBalanced: boolean;
}

/**
 * Mengekstrak nominal rupiah bulat dari kecocokan regex pertama (pemisah ribuan titik/koma).
 */
export function extractSummaryMoney(text: string, labelRe: RegExp): number {
  const m = labelRe.exec(text);
  if (!m?.[1]) return 0;
  const raw = m[1].replace(/[^\d.,]/g, '');
  if (!raw) return 0;
  const norm = raw.replace(/[.,]/g, '');
  const val = parseInt(norm, 10);
  return Number.isFinite(val) && val > 0 ? val : 0;
}

/**
 * Mengurai komponen nominal utama & status keseimbangan dari teks SUMMARY SALES.
 */
export function inspectSummaryBalance(text: string): SummaryBalanceSnapshot {
  const cleanText = text
    .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3')
    .replace(/(\d{1,3})\s*([.,])\s*(\d{3})\b/g, '$1$2$3');
  const itemSales = extractSummaryMoney(
    cleanText,
    /\b(?:[i1l]?t[e3]?[mnrh]|[i1l]tn)\s*sales\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const discM =
    /\bd[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,3}|b[i1]u[i1]?|bru|ari)\s*,?\s*[:=-]?\s*\(?\s*(\d{1,3}(?:[.,]\d{3})*)\s*\)?/i.exec(
      cleanText,
    );
  const discount = discM ? parseInt(discM[1].replace(/[.,]/g, ''), 10) || 0 : 0;

  const omsetCandidates = [
    extractSummaryMoney(
      cleanText,
      /(?<!total\s)(?<!tota[\])!]\s)\b(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
    ),
    extractSummaryMoney(
      cleanText,
      /\b(?:total|tota[\])!])\s+(?:om[sz]et|onset|0nset|wset|0mset)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
    ),
    extractSummaryMoney(
      cleanText,
      /\bg(?:ross|oss)\s*(?:sat\s*cs|sa[lt]\s*c?s|shles|ses|s[a-z]{2,5})\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
    ),
  ].filter((v) => v > 0);

  const cash = extractSummaryMoney(
    cleanText,
    /(?<!settlement\s)(?<!total\s)(?<!tota[\])!]\s)\bcash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const qrBca = extractSummaryMoney(
    cleanText,
    /(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r|f[o0]r)[\s_./-]*b[\s_./-]*ca\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const tiktokGo = extractSummaryMoney(
    cleanText,
    /\bt[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0]|gq)\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const settlementCash = extractSummaryMoney(
    cleanText,
    /\b(?:total|tota[\])!])\s+settlement\s+cash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const jumlahUang = extractSummaryMoney(
    cleanText,
    /\bjumlah\s+uang\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );

  const payOk =
    omsetCandidates.length > 0 &&
    cash > 0 &&
    qrBca > 0 &&
    omsetCandidates.some((o) => cash + qrBca + tiktokGo === o);
  const salesOk = itemSales > 0 && omsetCandidates.some((o) => itemSales - discount === o);
  const hasCashMovement = /\bcash\s*(?:in|out)\s*[:=-]?\s*[1-9]/i.test(text);
  const selisihZero =
    /\b(?:sel[i1l]s[i1l]h|selish|salish)\s+(?:u?ang|lang)\b[^\n\d]{0,12}[~<\-]?\s*0(?:\b|$)/i.test(
      text,
    );
  const settlementMismatch =
    (settlementCash > 0 && cash > 0 && settlementCash !== cash && !hasCashMovement) ||
    (selisihZero &&
      settlementCash > 0 &&
      jumlahUang > 0 &&
      cash > 0 &&
      jumlahUang === cash &&
      settlementCash !== cash);

  return {
    itemSales,
    discount,
    omsetCandidates,
    cash,
    qrBca,
    tiktokGo,
    settlementCash,
    jumlahUang,
    payOk,
    salesOk,
    settlementMismatch,
    isBalanced: payOk && salesOk && !settlementMismatch,
  };
}

/**
 * Mengecek apakah teks SUMMARY SALES sudah seimbang secara aritmetika.
 */
export function isSummaryOcrBalancedText(text: string): boolean {
  return inspectSummaryBalance(text).isBalanced;
}

/**
 * Regex label `Total Qty Item Penjualan <angka>` yang tahan typo minor OCR termal
 * (mis. Oty/Qty, ltem/Ites/Item, penjua1an).
 */
export const SUMMARY_TOTAL_QTY_LINE_RE =
  /(\btota[l1\]\)!]\s+[oq]ty\s+(?:[i1l|]?te[mnrsw]\s+)?(?:penj\w*|sales)?\s*[:=-]?\s*)(\d{1,4})\b/i;

/**
 * Mengekstrak target ITEM SALES dan Total Qty Item Penjualan dari teks ringkasan.
 */
export function extractSummaryTargets(summaryText: string): ItemsSummaryTargets {
  if (!summaryText) return {targetItemSales: 0, targetTotalQty: 0};
  const targetItemSales = extractSummaryMoney(
    summaryText,
    /\b(?:[i1l]?t[e3]?[mnr]|[i1l]tn)\s*sales\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const qtyM = SUMMARY_TOTAL_QTY_LINE_RE.exec(summaryText);
  const targetTotalQty = qtyM ? parseInt(qtyM[2], 10) || 0 : 0;
  return {targetItemSales, targetTotalQty};
}

/**
 * Mengoreksi angka `Total Qty Item Penjualan` di teks ringkasan bila berbeda dari qty item
 * terverifikasi dan memenuhi bukti ketat: terlihat di pass OCR lain ATAU berbeda tepat 1 digit
 * yang sering tertukar oleh OCR termal (mis. 28 <-> 26, 81 <-> 61).
 */
export function reconcileSummaryTotalQtyText(
  summaryText: string,
  verifiedQty: number,
  altTexts?: string[],
): {text: string; replaced: boolean} {
  if (!summaryText || !Number.isFinite(verifiedQty) || verifiedQty <= 0) {
    return {text: summaryText, replaced: false};
  }
  const curMatch = SUMMARY_TOTAL_QTY_LINE_RE.exec(summaryText);
  if (!curMatch) return {text: summaryText, replaced: false};
  const curQty = parseInt(curMatch[2], 10) || 0;
  if (curQty === verifiedQty) return {text: summaryText, replaced: false};

  const seenInAlt = Boolean(
    altTexts?.some((alt) => {
      const am = SUMMARY_TOTAL_QTY_LINE_RE.exec(alt);
      return am && parseInt(am[2], 10) === verifiedQty;
    }),
  );
  const digitConfusable = curQty > 0 && isSingleDigitConfusableInt(curQty, verifiedQty);
  if (!seenInAlt && !digitConfusable) {
    return {text: summaryText, replaced: false};
  }
  return {
    text: summaryText.replace(SUMMARY_TOTAL_QTY_LINE_RE, `$1${verifiedQty}`),
    replaced: true,
  };
}

/**
 * Memilih angka `Total Qty Item Penjualan` berdasarkan konsensus mayoritas lintas pass OCR
 * bila nilai saat ini hanya muncul sekali dan kandidat pembanding yang mirip 1 digit muncul >= 2 kali.
 */
export function pickConsensusTotalQtyFromPasses(
  bestText: string,
  allTexts: string[],
): string {
  if (!bestText || allTexts.length < 2) return bestText;
  const curMatch = SUMMARY_TOTAL_QTY_LINE_RE.exec(bestText);
  if (!curMatch) return bestText;
  const curQty = parseInt(curMatch[2], 10) || 0;
  if (curQty <= 0) return bestText;

  const counts = new Map<number, number>();
  for (const t of allTexts) {
    const m = SUMMARY_TOTAL_QTY_LINE_RE.exec(t);
    const v = m ? parseInt(m[2], 10) || 0 : 0;
    if (v > 0) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const curCount = counts.get(curQty) ?? 0;
  const bestCandidate = Array.from(counts.entries())
    .filter(([val, cnt]) => val !== curQty && cnt >= 2 && cnt > curCount && isSingleDigitConfusableInt(curQty, val))
    .sort((a, b) => b[1] - a[1])[0];
  if (!bestCandidate) return bestText;
  return bestText.replace(SUMMARY_TOTAL_QTY_LINE_RE, `$1${bestCandidate[0]}`);
}

