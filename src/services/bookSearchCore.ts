/* ============================================================================
   HOMURA · 当前书籍搜索核心
   ----------------------------------------------------------------------------
   搜索正文与定位使用同一套归一化结果：匹配仍在归一化文本上完成，同时保留
   每个归一化字符对应的原文范围，供片段显示、页面定位和 PDF 坐标映射使用。
   ========================================================================== */

export interface NormalizedSearchText {
  text: string;
  starts: Uint32Array;
  ends: Uint32Array;
}

export interface SearchRange {
  start: number;
  end: number;
}

export interface SearchTextUnit {
  id: number;
  kind: 'text' | 'pdf';
  chapterIndex?: number;
  pageIndex?: number;
  chapterTitle: string;
  text: string;
  normalized: NormalizedSearchText;
  compactText: string;
  pdfItems?: PdfSearchTextItem[];
}

export interface PdfSearchTextItem {
  textStart: number;
  textEnd: number;
  rect: SearchPdfRect;
  direction: 'ltr' | 'rtl';
}

/** PDF 坐标以页面宽高归一化，范围为 0..1。 */
export interface SearchPdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SearchSnippet {
  before: string;
  match: string;
  after: string;
}

export interface BookSearchHit {
  id: string;
  unitIndex: number;
  kind: 'text' | 'pdf';
  chapterIndex?: number;
  pageIndex?: number;
  chapterTitle: string;
  compactText: string;
  compactOffset: number;
  pageNumber?: number;
  snippet: SearchSnippet;
  pdfRects?: SearchPdfRect[];
}

export interface SearchTarget {
  bookId: string;
  revision: number;
  kind: 'text' | 'pdf';
  chapterIndex?: number;
  pageIndex?: number;
  compactText: string;
  compactOffset: number;
  /** 重排全文或 EPUB 多栏的偏移相对整章；普通单页片段则相对当前页。 */
  wholeChapter: boolean;
  requiresColumn?: boolean;
  pdfRects?: SearchPdfRect[];
}

const ZERO_WIDTH_RE = /^[\u200b-\u200d\u2060\ufeff]$/u;
const COMBINING_RE = /^\p{M}$/u;
const WHITESPACE_RE = /^\p{White_Space}$/u;

function nextCodePointEnd(text: string, index: number) {
  const code = text.codePointAt(index) || 0;
  return index + (code > 0xffff ? 2 : 1);
}

/**
 * 以字素近邻为最小兼容单位执行 NFKC 与小写转换，避免组合重音被拆开。
 * 输出码元逐项保留原文范围；空白只保留单个分隔空格，不保留首尾空白。
 */
export function normalizeSearchText(text: string): NormalizedSearchText {
  const source = String(text ?? '');
  let output = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpace: { start: number; end: number } | null = null;

  for (let index = 0; index < source.length;) {
    const clusterStart = index;
    index = nextCodePointEnd(source, index);
    while (index < source.length) {
      const nextEnd = nextCodePointEnd(source, index);
      const raw = source.slice(index, nextEnd);
      if (!COMBINING_RE.test(raw)) break;
      index = nextEnd;
    }
    const raw = source.slice(clusterStart, index);
    const rawCodePoint = raw.slice(0, nextCodePointEnd(raw, 0));
    if (ZERO_WIDTH_RE.test(rawCodePoint)) continue;

    if (WHITESPACE_RE.test(rawCodePoint)) {
      if (output.length > 0 && !pendingSpace) {
        pendingSpace = { start: clusterStart, end: index };
      }
      continue;
    }

    const normalized = raw.normalize('NFKC').toLowerCase();
    if (!normalized) continue;
    if (pendingSpace) {
      output += ' ';
      starts.push(pendingSpace.start);
      ends.push(pendingSpace.end);
      pendingSpace = null;
    }
    for (let offset = 0; offset < normalized.length; offset++) {
      output += normalized[offset];
      starts.push(clusterStart);
      ends.push(index);
    }
  }

  return { text: output, starts: Uint32Array.from(starts), ends: Uint32Array.from(ends) };
}

export function normalizeSearchQuery(query: string): string {
  return normalizeSearchText(query).text;
}

export function compactSearchText(normalized: string): string {
  return String(normalized ?? '').replace(/\s+/gu, '');
}

export function compactOffsetAt(normalized: string, offset: number): number {
  let compact = 0;
  const limit = Math.max(0, Math.min(normalized.length, offset));
  for (let index = 0; index < limit; index++) {
    if (normalized[index] !== ' ') compact++;
  }
  return compact;
}

/** 非重叠、从左到右返回所有连续字面命中。 */
export function* iterateSearchMatches(
  normalizedText: string,
  normalizedQuery: string
): Generator<SearchRange> {
  const haystack = String(normalizedText ?? '');
  const needle = String(normalizedQuery ?? '');
  if (!needle || !haystack || haystack.length < needle.length) return;
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    yield { start: found, end: found + needle.length };
    cursor = found + needle.length;
  }
}

export function findSearchMatches(
  normalizedText: string,
  normalizedQuery: string,
  limit = Number.POSITIVE_INFINITY
): SearchRange[] {
  const matches: SearchRange[] = [];
  if (limit <= 0) return matches;
  for (const match of iterateSearchMatches(normalizedText, normalizedQuery)) {
    matches.push(match);
    if (matches.length >= limit) break;
  }
  return matches;
}

export function originalRangeForMatch(
  normalized: NormalizedSearchText,
  match: SearchRange
): SearchRange | null {
  if (match.end <= match.start || !normalized.starts.length) return null;
  const start = normalized.starts[match.start];
  const end = normalized.ends[match.end - 1];
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

function displayFragment(text: string) {
  return text.replace(/[\s\u00a0\u3000]+/g, ' ');
}

export function buildSearchSnippet(
  text: string,
  normalized: NormalizedSearchText,
  match: SearchRange,
  contextLength = 42
): SearchSnippet {
  const original = originalRangeForMatch(normalized, match);
  if (!original) return { before: '', match: '', after: '' };
  const snippetStart = Math.max(0, original.start - contextLength);
  const snippetEnd = Math.min(text.length, original.end + contextLength);
  const before = displayFragment(text.slice(snippetStart, original.start));
  const matched = displayFragment(text.slice(original.start, original.end));
  const after = displayFragment(text.slice(original.end, snippetEnd));
  return {
    before: before.trimStart(),
    match: matched.trim(),
    after: after.trimEnd()
  };
}

/** 在紧凑文本中取离预期位置最近的命中；用于排版变化后的容错定位。 */
export function findCompactTargetPosition(
  compactHaystack: string,
  compactTarget: string,
  expectedOffset: number
): number {
  if (!compactTarget) return -1;
  const clampedExpected = Math.max(0, Math.min(compactHaystack.length, Math.floor(expectedOffset) || 0));
  if (compactHaystack.slice(clampedExpected, clampedExpected + compactTarget.length) === compactTarget) {
    return clampedExpected;
  }
  const found = compactHaystack.indexOf(compactTarget);
  if (found < 0) return -1;
  let best = found;
  let bestDistance = Math.abs(found - clampedExpected);
  let cursor = found + Math.max(1, compactTarget.length);
  while (cursor <= compactHaystack.length - compactTarget.length) {
    const next = compactHaystack.indexOf(compactTarget, cursor);
    if (next < 0) break;
    const distance = Math.abs(next - clampedExpected);
    if (distance < bestDistance) {
      best = next;
      bestDistance = distance;
    }
    cursor = next + Math.max(1, compactTarget.length);
  }
  return best;
}

export interface CompactPageRange {
  start: number;
  end: number;
}

export function locateCompactTargetAcrossPages(
  pages: string[],
  compactTarget: string,
  expectedOffset: number
): { pageIndex: number; localOffset: number; absoluteOffset: number } | null {
  const ranges: CompactPageRange[] = [];
  let compact = '';
  for (const page of pages) {
    const start = compact.length;
    compact += String(page ?? '');
    ranges.push({ start, end: compact.length });
  }
  const absoluteOffset = findCompactTargetPosition(compact, compactTarget, expectedOffset);
  if (absoluteOffset < 0) return null;
  for (let index = 0; index < ranges.length; index++) {
    const range = ranges[index];
    if (absoluteOffset >= range.start && absoluteOffset < range.end) {
      return {
        pageIndex: index,
        localOffset: absoluteOffset - range.start,
        absoluteOffset
      };
    }
  }
  const fallback = ranges.findIndex(range => range.end > range.start);
  return fallback >= 0
    ? {
        pageIndex: fallback,
        localOffset: 0,
        absoluteOffset: Math.min(absoluteOffset, compact.length - 1)
      }
    : null;
}

export function pdfRectsForMatch(unit: SearchTextUnit, match: SearchRange): SearchPdfRect[] {
  const original = originalRangeForMatch(unit.normalized, match);
  if (!original || !unit.pdfItems?.length) return [];
  const rects: SearchPdfRect[] = [];
  for (const item of unit.pdfItems) {
    const start = Math.max(original.start, item.textStart);
    const end = Math.min(original.end, item.textEnd);
    if (end <= start) continue;
    const length = Math.max(1, item.textEnd - item.textStart);
    const ratioStart = (start - item.textStart) / length;
    const ratioEnd = (end - item.textStart) / length;
    const piece = Math.max(0.004, item.rect.width * (ratioEnd - ratioStart));
    const x = item.direction === 'rtl'
      ? item.rect.x + item.rect.width * (1 - ratioEnd)
      : item.rect.x + item.rect.width * ratioStart;
    rects.push({
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, item.rect.y)),
      width: Math.max(0, Math.min(1 - x, piece)),
      height: Math.max(0, Math.min(1 - item.rect.y, item.rect.height))
    });
  }
  return rects;
}
