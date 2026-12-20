// @LOCKED-MODULE: DO NOT MODIFY OR MERGE
import type {PhotoScanItem} from '../types/cimol';

export type OcrMode = 'online' | 'offline';
export type HybridOcrSource = OcrMode;
export interface OcrResult {
  rawText: string;
  engine: OcrMode;
}
export type OcrEngineFn = (file: File) => Promise<OcrResult>;

export type PaymentOcrChannel = 'bca' | 'tiktok' | 'gofood';

export function resetPhotoScanItemsForModeSwitch(
  items: PhotoScanItem[],
): PhotoScanItem[] {
  return items.map((item) => {
    if (item.stripPreviews) {
      for (const previewUrl of item.stripPreviews) {
        if (previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(previewUrl);
        }
      }
    }
    return {
      ...item,
      status: 'ready' as const,
      batchId: undefined,
      ocrSource: undefined,
      detectedStripCount: undefined,
      stripPreviews: undefined,
      result: undefined,
      error: undefined,
    };
  });
}

export async function dataUrlToFile(
  dataUrl: string,
  filename = 'receipt.jpg',
  mimeType = 'image/jpeg',
): Promise<File> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return new File([blob], filename, {type: mimeType || blob.type || 'image/jpeg'});
}

export function extractLargestValidPaymentAmountFromOcrText(
  rawText: string,
  channel?: PaymentOcrChannel,
): number {
  if (!rawText || !rawText.trim()) return 0;

  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const DATE_PATTERN =
    /\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}\s+(?:jan|feb|mar|apr|mei|may|jun|jul|agu|aug|sep|okt|oct|nov|des|dec)[a-z]*\s+\d{2,4})\b/gi;
  const TIME_PATTERN =
    /\b\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s*(?:wib|wita|wit|am|pm))?\b/gi;
  const REF_TOKEN_PATTERN =
    /\b(?:ref(?:erensi|erence)?|no\.?\s*(?:ref|trx|transaksi|order|pesanan|invoice|inv|rek|rekening|va)|id\s*(?:trx|transaksi|order|pesanan|merchant|outlet|toko)|trx\s*id|order\s*id|kode|code|rrn|sn|mid|tid|va|telp|hp)\s*[:=#-]?\s*[a-z0-9./-]+/gi;
  const HASH_ID_PATTERN = /#[a-z0-9-]+/gi;
  const PHONE_OR_LONG_ID_PATTERN = /\b0\d{8,14}\b|\b\d{9,}\b/g;

  const isSummaryPeriodLine = (line: string): boolean =>
    /\b(?:minggu\s*ini|bulan\s*ini|this\s*week|this\s*month|7\s*hari|30\s*hari|last\s*\d+\s*days)\b/i.test(
      line,
    );

  const isPureRefLine = (line: string): boolean =>
    /^(?:ref|no\.?\s*ref|id\s*transaksi|order\s*id|no\.?\s*pesanan|kode\s*transaksi|rekening|virtual\s*account)\b/i.test(
      line,
    );

  const collectCandidates = (includePeriodSummaryLines: boolean): {
    currencyFormatted: number[];
    plainNumbers: number[];
  } => {
    const currencyFormatted: number[] = [];
    const plainNumbers: number[] = [];

    for (const rawLine of lines) {
      if (isPureRefLine(rawLine)) continue;
      if (!includePeriodSummaryLines && isSummaryPeriodLine(rawLine)) continue;

      let cleaned = rawLine
        .replace(DATE_PATTERN, ' ')
        .replace(TIME_PATTERN, ' ')
        .replace(REF_TOKEN_PATTERN, ' ')
        .replace(HASH_ID_PATTERN, ' ')
        .replace(PHONE_OR_LONG_ID_PATTERN, ' ');

      cleaned = cleaned.replace(/\b\d+\s*(?:transaksi|pesanan|orders?|vouchers?)\b/gi, ' ');

      const formattedMatches = cleaned.matchAll(
        /(?:(?:rp|idr)\.?\s*)?(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|(?:rp|idr)\.?\s*\d{4,8}(?:[.,]\d{2})?)/gi,
      );
      for (const m of formattedMatches) {
        let token = (m[1] || m[0] || '').trim();
        token = token.replace(/^(?:rp|idr)\.?\s*/i, '');
        token = token.replace(/[.,]\d{2}$/, '');
        const digits = token.replace(/[^0-9]/g, '');
        if (!digits || digits.length > 8) continue;
        const val = parseInt(digits, 10);
        if (Number.isFinite(val) && val >= 1000 && val <= 50_000_000) {
          currencyFormatted.push(val);
        }
      }

      const plainMatches = cleaned
        .replace(/(?:rp|idr)\.?\s*\d[\d.,]*/gi, ' ')
        .matchAll(/\b(\d{4,7})\b/g);
      for (const m of plainMatches) {
        const val = parseInt(m[1], 10);
        if (Number.isFinite(val) && val >= 1000 && val <= 50_000_000) {
          if (val >= 2020 && val <= 2035) continue;
          plainNumbers.push(val);
        }
      }
    }

    return {currencyFormatted, plainNumbers};
  };

  const primary = collectCandidates(channel !== 'bca');
  if (primary.currencyFormatted.length > 0) {
    return Math.max(...primary.currencyFormatted);
  }
  if (primary.plainNumbers.length > 0) {
    return Math.max(...primary.plainNumbers);
  }

  if (channel === 'bca') {
    const secondary = collectCandidates(true);
    if (secondary.currencyFormatted.length > 0) {
      return Math.max(...secondary.currencyFormatted);
    }
    if (secondary.plainNumbers.length > 0) {
      return Math.max(...secondary.plainNumbers);
    }
  }

  return 0;
}
