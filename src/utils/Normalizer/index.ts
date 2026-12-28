/**
 * Index Folder Normalizer
 * Pintu ekspor terpusat untuk seluruh modul normalisasi kata typo OCR (penjualan, bumbu/modifier,
 * header/pembayaran, nama item UI, dan Stock Opname) secara 100% offline dan bebas halusinasi.
 */
export * from './headerAndPaymentNormalizer';
export * from './menuNameNormalizer';
export * from './bumbuAndModifierNormalizer';
export * from './stockOpnameWordNormalizer';
export * from './textNormalizerPipeline';
export * from './appsScriptTypoRules';
export {fixTabletAndModifierTypos, applyTypoRules, type TypoRule} from '../PendukungOCRoffline/thermalTypoDictionary';
export {normalizeOfflineReceiptText} from '../offlineReceiptNormalizer';
