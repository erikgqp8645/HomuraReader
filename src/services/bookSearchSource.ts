import type { Book, ChapterItem } from '../types.ts';
import { extractChapterTextBlocks } from './ttsText.ts';
import { canonicalizeChineseText } from './chineseConversion.ts';
import {
  compactSearchText,
  normalizeSearchText,
  type PdfSearchTextItem,
  type SearchTextUnit
} from './bookSearchCore.ts';

interface PdfViewportLike {
  width: number;
  height: number;
  convertToViewportPoint?: (x: number, y: number) => [number, number];
}

interface PdfPageLike {
  getTextContent(): Promise<{
    items: Array<Record<string, unknown>>;
  }>;
  getViewport(params: { scale: number }): PdfViewportLike;
}

interface PdfDocumentLike {
  numPages?: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
}

interface PdfRawItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

export interface BookSearchExtractProgress {
  completed: number;
  total: number;
  skipped: number;
}

export interface BookSearchExtractOptions {
  signal?: AbortSignal;
  ensureChapter?: (chapterIndex: number, options?: { render?: boolean }) => Promise<unknown>;
  onUnit?: (unit: SearchTextUnit) => void;
  onProgress?: (progress: BookSearchExtractProgress) => void;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException('Search cancelled', 'AbortError');
  }
}

function chapterMarkup(chapter: ChapterItem) {
  return String(chapter.htmlContent || chapter.html || '');
}

function createTextUnit(
  id: number,
  chapterIndex: number,
  chapter: ChapterItem
): SearchTextUnit {
  const text = extractChapterTextBlocks(chapterMarkup(chapter))
    .map(block => block.text)
    .join('\n');
  const normalized = normalizeSearchText(canonicalizeChineseText(text));
  return {
    id,
    kind: 'text',
    chapterIndex,
    chapterTitle: String(chapter.title || '').trim(),
    text,
    normalized,
    compactText: compactSearchText(normalized.text)
  };
}

function finiteNumber(value: unknown, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function pdfItemGeometry(item: PdfRawItem, viewport: PdfViewportLike) {
  const transform = item.transform;
  const a = finiteNumber(transform?.[0], 1);
  const b = finiteNumber(transform?.[1]);
  const e = finiteNumber(transform?.[4]);
  const f = finiteNumber(transform?.[5]);
  const length = Math.hypot(a, b) || 1;
  const ux = a / length;
  const uy = b / length;
  const width = Math.max(0, finiteNumber(item.width));
  const point = (x: number, y: number) => viewport.convertToViewportPoint
    ? viewport.convertToViewportPoint(x, y)
    : [x, y] as [number, number];
  const start = point(e, f);
  const end = point(e + ux * width, f + uy * width);
  const pageWidth = Math.max(1, viewport.width);
  const pageHeight = Math.max(1, viewport.height);
  const height = Math.max(6, finiteNumber(item.height, length * 0.85));
  const x = Math.min(start[0], end[0]) / pageWidth;
  const y = Math.min(start[1], end[1]) / pageHeight;
  const x2 = Math.max(start[0], end[0]) / pageWidth;
  const y2 = (Math.max(start[1], end[1]) + height) / pageHeight;
  return {
    rect: {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      width: Math.max(0, Math.min(1, x2) - Math.max(0, Math.min(1, x))),
      height: Math.max(0.004, Math.min(1, y2) - Math.max(0, Math.min(1, y)))
    },
    direction: a < 0 ? 'rtl' as const : 'ltr' as const,
    unit: [ux, uy] as const,
    start: [e, f] as const,
    end: [e + ux * width, f + uy * width] as const
  };
}

function buildPdfPageUnit(
  id: number,
  pageIndex: number,
  chapterTitle: string,
  rawItems: PdfRawItem[],
  viewport: PdfViewportLike
): SearchTextUnit {
  let text = '';
  const pdfItems: PdfSearchTextItem[] = [];
  let previous: ReturnType<typeof pdfItemGeometry> | null = null;

  for (const raw of rawItems) {
    const value = String(raw.str ?? '');
    if (!value) {
      if (raw.hasEOL && text && !text.endsWith('\n')) text += '\n';
      continue;
    }
    const geometry = pdfItemGeometry(raw, viewport);
    if (text && !text.endsWith('\n') && !/^\s/.test(value) && previous) {
      const gap = (geometry.start[0] - previous.end[0]) * previous.unit[0]
        + (geometry.start[1] - previous.end[1]) * previous.unit[1];
      const fontHeight = Math.max(6, finiteNumber(raw.height, 10));
      if (Math.abs(gap) > fontHeight * 0.28 && gap < fontHeight * 5) text += ' ';
    }
    const textStart = text.length;
    text += value;
    const textEnd = text.length;
    pdfItems.push({
      textStart,
      textEnd,
      rect: geometry.rect,
      direction: geometry.direction
    });
    if (raw.hasEOL) text += '\n';
    previous = geometry;
  }

  const normalized = normalizeSearchText(text);
  return {
    id,
    kind: 'pdf',
    pageIndex,
    chapterTitle,
    text,
    normalized,
    compactText: compactSearchText(normalized.text),
    pdfItems
  };
}

function waitForNextSlice() {
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

/**
 * 顺序提取当前书。重排章节走已清洗正文，PDF 只读取文字层；
 * 单选页提取失败会跳过，不让一页损坏阻断整本搜索。
 */
export async function extractBookSearchUnits(
  book: Book,
  options: BookSearchExtractOptions = {}
): Promise<{ units: number; skipped: number }> {
  const { signal } = options;
  let nextUnitId = 1;
  let skipped = 0;

  if (book.format === 'pdf' && book.pdfDoc && typeof (book.pdfDoc as PdfDocumentLike).getPage === 'function') {
    const document = book.pdfDoc as PdfDocumentLike;
    const total = Math.max(0, Math.floor(Number(document.numPages) || 0));
    const title = String(book.title || '').trim();
    for (let pageIndex = 0; pageIndex < total; pageIndex++) {
      throwIfAborted(signal);
      try {
        const page = await document.getPage(pageIndex + 1);
        const content = await page.getTextContent();
        const viewport = page.getViewport({ scale: 1 });
        const rawItems = content.items as unknown as PdfRawItem[];
        const unit = buildPdfPageUnit(nextUnitId++, pageIndex, title, rawItems, viewport);
        if (unit.compactText) options.onUnit?.(unit);
      } catch (error) {
        if (signal?.aborted) throw error;
        skipped++;
      }
      options.onProgress?.({ completed: pageIndex + 1, total, skipped });
      if (pageIndex % 3 === 2) await waitForNextSlice();
    }
    return { units: nextUnitId - 1, skipped };
  }

  const chapters = book.chapters || [];
  const total = chapters.length;
  for (let chapterIndex = 0; chapterIndex < total; chapterIndex++) {
    throwIfAborted(signal);
    try {
      const chapter = chapters[chapterIndex];
      if (!chapter) {
        skipped++;
      } else {
        if (chapter.chmLazy && options.ensureChapter) {
          await options.ensureChapter(chapterIndex, { render: false });
          throwIfAborted(signal);
        }
        const latest = chapters[chapterIndex];
        if (!latest || latest.chmLazy) {
          skipped++;
        } else {
          const unit = createTextUnit(nextUnitId, chapterIndex, latest);
          if (unit.compactText) {
            nextUnitId++;
            options.onUnit?.(unit);
          }
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      skipped++;
    }
    options.onProgress?.({ completed: chapterIndex + 1, total, skipped });
    if (chapterIndex % 4 === 3) await waitForNextSlice();
  }
  return { units: nextUnitId - 1, skipped };
}
