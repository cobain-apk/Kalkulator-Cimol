# Folder `src/utils/Optimize/`

Kumpulan utilitas terstruktur untuk menghemat pemakaian RAM, menjaga ukuran bundle awal tetap ringan, mencegah kebocoran memori pratinjau gambar, dan menjaga UI tetap responsif pada perangkat RAM kecil — sepenuhnya **offline** dan tanpa mengurangi fitur aplikasi.

## Daftar Modul
- `ATURAN.md` — Aturan baku keamanan memori, batas modul, dan jaminan keutuhan fitur.
- `deviceMemoryProfile.ts` — Deteksi profil RAM & CPU perangkat (`low` / `balanced` / `high`), batas concurrency OCR yang aman, serta penjadwalan tugas saat thread senggang (`scheduleIdleTask`, `yieldToMainThread`).
- `objectUrlPool.ts` — Manajer `URL.createObjectURL` berbasis key dengan pelepasan otomatis saat URL diganti atau komponen di-unmount (`ObjectUrlPool`).
- `boundedCache.ts` — Struktur `BoundedLruCache` terikat kapasitas dengan hook eviction serta utilitas `writeStorageIfChanged` & `safeReadStorage` untuk mencegah penulisan `localStorage` berulang yang identik.
- `debounceAndBatch.ts` — Utilitas `createDebouncedTask` (mendukung `.flush()` dan `.cancel()`), `shallowEqualRecord`, dan `runInChunkedBatches` untuk memecah proses berat tanpa membekukan UI.
- `storageHygiene.ts` — Pembersih otomatis draf Stock Opname yatim (`pruneOrphanSoDrafts`) dan penghitung perkiraan pemakaian `localStorage` (`estimateStorageUsageBytes`) agar penyimpanan tidak cepat penuh.
- `index.ts` — Pintu ekspor terpadu seluruh utilitas `Optimize/` beserta helper anggaran memori kanvas (`getOfflineReceiptCanvasBudget`, `releaseCanvasMemory`).
