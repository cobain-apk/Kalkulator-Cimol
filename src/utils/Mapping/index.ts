/**
 * Pintu Ekspor Terpadu Modul Mapping
 * Mengumpulkan seluruh utilitas pemetaan multi-potongan (2–4 lembar struk dalam satu foto)
 * maupun layar tablet/modal POS: koordinat & rotasi orientasi, klasifikasi peran tiap bagian,
 * perakitan teks, dan ringkasan UI.
 */

export {
  computeSafeOnlineStripCropBounds,
  mapRotatedStripCropToSource,
  remapBoxesFor270CW,
  rotateMask270CW,
  rotateMask90CW,
  shouldAutoSplitMultiReceiptStrips,
  type StripBox,
  type StripCropBounds,
} from './stripGeometryMapper';

export {
  assembleMappedStripSections,
  classifyStripSection,
  getStripRoleLabel,
  shouldRunFullSummaryRetryLoop,
  type AssembledStripSectionsResult,
  type MappedStripSegment,
  type StripSectionRole,
} from './stripSectionMapper';

export {
  buildMultiStripPlan,
  countTotalDetectedStrips,
  formatStripSlotLabel,
  inferExpectedRolesForStripCount,
  resolveReceiptSourceMapping,
  type MultiStripPlanSummary,
  type ReceiptSourceMapping,
  type ReceiptSourceType,
} from './multiStripPlan';

export {
  detectTabletSectionsFromText,
  formatTabletBannerSummary,
  formatTabletSlotLabel,
  isTabletAspectBox,
  mapTabletSettlementLayout,
  type TabletBannerSummary,
  type TabletMappedLayout,
} from './tabletScreenMapper';

export {
  classifyCanonicalLineRole,
  executeCoordinatedMultiStripTask,
  harmonizeSectionLinesAcrossStrips,
  preparePrecisionStripCanvas,
  resetPrecisionCoordinatorCache,
  type HarmonizedStripAssemblyResult,
  type PrecisionStripCanvasResult,
} from './ocrPrecisionCoordinator';

