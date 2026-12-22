import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateSaveToHistoryRisks,
  shouldConfirmOcrOverwrite,
} from '../src/utils/sessionSafetyGuards';

const formatRp = (val: number) => `Rp ${val.toLocaleString('id-ID')}`;

test('shouldConfirmOcrOverwrite: hanya meminta konfirmasi saat data aktif berisiko tertimpa', () => {
  // Sesi kosong -> langsung terapkan
  assert.deepEqual(
    shouldConfirmOcrOverwrite(
      {hasExistingSales: false, hasExistingStock: false, hasExistingOcrText: false},
      {hasIncomingSales: true, reportNo: '26-0285'},
    ),
    {needsConfirm: false, overwritesStock: false, reasons: []},
  );

  // Reset eksplisit -> langsung terapkan
  assert.equal(
    shouldConfirmOcrOverwrite(
      {hasExistingSales: true, hasExistingStock: true, hasExistingOcrText: true, reportNo: '26-0285'},
      {allowResetOnEmpty: true, hasIncomingSales: false},
    ).needsConfirm,
    false,
  );

  // Struk yang sama (re-sync) tanpa blok SO -> tidak mengganggu
  assert.equal(
    shouldConfirmOcrOverwrite(
      {
        hasExistingSales: true,
        hasExistingStock: true,
        hasExistingOcrText: true,
        reportNo: '26-0285',
        receiptDate: '2026-12-22',
        outletName: 'Cimol Bojot AA - Cimahpar',
      },
      {
        hasIncomingSales: true,
        hasSoData: false,
        reportNo: '26-0285',
        receiptDate: '2026-12-22',
        outletName: 'Cimol Bojot AA - Cimahpar',
      },
    ).needsConfirm,
    false,
  );

  // Salah struk (nomor laporan berbeda) -> wajib konfirmasi
  const diffReport = shouldConfirmOcrOverwrite(
    {
      hasExistingSales: true,
      hasExistingStock: true,
      hasExistingOcrText: true,
      reportNo: '26-0285',
      receiptDate: '2026-12-22',
    },
    {
      hasIncomingSales: true,
      reportNo: '26-0282',
      receiptDate: '2026-12-19',
    },
  );
  assert.equal(diffReport.needsConfirm, true);
  assert.equal(diffReport.overwritesStock, false);
  assert.ok(diffReport.reasons.some((r) => r.includes('26-0285') && r.includes('26-0282')));
  assert.ok(diffReport.reasons.some((r) => r.includes('Tanggal struk berbeda')));

  // Blok Stock Opname menimpa stok yang sudah ada -> wajib konfirmasi & tandai overwritesStock
  const soOverwrite = shouldConfirmOcrOverwrite(
    {
      hasExistingSales: false,
      hasExistingStock: true,
      hasExistingOcrText: false,
    },
    {
      hasIncomingSales: true,
      hasSoData: true,
    },
  );
  assert.equal(soOverwrite.needsConfirm, true);
  assert.equal(soOverwrite.overwritesStock, true);

  // Penjualan manual tanpa teks OCR -> wajib konfirmasi
  const manualOverwrite = shouldConfirmOcrOverwrite(
    {
      hasExistingSales: true,
      hasExistingStock: false,
      hasExistingOcrText: false,
    },
    {
      hasIncomingSales: true,
    },
  );
  assert.equal(manualOverwrite.needsConfirm, true);
});

test('evaluateSaveToHistoryRisks: deteksi selisih & duplikat sebelum masuk Riwayat', () => {
  const existing = [
    {
      id: 'rec-1',
      reportNo: '26-0285',
      soDate: '2026-12-22',
      outletName: 'Cimol Bojot AA - Cimahpar',
      totalOmset: 769500,
    },
  ];

  // Data bersih & bukan duplikat -> 0 peringatan
  const clean = evaluateSaveToHistoryRisks({
    existingRecords: existing,
    reportNo: '26-0286',
    soDate: '2026-12-23',
    outletName: 'Cimol Bojot AA - Cimahpar',
    totalOmset: 500000,
    qtyMismatch: false,
    inputPortions: 40,
    receiptQty: 40,
    itemSalesMismatch: false,
    itemSalesDelta: 0,
    paymentMatch: true,
    paymentDelta: 0,
    internalStockDiff: 0,
    bagManualMismatch: false,
    effectivePaperBagUsed: 36,
    paperBagAuto: 36,
    formatRupiahFn: formatRp,
  });
  assert.equal(clean.warnings.length, 0);
  assert.equal(clean.hasMismatch, false);
  assert.equal(clean.hasDuplicate, false);

  // Selisih lengkap + duplikat nomor laporan
  const risky = evaluateSaveToHistoryRisks({
    existingRecords: existing,
    reportNo: '26-0285',
    soDate: '2026-12-22',
    outletName: 'Cimol Bojot AA - Cimahpar',
    totalOmset: 769500,
    qtyMismatch: true,
    inputPortions: 53,
    receiptQty: 54,
    itemSalesMismatch: true,
    itemSalesDelta: 15000,
    paymentMatch: false,
    paymentDelta: 5000,
    internalStockDiff: -1,
    bagManualMismatch: true,
    effectivePaperBagUsed: 47,
    paperBagAuto: 48,
    formatRupiahFn: formatRp,
  });
  assert.equal(risky.hasMismatch, true);
  assert.equal(risky.hasDuplicate, true);
  assert.equal(risky.warnings.length, 6);

  // Duplikat berdasarkan tanggal + outlet + omset (walau reportNo kosong)
  const dupSession = evaluateSaveToHistoryRisks({
    existingRecords: existing,
    reportNo: '',
    soDate: '2026-12-22',
    outletName: 'cimol bojot aa - cimahpar',
    totalOmset: 769500,
    qtyMismatch: false,
    inputPortions: 54,
    receiptQty: 54,
    itemSalesMismatch: false,
    itemSalesDelta: 0,
    paymentMatch: true,
    paymentDelta: 0,
    internalStockDiff: 0,
    bagManualMismatch: false,
    effectivePaperBagUsed: 48,
    paperBagAuto: 48,
    formatRupiahFn: formatRp,
  });
  assert.equal(dupSession.hasDuplicate, true);
  assert.equal(dupSession.hasMismatch, false);
});

test('App.tsx memasang Undo OCR dan modal konfirmasi tanpa window.confirm/alert', () => {
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes('Batalkan OCR'));
  assert.ok(appSrc.includes('handleUndoLastOcr'));
  assert.ok(appSrc.includes('pendingOcrSync'));
  assert.ok(appSrc.includes('pendingSaveConfirm'));
  assert.ok(!/window\.(alert|confirm)\s*\(/.test(appSrc));
});
