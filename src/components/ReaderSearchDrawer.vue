<template>
  <MobileBottomSheet
    ref="sheet"
    reader
    side="right"
    tall
    :open="search.isOpen"
    panel-id="reader-search-drawer"
    title-id="reader-search-title"
    :title="t('搜索本书')"
    :close-label="t('关闭正文搜索')"
    body-class="reader-search-body"
    @close="closePanel"
    @cancel="closePanel"
    @opened="focusInput"
  >
    <template #status>
      <div class="reader-search-summary" aria-live="polite">
        <MdIcon :name="search.scanning ? 'sync' : 'search'" :size="16" :class="{ 'is-spinning': search.scanning }" />
        <span>{{ summaryText }}</span>
      </div>
    </template>

    <section class="reader-search-panel" :aria-label="t('搜索当前书籍正文')">
      <div class="reader-search-field" role="search" data-sheet-no-drag>
        <MdIcon name="search" :size="19" />
        <input
          ref="inputRef"
          :value="search.query"
          type="search"
          inputmode="search"
          enterkeyhint="next"
          autocomplete="off"
          :disabled="!search.canSearch"
          :placeholder="t('搜索本书正文…')"
          :aria-label="t('搜索当前书籍正文')"
          @input="onInput"
          @keydown="onInputKeydown"
        />
        <button
          v-if="search.query"
          type="button"
          class="reader-search-clear"
          :aria-label="t('清空搜索')"
          @click="clearQuery"
        >
          <MdIcon name="close" :size="17" />
        </button>
      </div>

      <div v-if="!search.canSearch" class="reader-search-state">
        <MdIcon name="search" :size="30" />
        <p>{{ t('此格式没有可搜索的正文') }}</p>
      </div>

      <div v-else-if="search.errorMessage" class="reader-search-state is-error" role="alert">
        <MdIcon name="error" :size="28" />
        <p>{{ t('正文搜索失败') }}</p>
        <small>{{ search.errorMessage }}</small>
      </div>

      <div v-else-if="!search.hasQuery" class="reader-search-state is-intro">
        <M3Shape name="cookie-12" :size="54" icon="search" :icon-size="24" tone="primary" />
        <p>{{ t('输入关键词搜索整本书') }}</p>
        <small>{{ t('支持跨章节、跨换行匹配，排版变化后仍可定位到原文') }}</small>
      </div>

      <div v-else-if="!search.resultCount && search.scanning" class="reader-search-state">
        <MdIcon name="history" :size="28" class="is-pulsing" />
        <p>{{ t('正在搜索…') }}</p>
        <small>{{ scanText }}</small>
      </div>

      <div v-else-if="!search.resultCount && search.status === 'ready'" class="reader-search-state">
        <MdIcon name="search" :size="30" />
        <p>{{ noResultText }}</p>
      </div>

      <template v-else-if="search.resultCount">
        <p v-if="search.skippedSources > 0" class="reader-search-warning">
          <MdIcon name="warning" :size="16" />
          <span>{{ t('有 {0} 个章节或页面无法读取，结果可能不完整', { 0: search.skippedSources }) }}</span>
        </p>
        <ol class="reader-search-results" :aria-label="t('搜索结果')">
          <li v-for="(hit, index) in visibleHits" :key="hit.id">
            <button
              type="button"
              class="reader-search-result"
              :class="{ 'is-active': search.activeIndex === index }"
              :aria-current="search.activeIndex === index ? 'true' : undefined"
              @click="choose(index)"
            >
              <span class="reader-search-result-meta">
                <span class="reader-search-result-number font-mono tabular-nums">{{ index + 1 }}</span>
                <span class="reader-search-result-title">{{ resultLabel(hit) }}</span>
              </span>
              <span class="reader-search-result-snippet">
                <span>{{ hit.snippet.before }}</span><mark>{{ hit.snippet.match }}</mark><span>{{ hit.snippet.after }}</span>
              </span>
              <MdIcon name="chevron_right" :size="17" class="reader-search-result-arrow" />
            </button>
          </li>
        </ol>
        <button
          v-if="visibleHits.length < search.resultCount"
          type="button"
          class="md-text-button reader-search-more"
          @click="visibleLimit += RESULT_PAGE_SIZE"
        >
          {{ t('显示更多结果') }}
        </button>
      </template>
    </section>

    <template v-if="search.resultCount" #footer>
      <div class="reader-search-actions">
        <button type="button" class="md-tonal-button" :disabled="search.resultCount < 2" @click="search.step(-1)">
          <MdIcon name="chevron_left" :size="18" />
          <span>{{ t('上一个匹配') }}</span>
        </button>
        <span class="reader-search-action-count font-mono tabular-nums" aria-live="polite">
          {{ search.activePosition || '–' }} / {{ search.resultCount }}
        </span>
        <button type="button" class="md-filled-button" :disabled="search.resultCount < 2" @click="search.step(1)">
          <span>{{ t('下一个匹配') }}</span>
          <MdIcon name="chevron_right" :size="18" />
        </button>
      </div>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useBookSearchStore } from '../stores/bookSearch.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useI18n } from '../composables/useI18n.ts';
import type { BookSearchHit } from '../services/bookSearchCore.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import M3Shape from './M3Shape.vue';
import MdIcon from './MdIcon.vue';

const RESULT_PAGE_SIZE = 60;
const { t } = useI18n();
const search = useBookSearchStore();
const reader = useReaderStore();
const { isCompact } = useViewport();
const inputRef = shallowRef<HTMLInputElement | null>(null);
const visibleLimit = ref(RESULT_PAGE_SIZE);

const visibleHits = computed(() => search.getHits(0, visibleLimit.value));
const scanText = computed(() => t('正在读取可搜索内容 {0} / {1}', {
  0: search.sourceCompleted,
  1: search.sourceTotal || '…'
}));
const summaryText = computed(() => {
  if (!search.canSearch) return t('当前格式不支持正文搜索');
  if (search.scanning) return t('正在建立本书搜索 · {0} 个匹配', { 0: search.resultCount });
  if (!search.hasQuery || search.status === 'idle') return t('搜索整本书');
  if (search.skippedSources > 0 && search.status === 'ready') {
    return t('{0} 个匹配 · {1} 项未读取', { 0: search.resultCount, 1: search.skippedSources });
  }
  return t('{0} 个匹配', { 0: search.resultCount });
});
const noResultText = computed(() => {
  if (!search.indexedUnits) {
    return reader.currentBook?.format === 'pdf'
      ? t('这本 PDF 没有可搜索的文字层')
      : t('这本书没有可搜索的正文');
  }
  return t('未找到匹配内容');
});

function resultLabel(hit: BookSearchHit) {
  if (hit.kind === 'pdf') return t('第 {0} 页', { 0: hit.pageNumber });
  return hit.chapterTitle || t('第 {0} 章', { 0: Number(hit.chapterIndex ?? 0) + 1 });
}

function onInput(event: Event) {
  search.query = (event.target as HTMLInputElement).value;
}

function clearQuery() {
  search.query = '';
  inputRef.value?.focus();
}

function focusInput() {
  void nextTick(() => inputRef.value?.focus({ preventScroll: true }));
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    void search.step(event.shiftKey ? -1 : 1);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    void closePanel();
  }
}

async function choose(index: number) {
  const selected = await search.select(index);
  if (!selected || !isCompact.value) return;
  await closePanel();
}

async function closePanel() {
  if (isCompact.value && search.activeHit) search.retainHighlightWhenCompactPanelCloses();
  search.closePanel();
  await nextTick();
  requestAnimationFrame(() => search.revealActive());
}

watch(() => search.query, () => {
  visibleLimit.value = RESULT_PAGE_SIZE;
});

watch(() => search.isOpen, open => {
  if (open) focusInput();
});

watch(() => search.activeIndex, async index => {
  if (index < 0) return;
  if (index >= visibleLimit.value) {
    visibleLimit.value = Math.ceil((index + 1) / RESULT_PAGE_SIZE) * RESULT_PAGE_SIZE;
  }
  await nextTick();
  document.querySelector('#reader-search-drawer .reader-search-result.is-active')
    ?.scrollIntoView({ block: 'nearest' });
});
</script>

<style scoped>
.reader-search-summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
}

.reader-search-summary .is-spinning {
  animation: reader-search-spin 1s linear infinite;
}

.reader-search-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 100%;
  padding: 12px 12px 18px;
}

.reader-search-field {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 46px;
  padding: 0 8px 0 14px;
  border: 1px solid transparent;
  border-radius: 16px;
  background: var(--md-surface-container-high);
  color: var(--md-on-surface-variant);
}

.reader-search-field:focus-within {
  border-color: var(--md-primary);
  background: var(--md-surface-container-highest);
  outline: 2px solid color-mix(in oklab, var(--md-primary) 18%, transparent);
}

.reader-search-field input {
  width: 0;
  min-width: 0;
  min-height: 44px;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 16px;
}

.reader-search-field input::placeholder {
  color: var(--md-on-surface-variant);
  opacity: 0.82;
}

.reader-search-field input::-webkit-search-cancel-button {
  display: none;
}

.reader-search-clear {
  display: inline-flex;
  width: 32px;
  height: 32px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
}

.reader-search-clear:hover,
.reader-search-clear:focus-visible {
  background: var(--md-surface-container-highest);
  color: var(--md-on-surface);
}

.reader-search-clear:focus-visible {
  outline: 2px solid var(--md-primary);
}

.reader-search-state {
  display: flex;
  min-height: 240px;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px 18px;
  color: var(--md-on-surface-variant);
  text-align: center;
}

.reader-search-state p {
  margin: 0;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 600;
}

.reader-search-state small {
  max-width: 280px;
  font-size: 11px;
  line-height: 1.55;
}

.reader-search-state.is-error {
  color: var(--md-error);
}

.reader-search-state.is-intro {
  gap: 12px;
}

.reader-search-state .is-pulsing {
  animation: reader-search-pulse 1.4s ease-in-out infinite;
}

.reader-search-warning {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 0;
  padding: 9px 10px;
  border-radius: 10px;
  background: color-mix(in oklab, var(--md-tertiary-container) 72%, transparent);
  color: var(--md-on-tertiary-container);
  font-size: 11px;
  line-height: 1.45;
}

.reader-search-warning :deep(.md3-icon) {
  flex: none;
  margin-top: 1px;
}

.reader-search-results {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.reader-search-result {
  position: relative;
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 7px;
  padding: 12px 38px 12px 12px;
  border: 1px solid transparent;
  border-radius: 14px;
  background: var(--md-surface-container-low);
  color: var(--md-on-surface);
  text-align: left;
}

.reader-search-result:hover {
  background: var(--md-surface-container);
}

.reader-search-result.is-active {
  border-color: color-mix(in oklab, var(--md-primary) 56%, transparent);
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.reader-search-result:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.reader-search-result-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.reader-search-result-number {
  display: inline-flex;
  min-width: 24px;
  height: 20px;
  align-items: center;
  justify-content: center;
  padding: 0 5px;
  border-radius: 10px;
  background: color-mix(in oklab, var(--md-primary) 13%, transparent);
  color: var(--md-primary);
  font-size: 10px;
}

.reader-search-result-title {
  overflow: hidden;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reader-search-result.is-active .reader-search-result-title {
  color: inherit;
  opacity: 0.86;
}

.reader-search-result-snippet {
  display: -webkit-box;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.58;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow-wrap: anywhere;
}

.reader-search-result-snippet mark {
  padding: 1px 2px;
  border-radius: 3px;
  background: color-mix(in oklab, var(--md-primary) 26%, transparent);
  color: inherit;
  font-weight: 700;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.reader-search-result-arrow {
  position: absolute;
  top: 50%;
  right: 11px;
  color: var(--md-on-surface-variant);
  transform: translateY(-50%);
}

.reader-search-more {
  align-self: center;
}

.reader-search-actions {
  display: grid;
  width: 100%;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 8px;
}

.reader-search-actions button {
  min-width: 0;
  gap: 2px;
  padding-inline: 10px;
}

.reader-search-action-count {
  min-width: 52px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  text-align: center;
}

@keyframes reader-search-spin {
  to { transform: rotate(360deg); }
}

@keyframes reader-search-pulse {
  50% { opacity: 0.42; }
}

@media (min-width: 900px) {
  .reader-search-field input {
    font-size: 13px;
  }

  .reader-search-panel {
    padding: 14px 16px 20px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .reader-search-summary .is-spinning,
  .reader-search-state .is-pulsing {
    animation: none;
  }
}
</style>
