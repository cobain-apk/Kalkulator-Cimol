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
  /^(?:eR\s+an\.?|ee\s+TU\s+aa|un\.\s+a\s+a\b.*)$/i,
  /^[-—*•=_~\s.]*(?:[a-z]{1,2}\s+){3,}[a-z.=—_\s]*$/i,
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
      .replace(/^[|!.,;:\s]+(?=[-—*•~“”'"A-Za-z])/, '')
      .replace(/^(?:[A-Za-z]{1,2}[—\-_=.]*\s+|[.\-_—]+\s+)(?=-?(?:Lv|Double|Ngeju|Menu|Cimol|Topping|Bumbu|Level|Tidak|Daun|Bawang|Asin|Ayam|Balado|Barbeque|Jagung|Extra)\b)/i, '')
      .replace(/^[.\-_—\s]+(?=_)/, '')
      .replace(/\b(?:ba\s+lado)\b/gi, 'Balado')
      .replace(/\b(?:barbegue|barbe[qg]ue)\b/gi, 'Barbeque')
      .replace(/^[~“”"'`•*(]+\s*(?=(?:Lv|Jagung|Balado|Barbeque|Asin|Ayam|Extra|Bawang|Daun|Tidak)\b)/i, '-')
      .replace(/^_((?:Cimol|Tidak|Daun|Bawang|Asin|Balado|Barbeque|Jagung|Lv)\b)/i, '-$1')
      .replace(/\s*\|\s*MODIFIER\b.*$/i, '')
      .replace(/(^|\s)-?Bumbu\s+MODIFIER\b/gi, '$1-Bumbu')
      .replace(/\b(?:bumpy|bumby|busby|bunty|bunby|bunbu|buny)\b/gi, 'Bumbu')
      .replace(/\b(bumbu\s+porsi)\s+bl[ae]ter\b/gi, '$1 Besar')
      .replace(/\b(?:ayan|avan)\b/gi, 'Ayam')
      .replace(/\b(?:bawang|bayiang|pawang)\b/gi, 'Bawang')
      .replace(/\b(?:pedag|pegas|pedaj|peas|peds)\b/gi, 'Pedas')
      .replace(/\bevel\s+pedas\b/gi, 'Level Pedas')
      .replace(/\b(?:foreng|foring)\b/gi, 'Goreng')
      .replace(/\b(?:jagung\s+bake)\b/gi, 'Jagung Bakar')
      .replace(/\bput\s+ih\b|\bputin\b/gi, 'Putih')
      .replace(/\b(?:tod|ruth)\s+putih\s+goreng\b/gi, 'Bawang Putih Goreng')
      .replace(/\b(?:wall|shall)\s+menu\b/gi, 'SMALL Menu')
      .replace(/\b(Topping\s+Untuk\s+Porsi\s+(?:Besar|Kecil))(\s+\d+)?\s*\(\s*(Bawang\s+Putih\s+Goreng\b)/gi, (_, h: string, tok: string | undefined, child: string) => {
        const cleanTok = (tok ?? '').trim();
        return `${h}${cleanTok ? ` ${cleanTok}(` : ''}\n-${child}`;
      })
      .replace(/\btoping\b/gi, 'Topping')
      .replace(/\bpors;\s*/gi, 'Porsi ')
      .replace(/\bbes[a@](?=\s+\d|\s*$)/gi, 'Besar')
      .replace(/^(Bawang\s+Putih\s+Goreng\b)/i, '-$1')
      .replace(/\bnaeiu\s+ayam\s+small\b/gi, 'Ngeju Ayam SMALL')
      .replace(/\bd[o0]u?b[l1]e\s+(?:n[aeg]e[;,]?ju|noeju|noedu|naeiu|heju)\b/gi, 'Double Ngeju')
      .replace(/\bd[o0]u?b[l1]e\s+cre[a4]m[yv]\b/gi, 'Double Creamy')
      .replace(/\b(?:naeiu|nae[;,]?ju|noeju)\s+(ayam|beef)\s+(small|big|large)\b/gi, 'Ngeju $1 $2')
      .replace(
        /\b(Double\s+(?:Ngeju|Creamy)|Ngeju\s+(?:Ayam|Beef)\s+(?:SMALL|BIG|LARGE))\s+(?:meru|menv|memu|henu|menn|m[e3]nu)\s*([12])\b/gi,
        '$1 Menu $2',
      )
      .replace(/\s+(?:[‘’'`"]+|[-=—]+\s*[A-Za-z]?|\d\s+[A-Za-z]|[A-Za-z]|=)\s*$/g, (m) => {
        return /\s+\d\s+[A-Za-z]\s*$/.test(m) ? m.replace(/\s+[A-Za-z]\s*$/, '') : '';
      })
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (ln) out.push(ln);
  }
  return out.join('\n');
}
