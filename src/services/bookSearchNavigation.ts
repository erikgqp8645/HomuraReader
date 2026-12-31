import type { ReaderPage } from '../types.ts';
import { extractChapterTextBlocks } from './ttsText.ts';
import { canonicalizeChineseText } from './chineseConversion.ts';
import {
  compactSearchText,
  locateCompactTargetAcrossPages,
  normalizeSearchText
} from './bookSearchCore.ts';

export interface SearchNavigationResult {
  pageIndex: number;
  compactOffset: number;
  wholeChapter: boolean;
  requiresColumn: boolean;
  matchLength: number;
}

function pageCompactText(page: ReaderPage) {
  if (page.type === 'epub-column') return '';
  const html = String(page.html || page.htmlContent || '');
  if (!html) return '';
  const text = extractChapterTextBlocks(html).map(block => block.text).join('\n');
  return canonicalizeChineseText(compactSearchText(normalizeSearchText(text).text));
}

/**
 * 只遍历目标章的已生成页面。返回相对章节页列表的下标和当前页局部偏移；
 * 多栏 EPUB 的列由已挂载的 Shadow DOM 反向定位，避免复制一套排版测量逻辑。
 */
export function locateSearchPageInChapter(
  pages: ReaderPage[],
  chapterIndex: number,
  compactText: string,
  compactOffset: number
): {
  pageOffset: number;
  compactOffset: number;
  wholeChapter: boolean;
  requiresColumn: boolean;
  matchLength: number;
} | null {
  const chapterPages = pages.filter(page => Number(page.chapterIndex) === chapterIndex);
  if (!chapterPages.length) return null;
  if (chapterPages.some(page => page.type === 'epub-column')) {
    const ratio = chapterPages.length > 1
      ? Math.max(0, Math.min(1, compactOffset / Math.max(1, compactOffset + compactText.length + 1)))
      : 0;
    return {
      pageOffset: Math.min(chapterPages.length - 1, Math.round(ratio * (chapterPages.length - 1))),
      compactOffset,
      wholeChapter: true,
      requiresColumn: true,
      matchLength: compactText.length
    };
  }

  const pageTexts = chapterPages.map(pageCompactText);
  const chapterCompactLength = pageTexts.reduce((sum, text) => sum + text.length, 0);
  const location = locateCompactTargetAcrossPages(pageTexts, compactText, compactOffset);
  if (location) {
    return {
      pageOffset: location.pageIndex,
      compactOffset: location.localOffset,
      wholeChapter: false,
      requiresColumn: false,
      matchLength: Math.max(1, Math.min(
        compactText.length,
        pageTexts[location.pageIndex].length - location.localOffset
      ))
    };
  }

  // 公式、图片替代文本等排版产物可能与提取正文略有差异，按章节比例保留可用跳转。
  const ratio = Math.max(0, Math.min(1, compactOffset / Math.max(1, chapterCompactLength)));
  return {
    pageOffset: Math.min(chapterPages.length - 1, Math.round(ratio * (chapterPages.length - 1))),
    compactOffset: 0,
    wholeChapter: false,
    requiresColumn: false,
    matchLength: 0
  };
}
