import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  localStorage: window.localStorage,
  Node: window.Node,
  NodeFilter: window.NodeFilter,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  Range: window.Range,
  DOMRect: window.DOMRect,
  getComputedStyle: window.getComputedStyle.bind(window)
});
window.Range.prototype.getClientRects = () => [new window.DOMRect(20, 30, 120, 20)];
window.Range.prototype.getBoundingClientRect = () => new window.DOMRect(20, 30, 120, 20);

const {
  buildAnnotationAnchorFromRange,
  getChapterCompactText,
  listBookAnnotations,
  placeVerticalAnnotationNote,
  resolveAnnotationBoxes,
  saveBookAnnotations,
  usesInlineCinnabarNote
} = await import('../src/services/annotations.ts');

function makeBook(html) {
  return {
    id: 'book-1',
    title: '测试书',
    type: 'novel',
    format: 'txt',
    chapters: [{ title: '第一章', htmlContent: html }]
  };
}

function selectTextNode(node, start, end) {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
}

test('批注锚点记录规范化字形、上下文与重复短句的正确偏移', () => {
  const chapterHtml = '<p>重复句子在前。</p><p>中间段落。</p><p>重复句子在后。</p>';
  const book = makeBook(chapterHtml);
  const pageHtml = '<div class="reader-chapter">第一章</div><p>中间段落。</p><p>重复句子在后。</p>';
  const viewport = document.createElement('div');
  viewport.innerHTML = '<div data-chapter-index="0"><p>中间段落。</p><p><span>重复句子在后。</span></p></div>';
  document.body.appendChild(viewport);
  const textNode = viewport.querySelector('span').firstChild;
  const range = selectTextNode(textNode, 0, textNode.data.length);

  const built = buildAnnotationAnchorFromRange(range, book, 0, 0, pageHtml);
  assert.ok(built);
  assert.equal(built.quote, '重复句子在后。');
  assert.equal(built.anchor.compactText, '重复句子在后。');
  assert.equal(built.anchor.compactOffset, getChapterCompactText(book, 0).lastIndexOf('重复句子在后。'));
  viewport.remove();
});

test('Shadow DOM 竖排正文可建立选区锚点并重新绘制批注', () => {
  const chapterText = '本草述：气味甘平。';
  const book = makeBook(`<p>${chapterText}</p>`);
  const viewport = document.createElement('div');
  viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 400, 600);
  const host = document.createElement('div');
  host.setAttribute('data-chapter-index', '0');
  viewport.appendChild(host);
  document.body.appendChild(viewport);

  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = 'body { writing-mode: vertical-rl; }';
  const paragraph = document.createElement('p');
  const textNode = document.createTextNode(chapterText);
  paragraph.appendChild(textNode);
  shadow.append(style, paragraph);

  const range = selectTextNode(textNode, 4, 8);
  const built = buildAnnotationAnchorFromRange(range, book, 0, 0);
  assert.ok(built);
  assert.equal(built.quote, '气味甘平');
  assert.equal(built.anchor.compactText, '气味甘平');
  assert.equal(built.anchor.prefix, '本草述:');
  assert.equal(built.anchor.suffix, '。');
  assert.equal(
    built.anchor.compactOffset,
    getChapterCompactText(book, 0).indexOf('气味甘平')
  );

  const annotation = {
    id: 'shadow-a1',
    bookId: 'book-1',
    chapterIndex: 0,
    style: 'yellow',
    quote: built.quote,
    note: '',
    anchor: built.anchor,
    createdAt: 1,
    updatedAt: 1
  };
  const boxes = resolveAnnotationBoxes(annotation, viewport);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].style, 'yellow');
  viewport.remove();
});

test('批注在字体与分页重构后仍可凭原文锚点重新定位', () => {
  const book = makeBook('<p>子曰：学而时习之，不亦说乎？</p>');
  const viewport = document.createElement('div');
  viewport.innerHTML = '<div data-chapter-index="0"><p>子曰：学而时习之，不亦说乎？</p></div>';
  viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 400, 600);
  document.body.appendChild(viewport);
  const p = viewport.querySelector('p');
  const range = selectTextNode(p.firstChild, 3, 8);
  const built = buildAnnotationAnchorFromRange(range, book, 0, 0, '<p>子曰：学而时习之，不亦说乎？</p>');
  assert.ok(built);
  assert.equal(built.anchor.compactText, '学而时习之');
  // 模拟重排后文本被不同内联元素拆开，锚点仍应定位到同一段原文。
  viewport.innerHTML = '<div data-chapter-index="0"><p><span>子曰：</span><em>学而时习之</em><span>，不亦说乎？</span></p></div>';
  const annotation = {
    id: 'a1',
    bookId: 'book-1',
    chapterIndex: 0,
    style: 'yellow',
    quote: built.quote,
    note: '',
    anchor: built.anchor,
    createdAt: 1,
    updatedAt: 1
  };
  const boxes = resolveAnnotationBoxes(annotation, viewport);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].style, 'yellow');
  viewport.remove();
});

test('批注按书保存、排序与读取，并校验损坏存储', () => {
  const now = Date.now();
  const make = (id, chapterIndex, offset) => ({
    id,
    bookId: 'stored-book',
    chapterIndex,
    style: 'note',
    quote: '原文',
    note: '我的批注',
    anchor: { chapterIndex, compactText: '原文', compactOffset: offset, prefix: '', suffix: '' },
    createdAt: now,
    updatedAt: now
  });
  saveBookAnnotations('stored-book', [make('b', 2, 0), make('a', 0, 5)]);
  const loaded = listBookAnnotations('stored-book');
  assert.deepEqual(loaded.map(item => item.id), ['a', 'b']);
  window.localStorage.setItem('homura_annotations_v1', '{broken');
  assert.deepEqual(listBookAnnotations('stored-book'), []);
  window.localStorage.removeItem('homura_annotations_v1');
});

test('竖排行间批注落在相邻字列中线并采用更小的朱砂字号', () => {
  const placement = placeVerticalAnnotationNote(
    { left: 100, top: 50, width: 30, height: 300 },
    20,
    1.6,
    600,
    800
  );
  assert.equal(placement.top, 50);
  assert.equal(placement.fontSize, 9);
  // 当前字列中心 115，列距 32，注文中心应位于两列中线 131。
  assert.equal(placement.left + placement.fontSize / 2, 131);
  assert.equal(placement.maxHeight, 732);

  const rightEdge = placeVerticalAnnotationNote(
    { left: 380, top: 20, width: 30, height: 100 },
    20,
    1.6,
    400,
    600
  );
  assert.ok(rightEdge.left + rightEdge.fontSize / 2 < 395, '右侧放不下时退回左侧栏隙');
});

test('方框涂色与朱砂批注互斥，竖排批注默认仅使用朱砂小字', () => {
  const base = {
    id: 'a',
    bookId: 'b',
    chapterIndex: 0,
    quote: '原文',
    note: '按语',
    anchor: { chapterIndex: 0, compactText: '原文', compactOffset: 0, prefix: '', suffix: '' },
    createdAt: 1,
    updatedAt: 1
  };
  assert.equal(usesInlineCinnabarNote({ ...base, style: 'note' }, true), true);
  assert.equal(usesInlineCinnabarNote({ ...base, style: 'note' }, false), false);
  assert.equal(usesInlineCinnabarNote({ ...base, style: 'yellow' }, true), false);
  assert.equal(usesInlineCinnabarNote({ ...base, style: 'underline' }, true), false);
  assert.equal(usesInlineCinnabarNote({ ...base, style: 'note', note: '   ' }, true), false);
});
