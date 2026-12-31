import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  NodeFilter: window.NodeFilter,
  Element: window.Element
});

const { decorateClassicPunctuationHtml } = await import('../src/services/classicTypography.ts');
const { resolveReaderMetrics, resolveProseStyle } = await import('../src/services/readerLayout.ts');

test('古籍朱砂标点只包裹句读，保持原文、标签属性与代码块不变且可重复执行', () => {
  const source = '<p title="甲，乙" id="p1">子曰：学而时习之，不亦说乎？</p><pre>代码，保持</pre>';
  const decorated = decorateClassicPunctuationHtml(source);
  const host = document.createElement('div');
  host.innerHTML = decorated;
  assert.equal(host.textContent, '子曰：学而时习之，不亦说乎？代码，保持');
  assert.equal(host.querySelector('p').getAttribute('title'), '甲，乙');
  assert.equal(host.querySelector('p').id, 'p1');
  assert.equal(host.querySelectorAll('.reader-classic-punct').length, 3);
  assert.equal(host.querySelector('pre .reader-classic-punct'), null);
  assert.equal(decorateClassicPunctuationHtml(decorated), decorated);
});

test('古籍版式为版框让出正文内边距，并把版式与字形模式暴露给渲染层', () => {
  const base = { direction: 'rtl', verticalText: true, spread: 1, fontSize: 20, fontFamily: 'song' };
  const modern = resolveReaderMetrics({ width: 390, height: 760, layout: base, compact: true });
  const classic = resolveReaderMetrics({ width: 390, height: 760, layout: { ...base, readingStyle: 'classic' }, compact: true });
  assert.equal(classic.textWidth, modern.textWidth);
  assert.ok(classic.frameInset > 0);
  assert.equal(classic.proseWidth, classic.textWidth - classic.frameInset * 2);
  assert.equal(classic.proseHeight, classic.textHeight - classic.frameInset * 2);
  assert.equal(modern.frameInset, 0);
  const style = resolveProseStyle({ ...base, readingStyle: 'classic' });
  assert.equal(style['--reader-reading-style'], 'classic');
  assert.equal(style['--reader-writing-mode'], 'vertical-rl');
  assert.match(style['--reader-column-pitch'], /px$/);
});
