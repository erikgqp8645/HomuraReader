<template>
  <div class="reader-search-highlight" :data-book-id="search.activeTarget?.bookId" aria-hidden="true">
    <i
      v-for="(box, index) in boxes"
      :key="`${search.activeHit?.id || ''}-${index}`"
      class="reader-search-highlight-rect"
      :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"
    ></i>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef, watch, type PropType } from 'vue';
import { useBookSearchStore } from '../stores/bookSearch.ts';
import { useReaderStore } from '../stores/reader.ts';
import {
  scrollSearchMatchIntoView,
  resolveTextSearchMatch,
  searchRectsToOverlay
} from '../services/bookSearchHighlight.ts';
import type { SearchPdfRect } from '../services/bookSearchCore.ts';

const props = defineProps({
  viewport: { type: Object as PropType<HTMLElement | null>, default: null }
});

interface OverlayBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const search = useBookSearchStore();
const reader = useReaderStore();
const boxes = shallowRef<OverlayBox[]>([]);
let observer: MutationObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let frame = 0;
let disposed = false;
const retryTimers: Array<ReturnType<typeof setTimeout>> = [];

function clearRetryTimers() {
  for (const timer of retryTimers.splice(0)) clearTimeout(timer);
}

function pdfOverlayBoxes(targetPageIndex: number, viewport: HTMLElement, viewportRect: DOMRect, rects: SearchPdfRect[]) {
  const image = viewport.querySelector<HTMLImageElement>(
    `img[data-reader-page-index="${targetPageIndex}"]`
  );
  if (!image) return [];
  const imageRect = image.getBoundingClientRect();
  if (reader.layoutConfig.direction === 'vertical' && imageRect.height > 0 && (
    imageRect.bottom < viewportRect.top
    || imageRect.top > viewportRect.bottom
  )) {
    const scrollRoot = image.closest<HTMLElement>('[data-reader-scroll]');
    if (scrollRoot) {
      const rootRect = scrollRoot.getBoundingClientRect();
      const top = Math.max(0, Math.min(
        Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight),
        scrollRoot.scrollTop + imageRect.top - rootRect.top - scrollRoot.clientHeight * 0.32
      ));
      if (typeof scrollRoot.scrollTo === 'function') scrollRoot.scrollTo({ top, behavior: 'auto' });
      else scrollRoot.scrollTop = top;
    }
  }
  const normalized = imageRect.height / Math.max(1, image.naturalHeight || imageRect.height);
  // img 的盒模型可能比 object-fit 后的实际图像宽；按原始宽高比重新求内容区域。
  let contentLeft = imageRect.left;
  let contentTop = imageRect.top;
  let contentWidth = imageRect.width;
  let contentHeight = imageRect.height;
  if (image.naturalWidth > 0 && image.naturalHeight > 0) {
    const fit = Math.min(imageRect.width / image.naturalWidth, imageRect.height / image.naturalHeight);
    contentWidth = image.naturalWidth * fit;
    contentHeight = image.naturalHeight * fit;
    contentLeft += (imageRect.width - contentWidth) / 2;
    contentTop += (imageRect.height - contentHeight) / 2;
  } else if (normalized > 0) {
    contentHeight = imageRect.height;
  }
  return rects.map(rect => ({
    left: contentLeft - viewportRect.left + rect.x * contentWidth - 1,
    top: contentTop - viewportRect.top + rect.y * contentHeight - 1,
    width: Math.max(2, rect.width * contentWidth + 2),
    height: Math.max(2, rect.height * contentHeight + 2)
  }));
}

function resolveHighlight() {
  frame = 0;
  const viewport = props.viewport;
  const target = search.activeTarget;
  if (disposed || !viewport || !target) {
    boxes.value = [];
    return;
  }
  const viewportRect = viewport.getBoundingClientRect();
  if (target.kind === 'pdf') {
    boxes.value = pdfOverlayBoxes(
      Number(target.pageIndex) || 0,
      viewport,
      viewportRect,
      target.pdfRects || []
    );
    return;
  }
  const match = resolveTextSearchMatch(target, viewport);
  if (!match) {
    boxes.value = [];
    return;
  }
  if (match.hasOffscreenRect && reader.layoutConfig.direction === 'vertical') {
    if (scrollSearchMatchIntoView(match)) {
      scheduleResolve();
      return;
    }
  }
  boxes.value = searchRectsToOverlay(match.rects, viewportRect);
}

function scheduleResolve() {
  if (disposed) return;
  if (frame) cancelAnimationFrame(frame);
  frame = requestAnimationFrame(resolveHighlight);
}

function retryResolve() {
  clearRetryTimers();
  scheduleResolve();
  for (const [index, delay] of [60, 180, 480, 900].entries()) {
    retryTimers[index] = setTimeout(scheduleResolve, delay);
  }
}

function onViewportMutation(records: MutationRecord[]) {
  if (records.every(record => (
    record.target instanceof Element
    && Boolean(record.target.closest('.reader-search-highlight'))
  ))) return;
  scheduleResolve();
}

watch(
  () => [
    search.activeTarget,
    search.revealRevision,
    reader.currentIndex,
    reader.activeBufferSlot,
    reader.layoutConfig.direction,
    reader.layoutConfig.fontSize,
    reader.layoutConfig.pageMargin,
    reader.layoutConfig.pageMarginLeft,
    reader.layoutConfig.pageMarginRight,
    reader.layoutConfig.spread
  ],
  () => {
    if (search.activeTarget) retryResolve();
    else boxes.value = [];
  },
  { flush: 'post' }
);

onMounted(() => {
  const viewport = props.viewport;
  if (!viewport) return;
  observer = new MutationObserver(onViewportMutation);
  observer.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'src'] });
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(scheduleResolve);
    resizeObserver.observe(viewport);
  }
  viewport.addEventListener('scroll', scheduleResolve, true);
  viewport.addEventListener('load', scheduleResolve, true);
  if (search.activeTarget) retryResolve();
});

onBeforeUnmount(() => {
  disposed = true;
  clearRetryTimers();
  if (frame) cancelAnimationFrame(frame);
  observer?.disconnect();
  resizeObserver?.disconnect();
  props.viewport?.removeEventListener('scroll', scheduleResolve, true);
  props.viewport?.removeEventListener('load', scheduleResolve, true);
});
</script>

<style scoped>
.reader-search-highlight {
  position: absolute;
  inset: 0;
  z-index: 26;
  overflow: hidden;
  pointer-events: none;
}

.reader-search-highlight-rect {
  position: absolute;
  display: block;
  border: 1px solid var(--md-primary);
  border-radius: 3px;
  background: color-mix(in oklab, var(--md-primary) 28%, transparent);
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--md-primary) 12%, transparent);
}

@media (prefers-reduced-motion: no-preference) {
  .reader-search-highlight-rect {
    animation: search-hit-in 160ms ease-out both;
  }
}

@keyframes search-hit-in {
  from { opacity: 0; transform: scale(0.985); }
  to { opacity: 1; transform: scale(1); }
}
</style>
