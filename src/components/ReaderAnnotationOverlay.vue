<template>
  <div class="reader-annotation-layer">
    <i
      v-for="(box, index) in boxes"
      :key="`${box.id}-${index}`"
      aria-hidden="true"
      class="reader-annotation-box"
      :class="[
        `is-${box.style}`,
        {
          'is-active': box.id === annotations.activeId,
          'has-note': box.hasNote,
          'is-note-line': box.style === 'note' && settings.annotationDecoration === 'line',
          'is-note-box': box.style === 'note' && settings.annotationDecoration === 'box',
          'is-note-none': box.style === 'note' && settings.annotationDecoration === 'none'
        }
      ]"
      :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"
    ></i>
    <button
      v-for="note in inlineNotes"
      :key="`inline-${note.id}`"
      type="button"
      class="reader-annotation-inline-note"
      :aria-label="`${t('编辑批注')}：${note.text}`"
      :style="{
        left: `${note.left}px`,
        top: `${note.top}px`,
        fontSize: `${note.fontSize}px`,
        maxHeight: `${note.maxHeight}px`
      }"
      @pointerdown.stop
      @click.stop.prevent="openInlineEditor(note.id)"
    >{{ note.text }}</button>
  </div>

  <Teleport to="body">
    <div
      v-if="annotations.mode && pending && !noteOpen"
      class="reader-annotation-toolbar"
      :style="toolbarStyle"
      role="toolbar"
      :aria-label="t('批注工具')"
      @pointerdown.prevent
      @contextmenu.prevent
    >
      <button
        v-for="color in HIGHLIGHT_COLORS"
        :key="color.value"
        type="button"
        class="reader-annotation-swatch"
        :class="`is-${color.value}`"
        :aria-label="t(color.label)"
        @click="apply(color.value)"
      ></button>
      <span class="reader-annotation-divider" aria-hidden="true"></span>
      <button type="button" class="reader-annotation-action" :aria-label="t('下划线')" @click="apply('underline')">
        <span class="reader-annotation-underline-sample">U</span>
        <span>{{ t('下划线') }}</span>
      </button>
      <button type="button" class="reader-annotation-action" :aria-label="t('写批注')" @click="openNoteEditor">
        <MdIcon name="edit" :size="16" />
        <span>{{ t('批注') }}</span>
      </button>
    </div>

    <div
      v-if="noteOpen"
      class="reader-annotation-note-backdrop"
      @pointerdown.self="cancelNote"
    >
      <section class="reader-annotation-note-card" role="dialog" aria-modal="true" :aria-label="t('写批注')">
        <h3>{{ t('写批注') }}</h3>
        <p v-if="pendingQuote" class="reader-annotation-note-quote">{{ pendingQuote }}</p>
        <textarea
          ref="noteInput"
          v-model="noteDraft"
          class="reader-annotation-note-input"
          :maxlength="5000"
          :placeholder="t('写下你的批注…')"
          :aria-label="t('批注内容')"
        ></textarea>
        <div class="reader-annotation-note-actions">
          <button type="button" class="md-text-button" @click="cancelNote">{{ t('取消') }}</button>
          <button type="button" class="md-filled-button" :disabled="!noteDraft.trim()" @click="saveNote">{{ t('保存批注') }}</button>
        </div>
      </section>
    </div>

    <div
      v-if="inlineEditing"
      class="reader-annotation-note-backdrop"
      @pointerdown.self="cancelInlineEdit"
    >
      <section class="reader-annotation-note-card" role="dialog" aria-modal="true" :aria-label="t('编辑批注')">
        <h3>{{ t('编辑批注') }}</h3>
        <p class="reader-annotation-note-quote">{{ inlineEditing.quote }}</p>
        <textarea
          ref="inlineEditInput"
          v-model="inlineEditDraft"
          class="reader-annotation-note-input"
          :maxlength="5000"
          :placeholder="t('写下你的批注…')"
          :aria-label="t('批注内容')"
        ></textarea>
        <div class="reader-annotation-note-actions">
          <button type="button" class="md-text-button" @click="cancelInlineEdit">{{ t('取消') }}</button>
          <button type="button" class="md-filled-button" :disabled="!inlineEditDraft.trim()" @click="saveInlineEdit">{{ t('保存') }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type PropType } from 'vue';
import { useAnnotationStore } from '../stores/annotations.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useSettingsStore } from '../stores/settings.ts';
import {
  placeVerticalAnnotationNote,
  resolveAnnotationBoxes,
  usesInlineCinnabarNote,
  type AnnotationOverlayBox,
  type AnnotationStyle
} from '../services/annotations.ts';
import { resolveLineHeight } from '../services/readerLayout.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';

const props = defineProps({
  viewport: { type: Object as PropType<HTMLElement | null>, default: null }
});

const HIGHLIGHT_COLORS: Array<{ value: AnnotationStyle; label: string }> = [
  { value: 'yellow', label: '黄色高亮' },
  { value: 'green', label: '绿色高亮' },
  { value: 'blue', label: '蓝色高亮' },
  { value: 'pink', label: '粉色高亮' }
];

const { t } = useI18n();
const annotations = useAnnotationStore();
const reader = useReaderStore();
const settings = useSettingsStore();
const boxes = shallowRef<AnnotationOverlayBox[]>([]);
const inlineNotes = shallowRef<Array<{
  id: string;
  text: string;
  left: number;
  top: number;
  fontSize: number;
  maxHeight: number;
}>>([]);
const pending = shallowRef<{ range: Range; rect: DOMRect } | null>(null);
const noteOpen = ref(false);
const noteDraft = ref('');
const noteInput = shallowRef<HTMLTextAreaElement | null>(null);
const inlineEditingId = ref('');
const inlineEditDraft = ref('');
const inlineEditInput = shallowRef<HTMLTextAreaElement | null>(null);
let observer: MutationObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
let frame = 0;
let selectionFrame = 0;
let selectionSettleTimer = 0;
let selectionLateTimer = 0;
let pageTurnRecheckTimer = 0;
let pageTurnSettleTimer = 0;
let pageTurnWasBusy = false;
let pendingKey = '';
let disposed = false;

type SelectionCapableShadowRoot = ShadowRoot & { getSelection?: () => Selection | null };
const observedShadowRoots = new Set<SelectionCapableShadowRoot>();

const pendingQuote = computed(() => pending.value?.range.toString().trim() || '');
const inlineEditing = computed(() => annotations.current.find(item => item.id === inlineEditingId.value) || null);

const toolbarStyle = computed(() => {
  const rect = pending.value?.rect;
  const vw = typeof window === 'undefined' ? 1024 : window.innerWidth;
  const vh = typeof window === 'undefined' ? 768 : window.innerHeight;
  if (!rect) return {};
  const width = Math.min(330, Math.max(240, vw - 16));
  const left = Math.max(8, Math.min(vw - width - 8, rect.left + rect.width / 2 - width / 2));
  const preferTop = rect.top > 72;
  const top = preferTop ? rect.top - 52 : Math.min(vh - 60, rect.bottom + 10);
  return { left: `${left}px`, top: `${Math.max(8, top)}px` };
});

function closestChapterRoot(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  if (!element) return null;
  const direct = element.closest<HTMLElement>('[data-chapter-index]');
  if (direct) return direct;
  const root = element.getRootNode();
  return root && 'host' in root && root.host instanceof Element
    ? root.host.closest<HTMLElement>('[data-chapter-index]')
    : null;
}

function viewportContainsNode(root: HTMLElement) {
  const viewport = props.viewport;
  if (!viewport) return false;
  if (viewport.contains(root)) return true;
  const nodeRoot = root.getRootNode();
  return Boolean(nodeRoot && 'host' in nodeRoot && nodeRoot.host instanceof Element && viewport.contains(nodeRoot.host));
}

function sameAnnotationBoxes(left: AnnotationOverlayBox[], right: AnnotationOverlayBox[]) {
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const next = right[index];
    return item.id === next.id
      && item.style === next.style
      && item.hasNote === next.hasNote
      && Math.abs(item.left - next.left) < 0.25
      && Math.abs(item.top - next.top) < 0.25
      && Math.abs(item.width - next.width) < 0.25
      && Math.abs(item.height - next.height) < 0.25;
  });
}

function sameInlineNotes(left: typeof inlineNotes.value, right: typeof inlineNotes.value) {
  if (left.length !== right.length) return false;
  return left.every((item, index) => {
    const next = right[index];
    return item.id === next.id
      && item.text === next.text
      && Math.abs(item.left - next.left) < 0.25
      && Math.abs(item.top - next.top) < 0.25
      && item.fontSize === next.fontSize
      && item.maxHeight === next.maxHeight;
  });
}

function schedulePageTurnSettledRefresh(delay = 160) {
  if (disposed) return;
  if (pageTurnSettleTimer) window.clearTimeout(pageTurnSettleTimer);
  pageTurnSettleTimer = window.setTimeout(() => {
    pageTurnSettleTimer = 0;
    if (reader.isPageTurnBusy?.() === true) {
      schedulePageTurnSettledRefresh(120);
      return;
    }
    scheduleBoxes();
  }, delay);
}

function refreshBoxes() {
  frame = 0;
  const viewport = props.viewport;
  if (disposed || !viewport || !annotations.supported) {
    boxes.value = [];
    inlineNotes.value = [];
    return;
  }
  if (reader.isPageTurnBusy?.() === true) {
    pageTurnWasBusy = true;
    // 双缓冲翻页期间两个页面同时参与布局，批注层跟随任一槽位都会短暂闪出。
    // 隐藏批注并在转场结束后重新定位，避免批注在翻页动画中忽隐忽现。
    if (boxes.value.length) boxes.value = [];
    if (inlineNotes.value.length) inlineNotes.value = [];
    if (!pageTurnRecheckTimer) {
      pageTurnRecheckTimer = window.setTimeout(() => {
        pageTurnRecheckTimer = 0;
        scheduleBoxes();
      }, 60);
    }
    return;
  }
  if (pageTurnRecheckTimer) {
    window.clearTimeout(pageTurnRecheckTimer);
    pageTurnRecheckTimer = 0;
  }
  if (pageTurnWasBusy) {
    pageTurnWasBusy = false;
    // 有些 WebView 会在翻页动画最后一帧晚一点才提交新页的布局；
    // 在转场结束后再补一次定位，避免批注层留在空白状态。
    schedulePageTurnSettledRefresh(160);
  }
  const next: AnnotationOverlayBox[] = [];
  const nextNotes: typeof inlineNotes.value = [];
  const verticalReading = reader.layoutConfig.verticalText === true && reader.layoutConfig.direction !== 'vertical';
  const viewportRect = viewport.getBoundingClientRect();
  const baseFontSize = Number(reader.layoutConfig.fontSize) || 18;
  const lineHeightRatio = resolveLineHeight(reader.layoutConfig.lineHeight);
  for (const annotation of annotations.current) {
    if (annotation.bookId !== reader.currentBook?.id) continue;
    const resolved = resolveAnnotationBoxes(annotation, viewport);
    const cinnabar = usesInlineCinnabarNote(annotation, verticalReading);
    const hideNoteMarker = annotation.style === 'note' && settings.annotationDecoration === 'none';
    if (!hideNoteMarker) next.push(...resolved);
    const noteText = annotation.note.trim().replace(/\s+/gu, ' ');
    if (!cinnabar || !resolved.length) continue;
    const placement = placeVerticalAnnotationNote(
      resolved[0],
      baseFontSize,
      lineHeightRatio,
      viewportRect.width,
      viewportRect.height
    );
    nextNotes.push({ id: annotation.id, text: noteText, ...placement });
  }
  if (!sameAnnotationBoxes(boxes.value, next)) boxes.value = next;
  if (!sameInlineNotes(inlineNotes.value, nextNotes)) inlineNotes.value = nextNotes;
}

function scheduleBoxes() {
  if (frame) return;
  frame = requestAnimationFrame(refreshBoxes);
}

function readerShadowRoots(): SelectionCapableShadowRoot[] {
  const viewport = props.viewport;
  if (!viewport) return [];
  const roots: SelectionCapableShadowRoot[] = [];
  for (const host of viewport.querySelectorAll<HTMLElement>('.epub-shadow-host')) {
    const shadow = host.shadowRoot as SelectionCapableShadowRoot | null;
    if (shadow) roots.push(shadow);
  }
  return roots;
}

function shadowTextSelections(): Selection[] {
  const selections: Selection[] = [];
  for (const shadow of readerShadowRoots()) {
    try {
      const selection = shadow.getSelection?.();
      if (selection?.rangeCount && !selection.isCollapsed && selection.toString().trim()) {
        selections.push(selection);
      }
    } catch {
      // 标准实现直接由 window.getSelection 返回 Shadow DOM 选区，无需此回退。
    }
  }
  return selections;
}

function selectionHasText(selection: Selection | null): selection is Selection {
  return Boolean(selection?.rangeCount && !selection.isCollapsed && selection.toString().trim());
}

function composedShadowRange(selection: Selection | null): Range | null {
  if (!selection) return null;
  const roots = readerShadowRoots();
  if (!roots.length) return null;
  const getComposedRanges = (selection as unknown as {
    getComposedRanges?: (...args: unknown[]) => StaticRange[];
  }).getComposedRanges;
  if (typeof getComposedRanges !== 'function') return null;
  const attempts: unknown[][] = [[...roots], [{ shadowRoots: roots }]];
  for (const args of attempts) {
    try {
      const ranges = getComposedRanges.apply(selection, args);
      for (const staticRange of ranges || []) {
        const range = document.createRange();
        range.setStart(staticRange.startContainer, staticRange.startOffset);
        range.setEnd(staticRange.endContainer, staticRange.endOffset);
        if (range.toString().trim()) return range;
      }
    } catch {
      // 不同 Chromium 版本对 getComposedRanges 的参数形式不同，继续尝试兼容写法。
    }
  }
  return null;
}

function currentTextRange(): Range | null {
  const documentSelection = window.getSelection?.() || null;
  if (selectionHasText(documentSelection)) {
    return documentSelection.getRangeAt(0);
  }
  const shadowSelection = shadowTextSelections()[0];
  if (shadowSelection) return shadowSelection.getRangeAt(0);
  return composedShadowRange(documentSelection);
}

function syncShadowRootSelectionListeners() {
  const activeRoots = new Set(readerShadowRoots());
  for (const root of Array.from(observedShadowRoots)) {
    if (activeRoots.has(root)) continue;
    root.removeEventListener('selectionchange', scheduleSelection);
    root.removeEventListener('touchend', scheduleSelectionSettled, true);
    root.removeEventListener('contextmenu', onReaderContextMenu, true);
    observedShadowRoots.delete(root);
  }
  for (const root of activeRoots) {
    if (observedShadowRoots.has(root)) continue;
    root.addEventListener('selectionchange', scheduleSelection);
    root.addEventListener('touchend', scheduleSelectionSettled, true);
    root.addEventListener('contextmenu', onReaderContextMenu, true);
    observedShadowRoots.add(root);
  }
}

function clearSelection() {
  window.getSelection?.()?.removeAllRanges?.();
  for (const selection of shadowTextSelections()) selection.removeAllRanges?.();
  pendingKey = '';
  pending.value = null;
}

function updatePendingSelection() {
  selectionFrame = 0;
  if (!annotations.mode || noteOpen.value) return;
  const viewport = props.viewport;
  const range = currentTextRange();
  if (!viewport || !range) {
    pendingKey = '';
    pending.value = null;
    return;
  }
  if (!range.toString().trim()) {
    pendingKey = '';
    pending.value = null;
    return;
  }
  const startRoot = closestChapterRoot(range.startContainer);
  const endRoot = closestChapterRoot(range.endContainer);
  if (!startRoot || startRoot !== endRoot || !viewportContainsNode(startRoot)) {
    pendingKey = '';
    pending.value = null;
    return;
  }
  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) {
    pendingKey = '';
    pending.value = null;
    return;
  }
  const nextKey = `${startRoot.getAttribute('data-chapter-index') || ''}|${range.toString()}|${Math.round(rect.left)}|${Math.round(rect.top)}|${Math.round(rect.width)}|${Math.round(rect.height)}`;
  if (pending.value && pendingKey === nextKey) return;
  pendingKey = nextKey;
  pending.value = { range: range.cloneRange(), rect: new DOMRect(rect.x, rect.y, rect.width, rect.height) };
}

function scheduleSelection() {
  if (selectionFrame || disposed) return;
  selectionFrame = requestAnimationFrame(updatePendingSelection);
}

function scheduleSelectionSettled() {
  scheduleSelection();
  if (selectionSettleTimer) window.clearTimeout(selectionSettleTimer);
  selectionSettleTimer = window.setTimeout(() => {
    selectionSettleTimer = 0;
    scheduleSelection();
  }, 80);
  if (selectionLateTimer) window.clearTimeout(selectionLateTimer);
  selectionLateTimer = window.setTimeout(() => {
    selectionLateTimer = 0;
    scheduleSelection();
  }, 280);
}

function onReaderContextMenu(event: Event) {
  const viewport = props.viewport;
  if (!annotations.mode || !viewport) return;
  const pointer = event as MouseEvent;
  const rect = viewport.getBoundingClientRect();
  const pathContainsViewport = event.composedPath?.().includes(viewport);
  const coordinatesInsideViewport = pointer.clientX >= rect.left
    && pointer.clientX <= rect.right
    && pointer.clientY >= rect.top
    && pointer.clientY <= rect.bottom;
  if (!pathContainsViewport && !coordinatesInsideViewport) return;
  // Android 的原生文本菜单会盖在选区上方，正好遮住应用自己的批注工具条。
  // 批注模式下保留选区并阻止系统菜单，让 HOMURA 工具条直接接管。
  event.preventDefault();
  scheduleSelectionSettled();
}

function apply(style: AnnotationStyle) {
  const range = pending.value?.range;
  if (!range) return;
  annotations.addFromRange(range, style);
  clearSelection();
}

function openNoteEditor() {
  if (!pending.value) return;
  noteDraft.value = '';
  noteOpen.value = true;
  void nextTick(() => noteInput.value?.focus());
}

function cancelNote() {
  noteOpen.value = false;
  noteDraft.value = '';
  clearSelection();
}

function saveNote() {
  const range = pending.value?.range;
  const note = noteDraft.value.trim();
  if (!range || !note) return;
  annotations.addFromRange(range, 'note', note);
  noteOpen.value = false;
  noteDraft.value = '';
  clearSelection();
}

function openInlineEditor(id: string) {
  const annotation = annotations.current.find(item => item.id === id);
  if (!annotation) return;
  inlineEditingId.value = id;
  inlineEditDraft.value = annotation.note;
  annotations.activeId = id;
  void nextTick(() => inlineEditInput.value?.focus());
}

function cancelInlineEdit() {
  inlineEditingId.value = '';
  inlineEditDraft.value = '';
}

function saveInlineEdit() {
  const id = inlineEditingId.value;
  const note = inlineEditDraft.value.trim();
  if (!id || !note) return;
  annotations.update(id, { note });
  cancelInlineEdit();
}

function onViewportMutation(records: MutationRecord[]) {
  if (records.every(record => record.target instanceof Element && Boolean(record.target.closest('.reader-annotation-layer')))) return;
  syncShadowRootSelectionListeners();
  scheduleBoxes();
}

watch(
  () => [
    annotations.current,
    annotations.revision,
    annotations.activeId,
    settings.annotationDecoration,
    reader.currentBook?.id,
    reader.currentIndex,
    reader.activeBufferSlot,
    reader.layoutConfig.fontSize,
    reader.layoutConfig.lineHeight,
    reader.layoutConfig.fontFamily,
    reader.layoutConfig.direction,
    reader.layoutConfig.verticalText,
    reader.layoutConfig.pageMargin,
    reader.layoutConfig.pageMarginLeft,
    reader.layoutConfig.pageMarginRight,
    props.viewport
  ],
  () => {
    syncShadowRootSelectionListeners();
    scheduleBoxes();
    scheduleSelection();
  },
  { flush: 'post' }
);

watch(() => annotations.mode, active => {
  if (!active) {
    pendingKey = '';
    pending.value = null;
    noteOpen.value = false;
    inlineEditingId.value = '';
    inlineEditDraft.value = '';
  }
});

watch(() => [reader.currentIndex, reader.activeBufferSlot], () => {
  schedulePageTurnSettledRefresh(180);
}, { flush: 'post' });

onMounted(() => {
  document.addEventListener('selectionchange', scheduleSelection);
  document.addEventListener('pointerup', scheduleSelection, true);
  document.addEventListener('touchend', scheduleSelectionSettled, true);
  document.addEventListener('contextmenu', onReaderContextMenu, true);
  document.addEventListener('keyup', scheduleSelection, true);
  const viewport = props.viewport;
  if (viewport) {
    observer = new MutationObserver(onViewportMutation);
    observer.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'] });
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleBoxes);
      resizeObserver.observe(viewport);
    }
    viewport.addEventListener('scroll', scheduleBoxes, true);
    viewport.addEventListener('load', scheduleBoxes, true);
  }
  syncShadowRootSelectionListeners();
  scheduleBoxes();
});

onBeforeUnmount(() => {
  disposed = true;
  document.removeEventListener('selectionchange', scheduleSelection);
  document.removeEventListener('pointerup', scheduleSelection, true);
  document.removeEventListener('touchend', scheduleSelectionSettled, true);
  document.removeEventListener('contextmenu', onReaderContextMenu, true);
  document.removeEventListener('keyup', scheduleSelection, true);
  if (frame) cancelAnimationFrame(frame);
  if (selectionFrame) cancelAnimationFrame(selectionFrame);
  if (selectionSettleTimer) window.clearTimeout(selectionSettleTimer);
  if (selectionLateTimer) window.clearTimeout(selectionLateTimer);
  if (pageTurnRecheckTimer) window.clearTimeout(pageTurnRecheckTimer);
  if (pageTurnSettleTimer) window.clearTimeout(pageTurnSettleTimer);
  for (const root of observedShadowRoots) {
    root.removeEventListener('selectionchange', scheduleSelection);
    root.removeEventListener('touchend', scheduleSelectionSettled, true);
    root.removeEventListener('contextmenu', onReaderContextMenu, true);
  }
  observedShadowRoots.clear();
  observer?.disconnect();
  resizeObserver?.disconnect();
  props.viewport?.removeEventListener('scroll', scheduleBoxes, true);
  props.viewport?.removeEventListener('load', scheduleBoxes, true);
});
</script>

<style scoped>
.reader-annotation-layer {
  position: absolute;
  inset: 0;
  z-index: 31;
  overflow: hidden;
  pointer-events: none;
}

.reader-annotation-box {
  position: absolute;
  display: block;
  border-radius: 3px;
  pointer-events: none;
  mix-blend-mode: multiply;
}

.reader-annotation-box.is-yellow { background: rgb(250 204 21 / 36%); }
.reader-annotation-box.is-green { background: rgb(74 222 128 / 32%); }
.reader-annotation-box.is-blue { background: rgb(96 165 250 / 32%); }
.reader-annotation-box.is-pink { background: rgb(244 114 182 / 32%); }
.reader-annotation-box.is-underline {
  background: transparent;
  border: 0;
  border-bottom: 2px solid color-mix(in oklab, var(--md-primary) 78%, transparent);
  border-radius: 0;
}
.reader-annotation-box.is-note {
  background: transparent;
  border: 0;
  border-left: 2px solid #c94c4c;
  border-radius: 0;
}
.reader-annotation-box.is-note.is-note-box {
  background: color-mix(in oklab, #d97706 13%, transparent);
  border: 1.5px solid color-mix(in oklab, #c94c4c 82%, transparent);
  border-radius: 3px;
}
.reader-annotation-box.is-note.is-note-none {
  display: none;
}
.reader-annotation-box.is-note.is-active {
  outline: none;
}
.reader-annotation-box.is-active {
  outline: 2px solid color-mix(in oklab, var(--md-primary) 82%, transparent);
  outline-offset: 1px;
}

.reader-annotation-inline-note {
  position: absolute;
  display: block;
  overflow: hidden;
  padding: 0;
  border: 0;
  background: transparent;
  color: #b91c1c;
  font-family: var(--reader-font-family, serif);
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.04em;
  writing-mode: vertical-rl;
  text-orientation: mixed;
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
  touch-action: manipulation;
}

.reader-annotation-inline-note:hover {
  color: #991b1b;
}

.reader-annotation-inline-note:focus-visible {
  outline: 1px solid currentColor;
  outline-offset: 1px;
  border-radius: 2px;
}

:global(html[data-mode="dark"]) .reader-annotation-inline-note {
  color: #ff8a80;
}

:global(.reader-annotation-toolbar) {
  position: fixed;
  z-index: 60;
  display: flex;
  align-items: center;
  gap: 6px;
  width: min(330px, calc(100vw - 16px));
  min-height: 44px;
  padding: 6px 8px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);
  border-radius: 22px;
  background: var(--md-surface-highest);
  color: var(--md-on-surface);
  box-shadow:
    0 3px 8px -4px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent),
    0 14px 34px -10px color-mix(in oklab, var(--md-shadow-color-soft) 54%, transparent);
  user-select: none;
}

:global(.reader-annotation-swatch) {
  flex: none;
  width: 26px;
  height: 26px;
  border: 2px solid var(--md-surface);
  border-radius: 50%;
  box-shadow: 0 0 0 1px color-mix(in oklab, var(--md-outline) 45%, transparent);
  cursor: pointer;
}
:global(.reader-annotation-swatch.is-yellow) { background: #f6d860; }
:global(.reader-annotation-swatch.is-green) { background: #8ddba4; }
:global(.reader-annotation-swatch.is-blue) { background: #8fc6f5; }
:global(.reader-annotation-swatch.is-pink) { background: #f3a6c8; }
:global(.reader-annotation-divider) { width: 1px; height: 22px; margin: 0 2px; background: var(--md-outline-variant); }
:global(.reader-annotation-action) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: 16px;
  background: color-mix(in oklab, var(--md-surface) 52%, transparent);
  color: var(--md-on-surface);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
:global(.reader-annotation-action:hover) { background: color-mix(in oklab, var(--md-primary-container) 72%, var(--md-surface)); }
:global(.reader-annotation-underline-sample) { font-weight: 700; text-decoration: underline; text-underline-offset: 3px; }
:global(.reader-annotation-note-backdrop) {
  position: fixed;
  inset: 0;
  z-index: 65;
  display: grid;
  place-items: center;
  padding: 18px;
  background: rgb(0 0 0 / 32%);
}
:global(.reader-annotation-note-card) {
  width: min(420px, 100%);
  padding: 20px;
  border-radius: 22px;
  background: var(--md-surface-highest);
  color: var(--md-on-surface);
  box-shadow: 0 24px 60px -18px color-mix(in oklab, var(--md-shadow-color-soft) 66%, transparent);
}
:global(.reader-annotation-note-card h3) { margin: 0 0 10px; font-size: 17px; }
:global(.reader-annotation-note-quote) {
  max-height: 82px;
  margin: 0 0 12px;
  padding: 9px 11px;
  overflow: auto;
  border-radius: 12px;
  background: color-mix(in oklab, var(--md-primary-container) 32%, transparent);
  color: var(--md-on-surface-variant);
  font-size: 12.5px;
  line-height: 1.6;
}
:global(.reader-annotation-note-input) {
  box-sizing: border-box;
  width: 100%;
  min-height: 132px;
  padding: 12px;
  resize: vertical;
  border: 1px solid var(--md-outline-variant);
  border-radius: 14px;
  outline: none;
  background: var(--md-surface);
  color: var(--md-on-surface);
  font: inherit;
  font-size: 14px;
  line-height: 1.6;
}
:global(.reader-annotation-note-input:focus) { border-color: var(--md-primary); box-shadow: 0 0 0 2px color-mix(in oklab, var(--md-primary) 18%, transparent); }
:global(.reader-annotation-note-actions) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
</style>
