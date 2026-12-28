/**
 * Modul Normalizer: Header, Kategori & Label Pembayaran
 * Menormalkan salah baca ejaan pada header Shift Report Settlement, baris Category:,
 * SUMMARY SALES, METHOD OF PAYMENT, JENIS PEMESANAN, serta label VOID/Cash tanpa mengubah nominal.
 */

import {
  TABLET_MODAL_TYPO_RULES,
  THERMAL_SUMMARY_TYPO_RULES,
  applyTypoRules,
  type TypoRule,
} from '../PendukungOCRoffline/thermalTypoDictionary';

export const CATEGORY_AND_CHANNEL_TYPO_RULES: readonly TypoRule[] = [
  [/\b(?:sh[i1l]ft|5h[i1l]ft|sh[i1l]t)\s+r[e3]p[o0]rt\s+s[e3]tt?[l1][e3][mns][e3]nt\b/gi, 'Shift Report Settlement'],
  [/\bsales\s+rece[i1l]pt\b/gi, 'Sales Receipt'],
  [/\btotal\s+cust[o0]mer\b/gi, 'Total Customer'],
  [/\bf[i1l]rst\s+l[o0]g[i1l]n\b/gi, 'First Login'],
  [/\bcateg[o0]r[vy]\s*:\s*bundl?[i1l]ng\b/gi, 'Category:Bundling'],
  [/\bcateg[o0]r[vy]\s*:\s*cim[o0]l\s+ay[a4]m\b/gi, 'Category: Cimol Ayam'],
  [/\bcateg[o0]r[vy]\s*:\s*cim[o0]l\s+b[e3][e3]f\b/gi, 'Category: Cimol Beef'],
  [/\bcateg[o0]r[vy]\s*:\s*cim[o0]l\s+b[o0]j[o0]t\b/gi, 'Category: Cimol Bojot'],
  [/\bcateg[o0]r[vy]\s*:\s*cim[o0]l\s+m[i1l]x\b/gi, 'Category: Cimol Mix'],
  [/\bcateg[o0]r[vy]\s*:\s*cim[o0]l\s+m[o0][z27]{2}a?\b/gi, 'Category: Cimol Mozza'],
  [/\bcateg[o0]r[vy]\s*:\s*cim[o0]l\s+ku[a4]h\b/gi, 'Category: Cimol Kuah'],
  [/\b(?:gw[o0]ss|gr[o0]ss|goss)\s+sales\b/gi, 'GROSS SALES'],
  [/\b(?:qr|gr|or|0r)[\s_./-]*b[\s_./-]*ca\b/gi, 'QR BCA'],
  [/\bqr[i1l]s\s+b[c]a\b/gi, 'QRIS BCA'],
  [/\bg[o0]\s*f[o0]{2}d\b/gi, 'GOFOOD'],
  [/\bgr[a4]b\s*f[o0]{2}d\b/gi, 'GRABFOOD'],
  [/\bsh[o0]p[e3]{2}\s*f[o0]{2}d\b/gi, 'SHOPEEFOOD'],
  [/\bd[i1l]ne\s*[i1l]n\b/gi, 'DINE IN'],
];

/**
 * Membersihkan typo header struk, kategori POS, ringkasan omset, dan kanal pembayaran
 * tanpa memodifikasi angka atau mengarang nama cabang.
 */
export function normalizeHeaderAndPaymentTypos(rawText: string): string {
  if (!rawText) return '';
  const withTablet = applyTypoRules(rawText, TABLET_MODAL_TYPO_RULES);
  const withSummary = applyTypoRules(withTablet, THERMAL_SUMMARY_TYPO_RULES);
  return applyTypoRules(withSummary, CATEGORY_AND_CHANNEL_TYPO_RULES);
}
