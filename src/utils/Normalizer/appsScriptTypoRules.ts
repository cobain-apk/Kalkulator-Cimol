/**
 * Modul Normalizer: Sumber Induk Aturan Typo Online OCR & Google Apps Script (Code.gs)
 * Menyatukan normalisasi kata typo (menu terpotong, header/summary POS, bumbu, dan kanal bayar)
 * antara `neatOnlineSalesOcrText` di klien dan `fixTypos_` di `Code.gs` tanpa mengubah nominal.
 */

import {
  BUMBU_AND_TOPPING_TYPO_RULES,
  applyTypoRules,
  type TypoRule,
} from '../PendukungOCRoffline/thermalTypoDictionary';
import {CATEGORY_AND_CHANNEL_TYPO_RULES} from './headerAndPaymentNormalizer';

/**
 * Aturan penggabungan fragmen nama menu yang terpotong/terbungkus antarbaris (dipakai Online OCR & Code.gs).
 */
export const SHARED_WRAPPED_FRAGMENT_RULES: readonly TypoRule[] = [
  [/\bDouble\s+N\s*\n+\s*geju\b/gi, 'Double Ngeju'],
  [/\bNgeju\s+Ay\s*\n+\s*am\b/gi, 'Ngeju Ayam'],
  [/\bNgeju\s+Be\s*\n+\s*ef\b/gi, 'Ngeju Beef'],
  [/\bMIX\s+BOJO\s*\n+\s*T\s+(AYAM|BEEF|MOZZA)\b/gi, 'MIX BOJOT $1'],
  [/\bMIX\s+MOZZ\s*\n+\s*A\s+(AYAM|BEEF)\b/gi, 'MIX MOZZA $1'],
];

/**
 * Aturan standar kata menu & ukuran yang aman dipakai bersama di Online OCR maupun Google Apps Script.
 */
export const SHARED_MENU_AND_ITEM_TYPO_RULES: readonly TypoRule[] = [
  [/\b(?:naeju|neu)\s+(?:ayam|avan)\b/gi, 'Ngeju Ayam'],
  [/\b(ngeju\s+ayam)\s+shall\b/gi, '$1 SMALL'],
  [/\b(?:ctm[o0]l|cin[o0]l|cih[o0]l|cim[a4]l|c1m[o0]l|cl[o0]l|cim[l\]]|cm[o0]l)\b/gi, 'CIMOL'],
  [/\bCIMOL\s+MO77A\s+PORSJ\s+KECII\b/gi, 'CIMOL MOZZA PORSI KECIL'],
  [/\bm[o0][z27]{2}a?\b/gi, 'MOZZA'],
  [/\b(?:be5ar|8esar|bes4r)\b/gi, 'BESAR'],
  [/\b0jot\b/gi, 'BOJOT'],
  [/\bCIMOL\s+MOZARELLA\b/gi, 'CIMOL MOZZARELLA'],
  [/\bmix\s+bojot\s+mozza\s+t\s+(?=\d)/gi, 'MIX BOJOT MOZZA '],
  [/\bmix\s+hv\s+a\s+ay\b/gi, 'MIX MOZZA AYAM'],
  [/\bkuah\s+kej(?=\s|$)/gi, 'KUAH KEJU'],
  [
    /\bcategory\s*:\s*(?:cim[o0]l|cih[o0]l|cimo\]|cin[o0\]]?)\s+fr[o0]z[e3]n\b/gi,
    'Category: Cimol Frozen',
  ],
  [/\bcim[o0]l\s+fr[o0]z[e3]n\b/gi, 'Cimol Frozen'],
  [/\bair\s+mineral(?:\s*600\s*ml)?\b/gi, 'Air Mineral 600 ML'],
  [/\bpaper\s*bag\b/gi, 'Paper Bag'],
  [/\bpaper\s*bowl(?:\s*\(\s*kuah\s*\))?\b/gi, 'Paper Bowl (Kuah)'],
];

/**
 * Aturan standar header ringkasan POS & kanal bayar (sinkron antara `Normalizer` & `Code.gs`).
 */
export const SHARED_SUMMARY_AND_CHANNEL_TYPO_RULES: readonly TypoRule[] = [
  [/pratinjau\s+sett[i1l]e[mn]ent(?:[BF]E)?/gi, 'Pratinjau Settlement'],
  [/konf[i1l]rmas[i1l]\s+(?:sett\w*|sewt\w*)/gi, 'Konfirmasi Settlement'],
  [/\bsettlesent\b/gi, 'Settlement'],
  [/\b(?:gummary|sumnary|sunnmary|sunnare|s[uv][mn]{2,4}[ae]r[ye]?)\s*sales\b/gi, 'SUMMARY SALES'],
  [/\b(?:gw[o0]ss|gr[o0]ss|goss)\s*(?:s[ae3]l[e3]s[a-z]{0,2}|ses|shles|shes|wes|s[mn][gq][s5]|sags)\b/gi, 'GROSS SALES'],
  [/\b(?:[1il|]?tem|iten|iteh)\s*sales\b/gi, 'ITEM SALES'],
  [/\b(?:nethod|hethod|nethdd|hethd|methd|heh|[nm]eth[do]{2})\s*o[fe]\s*payment\b|\bheth\w*\s+yment\b/gi, 'METHOD OF PAYMENT'],
  [/j[ef]n[ti1l]s[\s_-]+pemesanan/gi, 'JENIS PEMESANAN'],
  [/\bdiscount\s*b(?:[il1]{1,3}|ry)\b,?/gi, 'DISCOUNT BILL'],
  [/\btota[l1\]\)!]?\s+qty\s+[i1l]?te[mnrs]\b/gi, 'Total Qty Item'],
  [/\btota[l1\]\)!]?\s+qty\b/gi, 'Total Qty'],
  [/\b(?:jumlah|juslah|junlah|yuma)\s+(?:u?ang|lang)\b/gi, 'Jumlah Uang'],
  [/\b(?:selis[i1l][nh]|selisth|salish|selish|sel1sih|sel1eth)\s+(?:u?ang|lang)\b/gi, 'Selisih Uang'],
  [/\b(?:tota[l1\]\)!]\s+(?:[o0][mn][sz]s?[e3s]{1,2}[t!]|met|set)|otal\s+set)\b/gi, 'Total Omset'],
  [/\btota[l1\]\)!]\s+settlement\s+c(?:ash|oon|ozi)\b/gi, 'Total Settlement Cash'],
  [/\breport\s*no\s*[:;]/gi, 'ReportNo :'],
  [/\b(?:take\s*away|takeaway)\b/gi, 'TAKE AWAY'],
  [/\b(?:gr|or|0r|qr)[\s_./-]*b[\s_./-]*ca\b/gi, 'QR BCA'],
  [/\btik\s*tok\s*(?:go|60|g0)\b|\btiktok\s*(?:60|g0)\b/gi, 'TIKTOK GO'],
  [/\bcash\b(?=\s+\d)/gi, 'CASH'],
];

/**
 * Aturan standar level & bumbu yang sinkron dengan `Code.gs`.
 */
export const SHARED_MODIFIER_AND_LEVEL_TYPO_RULES: readonly TypoRule[] = [
  ...BUMBU_AND_TOPPING_TYPO_RULES,
  [/\bl[ae]vel\s*pedas\b/gi, 'Level Pedas'],
  [/\b(?:co-)?ll?v\.?\s*(\d)\b/gi, 'Lv $1'],
];

/**
 * Menormalkan satu baris teks OCR penjualan (Online/Hybrid) memakai satu kamus induk bersama,
 * sambil mempertahankan kapitalisasi `'Porsi'` / `'Kecil'` pada baris bumbu agar aman untuk modifier.
 */
export function normalizeOnlineReceiptLineTypos(rawLine: string): string {
  if (!rawLine) return '';
  let out = rawLine
    .replace(/\bp[o0u]r[s5][it1l\]!)j]+(?=\s|$)/gi, (w) => (w === 'Porsi' ? 'Porsi' : 'PORSI'))
    .replace(
      /\b(?:ke\s*c(?:[i1]l\]?|[i1]{1,2}|l)?|yec[i1l]|aectl|kbc[i1]l)(?=\s|$)/gi,
      (w) => (w === 'Kecil' ? 'Kecil' : 'KECIL'),
    );

  out = applyTypoRules(out, SHARED_MENU_AND_ITEM_TYPO_RULES);
  out = applyTypoRules(out, SHARED_MODIFIER_AND_LEVEL_TYPO_RULES);
  out = applyTypoRules(out, CATEGORY_AND_CHANNEL_TYPO_RULES);
  out = applyTypoRules(out, SHARED_SUMMARY_AND_CHANNEL_TYPO_RULES);
  out = out
    .replace(/\b(?:eo)?v[o0][i1l]d\s+(b[i1l]{2,3}|[i1]?te[mnrs])\b/gi, (_, kind: string) =>
      /b/i.test(kind) ? 'Void Bill' : 'Void Item',
    )
    .replace(/(?<![\d.,:-])(\d{1,3})\s+(000)(?!\d)/g, '$1.$2');

  return out;
}

/**
 * Menormalkan teks OCR utuh lintas baris memakai kamus induk yang sinkron dengan Google Apps Script (`Code.gs`).
 */
export function normalizeOnlineAndAppsScriptText(rawText: string): string {
  if (!rawText) return '';
  let out = applyTypoRules(rawText.replace(/\r\n/g, '\n'), SHARED_WRAPPED_FRAGMENT_RULES);
  out = out.replace(
    /\b(CIMOL\s+AY|CIMOL\s+BE|CIMOL\s+BO|CIMOL\s+MO)\s*\n+\s*(AM|EF|JOT|ZZA)\b/gi,
    (_, a: string, b: string) => `${a}${b}`.replace(/\s+/g, ' '),
  );
  return out
    .split('\n')
    .map((line) => normalizeOnlineReceiptLineTypos(line))
    .join('\n');
}
