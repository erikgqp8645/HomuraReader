/* ============================================================================
   HOMURA · DOCX 导入
   ----------------------------------------------------------------------------
   Word 文档本质是 OPC 压缩包。这里只读取正文、样式、编号、关系和内嵌位图，
   不执行宏、不加载外部资源；所有文本转义后再交给统一 HTML 净化层。
   ========================================================================== */

import JSZip from 'jszip';
import { sanitizeEpubHtml } from './sanitize.ts';
import { escapeHtml } from './utils.ts';

const MAX_XML_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 48 * 1024 * 1024;

const IMAGE_MIME: Record<string, string> = {
  bmp: 'image/bmp',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif'
};

export interface DocxParseResult {
  chapters: Array<{ title: string; htmlContent: string }>;
  title?: string;
  author?: string;
}

interface Relationship {
  target: string;
  external: boolean;
}

interface StyleDefinition {
  name: string;
  basedOn?: string;
  outlineLevel?: number;
}

interface InlineResult {
  html: string;
  text: string;
}

interface RenderContext {
  relationships: Map<string, Relationship>;
  images: Map<string, string>;
}

interface ParsedBlock {
  kind: 'paragraph' | 'table';
  element: Element;
}

function localName(element: Element) {
  return element.localName || element.nodeName.split(':').pop() || '';
}

function childElements(parent: Element, name?: string) {
  const result: Element[] = [];
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType !== 1) continue;
    const element = node as Element;
    if (!name || localName(element) === name) result.push(element);
  }
  return result;
}

function child(parent: Element | null | undefined, name: string) {
  return parent ? childElements(parent, name)[0] || null : null;
}

function descendants(root: Element, name: string) {
  const result: Element[] = [];
  const visit = (parent: Element) => {
    for (const element of childElements(parent)) {
      if (localName(element) === name) result.push(element);
      visit(element);
    }
  };
  visit(root);
  return result;
}

function attr(element: Element | null | undefined, name: string) {
  if (!element) return '';
  const direct = element.getAttribute(name);
  if (direct !== null) return direct;
  const lower = name.toLowerCase();
  for (const item of Array.from(element.attributes)) {
    if (item.localName === name || item.name === name || item.localName?.toLowerCase() === lower) {
      return item.value;
    }
  }
  return '';
}

function parseXml(source: string, label: string) {
  const xml = new DOMParser().parseFromString(source, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length || xml.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new Error(`${label} XML 已损坏`);
  }
  return xml;
}

async function readXml(zip: JSZip, path: string, label: string) {
  const entry = zip.file(path);
  if (!entry) return null;
  const hint = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  if (typeof hint === 'number' && hint > MAX_XML_BYTES) throw new Error(`${label} 超出解析上限`);
  const source = await entry.async('string');
  if (new TextEncoder().encode(source).byteLength > MAX_XML_BYTES) throw new Error(`${label} 超出解析上限`);
  return parseXml(source, label);
}

function resolveZipPath(baseDir: string, target: string) {
  const clean = target.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = clean.startsWith('word/') ? [] : baseDir.split('/').filter(Boolean);
  for (const part of clean.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

function parseRelationships(document: Document | null) {
  const relationships = new Map<string, Relationship>();
  if (!document) return relationships;
  for (const relation of descendants(document.documentElement, 'Relationship')) {
    const id = attr(relation, 'Id');
    const target = attr(relation, 'Target').trim();
    if (!id || !target) continue;
    const external = attr(relation, 'TargetMode').toLowerCase() === 'external'
      || /^(?:https?|mailto|tel|file):/i.test(target);
    if (external) {
      relationships.set(id, { target, external: true });
      continue;
    }
    const normalized = resolveZipPath('word', target);
    if (normalized) relationships.set(id, { target: normalized, external: false });
  }
  return relationships;
}

function parseStyles(document: Document | null) {
  const styles = new Map<string, StyleDefinition>();
  if (!document) return styles;
  for (const style of descendants(document.documentElement, 'style')) {
    if (attr(style, 'type') && attr(style, 'type') !== 'paragraph') continue;
    const id = attr(style, 'styleId');
    if (!id) continue;
    const outline = child(child(style, 'pPr'), 'outlineLvl');
    const outlineValue = Number.parseInt(attr(outline, 'val'), 10);
    styles.set(id, {
      name: attr(child(style, 'name'), 'val'),
      basedOn: attr(child(style, 'basedOn'), 'val') || undefined,
      outlineLevel: Number.isInteger(outlineValue) && outlineValue >= 0 && outlineValue <= 8
        ? outlineValue
        : undefined
    });
  }
  return styles;
}

function headingLevelFromStyle(styleId: string, styles: Map<string, StyleDefinition>, seen = new Set<string>()) {
  if (!styleId || seen.has(styleId) || seen.size > 12) return 0;
  seen.add(styleId);
  const definition = styles.get(styleId);
  const labels = [styleId, definition?.name || ''].filter(Boolean);
  if (labels.some(label => /^(?:title|标题|標題)$/i.test(label.trim()))) return 1;
  for (const label of labels) {
    const named = label.match(/(?:heading|标题|標題)\s*([1-6])/i);
    if (named) return Math.min(6, Math.max(1, Number(named[1])));
  }
  if (definition?.outlineLevel !== undefined) return Math.min(6, definition.outlineLevel + 1);
  if (definition?.basedOn) return headingLevelFromStyle(definition.basedOn, styles, seen);
  return 0;
}

function parseNumbering(document: Document | null) {
  const formats = new Map<string, Map<number, string>>();
  const numbers = new Map<string, string>();
  if (!document) return { formats, numbers };
  for (const abstract of descendants(document.documentElement, 'abstractNum')) {
    const id = attr(abstract, 'abstractNumId');
    if (!id) continue;
    const levels = new Map<number, string>();
    for (const level of childElements(abstract, 'lvl')) {
      const index = Number.parseInt(attr(level, 'ilvl'), 10);
      if (!Number.isInteger(index) || index < 0 || index > 8) continue;
      levels.set(index, attr(child(level, 'numFmt'), 'val').toLowerCase() || 'bullet');
    }
    formats.set(id, levels);
  }
  for (const number of descendants(document.documentElement, 'num')) {
    const id = attr(number, 'numId');
    const abstractId = attr(child(number, 'abstractNumId'), 'val');
    if (id && abstractId) numbers.set(id, abstractId);
  }
  return { formats, numbers };
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 0x8000)));
  }
  return btoa(binary);
}

async function loadEmbeddedImages(zip: JSZip, relationships: Map<string, Relationship>) {
  const images = new Map<string, string>();
  let totalBytes = 0;
  for (const [id, relation] of relationships) {
    if (relation.external || !relation.target.startsWith('word/media/')) continue;
    const extension = relation.target.split('.').pop()?.toLowerCase() || '';
    const mime = IMAGE_MIME[extension];
    if (!mime) continue;
    const entry = zip.file(relation.target);
    if (!entry) continue;
    const hint = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
    if (typeof hint === 'number' && hint > MAX_IMAGE_BYTES) continue;
    const bytes = await entry.async('uint8array');
    if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES || totalBytes + bytes.byteLength > MAX_TOTAL_IMAGE_BYTES) continue;
    totalBytes += bytes.byteLength;
    images.set(id, `data:${mime};base64,${bytesToBase64(bytes)}`);
  }
  return images;
}

function safeLinkTarget(target: string) {
  const value = target.trim();
  return /^(?:https?:|mailto:|tel:)/i.test(value) && !/[\u0000-\u001f\u007f]/.test(value)
    ? value
    : '';
}

function renderRun(run: Element, context: RenderContext): InlineResult {
  let html = '';
  let text = '';
  for (const node of childElements(run)) {
    switch (localName(node)) {
      case 't':
        text += node.textContent || '';
        html += escapeHtml(node.textContent || '');
        break;
      case 'tab':
        text += '\t';
        html += '&emsp;';
        break;
      case 'br':
      case 'cr':
        text += '\n';
        html += '<br>';
        break;
      case 'softHyphen':
        text += '\u00ad';
        html += '&shy;';
        break;
      case 'noBreakHyphen':
        text += '\u2011';
        html += '\u2011';
        break;
      case 'drawing':
      case 'pict': {
        const blip = descendants(node, 'blip')[0] || descendants(node, 'imagedata')[0];
        const reference = attr(blip, 'embed') || attr(blip, 'id');
        const source = context.images.get(reference);
        if (source) {
          const properties = descendants(node, 'docPr')[0];
          const alt = attr(properties, 'descr') || attr(properties, 'title');
          html += `<img src="${source}" alt="${escapeHtml(alt)}">`;
        }
        break;
      }
      default:
        break;
    }
  }
  if (!html) return { html: '', text };
  const properties = child(run, 'rPr');
  const enabled = (name: string) => {
    const node = child(properties, name);
    if (!node) return false;
    const value = attr(node, 'val').toLowerCase();
    return !['0', 'false', 'off', 'none'].includes(value);
  };
  const vertical = attr(child(properties, 'vertAlign'), 'val').toLowerCase();
  if (enabled('strike')) html = `<s>${html}</s>`;
  if (enabled('u')) html = `<u>${html}</u>`;
  if (enabled('i')) html = `<em>${html}</em>`;
  if (enabled('b')) html = `<strong>${html}</strong>`;
  if (vertical === 'superscript') html = `<sup>${html}</sup>`;
  else if (vertical === 'subscript') html = `<sub>${html}</sub>`;
  return { html, text };
}

function renderInline(container: Element, context: RenderContext): InlineResult {
  let html = '';
  let text = '';
  for (const node of childElements(container)) {
    const name = localName(node);
    if (name === 'del' || name === 'moveFrom' || name === 'pPr' || name === 'rPr') continue;
    if (name === 'r') {
      const result = renderRun(node, context);
      html += result.html;
      text += result.text;
      continue;
    }
    if (name === 'hyperlink') {
      const result = renderInline(node, context);
      const id = attr(node, 'id');
      const relation = id ? context.relationships.get(id) : null;
      const target = relation?.external ? safeLinkTarget(relation.target) : '';
      html += target
        ? `<a href="${escapeHtml(target)}" rel="noopener noreferrer">${result.html}</a>`
        : result.html;
      text += result.text;
      continue;
    }
    if (name === 't') {
      text += node.textContent || '';
      html += escapeHtml(node.textContent || '');
      continue;
    }
    const nested = renderInline(node, context);
    html += nested.html;
    text += nested.text;
  }
  return { html, text };
}

function paragraphHeadingLevel(paragraph: Element, styles: Map<string, StyleDefinition>) {
  const properties = child(paragraph, 'pPr');
  const direct = Number.parseInt(attr(child(properties, 'outlineLvl'), 'val'), 10);
  if (Number.isInteger(direct) && direct >= 0 && direct <= 8) return Math.min(6, direct + 1);
  return headingLevelFromStyle(attr(child(properties, 'pStyle'), 'val'), styles);
}

function paragraphList(paragraph: Element, numbering: ReturnType<typeof parseNumbering>) {
  const properties = child(child(paragraph, 'pPr'), 'numPr');
  const id = attr(child(properties, 'numId'), 'val');
  if (!id || id === '0') return null;
  const level = Math.max(0, Math.min(8, Number.parseInt(attr(child(properties, 'ilvl'), 'val'), 10) || 0));
  const abstractId = numbering.numbers.get(id);
  const format = (abstractId ? numbering.formats.get(abstractId)?.get(level) : '') || '';
  return {
    ordered: !!format && format !== 'bullet' && format !== 'none',
    level
  };
}

function renderParagraph(paragraph: Element, context: RenderContext, styles: Map<string, StyleDefinition>) {
  const inline = renderInline(paragraph, context);
  if (!inline.html.trim() && !inline.text.trim()) return null;
  const level = paragraphHeadingLevel(paragraph, styles);
  if (level) return { html: `<h${level}>${inline.html}</h${level}>`, inlineHtml: inline.html, text: inline.text, level };
  const alignment = attr(child(child(paragraph, 'pPr'), 'jc'), 'val').toLowerCase();
  const align = ['center', 'right', 'both'].includes(alignment) ? ` align="${alignment}"` : '';
  return { html: `<p${align}>${inline.html || '<br>'}</p>`, inlineHtml: inline.html, text: inline.text, level: 0 };
}

function renderTable(table: Element, context: RenderContext) {
  const rows: string[] = [];
  for (const row of childElements(table, 'tr')) {
    const cells: string[] = [];
    for (const cell of childElements(row, 'tc')) {
      const content = childElements(cell, 'p')
        .map(paragraph => renderInline(paragraph, context).html)
        .filter(Boolean)
        .map(html => `<p>${html || '<br>'}</p>`)
        .join('');
      cells.push(`<td>${content}</td>`);
    }
    if (cells.length) rows.push(`<tr>${cells.join('')}</tr>`);
  }
  return rows.length ? `<table><tbody>${rows.join('')}</tbody></table>` : '';
}

function collectBlocks(parent: Element, result: ParsedBlock[] = []) {
  for (const element of childElements(parent)) {
    const name = localName(element);
    if (name === 'p' || name === 'tbl') {
      result.push({ kind: name === 'p' ? 'paragraph' : 'table', element });
    } else if (name !== 'sectPr') {
      collectBlocks(element, result);
    }
  }
  return result;
}

function parseCoreProperties(document: Document | null) {
  if (!document) return {};
  return {
    title: descendants(document.documentElement, 'title')[0]?.textContent?.trim() || undefined,
    author: descendants(document.documentElement, 'creator')[0]?.textContent?.trim() || undefined
  };
}

export async function parseDocxContainer(file: Blob, fallbackTitle: string): Promise<DocxParseResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(await file.arrayBuffer());
  } catch {
    throw new Error('文件不是有效的 DOCX 文档');
  }
  if (!zip.file('word/document.xml')) throw new Error('DOCX 中缺少正文');

  const [documentXml, stylesXml, numberingXml, relationshipsXml, coreXml] = await Promise.all([
    readXml(zip, 'word/document.xml', 'Word 正文'),
    readXml(zip, 'word/styles.xml', 'Word 样式'),
    readXml(zip, 'word/numbering.xml', 'Word 编号'),
    readXml(zip, 'word/_rels/document.xml.rels', 'Word 关系'),
    readXml(zip, 'docProps/core.xml', 'Word 文档属性')
  ]);
  if (!documentXml?.documentElement) throw new Error('DOCX 正文为空');

  const relationships = parseRelationships(relationshipsXml);
  const styles = parseStyles(stylesXml);
  const numbering = parseNumbering(numberingXml);
  const images = await loadEmbeddedImages(zip, relationships);
  const context: RenderContext = { relationships, images };
  const blocks = collectBlocks(documentXml.documentElement);
  const chapters: Array<{ title: string; htmlContent: string }> = [];
  let chapterTitle = '开始';
  let chapterHtml: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushList = () => {
    if (!list?.items.length) {
      list = null;
      return;
    }
    const tag = list.ordered ? 'ol' : 'ul';
    chapterHtml.push(`<${tag}>${list.items.map(item => `<li>${item}</li>`).join('')}</${tag}>`);
    list = null;
  };
  const flushChapter = () => {
    flushList();
    if (!chapterHtml.length) return;
    chapters.push({ title: chapterTitle, htmlContent: sanitizeEpubHtml(chapterHtml.join('')) });
    chapterHtml = [];
  };

  for (const block of blocks) {
    if (block.kind === 'table') {
      flushList();
      const html = renderTable(block.element, context);
      if (html) chapterHtml.push(html);
      continue;
    }
    const rendered = renderParagraph(block.element, context, styles);
    if (!rendered) continue;
    if (rendered.level > 0 && rendered.level <= 2) {
      flushChapter();
      chapterTitle = rendered.text.trim() || fallbackTitle;
      continue;
    }
    const listInfo = paragraphList(block.element, numbering);
    if (listInfo) {
      if (!list || list.ordered !== listInfo.ordered) {
        flushList();
        list = { ordered: listInfo.ordered, items: [] };
      }
      list.items.push(rendered.inlineHtml || rendered.html);
      continue;
    }
    flushList();
    chapterHtml.push(rendered.html);
  }
  flushChapter();

  const properties = parseCoreProperties(coreXml);
  return {
    chapters: chapters.length ? chapters : [{ title: fallbackTitle, htmlContent: '<p>（空文件）</p>' }],
    title: properties.title || undefined,
    author: properties.author || undefined
  };
}
