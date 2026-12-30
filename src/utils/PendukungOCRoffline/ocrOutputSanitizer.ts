/**
 * Modul Pendukung OCR Offline: OCR Output Sanitizer
 * Merapikan teks akhir hasil OCR offline (khususnya foto layar tablet POS & struk termal)
 * dengan memisahkan baris menempel, membuang duplikat item identik dalam 1 kategori,
 * serta membersihkan derau moiré/chrome UI tanpa pernah mengarang angka atau nama cabang.
 */

import {countMoireNoiseLines} from './singleFrameOcrGuard';
import {normalizeModifierLineNoise} from './modifierLineNormalizer';

export interface SanitizeOfflineOptions {
  isTabletModal?: boolean;
}

const VALID_MONEY_RE = /\d{1,3}(?:[.,]\d{3})+/;
const FOTO_TAG_ONLY_RE = /^[-_=—~\s]*\[?\s*Foto\s+(\d{1,2})\s*\]?\s*$/i;
const FOTO_TAG_PREFIX_RE = /^[-_=—~\s]*\[Foto\s+(\d{1,2})\]?(?=\S)(.+)$/i;

const KNOWN_DOMAIN_WORD_RE =
  /\b(?:cimol|bojot|mozza|mozzarella|ayam|beef|mix|double|creamy|ngeju|kuah|frozen|air\s*mineral|bumbu|topping|daun\s*jeruk|bawang|asin\s*pedas|jagung|barbeque|tidak\s*pakai|level|lv\s*\d|menu\s*\d|porsi|besar|kecil|total|omset|cash|qr\s*bca|qris|tiktok|gofood|discount|item\s*sales|gross\s*sales|take\s*away|dine\s*in|report\s*no|first\s*login|start|end|op\b|shift\s*report|sales\s*receipt|customer|category|modifier|summary\s*sales|method\s*of\s*payment|jenis\s*pemesanan|pramuka|bekasi|pondok|laskar|danau|galaxi|jakarta|depok|tangerang|bogor|bandung|rp\b|idr\b)/i;

const SECTION_HEADER_LINE_RE =
  /^\s*[-_=—~.;:|*'"`\s]*(?:[A-Za-z]{1,4}\s*)?-{2,3}(Shift Report Settlement|MODIFIER|SUMMARY SALES|METHOD OF PAYMENT|JENIS PEMESANAN|VOID)-{2,3}[-_—=~.;:|*'"`\s]*$/i;

const CROPPED_TABLET_TITLE_RE =
  /(?:(?:[bp]?r?[aei]?tinjau|tiniau|stinjau)\s+(?:settl|se)\w*|pr[a4]tir\w*\s+omal|ringkasan|singkasan|igkasan|gkasan|\\san\b)/i;

const EMPTY_OR_GARBLED_CASH_PROMPT_RE =
  /^\s*[-_=—~|'"`]*\s*(?:jumlah\s+uang(?:\s+(?:tuna[i1l]?|ur))?|selisih\s+uang(?:\s+tuna[i1l]{0,2})?|[uy]?m[i1l]ah\s+uang\s+tun\w*)\b/i;

const CONFIRM_FOOTER_LINE_RE = /^\s*[-_=—~|'"`]*\s*(?:konf[i1l]rmas[i1l]\s+(?:sett|sewt)\w*|(?:ci\s+)?c[ao]ttl[ae]m[ae]nt\w*|gua\s+cog\b.*|sie\s+reeve\b.*)/i;
const RP_HASH_CHROME_RE = /^\s*[:;.,|\-_]*\s*rp#/i;

const MALFORMED_ZERO_TOKEN_RE =
  /\b\d{1,2}\s+0[nNoO]{2,}\b|\b\d{1,2}\s+n[o0]n\b|\b\d[A-Z]\d-0[A-Z]{2}\b|\b\d{1,2}\s+a[o0]n\b/i;

const STRAY_PREFIX_BEFORE_CIMOL_RE =
  /(?:^|\s)\d([Cc][Ii][Mm][Oo][Ll]\s+(?:MOZZA|BOJOT|AYAM|BEEF|MIX)\b)/g;

const MENU_ITEM_MONEY_LINE_RE =
  /^[;:,.\s\-—–_=~•·|]*((?:CIMOL|MIX|DOUBLE|NGEJU|KUAH|FROZEN|AIR\s+MINERAL)\b.*?)\s+(\d{1,3}(?:[.,]\d{3})+)\s+(\d{1,3})\s+(\d{1,3}(?:[.,]\d{3})+)(?:\s+(?:[\[\]()|'"`‘’“”]{0,2}(?:JOT|ZZA|AM|EF|PORSI|KECIL|BESAR)\b[^\n]{0,24}|[\[\]|]{1,3}[^\n]{0,26}|[-—_=~•·|]+\s*\d{0,2}|[A-Z]{1,2}|\d{1,2}))?\s*$/i;

const MENU_ITEM_EQ_QTY_RE =
  /^((?:CIMOL|MIX|DOUBLE|NGEJU|KUAH|FROZEN)\b.*?)\s+(\d{1,3}(?:[.,]\d{3})+)\s*=\s*(\d{1,3}(?:[.,]\d{3})+)(?:\s+\d{1,2})?$/i;

const MODIFIER_TRAILING_NOISE_RE =
  /^(-?(?:Bumbu|Asin\s+Pedas|Ayam\s+Bawang|Balado|Barbeque|Jagung\s+Bakar|Daun\s+Jeruk|Bawang\s+Putih\s+Goreng|Tidak\s+Pakai(?:\s+Bumbu)?)\s+\d{1,3})\s*(?:\)\s*\d{1,2}|[A-Z])\s*$/i;

const SHORT_NOISE_LINE_PATTERNS: readonly RegExp[] = [
  /^[-—_=~.\s|:;,'"`‘’“”*+<>!?\\/\[\]()»]+\d?$/,
  /^[-—_=~.\s|:;,'"`‘’“”]+[A-Za-z]{1,4}\s*$/,
  /^[A-Za-z]{1,2}\s*[-—_=~.\s|:;,'"`‘’“”]*$/,
  /^[=—\-_~\s]*\d{1,2}\s+[A-Z]{1,2}\s*$/,
  /^[-—_=~]\s*[A-Za-z]{1,2}\s+\d{1,2}\s*$/,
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
  /^[-—_=~.\s]*[A-Za-z]{1,3}[”"’'`]*\s+[A-Za-z]{1,3}[,”"’'`]*\s*$/,
  /^[-—_=~]{2,}\s+[A-Za-z]{1,4}[”"’'`]*\s+[A-Za-z]{1,4}[,”"’'`]*\s*$/,
  /^[-—*•]?\s*[A-Za-z]\s+[“"'`‘]+[A-Za-z]{1,4}\s+[A-Za-z]\s+[A-Za-z]{2,5}\)\s*$/,
  /^\d{1,2}\)\s*$/,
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
    let line = rawLine.replace(/\r/g, '').trim();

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

    if (!/\d/.test(line) && /\bmethod\s+of\s+payment\b/i.test(line) && line.length <= 64) {
      out.push('---METHOD OF PAYMENT---');
      continue;
    }
    if (!/\d/.test(line) && /(?:method|meth0d)\s+(?:of|cf)\s+payment\b/i.test(line) && /^[-—_=~.;:|*'"`\sA-Za-z]{0,18}(?:method|meth0d)\s+(?:of|cf)\s+payment\b/i.test(line)) {
      out.push('---METHOD OF PAYMENT---');
      continue;
    }

    if (!/\d/.test(line) && /jenis\s+pemesanan\b/i.test(line) && /^[-—_=~.;:|*'"`\sA-Za-z]{0,12}jenis\s+pemesanan\b/i.test(line)) {
      out.push('---JENIS PEMESANAN---');
      continue;
    }

    if (!/\d/.test(line) && /^\s*[-—_=~.;:|*'"`\s]*(?:s|o)?ummary\s+[sg]ales[-—_=~.;:|*'"`\s]*$/i.test(line)) {
      out.push('---SUMMARY SALES---');
      continue;
    }

    if (/^\s*[^\w\n]{0,6}(?:[A-Za-z]{4,}\s*vo[i1l]p?|bevo[i1l]d)[-—_=~m]{2,}/i.test(line) || /^\s*[-—_=~]*\s*void\s*[-—_=~]*\s*$/i.test(line)) {
      out.push('---VOID---');
      continue;
    }
    if (!/\d/.test(line) && line.length <= 64 && /[-—_=~]{1,4}\s*modifier\s*[-—_=~]{1,4}/i.test(line)) {
      out.push('---MODIFIER---');
      continue;
    }

    if (/^\s*[-—_=~.;:|*'"`\s]*sh[i1l]t\s+[pr]eport\b/i.test(line)) {
      out.push('---Shift Report Settlement---');
      continue;
    }

    const headerOnly = SECTION_HEADER_LINE_RE.exec(line);
    if (headerOnly) {
      const normalized = headerOnly[1].replace(/\s+/g, ' ');
      out.push(
        `---${/shift report settlement/i.test(normalized) ? 'Shift Report Settlement' : normalized.toUpperCase()}---`,
      );
      continue;
    }

    line = line
      .replace(/\b(\d{1,3})\.\s+(\d{3})(?!\d)/g, '$1.$2')
      .replace(/\b(\d{1,3}),(\d{3})(?!\d)/g, '$1.$2')
      .replace(/^\s*(?:(?:[A-Za-z]{1,2}|BE|EB|BB|ge)\s+)?(?:[-—–_=~.\s]|BE|\.|=)*(Total)\s*:?\s*(\d{1,3}\s+\d{1,3}[.,]\d{3})/i, '$1 $2')
      .replace(/^\s*(?:BE|\.|=)\s+(Total\b)/i, '$1')
      .replace(/^\s*=\s*5\s*otal\b/i, 'Total')
      .replace(/^[^\w\n]{0,6}[a-z]{0,2}[=&~]+\s*(?=(?:discount\s+bill|gross\s+sales|item\s+sales|omset|cash|qr\s*bca|tiktok)\b)/i, '')
      .replace(/^\s*[-—*•]?\s*FE\s+(Bumbu\b)/i, '$1')
      .replace(/^\s*(?:[=—_~\-]+\s+|[A-Za-z]\s+(?=-?(?:Bumbu|Asin|Ayam|Balado|Barbeque|Jagung|Level|Topping|Tidak)\b))(?=-?(?:Bumbu|Asin|Ayam|Balado|Barbeque|Jagung|Level|Topping|Tidak)\b)/i, '')
      .replace(/^(Bumbu\s+\d)\s*=\s*(\d{1,3})\s*$/i, '$1 $2')
      .replace(/^(Bumbu\s+\d)\s+[=—\-_~]+\s*[A-Za-z]?\s*$/i, '$1')
      .replace(/\btotal\s+un\s*omset\b/gi, 'Total Omset')
      .replace(/\btotal\s+settlement\s+cash\b/gi, 'Total Settlement Cash')
      .replace(/(\bselisih\s+uang\s+\d+)\s*[,.;:]\s*$/i, '$1')
      .replace(/^(Total\s+\d{1,3}\s+\d{1,3}\.\d{3})\s+(?:E|—=\d|=+\s*=\d\s*BE|BE|[©®™])\s*$/i, '$1')
      .replace(/^(Total\s+\d{1,3})\s+[A-Za-z]{2,}(?:\s+[A-Za-z]{2,})?[-—_\s]*$/i, '$1')
      .replace(/^(Jl\.\s+Pramuka)\s+[“"'`‘]+\s*(\d{1,3})(?:,\s*RT\s*[‘’'`"]*)?\s*$/i, '$1 No.$2')
      .replace(/^(Jl\.\s+Pramuka\s+No\.?\s*\d{1,3},\s*R[T1I]\.?\s*00\d)\/\s*$/i, (_m, pfx: string) => pfx.replace(/R[1I]\.?\s*/i, 'RT '))
      .replace(
        /-{2,}\s*(Shift Report Settlement|MODIFIER|SUMMARY\s+SALES|METHOD\s+OF\s+PAYMENT|JENIS\s+PEMESANAN|VOID)\s*-{2,}/gi,
        (_m, name: string) =>
          `---${/shift report settlement/i.test(name) ? 'Shift Report Settlement' : name.toUpperCase().replace(/\s+/g, ' ')}---`,
      )
      .trim();

    line = line
      .replace(/^[-—*•§\s]*(?:[bp]?r?[aei]?tinjau|atinjau)\s+settlement\b[^0-9\n]{0,24}(?=Total\b)/i, '')
      .replace(/^(Total\s+\d{1,3}\s+\d{1,3}\.\d{3})\s+(?:E|—=\d|E=|=+\s*=\d\s*BE|BE|[©®™]|:)+.*$/i, '$1')
      .replace(/^(-?(?:Bumbu|Asin\s+Pedas|Ayam\s+Bawang|Balado|Barbeque|Jagung\s+Bakar|Tidak\s+Pakai(?:\s+Bumbu)?)\b[^\n]*?)\s+[=—_~]+\s*[A-Za-z]?\s*$/i, '$1')
      .trim();

    if (/^[-—*•§\s]*(?:[bp]?r?[aei]?tinjau|atinjau)\s+settlement\b/i.test(line) && !/\d{1,3}\.\d{3}/.test(line)) {
      continue;
    }
    if (/^[-—*•]?\s*(?:(?:[yi]mlah|im[i1l]ah|[uy]?m[i1l]ah)\s+uang\s+tun\w*|ang\s+tunai)\b/i.test(line) && !/\d{1,3}\.\d{3}/.test(line)) {
      continue;
    }
    if (/^[-—_=~|'"`.\s]*(?:[A-Za-z]{1,2}\s+)?(?:uang\s+tunai|selisih\s+uang\s+tunai)\b(?![^\n]*\d{1,3}[.,]\d{3})/i.test(line)) {
      continue;
    }

    const splitItems = line.split(
      /(?<=\d{1,3}(?:[.,]\d{3})+)\s+(?=(?:CIMOL|MIX|NGEJU|KUAH|FROZEN|Category\s*:|Total\b))/i,
    );
    for (const part of splitItems) {
      const p = part.trim();
      if (p) out.push(p);
    }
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
  let seenInBlock: Array<{idx: number; name: string; numsKey: string; clean: string; noisy: boolean}> = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      out.push(rawLine);
      continue;
    }
    if (/^---MODIFIER---$/i.test(trimmed)) {
      inModifier = true;
      seenInBlock = [];
      out.push(trimmed);
      continue;
    }
    if (/^---(?:SUMMARY SALES|METHOD OF PAYMENT|JENIS PEMESANAN|VOID|Shift Report Settlement)---$/i.test(trimmed)) {
      inModifier = false;
      seenInBlock = [];
      out.push(trimmed);
      continue;
    }
    if (/^Category\s*:/i.test(trimmed) || /^Total\b/i.test(trimmed)) {
      if (!inModifier) seenInBlock = [];
      out.push(trimmed);
      continue;
    }
    if (!inModifier) {
      const m = MENU_ITEM_MONEY_LINE_RE.exec(trimmed);
      if (m) {
        const cleanName = normalizeItemKey(m[1]);
        const cleanItem = `${cleanName} ${m[2]} ${m[3]} ${m[4]}`;
        const numsKey = `${m[2]}|${m[3]}|${m[4]}`;
        const curHasNoise = /[\[\]_—=]|^\s*[_=~]/.test(trimmed);
        const existing = seenInBlock.find((prev) => {
          if (prev.numsKey !== numsKey) return false;
          if (prev.name === cleanName) return true;
          const shorter = prev.name.length <= cleanName.length ? prev.name : cleanName;
          const longer = prev.name.length <= cleanName.length ? cleanName : prev.name;
          const endsWithFullVariant = /\b(?:ayam|beef|mozza|porsi\s+(?:besar|kecil)|small|big|keju)\s*$/i.test(shorter);
          return shorter.length >= 6 && longer.startsWith(shorter) && !endsWithFullVariant;
        });
        if (existing) {
          // Simpan versi yang lebih bersih/lengkap (mis. CIMOL BOJOT PORSI KECIL tanpa fragmen [JOT atau —=2),
          // tanpa pernah menggabungkan 2 varian berbeda seperti MIX BOJOT AYAM vs MIX BOJOT MOZZA!
          if ((existing.noisy && !curHasNoise) || (!curHasNoise && cleanName.length > existing.name.length)) {
            out[existing.idx] = cleanItem;
            existing.name = cleanName;
            existing.clean = cleanItem;
            existing.noisy = curHasNoise;
          }
          continue;
        }
        seenInBlock.push({idx: out.length, name: cleanName, numsKey, clean: cleanItem, noisy: curHasNoise});
        out.push(cleanItem);
        continue;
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
      if (/\b(?:jumlah|selisih)\s+uang\s+(?:rp\s*)?-?\d+(?:[.,]\d{3})*\s*$/i.test(line)) {
        kept.push(line.replace(/\s+-0\s*$/, ' 0'));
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
      /^---(?:Shift Report Settlement|MODIFIER|SUMMARY SALES|METHOD OF PAYMENT|JENIS PEMESANAN|VOID)---$/i.test(line) ||
      KNOWN_DOMAIN_WORD_RE.test(line) ||
      /\b\d{2}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\b/.test(line)
    ) {
      kept.push(line);
      continue;
    }

    if (isShortNoiseLine(line, isTabletModal)) continue;
    if (!/\d/.test(line) && /[™]/.test(line) && !KNOWN_DOMAIN_WORD_RE.test(line)) continue;
    if (/^[-—_=~]+\s*[A-Za-z]{1,4}\s+[A-Za-z]{1,4}™?$/.test(line)) continue;
    if (!/\d/.test(line) && /(?:e{4,}|m{4,}|f\{\])/i.test(line) && !KNOWN_DOMAIN_WORD_RE.test(line)) continue;
    if (/^[A-Za-z]{1,3}\s+carteg[eo]ry\b/i.test(line)) continue;
    if (/^\d\s+[“"'`‘]?\w{1,3}\s+\w{1,3}\s+\w{2,5}\)\s*$/.test(line) && !KNOWN_DOMAIN_WORD_RE.test(line)) continue;
    if (/^-[A-Za-z]{3,8}\s*=[-—_]*$/.test(line) && !KNOWN_DOMAIN_WORD_RE.test(line)) continue;
    if (/^[^\w\n]{1,4}[A-Za-z]{0,2}[=&~]+\s*$/.test(line)) continue;
    if (/^[-—*•]?\s*rt\s+[A-Za-z]{2,6}\s*[-—_~]*$/i.test(line) && !/\d/.test(line)) continue;
    if (/^[-—*•]?\s*\)\s*[A-Za-z]{1,3}\s*$/.test(line)) continue;
    if (/^[-—*•]?\s*[A-Za-z]\s*[,.;:'"`]\s*$/.test(line)) continue;
    if (/^[-—*•]?\s*jor\s+[A-Za-z]\s+\d\s+\d\s*$/i.test(line)) continue;
    if (/^[-—*•]?\s*ge\s+lt\s+lo\s*$/i.test(line)) continue;
    kept.push(line);
  }

  // Buang fragmen `KASI` di atas cabang, baris `Total` kosong tepat sebelum `Total Settlement Cash`,
  // header bagian duplikat (`---MODIFIER---`, `-MODIFIER a.`, `---SUMMARY SALES---`, dll),
  // serta gabungkan baris terpecah `Total Un` + `OMSET 440.100`.
  const dedupedHeaders: string[] = [];
  let inModifier = false;
  let deferredJenisPemesanan = false;
  const seenSectionBanners = new Set<string>();
  const isTabletModifierLine = (s: string): boolean =>
    !/\d{1,3}\.\d{3}/.test(s) &&
    /(?:lv\s*\d|(?:double\s*(?:ngeju|creamy)|ngeju\s+(?:ayam|beef)\s+(?:big|small))\s+menu|topping\s+untuk\s+porsi|bawang\s+putih\s+goreng|daun\s+jeruk|level\s+ped[ae]s\s+porsi|bumbu\s+porsi|[-—*•_]\s*(?:tidak\s+pakai|asin\s+pedas|ayam\s+bawang|balado|barbeque|jagung\s+bakar|extra\s+pedas|cimol\s+(?:ayam|mozz?a?|beef|bojot)))/i.test(
      s,
    );
  for (let i = 0; i < kept.length; i++) {
    let line = kept[i].replace(/^(?:[A-Za-z]{1,2}=+\s+|[iIl1]=+\s+)(?=TAKE\s*AWAY\b)/i, '');
    const next = kept[i + 1] ?? '';
    if (/^kasi$/i.test(line) && /^cimol\s+bojot\s+aa\b/i.test(next)) continue;
    if (/^total$/i.test(line) && /^total\s+settlement\s+cash\b/i.test(next)) continue;
    if (
      (/^[-—\[\]()\s\d]{1,10}[Dd]\s*$/.test(line) ||
        /^(?:c?m{3,}|[-—_=~]{3,})[^0-9\n]{0,14}(?:=?\s*[O0]\)|vo[i1l]d?)\s*$/i.test(line)) &&
      /^void\s+bill\b/i.test(next)
    ) {
      if (!seenSectionBanners.has('---void---')) {
        seenSectionBanners.add('---void---');
        dedupedHeaders.push('---VOID---');
      }
      continue;
    }
    if (/^[-—*•§\s]*(?:(?:[yi]mlah|im[i1l]ah|[uy]?m[i1l]ah)\s+uang\s+tun\w*|ang\s+tunai|(?:[bp]?r?[aei]?tinjau|atinjau)\s+settlement)\b/i.test(line) && !/\d{1,3}\.\d{3}/.test(line)) {
      continue;
    }
    if (isTabletModal && !inModifier && /^\d{1,2}$/.test(line)) {
      continue;
    }
    if (/^total\s+un$/i.test(line) && /^omset\s+\d/i.test(next)) {
      dedupedHeaders.push(next.replace(/^omset\b/i, 'Total Omset'));
      i++;
      continue;
    }
    if (
      /^---(?:MODIFIER|SUMMARY SALES|METHOD OF PAYMENT|JENIS PEMESANAN|VOID|Shift Report Settlement)---$/i.test(line)
    ) {
      inModifier = /^---MODIFIER---$/i.test(line);
      const bannerKey = line.toLowerCase();
      // Jika ---JENIS PEMESANAN--- nyasar menempel tepat sebelum ITEM SALES (sebelum payment/take away),
      // tunda agar tetap ditempatkan persis sebelum TAKE AWAY.
      if (bannerKey === '---jenis pemesanan---' && /^(?:item\s*sales|discount\s*bill|gross\s*sales|---summary)/i.test(next)) {
        deferredJenisPemesanan = true;
        continue;
      }
      if (seenSectionBanners.has(bannerKey)) continue;
      seenSectionBanners.add(bannerKey);
      const prev1 = dedupedHeaders[dedupedHeaders.length - 1] ?? '';
      const prev2 = dedupedHeaders[dedupedHeaders.length - 2] ?? '';
      if (prev1.toLowerCase() === bannerKey) continue;
      if (prev2.toLowerCase() === bannerKey && prev1.length <= 16 && !/\d/.test(prev1)) {
        dedupedHeaders.pop();
        continue;
      }
      dedupedHeaders.push(line);
      continue;
    }
    if (
      deferredJenisPemesanan &&
      !seenSectionBanners.has('---jenis pemesanan---') &&
      /^(?:take\s*away|dine\s*in|gofood)\b/i.test(line)
    ) {
      seenSectionBanners.add('---jenis pemesanan---');
      deferredJenisPemesanan = false;
      dedupedHeaders.push('---JENIS PEMESANAN---');
    }
    if (
      /^item\s*sales\s+\d{1,3}\.\d{3}$/i.test(line) &&
      dedupedHeaders.some((prev) => prev.toLowerCase() === line.toLowerCase())
    ) {
      continue;
    }
    if (inModifier && /^[-—*•]?\s*modifier\b/i.test(line) && !/\d/.test(line)) {
      continue;
    }
    if (inModifier || isTabletModifierLine(line)) {
      line = normalizeModifierLineNoise(line);
      if (!line) continue;
    }
    if (
      dedupedHeaders.length > 0 &&
      dedupedHeaders[dedupedHeaders.length - 1].toLowerCase() === line.toLowerCase() &&
      /^(?:op|sales\s+receipt|total\s+customer|report\s*no|item\s*sales|gross\s*sales|omset)\b/i.test(line)
    ) {
      continue;
    }
    dedupedHeaders.push(line);
  }

  // Pulihkan baris `Total` kosong tepat setelah 1 item `Category:Bundling` (mis. Ngeju Ayam SMALL 20.000 1 20.000)
  for (let i = 0; i < dedupedHeaders.length; i++) {
    if (/^total$/i.test(dedupedHeaders[i])) {
      const prev = dedupedHeaders[i - 1] ?? '';
      const prev2 = dedupedHeaders[i - 2] ?? '';
      const m = /^([A-Za-z].*?)\s+(\d{1,3}(?:\.\d{3})+)\s+(\d{1,3})\s+(\d{1,3}(?:\.\d{3})+)$/.exec(prev);
      if (m && /^category\s*:\s*bundling\b/i.test(prev2)) {
        dedupedHeaders[i] = `Total ${m[3]} ${m[4]}`;
      }
    }
  }

  return dedupedHeaders.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
