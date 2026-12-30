import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSearchSnippet,
  compactOffsetAt,
  compactSearchText,
  findCompactTargetPosition,
  findSearchMatches,
  locateCompactTargetAcrossPages,
  normalizeSearchQuery,
  normalizeSearchText,
  pdfRectsForMatch
} from '../src/services/bookSearchCore.ts';
import { extractBookSearchUnits } from '../src/services/bookSearchSource.ts';
import { locateSearchPageInChapter } from '../src/services/bookSearchNavigation.ts';
import { BookSearchWorkerClient } from '../src/services/bookSearchClient.ts';

test('正文搜索忽略大小写、全半角与排版空白', () => {
  const normalized = normalizeSearchText('ＡＢＣ\n  Café\t１２３');
  assert.equal(normalized.text, 'abc café 123');
  assert.equal(normalizeSearchQuery('  ＡＢＣ   café '), 'abc café');
  assert.equal(normalizeSearchQuery('   '), '');
});

test('兼容字符展开后仍映射到原始片段并忽略空白', () => {
  const source = '前言 ﬃle  世界';
  const normalized = normalizeSearchText(source);
  const [match] = findSearchMatches(normalized.text, normalizeSearchQuery('FFILE 世'));
  assert.ok(match);
  const snippet = buildSearchSnippet(source, normalized, match, 10);
  assert.equal(snippet.match, 'ﬃle 世');
  assert.equal(snippet.before, '前言 ');
  assert.equal(snippet.after, '界');
});

test('命中不重叠且紧凑偏移可用于跨页定位', () => {
  const normalized = normalizeSearchText('banana banana');
  const matches = findSearchMatches(normalized.text, 'ana');
  assert.deepEqual(matches.map(match => match.start), [1, 8]);
  assert.equal(compactOffsetAt(normalized.text, matches[1].start), 7);
  const pages = ['ban', 'ana', 'banana'];
  assert.deepEqual(locateCompactTargetAcrossPages(pages, 'banana', 7), {
    pageIndex: 2,
    localOffset: 0,
    absoluteOffset: 6
  });
});

test('重复短语在排版偏移变化后选择预期位置附近的命中', () => {
  const compact = '前文甲目标后文乙目标末尾';
  assert.equal(findCompactTargetPosition(compact, '目标', 8), 8);
  assert.equal(findCompactTargetPosition(compact, '目标', 0), 3);
  assert.equal(findCompactTargetPosition(compact, '不存在', 0), -1);
  assert.equal(compactSearchText('甲 乙　丙'), '甲乙丙');
});

test('PDF 命中按文字项映射为归一化高亮矩形', () => {
  const text = 'Alpha beta gamma';
  const normalized = normalizeSearchText(text);
  const match = findSearchMatches(normalized.text, 'beta')[0];
  const unit = {
    id: 1,
    kind: 'pdf',
    pageIndex: 0,
    chapterTitle: '',
    text,
    normalized,
    compactText: 'Alphabeta gamma'.replaceAll(' ', ''),
    pdfItems: [
      { textStart: 0, textEnd: 5, rect: { x: 0.1, y: 0.2, width: 0.2, height: 0.03 }, direction: 'ltr' },
      { textStart: 6, textEnd: 10, rect: { x: 0.4, y: 0.2, width: 0.16, height: 0.03 }, direction: 'ltr' },
      { textStart: 11, textEnd: 16, rect: { x: 0.7, y: 0.2, width: 0.2, height: 0.03 }, direction: 'ltr' }
    ]
  };
  const rects = pdfRectsForMatch(unit, match);
  assert.equal(rects.length, 1);
  assert.ok(rects[0].x >= 0.4 && rects[0].x < 0.45);
  assert.ok(rects[0].width > 0.1 && rects[0].width <= 0.16);
});

test('章节正文提取与分页定位共用紧凑偏移', async () => {
  const book = {
    id: 'search-test',
    title: '测试',
    type: 'novel',
    format: 'txt',
    chapters: [
      { title: '第一章', htmlContent: '<p>Alpha <em>beta</em> gamma。</p><script>secret</script>' },
      { title: '第二章', htmlContent: '<p>第二段内容。</p>' }
    ]
  };
  const extracted = [];
  const progress = [];
  await extractBookSearchUnits(book, {
    onUnit: unit => extracted.push(unit),
    onProgress: value => progress.push(value)
  });
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].text, 'Alpha beta gamma。');
  assert.equal(extracted[0].normalized.text, 'alpha beta gamma。');
  assert.deepEqual(progress.at(-1), { completed: 2, total: 2, skipped: 0 });

  const pages = [
    { chapterIndex: 0, pageNumber: 1, html: '<p>Alpha beta</p>' },
    { chapterIndex: 0, pageNumber: 2, html: '<p>gamma。</p>' }
  ];
  assert.deepEqual(locateSearchPageInChapter(pages, 0, 'gamma', 10), {
    pageOffset: 1,
    compactOffset: 0,
    wholeChapter: false,
    requiresColumn: false,
    matchLength: 5
  });
  const splitPages = [
    { chapterIndex: 0, pageNumber: 1, html: '<p>Alpha be</p>' },
    { chapterIndex: 0, pageNumber: 2, html: '<p>ta gamma。</p>' }
  ];
  assert.deepEqual(locateSearchPageInChapter(splitPages, 0, 'beta', 5), {
    pageOffset: 0,
    compactOffset: 5,
    wholeChapter: false,
    requiresColumn: false,
    matchLength: 2
  });
});

test('PDF 提取按文字层分页，空页不产生可搜索单元', async () => {
  const pages = [
    {
      getViewport: () => ({
        width: 600,
        height: 800,
        convertToViewportPoint: (x, y) => [x, 800 - y]
      }),
      getTextContent: async () => ({
        items: [
          { str: 'Hello', transform: [12, 0, 0, 12, 40, 760], width: 30, height: 10, hasEOL: true },
          { str: 'world', transform: [12, 0, 0, 12, 40, 740], width: 28, height: 10 }
        ]
      })
    },
    {
      getViewport: () => ({ width: 600, height: 800 }),
      getTextContent: async () => ({ items: [] })
    }
  ];
  const extracted = [];
  const result = await extractBookSearchUnits({
    id: 'pdf',
    title: 'PDF',
    type: 'manga',
    format: 'pdf',
    pdfDoc: { numPages: 2, getPage: async page => pages[page - 1] }
  }, { onUnit: unit => extracted.push(unit) });
  assert.equal(result.units, 2);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].pageIndex, 0);
  assert.match(extracted[0].normalized.text, /hello world/);
  assert.equal(extracted[0].pdfItems.length, 2);
});

test('搜索会话在 Worker 不可用时仍分片执行，并忽略已过时的查询', async () => {
  const client = new BookSearchWorkerClient();
  client.addUnits(Array.from({ length: 24 }, (_, index) => ({
    id: index + 1,
    normalized: index === 20 ? 'latest needle' : `old text ${index}`
  })));
  let staleDone = false;
  const stale = new Promise(resolve => {
    client.search('old text', Array.from({ length: 24 }, (_, index) => index + 1), {
      onBatch() {},
      onProgress() {},
      onDone() {
        staleDone = true;
        resolve();
      },
      onError: error => assert.fail(error)
    });
  });
  const found = [];
  await new Promise((resolve, reject) => {
    client.search('needle', Array.from({ length: 24 }, (_, index) => index + 1), {
      onBatch: matches => found.push(...matches),
      onProgress() {},
      onDone: resolve,
      onError: reject
    });
  });
  await Promise.race([stale, new Promise(resolve => setTimeout(resolve, 20))]);
  assert.equal(staleDone, false);
  assert.deepEqual(found, [{ unitId: 21, start: 7, end: 13 }]);
  client.dispose();
});
