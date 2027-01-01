/**
 * Index Pendukung OCR Offline Penjualan
 * Mengekspor seluruh utilitas pendukung pemindaian offline penjualan.
 * Aturan folder (lihat ./ATURAN.md): bebas menambah file sebanyak dibutuhkan,
 * syarat wajib ringan saat runtime, hemat memori/lancar di HP RAM kecil, 100% offline,
 * tanpa mengarang data, dan tidak menyentuh src/ocr/ (@LOCKED-MODULE).
 */
export * from './stripSegmentValidator';
export * from './ocrQualityEvaluator';
export * from './canvasMemoryBudget';
export * from './thermalTypoDictionary';
export * from './summaryBalanceGuard';
export * from './categoryAnchorHelper';
export * from './tabletScreenDetector';
export * from './modifierSectionParser';
export * from './singleFrameOcrGuard';
export * from './ocrOutputSanitizer';
export * from './menuItemDisplay';
export * from './categoryPriceGuard';
export * from './categoryStopController';
export * from './mozzaFragmentReconstructor';
export * from './stripTextArtifactCleaner';
export * from './modifierStripEvaluator';
export * from './modifierLineNormalizer';
export * from './receiptImagePolish';
