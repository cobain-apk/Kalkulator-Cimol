/**
 * Modul Pendukung OCR Offline: Modifier Line Normalizer
 * Membersihkan typo teks umum pada strip `MODIFIER` (Bumbu, Level Pedas, Topping, Menu Bundling)
 * serta membuang fragmen derau tepi pendek tanpa pernah mengarang angka kuantitas.
 */

const PURE_MODIFIER_NOISE_LINES: readonly RegExp[] = [
  /^[-—*•]?\s*\)\s*[A-Za-z]{1,3}\s*$/,
  /^[-—*•]?\s*[A-Za-z]\s*[,.;:'"`]\s*$/,
  /^[-—*•]?\s*jor\s+[A-Za-z]\s+\d\s+\d\s*$/i,
  /^[-—*•]?\s*ge\s+lt\s+lo\s*$/i,
  /^[-—*•]?\s*ow\s*$/i,
  /^[-—*•]?\s*won\s+f167\b.*$/i,
  /^[-—*•]?\s*\d\s+o-?\s*$/i,
  /^[-—*•~\s]*hodif[i1l]er[-—*•~\s]*$/i,
  /^[-—*•~\s]*[a-z]{1,2}[tT]\s+modif[i1l]er[-—*•~\s]*$/i,
  /^[-—*•~\s]*(?:won\s+if\s*ier\b.*|rr\s+mad\s+tt\s+yr\b.*)$/i,
  /^[-—*•~\s]*ot\s*[—\-]+\s*cam\s*$/i,
  /^[-—*•~\s]*n,n\.?\s*$/i,
  /^[-—*•~\s]*\[[A-Za-z]\s*:\s*$/,
  /^[-—*•~\s]*[A-Za-z]\s+\d+\?\s*$/,
  /^[-—*•=_~\s]{2,}[a-z]{1,3}\.?\s+[a-z]{1,3}\.?\s+[a-z]{1,2}\s*$/i,
];

/**
 * Menormalkan typo nama bumbu, level pedas, dan topping tanpa mengubah angka kuantitas yang terbaca.
 */
export function normalizeModifierLineNoise(text: string): string {
  if (!text) return '';
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let ln = raw.replace(/\r/g, '').trim();
    if (!ln) continue;
    if (PURE_MODIFIER_NOISE_LINES.some((re) => re.test(ln))) continue;

    ln = ln
      .replace(/^(?:[A-Za-z]{1,2}[—\-_=.]*\s+|[.\-_—]+\s+)(?=-?(?:Lv|Ngeju|Cimol|Topping|Bumbu|Level|Tidak|Daun|Bawang|Asin|Ayam|Balado|Barbeque|Jagung|Extra)\b)/i, '')
      .replace(/^[.\-_—\s]+(?=_)/, '')
      .replace(/^_((?:Cimol|Tidak|Daun|Bawang|Asin|Balado|Barbeque|Jagung|Lv)\b)/i, '-$1')
      .replace(/\s*\|\s*MODIFIER\b.*$/i, '')
      .replace(/(^|\s)-?Bumbu\s+MODIFIER\b/gi, '$1-Bumbu')
      .replace(/\b(?:bumpy|bumby|busby|bunty|bunby|bunbu|buny)\b/gi, 'Bumbu')
      .replace(/\b(?:ayan|avan)\b/gi, 'Ayam')
      .replace(/\b(?:bawang|bayiang|pawang)\b/gi, 'Bawang')
      .replace(/\b(?:pedag|pegas|pedaj|peas|peds)\b/gi, 'Pedas')
      .replace(/\bevel\s+pedas\b/gi, 'Level Pedas')
      .replace(/\b(?:foreng|foring)\b/gi, 'Goreng')
      .replace(/\b(?:jagung\s+bake)\b/gi, 'Jagung Bakar')
      .replace(/\bput\s+ih\b|\bputin\b/gi, 'Putih')
      .replace(/\b(?:tod|ruth)\s+putih\s+goreng\b/gi, 'Bawang Putih Goreng')
      .replace(/\b(?:wall|shall)\s+menu\b/gi, 'SMALL Menu')
      .replace(/\btoping\b/gi, 'Topping')
      .replace(/\bpors;\s*/gi, 'Porsi ')
      .replace(/\bbesa$/i, 'Besar')
      .replace(/\bnaeiu\s+ayam\s+small\b/gi, 'Ngeju Ayam SMALL')
      .replace(/\s+(?:[‘’'`"]+|[-=—]+\s*[A-Za-z]?|\d\s+[A-Za-z]|[A-Za-z]|=)\s*$/g, (m) => {
        return /\s+\d\s+[A-Za-z]\s*$/.test(m) ? m.replace(/\s+[A-Za-z]\s*$/, '') : '';
      })
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (ln) out.push(ln);
  }
  return out.join('\n');
}
