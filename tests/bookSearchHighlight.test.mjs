import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(
  '<div id="viewport"><div data-chapter-index="0" style="opacity:0"><p>hidden beta</p></div><div data-chapter-index="0"><p>Alpha <em>be</em>ta gamma</p></div></div>',
  { url: 'http://localhost/' }
);
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  Range: window.Range,
  DOMRect: window.DOMRect,
  getComputedStyle: window.getComputedStyle.bind(window)
});

window.Range.prototype.getClientRects = () => [new window.DOMRect(20, 30, 40, 16)];
window.Range.prototype.getBoundingClientRect = () => new window.DOMRect(20, 30, 40, 16);

const {
  scrollSearchMatchIntoView,
  resolveTextSearchMatch,
  resolveTextSearchMatchInRoot,
  searchRectsToOverlay
} = await import('../src/services/bookSearchHighlight.ts');

test('DOM 高亮跳过不可见缓冲并把跨文本节点的命中映射到可见页面', () => {
  const viewport = document.querySelector('#viewport');
  viewport.getBoundingClientRect = () => new window.DOMRect(0, 0, 400, 600);
  const match = resolveTextSearchMatch({
    bookId: 'book',
    revision: 1,
    kind: 'text',
    chapterIndex: 0,
    compactText: 'beta',
    compactOffset: 6,
    wholeChapter: false
  }, viewport);
  assert.ok(match);
  assert.equal(match.range.toString(), 'beta');
  assert.equal(match.rects.length, 1);
  assert.deepEqual(searchRectsToOverlay(match.rects, viewport.getBoundingClientRect())[0], {
    left: 19,
    top: 29,
    width: 42,
    height: 18
  });
});

test('多栏 EPUB 可直接在打开且已挂载的 ShadowRoot 内定位', () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<article><p>第一段</p><p>目标文字在这里</p></article>';
  host.getBoundingClientRect = () => new window.DOMRect(0, 0, 800, 600);
  const match = resolveTextSearchMatchInRoot(shadow, {
    bookId: 'epub',
    revision: 2,
    kind: 'text',
    chapterIndex: 3,
    compactText: '目标文字',
    compactOffset: 3,
    wholeChapter: true,
    requiresColumn: true
  }, host);
  assert.ok(match);
  assert.equal(match.range.toString(), '目标文字');
  host.remove();
});

test('滚动阅读直接按命中位置计算滚动容器位置，不依赖 scrollIntoView 抢占动画', () => {
  const root = document.createElement('div');
  root.setAttribute('data-reader-scroll', '');
  root.innerHTML = '<p id="target">目标正文</p>';
  root.style.scrollPaddingTop = '16px';
  Object.defineProperties(root, {
    scrollTop: { value: 100, writable: true },
    clientHeight: { value: 600 },
    scrollHeight: { value: 2000 }
  });
  root.getBoundingClientRect = () => new window.DOMRect(0, 100, 400, 600);
  let requestedTop = -1;
  root.scrollTo = options => { requestedTop = options.top; };
  document.body.appendChild(root);

  const range = document.createRange();
  range.selectNodeContents(root.querySelector('#target').firstChild);
  range.getBoundingClientRect = () => new window.DOMRect(20, 500, 80, 20);
  assert.equal(scrollSearchMatchIntoView({ range, rects: [], hasOffscreenRect: true }), true);
  assert.equal(requestedTop, 292);
  root.remove();
});
