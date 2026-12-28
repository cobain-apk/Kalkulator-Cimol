# Pendukung OCR Offline Penjualan

> **Aturan Folder (lihat detail lengkap di [`ATURAN.md`](./ATURAN.md))**:
> Bebas menambah file sebanyak apa pun hingga folder ini berkembang/membengkak untuk mendukung akurasi OCR offline penjualan — **dengan syarat tetap ringan saat dijalankan (tanpa dependensi berat, hemat memori & pass OCR agar lancar di HP RAM kecil), 100% offline, tidak mengarang angka/cabang, dan tidak menyentuh `src/ocr/` (`@LOCKED-MODULE`).**

Folder `src/utils/PendukungOCRoffline/` berisi modul-modul pendukung yang terhubung langsung ke pipeline OCR offline penjualan (`offlineReceiptOcr.ts` dan `salesOcrCanvas.ts`), tanpa menyentuh file `@LOCKED-MODULE` di `src/ocr/`:

0. **`ATURAN.md`** — Aturan lengkap pengembangan, performa, kejujuran data, dan daftar periksa verifikasi folder `PendukungOCRoffline`.
1. **`stripSegmentValidator.ts`** — Validasi geometri komponen & rasio aspek (`isCandidateTouchingStrip`, `shouldSplitWideInterval`, `measureComponentAspect`, `isValidStripDimension`) agar dua struk thermal yang menempel terpisah rapi tanpa membelah layar tablet/modal POS tunggal.
2. **`ocrQualityEvaluator.ts`** — Evaluator keterbacaan teks hasil scan (`evaluateOfflineOcrTextQuality`) yang dipakai oleh `assessSalesOcrTextQuality`, termasuk pengenalan kata kunci shift, item penjualan, bundling, modifier tanpa nominal `.000`, dan Pratinjau Settlement.
3. **`canvasMemoryBudget.ts`** — Pengaturan batas resolusi kanvas adaptif untuk perangkat RAM kecil vs standar (`getOfflineReceiptCanvasBudget`, `fitDimensionsToBudget`, `computeSafeUpscaleFactor`, `releaseCanvasMemory`).
4. **`thermalTypoDictionary.ts`** — Kamus koreksi typo kata domain struk thermal, header modal tablet, ringkasan pembayaran, dan istilah modifier (`fixTabletAndModifierTypos`, `applyTypoRules`) tanpa pernah mengarang angka atau nama cabang.
5. **`summaryBalanceGuard.ts`** — Ekstraksi nominal dan pemeriksaan keseimbangan aritmetika `SUMMARY SALES` (`extractSummaryMoney`, `inspectSummaryBalance`, `isSummaryOcrBalancedText`, `extractSummaryTargets`).
6. **`categoryAnchorHelper.ts`** — Penguraian baris TSV Tesseract berskala asli dan pendeteksian jangkar `Category:...` (`parseTsvLinesAtScale`, `extractCategoryAnchorsFromTsv`, `isLikelyCategoryAnchorText`) untuk isolasi blok kategori.
7. **`tabletScreenDetector.ts`** — Deteksi foto tangkapan layar modal POS tablet (`detectTabletSettlementModal`) serta pembersihan derau tombol UI footer/prompt (`stripTabletModalChromeNoise`).
8. **`modifierSectionParser.ts`** — Deteksi, normalisasi, dan penguraian baris `MODIFIER` & rincian `Bundling Menu 1/2` (`hasStructuredModifierSection`, `normalizeModifierLineText`, `parseModifierEntries`).
9. **`singleFrameOcrGuard.ts`** — Jalur cepat grayscale bersih untuk foto tunggal/layar tablet POS (`scoreSingleFrameOcrCandidate`, `shouldSkipBinarizationFallback`, `shouldPreferSingleFrameCandidate`, `countMoireNoiseLines`) agar tidak rusak akibat binarisasi adaptif termal.
10. **`ocrOutputSanitizer.ts`** — Pembersih hasil akhir teks OCR offline (`sanitizeOfflineReceiptLines`, `splitGluedCategoryAndHeaderLines`, `dedupeAdjacentCategoryItemLines`, `isCorruptedBorderFragmentLine`) untuk memisahkan baris menempel, membuang duplikat item identik dalam 1 kategori, dan menyaring derau moiré/chrome UI tanpa menghapus data valid.
11. **`menuItemDisplay.ts`** — Normalisasi label nama menu sebelum ditampilkan (`normalizeMenuItemDisplayName`), termasuk pola terpotong `CIMOL AY`/`BE`/`BO`/`MO` dan kapitalisasi seragam seperti `MIX MOZZA AYAM`.
12. **`index.ts`** — Ekspor terpusat seluruh modul pendukung di folder ini.
