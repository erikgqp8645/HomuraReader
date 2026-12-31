import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  NodeFilter: window.NodeFilter
});

const {
  canonicalizeChineseText,
  convertChineseText,
  convertHtmlTextNodes,
  convertChapterForDisplay
} = await import('../src/services/chineseConversion.ts');
const { locateSearchPageInChapter } = await import('../src/services/bookSearchNavigation.ts');

test('简繁转换使用词组消歧并支持往返转换', () => {
  const traditional = convertChineseText('汉语软件里面头发', 'traditional');
  assert.equal(traditional, '漢語軟件裡面頭髮');
  assert.equal(convertChineseText(traditional, 'simplified'), '汉语软件里面头发');
  assert.equal(convertChineseText('原文不变', 'original'), '原文不变');
});

test('HTML 文本转换保留标签、属性、链接、脚本与原文', () => {
  const source = '<p title="里面" data-id="头发"><a href="里面.xhtml">软件</a><script>var x="里面";</script><span data-homura-no-convert>里面</span></p>';
  const converted = convertHtmlTextNodes(source, 'traditional');
  const host = document.createElement('div');
  host.innerHTML = converted;
  assert.equal(host.querySelector('p').getAttribute('title'), '里面');
  assert.equal(host.querySelector('p').dataset.id, '头发');
  assert.equal(host.querySelector('a').getAttribute('href'), '里面.xhtml');
  assert.equal(host.querySelector('a').textContent, '軟件');
  assert.equal(host.querySelector('script').textContent, 'var x="里面";');
  assert.equal(host.querySelector('[data-homura-no-convert]').textContent, '里面');
});

test('规范化字形空间等长且支持简繁互查，章节转换缓存感知内容变化', () => {
  const traditional = '著名著作，裡面頭髮';
  const simplified = '著名著作，里面头发';
  const a = canonicalizeChineseText(traditional);
  const b = canonicalizeChineseText(simplified);
  assert.equal(a, b);
  assert.equal(a.length, traditional.length);
  assert.equal(b.length, simplified.length);

  const chapter = { title: '第一章', htmlContent: '<p>软件</p>' };
  const converted = convertChapterForDisplay(chapter, 'traditional');
  assert.equal(converted.title, '第一章');
  assert.equal(converted.htmlContent, '<p>軟件</p>');
  chapter.htmlContent = '<p>头发</p>';
  assert.equal(convertChapterForDisplay(chapter, 'traditional').htmlContent, '<p>頭髮</p>');
});

test('繁体显示页面可用简体规范文案定位到正确页与页内偏移', () => {
  const pages = [
    { chapterIndex: 0, html: '<p>第一頁介紹漢語軟件。</p>' },
    { chapterIndex: 0, html: '<p>第二頁討論裡面頭髮與發現。</p>' }
  ];
  const target = canonicalizeChineseText('里面头发');
  const located = locateSearchPageInChapter(pages, 0, target, 10);
  assert.ok(located);
  assert.equal(located.pageOffset, 1);
  assert.equal(located.compactOffset, '第二页讨论里面头发'.length - target.length);
});
