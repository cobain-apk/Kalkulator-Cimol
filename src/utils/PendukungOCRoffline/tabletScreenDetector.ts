/**
 * Modul Pendukung OCR Offline: Tablet Screen & Modal Detector
 * Mendeteksi foto layar tablet / modal dialog POS ("Pratinjau Settlement")
 * dan membersihkan derau tombol/chrome antarmuka tanpa menghapus baris data transaksi.
 */

export interface TabletModalDetection {
  isTabletModal: boolean;
  hasSettlementHeader: boolean;
  hasConfirmFooter: boolean;
  hasCashPrompt: boolean;
  matchedSignals: string[];
}

const TABLET_SIGNAL_PATTERNS: Array<{label: string; re: RegExp}> = [
  {label: 'Pratinjau Settlement', re: /\b(?:pratinjau|pratir\w*|tiniau|stinjau)\s+sett\w*/i},
  {label: 'Ringkasan Modal', re: /\b(?:ringkasan|singkasan|igkasan|gkasan)\b/i},
  {label: 'Konfirmasi Settlement', re: /\bkonf[i1l]rmas[i1l]\s+(?:sett\w*|sewt\w*)/i},
  {label: 'Jumlah Uang Tunai', re: /\bjumlah\s+uang\s+(?:tuna[i1l]?|ur)\b/i},
  {label: 'Selisih Uang Tunai', re: /\bselis[i1l][nh]\s+uang\s+tuna[i1l]{0,2}\b/i},
  {label: 'Sales Receipt', re: /\bsales\s+rece[i1l]pt\b/i},
  {label: 'Total Customer', re: /\btotal\s+customer\b/i},
  {label: 'Jenis Pemesanan', re: /\bj[ef]n[ti1l]s[\s-]+pemesanan\b/i},
];

const UI_FOOTER_NOISE_RE =
  /^\s*[|='"`\-_]*(?:\s*[A-Za-z]{1,2}\s+)?(?:konf[i1l]rmas[i1l]\s+sett[i1l]e[mn]ent|(?:pratinjau|tiniau|stinjau)\s+sett\w*)(?:\s+(?:ringkasan|singkasan|igkasan|gkasan))?\s*[A-Za-z|='"`\-_\d]*\s*$/i;
const EMPTY_CASH_PROMPT_RE =
  /^\s*[|='"`\-_]*\s*(?:jumlah\s+uang(?:\s+(?:tuna[i1l]?|ur))?|selisih\s+uang(?:\s+tuna[i1l]{0,2})?)\s*[\s~—\-]*(?:rp|re)\s*[A-Za-z\s~—\-]*$/i;

/**
 * Mendeteksi ciri khas kertas struk termal cetak (bukan modal UI tablet POS).
 * Dipakai bersama oleh detektor layar tablet dan pemetaan sumber agar struk
 * termal close-up (rasio mendekati 3:4 atau 4:3) tidak salah dilabeli sebagai layar tablet.
 */
export function isPrintedThermalReceiptText(rawText: string): boolean {
  const text = rawText ?? '';
  const hasTabletChrome =
    TABLET_SIGNAL_PATTERNS[0].re.test(text) || // Pratinjau Settlement
    TABLET_SIGNAL_PATTERNS[2].re.test(text) || // Konfirmasi Settlement
    TABLET_SIGNAL_PATTERNS[3].re.test(text) || // Jumlah Uang Tunai
    TABLET_SIGNAL_PATTERNS[4].re.test(text); // Selisih Uang Tunai
  if (hasTabletChrome) return false;
  return /(?:---\s*(?:MODIFIER|SUMMARY\s+SALES|Shift\s+Report\s+Settlement)\s*---|Sh[i1l]ft\s+Report\s+Settlement|Report\s*N[o0]\s*:|F[i1l]rst\s+Log[i1l]n\s*:|Last\s+Log[o0]ut\s*:|\bStart\s*:\s*\d{2}[-/]\d{2}[-/]\d{2}\b|\bEnd\s*:\s*\d{2}[-/]\d{2}[-/]\d{2}\b)/i.test(
    text,
  );
}

const TABLET_ONLY_SIGNAL_LABELS = new Set([
  'Pratinjau Settlement',
  'Ringkasan Modal',
  'Konfirmasi Settlement',
  'Jumlah Uang Tunai',
  'Selisih Uang Tunai',
  'Jenis Pemesanan',
]);

/**
 * Mengidentifikasi apakah teks OCR berasal dari tangkapan layar modal POS tablet.
 */
export function detectTabletSettlementModal(rawText: string): TabletModalDetection {
  const text = rawText ?? '';
  const matchedSignals = TABLET_SIGNAL_PATTERNS.filter((s) => s.re.test(text)).map(
    (s) => s.label,
  );
  const hasSettlementHeader = matchedSignals.includes('Pratinjau Settlement');
  const hasConfirmFooter = matchedSignals.includes('Konfirmasi Settlement');
  const hasCashPrompt =
    matchedSignals.includes('Jumlah Uang Tunai') ||
    matchedSignals.includes('Selisih Uang Tunai');
  const hasTabletOnlySignal = matchedSignals.some((label) =>
    TABLET_ONLY_SIGNAL_LABELS.has(label),
  );

  const isPrintedThermalReceipt =
    !hasSettlementHeader &&
    !hasConfirmFooter &&
    !hasCashPrompt &&
    isPrintedThermalReceiptText(text);

  // "Sales Receipt" dan "Total Customer" juga tercetak di kertas struk termal biasa,
  // sehingga wajib ada minimal 1 sinyal UI khusus tablet agar tidak salah klasifikasi.
  const isTabletModal =
    !isPrintedThermalReceipt &&
    (hasSettlementHeader ||
      hasConfirmFooter ||
      (hasTabletOnlySignal && matchedSignals.length >= 2));

  return {
    isTabletModal,
    hasSettlementHeader,
    hasConfirmFooter,
    hasCashPrompt,
    matchedSignals,
  };
}

/**
 * Membuang baris tombol footer modal POS (seperti "Konfirmasi Settlement") yang
 * tidak mengandung nominal rupiah maupun kuantitas item transaksi.
 */
export function stripTabletModalChromeNoise(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (/\d{1,3}(?:[.,]\d{3})+/.test(trimmed)) return true;
      if (UI_FOOTER_NOISE_RE.test(trimmed)) return false;
      if (EMPTY_CASH_PROMPT_RE.test(trimmed)) return false;
      return true;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
