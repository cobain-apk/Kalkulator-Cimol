# Aturan Folder `src/utils/Optimize/`

Dokumen ini menjadi pedoman utama setiap kali membaca, menambah, atau mengubah modul di dalam `src/utils/Optimize/`.

## 1. Prinsip Utama: Hemat RAM, Ringan, 100% Offline & Fitur Utuh
- **Tujuan tunggal yang jelas**: seluruh modul di folder ini berfokus mengoptimalkan penggunaan RAM, mencegah kebocoran memori (*ObjectURL*, cache tanpa batas, penulisan `localStorage` berulang), dan meringankan beban startup/UI pada perangkat berspesifikasi rendah.
- **Semua fitur wajib tetap berjalan 100%**: optimasi tidak boleh menghapus, memotong, atau menurunkan fungsionalitas kalkulator, OCR offline, OCR online, Stock Opname, Riwayat, ekspor/impor, maupun tombol aksi pengguna.
- **100% offline & tanpa ketergantungan eksternal**:
  - TypeScript murni tanpa library pihak ketiga dan tanpa `fetch`, CDN, WebSocket, atau panggilan jaringan.
  - Aman dijalankan di browser mobile, tablet, desktop, maupun test runner (Bun/Node) dengan guard `typeof window` / `typeof navigator` / `typeof URL`.

## 2. Keamanan Memori & Data (Wajib Dipatuhi)
- **Dilarang keras mengubah perhitungan atau hasil OCR**: modul optimasi hanya mengelola alokasi memori, penjadwalan tugas ringan, cache terikat (*bounded LRU*), dan deduplikasi penulisan penyimpanan—tidak boleh mengubah rumus stok, packaging, omset, rekonsiliasi, atau nilai nominal.
- **Wajib bounded & dapat dilepas (*cleanup-first*)**:
  - Setiap cache di memori harus memiliki batas kapasitas (`BoundedLruCache`) serta callback pelepasan bila perlu.
  - Setiap `ObjectURL` harus dibersihkan lewat `ObjectUrlPool` (`replace`/`revoke`/`revokeAll`) agar foto pratinjau tidak menumpuk di RAM.
- **Penulisan penyimpanan aman kuota**: operasi `localStorage` wajib dibungkus `try/catch` agar `QuotaExceededError` atau mode privat browser tidak memicu crash.

## 3. Batasan Arsitektur & Konvensi
1. **Dilarang menyentuh file `@LOCKED-MODULE`** di dalam `src/ocr/`.
2. **Satu modul, satu tanggung jawab**: pisahkan antara profil perangkat/idle scheduler, pool ObjectURL, cache LRU & penyimpanan aman, serta utilitas debounce/batch.
3. **Satu pintu ekspor**: ekspor semua utilitas publik melalui `index.ts`.
4. **Sertakan komentar singkat & pengujian**: setiap file wajib diawali komentar bahasa Indonesia singkat dan diuji melalui `tests/optimize.test.ts`.
