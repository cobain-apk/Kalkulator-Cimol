/**
 * Modul Pendukung OCR Offline: Category Anchor Helper
 * Mengurai output TSV Tesseract menjadi daftar baris berskala asli dan
 * mendeteksi baris jangkar header `Category:...` untuk isolasi blok kategori.
 */

export interface OfflineCategoryAnchorLine {
  y0: number;
  y1: number;
  text: string;
}

const CATEGORY_HEADER_LINE_RE =
  /(?:c[a@4]t|regory|egory|gory|ory)\s*[:;.]|^\s*[|~]?\s*categor[yv]?(?=\s*[:;.]|\s+["'“‘(\[|.]*(?:c[i1]?[mn][uo0]|bund|b[au][mn]|m[i1]x|moz|ayam|beef|boj|kuah|air|froz))|^\s*[|~]?\s*category\b|c[ao]t[ae][gs]or[yv]?\b(?=\s*[:;.]|\s+["'“‘(\[|.]*(?:c[i1]?[mn][uo0]|bund|b[au][mn]|m[i1]x|moz|ayam|beef|boj|kuah|air|froz))|c[ao]t[ae][gs]ory\b/i;
const CATEGORY_ITEM_HINT_RE =
  /(?:bundl|bung[1l]|c[i1]m[o0][l1\]\)]|c[i1]n[o0][l1\]\)]|c[i1]m[uo][i1l]|c[o0]m[o0][l1\]\)]|^[|'"]?\s*imo[l1\]\)])/i;
const CATEGORY_NAME_HINT_RE =
  /(?:bundl|bung[1l]|ayam|ay[a4]n|\by[a4]n\b|beef|beet|\b[pb]es\b|bojot|kuah|mix|moz+a|mazz|[o0]zz+a)/i;
const PRICE_THOUSAND_RE = /\d{1,3}[.,]\d{3}/;
const ADDRESS_EXCLUDE_RE = /alun|\baa\s+al[nu]|a[il]n\s+a[il]n|bekas|pramuka|rt\.?\s*0\d/i;

/**
 * Mengurai output TSV Tesseract menjadi daftar baris beserta koordinat vertikal
 * pada skala gambar sebelum diperbesar (`upscaleFactor`).
 */
export function parseTsvLinesAtScale(
  tsv: string,
  upscaleFactor = 1,
): OfflineCategoryAnchorLine[] {
  if (!tsv) return [];
  const inv = upscaleFactor > 0.01 ? 1 / upscaleFactor : 1;
  const byKey = new Map<string, {y0: number; y1: number; words: string[]}>();

  for (const raw of tsv.split(/\r?\n/).slice(1)) {
    const p = raw.split('\t');
    if (p.length < 12 || p[0] !== '5') continue;
    const txt = p[11].trim();
    if (!txt) continue;
    const key = `${p[1]}_${p[2]}_${p[3]}_${p[4]}`;
    const y0 = parseInt(p[7], 10);
    const h = parseInt(p[9], 10);
    if (Number.isNaN(y0) || Number.isNaN(h)) continue;
    const y1 = y0 + h;
    const cur = byKey.get(key) ?? {y0, y1, words: []};
    if (y0 < cur.y0) cur.y0 = y0;
    if (y1 > cur.y1) cur.y1 = y1;
    cur.words.push(txt);
    byKey.set(key, cur);
  }

  return [...byKey.values()]
    .map((v) => ({
      y0: Math.round(v.y0 * inv),
      y1: Math.round(v.y1 * inv),
      text: v.words.join(' '),
    }))
    .sort((a, b) => a.y0 - b.y0);
}

/**
 * Mendeteksi baris jangkar header `Category:...` dari TSV Pass-1 untuk pemotongan per kategori.
 */
export function extractCategoryAnchorsFromTsv(
  tsv: string,
  upscaleFactor = 1,
): OfflineCategoryAnchorLine[] {
  return parseTsvLinesAtScale(tsv, upscaleFactor)
    .filter(
      (ln) =>
        CATEGORY_HEADER_LINE_RE.test(ln.text) ||
        (CATEGORY_ITEM_HINT_RE.test(ln.text) &&
          CATEGORY_NAME_HINT_RE.test(ln.text) &&
          !PRICE_THOUSAND_RE.test(ln.text)),
    )
    .filter((ln) => !ADDRESS_EXCLUDE_RE.test(ln.text));
}

/**
 * Mengecek apakah sebuah baris teks terlihat seperti header kategori yang valid.
 */
export function isLikelyCategoryAnchorText(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || ADDRESS_EXCLUDE_RE.test(trimmed)) return false;
  return (
    CATEGORY_HEADER_LINE_RE.test(trimmed) ||
    (CATEGORY_ITEM_HINT_RE.test(trimmed) &&
      CATEGORY_NAME_HINT_RE.test(trimmed) &&
      !PRICE_THOUSAND_RE.test(trimmed))
  );
}
