/**
 * Modul Mapping: Rencana Pemetaan & Ringkasan Multi-Potongan Struk
 * Mengoordinasikan routing foto yang terdeteksi memiliki 2, 3, atau 4 potongan struk
 * serta menyediakan format label status UI yang konsisten dan 100% offline.
 */

import {
  isPrintedThermalReceiptText,
  type TabletModalDetection,
} from '../PendukungOCRoffline/tabletScreenDetector';
import {
  shouldAutoSplitMultiReceiptStrips,
  type StripBox,
} from './stripGeometryMapper';
import {
  getStripRoleLabel,
  type StripSectionRole,
} from './stripSectionMapper';
import {
  detectTabletSectionsFromText,
  isTabletAspectBox,
  mapTabletSettlementLayout,
} from './tabletScreenMapper';

export interface MultiStripPlanSummary {
  isMultiStrip: boolean;
  stripCount: number;
  orientation: 'vertical' | 'horizontal';
  rotationDeg: 0 | 90 | 270;
  expectedRoles: StripSectionRole[];
  roleLabels: string[];
}

export type ReceiptSourceType = 'multi-strip' | 'tablet-modal' | 'single-receipt';

export interface ReceiptSourceMapping {
  sourceType: ReceiptSourceType;
  isMultiStrip: boolean;
  isTabletModal: boolean;
  stripCount: number;
  orientation: 'vertical' | 'horizontal';
  rotationDeg: 0 | 90 | 270;
  expectedRoles: StripSectionRole[];
  roleLabels: string[];
  tabletDetection: TabletModalDetection | null;
}

/**
 * Menentukan daftar peran bawaan berdasarkan jumlah potongan yang terdeteksi.
 * Untuk 3 potongan standar, urutan kiri->tengah->kanan dipetakan ke:
 * Menu & Item -> Bumbu & Modifier -> Ringkasan & Bayar.
 */
export function inferExpectedRolesForStripCount(stripCount: number): StripSectionRole[] {
  if (stripCount === 3) {
    return ['items', 'modifier', 'summary'];
  }
  if (stripCount === 2) {
    return ['items', 'summary'];
  }
  if (stripCount >= 4) {
    return Array.from({length: stripCount}, (_, idx) =>
      idx === 0 ? 'items' : idx === stripCount - 1 ? 'summary' : 'modifier',
    );
  }
  return ['items'];
}

/**
 * Membangun ringkasan rencana pemetaan multi-potongan dari kotak deteksi yang ada.
 */
export function buildMultiStripPlan(params: {
  boxes: readonly StripBox[];
  detWidth: number;
  paperRatio: number;
  orientation?: 'vertical' | 'horizontal';
  rotationDeg?: 0 | 90 | 270;
}): MultiStripPlanSummary {
  const {
    boxes,
    detWidth,
    paperRatio,
    orientation = 'vertical',
    rotationDeg = 0,
  } = params;
  const isMultiStrip = shouldAutoSplitMultiReceiptStrips(boxes, detWidth, paperRatio);
  const stripCount = isMultiStrip ? boxes.length : Math.max(1, boxes.length > 0 ? 1 : 0);
  const expectedRoles = inferExpectedRolesForStripCount(stripCount);

  return {
    isMultiStrip,
    stripCount,
    orientation,
    rotationDeg,
    expectedRoles,
    roleLabels: expectedRoles.map((role) => getStripRoleLabel(role)),
  };
}

/**
 * Menentukan jenis sumber foto secara terpadu antara:
 * - `'multi-strip'` (2–4 potongan kertas struk termal dalam 1 foto),
 * - `'tablet-modal'` (foto/tangkapan layar tablet POS seperti Pratinjau Settlement, tetap 1 frame utuh),
 * - `'single-receipt'` (1 lembar struk termal utuh).
 */
export function resolveReceiptSourceMapping(params: {
  boxes: readonly StripBox[];
  detWidth: number;
  detHeight: number;
  paperRatio: number;
  rawText?: string;
  orientation?: 'vertical' | 'horizontal';
  rotationDeg?: 0 | 90 | 270;
}): ReceiptSourceMapping {
  const {
    boxes,
    detWidth,
    detHeight,
    paperRatio,
    rawText = '',
    orientation = 'vertical',
    rotationDeg = 0,
  } = params;

  const stripPlan = buildMultiStripPlan({
    boxes,
    detWidth,
    paperRatio,
    orientation,
    rotationDeg,
  });

  if (stripPlan.isMultiStrip) {
    return {
      sourceType: 'multi-strip',
      isMultiStrip: true,
      isTabletModal: false,
      stripCount: stripPlan.stripCount,
      orientation: stripPlan.orientation,
      rotationDeg: stripPlan.rotationDeg,
      expectedRoles: stripPlan.expectedRoles,
      roleLabels: stripPlan.roleLabels,
      tabletDetection: null,
    };
  }

  const tabletLayout = rawText
    ? mapTabletSettlementLayout(rawText, {cleanChrome: false})
    : null;
  const hasTabletAspect =
    boxes.length === 1 && isTabletAspectBox(boxes[0], detWidth, detHeight);
  const looksPrintedThermal = rawText ? isPrintedThermalReceiptText(rawText) : false;

  if (tabletLayout?.isTabletModal || (hasTabletAspect && !looksPrintedThermal)) {
    const roles =
      tabletLayout && tabletLayout.detectedSections.length > 0
        ? tabletLayout.detectedSections
        : rawText
          ? detectTabletSectionsFromText(rawText)
          : (['items', 'modifier', 'summary'] as StripSectionRole[]);
    const finalRoles: StripSectionRole[] = roles.length > 0 ? roles : ['items'];

    return {
      sourceType: 'tablet-modal',
      isMultiStrip: false,
      isTabletModal: true,
      stripCount: 1,
      orientation,
      rotationDeg,
      expectedRoles: finalRoles,
      roleLabels: finalRoles.map((role) => getStripRoleLabel(role)),
      tabletDetection: tabletLayout?.detection ?? null,
    };
  }

  return {
    sourceType: 'single-receipt',
    isMultiStrip: false,
    isTabletModal: false,
    stripCount: stripPlan.stripCount,
    orientation: stripPlan.orientation,
    rotationDeg: stripPlan.rotationDeg,
    expectedRoles: stripPlan.expectedRoles,
    roleLabels: stripPlan.roleLabels,
    tabletDetection: null,
  };
}

/**
 * Menghitung total potongan terdeteksi dari daftar item foto yang sudah dipindai.
 */
export function countTotalDetectedStrips(
  items: ReadonlyArray<{
    status?: string;
    detectedStripCount?: number;
    stripPreviews?: readonly string[];
  }>,
): number {
  let total = 0;
  for (const item of items) {
    if (item.status !== 'done') continue;
    const count = item.detectedStripCount ?? item.stripPreviews?.length ?? 0;
    if (count > 0) total += count;
  }
  return total;
}

/**
 * Mengembalikan label potongan ke-i dengan peran default bila jumlah potongan diketahui (mis. 3 potongan).
 */
export function formatStripSlotLabel(index: number, totalStrips: number): string {
  const roles = inferExpectedRolesForStripCount(totalStrips);
  const role = roles[index];
  if (totalStrips >= 2 && role) {
    return `Potongan ${index + 1} · ${getStripRoleLabel(role)}`;
  }
  return `Potongan ${index + 1}`;
}

/**
 * Mengembalikan label kartu pratinjau untuk 1 lembar struk termal kertas utuh.
 */
export function formatSingleReceiptSlotLabel(
  photoIndex: number,
  totalPhotos: number,
): string {
  return totalPhotos > 1 ? `Struk Utuh ${photoIndex + 1}` : 'Struk Kertas (Utuh)';
}
