# Aturan Folder `src/utils/Mapping/`

Dokumen ini menjadi pedoman utama setiap kali membaca, menambah, atau mengubah file di dalam `src/utils/Mapping/`.

## 1. Prinsip Utama: Pemetaan Multi-Potongan & Layar Tablet POS Akurat, Ringan & Full Offline
- **Tujuan terfokus**: seluruh modul di folder ini menangani pemetaan foto struk yang terdeteksi memiliki beberapa potongan (2, 3, hingga 4 lembar struk berdampingan) **maupun** foto/tangkapan layar tablet POS (`Pratinjau Settlement`): pemetaan koordinat potong & rotasi orientasi, deteksi aspek & bagian layar tablet, klasifikasi peran tiap bagian (`items`, `modifier`, `summary`), hingga perakitan ulang urutan teks dan ringkasan labelnya.
- **100% offline & TypeScript murni**: dilarang memakai `fetch`, CDN, API eksternal, atau ketergantungan berat (`tesseract.js`) di dalam `Mapping/` agar tetap ringan dimuat dan hemat RAM.

## 2. Keamanan Data & Keutuhan Struk (Wajib Dipatuhi)
- **Dilarang mengarang atau memotong angka/huruf tepi**: batas potong (`computeSafeOnlineStripCropBounds`) wajib menyediakan ruang napas aman agar digit pojok maupun label miring tidak terpotong.
- **Layar tablet/modal POS tidak boleh dibelah**: validasi rasio (`isTabletAspectBox`) dan pengelompokan potongan wajib menjaga dialog tablet tetap utuh 1 lembar, membersihkan derau chrome/tombol footer (`mapTabletSettlementLayout`), serta tetap menampilkan bagian transaksi yang terdeteksi.
- **Urutan perakitan baku**: bagian wajib tersusun logis (`items` → `---MODIFIER---` → `---SUMMARY SALES---`) tanpa menghilangkan satu baris pun dari potongan atau tangkapan layar mana pun.

## 3. Batasan Arsitektur & Konvensi
1. **Dilarang menyentuh file `@LOCKED-MODULE`** di dalam `src/ocr/`.
2. **Satu modul, satu tanggung jawab**: pisahkan antara pemetaan geometri/rotasi (`stripGeometryMapper.ts`), pemetaan peran bagian struk (`stripSectionMapper.ts`), pemetaan layar tablet/modal POS (`tabletScreenMapper.ts`), dan rencana pemrosesan terpadu (`multiStripPlan.ts`).
3. **Satu pintu ekspor**: seluruh utilitas publik diekspor melalui `index.ts` dan disambungkan ke `offlineReceiptOcr.ts` serta UI pratinjau potongan/tablet.
4. **Sertakan komentar singkat & pengujian**: setiap file wajib diawali komentar bahasa Indonesia singkat dan diuji lewat `tests/mapping.test.ts`.
