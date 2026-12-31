import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const columnCard = await readFile(new URL('../src/components/EpubColumnCard.vue', import.meta.url), 'utf8');
const scrollChapter = await readFile(new URL('../src/components/EpubScrollChapter.vue', import.meta.url), 'utf8');
const webtoonView = await readFile(new URL('../src/components/WebtoonView.vue', import.meta.url), 'utf8');
const overlay = await readFile(new URL('../src/components/ReaderAnnotationOverlay.vue', import.meta.url), 'utf8');
const settingsDetail = await readFile(new URL('../src/components/SettingsReadingDetail.vue', import.meta.url), 'utf8');
const readerSettings = await readFile(new URL('../src/components/ReaderSettingsDrawer.vue', import.meta.url), 'utf8');

test('两种 EPUB Shadow DOM 宿主都把批注模式传给影子根样式', () => {
  for (const source of [columnCard, scrollChapter]) {
    assert.match(source, /:class="\{ 'is-annotating': annotations\.mode \}"/);
    assert.match(source, /useAnnotationStore/);
  }
});

test('滚动阅读在批注模式下保留原生长按菜单与系统文本选择', () => {
  const contextMenuStart = webtoonView.indexOf('function onNovelContextMenu');
  const contextMenuEnd = webtoonView.indexOf('\nfunction ', contextMenuStart + 1);
  const contextMenuBody = webtoonView.slice(contextMenuStart, contextMenuEnd);
  assert.match(contextMenuBody, /if \(annotations\.mode\) return;/);

  const dblClickStart = webtoonView.indexOf('function onNovelDblClick');
  const dblClickEnd = webtoonView.indexOf('\nfunction ', dblClickStart + 1);
  const dblClickBody = webtoonView.slice(dblClickStart, dblClickEnd);
  assert.match(dblClickBody, /if \(annotations\.mode\) return;/);
});

test('移动端触摸结束和系统长按菜单都会重新检查原生选区', () => {
  assert.match(overlay, /addEventListener\('touchend', scheduleSelectionSettled, true\)/);
  assert.match(overlay, /addEventListener\('contextmenu', onReaderContextMenu, true\)/);
});

test('批注模式阻止 Android 原生长按菜单遮住应用批注工具条', () => {
  const handlerStart = overlay.indexOf('function onReaderContextMenu');
  const handlerEnd = overlay.indexOf('\nfunction ', handlerStart + 1);
  const handlerBody = overlay.slice(handlerStart, handlerEnd);
  assert.match(handlerBody, /annotations\.mode/);
  assert.match(handlerBody, /event\.composedPath\?\.\(\)\.includes\(viewport\)/);
  assert.match(handlerBody, /event\.preventDefault\(\)/);
  assert.match(handlerBody, /scheduleSelectionSettled\(\)/);
});

test('Shadow Root 内部的选区变化也会触发批注工具条更新', () => {
  assert.match(overlay, /function readerShadowRoots\(\)/);
  assert.match(overlay, /root\.addEventListener\('selectionchange', scheduleSelection\)/);
  assert.match(overlay, /root\.addEventListener\('contextmenu', onReaderContextMenu, true\)/);
  assert.match(overlay, /syncShadowRootSelectionListeners\(\);/);
});

test('兼容只能通过组合选区读取 Shadow DOM 的 Android WebView', () => {
  assert.match(overlay, /function composedShadowRange/);
  assert.match(overlay, /getComposedRanges/);
  assert.match(overlay, /function currentTextRange\(\)/);
  assert.match(overlay, /}, 280\);/);
});

test('批注标记支持竖线、方框与无三种样式并在设置页和阅读设置中可选', () => {
  assert.match(overlay, /is-note-line/);
  assert.match(overlay, /is-note-box/);
  assert.match(overlay, /is-note-none/);
  assert.match(overlay, /settings\.annotationDecoration/);
  for (const source of [settingsDetail, readerSettings]) {
    assert.match(source, /t\('批注样式'\)/);
    assert.match(source, /annotationDecorationOptions/);
    assert.match(source, /settings\.setAnnotationDecoration/);
    assert.match(source, /t\('竖线'\)/);
    assert.match(source, /t\('方框'\)/);
    assert.match(source, /t\('无'\)/);
  }
});

test('翻页过程中隐藏批注层并在转场结束后重新定位，避免批注闪烁', () => {
  assert.match(overlay, /reader\.isPageTurnBusy\?\.\(\) === true/);
  assert.match(overlay, /pageTurnRecheckTimer/);
  assert.match(overlay, /schedulePageTurnSettledRefresh/);
  assert.match(overlay, /pageTurnSettleTimer/);
  assert.match(overlay, /sameAnnotationBoxes/);
  assert.match(overlay, /:key="`\$\{box\.id\}-\$\{index\}`"/);
});
