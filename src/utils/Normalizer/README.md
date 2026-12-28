# Folder `src/utils/Normalizer/`

Folder khusus untuk seluruh utilitas **normalisasi kata-kata typo hasil OCR** (nama menu, bumbu & modifier, header struk & pembayaran, tampilan item UI, serta item Stock Opname).

## Isi Modul
1. **`ATURAN.md`** — Aturan pengembangan folder Normalizer (ringan, 100% offline, dilarang mengarang angka/cabang, jangan sentuh `src/ocr/`).
2. **`headerAndPaymentNormalizer.ts`** — Kamus & normalizer header Shift Report Settlement, `Category:`, `SUMMARY SALES`, `METHOD OF PAYMENT`, `JENIS PEMESANAN`, `QRIS BCA`, `GOFOOD`, dll. (`normalizeHeaderAndPaymentTypos`).
3. **`menuNameNormalizer.ts`** — Kamus typo kata nama menu (`CIMOL`, `BOJOT`, `MOZZA`, `PORSI`, `BESAR`, `KECIL`, `MIX`, `Ngeju`, `Double Creamy`, `FROZEN`, `AIR MINERAL`) + ekspor ulang `normalizeMenuItemDisplayName` (`normalizeMenuWordTypos`).
4. **`bumbuAndModifierNormalizer.ts`** — Kamus & normalizer lengkap seluruh varian bumbu (`Asin Pedas`, `Ayam Bawang`, `Balado`, `Barbeque`, `Jagung Bakar`, `Daun Jeruk`, `Bawang Putih Goreng`, `Tidak Pakai`, `Extra Pedas`) dan baris modifier (`normalizeBumbuOrModifierLine`, `normalizeBumbuAndModifierText`).
5. **`stockOpnameWordNormalizer.ts`** — Kamus typo nama barang Stock Opname (`Paper Bag`, `Paper Bowl (Kuah)`, `Bumbu Kaldu`, `Bumbu Keju Pedas`, `Chili Oil`, `Pilus Cikur`, `Sendok`, dll.) (`normalizeStockOpnameWords`).
6. **`textNormalizerPipeline.ts`** — Pipeline terpadu satu panggilan (`normalizeOcrTypos`, `normalizeOcrTyposWithStats`).
7. **`index.ts`** — Barrel export terpadu (juga mengekspor ulang `fixTabletAndModifierTypos` dan `normalizeOfflineReceiptText` agar mudah dipakai dari satu tempat).
