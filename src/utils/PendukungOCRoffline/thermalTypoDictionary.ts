/**
 * Modul Pendukung OCR Offline: Thermal & Tablet Typo Dictionary
 * Kumpulan aturan koreksi typo kata domain struk POS (thermal maupun layar tablet)
 * tanpa pernah mengarang angka maupun nama cabang.
 */

export type TypoRule = readonly [pattern: RegExp, replacement: string];

/**
 * Perbaikan typo umum pada header modal / layar tablet settlement POS (contoh: foto tablet 26-0286).
 * Menggunakan batas non-huruf `(?:^|[^A-Za-z])` agar tetap cocok meski menempel underscore `___NETHDD`.
 */
export const TABLET_MODAL_TYPO_RULES: readonly TypoRule[] = [
  [/pratinjau\s+sett[i1l]e[mn]ent(?:[BF]E)?/gi, 'Pratinjau Settlement'],
  [/konf[i1l]rmas[i1l]\s+(?:sett\w*|sewt\w*)/gi, 'Konfirmasi Settlement'],
  [/s[uv][mn]{2,4}[ae]r[ye]?\s*sales/gi, 'SUMMARY SALES'],
  [/(?:[nm]eth[do]{2}|[_\\|]ethod|[mnh]et(?:ung|hd|h)?)\s*o[fe]\s*pa[ty]m?[e3]nt/gi, 'METHOD OF PAYMENT'],
  [/j[ef]n[t\]i1l]?s[\s_-]+pemesa[nm]an|(?:ents|jen[t\]i1l]?s)[-\s]+(?:p|r)emesa[nm]an/gi, 'JENIS PEMESANAN'],
  [/\bjumlah\s+uang\s+tuna[i1l]?\b/gi, 'Jumlah Uang Tunai'],
  [/\bselis[i1l][nh]\s+uang\s+tuna[i1l]{0,2}\b/gi, 'Selisih Uang Tunai'],
  [/\becash(?=\s+\d)/gi, 'CASH'],
  [/\b5hift\s+report\b/gi, 'Shift Report'],
  [/\bsales\s+rece[i1l]pt\b/gi, 'Sales Receipt'],
  [/\breport\s*no\s*[:;]/gi, 'ReportNo :'],
  [/\b(?:take\s*a[nwv][a4][yv]|takeaway)\b/gi, 'TAKE AWAY'],
  [/^\s*[-_=—~.\s|]*Ctee[-_=—~]*MODIFIER[-_=—~o\s|]*$/gim, '---MODIFIER---'],
  [/\b(?:fe|be|ge|ee)(?=total\b|qr\s*bca\b|cash\b|omset\b|item\s*sales\b|take\s*away\b)/gi, ' '],
  [/(?:^|[^A-Za-z\n])[-_=—~]{2,}\s*(SUMMARY\s+SALES|METHOD\s+OF\s+PAYMENT|JENIS\s+PEMESANAN|MODIFIER)\s*[-_=—~]{2,}[^\n]*/gi, '\n---$1---'],
  [/^[^\n\d]*(?:^|[^A-Za-z\n])SUMMARY\s+SALES[^\n\d]*$/gim, '---SUMMARY SALES---'],
  [/^[^\n]*(?:^|[^A-Za-z\n])JENIS\s+PEMESANAN\b[^\n]*$/gim, '---JENIS PEMESANAN---'],
];

/**
 * Perbaikan typo kata pada bagian header & ringkasan struk termal.
 */
export const THERMAL_SUMMARY_TYPO_RULES: readonly TypoRule[] = [
  [/(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r|f[o0]r)[\s_./-]*b[\s_./-]*ca(?![A-Za-z0-9])/gi, 'QR BCA'],
  [/(?<![A-Za-z0-9])(?:qr|gr|or|0r|@r)[\s_./-]*bc(?=\s*[:=-]?\s*\d{1,3}[.,]\d{3})/gi, 'QR BCA'],
  [/\btiktok\s*(?:60|g[(@C0])(?=\s*[:=-]?\s*\d|\s|$)/gi, 'TIKTOK GO'],
  [/\b(?:gummary|sumnary|sunnmary|sunnare)\s*sales\b/gi, 'SUMMARY SALES'],
  [/\b(?:[mnw]ethod|hethod|nethdd|hethd|methd|heh|[mn]etung|het)\s*of\s*pa[tyi1l][mn]?[e3]?nt\b|\bheth\w*\s+yment\b/gi, 'METHOD OF PAYMENT'],
  [/\b(?:onset|wset|0mset)(?=\s*[:=-]?\s*\d{1,3}\s*[.,]\s*\d{3})/gi, 'OMSET'],
  [/\b(?:gwoss|gr[o0]ss|goss)\s*(?:s[ae3]l?[e3]s[a-z]{0,2}|ses|shles|shes|wes|s[mn][gq][s5]|sags)\b/gi, 'GROSS SALES'],
  [/(?:^|\b|\[)(?:[1il|]?tem|iten|iteh|ten)\s*[§$s5]?\s*(?:sales|ales)\b/gi, 'ITEM SALES'],
  [/\bdis[cs][o0]unt\s*(?:b(?:[il1]{1,3}|ry)|ari)\b,?/gi, 'DISCOUNT BILL'],
  [/\b0jot\b|\bbojut\b/gi, 'BOJOT'],
  [/\bR1\.(\d{3})\s*\/\s*RW\s*\.?\s*(\d{2,3})\b/gi, 'RT.$1/RW.$2'],
  [/(?<![A-Za-z0-9])(?:ash|suash|sash|cuash|cah|c4sh|ca5h)(?=\s*[:=-]?\s*\d{1,3}[.,]\d{3})/gi, 'CASH'],
  [/\b(?:sel[i1l]s[i1l][nh]|sel1sih|selish|salish|sel1eth|selisth)\s+(?:u?ang|lang)\b/gi, 'Selisih Uang'],
  [/\b(?:jumlah|juslah|junlah)\s+(?:u?ang|lang)\b/gi, 'Jumlah Uang'],
  [/\b(?:tota[l1\]\)!]\s+(?:[o0][mn][sz]s?[e3s]{1,2}[t!]|met|set)|otal\s+set)\b/gi, 'Total Omset'],
  [/\btota[l1\]\)!]\s+settlement\s+c(?:ash|oon|ozi)\b/gi, 'Total Settlement Cash'],
  [/\btota[l1\]\)!]\s+qty\b/gi, 'Total Qty'],
  [/\btotes\s+receipt\b/gi, 'Sales Receipt'],
  [/\brepo\s+stoner\b/gi, 'Total Customer'],
  [/\b(selisih\s+uang)\b[^\n\d]{0,12}[~<\-]?\s*0(?:\b|$)/gi, '$1 0'],
  [/\b(take\s*away)\s+-\s+(?=\d)/gi, '$1 '],
  [/\b(total)\s+(?:co|-)\s+(?=\d{1,3}\s+\d{1,3}[.,]\d{3})/gi, '$1 '],
  [/\bmix\s+bojot\s+mozza\s+t\s+(?=\d)/gi, 'MIX BOJOT MOZZA '],
  [/\bmix\s+hv\s+a\s+ay\b/gi, 'MIX MOZZA AYAM'],
];

/**
 * Kamus tunggal typo nama bumbu, topping, & modifier rasa pada struk (thermal, tablet, maupun online OCR).
 * Hanya membetulkan ejaan kata bumbu yang jelas — tidak pernah mengubah angka qty/nominal.
 */
export const BUMBU_AND_TOPPING_TYPO_RULES: readonly TypoRule[] = [
  [/\b(?:bunby|bumby|bunbu|bumbv|bumb0|burnbu|burbu|buby|bunbo|gumbu|bumpu)\b/gi, 'Bumbu'],
  [/\btop+ing\b/gi, 'Topping'],
  [/\bt[i1l]?d[a4]?k\s+p[a4]?k[a4]?[i1l!]?(?=\s|$|\d)/gi, 'Tidak Pakai'],
  [/\b[a4][s5][i1l]n\s+[pf]e[dg][a4]?[s5g9]?\b/gi, 'Asin Pedas'],
  [/\b(?:[eg]xtr[ae]|ekstra)\s+[pf]e[dg][a4]?[s5g9]?\b/gi, 'Extra Pedas'],
  [/\b(?:t?[a4][yv][a4]?[mnr]|[a4][yv][a4])\s+[b8][a4][wvv][a4][mn]?[gq9]\b/gi, 'Ayam Bawang'],
  [/\b(?:[b8][a4]\s*l[a4]d[o0qgda]|b[a4]l[a4]ao)\b/gi, 'Balado'],
  [/\b(?:[b8e][a4e]rb[e3]?q[uv]?e?|b[a4]rbe[qg][uv]?e?|b[a4]rb[e3]?[ck]u|b[a4]rbece|b[a4]rbque)\b/gi, 'Barbeque'],
  [/\b(?:j[a4]?g[uvo]n[gq]?|j[a4]gun|jong)\s+(?:[b8r][a4][kx][a4]?r?|[b8]kr)\b/gi, 'Jagung Bakar'],
  [/\b(?:[do][a4][uv][nm]|daum)\s+j[e3a]?r[uv][kx1l]?\b/gi, 'Daun Jeruk'],
  [/\b[b8][a4](?:[wv]|vv)[a4]?n[gq]\s+(?:put\s*[i1l]?h?|pth|fo)\s+g[o0]r[e3]?n?[gq9]?\b/gi, 'Bawang Putih Goreng'],
  [/\b[b8][a4](?:[wv]|vv)[a4]?n[gq]\s+put\s+[i1l]?h?\b/gi, 'Bawang Putih'],
  [/\b[b8][a4](?:[wv]|vv)[a4]?n[gq]\s+put[i1l]h\s+grg\b/gi, 'Bawang Putih Goreng'],
];

/**
 * Perbaikan typo kata pada bagian kategori & modifier (tanpa menyentuh angka atau nama cabang).
 */
export const MODIFIER_WORD_TYPO_RULES: readonly TypoRule[] = [
  [/^\s*(?:e{2,}|bunby|bumbu)\s+modifier(?:\s+ok)?\s*$/gim, '---MODIFIER---'],
  [/\b(?:[tT]{1,3}\s+)?[wv]odif[i1l]er\b/gi, 'MODIFIER'],
  ...BUMBU_AND_TOPPING_TYPO_RULES,
  [/\bpore[;:]?(?=\s|\d|$)/gi, 'Porsi'],
  [/\b(?:keoi[\]1l]?|kei[\])!1l]|ke[ci1l]?\])(?=\s|\d|$)/gi, 'Kecil'],
  [/\bl[ae]vel\s*pedas\b/gi, 'Level Pedas'],
  [/\b(?:co-)?ll?v\s*(\d)\b/gi, 'Lv $1'],
  [/(^|\n)\s*-?1v(?=[-\s]\d)/gi, '$1-Lv'],
  [/(^|\n)\s*_((?:Cimol|Tidak|Daun|Bawang|Asin|Balado|Barbeque|Jagung|Lv)\b)/gi, '$1-$2'],
  [/\b(?:naeju|neu)\s+(?:ayam|avan)\b/gi, 'Ngeju Ayam'],
  [/\b(ngeju\s+ayam)\s+shall\b/gi, '$1 SMALL'],
  [/\bsettlesent\b/gi, 'Settlement'],
];

/**
 * Memisahkan fragmen baris yang menempel akibat bingkai layar tablet POS
 * seperti `44.000 FETotal 10 176.000 FE`, `FETAKE AWAY`, `382.500Eo`, atau `clitlv 2 11 -`.
 */
export function cleanTabletModalBorderGluedText(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/(\d{1,3}(?:[.,]\d{3})+)\s+[BFG]E\s*(Total\b)/gi, '$1\n$2')
    .replace(/(\d{1,3}(?:[.,]\d{3})+)\s*([BFGE]E|[E]o)\s*$/gim, '$1')
    .replace(/(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,2})=\s*(?=\S)/g, '$1\n')
    .replace(/\b[BF]E(TAKE\s*AWAY)\b/gi, '$1')
    .replace(/clit(lv\s*\d)/gi, '\n$1');
}

/**
 * Menerapkan daftar aturan regex koreksi typo secara berurutan.
 */
export function applyTypoRules(input: string, rules: readonly TypoRule[]): string {
  let out = input;
  for (const [pattern, replacement] of rules) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Membetulkan typo nama bumbu, topping, dan modifier rasa saja (ringan, bisa dipakai bersama di online & offline).
 */
export function fixBumbuAndToppingTypos(rawText: string): string {
  if (!rawText) return '';
  return applyTypoRules(rawText, BUMBU_AND_TOPPING_TYPO_RULES);
}

/**
 * Membersihkan typo kata umum khusus tampilan modal tablet, struk termal & bagian modifier POS
 * tanpa mengubah nominal maupun menambahkan nama outlet.
 */
export function fixTabletAndModifierTypos(rawText: string): string {
  if (!rawText) return '';
  const unglued = cleanTabletModalBorderGluedText(rawText);
  const withTablet = applyTypoRules(unglued, TABLET_MODAL_TYPO_RULES);
  const withSummary = applyTypoRules(withTablet, THERMAL_SUMMARY_TYPO_RULES);
  return applyTypoRules(withSummary, MODIFIER_WORD_TYPO_RULES)
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*[©®™]+\s*/g, '')
        .replace(/\s+\{\s*$/g, '')
        .replace(/\s+(?:yo|RNR|Bin\s+SER\.?)\s*$/g, ''),
    )
    .join('\n');
}
