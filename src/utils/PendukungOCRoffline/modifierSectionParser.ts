/**
 * Modul Pendukung OCR Offline: Modifier & Bundling Section Parser
 * Mengenali dan merapikan baris bagian MODIFIER serta rincian menu bundling
 * dari foto layar yang hanya menampilkan bagian modifier tanpa nominal rupiah.
 */

import {fixBumbuAndToppingTypos} from './thermalTypoDictionary';

export interface ModifierEntry {
  rawLine: string;
  label: string;
  qty: number | null;
  kind: 'level' | 'topping' | 'bundling_menu' | 'other';
}

const MODIFIER_KEYWORD_RE =
  /\b(?:modifier|modifer|bumbu|top+ing|level\s*pedas|lvl\s*pedas|lv\s*\d|daun\s*jeruk|bawang\s*putih|tidak\s*pakai|tidak\s*pakal|asin\s*pedas|jagung\s*bakar|balado|barbeque|menu\s*[12])\b/i;

const LEVEL_LINE_RE = /^\s*[-=~\s]*lv\.?\s*(\d)\b[^\d]*(\d{1,3})?/i;
const BUNDLING_MENU_RE =
  /^\s*[-=~\s]*(?:double\s+ngeju|ngeju\s+(?:ayam|beef)(?:\s+(?:big|small))?)\s+menu\s*([12])\b/i;
const TOPPING_LINE_RE =
  /^\s*[-=~\s]*(top+ing(?:\s+untuk\s+porsi\s+(?:besar|kecil))?|tidak\s+paka[il]|daun\s+jeruk|bawang\s+putih(?:\s+goreng)?)\b\s*(\d{1,3})?/i;

/**
 * Mengecek apakah teks memuat baris modifier / bundling terstruktur dengan kuantitas.
 */
export function hasStructuredModifierSection(text: string): boolean {
  if (!text) return false;
  return MODIFIER_KEYWORD_RE.test(text) && /\b\d{1,3}\b/.test(text);
}

/**
 * Menormalkan penulisan baris modifier yang sering salah baca oleh Tesseract.
 */
export function normalizeModifierLineText(line: string): string {
  return fixBumbuAndToppingTypos(line)
    .replace(/\blv\.?\s*(\d)\b/gi, 'Lv $1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Mengekstrak daftar entri modifier & bundling yang dapat dibaca dari potongan teks OCR offline.
 */
export function parseModifierEntries(rawText: string): ModifierEntry[] {
  if (!rawText) return [];
  const entries: ModifierEntry[] = [];

  for (const rawLine of rawText.split(/\r?\n/)) {
    const cleaned = normalizeModifierLineText(rawLine.replace(/^[|=~_—\s]+/, ''));
    if (!cleaned) continue;

    const lvlMatch = LEVEL_LINE_RE.exec(cleaned);
    if (lvlMatch) {
      entries.push({
        rawLine,
        label: `Lv ${lvlMatch[1]}`,
        qty: lvlMatch[2] ? parseInt(lvlMatch[2], 10) : null,
        kind: 'level',
      });
      continue;
    }

    const bundMatch = BUNDLING_MENU_RE.exec(cleaned);
    if (bundMatch) {
      entries.push({
        rawLine,
        label: cleaned.replace(/\s+\d{1,3}$/, '').trim(),
        qty: null,
        kind: 'bundling_menu',
      });
      continue;
    }

    const topMatch = TOPPING_LINE_RE.exec(cleaned);
    if (topMatch) {
      const label = topMatch[1].trim();
      const qty = topMatch[2] ? parseInt(topMatch[2], 10) : null;
      entries.push({
        rawLine,
        label,
        qty: qty !== null && Number.isFinite(qty) ? qty : null,
        kind: 'topping',
      });
    }
  }

  return entries;
}
