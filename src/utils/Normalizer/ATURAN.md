# Aturan Folder `src/utils/Normalizer/`

Dokumen ini menjadi pegangan utama setiap kali membaca, menambah, atau mengubah file di dalam `src/utils/Normalizer/`.

## 1. Prinsip Utama: Bebas Berkembang, Ringan & Full Offline
- **Tujuan tunggal yang jelas**: seluruh modul di folder ini berfokus menormalkan kata-kata typo hasil OCR (menu penjualan, kategori, header struk, pembayaran, bumbu/modifier, hingga label Stock Opname).
- **Bebas menambah kamus & file**: boleh menambah file atau aturan baru sesuai variasi typo nyata dari foto di lapangan.
- **Ringan saat runtime & 100% offline**:
  - TypeScript murni tanpa library eksternal dan tanpa `fetch`/CDN/API jaringan.
  - Wajib *early-return* saat input kosong dan hindari alokasi atau regex backtracking yang berat agar lancar di HP RAM kecil.

## 2. Kejujuran & Keamanan Data (Wajib Dipatuhi)
- **Dilarang keras mengarang data**: jangan pernah menyisipkan, menebak, atau mengubah angka harga, qty, diskon, nomor laporan, total kas, maupun nama cabang/outlet secara fiktif.
- **Koreksi terbatas pada ejaan kata domain**: perbaiki hanya salah baca huruf/ejaan kata yang jelas (mis. `Asin Pegag` → `Asin Pedas`, `MO77A` → `MOZZA`, `Bumbu Kaldu`/`Pilus Cikur`), bukan memaksa angka yang blur menjadi angka lain.
- **Jangan merusak jalur yang sudah terbukti akurat**: perubahan pada modul normalizer harus tetap aman bagi struk termal, layar tablet, maupun OCR online.

## 3. Batasan Arsitektur & Konvensi
1. **Dilarang menyentuh file `@LOCKED-MODULE`** di dalam `src/ocr/`.
2. **Satu modul, satu tanggung jawab**: pisahkan antara normalisasi nama menu, bumbu/modifier, header/pembayaran, Stock Opname, dan pipeline terpadu.
3. **Satu pintu ekspor**: ekspor semua fungsi/konstanta publik melalui `index.ts` tanpa mematahkan impor lama.
4. **Sertakan komentar singkat & pengujian**: setiap file wajib diawali komentar bahasa Indonesia singkat dan diuji lewat `tests/normalizer.test.ts`.
