/**
 * Modul Pendukung OCR Offline: OCR Output Sanitizer
 * Merapikan teks akhir hasil OCR offline (khususnya foto layar tablet POS & struk termal)
 * dengan memisahkan baris menempel, membuang duplikat item identik dalam 1 kategori,
 * serta membersihkan derau moiré/chrome UI tanpa pernah mengarang angka atau nama cabang.
 */

import {countMoireNoiseLines} from './singleFrameOcrGuard';

export interface SanitizeOfflineOptions {
  isTabletModal?: boolean;
}

const VALID_MONEY_RE = /\d{1,3}(?:[.,]\d{3})+/;
const FOTO_TAG_ONLY_RE = /^[-_=—~\s]*\[?\s*Foto\s+(\d{1,2})\s*\]?\s*$/i;
const FOTO_TAG_PREFIX_RE = /^[-_=—~\s]*\[Foto\s+(\d{1,2})\]?(?=\S)(.+)$/i;

const KNOWN_DOMAIN_WORD_RE =
  /\b(?:cimol|bojot|mozza|mozzarella|ayam|beef|mix|ngeju|kuah|frozen|air\s*mineral|bumbu|topping|daun\s*jeruk|bawang|asin\s*pedas|jagung|barbeque|tidak\s*pakai|level|lv\s*\d|menu\s*\d|porsi|besar|kecil|total|omset|cash|qr\s*bca|qris|tiktok|gofood|discount|item\s*sales|gross\s*sales|take\s*away|dine\s*in|report\s*no|first\s*login|start|end|op\b|shift\s*report|sales\s*receipt|customer|category|modifier|summary\s*sales|method\s*of\s*payment|jenis\s*pemesanan|pramuka|bekasi|pondok|laskar|danau|galaxi|jakarta|depok|tangerang|bogor|bandung|rp\b|idr\b)/i;

const SECTION_HEADER_LINE_RE =
  /^\s*[-_=—~.;:|*'"`\s]*(?:[A-Za-z]{1,4}\s*)?-{2,3}(Shift Report Settlement|MODIFIER|SUMMARY SALES|METHOD OF PAYMENT|JENIS PEMESANAN)-{2,3}[-_—=~.;:|*'"`\s]*$/i;

const CROPPED_TABLET_TITLE_RE =
  /(?:pratinjau\s+settl\w*|pr[a4]tir\w*\s+omal|tiniau\s+settl\w*|stinjau\s+se\w*|ringkasan|singkasan|igkasan|gkasan|\\san\b)/i;

const EMPTY_OR_GARBLED_CASH_PROMPT_RE =
  /^\s*[-_=—~|'"`]*\s*(?:jumlah\s+uang(?:\s+(?:tuna[i1l]?|ur))?|selisih\s+uang(?:\s+tuna[i1l]{0,2})?)\b/i;

const CONFIRM_FOOTER_LINE_RE = /^\s*[-_=—~|'"`]*\s*konf[i1l]rmas[i1l]\s+(?:sett|sewt)\w*/i;
const RP_HASH_CHROME_RE = /^\s*[:;.,|\-_]*\s*rp#/i;

const MALFORMED_ZERO_TOKEN_RE =
  /\b\d{1,2}\s+0[nNoO]{2,}\b|\b\d{1,2}\s+n[o0]n\b|\b\d[A-Z]\d-0[A-Z]{2}\b|\b\d{1,2}\s+a[o0]n\b/i;

const STRAY_PREFIX_BEFORE_CIMOL_RE =
  /(?:^|\s)\d([Cc][Ii][Mm][Oo][Ll]\s+(?:MOZZA|BOJOT|AYAM|BEEF|MIX)\b)/g;

const MENU_ITEM_MONEY_LINE_RE =
  /^[;:,.\s]*((?:CIMOL|MIX|NGEJU|KUAH|FROZEN|AIR\s+MINERAL)\b.*?)\s+(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,3})\s+(\d{1,3}(?:[.,]\d{3})+)(?:\s+\d{1,2})?\s*$/i;

const MENU_ITEM_EQ_QTY_RE =
  /^((?:CIMOL|MIX|NGEJU|KUAH|FROZEN)\b.*?)\s+(\d{1,3}(?:[.,]\d{3})+)\s*=\s*(\d{1,3}(?:[.,]\d{3})+)(?:\s+\d{1,2})?$/i;

const MODIFIER_TRAILING_NOISE_RE =
  /^(-?(?:Bumbu|Asin\s+Pedas|Ayam\s+Bawang|Balado|Barbeque|Jagung\s+Bakar|Daun\s+Jeruk|Bawang\s+Putih\s+Goreng|Tidak\s+Pakai(?:\s+Bumbu)?)\s+\d{1,3})\s*(?:\)\s*\d{1,2}|[A-Z])\s*$/i;

const SHORT_NOISE_LINE_PATTERNS: readonly RegExp[] = [
  /^[-_=—~.\s|:;,'"`‘’“”*+<>!?\\/\[\]()»]+\d?$/,
  /^[-_=—~.\s|:;,'"`‘’“”]+[A-Za-z]{1,4}\s*$/,
  /^[A-Za-z]{1,2}\s*[-_=—~.\s|:;,'"`‘’“”]*$/,
  /^[A-Za-z]{1,2}\s+[A-Za-z]{1,2}$/,
  /^[A-Za-z]\s+[’'"`‘]\s+[A-Za-z]{2,4}\s*\.?$/,
  /^(?:[A-Za-z]{1,2}[‘’'"`“”=~—\-_.\s]+){2,}[A-Za-z0-9.=—\-_~'"`‘’“”]*$/,
  /^[.;:,\s]*(?:[A-Za-z]{1,4}\s+){3,}[A-Za-z]{1,4}\s*$/,
  /^-\s*\d{1,2}$/,
  /^(?:[A-Za-z0-9]{1,2}\s+){2,}[A-Za-z0-9.=—\-_~'"]*$/,
  /^[A-Za-z0-9]{1,2}\s*[=—\-»]+\s*(?:[A-Za-z0-9.’'"`“”»]{1,4}\s*){1,4}$/,
  /^[a-z]\s+[A-Z][a-z]{2,4}\s*\.?$/,
  /^pratir\s+om\w*$/i,
  /^-[A-Za-z]{1,2}\s*[-—_=~]+$/,
  /^(?:oh\s+t{2,4}|pia\s+[A-Z]{2})$/i,
];

function normalizeItemKey(name: string): string {
  return name.toUpperCase().replace(/\s+/g, ' ').trim();
}

function isShortNoiseLine(line: string, isTabletModal: boolean): boolean {
  if (countMoireNoiseLines(line) >= 1) return true;
  if (SHORT_NOISE_LINE_PATTERNS.some((re) => re.test(line))) return true;
  return isTabletModal && /^rep\d+\s+(?:[A-Za-z]{1,2}\s*){2,}$/i.test(line);
}

function stripEqualsQtyDuplicates(lines: string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const eqMatch = MENU_ITEM_EQ_QTY_RE.exec(lines[i].trim());
    const next = (lines[i + 1] ?? '').trim();
    if (eqMatch && next) {
      const nextMatch = MENU_ITEM_MONEY_LINE_RE.exec(next);
      if (
        nextMatch &&
        normalizeItemKey(nextMatch[1]) === normalizeItemKey(eqMatch[1]) &&
        nextMatch[2] === eqMatch[2] &&
        nextMatch[4] === eqMatch[3]
      ) {
        continue;
      }
    }
    result.push(lines[i]);
  }
  return result;
}

/**
 * Mendeteksi baris fragmen tepi foto yang rusak parah (mis. `MTY RN INT RFFFE 17 0NnNn 1 17 non`
 * atau `1T7-0NN 1 17 aon`) tanpa nominal rupiah valid.
 */
export function isCorruptedBorderFragmentLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || VALID_MONEY_RE.test(trimmed)) return false;
  return MALFORMED_ZERO_TOKEN_RE.test(trimmed);
}

/**
 * Memisahkan baris kategori/total/header yang menempel akibat bingkai layar tablet
 * serta merapikan prefiks derau pada marker bagian (`---MODIFIER---`, `---SUMMARY SALES---`, dll).
 */
export function splitGluedCategoryAndHeaderLines(text: string): string {
  if (!text) return '';
  const out: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.replace(/\r/g, '');

    const gluedModMatch =
      /^(.*?\d{1,3}(?:[.,]\d{3})+)\s*[:—\-_=~.\s]*(?:[A-Za-z]{1,4}\s*)?-{2,}\s*(MODIFIER|SUMMARY\s+SALES|METHOD\s+OF\s+PAYMENT|JENIS\s+PEMESANAN)\s*-{2,}[^\n]*$/i.exec(
        line,
      );
    if (gluedModMatch) {
      out.push(gluedModMatch[1].trim());
      out.push(`---${gluedModMatch[2].toUpperCase().replace(/\s+/g, ' ')}---`);
      continue;
    }

    const gluedCatMatch =
      /^(Category\s*:\s*[^;\n]{2,32}?)\s*[;|:]\s+((?:CIMOL|MIX|NGEJU|KUAH|FROZEN)\b.+)$/i.exec(
        line.trim(),
      );
    if (gluedCatMatch) {
      out.push(gluedCatMatch[1].trim());
      line = gluedCatMatch[2].trim();
    }

    const fotoTagMatch = FOTO_TAG_ONLY_RE.exec(line.trim());
    if (fotoTagMatch) {
      out.push(`[Foto ${fotoTagMatch[1]}]`);
      continue;
    }

    const gluedFoto = FOTO_TAG_PREFIX_RE.exec(line.trim());
    if (gluedFoto) {
      out.push(`[Foto ${gluedFoto[1]}]`);
      line = gluedFoto[2].trim();
    }

    line = line
      .replace(/^[;:,|=]+\s+(?=(?:CIMOL|MIX|NGEJU|KUAH|FROZEN|Category\s*:|Total\b))/i, '')
      .replace(/(\d{1,3}(?:[.,]\d{3})+)\s*[:;=]+\s*$/, '$1')
      .replace(/^(Total\b.*?\d{1,3}(?:[.,]\d{3})+)\s+$/i, '$1')
      .replace(MODIFIER_TRAILING_NOISE_RE, '$1')
      .replace(/^(-?Lv\s*\d)\s*[‘’'"`]\s*$/i, '$1')
      .replace(/^\s*[-_=—~]+\s*$/, '');
    if (!line) continue;

    line = line.replace(STRAY_PREFIX_BEFORE_CIMOL_RE, (_m, word: string) => ` ${word}`).trim();

    if (/^\s*[=—\-_~]*\s*method\s+of\s+payment\s*[-—_=~"'`A-Za-z\s]*$/i.test(line)) {
      out.push('---METHOD OF PAYMENT---');
      continue;
    }

    const splitItems = line
      .replace(/(\d{1,3}(?:[.,]\d{3})+)\s+((?:CIMOL|MIX|NGEJU|KUAH|FROZEN)\b)/gi, '$1\n$2')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    if (splitItems.length > 1) {
      out.push(...splitItems);
      continue;
    }

    const headerOnly = SECTION_HEADER_LINE_RE.exec(line);
    if (headerOnly) {
      out.push(`---${headerOnly[1]}---`);
      continue;
    }

    if (
      line.includes('---Shift Report Settlement---') &&
      line.replace('---Shift Report Settlement---', '').trim().length <= 12
    ) {
      out.push('---Shift Report Settlement---');
      continue;
    }

    line = line
      .replace(
        /-{2,}\s*(MODIFIER|SUMMARY\s+SALES|METHOD\s+OF\s+PAYMENT|JENIS\s+PEMESANAN)\s*-{2,}/gi,
        (_m, name: string) => `---${name.toUpperCase().replace(/\s+/g, ' ')}---`,
      )
      .trim();

    out.push(line);
  }

  return out.join('\n');
}

/**
 * Menghapus baris item menu identik yang muncul ganda berurutan di dalam blok kategori yang sama
 * maupun baris rusak bertanda `=` tepat di atas versi pulih bersihnya.
 * Aman untuk bagian `---MODIFIER---` (Menu 1/2 yang identik tidak pernah dihapus).
 */
export function dedupeAdjacentCategoryItemLines(text: string): string {
  if (!text) return '';
  const out: string[] = [];
  let inModifier = false;
  let seenInBlock = new Set<string>();

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      out.push(rawLine);
      continue;
    }
    if (/^---MODIFIER---$/i.test(trimmed)) {
      inModifier = true;
      seenInBlock = new Set<string>();
      out.push(trimmed);
      continue;
    }
    if (/^---(?:SUMMARY SALES|METHOD OF PAYMENT|JENIS PEMESANAN|Shift Report Settlement)---$/i.test(trimmed)) {
      inModifier = false;
      seenInBlock = new Set<string>();
      out.push(trimmed);
      continue;
    }
    if (/^Category\s*:/i.test(trimmed) || /^Total\b/i.test(trimmed)) {
      if (!inModifier) seenInBlock = new Set<string>();
      out.push(trimmed);
      continue;
    }
    if (!inModifier) {
      const m = MENU_ITEM_MONEY_LINE_RE.exec(trimmed);
      if (m) {
        const key = `${normalizeItemKey(m[1])}|${m[2]}|${m[3]}|${m[4]}`;
        if (seenInBlock.has(key)) continue;
        seenInBlock.add(key);
      }
    }
    out.push(rawLine);
  }

  return stripEqualsQtyDuplicates(out).join('\n');
}

/**
 * Pembersih menyeluruh hasil akhir teks OCR offline agar mudah dibaca & siap diparsing
 * tanpa menghapus data transaksi valid (harga, qty, modifier, maupun header cabang).
 */
export function sanitizeOfflineReceiptLines(
  text: string,
  options: SanitizeOfflineOptions = {},
): string {
  if (!text) return '';
  const isTabletModal = Boolean(options.isTabletModal);
  const deduped = dedupeAdjacentCategoryItemLines(splitGluedCategoryAndHeaderLines(text));

  const kept: string[] = [];
  for (const rawLine of deduped.split(/\r?\n/)) {
    let line = rawLine
      .trim()
      .replace(/^\s*[©®™]+\s*/g, '')
      .replace(/\s+\{\s*$/g, '')
      .replace(/\s+(?:yo|RNR|Bin\s+SER\.?)\s*$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (!line) continue;

    if (/^-\s*(?:jumlah\s+uang|selisih\s+uang|---)/i.test(line)) {
      line = line.replace(/^-\s*/, '').trim();
    }

    if (VALID_MONEY_RE.test(line)) {
      kept.push(line);
      continue;
    }

    if (EMPTY_OR_GARBLED_CASH_PROMPT_RE.test(line)) {
      if (/\b(?:jumlah|selisih)\s+uang\s+(?:rp\s*)?0\s*$/i.test(line)) {
        kept.push(line);
        continue;
      }
      if (isTabletModal) continue;
      if (/\brp\s*(?:[a-z=~—\-]+)?\s*$/i.test(line) && !/\brp\s*\d+\b/i.test(line)) continue;
      kept.push(line);
      continue;
    }

    if (CONFIRM_FOOTER_LINE_RE.test(line) || RP_HASH_CHROME_RE.test(line)) continue;
    if (
      CROPPED_TABLET_TITLE_RE.test(line) &&
      !/\b(?:item\s*sales|omset|cash|total|category|report\s*no)\b/i.test(line)
    ) {
      continue;
    }
    if (isCorruptedBorderFragmentLine(line)) continue;

    if (
      /^\[Foto\s+\d{1,2}\]$/i.test(line) ||
      KNOWN_DOMAIN_WORD_RE.test(line) ||
      /\b\d{2}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b/.test(line)
    ) {
      kept.push(line);
      continue;
    }

    if (isShortNoiseLine(line, isTabletModal)) continue;
    kept.push(line);
  }

  // Buang fragmen `KASI` yang muncul tepat di atas nama cabang `CIMOL BOJOT AA ...`
  const finalLines = kept.filter(
    (line, idx) => !(/^kasi$/i.test(line) && /^cimol\s+bojot\s+aa\b/i.test(kept[idx + 1] ?? '')),
  );

  return finalLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
