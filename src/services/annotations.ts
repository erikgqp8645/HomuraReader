/* ============================================================================
   HOMURA · 重排文字书批注
   ----------------------------------------------------------------------------
   批注只保存在本机。锚点记录章节、规范化后的紧凑文本及前后文，不记录死页码；
   字号、留白与分页变化后由同一套 DOM 文本定位重新计算叠加框。
   ========================================================================== */

import { findCompactTargetPosition, normalizeSearchText } from './bookSearchCore.ts';
import { resolveTextSearchMatchInRoot } from './bookSearchHighlight.ts';
import type { Book, ReaderPage } from '../types.ts';

export type AnnotationStyle = 'yellow' | 'green' | 'blue' | 'pink' | 'underline' | 'note';

export interface AnnotationAnchor {
  chapterIndex: number;
  compactText: string;
  compactOffset: number;
  prefix: string;
  suffix: string;
  pageNumberHint?: number;
}

export interface BookAnnotation {
  id: string;
  bookId: string;
  chapterIndex: number;
  style: AnnotationStyle;
  quote: string;
  note: string;
  anchor: AnnotationAnchor;
  createdAt: number;
  updatedAt: number;
}

export interface AnnotationOverlayBox {
  id: string;
  style: AnnotationStyle;
  left: number;
  top: number;
  width: number;
  height: number;
  hasNote: boolean;
}

export interface VerticalAnnotationNotePlacement {
  left: number;
  top: number;
  fontSize: number;
  maxHeight: number;
}

const ANNOTATIONS_STORAGE_KEY = 'homura_annotations_v1';
const ANNOTATION_STYLES: AnnotationStyle[] = ['yellow', 'green', 'blue', 'pink', 'underline', 'note'];
const MAX_QUOTE_CHARS = 4000;
const CONTEXT_CHARS = 18;
let memoryFallback: Record<string, BookAnnotation[]> | null = null;
const chapterCompactCache = new WeakMap<object, { source: string; compact: string }>();
const rootCompactCache = new WeakMap<Node, { source: string; compact: string }>();

function readStorageMap(): Record<string, BookAnnotation[]> {
  if (memoryFallback) return { ...memoryFallback };
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(ANNOTATIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const normalized: Record<string, BookAnnotation[]> = {};
    for (const [bookId, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      const valid = list.filter((item): item is BookAnnotation => (
        !!item
        && typeof item === 'object'
        && typeof item.id === 'string'
        && item.bookId === bookId
        && Number.isInteger(item.chapterIndex)
        && item.chapterIndex >= 0
        && ANNOTATION_STYLES.includes(item.style)
        && typeof item.quote === 'string'
        && typeof item.note === 'string'
        && Number.isFinite(item.createdAt)
        && Number.isFinite(item.updatedAt)
        && !!item.anchor
        && typeof item.anchor === 'object'
        && Number.isInteger(item.anchor.chapterIndex)
        && typeof item.anchor.compactText === 'string'
        && item.anchor.compactText.length > 0
        && Number.isFinite(item.anchor.compactOffset)
        && typeof item.anchor.prefix === 'string'
        && typeof item.anchor.suffix === 'string'
      ));
      if (valid.length) normalized[bookId] = valid;
    }
    return normalized;
  } catch {
    return {};
  }
}

function writeStorageMap(map: Record<string, BookAnnotation[]>) {
  memoryFallback = map;
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(ANNOTATIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    return;
  }
  memoryFallback = null;
}

export function listBookAnnotations(bookId: string): BookAnnotation[] {
  if (!bookId) return [];
  const map = readStorageMap();
  const list = map[bookId];
  return Array.isArray(list)
    ? [...list].sort((a, b) => a.chapterIndex - b.chapterIndex || a.anchor.compactOffset - b.anchor.compactOffset)
    : [];
}

export function saveBookAnnotations(bookId: string, list: BookAnnotation[]): BookAnnotation[] {
  if (!bookId) return [];
  const sorted = [...list].sort((a, b) => a.chapterIndex - b.chapterIndex || a.anchor.compactOffset - b.anchor.compactOffset);
  const map = readStorageMap();
  if (sorted.length) map[bookId] = sorted;
  else delete map[bookId];
  writeStorageMap(map);
  return sorted;
}

export function compactCanonicalText(text: string): string {
  return normalizeSearchText(String(text ?? '')).text.replace(/\s+/gu, '');
}

function compactFromHtml(html: string, stripGenerated = false): string {
  const source = String(html || '');
  if (!source) return '';
  if (typeof document === 'undefined') return compactCanonicalText(source.replace(/<[^>]+>/g, ' '));
  const template = document.createElement('template');
  template.innerHTML = source;
  template.content
    .querySelectorAll(`script, style, noscript, template, svg, rt, rp${stripGenerated ? ', .reader-chapter, .reader-chapter-rule' : ''}`)
    .forEach(el => el.remove());
  return compactCanonicalText(template.content.textContent || '');
}

export function getChapterCompactText(book: Book | null | undefined, chapterIndex: number): string {
  const chapter = book?.chapters?.[chapterIndex];
  if (!chapter) return '';
  const source = String(chapter.htmlContent || chapter.html || '');
  const cached = chapterCompactCache.get(chapter);
  if (cached && cached.source === source) return cached.compact;
  const compact = compactFromHtml(source);
  chapterCompactCache.set(chapter, { source, compact });
  return compact;
}

function cachedRootCompact(root: HTMLElement): string {
  const source = root.textContent || '';
  const cached = rootCompactCache.get(root);
  if (cached && cached.source === source) return cached.compact;
  const compact = compactCanonicalText(source);
  rootCompactCache.set(root, { source, compact });
  return compact;
}

export function getPageCompactText(html: string): string {
  return compactFromHtml(html, true);
}

function nearestOccurrence(haystack: string, needle: string, estimate: number): number {
  if (!needle) return -1;
  let cursor = 0;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    const distance = Math.abs(found - estimate);
    if (distance < bestDistance) {
      best = found;
      bestDistance = distance;
    }
    cursor = found + Math.max(1, needle.length);
  }
  return best;
}

function closestChapterRoot(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  if (!element) return null;
  const direct = element.closest<HTMLElement>('[data-chapter-index]');
  if (direct) return direct;
  const root = element.getRootNode();
  if ('host' in root && root.host instanceof Element) {
    return root.host.closest<HTMLElement>('[data-chapter-index]');
  }
  return null;
}

function rangeTextBetween(startContainer: Node, startOffset: number, endContainer: Node, endOffset: number) {
  if (typeof document === 'undefined') return '';
  try {
    const range = document.createRange();
    range.setStart(startContainer, startOffset);
    range.setEnd(endContainer, endOffset);
    return range.toString();
  } catch {
    return '';
  }
}

export function buildAnnotationAnchorFromRange(
  range: Range,
  book: Book | null | undefined,
  chapterIndex: number,
  pageNumberHint?: number,
  pageHtml = ''
): { anchor: AnnotationAnchor; quote: string } | null {
  const root = closestChapterRoot(range.startContainer);
  if (!root) return null;
  const quote = range.toString().trim();
  if (!quote || quote.length > MAX_QUOTE_CHARS) return null;
  const compactText = compactCanonicalText(quote);
  if (!compactText) return null;
  const before = compactCanonicalText(rangeTextBetween(root, 0, range.startContainer, range.startOffset));
  const after = compactCanonicalText(rangeTextBetween(range.endContainer, range.endOffset, root, root.childNodes.length));
  const prefix = before.slice(-CONTEXT_CHARS);
  const suffix = after.slice(0, CONTEXT_CHARS);
  const chapterCompact = getChapterCompactText(book, chapterIndex);
  let compactOffset = 0;
  const pageCompact = pageHtml ? compactFromHtml(pageHtml, true) : '';
  const pageBase = pageCompact ? Math.max(0, chapterCompact.indexOf(pageCompact)) : 0;
  const estimate = pageBase + before.length;
  const withContext = prefix + compactText + suffix;
  const contextualIndex = prefix || suffix ? chapterCompact.indexOf(withContext) : -1;
  if (contextualIndex >= 0) {
    compactOffset = contextualIndex + prefix.length;
  } else if (prefix && chapterCompact.indexOf(prefix + compactText) >= 0) {
    compactOffset = chapterCompact.indexOf(prefix + compactText) + prefix.length;
  } else {
    const nearest = nearestOccurrence(chapterCompact, compactText, estimate);
    if (nearest >= 0) compactOffset = nearest;
  }
  return {
    quote,
    anchor: {
      chapterIndex,
      compactText,
      compactOffset: Math.max(0, compactOffset),
      prefix,
      suffix,
      ...(Number.isInteger(pageNumberHint) ? { pageNumberHint: Number(pageNumberHint) } : {})
    }
  };
}

/** 在阅读视口内解析单条批注的可见矩形；支持普通正文与 Shadow DOM 多栏。 */
export function resolveAnnotationBoxes(
  annotation: BookAnnotation,
  viewport: HTMLElement
): AnnotationOverlayBox[] {
  const viewportRect = viewport.getBoundingClientRect();
  const roots = Array.from(viewport.querySelectorAll<HTMLElement>(`[data-chapter-index="${annotation.chapterIndex}"]`));
  for (const root of roots) {
    const rootCompact = cachedRootCompact(root);
    let cursor = 0;
    let localOffset = -1;
    let bestScore = -1;
    while (cursor <= rootCompact.length - annotation.anchor.compactText.length) {
      const found = rootCompact.indexOf(annotation.anchor.compactText, cursor);
      if (found < 0) break;
      let score = 0;
      if (annotation.anchor.prefix && rootCompact.slice(Math.max(0, found - annotation.anchor.prefix.length), found).endsWith(annotation.anchor.prefix)) {
        score += 2;
      }
      const after = found + annotation.anchor.compactText.length;
      if (annotation.anchor.suffix && rootCompact.slice(after, after + annotation.anchor.suffix.length).startsWith(annotation.anchor.suffix)) {
        score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        localOffset = found;
      }
      cursor = found + Math.max(1, annotation.anchor.compactText.length);
    }
    if (localOffset < 0) continue;
    const target = {
      bookId: annotation.bookId,
      revision: 0,
      kind: 'text' as const,
      chapterIndex: annotation.chapterIndex,
      compactText: annotation.anchor.compactText,
      compactOffset: localOffset,
      wholeChapter: false
    };
    const match = resolveTextSearchMatchInRoot(root, target, viewport);
    if (!match || !match.rects.length) continue;
    return match.rects.map(rect => ({
      id: annotation.id,
      style: annotation.style,
      left: rect.left - viewportRect.left - 1,
      top: rect.top - viewportRect.top - 1,
      width: Math.max(2, rect.width + 2),
      height: Math.max(2, rect.height + 2),
      hasNote: Boolean(annotation.note.trim()) || annotation.style === 'note'
    }));
  }
  return [];
}

export function annotationPageHint(annotation: BookAnnotation, pages: ReaderPage[]): number {
  const roots = pages.filter(page => page.chapterIndex === annotation.chapterIndex);
  if (!roots.length) return annotation.anchor.pageNumberHint ?? 0;
  const index = findCompactTargetPosition(
    roots.map(page => compactFromHtml(String(page.html || page.htmlContent || ''))).join(''),
    annotation.anchor.compactText,
    annotation.anchor.compactOffset
  );
  let cursor = 0;
  for (const page of roots) {
    const length = compactFromHtml(String(page.html || page.htmlContent || '')).length;
    if (index < cursor + Math.max(1, length)) return Number(page.pageNumber || 1) - 1;
    cursor += length;
  }
  return annotation.anchor.pageNumberHint ?? 0;
}

/** 竖排批注只显示朱砂小字，不再叠加底色方框或虚线；颜色高亮则只显示方框/线条。 */
export function usesInlineCinnabarNote(annotation: BookAnnotation, verticalReading: boolean): boolean {
  return verticalReading && annotation.style === 'note' && annotation.note.trim().length > 0;
}

/**
 * 竖排行间批注定位：把朱砂小注放在当前字列与右侧相邻字列之间的中线上；
 * 字列紧贴视口右缘时退回左侧栏隙，避免小注被窗口裁掉。
 */
export function placeVerticalAnnotationNote(
  box: Pick<AnnotationOverlayBox, 'left' | 'top' | 'width' | 'height'>,
  baseFontSize: number,
  lineHeightRatio: number,
  viewportWidth: number,
  viewportHeight: number
): VerticalAnnotationNotePlacement {
  const safeBase = Number.isFinite(baseFontSize) && baseFontSize > 0 ? baseFontSize : 18;
  const ratio = Number.isFinite(lineHeightRatio) && lineHeightRatio > 0 ? lineHeightRatio : 1.68;
  const fontSize = Math.max(9, Math.min(13, Math.round(safeBase * 0.42)));
  const pitch = safeBase * ratio;
  const columnCenter = box.left + box.width / 2;
  let left = columnCenter + pitch / 2 - fontSize / 2;
  if (left + fontSize > viewportWidth - 3) left = columnCenter - pitch / 2 - fontSize / 2;
  left = Math.max(2, Math.min(Math.max(2, viewportWidth - fontSize - 2), left));
  const top = Math.max(4, box.top);
  const maxHeight = Math.max(fontSize * 2, Math.floor(viewportHeight - top - 18));
  return {
    left: Math.round(left * 10) / 10,
    top: Math.round(top * 10) / 10,
    fontSize,
    maxHeight
  };
}
