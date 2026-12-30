/**
 * Modul Pendukung OCR Offline: Category Stop Controller
 * Mengatur penghentian dini (early-stop) pemindaian ulang per kategori secara deterministik
 * tanpa mengorbankan akurasi maupun mengarang angka:
 * 1. Berhenti segera bila total kuantitas & nominal cocok persis dengan baris `Total` tercetak.
 * 2. Berhenti segera bila dua kandidat terpisah menghasilkan ringkasan baris & nominal identik.
 * 3. Berhenti segera untuk kategori 1-baris tanpa garis `Total` (mis. Bundling / Cimol Ayam pudar)
 *    ketika nominal rupiah baris tersebut SUDAH terkonfirmasi identik pada teks Pass-1 kategori yang sama.
 */

export interface CategoryEvalSnapshot {
  matched: boolean;
  hasTot: boolean;
  lineCount: number;
  sumQty: number;
  sumAmt: number;
  hasCleanNames: boolean;
  allValidCategoryPrices?: boolean;
  hasCompleteMixPairs: boolean;
}

export interface EarlyStopDecision {
  shouldStop: boolean;
  reason: 'none' | 'printed_total_match' | 'dual_candidate_agree' | 'pass1_amount_confirmed';
}

/**
 * Ekstrak semua nominal ribuan (`xx.000` / `xxx.000`) dari potongan teks Pass-1 satu kategori
 * (kecuali header/divider). Hanya dipakai sebagai bukti silang (cross-check), bukan sumber angka baru.
 */
export function extractRupiahAmountsFromSlice(sliceText: string): Set<number> {
  const out = new Set<number>();
  if (!sliceText) return out;
  const re = /\b(\d{1,3})[.,](\d{3})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sliceText)) !== null) {
    const val = parseInt(m[1], 10) * 1000 + parseInt(m[2], 10);
    if (val >= 5000 && val <= 999000 && val % 1000 === 0) {
      out.add(val);
    }
  }
  return out;
}

/**
 * Menentukan apakah blok kategori sudah cukup akurat untuk langsung berhenti tanpa memanggil Tesseract lagi.
 */
export function decideCategoryEarlyStop(params: {
  evalSnap: CategoryEvalSnapshot;
  candidateIndex: number;
  prevCandidateKey: string;
  pass1Amounts?: ReadonlySet<number>;
  isMixCategory?: boolean;
  hasGarbageUnparsedLines?: boolean;
}): EarlyStopDecision {
  const {
    evalSnap,
    candidateIndex,
    prevCandidateKey,
    pass1Amounts,
    isMixCategory = false,
    hasGarbageUnparsedLines = false,
  } = params;

  if (!evalSnap.hasCleanNames || !evalSnap.hasCompleteMixPairs) {
    return {shouldStop: false, reason: 'none'};
  }

  // Bukti terkuat: cocok persis dengan baris Total tercetak di kategori tersebut
  if (evalSnap.matched) {
    return {shouldStop: true, reason: 'printed_total_match'};
  }

  // Jika kategori tidak memiliki baris Total tercetak (sering pudar di Bundling / kategori 1 item)
  if (!evalSnap.hasTot && evalSnap.lineCount >= 1 && evalSnap.sumAmt >= 5000) {
    const curKey = `${evalSnap.lineCount}|${evalSnap.sumQty}|${evalSnap.sumAmt}`;

    // Bukti silang Pass-1 + Pass-2: nominal baris tunggal di Pass-2 identik dengan angka rupiah Pass-1 kategori sama
    if (
      !isMixCategory &&
      !hasGarbageUnparsedLines &&
      evalSnap.lineCount === 1 &&
      (evalSnap.allValidCategoryPrices ?? true) &&
      pass1Amounts &&
      pass1Amounts.has(evalSnap.sumAmt)
    ) {
      return {shouldStop: true, reason: 'pass1_amount_confirmed'};
    }

    // Dua kandidat preprocess berbeda menghasilkan hasil baris, qty, dan nominal identik
    if (candidateIndex >= 1 && prevCandidateKey && curKey === prevCandidateKey) {
      return {shouldStop: true, reason: 'dual_candidate_agree'};
    }
  }

  return {shouldStop: false, reason: 'none'};
}

/**
 * Menghitung apakah sisa kategori yang belum terverifikasi totalnya dapat memakai batas percobaan ringkas
 * saat berjalan di perangkat RAM rendah agar tidak melewati batas waktu.
 */
export function resolveCategoryCandidateLimit(params: {
  isLowRamDevice: boolean;
  totalCategoryCount: number;
  isMixOrMozza: boolean;
}): number {
  const {isLowRamDevice, totalCategoryCount, isMixOrMozza} = params;
  if (isMixOrMozza) return 4;
  if (isLowRamDevice && totalCategoryCount >= 6) return 3;
  return 4;
}
