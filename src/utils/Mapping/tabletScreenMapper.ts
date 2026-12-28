/**
 * Modul Mapping: Pemetaan Layar Tablet & Modal POS ("Pratinjau Settlement")
 * Memastikan foto atau tangkapan layar tablet POS dikenali bagian-bagiannya
 * (Menu & Item, Bumbu & Modifier, Ringkasan & Bayar), tetap utuh 1 lembar tanpa
 * salah belah menjadi potongan termal, dan berjalan 100% offline.
 */

import {
  measureComponentAspect,
  TOUCHING_STRIP_MIN_ASPECT_RATIO,
  type CompBoxStats,
} from '../PendukungOCRoffline/stripSegmentValidator';
import {
  detectTabletSettlementModal,
  stripTabletModalChromeNoise,
  type TabletModalDetection,
} from '../PendukungOCRoffline/tabletScreenDetector';
import type {StripBox} from './stripGeometryMapper';
import {getStripRoleLabel, type StripSectionRole} from './stripSectionMapper';

export interface TabletMappedLayout {
  isTabletModal: boolean;
  shouldSplitStrips: false;
  layoutKind: 'tablet-modal' | 'single-receipt';
  detection: TabletModalDetection;
  detectedSections: StripSectionRole[];
  sectionLabels: string[];
  cleanText: string;
}

export interface TabletBannerSummary {
  isTablet: boolean;
  title: string;
  sectionBadges: string[];
}

const TABLET_ITEMS_SECTION_RX =
  /(?:\bcategory\s*:|\bsales\s+receipt\b|\bcim[o0]l\b|\bbundl\w*\b|\bngeju\b|\b\d{1,3}(?:\.\d{3})+\s+\d{1,3}\s+\d{1,3}(?:\.\d{3})+\b)/i;

const TABLET_MODIFIER_SECTION_RX =
  /(?:---\s*modifier\s*---|\bbumbu\s*pors|\btop(?:p)?ing\s*untuk|\blevel\s*pedas|\bdaun\s*jeruk|\bbawang\s*putih|\basin\s*pedas|\bjagung\s*bakar|\bbarbeque|\btidak\s*pakai\b)/i;

const TABLET_SUMMARY_SECTION_RX =
  /(?:---\s*summary\s*sales\s*---|\bsummary\s*sales\b|\bitem\s*sales\b|\bg[rw][o0]ss\s*(?:sales|ses|shles)\b|\b[mh]ethod\s*of\s*payment\b|\btotal\s*settlement\b|\bjumlah\s+uang\s+tuna|\bselisih\s+uang\s+tuna|\btota[l1\)]\s*oms[e3s][t!]\b)/i;

function toCompStats(
  box: Pick<StripBox, 'x0' | 'y0' | 'x1' | 'y1'> | CompBoxStats,
): CompBoxStats {
  if ('minX' in box) return box;
  return {
    minX: box.x0,
    maxX: box.x1,
    minY: box.y0,
    maxY: box.y1,
  };
}

/**
 * Menilai apakah kotak area putih/terang pada foto berproporsi lebar khas layar tablet /
 * modal dialog POS (bukan gulungan kertas struk termal yang tinggi-sempit >= 1.45).
 */
export function isTabletAspectBox(
  box: Pick<StripBox, 'x0' | 'y0' | 'x1' | 'y1'> | CompBoxStats,
  fullW: number,
  fullH: number,
): boolean {
  if (fullW <= 0 || fullH <= 0) return false;
  const {cw, ch, aspectRatio} = measureComponentAspect(toCompStats(box));
  return (
    cw >= fullW * 0.4 &&
    ch >= fullH * 0.35 &&
    aspectRatio < TOUCHING_STRIP_MIN_ASPECT_RATIO
  );
}

/**
 * Mengidentifikasi bagian struk apa saja yang tampak di layar tablet POS
 * (satu layar bisa memuat 1 bagian hasil scroll atau gabungan 3 bagian sekaligus).
 */
export function detectTabletSectionsFromText(rawText: string): StripSectionRole[] {
  const text = rawText ?? '';
  const sections: StripSectionRole[] = [];
  if (TABLET_ITEMS_SECTION_RX.test(text)) sections.push('items');
  if (TABLET_MODIFIER_SECTION_RX.test(text)) sections.push('modifier');
  if (TABLET_SUMMARY_SECTION_RX.test(text)) sections.push('summary');

  if (sections.length === 0 && detectTabletSettlementModal(text).isTabletModal) {
    return ['items'];
  }
  return sections;
}

/**
 * Memetakan hasil OCR layar tablet / modal POS ("Pratinjau Settlement"),
 * memastikan tidak dipotong menjadi strip, menandai bagian yang terdeteksi,
 * serta membersihkan derau chrome/tombol UI bila diminta.
 */
export function mapTabletSettlementLayout(
  rawText: string,
  options: {cleanChrome?: boolean} = {},
): TabletMappedLayout {
  const {cleanChrome = true} = options;
  const text = rawText ?? '';
  const detection = detectTabletSettlementModal(text);
  const detectedSections = detectTabletSectionsFromText(text);
  const cleanText =
    cleanChrome && detection.isTabletModal
      ? stripTabletModalChromeNoise(text)
      : text;

  return {
    isTabletModal: detection.isTabletModal,
    shouldSplitStrips: false,
    layoutKind: detection.isTabletModal ? 'tablet-modal' : 'single-receipt',
    detection,
    detectedSections,
    sectionLabels: detectedSections.map((role) => getStripRoleLabel(role)),
    cleanText,
  };
}

/**
 * Menyusun ringkasan status UI pratinjau agar jelas membedakan foto multi-potongan struk
 * kertas dengan foto layar tablet POS yang tetap dijaga utuh tanpa dibelah.
 */
export function formatTabletBannerSummary(
  rawText: string,
  totalDetectedStrips: number,
  items: ReadonlyArray<{
    detectedStripCount?: number;
    stripPreviews?: readonly string[];
  }> = [],
): TabletBannerSummary {
  const hasMultiStripPhoto = items.some(
    (item) => (item.stripPreviews?.length ?? item.detectedStripCount ?? 0) >= 2,
  );
  const layout = mapTabletSettlementLayout(rawText, {cleanChrome: false});

  if (!hasMultiStripPhoto && layout.isTabletModal) {
    const frameCount = items.length > 0 ? items.length : Math.max(1, totalDetectedStrips);
    return {
      isTablet: true,
      title:
        frameCount > 1
          ? `Terdeteksi layar tablet POS (${frameCount} tangkapan layar utuh) · Full Offline`
          : 'Terdeteksi layar tablet POS (utuh 1 lembar) · Full Offline',
      sectionBadges: layout.sectionLabels,
    };
  }

  return {
    isTablet: false,
    title: `Terdeteksi ${totalDetectedStrips} potongan kertas struk · Full Offline`,
    sectionBadges: [],
  };
}

/**
 * Mengembalikan label kartu pratinjau yang sesuai untuk foto layar tablet POS.
 */
export function formatTabletSlotLabel(
  photoIndex: number,
  totalPhotos: number,
  sectionLabels?: readonly string[],
): string {
  const base = totalPhotos > 1 ? `Layar Tablet ${photoIndex + 1}` : 'Layar Tablet (Utuh)';
  if (sectionLabels && sectionLabels.length === 1) {
    return `${base} · ${sectionLabels[0]}`;
  }
  return base;
}
