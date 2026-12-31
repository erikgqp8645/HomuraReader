import {
  findCompactTargetPosition,
  normalizeSearchText,
  type SearchTarget
} from './bookSearchCore.ts';
import { isFootnoteSupText } from './ttsText.ts';
import { canonicalizeChineseText } from './chineseConversion.ts';

interface CompactDomChar {
  node: Text;
  start: number;
  end: number;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'RP', 'RT']);
const SKIP_CLASSES = ['reader-chapter', 'reader-chapter-rule', 'epub-end-sentinel'];

function elementIsSkipped(element: Element) {
  if (SKIP_TAGS.has(element.tagName.toUpperCase())) return true;
  if (element.hasAttribute('data-homura-noteref')) return true;
  if (SKIP_CLASSES.some(name => element.classList.contains(name))) return true;
  if (element.tagName.toUpperCase() === 'SUP' && isFootnoteSupText(element.textContent || '')) return true;
  return false;
}

function hasHiddenAncestor(node: Node, viewport: HTMLElement) {
  let current: Element | null = node.parentElement;
  while (current) {
    if (current.hasAttribute('hidden') || current.getAttribute('aria-hidden') === 'true') return true;
    const style = getComputedStyle(current);
    const opacity = Number.parseFloat(style.opacity);
    if (style.display === 'none' || style.visibility === 'hidden' || (Number.isFinite(opacity) && opacity === 0)) return true;
    if (current === viewport) break;
    current = current.parentElement;
  }
  return false;
}

function collectTextNodes(root: Node, viewport: HTMLElement, output: Text[]) {
  if (root.nodeType === 3) {
    const node = root as Text;
    const parent = node.parentElement;
    if (parent && !elementIsSkipped(parent) && !hasHiddenAncestor(node, viewport)) output.push(node);
    return;
  }
  if (root.nodeType !== 1 && root.nodeType !== 11) return;
  const element = root.nodeType === 1 ? root as Element : null;
  if (element && elementIsSkipped(element)) return;
  const shadow = element?.shadowRoot;
  if (shadow) {
    for (const child of Array.from(shadow.childNodes)) collectTextNodes(child, viewport, output);
    return;
  }
  for (const child of Array.from(root.childNodes)) collectTextNodes(child, viewport, output);
}

function compactCharactersForRoot(root: Node, viewport: HTMLElement) {
  const textNodes: Text[] = [];
  collectTextNodes(root, viewport, textNodes);
  let compact = '';
  const entries: CompactDomChar[] = [];
  for (const node of textNodes) {
    const normalized = normalizeSearchText(node.data || '');
    const canonical = canonicalizeChineseText(normalized.text);
    for (let index = 0; index < canonical.length; index++) {
      if (canonical[index] === ' ') continue;
      compact += canonical[index];
      entries.push({
        node,
        start: normalized.starts[Math.min(index, normalized.starts.length - 1)],
        end: normalized.ends[Math.min(index, normalized.ends.length - 1)]
      });
    }
  }
  return { compact, entries };
}

function rangeRectVisible(rect: DOMRect, viewportRect: DOMRect) {
  return rect.width > 0.5
    && rect.height > 0.5
    && rect.right > viewportRect.left
    && rect.bottom > viewportRect.top
    && rect.left < viewportRect.right
    && rect.top < viewportRect.bottom;
}

export interface DomSearchMatch {
  range: Range;
  rects: DOMRect[];
  hasOffscreenRect: boolean;
}

function resolveInRoot(root: Node, target: SearchTarget, viewport: HTMLElement): DomSearchMatch | null {
  const { compact, entries } = compactCharactersForRoot(root, viewport);
  if (!compact || !entries.length || compact.length > 2_000_000) return null;
  const index = findCompactTargetPosition(compact, target.compactText, target.compactOffset);
  if (index < 0) return null;
  const first = entries[index];
  const last = entries[index + target.compactText.length - 1];
  if (!first || !last) return null;
  const range = (viewport.ownerDocument || document).createRange();
  try {
    range.setStart(first.node, Math.max(0, Math.min(first.node.length, first.start)));
    range.setEnd(last.node, Math.max(0, Math.min(last.node.length, last.end)));
  } catch {
    return null;
  }
  const allRects = Array.from(range.getClientRects()).map(rect => new DOMRect(rect.x, rect.y, rect.width, rect.height));
  const viewportRect = viewport.getBoundingClientRect();
  const rects = allRects.filter(rect => rangeRectVisible(rect, viewportRect));
  return { range, rects, hasOffscreenRect: rects.length === 0 };
}

/** 在已挂载的单个 ShadowRoot / Element 内定位，供多栏 EPUB 预先解析目标列。 */
export function resolveTextSearchMatchInRoot(
  root: Node,
  target: SearchTarget,
  viewport: HTMLElement
): DomSearchMatch | null {
  return resolveInRoot(root, target, viewport);
}

/** 在当前可见的重排正文中重建紧凑文本并映射回 DOM Range。 */
export function resolveTextSearchMatch(
  target: SearchTarget,
  viewport: HTMLElement
): DomSearchMatch | null {
  if (target.kind !== 'text' || !Number.isInteger(target.chapterIndex)) return null;
  const selector = `[data-chapter-index="${Number(target.chapterIndex)}"]`;
  const roots = Array.from(viewport.querySelectorAll<HTMLElement>(selector));

  for (const root of roots) {
    if (hasHiddenAncestor(root, viewport)) continue;
    const match = resolveInRoot(root, target, viewport);
    if (match) return match;
  }
  return null;
}

export function searchRectsToOverlay(
  rects: DOMRect[],
  viewportRect: DOMRect
) {
  return rects.map(rect => ({
    left: rect.left - viewportRect.left - 1,
    top: rect.top - viewportRect.top - 1,
    width: rect.width + 2,
    height: rect.height + 2
  }));
}

/**
 * 直接把命中位置滚到阅读容器上部，避免移动端同时存在章节平滑滚动时被覆盖。
 * Shadow DOM 内节点需要先经 host 找到轻 DOM 中的滚动容器。
 */
export function scrollSearchMatchIntoView(match: DomSearchMatch): boolean {
  const start = match.range.startContainer;
  const element = start.nodeType === 1 ? start as Element : start.parentElement;
  if (!element) return false;
  let scrollRoot = element.closest<HTMLElement>('[data-reader-scroll]');
  if (!scrollRoot) {
    const root = element.getRootNode();
    if ('host' in root && root.host instanceof Element) {
      scrollRoot = root.host.closest<HTMLElement>('[data-reader-scroll]');
    }
  }
  const targetRect = match.range.getBoundingClientRect();
  if (!scrollRoot || targetRect.height <= 0) return false;
  const rootRect = scrollRoot.getBoundingClientRect();
  const paddingTop = parseFloat(getComputedStyle(scrollRoot).scrollPaddingTop) || 0;
  const readingOffset = Math.max(72, scrollRoot.clientHeight * 0.32);
  const desiredTop = scrollRoot.scrollTop
    + targetRect.top - rootRect.top
    - paddingTop
    - readingOffset;
  const maxTop = Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight);
  const top = Math.max(0, Math.min(maxTop, desiredTop));
  if (typeof scrollRoot.scrollTo === 'function') {
    scrollRoot.scrollTo({ top, behavior: 'auto' });
  } else {
    scrollRoot.scrollTop = top;
  }
  return true;
}
