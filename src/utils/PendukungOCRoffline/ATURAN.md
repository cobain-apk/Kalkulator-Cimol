# Aturan Folder `PendukungOCRoffline`

Dokumen ini menjadi pegangan utama setiap kali membaca, menambah, atau mengubah file di dalam `src/utils/PendukungOCRoffline/`.

## 1. Prinsip Utama: Bebas Berkembang, Wajib Ringan & Lancar
- **Bebas menambah file sebanyak yang dibutuhkan**: tidak ada batas jumlah file maupun ukuran kode di folder ini — boleh membengkak untuk menampung kamus typo, validator, parser, maupun guard kasus baru agar OCR offline penjualan makin akurat.
- **Satu modul, satu tanggung jawab**: pisahkan logika baru ke file tersendiri dengan nama jelas (misalnya `*Validator.ts`, `*Parser.ts`, `*Guard.ts`, `*Dictionary.ts`) supaya mudah dicari dan dibaca.
- **Ringan saat dijalankan (runtime)**:
  - Gunakan TypeScript/JavaScript murni tanpa menambah library eksternal yang berat.
  - Jangan membuat bundle membesar dengan data gambar/binary besar; simpan hanya logika teks, aturan pola, dan kalkulasi ringan.
  - Utamakan operasi berbiaya rendah dan *early-return* (contoh: lewatkan binarisasi termal ketika jalur grayscale bersih sudah terbaca tajam).
  - Hormati batas resolusi & memori di `canvasMemoryBudget.ts` dan selalu lepaskan kanvas (`releaseCanvasMemory`) agar tetap lancar di HP RAM kecil.
  - Hindari pass OCR ulang yang tidak perlu apabila hasil sudah lolos evaluasi keterbacaan atau seimbang secara aritmetika.

## 2. Akurasi & Kejujuran Data
- **Dilarang mengarang data**: jangan pernah menyisipkan, menebak, atau mengubah angka, harga, qty, diskon, nomor laporan, maupun nama cabang secara fiktif.
- **Koreksi terbatas pada domain & bukti nyata**: kamus typo hanya memperbaiki salah baca kata domain POS (mis. `SUNNARESALES` → `SUMMARY SALES`, `JFNTS-PEMESANAN` → `JENIS PEMESANAN`), sedangkan pemilihan kandidat pass OCR hanya berdasarkan skor keterbacaan dan keseimbangan aritmetika.
- **Jangan merusak jalur yang sudah terbukti akurat**: perubahan untuk foto layar tablet tidak boleh merusak struk kertas termal multi-lembar, dan sebaliknya.

## 3. Batasan Arsitektur
- **Dilarang menyentuh file `@LOCKED-MODULE`** di dalam `src/ocr/`.
- Seluruh integrasi luar diarahkan lewat `offlineReceiptOcr.ts` dan `salesOcrCanvas.ts`.
- Modul murni di folder ini tidak boleh melakukan fetch jaringan atau bergantung pada API online (100% berjalan offline).

## 4. Konvensi Saat Menambah atau Mengubah File
1. **Satu pintu ekspor**: ekspor fungsi/tipe publik modul baru melalui `index.ts`.
2. **Perbarui daftar modul**: tambahkan ringkasan singkat satu baris di `README.md`.
3. **Sertakan pengujian**: tambahkan unit test regresi di `tests/pendukung_ocr_offline.test.ts` (minimal untuk kasus nyata yang diperbaiki dan kasus penolakan/edge case).
4. **Komentar singkat di atas file**: jelaskan tujuan modul dalam 1–3 baris bahasa Indonesia agar langsung paham saat file dibuka.

## 5. Daftar Periksa Sebelum Selesai
- `bun test` seluruhnya lulus tanpa regresi (struk termal maupun foto layar tablet).
- `tsc --noEmit` (`lint_applet`) bebas error.
- `compile_applet` berhasil dibangun tanpa error.
- Performa scan tetap ringan di browser & perangkat RAM kecil.
