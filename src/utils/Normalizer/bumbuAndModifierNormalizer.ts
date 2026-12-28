/**
 * Modul Normalizer: Bumbu, Topping, Level Pedas & Modifier
 * Sumber terpadu untuk menormalkan seluruh salah baca kata bumbu (`Asin Pedas`, `Ayam Bawang`,
 * `Balado`, `Barbeque`, `Jagung Bakar`, `Daun Jeruk`, `Bawang Putih Goreng`, `Tidak Pakai`),
 * level pedas (`Lv 0..4`, `Extra Pedas`), dan penanda modifier tanpa menyentuh qty.
 */

import {normalizeModifierLineText} from '../PendukungOCRoffline/modifierSectionParser';
import {
  BUMBU_AND_TOPPING_TYPO_RULES,
  MODIFIER_WORD_TYPO_RULES,
  applyTypoRules,
  fixBumbuAndToppingTypos,
} from '../PendukungOCRoffline/thermalTypoDictionary';

export {
  BUMBU_AND_TOPPING_TYPO_RULES,
  MODIFIER_WORD_TYPO_RULES,
  fixBumbuAndToppingTypos,
  normalizeModifierLineText,
};

/**
 * Menormalkan satu baris modifier (bumbu/topping/level/menu bundling) agar rapi dibaca,
 * dengan membersihkan awalan titik/underscore rusak tanpa mengubah angka di belakangnya.
 */
export function normalizeBumbuOrModifierLine(rawLine: string): string {
  if (!rawLine) return '';
  const trimmed = rawLine.trim();
  if (!trimmed) return '';

  const fixed = applyTypoRules(fixBumbuAndToppingTypos(trimmed), MODIFIER_WORD_TYPO_RULES);
  return normalizeModifierLineText(fixed)
    .replace(/\bco-ll?v\.?\s*(\d)\b/gi, 'Lv $1')
    .replace(/^[_•*]+-?\s*(?=[A-Za-z])/g, '-')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Menormalkan teks multi-baris bumbu dan modifier sekaligus.
 */
export function normalizeBumbuAndModifierText(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .split(/\r?\n/)
    .map((line) => normalizeBumbuOrModifierLine(line))
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
    .join('\n');
}
