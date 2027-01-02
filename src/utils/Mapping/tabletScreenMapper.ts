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
  mode: 'tablet' | 'strips' | 'mixed';
  tabletCount: number;
  stripCount: number;
  title: string;
  sectionBadges: string[];
}

export type PreviewCropKind = 'tablet' | 'strip';

/**
 * Menilai jenis visual potongan pada preview/modal crop berdasarkan rasio lebar:tinggi
 * area terpilih (potongan struk termal cenderung tinggi-sempit >= 1.45, sedangkan layar
 * tablet / modal POS lebih lebar < 1.45).
 */
export function classifyCropPreviewKind(
  cropWidthPx: number,
  cropHeightPx: number,
): PreviewCropKind {
  if (cropWidthPx <= 0 || cropHeightPx <= 0) return 'strip';
  return cropHeightPx / cropWidthPx < TOUCHING_STRIP_MIN_ASPECT_RATIO
    ? 'tablet'
    : 'strip';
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

export interface TabletBannerItemMeta {
  detectedStripCount?: number;
  stripPreviews?: readonly string[];
  sourceType?: 'multi-strip' | 'tablet-modal' | 'single-receipt';
  isTabletModal?: boolean;
  detectedSectionLabels?: readonly string[];
}

/**
 * Menyusun ringkasan status UI pratinjau agar jelas membedakan:
 * - foto layar tablet POS (utuh tanpa dibelah),
 * - foto potongan kertas struk (1 lembar atau multi-strip),
 * - maupun gabungan keduanya dalam satu sesi upload.
 */
export function formatTabletBannerSummary(
  rawText: string,
  totalDetectedStrips: number,
  items: ReadonlyArray<TabletBannerItemMeta> = [],
): TabletBannerSummary {
  const hasExplicitSourceMeta = items.some(
    (item) => item.sourceType !== undefined || item.isTabletModal !== undefined,
  );
  const layout = mapTabletSettlementLayout(rawText, {cleanChrome: false});

  if (hasExplicitSourceMeta) {
    let tabletCount = 0;
    let stripCount = 0;
    const sectionSet = new Set<string>();
    for (const item of items) {
      const previewCount = item.stripPreviews?.length ?? item.detectedStripCount ?? 0;
      const itemIsTablet =
        item.sourceType === 'tablet-modal' ||
        (item.sourceType === undefined && Boolean(item.isTabletModal));
      if (itemIsTablet) {
        tabletCount += 1;
        for (const label of item.detectedSectionLabels ?? []) {
          if (label) sectionSet.add(label);
        }
      } else {
        stripCount += Math.max(1, previewCount);
      }
    }

    if (tabletCount > 0 && stripCount > 0) {
      return {
        isTablet: false,
        mode: 'mixed',
        tabletCount,
        stripCount,
        title: `Terdeteksi ${tabletCount} layar tablet & ${stripCount} potongan struk · Full Offline`,
        sectionBadges: Array.from(sectionSet),
      };
    }

    if (tabletCount > 0) {
      const sectionBadges =
        sectionSet.size > 0 ? Array.from(sectionSet) : layout.sectionLabels;
      return {
        isTablet: true,
        mode: 'tablet',
        tabletCount,
        stripCount: 0,
        title:
          tabletCount > 1
            ? `Terdeteksi layar tablet POS (${tabletCount} tangkapan layar utuh) · Full Offline`
            : 'Terdeteksi layar tablet POS (utuh 1 lembar) · Full Offline',
        sectionBadges,
      };
    }

    return {
      isTablet: false,
      mode: 'strips',
      tabletCount: 0,
      stripCount: stripCount || totalDetectedStrips,
      title: `Terdeteksi ${stripCount || totalDetectedStrips} potongan kertas struk · Full Offline`,
      sectionBadges: [],
    };
  }

  const hasMultiStripPhoto = items.some(
    (item) => (item.stripPreviews?.length ?? item.detectedStripCount ?? 0) >= 2,
  );

  if (!hasMultiStripPhoto && layout.isTabletModal) {
    const frameCount = items.length > 0 ? items.length : Math.max(1, totalDetectedStrips);
    return {
      isTablet: true,
      mode: 'tablet',
      tabletCount: frameCount,
      stripCount: 0,
      title:
        frameCount > 1
          ? `Terdeteksi layar tablet POS (${frameCount} tangkapan layar utuh) · Full Offline`
          : 'Terdeteksi layar tablet POS (utuh 1 lembar) · Full Offline',
      sectionBadges: layout.sectionLabels,
    };
  }

  return {
    isTablet: false,
    mode: 'strips',
    tabletCount: 0,
    stripCount: totalDetectedStrips,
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

const PREVIEW_CATEGORY_PATTERNS: Array<{label: string; re: RegExp}> = [
  {label: 'Bundling', re: /\b(?:category\s*:\s*bundl\w*|double\s+n(?:geju|g[e3]j)|\bngeju\s+(?:ayam|beef))\b/i},
  {label: 'Cimol Ayam', re: /\b(?:category\s*:\s*cim[o0]l\s*ayam|cim[o0]l\s+ay(?:am)?\b)/i},
  {label: 'Cimol Bojot', re: /\b(?:category\s*:\s*cim[o0]l\s*boj[o0]t|cim[o0]l\s+bo(?:jot)?\b)/i},
  {label: 'Cimol Kuah', re: /\b(?:category\s*:\s*cim[o0]l\s*kuah|kuah\s+kej(?:u)?|kuah\s+(?:pedas|kaldu))\b/i},
  {label: 'Cimol Mix', re: /\b(?:category\s*:\s*cim[o0]l\s*mix|mix\s+(?:boj[o0]|m[o0]zz|ayam))\b/i},
  {label: 'Cimol Mozza', re: /\b(?:category\s*:\s*cim[o0]l\s*(?:mozza|mozz|moz)|cim[o0]l\s+mo(?:zza|z)?\s+(?:22|11|porsi)|zza\s+porsi)\b/i},
];

/**
 * Mengekstrak daftar kategori menu yang terbaca di teks struk/tablet untuk ditampilkan
 * di ringkasan detail preview potongan kanvas.
 */
export function extractReceiptPreviewCategories(rawText: string): string[] {
  const text = rawText ?? '';
  if (!text.trim()) return [];
  const found: string[] = [];
  for (const pat of PREVIEW_CATEGORY_PATTERNS) {
    if (pat.re.test(text)) {
      found.push(pat.label);
    }
  }
  return found;
}

/**
 * Mengekstrak nomor laporan (ReportNo) singkat jika terbaca di teks struk.
 */
export function extractReceiptReportNo(rawText: string): string | null {
  const match = /\breport\s*n[o0]\s*[:=-]?\s*(\d{2}\s*-\s*\d{3,5})/i.exec(rawText ?? '');
  if (!match) return null;
  return match[1].replace(/\s+/g, '');
}

/**
 * Menyusun penjelasan singkat mengapa kanvas mengklasifikasikan foto sebagai
 * layar tablet POS, multi-potongan struk, atau struk kertas utuh.
 */
export function describeReceiptSourceReason(params: {
  sourceType: 'multi-strip' | 'tablet-modal' | 'single-receipt';
  stripCount: number;
  boxAspectRatio: number;
  matchedSignals?: readonly string[];
  deskMarginTrimmed?: boolean;
  isPrintedThermal?: boolean;
}): string {
  const {
    sourceType,
    stripCount,
    boxAspectRatio,
    matchedSignals = [],
    deskMarginTrimmed = false,
    isPrintedThermal = false,
  } = params;
  const ratioLabel = boxAspectRatio > 0 ? `1:${boxAspectRatio.toFixed(1)}` : '';

  if (sourceType === 'multi-strip') {
    return `${stripCount} lembar kertas struk terpisah terdeteksi di kanvas`;
  }
  if (sourceType === 'tablet-modal') {
    if (matchedSignals.length > 0) {
      return `Tanda modal POS (${matchedSignals.slice(0, 2).join(', ')})`;
    }
    return ratioLabel
      ? `Bidang layar lebar khas tablet (rasio ${ratioLabel})`
      : 'Bidang layar lebar khas tablet POS';
  }
  if (deskMarginTrimmed) {
    return ratioLabel
      ? `Struk vertikal terisolasi dari meja (rasio ${ratioLabel})`
      : 'Struk kertas vertikal terisolasi dari latar meja';
  }
  if (isPrintedThermal) {
    return 'Ciri struk cetak termal (ReportNo / Shift Report)';
  }
  return ratioLabel
    ? `1 lembar struk kertas utuh (rasio ${ratioLabel})`
    : '1 lembar struk kertas utuh';
}
