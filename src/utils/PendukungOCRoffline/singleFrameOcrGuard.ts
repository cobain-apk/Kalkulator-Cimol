/**
 * Modul Pendukung OCR Offline: Single-Frame OCR Guard
 * Mencegah foto tunggal (terutama foto layar tablet / modal POS / screenshot)
 * rusak akibat binarisasi adaptif termal yang mengubah moiré layar menjadi noise.
 *
 * Strategi:
 * 1. Untuk foto 1 komponen (`components.length === 1`), uji pembacaan langsung
 *    pada citra grayscale bersih (tanpa threshold biner / piecewise shear / upscale 2x).
 * 2. Jika hasil bersih sudah terbaca tajam atau ringkasan sudah seimbang secara aritmetika,
 *    langsung gunakan hasil tersebut (lebih cepat & bebas noise moiré).
 * 3. Jika belum cukup tajam (mis. struk termal gelap/miring), lanjutkan ke pipeline biner,
 *    lalu pilih kandidat dengan skor keterbacaan tertinggi.
 */

import {evaluateOfflineOcrTextQuality} from './ocrQualityEvaluator';
import {isSummaryOcrBalancedText} from './summaryBalanceGuard';
import {detectTabletSettlementModal} from './tabletScreenDetector';
import {fixTabletAndModifierTypos} from './thermalTypoDictionary';

export interface SingleFrameScore {
  totalScore: number;
  qualityScore: number;
  alnumRatio: number;
  isReadable: boolean;
  isBalancedSummary: boolean;
  isTabletModal: boolean;
  noiseLineCount: number;
  amountCount: number;
}

const SHORT_GARBAGE_TOKEN_RE = /^(?:[a-zA-Z]{1,2}|[=—~_|<>'"`.,:;!]+)$/;

/**
 * Mengukur jumlah baris yang didominasi fragmen acak pendek / artefak moiré
 * seperti `i B oo Co So oo N` atau `= ey (- ttl Ne cope`.
 */
export function countMoireNoiseLines(text: string): number {
  if (!text) return 0;
  let noisy = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/\d{1,3}(?:[.,]\d{3})+/.test(trimmed)) continue;
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length < 4) continue;
    const shortCount = tokens.filter((t) => SHORT_GARBAGE_TOKEN_RE.test(t)).length;
    if (shortCount / tokens.length >= 0.65) {
      noisy++;
    }
  }
  return noisy;
}

/**
 * Menilai kualitas kandidat teks OCR untuk foto tunggal agar hasil layar bersih
 * selalu mengalahkan hasil biner penuh noise moiré.
 */
export function scoreSingleFrameOcrCandidate(rawText: string, conf: number): SingleFrameScore {
  const cleaned = fixTabletAndModifierTypos(rawText ?? '');
  const quality = evaluateOfflineOcrTextQuality(cleaned);
  const isBalancedSummary = isSummaryOcrBalancedText(cleaned);
  const isTabletModal = detectTabletSettlementModal(rawText ?? '').isTabletModal;
  const amountCount = (cleaned.match(/\b\d{1,3}(?:[.,]\d{3})+\b/g) ?? []).length;
  const noiseLineCount = countMoireNoiseLines(rawText ?? '');

  let totalScore = quality.score + conf * 0.45 + Math.min(20, amountCount * 3);
  if (isBalancedSummary) totalScore += 45;
  if (isTabletModal) totalScore += 15;
  totalScore -= noiseLineCount * 12;

  return {
    totalScore: Number(totalScore.toFixed(2)),
    qualityScore: quality.score,
    alnumRatio: quality.alnumRatio,
    isReadable: quality.isReadable,
    isBalancedSummary,
    isTabletModal,
    noiseLineCount,
    amountCount,
  };
}

/**
 * Menentukan apakah pass grayscale bersih untuk foto tunggal sudah cukup akurat
 * untuk melewati fallback binarisasi termal yang lambat & rentan merusak layar LCD.
 */
export function shouldSkipBinarizationFallback(rawText: string, conf: number): boolean {
  const s = scoreSingleFrameOcrCandidate(rawText, conf);
  if (s.isBalancedSummary && s.noiseLineCount <= 2) {
    return true;
  }
  return (
    s.isReadable &&
    s.qualityScore >= 75 &&
    s.alnumRatio >= 0.72 &&
    conf >= 52 &&
    s.noiseLineCount <= 1
  );
}

/**
 * Memilih true jika kandidat A lebih baik daripada kandidat B.
 */
export function shouldPreferSingleFrameCandidate(
  candidateText: string,
  candidateConf: number,
  currentText: string,
  currentConf: number,
): boolean {
  if (!candidateText.trim()) return false;
  if (!currentText.trim()) return true;
  const a = scoreSingleFrameOcrCandidate(candidateText, candidateConf);
  const b = scoreSingleFrameOcrCandidate(currentText, currentConf);
  if (a.isBalancedSummary !== b.isBalancedSummary) {
    return a.isBalancedSummary;
  }
  if (a.isReadable !== b.isReadable) {
    return a.isReadable;
  }
  return a.totalScore > b.totalScore;
}
