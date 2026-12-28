# Folder `src/utils/Canvas/`

Folder khusus dan terpusat untuk seluruh modul pendukung pemrosesan gambar/kanvas (lifecycle & pembebasan memori, geometri & crop, evaluasi/perbaikan kontras & ketajaman, serta kompresi & estimasi byte).

## Aturan Folder
- Bebas menambah file pendukung di dalam folder ini sesuai kebutuhan.
- Wajib ringan saat runtime, hemat memori (aman untuk HP RAM kecil), dan selalu melepas buffer kanvas (`width = 0; height = 0`) setelah selesai dipakai.
- Gunakan fungsi murni (tanpa ketergantungan DOM) untuk modul matematika/piksel agar mudah diuji unit test.
- Ekspor modul baru melalui `./index.ts` tanpa mematahkan impor lama.
- Jangan menyentuh file `@LOCKED-MODULE` (`src/ocr/`).

## Daftar Modul
1. **`canvasLifecycle.ts`** — Pembuatan kanvas aman (`createSafeCanvas`), akuisisi context 2D (`getCanvas2dContext` dengan `willReadFrequently`/`opaque`), runner berbatas memori (`withTempCanvas`), penyalinan region (`cloneCanvasRegion`), dan pembersihan buffer (`clearAndReleaseCanvas`).
2. **`canvasGeometry.ts`** — Validasi dimensi kanvas (`isValidCanvasSize`), normalisasi & ukuran rotasi 0/90/180/270° (`normalizeRotationDeg`, `computeRotatedDimensions`), penskalaan proporsional (`fitWithinBox`), dan matematika crop (`clampNormalizedCrop`, `normalizedToPixelCrop`).
3. **`canvasEnhancement.ts`** — Statistik kecerahan & kontras adaptif (`computeLuminanceStats`), estimator ketajaman Laplacian (`estimateLaplacianSharpness`), rekomendasi tone halus (`computeAdaptiveToneParams`), dan penyesuaian kontras/kecerahan berbasis LUT 256 elemen (`applyLinearContrastBrightness`).
4. **`canvasEncoding.ts`** — Estimasi ukuran base64 data URL (`estimateBase64DataUrlBytes`), wrapper promise `canvasToBlobAsync`, dan kompresi bertahap sesuai batas byte (`compressCanvasToMaxBytes`).
5. **`index.ts`** — Barrel export terpadu termasuk re-export `../PendukungOCRoffline/canvasMemoryBudget` dan `../salesOcrCanvas`.
