/* ============================================================================
   HOMURA · 离线简繁转换
   ----------------------------------------------------------------------------
   OpenCC 词库随应用打包，不访问网络。正文分页只转换 HTML 文本节点，保留标签、
   属性、链接目标与书源；搜索和批注使用逐字规范化的简体空间做跨字形匹配。
   ========================================================================== */

import * as OpenCC from 'opencc-js';
import type { ChapterItem } from '../types.ts';

export type ScriptVariant = 'original' | 'simplified' | 'traditional';

type Converter = (text: string) => string;

let toTraditional: Converter | null = null;
let toSimplified: Converter | null = null;
const canonicalCharCache = new Map<string, string>();
const chapterConversionCache = new WeakMap<ChapterItem, Map<ScriptVariant, {
  title: unknown;
  htmlContent: unknown;
  html: unknown;
  shadowHtml: unknown;
  converted: ChapterItem;
}>>();

function getToTraditional() {
  if (!toTraditional) toTraditional = OpenCC.Converter({ from: 'cn', to: 'tw' }) as unknown as Converter;
  return toTraditional;
}

function getToSimplified() {
  if (!toSimplified) toSimplified = OpenCC.Converter({ from: 'tw', to: 'cn' }) as unknown as Converter;
  return toSimplified;
}

export function normalizeScriptVariant(value: unknown): ScriptVariant {
  return value === 'simplified' || value === 'traditional' ? value : 'original';
}

/** 词级简繁转换，用于显示文本。 */
export function convertChineseText(text: string, variant: unknown): string {
  const mode = normalizeScriptVariant(variant);
  if (mode === 'original' || !text) return text;
  return mode === 'traditional' ? getToTraditional()(text) : getToSimplified()(text);
}

function canonicalizeChar(char: string): string {
  if ((char.codePointAt(0) ?? 0) < 0x3400) return char;
  const cached = canonicalCharCache.get(char);
  if (cached !== undefined) return cached;
  const converted = getToSimplified()(char) || char;
  canonicalCharCache.set(char, converted);
  return converted;
}

/**
 * 搜索、高亮和批注共用的规范化字形空间。
 * 逐字转换保持 UTF-16 长度和字符位置一一对应，不改变原文偏移。
 */
export function canonicalizeChineseText(text: string): string {
  if (!text) return text;
  const phraseConverted = getToSimplified()(text);
  // OpenCC 的中文词转换保持逐字长度；长度一致时可直接保留偏移映射。
  if (phraseConverted.length === text.length) return phraseConverted;
  let output = '';
  for (const char of text) {
    output += canonicalizeChar(char);
  }
  return output;
}

const SKIP_CONVERT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'RT', 'RP']);

function shouldSkipTextNode(node: Node) {
  let parent = node.parentElement;
  while (parent) {
    if (SKIP_CONVERT_TAGS.has(parent.tagName.toUpperCase())) return true;
    if (parent.hasAttribute('data-homura-no-convert')) return true;
    parent = parent.parentElement;
  }
  return false;
}

/** 只转换 HTML 文本节点；不会改动标签名、属性、链接和书源。 */
export function convertHtmlTextNodes(html: string, variant: unknown): string {
  const mode = normalizeScriptVariant(variant);
  const source = String(html ?? '');
  if (mode === 'original' || !source || typeof document === 'undefined') return source;
  const template = document.createElement('template');
  template.innerHTML = source;
  const root = template.content;
  if (!root) return source;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.data || shouldSkipTextNode(node)) continue;
    if (/[\u3400-\u9fff\uf900-\ufaff]/u.test(node.data)) nodes.push(node);
  }
  for (const node of nodes) node.data = convertChineseText(node.data, mode);
  return template.innerHTML;
}

/** 转换单章并缓存；CHM 懒加载章节内容变化时自动失效。 */
export function convertChapterForDisplay(chapter: ChapterItem, variant: unknown): ChapterItem {
  const mode = normalizeScriptVariant(variant);
  if (mode === 'original') return chapter;
  let byVariant = chapterConversionCache.get(chapter);
  if (!byVariant) {
    byVariant = new Map();
    chapterConversionCache.set(chapter, byVariant);
  }
  const cached = byVariant.get(mode);
  if (
    cached
    && cached.title === chapter.title
    && cached.htmlContent === chapter.htmlContent
    && cached.html === chapter.html
    && cached.shadowHtml === chapter.shadowHtml
  ) {
    return cached.converted;
  }
  const converted: ChapterItem = {
    ...chapter,
    ...(typeof chapter.title === 'string' ? { title: convertChineseText(chapter.title, mode) } : {}),
    ...(typeof chapter.htmlContent === 'string' ? { htmlContent: convertHtmlTextNodes(chapter.htmlContent, mode) } : {}),
    ...(typeof chapter.html === 'string' ? { html: convertHtmlTextNodes(chapter.html, mode) } : {}),
    ...(typeof chapter.shadowHtml === 'string' ? { shadowHtml: convertHtmlTextNodes(chapter.shadowHtml, mode) } : {})
  };
  byVariant.set(mode, {
    title: chapter.title,
    htmlContent: chapter.htmlContent,
    html: chapter.html,
    shadowHtml: chapter.shadowHtml,
    converted
  });
  return converted;
}

export function convertChaptersForDisplay(chapters: ChapterItem[], variant: unknown): ChapterItem[] {
  const mode = normalizeScriptVariant(variant);
  return mode === 'original' ? chapters : chapters.map(chapter => convertChapterForDisplay(chapter, mode));
}
