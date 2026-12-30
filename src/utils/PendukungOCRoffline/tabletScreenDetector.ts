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

  const isPrintedThermalReceipt =
    !hasSettlementHeader &&
    !hasConfirmFooter &&
    !hasCashPrompt &&
    /(?:---\s*(?:MODIFIER|SUMMARY\s+SALES|Shift\s+Report\s+Settlement)\s*---|Shift\s+Report\s+Settlement)/i.test(
      text,
    );

  const isTabletModal =
    !isPrintedThermalReceipt &&
    (hasSettlementHeader || hasConfirmFooter || matchedSignals.length >= 2);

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
