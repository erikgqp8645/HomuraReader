<template>
  <div class="reader-search-compact-bar" role="status" aria-live="polite">
    <button
      type="button"
      class="reader-search-compact-count"
      :aria-label="t('打开正文搜索')"
      @click="search.openSearch()"
    >
      <MdIcon name="search" :size="16" />
      <span class="font-mono tabular-nums">{{ search.activePosition }} / {{ search.resultCount }}</span>
    </button>
    <span class="reader-search-compact-divider" aria-hidden="true"></span>
    <MdIconButton
      type="button"
      class="md-icon-button reader-search-compact-button is-prev"
      :disabled="search.resultCount < 2"
      :aria-label="t('上一个匹配')"
      @click="search.step(-1)"
    >
      <MdIcon name="chevron_left" />
    </MdIconButton>
    <MdIconButton
      type="button"
      class="md-icon-button reader-search-compact-button is-next"
      :disabled="search.resultCount < 2"
      :aria-label="t('下一个匹配')"
      @click="search.step(1)"
    >
      <MdIcon name="chevron_right" />
    </MdIconButton>
    <MdIconButton
      type="button"
      class="md-icon-button reader-search-compact-button"
      :aria-label="t('结束正文搜索')"
      @click="search.endSearch()"
    >
      <MdIcon name="close" />
    </MdIconButton>
  </div>
</template>

<script setup lang="ts">
import { useBookSearchStore } from '../stores/bookSearch.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';

const { t } = useI18n();
const search = useBookSearchStore();
</script>

<style scoped>
.reader-search-compact-bar {
  position: absolute;
  left: 50%;
  bottom: max(18px, calc(env(safe-area-inset-bottom) + 12px));
  z-index: 44;
  display: flex;
  align-items: center;
  gap: 1px;
  min-height: 44px;
  padding: 3px 5px 3px 7px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 72%, transparent);
  border-radius: 24px;
  background: color-mix(in oklab, var(--md-surface-container-high) 94%, transparent);
  color: var(--md-on-surface);
  box-shadow: 0 8px 26px color-mix(in oklab, var(--md-shadow-color-soft) 20%, transparent);
  backdrop-filter: blur(18px);
  transform: translateX(-50%);
}

.reader-search-compact-count {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 10px 0 5px;
  border: 0;
  border-radius: 18px;
  background: transparent;
  color: inherit;
  font-size: 12px;
}

.reader-search-compact-count:focus-visible,
.reader-search-compact-button:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.reader-search-compact-divider {
  width: 1px;
  height: 20px;
  margin: 0 3px;
  background: var(--md-outline-variant);
}

.reader-search-compact-button {
  width: 36px;
  height: 36px;
  color: var(--md-on-surface-variant);
}

.reader-search-compact-button.is-prev :deep(.md3-icon),
.reader-search-compact-button.is-next :deep(.md3-icon) {
  transform: rotate(90deg);
}
</style>
