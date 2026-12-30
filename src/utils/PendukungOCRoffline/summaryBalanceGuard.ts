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
  const itemSales = extractSummaryMoney(
    text,
    /\b(?:[i1l]?t[e3]?[mnr]|[i1l]tn)\s*sales\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const discM = /\bdiscount\s*b[il1]{1,3}\s*[:=-]?\s*\(?\s*(\d{1,3}(?:[.,]\d{3})*)\s*\)?/i.exec(
    text,
  );
  const discount = discM ? parseInt(discM[1].replace(/[.,]/g, ''), 10) || 0 : 0;

  const omsetCandidates = [
    extractSummaryMoney(text, /(?<!total\s)\bom[sz]et\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i),
    extractSummaryMoney(text, /\btotal\s+om[sz]et\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i),
    extractSummaryMoney(text, /\bg(?:ross|oss)\s*s[a-z]{2,5}\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i),
  ].filter((v) => v > 0);

  const cash = extractSummaryMoney(
    text,
    /(?<!settlement\s)(?<!total\s)\bcash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const qrBca = extractSummaryMoney(
    text,
    /(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r|f[o0]r)[\s_./-]*b[\s_./-]*ca\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const tiktokGo = extractSummaryMoney(
    text,
    /\btiktok\s*g[o0]\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const settlementCash = extractSummaryMoney(
    text,
    /\btotal\s+settlement\s+cash\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const jumlahUang = extractSummaryMoney(
    text,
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
 * Mengekstrak target ITEM SALES dan Total Qty Item Penjualan dari teks ringkasan.
 */
export function extractSummaryTargets(summaryText: string): ItemsSummaryTargets {
  if (!summaryText) return {targetItemSales: 0, targetTotalQty: 0};
  const targetItemSales = extractSummaryMoney(
    summaryText,
    /\b(?:[i1l]?t[e3]?[mnr]|[i1l]tn)\s*sales\s*[:=-]?\s*(\d{1,3}(?:[.,]\d{3})+)/i,
  );
  const qtyM = /\btota[l1\]\)]\s+qty\s+(?:item\s+)?(?:penjualan|sales)?\s*[:=-]?\s*(\d{1,4})\b/i.exec(
    summaryText,
  );
  const targetTotalQty = qtyM ? parseInt(qtyM[1], 10) || 0 : 0;
  return {targetItemSales, targetTotalQty};
}
