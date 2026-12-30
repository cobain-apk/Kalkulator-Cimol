/**
 * Modul Pendukung OCR Offline: Modifier Strip Evaluator
 * Menilai kualitas hasil baca strip `MODIFIER` secara objektif berdasarkan jumlah
 * sub-bagian yang dikenali (Bumbu, Level Pedas, Topping, Menu Bundling) serta
 * kelengkapan angka kuantitas di sisi kanan tiap baris — 100% offline & tanpa mengarang angka.
 */

export interface ModifierQualityScore {
  score: number;
  headerCount: number;
  numericLineCount: number;
  isDetailed: boolean;
}

const MOD_HEADER_RE =
  /\b(?:bumbu\s*(?:1|2|porsi\s*(?:besar|kecil))|level\s*pedas\s*(?:1|2|porsi\s*(?:besar|kecil))|topp?ing\s*(?:1|2|untuk\s*porsi\s*(?:besar|kecil))|(?:double\s*(?:ngeju|creamy)|ngeju\s+(?:ayam|beef)\s+(?:small|big)|exclusive\s+tiktok[^\n]{0,16})\s+menu\s*[12])\b/i;

const MOD_DETAIL_NUMERIC_RE =
  /^\s*[-•*]?\s*(?:ayam\s*bawang|asin\s*pedas|jagung\s*bakar|balado|barbeque|bbq|lv\s*[0-3]|extra\s*pedas|bawang\s*putih\s*goreng|tidak\s*pakai|cimol\s+\w+\s+porsi\s+(?:besar|kecil))\s+\d{1,3}\s*$/i;

const MOD_HEADER_NUMERIC_RE =
  /\b(?:bumbu|level\s*pedas|topp?ing|menu\s*[12])\b.*?\s+(\d{1,3})\s*$/i;

/**
 * Menghitung skor kelengkapan teks strip MODIFIER untuk memilih pass terbaik.
 */
export function scoreModifierStripPass(text: string, confidence = 0): ModifierQualityScore {
  if (!text || !text.trim()) {
    return {score: -1, headerCount: 0, numericLineCount: 0, isDetailed: false};
  }
  const lines = text.split(/\r?\n/);
  let headerCount = 0;
  let headerWithCount = 0;
  let numericLineCount = 0;
  let cleanDetailNames = 0;

  for (const raw of lines) {
    const ln = raw.trim();
    if (!ln) continue;
    if (MOD_HEADER_RE.test(ln)) {
      headerCount++;
      if (MOD_HEADER_NUMERIC_RE.test(ln)) headerWithCount++;
    }
    if (MOD_DETAIL_NUMERIC_RE.test(ln)) {
      numericLineCount++;
      cleanDetailNames++;
    } else if (
      /^\s*[-•*]?\s*(?:ayam\s*bawang|asin\s*pedas|jagung\s*bakar|balado|barbeque|lv\s*[0-3]|extra\s*pedas|bawang\s*putih\s*goreng|tidak\s*pakai)/i.test(
        ln,
      )
    ) {
      cleanDetailNames++;
    }
  }

  const score =
    headerCount * 8 +
    headerWithCount * 10 +
    numericLineCount * 6 +
    cleanDetailNames * 2 +
    confidence * 0.15;
  const isDetailed = headerCount >= 4 && numericLineCount >= 8 && headerWithCount >= 3;

  return {score, headerCount, numericLineCount, isDetailed};
}
