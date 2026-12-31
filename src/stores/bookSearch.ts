/* ============================================================================
   HOMURA · 当前书籍正文搜索会话
   ----------------------------------------------------------------------------
   原文单元、Worker 与取消控制器保持在普通变量中；响应式状态只保存面板所需的
   小对象和命中快照，避免大段正文进入 Vue 深度代理。
   ========================================================================== */

import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { BookSearchWorkerClient, type WorkerSearchMatch } from '../services/bookSearchClient.ts';
import {
  buildSearchSnippet,
  compactOffsetAt,
  normalizeSearchQuery,
  pdfRectsForMatch,
  type BookSearchHit,
  type SearchTarget,
  type SearchTextUnit
} from '../services/bookSearchCore.ts';
import { extractBookSearchUnits } from '../services/bookSearchSource.ts';
import { canonicalizeChineseText, convertChineseText } from '../services/chineseConversion.ts';
import { useReaderStore } from './reader.ts';
import { useUiStore } from './ui.ts';

export type BookSearchStatus = 'idle' | 'scanning' | 'searching' | 'ready' | 'error';

interface CompactSearchHit {
  id: string;
  unitIndex: number;
  start: number;
  end: number;
}

export const useBookSearchStore = defineStore('bookSearch', () => {
  const reader = useReaderStore();
  const ui = useUiStore();

  const query = ref('');
  const status = ref<BookSearchStatus>('idle');
  const resultCount = ref(0);
  const resultVersion = ref(0);
  const activeIndex = ref(-1);
  const activeHit = shallowRef<BookSearchHit | null>(null);
  const activeTarget = shallowRef<SearchTarget | null>(null);
  const revealRevision = ref(0);
  const indexedUnits = ref(0);
  const sourceCompleted = ref(0);
  const sourceTotal = ref(0);
  const skippedSources = ref(0);
  const errorMessage = ref('');

  const units: SearchTextUnit[] = [];
  const unitIndexById = new Map<number, number>();
  let compactHits: CompactSearchHit[] = [];
  let client: BookSearchWorkerClient | null = null;
  let controller: AbortController | null = null;
  let bookId = '';
  let revision = 0;
  let extractionStarted = false;
  let extractionDone = false;
  let queryTimer: ReturnType<typeof setTimeout> | null = null;
  let indexSearchTimer: ReturnType<typeof setTimeout> | null = null;
  let layoutRelocationTimer: ReturnType<typeof setTimeout> | null = null;
  let searchSequence = 0;
  let selectionSequence = 0;
  let selectionInFlight = false;
  let retainCompactOnClose = false;

  const isOpen = computed(() => ui.searchOpen);
  const hasQuery = computed(() => Boolean(normalizeSearchQuery(query.value)));
  const canSearch = computed(() => {
    const book = reader.currentBook;
    if (!book) return false;
    if (book.format === 'pdf') return true;
    return book.type !== 'manga';
  });
  const activePosition = computed(() => activeIndex.value >= 0 ? activeIndex.value + 1 : 0);
  const scanning = computed(() => status.value === 'scanning' || status.value === 'searching');

  function clearTimers() {
    if (queryTimer) clearTimeout(queryTimer);
    if (indexSearchTimer) clearTimeout(indexSearchTimer);
    if (layoutRelocationTimer) clearTimeout(layoutRelocationTimer);
    queryTimer = null;
    indexSearchTimer = null;
    layoutRelocationTimer = null;
  }

  function clearResults() {
    searchSequence++;
    client?.cancel();
    compactHits = [];
    resultCount.value = 0;
    resultVersion.value++;
    activeIndex.value = -1;
    activeHit.value = null;
    activeTarget.value = null;
  }

  function resetSession() {
    clearTimers();
    controller?.abort();
    controller = null;
    client?.dispose();
    client = null;
    units.length = 0;
    unitIndexById.clear();
    bookId = '';
    revision++;
    extractionStarted = false;
    extractionDone = false;
    retainCompactOnClose = false;
    query.value = '';
    status.value = 'idle';
    indexedUnits.value = 0;
    sourceCompleted.value = 0;
    sourceTotal.value = 0;
    skippedSources.value = 0;
    errorMessage.value = '';
    searchSequence++;
    compactHits = [];
    resultCount.value = 0;
    resultVersion.value++;
    activeIndex.value = -1;
    activeHit.value = null;
    activeTarget.value = null;
  }

  function materializeHit(unit: SearchTextUnit, match: WorkerSearchMatch, unitIndex: number): BookSearchHit {
    const compactOffset = compactOffsetAt(unit.normalized.text, match.start);
    const compactText = unit.normalized.text.slice(match.start, match.end).replaceAll(' ', '');
    const snippet = buildSearchSnippet(unit.text, unit.normalized, match);
    const variant = reader.layoutConfig.scriptVariant;
    return {
      id: `${revision}:${unit.id}:${match.start}:${match.end}`,
      unitIndex,
      kind: unit.kind,
      chapterIndex: unit.chapterIndex,
      pageIndex: unit.pageIndex,
      chapterTitle: variant && variant !== 'original' ? convertChineseText(unit.chapterTitle, variant) : unit.chapterTitle,
      compactText,
      compactOffset,
      pageNumber: unit.kind === 'pdf' && Number.isInteger(unit.pageIndex) ? Number(unit.pageIndex) + 1 : undefined,
      snippet: variant && variant !== 'original'
        ? {
            before: convertChineseText(snippet.before, variant),
            match: convertChineseText(snippet.match, variant),
            after: convertChineseText(snippet.after, variant)
          }
        : snippet,
      pdfRects: unit.kind === 'pdf' ? pdfRectsForMatch(unit, match) : undefined
    };
  }

  function materializeCompactHit(record: CompactSearchHit) {
    const unit = units[record.unitIndex];
    if (!unit) return null;
    return materializeHit(unit, { unitId: unit.id, start: record.start, end: record.end }, record.unitIndex);
  }

  function getHits(start: number, count: number): BookSearchHit[] {
    // 显式读取版本，让调用方的 computed 随增量结果更新。
    void resultVersion.value;
    const hits: BookSearchHit[] = [];
    const end = Math.min(compactHits.length, start + Math.max(0, count));
    for (let index = Math.max(0, start); index < end; index++) {
      const hit = materializeCompactHit(compactHits[index]);
      if (hit) hits.push(hit);
    }
    return hits;
  }

  function runSearch() {
    const normalizedQuery = canonicalizeChineseText(normalizeSearchQuery(query.value));
    if (!normalizedQuery || !client || !units.length) {
      if (!normalizedQuery) {
        compactHits = [];
        resultCount.value = 0;
        resultVersion.value++;
        activeIndex.value = -1;
        status.value = 'idle';
      } else if (extractionDone) {
        compactHits = [];
        resultCount.value = 0;
        resultVersion.value++;
        status.value = 'ready';
      }
      return;
    }

    const sequence = ++searchSequence;
    const unitIds = units.map(unit => unit.id);
    let round: CompactSearchHit[] = [];
    const previousActiveId = activeHit.value?.id || '';
    status.value = 'searching';
    errorMessage.value = '';
    client.search(normalizedQuery, unitIds, {
      onBatch: batch => {
        if (sequence !== searchSequence || bookId !== reader.currentBook?.id) return;
        for (const match of batch) {
          const unitIndex = unitIndexById.get(match.unitId);
          if (unitIndex !== undefined) {
            const unit = units[unitIndex];
            if (unit) {
              round.push({
                id: `${revision}:${unit.id}:${match.start}:${match.end}`,
                unitIndex,
                start: match.start,
                end: match.end
              });
            }
          }
        }
        compactHits = round.slice();
        resultCount.value = compactHits.length;
        resultVersion.value++;
        if (previousActiveId) {
          const nextIndex = compactHits.findIndex(hit => hit.id === previousActiveId);
          if (nextIndex >= 0) activeIndex.value = nextIndex;
        }
      },
      onProgress: () => {
        // 结果批次本身就是进度；扫描章节状态由提取阶段单独显示。
      },
      onDone: () => {
        if (sequence !== searchSequence) return;
        const selectedId = activeHit.value?.id || '';
        if (selectedId) {
          const index = compactHits.findIndex(hit => hit.id === selectedId);
          if (index < 0) clearActive();
          else activeIndex.value = index;
        }
        status.value = extractionDone ? 'ready' : 'searching';
      },
      onError: error => {
        if (sequence !== searchSequence) return;
        errorMessage.value = error instanceof Error ? error.message : String(error);
        status.value = 'error';
      }
    });
  }

  function scheduleSearch(delay = 90) {
    if (queryTimer) clearTimeout(queryTimer);
    queryTimer = setTimeout(() => {
      queryTimer = null;
      runSearch();
    }, delay);
  }

  function scheduleIndexRefresh() {
    if (indexSearchTimer || !normalizeSearchQuery(query.value)) return;
    indexSearchTimer = setTimeout(() => {
      indexSearchTimer = null;
      if (normalizeSearchQuery(query.value) && bookId === reader.currentBook?.id) runSearch();
    }, 240);
  }

  async function startExtraction() {
    if (extractionStarted) return;
    const book = reader.currentBook;
    if (!book || !canSearch.value) return;
    extractionStarted = true;
    extractionDone = false;
    bookId = book.id;
    revision++;
    controller = new AbortController();
    client = new BookSearchWorkerClient();
    status.value = 'scanning';
    sourceTotal.value = book.format === 'pdf'
      ? Math.max(0, Number((book.pdfDoc as { numPages?: number } | undefined)?.numPages) || 0)
      : (book.chapters?.length || 0);

    try {
      await extractBookSearchUnits(book, {
        signal: controller.signal,
        ensureChapter: reader.ensureChmChapterReady,
        onUnit: unit => {
          if (controller?.signal.aborted || bookId !== reader.currentBook?.id) return;
          const index = units.length;
          units.push(unit);
          unitIndexById.set(unit.id, index);
          indexedUnits.value = units.length;
          client?.addUnits([{
            id: unit.id,
            normalized: unit.normalized.text
          }]);
          scheduleIndexRefresh();
        },
        onProgress: progress => {
          if (controller?.signal.aborted) return;
          sourceCompleted.value = progress.completed;
          sourceTotal.value = progress.total;
          skippedSources.value = progress.skipped;
        }
      });
      if (controller?.signal.aborted) return;
      extractionDone = true;
      if (normalizeSearchQuery(query.value)) runSearch();
      else status.value = 'idle';
    } catch (error) {
      if (controller?.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
      errorMessage.value = error instanceof Error ? error.message : String(error);
      extractionDone = true;
      status.value = 'error';
    }
  }

  watch(query, value => {
    clearResults();
    errorMessage.value = '';
    if (!normalizeSearchQuery(value)) {
      status.value = 'idle';
      return;
    }
    if (!canSearch.value) {
      status.value = 'idle';
      return;
    }
    void startExtraction();
    if (!extractionDone) status.value = 'scanning';
    if (units.length) scheduleSearch();
  });

  watch(() => reader.currentBook?.id, nextId => {
    if (bookId && nextId !== bookId) resetSession();
  });

  watch(() => ui.searchOpen, open => {
    if (open) return;
    if (retainCompactOnClose) {
      retainCompactOnClose = false;
      return;
    }
    clearActive();
  }, { flush: 'sync' });

  function clearActive() {
    activeHit.value = null;
    activeTarget.value = null;
    activeIndex.value = -1;
  }

  async function select(index: number) {
    const normalizedIndex = compactHits.length
      ? ((Math.trunc(index) % compactHits.length) + compactHits.length) % compactHits.length
      : -1;
    const hit = normalizedIndex >= 0 ? materializeCompactHit(compactHits[normalizedIndex]) : null;
    if (!hit) return false;
    const selection = ++selectionSequence;
    selectionInFlight = true;
    activeIndex.value = normalizedIndex;
    activeHit.value = hit;
    activeTarget.value = null;
    try {
      const location = await reader.jumpToSearchResult({
        chapterIndex: hit.chapterIndex,
        pageIndex: hit.pageIndex,
        compactText: hit.compactText,
        compactOffset: hit.compactOffset,
        requiresColumn: false
      });
      if (!location || activeHit.value?.id !== hit.id || selection !== selectionSequence) return false;
      activeTarget.value = {
        bookId: bookId,
        revision,
        kind: hit.kind,
        chapterIndex: hit.chapterIndex,
        pageIndex: hit.kind === 'pdf' ? hit.pageIndex : location.pageIndex,
        compactText: hit.compactText.slice(0, Math.max(1, location.matchLength)),
        compactOffset: location.compactOffset,
        wholeChapter: location.wholeChapter,
        requiresColumn: location.requiresColumn,
        pdfRects: hit.pdfRects
      };
      revealRevision.value++;
      return true;
    } finally {
      if (selection === selectionSequence) selectionInFlight = false;
    }
  }

  function step(direction: 1 | -1) {
    if (!compactHits.length) return Promise.resolve(false);
    const base = activeIndex.value < 0 ? (direction > 0 ? -1 : 0) : activeIndex.value;
    return select(base + direction);
  }

  function retainHighlightWhenCompactPanelCloses() {
    retainCompactOnClose = true;
  }

  function revealActive() {
    if (activeTarget.value) revealRevision.value++;
  }

  function closePanel() {
    retainCompactOnClose = false;
    ui.closeSearch();
  }

  function endSearch() {
    clearResults();
    query.value = '';
    ui.closeSearch();
  }

  function openSearch() {
    if (!reader.currentBook) return;
    ui.openSearch();
  }

  function scheduleActiveRelocation(delay: number) {
    if (!activeHit.value || selectionInFlight) return;
    if (layoutRelocationTimer) clearTimeout(layoutRelocationTimer);
    layoutRelocationTimer = setTimeout(() => {
      layoutRelocationTimer = null;
      if (activeHit.value && !selectionInFlight) void select(activeIndex.value);
    }, delay);
  }

  function onViewportResize() {
    scheduleActiveRelocation(320);
  }

  watch(
    () => [
      reader.layoutConfig.direction,
      reader.layoutConfig.fontSize,
      reader.layoutConfig.pageMargin,
      reader.layoutConfig.pageMarginLeft,
      reader.layoutConfig.pageMarginRight,
      reader.layoutConfig.spread,
      reader.layoutConfig.verticalText,
      reader.layoutConfig.readingStyle,
      reader.layoutConfig.scriptVariant,
      reader.layoutConfig.followBookLayout
    ],
    () => {
      scheduleActiveRelocation(200);
    }
  );

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onViewportResize, { passive: true });
    onScopeDispose(() => window.removeEventListener('resize', onViewportResize));
  }

  return {
    query,
    status,
    resultCount,
    resultVersion,
    activeIndex,
    activeHit,
    activeTarget,
    revealRevision,
    indexedUnits,
    sourceCompleted,
    sourceTotal,
    skippedSources,
    errorMessage,
    isOpen,
    hasQuery,
    canSearch,
    activePosition,
    scanning,
    getHits,
    openSearch,
    closePanel,
    endSearch,
    select,
    step,
    revealActive,
    retainHighlightWhenCompactPanelCloses,
    resetSession
  };
});
