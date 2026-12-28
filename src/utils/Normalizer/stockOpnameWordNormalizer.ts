/**
 * Modul Normalizer: Kata & Item Stock Opname (SO)
 * Menormalkan typo ejaan label/nama barang pada hasil OCR formulir Stock Opname
 * (`Paper Bag`, `Paper Bowl (Kuah)`, `Bumbu Kaldu`, `Bumbu Keju Pedas`, `Chili Oil`,
 * `Pilus Cikur`, `Sendok`, dan item cimol) tanpa mengubah angka stok awal/masuk/keluar/sisa.
 */

import {applyTypoRules, type TypoRule} from '../PendukungOCRoffline/thermalTypoDictionary';

export const STOCK_OPNAME_WORD_TYPO_RULES: readonly TypoRule[] = [
  [/\bp[a4]p[e3]r\s*[b8][a4][gq9]\b/gi, 'Paper Bag'],
  [/\bp[a4]p[e3]r\s*[b8][o0][wv][l1](?:\s*\(\s*k[uv][a4]h\s*\))?/gi, 'Paper Bowl (Kuah)'],
  [/\b(?:bum[bp][uvy0]|burnbu|bumbu)\s*k[a4][l1]d[uv]\b/gi, 'Bumbu Kaldu'],
  [/\b(?:bum[bp][uvy0]|burnbu|bumbu)\s*k[e3]j[uv]\s*p[e3]d[a4][s5]\b/gi, 'Bumbu Keju Pedas'],
  [/\bch[i1l]{1,2}[i1l]\s*[o0][i1l]{1,2}\b/gi, 'Chili Oil'],
  [/\bp[i1l]{1,2}[uv][s5]\s*c[i1l]k[uv]r\b/gi, 'Pilus Cikur'],
  [/\bs[e3]nd[o0]k\b/gi, 'Sendok'],
  [/\bc[i1l]m[o0]l\s*k[e3]j[uv]\s*\(\s*m[o0][z27]{2}a?\s*\)/gi, 'Cimol Keju (Mozza)'],
  [/\ba[i1l]r\s*m[i1l]n[e3]r[a4]l\s*600\s*m[l1]\b/gi, 'Air Mineral 600 mL'],
];

/**
 * Membersihkan typo kata item/label Stock Opname tanpa mengubah nilai stok atau tanggal.
 */
export function normalizeStockOpnameWords(rawText: string): string {
  if (!rawText) return '';
  return applyTypoRules(rawText, STOCK_OPNAME_WORD_TYPO_RULES);
}
