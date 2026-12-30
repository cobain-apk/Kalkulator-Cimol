/**
 * Modul Pendukung OCR Offline: Mozza Fragment Reconstructor
 * Menangani pola salah baca termal paling umum pada baris kategori Cimol Mozza, Cimol Beef/Mix,
 * serta baris `Total` yang tersisip artefak garis/lingkaran (`Total | oo 9 143.00`).
 * Semua aturan bersifat deterministik, 100% offline, dan tidak pernah mengarang angka.
 */

const MOZZA_WRAP_TOKEN_RE = /(?:[17Il|!]{2,3}[A4]|774|ZZA|I[A4])/i;

/**
 * Memperbaiki artefak teks termal yang sering muncul di blok Cimol Mozza dan baris Total kategori.
 */
export function reconstructMozzaAndTotalFragments(text: string): string {
  if (!text) return '';
  return text
    // Normalisasi `CIMOL MD` / `CIMOL M0` -> `CIMOL MO`
    .replace(/\b(?:cc?[i1][mn][o0]l|mol)\s+m[d0]\b/gi, 'CIMOL MO')
    // Normalisasi `CcIMOL` / `cImoL` ganda huruf depan
    .replace(/\bcc?[i1]m[o0]l\b/gi, 'CIMOL')
    // Pulihkan baris Total yang tersisip pipe/spasi/noise `oo` di antara `Total` dan qty
    // Contoh nyata 26-0291: "Total |   oo    9  143.00 |— ttle," -> "Total 9 143.000"
    .replace(
      /^([ \t]*[|'"`~=\-*]*\s*t[o0]ta[l1\]\)]?)\s*[|'"`~=\-*]+\s*(?:[o0]{1,2}\s+)?(\d{1,3})\s+(\d{1,3})[.,]0{1,2}(?![0-9])/gim,
      (_m, _lbl: string, q: string, k: string) => `Total ${q} ${k}.000`,
    )
    .replace(
      /^([ \t]*[|'"`~=\-*]*\s*t[o0]ta[l1\]\)]?)\s*[|'"`~=\-*]+\s*(?:[o0]{1,2}\s+)?(\d{1,3})\s+(\d{1,3})[.,](\d{3})\b/gim,
      (_m, _lbl: string, q: string, k: string, r: string) => `Total ${q} ${k}.${r}`,
    )
    // Normalisasi `.00` terpotong pada baris `Total qty xxx.00` menjadi `Total qty xxx.000`
    .replace(/\b(Total\s+\d{1,3}\s+\d{1,3})[.,]00(?![0-9])/gi, '$1.000')
    // Pisahkan qty yang menempel pada lanjutan `ZZA`/`71A`/`771A`/`774` termasuk simbol `§` (= `5`)
    .replace(
      /(\b\d{1,3}[.,]\d{3}\s+)(\d[0-9sSgGqQoO]?|§)\s*([17Il]{2,3}[A4]|774|ZZA)\s+(PORS[IT]\s+(?:BESAR|KECIL)(?:\s+\d{1,3}[.,]\d{3})?)/gi,
      (_m, pfx: string, qTok: string, zTok: string, rest: string) =>
        `${pfx}${qTok === '§' ? '5' : qTok}\n${zTok} ${rest}`,
    )
    // Ubah `§` tepat setelah harga satuan sebelum lanjutan Mozza/PORSI menjadi angka `5`
    .replace(
      /(\b\d{1,3}[.,]\d{3}\s+)§(?=\s*(?:\r?\n\s*)?(?:ZZA|71A|771A|774|PORS[IT])\b)/gi,
      '$15',
    )
    // Lanjutan `ZZA` yang masih berupa `71A`/`771A`/`774`/`I[A4]` di awal baris tanpa nominal harga
    .replace(
      new RegExp(
        `^([ \\t]*)(?:["“”'\`(\\[]*\\s*)?${MOZZA_WRAP_TOKEN_RE.source}\\s+(?=p[o0]r[s5][it1l\\]]\\s+(?:bes[a4]r|kecil)\\b(?![^\\n]*\\d{1,3}[.,]\\d{3}))`,
        'gim',
      ),
      '$1ZZA ',
    );
}

/**
 * Mengecek apakah sekumpulan baris dalam kategori `Cimol Mix` seluruhnya sudah memiliki
 * pasangan dua rasa yang lengkap (setelah menggabung baris wrap 2-baris).
 */
export function hasCompleteMixFlavorPairs(
  text: string,
  mergeWrappedLinesFn: (raw: string) => string,
  preFixFn?: (raw: string) => string,
): boolean {
  if (!text) return false;
  const prepared = preFixFn ? preFixFn(text) : text;
  const mergedTxt = mergeWrappedLinesFn(prepared);
  const priceLines = mergedTxt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) => /\d{1,3}[.,]\d{3}\s+\d{1,2}\s+\d{1,3}[.,]\d{3}/.test(l) && !/^total\b/i.test(l),
    );
  if (priceLines.length === 0) return false;
  return priceLines.every((l) =>
    /\b(?:bojot\s+(?:mozza|ayam|beef)|mozza\s+(?:ayam|beef)|ayam\s+beef)\b/i.test(l),
  );
}
