/**
 * Modul Pendukung OCR Offline: Menu Item Display Normalizer
 * Menormalkan nama item hasil OCR/parser sebelum ditampilkan di UI agar potongan
 * seperti `CIMOL AY`, `CIMOL BE`, `CIMOL BO`, `CIMOL MO` tampil lengkap dan seragam
 * (`CIMOL AYAM PORSI BESAR`, dst.) serta bebas huruf kecil acak seperti `MIX MOZZA ayam`.
 * Tidak mengubah logika stok, kemasan, rekonsiliasi, atau nominal.
 */

const TRUNCATED_SINGLE_MENU_MAP: Record<string, {fullName: string; smallPriceThreshold: number}> = {
  AY: {fullName: 'CIMOL AYAM', smallPriceThreshold: 16500},
  BE: {fullName: 'CIMOL BEEF', smallPriceThreshold: 16500},
  BO: {fullName: 'CIMOL BOJOT', smallPriceThreshold: 9000},
  MO: {fullName: 'CIMOL MOZZA', smallPriceThreshold: 16500},
};

/**
 * Menormalkan nama item menu untuk tampilan daftar `Item yang Ditambahkan ke Penjualan`
 * tanpa mengubah angka qty/harga maupun pemetaan stok.
 */
export function normalizeMenuItemDisplayName(rawName: string, unitPrice?: number): string {
  const cleaned = (rawName ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  // Pertahankan format judul kanonis paket bundling (mis. `Ngeju Ayam BIG`)
  if (/\b(?:ngeju\s+(?:ayam|beef)|double\s+(?:ngeju|creamy))\b/i.test(cleaned)) {
    return cleaned
      .replace(/\bngeju\b/gi, 'Ngeju')
      .replace(/\bayam\b/gi, 'Ayam')
      .replace(/\bbeef\b/gi, 'Beef')
      .replace(/\bdouble\b/gi, 'Double')
      .replace(/\bcreamy\b/gi, 'Creamy')
      .replace(/\bbig\b/gi, 'BIG')
      .replace(/\bsmall\b/gi, 'SMALL');
  }

  const truncatedMatch =
    /^CIMOL\s+(AY|BE|BO|MO)(?:\s+PORSI\s+(BESAR|KECIL))?$/i.exec(cleaned);
  if (truncatedMatch) {
    const code = truncatedMatch[1].toUpperCase();
    const spec = TRUNCATED_SINGLE_MENU_MAP[code];
    if (spec) {
      const explicitPortion = truncatedMatch[2]?.toUpperCase();
      const inferredPortion =
        explicitPortion ??
        (typeof unitPrice === 'number' && unitPrice > 0 && unitPrice < spec.smallPriceThreshold
          ? 'KECIL'
          : 'BESAR');
      return `${spec.fullName} PORSI ${inferredPortion}`;
    }
  }

  return cleaned
    .replace(/\bcimol\b/gi, 'CIMOL')
    .replace(/\bmix\b/gi, 'MIX')
    .replace(/\bayam\b/gi, 'AYAM')
    .replace(/\bbeef\b/gi, 'BEEF')
    .replace(/\bbojot\b/gi, 'BOJOT')
    .replace(/\bmozza(?:rella)?\b/gi, (m) => m.toUpperCase())
    .replace(/\bkuah\b/gi, 'KUAH')
    .replace(/\bkeju\b/gi, 'KEJU')
    .replace(/\bfrozen\b/gi, 'FROZEN')
    .replace(/\bporsi\b/gi, 'PORSI')
    .replace(/\bbesar\b/gi, 'BESAR')
    .replace(/\bkecil\b/gi, 'KECIL');
}
