/**
 * Modul Pendukung OCR Offline: OCR Quality Evaluator
 * Mendukung penilaian keterbacaan teks hasil scan offline, pengenalan kata kunci,
 * kategori, bundling, modifier, layar tablet settlement, dan ringkasan pembayaran.
 */
import {hasStructuredModifierSection} from './modifierSectionParser';

export interface OcrQualityResult {
  isReadable: boolean;
  score: number;
  nonEmptyLines: number;
  alnumRatio: number;
  matchedKeywords: string[];
  hasStructuredItemOrAmount: boolean;
  reason: string | null;
}

const QUALITY_KEYWORD_CHECKS: Array<{label: string; re: RegExp}> = [
  {label: 'Shift Report', re: /\bshift\s*report\b/i},
  {label: 'Report No', re: /\breport\s*no\b/i},
  {label: 'Category', re: /\bcategory\s*:/i},
  {label: 'ITEM SALES', re: /\bitem\s*sales\b/i},
  {label: 'GROSS SALES', re: /\bgross\s*sales\b/i},
  {label: 'OMSET', re: /\bomset\b/i},
  {label: 'METHOD OF PAYMENT', re: /\bmethod\s*of\s*payment\b/i},
  {label: 'CASH', re: /\bcash\b/i},
  {label: 'QR BCA', re: /\bqr\s*bca\b/i},
  {label: 'TIKTOK GO', re: /\btiktok\s*go\b/i},
  {label: 'Total', re: /\btotal\b/i},
  {label: 'Cimol', re: /\bcim[o0]l\b|\bmix\b/i},
  {label: 'Z-Report', re: /\bz[-\s]*report\b|\bpowered\s+by\s+klikit\b/i},
  {label: 'Stock Opname', re: /\[STOCK\s*OPNAME\]|\bSO_ROW\s*:/i},
  {label: 'Pratinjau Settlement', re: /\bpratinjau\s*settlement\b/i},
  {
    label: 'Modifier',
    re: /\b(?:modifier|modifer|bumbu|top+ing|level\s*pedas|lvl\s*pedas|daun\s*jeruk|bawang\s*putih|lv\s*\d|asin\s*pedas|jagung\s*bakar|balado|barbeque)\b/i,
  },
  {label: 'Bundling', re: /\b(?:bundl?ing|ngeju|menu\s*[12])\b/i},
  {
    label: 'Ringkasan Penjualan',
    re: /\b(?:summary\s*sales|jenis\s*pemesanan|sales\s*receipt|total\s*customer|jumlah\s*uang\s*tunai|selisih\s*uang\s*tuna)\b/i,
  },
];

const STRUCTURED_KEYWORDS = new Set([
  'Cimol',
  'Category',
  'ITEM SALES',
  'OMSET',
  'CASH',
  'QR BCA',
  'TIKTOK GO',
  'Z-Report',
  'Pratinjau Settlement',
  'Ringkasan Penjualan',
]);

export function evaluateOfflineOcrTextQuality(rawText: string): OcrQualityResult {
  const cleaned = (rawText ?? '').replace(/\r\n/g, '\n').trim();
  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && /[A-Za-z0-9]/.test(l));

  if (lines.length === 0) {
    return {
      isReadable: false,
      score: 0,
      nonEmptyLines: 0,
      alnumRatio: 0,
      matchedKeywords: [],
      hasStructuredItemOrAmount: false,
      reason: 'Teks hasil pemindaian kosong atau hanya berisi simbol tidak terbaca.',
    };
  }

  const compact = cleaned.replace(/\s+/g, '');
  const alnumCount = (compact.match(/[A-Za-z0-9]/g) ?? []).length;
  const alnumRatio = compact.length > 0 ? alnumCount / compact.length : 0;

  const matchedKeywords = QUALITY_KEYWORD_CHECKS.filter((item) => item.re.test(cleaned)).map(
    (item) => item.label,
  );

  // Cek baris item/nominal yang punya struktur uang (mis. 6.000, 11.000, 22.000, Rp15.000)
  const amountMatches =
    cleaned.match(/\b\d{1,3}(?:[.,]\d{3})+\b|\brp\.?\s*\d[\d.,]*/gi) ?? [];

  // Cek apakah terdapat item modifier / bundling dengan kuantitas (mis. Lv 1 Pedas Sedang 27, Daun Jeruk 13, Bawang Putih Goreng 12)
  const hasModifierItems = hasStructuredModifierSection(cleaned);

  const hasStructuredItemOrAmount =
    (amountMatches.length >= 1 &&
      (matchedKeywords.some((k) => STRUCTURED_KEYWORDS.has(k)) || amountMatches.length >= 3)) ||
    hasModifierItems;

  let score = 0;
  if (alnumRatio >= 0.72) score += 25;
  else if (alnumRatio >= 0.55) score += 15;
  else if (alnumRatio >= 0.4) score += 5;

  if (lines.length >= 8) score += 20;
  else if (lines.length >= 4) score += 12;
  else if (lines.length >= 2) score += 5;

  score += Math.min(35, matchedKeywords.length * 7);
  if (hasStructuredItemOrAmount) score += 20;
  score = Math.min(100, score);

  const isStockOpname = matchedKeywords.includes('Stock Opname');
  const isReadable = isStockOpname
    ? lines.length >= 2
    : alnumRatio >= 0.42 &&
      (score >= 38 || (matchedKeywords.length >= 2 && hasStructuredItemOrAmount)) &&
      (hasStructuredItemOrAmount || matchedKeywords.length >= 3);

  let reason: string | null = null;
  if (!isReadable) {
    if (lines.length <= 2) {
      reason = 'Hasil teks terlalu sedikit (kurang dari 3 baris terbaca).';
    } else if (alnumRatio < 0.42) {
      reason = 'Terlalu banyak karakter acak atau noise pada hasil scan.';
    } else if (matchedKeywords.length === 0) {
      reason = 'Tidak ditemukan kata kunci struk (Shift Report, Category, ITEM SALES, atau OMSET).';
    } else {
      reason = 'Struktur item atau nominal struk belum terbaca dengan jelas.';
    }
  }

  return {
    isReadable,
    score,
    nonEmptyLines: lines.length,
    alnumRatio: Number(alnumRatio.toFixed(2)),
    matchedKeywords,
    hasStructuredItemOrAmount,
    reason,
  };
}
