import {
  formatShiftDateIndonesia,
  extractBranchRegionName,
  isLegacySeededOutletOrPetugas,
  formatOutletDisplayLabel,
  formatSoBranchName,
  extractOutletNameFromText,
  extractReportNoFromText,
  extractShiftTimeRangeFromText,
  extractOperatorNameFromText,
  extractReceiptHeaderMeta,
  extractReceiptDateFromText,
  extractStockOpnameDateFromText,
  buildItemImpactsFromSubItems,
  extractDynamicBundlingParts,
  extractDynamicBundlingImpactText,
  parseReceiptFromText as baseParseReceiptFromText,
  type ParsedReceiptTextResult,
  type ReceiptHeaderMeta,
  type DynamicBundlingPart,
} from '../constants/receiptParser';

export {
  formatShiftDateIndonesia,
  extractBranchRegionName,
  isLegacySeededOutletOrPetugas,
  formatOutletDisplayLabel,
  formatSoBranchName,
  extractOutletNameFromText,
  extractReportNoFromText,
  extractShiftTimeRangeFromText,
  extractOperatorNameFromText,
  extractReceiptHeaderMeta,
  extractReceiptDateFromText,
  extractStockOpnameDateFromText,
  buildItemImpactsFromSubItems,
  extractDynamicBundlingParts,
  extractDynamicBundlingImpactText,
  type ParsedReceiptTextResult,
  type ReceiptHeaderMeta,
  type DynamicBundlingPart,
};

const STANDARD_CATEGORY_MAP: Array<{pattern: RegExp; standard: string}> = [
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:cimol\s*)?kuah\b/i, standard: 'Category:Cimol Kuah'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:cimol\s*)?bojot\b/i, standard: 'Category:Cimol Bojot'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:cimol\s*)?(?:mozz?a|mozia|zarel+a|keju)\b/i, standard: 'Category:Cimol Mozza'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:cimol\s*)?(?:ayam|ayan|pyam)\b/i, standard: 'Category:Cimol Ayam'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:cimol\s*)?(?:beef|sapi)\b/i, standard: 'Category:Cimol Beef'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:cimol\s*)?mix\b/i, standard: 'Category:Cimol Mix'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*bundl(?:ing)?\b/i, standard: 'Category:Bundling'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*add[\s-]*on\b/i, standard: 'Category:Add On'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:cimol\s*)?frozen\b/i, standard: 'Category:Cimol Frozen'},
  {pattern: /\b(?:c?a?t[ae]?[gq][o0a]?[rgy]{0,4}|categor[y]?|cat)\s*[:;./\\-]?\s*(?:air\s*mineral|minuman|aqua)\b/i, standard: 'Category:Minuman'},
];

/**
 * Normalisasi Blok Kategori & Perbaikan Split-Line Typo OCR
 * Memproses teks internal untuk parser tanpa mengubah tampilan kotak mentah UI.
 */
export function normalizeCategoryBlocks(text: string): string {
  if (!text || !text.trim()) return '';

  const lines = text.split(/\r?\n/);
  const outLines: string[] = [];

  let inModifierOrSummary = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
      .trim()
      .replace(/\bku\s+ah\b/gi, 'kuah')
      .replace(/\bk\s+uah\b/gi, 'kuah')
      .replace(/\bku4h\b/gi, 'kuah')
      .replace(/\bc[i1][mn][o0][l1\]]\s*k\s*u\s*[a4]\s*h\b/gi, 'Cimol Kuah')
      .replace(/\s+/g, ' ');
    if (!line) continue;

    // Deteksi batas non-menu (Modifier, Summary Sales, Jenis Pemesanan, Void)
    if (
      /^--*\s*modifier\b/i.test(line) ||
      /^--*\s*summary\s*sales\b/i.test(line) ||
      /^-*method\s*of\s*payment\b/i.test(line) ||
      /^jenis\s*pemesanan\b/i.test(line) ||
      /^void(?:\s*(?:bill|item))?\b/i.test(line)
    ) {
      inModifierOrSummary = true;
    }

    // Normalisasi Header Kategori standar jika berada sebelum modifier/summary
    if (!inModifierOrSummary) {
      for (const {pattern, standard} of STANDARD_CATEGORY_MAP) {
        const match = pattern.exec(line);
        if (match) {
          const after = line.slice(match.index + match[0].length).trim();
          if (!after || /^(?:keju|mozz?a|bojot|ayam|beef|original|ori|pedas|\.+)$/i.test(after)) {
            line = standard;
          } else {
            outLines.push(standard);
            line = after;
          }
          break;
        }
      }

      // Deteksi baris menu yang terpotong 2 baris (misal nama di baris i, harga/qty di baris i+1)
      const nextLine = i + 1 < lines.length ? lines[i + 1].trim() : '';
      const isPriceAndQtyLine =
        /^(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})*\s+\d{1,3}\s+(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})*$/i.test(
          nextLine,
        ) ||
        /^(?:porsi\s+)?(?:besar|kecil|small|large)\s+(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})*\s+\d{1,3}\s+(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})*$/i.test(
          nextLine,
        ) ||
        /^\d{1,4}\s*(?:[x×]\s*)?(?:(?:rp|idr)\.?\s*)?\d{1,3}(?:[.,]\d{3})+$/i.test(nextLine);

      const isHalfMenuName =
        !line.startsWith('Category:') &&
        !line.startsWith('---') &&
        !line.startsWith('Start') &&
        !line.startsWith('End') &&
        !line.startsWith('No') &&
        !line.startsWith('Operator') &&
        !line.startsWith('Total') &&
        !/\d{1,3}[.,]\d{3}/.test(line) &&
        /\b(?:cimol|ciol|cihol|ngeju|bojot|mozza|ayam|beef|kuah|frozen|air|mineral|double)\b/i.test(line);

      // Penyatuan potongan nama bundling 2 baris (misal Double C + reamy, Double N + geju, Ngeju Be + ef SMALL)
      if (/^Double\s*C$/i.test(line) && /^reamy\b/i.test(nextLine)) {
        line = 'Double Creamy ' + nextLine.replace(/^reamy\b\s*/i, '').trim();
        i++;
      } else if (/^Double\s*N$/i.test(line) && /^geju\b/i.test(nextLine)) {
        line = 'Double Ngeju ' + nextLine.replace(/^geju\b\s*/i, '').trim();
        i++;
      } else if (/^Ngeju\s*Be$/i.test(line) && /^ef\b/i.test(nextLine)) {
        line = 'Ngeju Beef ' + nextLine.replace(/^ef\b\s*/i, '').trim();
        i++;
      } else if (/^Ngeju\s*Ay$/i.test(line) && /^am\b/i.test(nextLine)) {
        line = 'Ngeju Ayam ' + nextLine.replace(/^am\b\s*/i, '').trim();
        i++;
      } else if (/^Double\s*C\s+\d/i.test(line) && /^reamy$/i.test(nextLine)) {
        line = line.replace(/^Double\s*C\b/i, 'Double Creamy');
        i++;
      } else if (/^Double\s*N\s+\d/i.test(line) && /^geju$/i.test(nextLine)) {
        line = line.replace(/^Double\s*N\b/i, 'Double Ngeju');
        i++;
      } else if (/^Ngeju\s*Be\s+\d/i.test(line) && /^ef(?:\s*small)?$/i.test(nextLine)) {
        line = line.replace(/^Ngeju\s*Be\b/i, 'Ngeju Beef SMALL');
        i++;
      } else if (/^Ngeju\s*Ay\s+\d/i.test(line) && /^am(?:\s*small)?$/i.test(nextLine)) {
        line = line.replace(/^Ngeju\s*Ay\b/i, 'Ngeju Ayam SMALL');
        i++;
      } else if (
        /^(?:Double\s+Creamy|Double\s+Ngeju|Ngeju\s+Beef|Ngeju\s+Ayam)$/i.test(line) &&
        isPriceAndQtyLine
      ) {
        line = `${line} ${nextLine}`.trim();
        i++;
      } else if (isHalfMenuName && isPriceAndQtyLine) {
        line = `${line} ${nextLine}`.trim();
        i++;
      }

      // Perbaikan typo menu umum dari OCR
      line = line
        .replace(/\bDouble\s*C\s+reamy\b/gi, 'Double Creamy')
        .replace(/\bDouble\s*N\s+geju\b/gi, 'Double Ngeju')
        .replace(/\bNgeju\s*Be\s+ef\b/gi, 'Ngeju Beef')
        .replace(/\bNgeju\s*Ay\s+am\b/gi, 'Ngeju Ayam')
        .replace(/\bCIOL\s*&?\s*Y\b/gi, 'Cimol Ayam')
        .replace(/\bCIOL\s*AY\b/gi, 'Cimol Ayam')
        .replace(/\bCIHOL\s*BOJOT\b/gi, 'Cimol Bojot')
        .replace(/\bCIHOL\s*BEEF\b/gi, 'Cimol Beef')
        .replace(/\bPORST\s+BESAR\b/gi, 'Porsi Besar')
        .replace(/\bPORS1\s+BESAR\b/gi, 'Porsi Besar')
        .replace(/\bPORST\s+KeCTL\b/gi, 'Porsi Kecil')
        .replace(/\bPORSI\s+KECTL\b/gi, 'Porsi Kecil')
        .replace(/\bPORST\s+KECIL\b/gi, 'Porsi Kecil');

      // Khusus bundling Ngeju Ayam SMALL yang rusak jadi "aw 1 20.000"
      if (/^aw\s+1\s+20[.,]000$/i.test(line)) {
        line = 'Ngeju Ayam SMALL 20.000 1 20.000';
      }
    }

    outLines.push(line);
  }

  return outLines.join('\n');
}

/**
 * Parser struk utama yang memanggil baseParseReceiptFromText dengan pra-normalisasi blok kategori.
 * Memenuhi seluruh aturan: zero raw text deletion, category normalization, overlap deduplication,
 * larangan fallback ke mozza, filter non-menu, dan validasi silang data keuangan.
 */
export function parseReceiptFromText(text: string): ParsedReceiptTextResult {
  const normalized = normalizeCategoryBlocks(text);
  return baseParseReceiptFromText(normalized || text);
}
