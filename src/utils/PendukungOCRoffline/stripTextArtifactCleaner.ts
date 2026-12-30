/**
 * Modul Pendukung OCR Offline: Strip Text Artifact Cleaner
 * Membersihkan simbol tepi kertas / margin (`©`, `«#4`, `==)`, `|`, huruf tunggal `J`/`L` nyasar)
 * pada nama menu hasil perakitan multi-potongan tanpa pernah menyentuh digit harga, qty,
 * kata kategori, maupun total pembayaran.
 */

const LEADING_GUTTER_NOISE_RE =
  /^(?:(?:[|©®™•*#«»„“”'`~_=—\-\\/[\](){}!;:.,]+(?:\d{1,2})?)\s*)+(?=(?:cimol|ccimol|mix|ngeju|double|exclusive|category\s*:|total\b))/i;

const LEADING_ORPHAN_LETTER_RE =
  /^(?:[JjLlIi1]\s+)(?=(?:cimol|mix|ngeju)\b)/i;

/**
 * Membersihkan artefak pinggir struk dari satu baris menu/kategori/total.
 */
export function cleanStripLineArtifacts(line: string): string {
  if (!line) return '';
  let out = line.trim();
  if (!out) return '';

  // Jangan sentuh baris komentar / section marker
  if (/^---[A-Z\s]+---$/.test(out)) return out;

  // Buang simbol tepi kiri kertas sebelum nama menu/header/total
  out = out.replace(LEADING_GUTTER_NOISE_RE, '');
  out = out.replace(LEADING_ORPHAN_LETTER_RE, '');

  // Buang artefak `==)` / `«#4` di awal baris lanjutan rasa/porsi (mis. "==) EF PORSI BESAR")
  out = out.replace(
    /^(?:[=|~\-*#«»©®•\[\](){}\s]+|[0-9]{1,2}\s*[)\]}>]\s*)(?=(?:ef|ot|jot|zza|am|porsi|besar|kecil|beef|ayam|mozza|bojot)\b)/i,
    '',
  );

  // Rapikan huruf tunggal nyasar setelah ukuran porsi (mis. "CIMOL BEEF PORSI BESAR J" -> "CIMOL BEEF PORSI BESAR")
  out = out.replace(
    /\b(PORSI\s+(?:BESAR|KECIL))\s+[JjLl|!\\/\-_~=]{1,2}\s*$/i,
    '$1',
  );

  // Buang simbol garis tepi kanan (`=`, `-`, `|`, `~`, `_`) setelah total baris atau nominal rupiah
  out = out.replace(
    /(\d{1,3}[.,]\d{3})\s+[|_\-=—~`'"“”•*\\\/]{1,6}\s*$/,
    '$1',
  );

  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Membersihkan nama item menu dari artefak huruf tunggal nyasar di tepi kanan
 * (dipakai pada label hasil parsing agar tampilan di UI bersih tanpa mengubah harga/qty).
 */
export function cleanParsedMenuDisplayNoise(rawName: string): string {
  if (!rawName) return '';
  return rawName
    .replace(LEADING_GUTTER_NOISE_RE, '')
    .replace(LEADING_ORPHAN_LETTER_RE, '')
    .replace(/\b(PORSI\s+(?:BESAR|KECIL))\s+[JjLl|!]{1,2}\s*$/i, '$1')
    .replace(/\s+[|_\-=—~`]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Membersihkan teks multiline hasil perakitan strip secara ringan (tanpa mengubah jumlah baris bermakna).
 */
export function cleanAssembledStripText(text: string): string {
  if (!text) return '';
  return text
    .split(/\r?\n/)
    .map((ln) => cleanStripLineArtifacts(ln))
    .join('\n');
}
