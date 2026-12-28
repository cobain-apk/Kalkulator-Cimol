# Folder `src/utils/Mapping/`

Kumpulan utilitas pemetaan sumber foto struk secara **100% offline** — mencakup foto multi-potongan kertas struk (2, 3, hingga 4 lembar berdampingan) **serta** foto/tangkapan layar tablet POS (`Pratinjau Settlement`): pemetaan koordinat rotasi/potong, penjagaan keutuhan layar tablet, pemetaan peran bagian (`Menu & Item`, `Bumbu & Modifier`, `Ringkasan & Bayar`), perakitan teks, hingga ringkasan status UI.

## Daftar Modul
- `ATURAN.md` — Aturan baku akurasi multi-potongan & layar tablet, keamanan batas potong, dan batasan modul.
- `stripGeometryMapper.ts` — Pemetaan koordinat kotak potong (`StripBox`), batas potong aman anti-terpotong (`computeSafeOnlineStripCropBounds`), rotasi buffer 90°/270°, dan konversi koordinat hasil rotasi ke gambar asli (`mapRotatedStripCropToSource`).
- `stripSectionMapper.ts` — Klasifikasi otomatis tiap potongan (`items`, `modifier`, `summary`), perakitan teks terurut (`assembleMappedStripSections`), dan pembuatan label ringkas per bagian.
- `tabletScreenMapper.ts` — Deteksi rasio layar tablet (`isTabletAspectBox`), pemetaan bagian & pembersihan chrome tombol UI (`mapTabletSettlementLayout`), serta format ringkasan/label tablet POS untuk UI (`formatTabletBannerSummary`, `formatTabletSlotLabel`).
- `multiStripPlan.ts` — Penentuan rencana terpadu multi-potongan maupun layar tablet (`resolveReceiptSourceMapping`, `buildMultiStripPlan`), evaluasi pemisahan otomatis, dan ringkasan jumlah potongan.
- `index.ts` — Pintu ekspor terpadu seluruh utilitas `Mapping/`.
