import {
  extractLargestValidPaymentAmountFromOcrText,
  type PaymentOcrChannel,
} from '../ocr/ocrContract';

const DATE_PATTERN =
  /\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}\s+(?:jan|feb|mar|apr|mei|may|jun|jul|agu|aug|sep|okt|oct|nov|des|dec)[a-z]*\s+\d{2,4})\b/gi;
const TIME_PATTERN =
  /\b\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s*(?:wib|wita|wit|am|pm))?\b/gi;
const BATTERY_PATTERN = /\b\d{1,3}\s*%/g;
const REF_ID_PATTERN =
  /\b(?:mid|tid|id\s*(?:trx|transaksi|order|pesanan|merchant|outlet|toko)|ref(?:erensi|erence)?|no\.?\s*(?:ref|trx|transaksi|order|pesanan|invoice|inv|rek|rekening|va)|trx\s*id|order\s*id|kode|code|rrn|sn|va|telp|hp)\s*[:=#-]?\s*[a-z0-9./-]+/gi;
const HASH_ID_PATTERN = /#[a-z0-9-]+/gi;
const LONG_PLAIN_ID_PATTERN = /\b0\d{7,14}\b|\b\d{8,}\b/g;
const COUNT_UNIT_PATTERN =
  /\b\d+\s*(?:transaksi|trx|pesanan|orders?|vouchers?|items?)\b/gi;

const CURRENCY_TOKEN_REGEX =
  /(?:(?:rp|idr)\.?\s*(?:[0-9oOlI|!]{1,3}(?:[.,\s][0-9oO]{3})+(?![0-9oO])(?:[.,][0-9oO]{1,2})?|[0-9oOlI|!]\s+[0-9oO]{2}[.,][0-9oO]{3}(?:[.,][0-9oO]{1,2})?|[0-9oOlI|!]{1,8}(?:[.,][0-9oO]{1,2})?))|(?:[0-9oO]{1,3}(?:[.,][0-9oO]{3})+(?![0-9oO])(?:[.,][0-9oO]{1,2})?)/gi;

function sanitizeLineForAmountParsing(line: string): string {
  return line
    .replace(DATE_PATTERN, ' ')
    .replace(TIME_PATTERN, ' ')
    .replace(BATTERY_PATTERN, ' ')
    .replace(REF_ID_PATTERN, ' ')
    .replace(HASH_ID_PATTERN, ' ')
    .replace(LONG_PLAIN_ID_PATTERN, ' ')
    .replace(COUNT_UNIT_PATTERN, ' ');
}

/**
 * Normalize an Indonesian rupiah token such as "Rp 190.000,00" or "Rp146.100"
 * or "Rp 0,00" into an integer rupiah value.
 * Returns `null` if no numeric currency token exists.
 */
export function parseRupiahTokenToInt(
  rawToken: string,
  allowZero = false,
): number | null {
  let token = rawToken.trim();
  if (!token) return null;
  const hasCurrencyPrefix = /^(?:rp|idr)\.?\s*/i.test(token);
  token = token.replace(/^(?:rp|idr)\.?\s*/i, '');
  // Repair occasional Tesseract 'O'/'o' -> '0' and (when prefixed with Rp/IDR) 'l'/'I'/'|'/! -> '1'
  token = token.replace(/[oO]/g, '0');
  if (hasCurrencyPrefix) {
    token = token.replace(/[lI|!]/g, '1');
  }
  // Strip decimal cents suffix such as ",00", ".00", or OCR-truncated ",0"
  token = token.replace(/[.,]\d{1,2}$/, (suffix, offset: number, fullStr: string) => {
    const before = fullStr.slice(0, offset);
    if (
      suffix.length === 3 ||
      before === '0' ||
      /[.,\s]\d{3}$/.test(before)
    ) {
      return '';
    }
    return suffix;
  });
  const digits = token.replace(/[^0-9]/g, '');
  if (!digits || digits.length > 9) return null;
  const val = parseInt(digits, 10);
  if (!Number.isFinite(val)) return null;
  if (val === 0) return allowZero ? 0 : null;
  if (val < 1000 || val > 50_000_000) return null;
  if (val >= 2020 && val <= 2035 && !/[rp.,]/i.test(rawToken)) return null;
  return val;
}

interface ExtractedTokenInfo {
  value: number;
  index: number;
  raw: string;
}

function extractCurrencyTokenInfosFromLine(
  line: string,
  allowZero = false,
): ExtractedTokenInfo[] {
  const cleaned = sanitizeLineForAmountParsing(line);
  const results: ExtractedTokenInfo[] = [];
  const matches = cleaned.matchAll(CURRENCY_TOKEN_REGEX);
  for (const m of matches) {
    const raw = m[0] || '';
    const parsed = parseRupiahTokenToInt(raw, allowZero);
    if (parsed !== null) {
      results.push({
        value: parsed,
        index: m.index ?? 0,
        raw,
      });
    }
  }
  return results;
}

function extractCurrencyTokensFromLine(
  line: string,
  allowZero = false,
): number[] {
  return extractCurrencyTokenInfosFromLine(line, allowZero).map((t) => t.value);
}

function stripTokenSpan(line: string, token: ExtractedTokenInfo): string {
  const start = Math.max(0, token.index);
  const end = Math.min(line.length, start + token.raw.length);
  const spaces = ' '.repeat(Math.max(0, end - start));
  return line.slice(0, start) + spaces + line.slice(end);
}

function extractMerchantBcaAmount(rawText: string): number {
  const rawLines = rawText
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (rawLines.length === 0) return 0;

  const trimmedLines = rawLines.map((l) => l.trim());

  const HARI_INI_RE = /\bhar[il1ı!t]\s*[il1ı!][nm][il1ı!]?\b|\bhar[il1ı!]\s*[il1ı!]n[il1ı!]\b/i;
  const BULAN_INI_RE = /\b[b8]u[il1|][a@]n\s*[il1ı!][nm][il1ı!]?\b|\bbulan\s*ini\b/i;
  const MINGGU_INI_RE = /\b(?:penjualan\s*)?m[il1ı!]nggu\s*[il1ı!][nm][il1ı!]?\b/i;
  const MERCHANT_HEADER_RE =
    /\bcimol\s*bojot\b|\balun\s*[-\s]*alun\b|\balun\s*beks?\b/i;
  const RINGKASAN_RE = /\bringkasan\s*transaksi\b/i;

  const isHariIniLine = (line: string): boolean => HARI_INI_RE.test(line);
  const isBulanIniLine = (line: string): boolean => BULAN_INI_RE.test(line);
  const isMingguIniLine = (line: string): boolean => MINGGU_INI_RE.test(line);
  const isMerchantHeaderLine = (line: string): boolean => MERCHANT_HEADER_RE.test(line);
  const isRingkasanLine = (line: string): boolean => RINGKASAN_RE.test(line);

  // Helper to read Store Card ("CIMOL BOJOT AA ALUN BEKS") and Minggu Ini ahead of ambiguity resolution
  const readStoreCardBeforeSummary = (): number => {
    for (let i = 0; i < rawLines.length; i++) {
      if (!isMerchantHeaderLine(trimmedLines[i])) continue;
      const inline = extractCurrencyTokensFromLine(trimmedLines[i], true);
      if (inline.length > 0 && inline[0] > 0) return inline[0];
      for (let j = i + 1; j <= Math.min(rawLines.length - 1, i + 4); j++) {
        if (
          isHariIniLine(trimmedLines[j]) ||
          isBulanIniLine(trimmedLines[j]) ||
          isRingkasanLine(trimmedLines[j])
        ) {
          break;
        }
        const cand = extractCurrencyTokensFromLine(trimmedLines[j], true);
        if (cand.length > 0) return cand[0];
      }
    }
    return 0;
  };

  const readMingguIniCandidate = (): number => {
    for (let i = 0; i < rawLines.length; i++) {
      if (!isMingguIniLine(trimmedLines[i])) continue;
      const inline = extractCurrencyTokensFromLine(trimmedLines[i], false);
      if (inline.length > 0) return inline[0];
      for (let j = i + 1; j <= Math.min(rawLines.length - 1, i + 5); j++) {
        if (
          isHariIniLine(trimmedLines[j]) ||
          isBulanIniLine(trimmedLines[j]) ||
          isRingkasanLine(trimmedLines[j])
        ) {
          break;
        }
        const cand = extractCurrencyTokensFromLine(trimmedLines[j], false);
        if (cand.length > 0) return cand[0];
      }
    }
    return 0;
  };

  const hintStoreAmt = readStoreCardBeforeSummary();
  const hintMingguAmt = readMingguIniCandidate();

  // Pre-pass: strip all amounts belonging to "Bulan ini" so they can NEVER leak as QR BCA
  const cleanRawLines = [...rawLines];
  const blockedBulanAmounts = new Set<number>();

  for (let i = 0; i < rawLines.length; i++) {
    const raw = cleanRawLines[i];
    const bulanMatch = BULAN_INI_RE.exec(raw);
    if (!bulanMatch) continue;

    const bulanCol = bulanMatch.index;
    const leftSlice = raw.slice(0, bulanCol);
    const hasLeftLabel = isHariIniLine(leftSlice);

    // Strip any inline tokens inside or after "Bulan ini" on the same line
    const rightTokens = extractCurrencyTokenInfosFromLine(raw.slice(bulanCol), false);
    for (const rt of rightTokens) {
      if (rt.value > 0) blockedBulanAmounts.add(rt.value);
    }
    cleanRawLines[i] = leftSlice.trimEnd();

    // Scan the next 1-3 lines to strip "Bulan ini" amounts on following row(s)
    for (let j = i + 1; j <= Math.min(rawLines.length - 1, i + 3); j++) {
      const nextRaw = cleanRawLines[j];
      const nextTrim = nextRaw.trim();
      if (
        isHariIniLine(nextTrim) ||
        isMingguIniLine(nextTrim) ||
        isMerchantHeaderLine(nextTrim) ||
        isRingkasanLine(nextTrim)
      ) {
        break;
      }

      const infos = extractCurrencyTokenInfosFromLine(nextRaw, true);
      if (infos.length === 0) continue;

      if (hasLeftLabel) {
        if (infos.length >= 2) {
          // Two-column layout: left token is "Hari ini", 2nd+ tokens are "Bulan ini"
          let updated = nextRaw;
          for (let t = infos.length - 1; t >= 1; t--) {
            if (infos[t].value > 0) blockedBulanAmounts.add(infos[t].value);
            updated = stripTokenSpan(updated, infos[t]);
          }
          cleanRawLines[j] = updated;
          break;
        }
        // Single token below shared "Hari ini ... Bulan ini" header:
        const tok = infos[0];
        const nextRowHasAmount =
          j + 1 < rawLines.length &&
          !isMingguIniLine(trimmedLines[j + 1]) &&
          extractCurrencyTokenInfosFromLine(cleanRawLines[j + 1], true).length > 0;

        if (!nextRowHasAmount) {
          const isAlignedRight = bulanCol >= 8 && tok.index >= Math.max(8, bulanCol - 5);
          const isMonthlyVsStore =
            hintStoreAmt > 0 && tok.value > hintStoreAmt * 1.5;
          const isMonthlyVsMinggu =
            hintMingguAmt > 0 && tok.value >= 1_000_000 && tok.value > hintMingguAmt * 2;
          if (isAlignedRight || isMonthlyVsStore || isMonthlyVsMinggu) {
            if (tok.value > 0) blockedBulanAmounts.add(tok.value);
            cleanRawLines[j] = stripTokenSpan(nextRaw, tok);
            break;
          }
        }
        // Otherwise that single token is "Hari ini"; continue to strip stacked "Bulan ini" on next line
        continue;
      } else {
        // Standalone "Bulan ini" header: all amount tokens on its value line belong to "Bulan ini"
        let updated = nextRaw;
        for (let t = infos.length - 1; t >= 0; t--) {
          if (infos[t].value > 0) blockedBulanAmounts.add(infos[t].value);
          updated = stripTokenSpan(updated, infos[t]);
        }
        cleanRawLines[j] = updated;
        break;
      }
    }
  }

  const lines = cleanRawLines.map((l) => l.trim());
  let hariIniExplicitZero = false;

  // Priority 1: "Ringkasan Transaksi" -> "Hari ini"
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!isHariIniLine(line)) continue;

    const afterHariIni = line.replace(HARI_INI_RE, '');
    const sameLineAmounts = extractCurrencyTokensFromLine(afterHariIni, true);
    if (sameLineAmounts.length > 0) {
      if (sameLineAmounts[0] > 0) return sameLineAmounts[0];
      hariIniExplicitZero = true;
    } else {
      for (let j = i + 1; j <= Math.min(lines.length - 1, i + 3); j++) {
        if (isBulanIniLine(trimmedLines[j]) || isMingguIniLine(lines[j])) break;
        const nextAmounts = extractCurrencyTokensFromLine(lines[j], true);
        if (nextAmounts.length > 0) {
          if (nextAmounts[0] > 0) return nextAmounts[0];
          hariIniExplicitZero = true;
          break;
        }
      }
    }
  }

  // Helper to read Merchant Store Card ("CIMOL BOJOT AA ALUN BEKS")
  const findStoreCardAmount = (): number => {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!isMerchantHeaderLine(line)) continue;

      const inlineAmounts = extractCurrencyTokensFromLine(line, false);
      if (inlineAmounts.length > 0) {
        return inlineAmounts[0];
      }

      if (i > 0 && !isHariIniLine(lines[i - 1]) && !isBulanIniLine(trimmedLines[i - 1])) {
        const prevAmounts = extractCurrencyTokensFromLine(lines[i - 1], false);
        if (prevAmounts.length > 0) {
          return prevAmounts[0];
        }
      }

      for (let j = i + 1; j <= Math.min(lines.length - 1, i + 4); j++) {
        const nextLine = lines[j];
        if (
          isHariIniLine(nextLine) ||
          isBulanIniLine(trimmedLines[j]) ||
          isRingkasanLine(nextLine)
        ) {
          break;
        }
        const candidateAmounts = extractCurrencyTokensFromLine(nextLine, false);
        if (candidateAmounts.length > 0) {
          return candidateAmounts[0];
        }
      }
    }
    return 0;
  };

  // Priority 1b: Read Store Card ("CIMOL BOJOT AA ALUN BEKS") when "Hari ini" isn't explicitly 0
  // (also covers noisy OCR on "Hari ini" while still giving identical daily amount when active)
  if (!hariIniExplicitZero) {
    const storeAmount = findStoreCardAmount();
    if (storeAmount > 0) return storeAmount;
  }

  // Priority 2 (or when "Hari ini" is 0 / 0,00): "Penjualan Minggu Ini" / "Minggu ini" tooltip
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!isMingguIniLine(line)) continue;

    const inlineAmounts = extractCurrencyTokensFromLine(line, false);
    if (inlineAmounts.length > 0) {
      return inlineAmounts[0];
    }

    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 5); j++) {
      const nextLine = lines[j];
      if (isHariIniLine(nextLine) || isBulanIniLine(trimmedLines[j])) break;
      if (isRingkasanLine(nextLine)) break;
      const candidateAmounts = extractCurrencyTokensFromLine(nextLine, false);
      if (candidateAmounts.length > 0) {
        return candidateAmounts[0];
      }
    }
  }

  // Priority 2b: Store Card fallback when "Hari ini" was 0 / 0,00 and no "Minggu ini" tooltip found
  const storeFallback = findStoreCardAmount();
  if (storeFallback > 0) return storeFallback;

  // Priority 2c: First valid amount right under "Ringkasan Transaksi" (left/"Hari ini" side, never "Bulan ini")
  for (let i = 0; i < lines.length; i++) {
    if (!isRingkasanLine(lines[i])) continue;
    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 4); j++) {
      if (isMingguIniLine(lines[j])) break;
      const rowAmounts = extractCurrencyTokensFromLine(lines[j], false);
      if (rowAmounts.length > 0) {
        return rowAmounts[0];
      }
    }
  }

  // Priority 3: Safe fallback on "Bulan ini"-stripped text
  const safeLines = lines
    .filter((line) => line.length > 0)
    .map(sanitizeLineForAmountParsing);

  const fallbackAmt = extractLargestValidPaymentAmountFromOcrText(
    safeLines.join('\n'),
    'bca',
  );
  if (fallbackAmt > 0 && blockedBulanAmounts.has(fallbackAmt)) {
    return 0;
  }
  return fallbackAmt;
}

export function extractTikTokRedemptionSalesOnly(rawText: string): number {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return 0;

  const isRedemptionSalesLine = (line: string): boolean =>
    /\bredempt[il1]on\s*sa[li1]es\b/i.test(line);
  const isTodaysRedemptionsLine = (line: string): boolean =>
    /\btoday['’`]?s\s*redempt[il1]ons?\b/i.test(line);
  const isVouchersRedeemedLine = (line: string): boolean =>
    /\bvouchers?\s*redeemed\b/i.test(line);
  const isItemOrVoucherLine = (line: string): boolean =>
    /\b(?:\d+x|voucher\s*(?:code|id|details?)|kode\s*voucher|cimol|redeemed\s+at|recent\s*redemptions|all\s*redemptions)\b/i.test(
      line,
    );

  // Priority 1: "Today's redemptions" -> "Redemption sales"
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!isRedemptionSalesLine(line)) continue;

    const vouchersIdx = line.search(/\bvouchers?\s*redeemed\b/i);
    const targetSlice =
      vouchersIdx >= 0 ? line.slice(0, vouchersIdx) : line;
    const inlineAmounts = extractCurrencyTokensFromLine(targetSlice, false);
    if (inlineAmounts.length > 0) {
      return inlineAmounts[0];
    }

    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 3); j++) {
      const nextLine = lines[j];
      if (isItemOrVoucherLine(nextLine)) break;
      const nextAmounts = extractCurrencyTokensFromLine(nextLine, false);
      if (nextAmounts.length > 0) {
        return nextAmounts[0];
      }
    }
  }

  // Priority 2: Under "Today's redemptions" header even if "Redemption sales" text was noisy
  for (let i = 0; i < lines.length; i++) {
    if (!isTodaysRedemptionsLine(lines[i])) continue;
    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 4); j++) {
      if (isVouchersRedeemedLine(lines[j]) && !isRedemptionSalesLine(lines[j])) {
        continue;
      }
      if (isItemOrVoucherLine(lines[j])) break;
      const nextAmounts = extractCurrencyTokensFromLine(lines[j], false);
      if (nextAmounts.length > 0) {
        return nextAmounts[0];
      }
    }
  }

  return 0;
}

function extractTikTokGoAmount(rawText: string): number {
  const sectionAmt = extractTikTokRedemptionSalesOnly(rawText);
  if (sectionAmt > 0) return sectionAmt;

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return 0;

  const isVouchersRedeemedLine = (line: string): boolean =>
    /\bvouchers?\s*redeemed\b/i.test(line);
  const isItemOrVoucherLine = (line: string): boolean =>
    /\b(?:\d+x|voucher\s*(?:code|id|details?)|kode\s*voucher|cimol|redeemed\s+at|recent\s*redemptions|all\s*redemptions)\b/i.test(
      line,
    );

  // Priority 3: Safe fallback excluding voucher unit prices, voucher codes, and counts
  const filteredLines = lines
    .filter((line) => !isItemOrVoucherLine(line) && !isVouchersRedeemedLine(line))
    .map(sanitizeLineForAmountParsing);

  return extractLargestValidPaymentAmountFromOcrText(
    filteredLines.join('\n'),
    'tiktok',
  );
}

function extractGoFoodAmount(rawText: string): number {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return 0;

  const isBulanIni = (line: string): boolean =>
    /\b[b8]u[il1|][a@]n\s*[il1ı!][nm][il1ı!]?\b|\bbu[il1]an\s*[il1]n[il1]\b|this\s*month/i.test(
      line,
    );
  const isSummaryHeader = (line: string): boolean =>
    /\b(?:total\s*(?:penjualan|pendapatan|omset|sales)|penjualan\s*hari\s*ini|hari\s*ini|today['’`]?s?\s*sales|net\s*sales|gross\s*sales|pendapatan\s*bersih)\b/i.test(
      line,
    );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isBulanIni(line)) continue;
    if (!isSummaryHeader(line)) continue;
    const inlineAmounts = extractCurrencyTokensFromLine(line, false);
    if (inlineAmounts.length > 0) {
      return inlineAmounts[0];
    }
    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 2); j++) {
      if (isBulanIni(lines[j])) break;
      const nextAmounts = extractCurrencyTokensFromLine(lines[j], false);
      if (nextAmounts.length > 0) {
        return nextAmounts[0];
      }
    }
  }

  const safeText = lines
    .filter((line) => !isBulanIni(line))
    .map(sanitizeLineForAmountParsing)
    .join('\n');

  return extractLargestValidPaymentAmountFromOcrText(safeText, 'gofood');
}

export function extractPaymentAmountFromOfflineOcrText(
  rawText: string,
  channel: PaymentOcrChannel,
): number {
  if (!rawText || !rawText.trim()) return 0;
  if (channel === 'bca') {
    return extractMerchantBcaAmount(rawText);
  }
  if (channel === 'tiktok') {
    return extractTikTokGoAmount(rawText);
  }
  return extractGoFoodAmount(rawText);
}
