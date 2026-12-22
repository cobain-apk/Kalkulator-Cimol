import type {CalculationRecord} from '../types/cimol';

export interface OcrOverwriteCheckCurrent {
  hasExistingSales: boolean;
  hasExistingStock: boolean;
  hasExistingOcrText: boolean;
  reportNo?: string;
  receiptDate?: string | null;
  outletName?: string;
}

export interface OcrOverwriteCheckIncoming {
  allowResetOnEmpty?: boolean;
  hasSoData?: boolean;
  hasIncomingSales: boolean;
  reportNo?: string | null;
  receiptDate?: string | null;
  outletName?: string | null;
}

export interface OcrOverwriteCheckResult {
  needsConfirm: boolean;
  overwritesStock: boolean;
  reasons: string[];
}

function normalizeLabel(value?: string | null): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeReportNo(value?: string | null): string {
  return (value ?? '').trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Menentukan apakah sinkronisasi hasil OCR perlu meminta konfirmasi terlebih dahulu
 * agar sesi yang sudah berisi data penjualan atau stok tidak tertimpa tanpa sengaja.
 */
export function shouldConfirmOcrOverwrite(
  current: OcrOverwriteCheckCurrent,
  incoming: OcrOverwriteCheckIncoming,
): OcrOverwriteCheckResult {
  if (incoming.allowResetOnEmpty) {
    return {needsConfirm: false, overwritesStock: false, reasons: []};
  }
  if (!current.hasExistingSales && !current.hasExistingStock) {
    return {needsConfirm: false, overwritesStock: false, reasons: []};
  }

  const reasons: string[] = [];
  let overwritesStock = false;

  if (incoming.hasSoData && current.hasExistingStock) {
    overwritesStock = true;
    reasons.push(
      'Blok Stock Opname terdeteksi: Stok Lama, Stok Fisik, dan kemasan sesi saat ini akan ikut diperbarui.',
    );
  }

  if (current.hasExistingSales && incoming.hasIncomingSales) {
    const prevReportNo = normalizeReportNo(current.reportNo);
    const nextReportNo = normalizeReportNo(incoming.reportNo);
    const prevDate = (current.receiptDate ?? '').trim();
    const nextDate = (incoming.receiptDate ?? '').trim();
    const prevOutlet = normalizeLabel(current.outletName);
    const nextOutlet = normalizeLabel(incoming.outletName);

    if (prevReportNo && nextReportNo && prevReportNo !== nextReportNo) {
      reasons.push(
        `No. laporan berbeda (sesi aktif ${current.reportNo?.trim()} vs struk baru ${incoming.reportNo?.trim()}).`,
      );
    }
    if (prevDate && nextDate && prevDate !== nextDate) {
      reasons.push(`Tanggal struk berbeda (sesi aktif ${prevDate} vs struk baru ${nextDate}).`);
    }
    if (prevOutlet && nextOutlet && prevOutlet !== nextOutlet) {
      reasons.push(
        `Outlet berbeda (sesi aktif ${current.outletName?.trim()} vs struk baru ${incoming.outletName?.trim()}).`,
      );
    }
    if (!current.hasExistingOcrText) {
      reasons.push(
        'Data penjualan manual yang sedang terisi akan ditimpa oleh hasil scan OCR baru.',
      );
    }
  }

  return {
    needsConfirm: reasons.length > 0,
    overwritesStock,
    reasons,
  };
}

export interface SaveToHistoryRiskParams {
  existingRecords: Array<Pick<CalculationRecord, 'id' | 'reportNo' | 'soDate' | 'outletName' | 'totalOmset'>>;
  reportNo?: string;
  soDate?: string;
  outletName?: string;
  totalOmset: number;
  qtyMismatch: boolean;
  inputPortions: number;
  receiptQty: number | null;
  itemSalesMismatch: boolean;
  itemSalesDelta: number;
  paymentMatch: boolean | null;
  paymentDelta: number;
  internalStockDiff: number;
  bagManualMismatch: boolean;
  effectivePaperBagUsed: number;
  paperBagAuto: number;
  formatRupiahFn: (val: number) => string;
}

export interface SaveToHistoryRiskResult {
  warnings: string[];
  hasMismatch: boolean;
  hasDuplicate: boolean;
}

/**
 * Mengecek potensi selisih angka/stok dan duplikasi entri sebelum data disimpan ke Riwayat.
 */
export function evaluateSaveToHistoryRisks(
  params: SaveToHistoryRiskParams,
): SaveToHistoryRiskResult {
  const warnings: string[] = [];
  let hasMismatch = false;
  let hasDuplicate = false;

  if (params.qtyMismatch && params.receiptQty !== null) {
    hasMismatch = true;
    warnings.push(
      `Selisih qty porsi vs struk (input ${params.inputPortions} vs struk ${params.receiptQty} porsi).`,
    );
  }
  if (params.itemSalesMismatch && params.itemSalesDelta > 0) {
    hasMismatch = true;
    warnings.push(
      `Selisih subtotal kategori vs ITEM SALES struk sebesar ${params.formatRupiahFn(params.itemSalesDelta)}.`,
    );
  }
  if (params.paymentMatch === false) {
    hasMismatch = true;
    const deltaLabel =
      params.paymentDelta > 0 ? ` sebesar ${params.formatRupiahFn(params.paymentDelta)}` : '';
    warnings.push(`Total pembayaran tidak cocok dengan OMSET${deltaLabel}.`);
  }
  if (params.internalStockDiff !== 0) {
    hasMismatch = true;
    warnings.push(
      `Selisih internal stok kategori vs total Pakai (${params.internalStockDiff > 0 ? '+' : ''}${params.internalStockDiff} stok).`,
    );
  }
  if (params.bagManualMismatch) {
    hasMismatch = true;
    warnings.push(
      `Paper Bag manual (${params.effectivePaperBagUsed}) berbeda dari hitungan otomatis (${params.paperBagAuto}).`,
    );
  }

  const normReportNo = normalizeReportNo(params.reportNo);
  const normDate = (params.soDate ?? '').trim();
  const normOutlet = normalizeLabel(params.outletName);

  const dupByReport =
    normReportNo && normDate
      ? params.existingRecords.find(
          (r) =>
            normalizeReportNo(r.reportNo) === normReportNo &&
            (r.soDate ?? '').trim() === normDate,
        )
      : undefined;

  if (dupByReport) {
    hasDuplicate = true;
    warnings.push(
      `No. laporan ${params.reportNo?.trim()} pada tanggal ${normDate} sudah ada di Riwayat.`,
    );
  } else if (normDate && normOutlet && params.totalOmset > 0) {
    const dupBySession = params.existingRecords.find(
      (r) =>
        (r.soDate ?? '').trim() === normDate &&
        normalizeLabel(r.outletName) === normOutlet &&
        Math.round(r.totalOmset ?? 0) === Math.round(params.totalOmset),
    );
    if (dupBySession) {
      hasDuplicate = true;
      warnings.push(
        `Entri tanggal ${normDate}, outlet ${params.outletName?.trim()}, dengan omset ${params.formatRupiahFn(params.totalOmset)} sudah ada di Riwayat.`,
      );
    }
  }

  return {warnings, hasMismatch, hasDuplicate};
}
