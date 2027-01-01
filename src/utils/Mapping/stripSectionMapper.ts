/**
 * Modul Mapping: Klasifikasi Peran & Perakitan Bagian Multi-Potongan Struk
 * Mengidentifikasi peran tiap potongan kertas (Menu & Item, Bumbu & Modifier, Summary Sales)
 * lalu merakitnya kembali ke urutan struk standar secara akurat dan 100% offline.
 */

export type StripSectionRole = 'items' | 'modifier' | 'summary';

export interface MappedStripSegment {
  index: number;
  section: StripSectionRole;
  text: string;
  conf: number;
  altTexts?: string[];
}

export interface AssembledStripSectionsResult {
  assembledText: string;
  averageConfidence: number;
  roleCounts: Record<StripSectionRole, number>;
}

const MODIFIER_STRIP_RX =
  /\b(?:bumbu\s*pors|level\s*pedas|top(?:p)?ing\s*untuk|daun\s*jeruk|bawang\s*putih|asin\s*pedas|jagung\s*bakar|barbeque)\b/i;

const SUMMARY_STRIP_RX =
  /\b(?:summary\s*sales|item\s*sales|g[rw][o0]ss\s*(?:sales|ses|shles|sat\s*cs)|d[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,2}|b[iu]{1,2}|bru)|[mh]ethod\s*of\s*payment|(?:qr|or|0r|gr)\s*bca|t[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0])|void\s*bill|(?:tota[l1\])!]|net)?\s*(?:oms[e3s][t!]|onset|wset)|total\s*settlement|ju[mn]lah\s*(?:uang|lang)|selis[it1]h\s*(?:uang|lang))\b/i;

const ITEMS_STRIP_RX =
  /\b(?:shift\s*report|category\s*:|cim[o0]l|report\s*no|sales\s*receipt)\b/i;

const STRONG_ITEMS_STRIP_RX = /\bcategory\s*:/i;

const STRONG_SUMMARY_STRIP_RX =
  /\b(?:item\s*sales|g[rw][o0]ss\s*(?:sales|ses|shles|sat\s*cs)|d[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,2}|b[iu]{1,2}|bru)|[mh]ethod\s*of\s*payment|(?:qr|gr|or|0r|@r)[\s_./-]*b[\s_./-]*ca|t[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0])|total\s+(?:om[sz]et|onset)|total\s+settlement)\b/i;

/**
 * Menentukan peran bagian teks dari satu potongan struk (`items`, `modifier`, atau `summary`),
 * dengan fallback posisi baku bila foto terdeteksi tepat 3 potongan (kiri -> tengah -> kanan).
 */
export function classifyStripSection(
  text: string,
  idx: number,
  total: number,
): StripSectionRole {
  const hasCategoryAnchor = STRONG_ITEMS_STRIP_RX.test(text);
  const hasStrongSummary = STRONG_SUMMARY_STRIP_RX.test(text);

  if (hasCategoryAnchor && !/\bmethod\s*of\s*payment\b/i.test(text)) {
    return 'items';
  }
  if (hasStrongSummary && !hasCategoryAnchor) {
    return 'summary';
  }
  if (MODIFIER_STRIP_RX.test(text)) {
    return 'modifier';
  }
  if (SUMMARY_STRIP_RX.test(text)) {
    return 'summary';
  }
  if (ITEMS_STRIP_RX.test(text)) {
    return 'items';
  }
  if (total === 3) {
    return idx === 0 ? 'items' : idx === 1 ? 'modifier' : 'summary';
  }
  return 'items';
}

const TABLET_MODAL_FAST_RX =
  /\b(?:pratinjau\s*sett[il1!]{1,2}ement|konf[il1]rmasi\s*sett[il1!]{1,2}ement|tutup\s*shift)\b/i;

/**
 * Menentukan apakah retry multi-pass khusus strip SUMMARY SALES (hingga 4-5 pass) layak dijalankan.
 * Untuk foto tunggal (`totalComponents === 1`) yang memuat dokumen utuh (item + ringkasan sekaligus)
 * atau modal tablet POS, loop retry penuh justru memicu timeout tanpa memperbaiki angka item.
 */
export function shouldRunFullSummaryRetryLoop(
  rawText: string,
  totalComponents: number,
): boolean {
  if (totalComponents >= 2) return true;
  const text = rawText ?? '';
  if (TABLET_MODAL_FAST_RX.test(text)) return false;
  const hasItems = ITEMS_STRIP_RX.test(text);
  const hasSummary = SUMMARY_STRIP_RX.test(text);
  if (hasItems && hasSummary) return false;
  return true;
}

/**
 * Mengembalikan label bahasa Indonesia yang ringkas dan ramah UI untuk peran potongan struk.
 */
export function getStripRoleLabel(role: StripSectionRole): string {
  switch (role) {
    case 'items':
      return 'Menu & Item';
    case 'modifier':
      return 'Bumbu & Modifier';
    case 'summary':
      return 'Ringkasan & Bayar';
  }
}

const MODIFIER_LINE_RX =
  /^(?:[-—*•~“”'"]\s*(?!(?:report\s*n[o0]|op\b|operator|kasir|sales\s*receipt|total\s*customer|first\s*login|start\b|end\b|category\s*:|shift\s*report|jl\.)\b)[A-Za-z]|(?:bumbu|top(?:p)?ing|level|daun|bawang|asin|jagung|barbeque|tidak\s*pakai|menu\s*[12]\s*:|lv\s*\d)\b)/i;

const SUMMARY_LINE_RX =
  /^(?:[-—*•!|.,~“”'"\s]*)(?:(?:---?\s*)?summary\s*sales(?:---?)?|item\s*sales|g[rw][o0]ss\s*(?:sales|ses|shles|sat\s*cs)|d[i1][sc]+[o0]u?n[ti]?\s*(?:b[il1]{1,2}|b[iu]{1,2}|bru)|(?:om[sz]et|onset|0nset|wset|net\s*om[sz]et)\b|[mw]ethod\s*of\s*payment|jenis\s*pemesanan|void\s*(?:bill|item)\b|cash\s*(?:in|out)\b|qr\s*bca|t[i1]k\s*[ti1]?[o0]k\s*(?:g[o0d@(\[]|60|c[o0])|gofood|dine\s*in|take\s*away|cash\b|tota[l1\])]\s*(?:settlement|om[sz]et|qty|cash|\d{1,3}[.,]\d{3})|jumlah\s*uang|selisih\s*uang)/i;

const ITEMS_HEADER_OR_MENU_RX =
  /^(?:[-—*•!|.,~“”'"\s]*)(?:category\s*:|(?:shift\s*report|sales\s*receipt|report\s*n[o0]|op\s*:|operator|kasir|first\s*login|start\s*:|end\s*:|total\s*customer|jl\.|cimol\b|mix\b|ngeju\b|double\b|air\s*mineral|bundling|paket\b))/i;

const HAS_MENU_PRICE_PATTERN =
  /\b\d{1,3}(?:\.\d{3})+\s+\d{1,3}\s+\d{1,3}(?:\.\d{3})+\b/;

const MODIFIER_MENU_ENTRY_RX =
  /(?:\bmenu\s*[12]\b|^[-—*•]\s*cimol\b.*\bporsi\s+(?:besar|kecil)\b)/i;

const WRAPPED_ITEM_TAIL_RX =
  /^(?:t\s+(?:ayam|beef|m[o0]zz?a?|mot+a)|a\s+(?:ayam|beef)|am|ef|eef|jot|ot|t|zz?a|za|a|ayam|beef|m[o0]zz?a?(?:rel+a)?|bojot|porsi\b|besar\b|kecil\b|kuah\b|keju\b|frozen\b|small\b|large\b)/i;

/**
 * Mengklasifikasikan satu baris teks ke seksi kanonikal yang tepat:
 * `items` (sebelum modifier), `modifier` (bumbu/level), atau `summary` (penjualan & pembayaran).
 */
export function classifyCanonicalLineRole(
  line: string,
  contextRole: StripSectionRole = 'items',
): StripSectionRole {
  const trimmed = line.trim();
  if (!trimmed) return contextRole;

  if (SUMMARY_LINE_RX.test(trimmed)) {
    return 'summary';
  }
  if (!HAS_MENU_PRICE_PATTERN.test(trimmed) && !/\d{1,3}[.,]\d{3}/.test(trimmed) && MODIFIER_MENU_ENTRY_RX.test(trimmed)) {
    return 'modifier';
  }
  if (ITEMS_HEADER_OR_MENU_RX.test(trimmed) || HAS_MENU_PRICE_PATTERN.test(trimmed)) {
    return 'items';
  }
  if (MODIFIER_LINE_RX.test(trimmed)) {
    return 'modifier';
  }
  return contextRole;
}

/**
 * Merakit hasil teks dari seluruh potongan terdeteksi ke urutan struk standar:
 * `items` -> `---MODIFIER---` -> `---SUMMARY SALES---`, dengan pemisahan seksi per baris
 * agar item menu di potongan tengah tidak tertelan ke dalam bagian modifier atau summary.
 */
export function assembleMappedStripSections(
  segments: readonly Pick<MappedStripSegment, 'section' | 'text' | 'conf'>[],
): AssembledStripSectionsResult {
  const orderedParts: string[] = [];
  const itemsPart: string[] = [];
  const modifierPart: string[] = [];
  const summaryPart: string[] = [];
  const roleCounts: Record<StripSectionRole, number> = {
    items: 0,
    modifier: 0,
    summary: 0,
  };

  let confSum = 0;
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    confSum += Number.isFinite(seg.conf) ? seg.conf : 0;
    roleCounts[seg.section] += 1;
    const rawText = (seg.text ?? '').trim();
    if (!rawText) continue;

    let activeRole = seg.section;
    let prevRole: StripSectionRole | null = null;
    const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const ln of lines) {
      if (/^---?\s*modifier\s*---?$/i.test(ln)) {
        activeRole = 'modifier';
        prevRole = 'modifier';
        continue;
      }
      if (/^---?\s*summary\s*sales\s*---?$/i.test(ln)) {
        activeRole = 'summary';
        prevRole = 'summary';
        continue;
      }

      let role = classifyCanonicalLineRole(ln, activeRole);
      if (
        prevRole === 'items' &&
        role === 'modifier' &&
        !/^[-—*•]/.test(ln) &&
        !/\d{1,3}(?:[.,]\d{3})+/.test(ln) &&
        WRAPPED_ITEM_TAIL_RX.test(ln.replace(/^[“”"'`~]+\s*/, ''))
      ) {
        role = 'items';
      }
      if (role === 'items') {
        itemsPart.push(ln);
      } else if (role === 'modifier') {
        modifierPart.push(ln);
      } else {
        summaryPart.push(ln);
      }
      prevRole = role;
    }
  }

  if (itemsPart.length > 0) orderedParts.push(itemsPart.join('\n'));
  if (modifierPart.length > 0) {
    orderedParts.push(`\n---MODIFIER---\n${modifierPart.join('\n')}`);
  }
  if (summaryPart.length > 0) {
    orderedParts.push(`\n---SUMMARY SALES---\n${summaryPart.join('\n')}`);
  }

  const averageConfidence =
    segments.length > 0 ? Math.round(confSum / segments.length) : 0;

  return {
    assembledText: orderedParts.join('\n').trim(),
    averageConfidence,
    roleCounts,
  };
}
