/**
 * Modul Normalizer: Kata & Nama Menu Cimol
 * Menormalkan kata-kata typo pada item menu penjualan (serta memancarkan ulang
 * normalisasi tampilan nama item menu `normalizeMenuItemDisplayName`) tanpa mengarang angka/ukuran.
 */

import {applyTypoRules, type TypoRule} from '../PendukungOCRoffline/thermalTypoDictionary';
export {normalizeMenuItemDisplayName} from '../PendukungOCRoffline/menuItemDisplay';

export const MENU_WORD_TYPO_RULES: readonly TypoRule[] = [
  [/\b(?:ctm[o0]l|cm[o0]l|cih[o0]l|cin[o0]l|c1m[o0]l|cl[o0]l|cimo\]|cimo\))\b/gi, 'CIMOL'],
  [/\bmix\s+bojo\s+t\s+(ayam|beef|mozza)\b/gi, 'MIX BOJOT $1'],
  [/\bmix\s+mozz\s+a\s+(ayam|beef)\b/gi, 'MIX MOZZA $1'],
  [/\bmix\s+bojo\s+t\b/gi, 'MIX BOJOT'],
  [/\bmix\s+mozz\s+a\b/gi, 'MIX MOZZA'],
  [/\bcimol\s+m[o0]\s*2\s*2a?\b/gi, 'CIMOL MOZZA'],
  [/\b0jot\b/gi, 'BOJOT'],
  [/\b(?:b[o0]j[o0u]t?|8[o0]j[o0u]t?)\b/gi, 'BOJOT'],
  [/\bm[o0][z27]{2}a?\b/gi, 'MOZZA'],
  [/\bm[o0]\s*2\s*2a?\b/gi, 'MOZZA'],
  [/\bcimol\s+mozarella\b/gi, 'CIMOL MOZZARELLA'],
  [/\bp[o0u]r[s5][it1l\]!)j]+(?=\s|$)/gi, 'PORSI'],
  [/\b(?:be5ar|8esar|bes4r)\b/gi, 'BESAR'],
  [/\b(?:kec[i1l]{1,2}|kbc[i1l]|yec[i1l]l?|aectl|keoi[\]1l]?)(?=\s|$)/gi, 'KECIL'],
  [/\b(?:mtv|mtx|m1x)\b/gi, 'MIX'],
  [/\b(?:naeju|neu)\s+(?:ayam|avan)\b/gi, 'Ngeju Ayam'],
  [/\b(?:naeju|neu)\s+beef\b/gi, 'Ngeju Beef'],
  [/\bdouble\s+cremy\b/gi, 'Double Creamy'],
  [/\bkuah\s+kej(?=\s|$)/gi, 'KUAH KEJU'],
  [/\b(?:fr[o0]z[e3]n|frz[e3]n)\b/gi, 'FROZEN'],
  [/\ba[i1l]r\s+m[i1l]n[e3]r[a4]l\b/gi, 'AIR MINERAL'],
];

/**
 * Membersihkan typo ejaan kata menu penjualan pada teks OCR tanpa mengubah angka qty/harga/subtotal.
 */
export function normalizeMenuWordTypos(rawText: string): string {
  if (!rawText) return '';
  return applyTypoRules(rawText, MENU_WORD_TYPO_RULES);
}
