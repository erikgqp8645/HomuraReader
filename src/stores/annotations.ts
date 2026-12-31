import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import {
  buildAnnotationAnchorFromRange,
  getPageCompactText,
  listBookAnnotations,
  saveBookAnnotations,
  type AnnotationStyle,
  type BookAnnotation
} from '../services/annotations.ts';
import { compactTextForRoot } from '../services/bookSearchHighlight.ts';
import { useReaderStore } from './reader.ts';

const MAX_NOTE_LENGTH = 5000;

export const useAnnotationStore = defineStore('annotations', () => {
  const reader = useReaderStore();
  const mode = ref(false);
  const current = shallowRef<BookAnnotation[]>([]);
  const activeId = ref('');
  const revision = ref(0);
  let loadedBookId = '';

  const supported = computed(() => {
    const book = reader.currentBook;
    return Boolean(book && book.type !== 'manga' && book.format !== 'pdf');
  });

  const active = computed(() => current.value.find(item => item.id === activeId.value) || null);

  function load(bookId: string) {
    loadedBookId = bookId;
    current.value = bookId ? listBookAnnotations(bookId) : [];
    activeId.value = '';
    if (!supported.value) mode.value = false;
  }

  watch(() => reader.currentBook?.id || '', bookId => {
    if (bookId !== loadedBookId) load(bookId);
  }, { immediate: true });

  function persist(next: BookAnnotation[]) {
    const bookId = reader.currentBook?.id || loadedBookId;
    current.value = saveBookAnnotations(bookId, next);
    revision.value++;
  }

  function setMode(value: boolean) {
    if (!supported.value) {
      mode.value = false;
      return;
    }
    mode.value = Boolean(value);
    if (mode.value) {
      reader.flushCurrentProgress?.();
    } else {
      activeId.value = '';
    }
  }

  function toggleMode() {
    setMode(!mode.value);
  }

  function addFromRange(range: Range, style: AnnotationStyle, note = ''): BookAnnotation | null {
    const book = reader.currentBook;
    if (!book || !supported.value || !['yellow', 'green', 'blue', 'pink', 'underline', 'note'].includes(style)) return null;
    const root = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer as Element
      : range.startContainer.parentElement;
    const chapterRoot = root?.closest<HTMLElement>('[data-chapter-index]')
      || (() => {
        const nodeRoot = root?.getRootNode();
        return nodeRoot && 'host' in nodeRoot && nodeRoot.host instanceof Element
          ? nodeRoot.host.closest<HTMLElement>('[data-chapter-index]')
          : null;
      })();
    const chapterIndex = Number(chapterRoot?.dataset.chapterIndex);
    if (!chapterRoot || !Number.isInteger(chapterIndex) || chapterIndex < 0) return null;
    const rootCompact = compactTextForRoot(chapterRoot, chapterRoot);
    const pages = reader.activePages;
    let pageIndex = reader.currentIndex;
    let bestDistance = Number.POSITIVE_INFINITY;
    // 批注只会落在当前可见页；仅检查当前跨页附近，避免在数千页长篇中逐页解析整本书。
    const searchRadius = reader.effectiveDouble ? 2 : 1;
    const searchStart = Math.max(0, reader.currentIndex - searchRadius);
    const searchEnd = Math.min(pages.length - 1, reader.currentIndex + searchRadius);
    for (let index = searchStart; index <= searchEnd; index++) {
      const page = pages[index];
      if (page.chapterIndex !== chapterIndex) continue;
      if (!getPageCompactText(String(page.html || page.htmlContent || '')).includes(rootCompact)) continue;
      const distance = Math.abs(index - reader.currentIndex);
      if (distance < bestDistance) {
        bestDistance = distance;
        pageIndex = index;
      }
    }
    const pageHtml = String(pages[pageIndex]?.html || pages[pageIndex]?.htmlContent || '');
    const built = buildAnnotationAnchorFromRange(range, book, chapterIndex, reader.currentIndex, pageHtml);
    if (!built) return null;
    const now = Date.now();
    const created: BookAnnotation = {
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      bookId: book.id,
      chapterIndex,
      style,
      quote: built.quote,
      note: String(note || '').trim().slice(0, MAX_NOTE_LENGTH),
      anchor: built.anchor,
      createdAt: now,
      updatedAt: now
    };
    persist([...current.value, created]);
    activeId.value = created.id;
    return created;
  }

  function update(id: string, patch: { note?: string; style?: AnnotationStyle }) {
    const existing = current.value.find(item => item.id === id);
    if (!existing) return;
    const nextStyle = patch.style && ['yellow', 'green', 'blue', 'pink', 'underline', 'note'].includes(patch.style)
      ? patch.style
      : existing.style;
    const nextNote = patch.note === undefined
      ? existing.note
      : String(patch.note).trim().slice(0, MAX_NOTE_LENGTH);
    persist(current.value.map(item => item.id === id
      ? { ...item, style: nextStyle, note: nextNote, updatedAt: Date.now() }
      : item));
  }

  function remove(id: string) {
    if (!current.value.some(item => item.id === id)) return;
    persist(current.value.filter(item => item.id !== id));
    if (activeId.value === id) activeId.value = '';
  }

  async function jumpTo(annotation: BookAnnotation) {
    const book = reader.currentBook;
    if (!book || book.id !== annotation.bookId) return false;
    const located = await reader.jumpToSearchResult({
      chapterIndex: annotation.chapterIndex,
      compactText: annotation.anchor.compactText,
      compactOffset: annotation.anchor.compactOffset,
      requiresColumn: false
    });
    if (!located) return false;
    activeId.value = annotation.id;
    revision.value++;
    return true;
  }

  function stop() {
    mode.value = false;
    activeId.value = '';
  }

  return {
    mode,
    current,
    activeId,
    active,
    revision,
    supported,
    setMode,
    toggleMode,
    addFromRange,
    update,
    remove,
    jumpTo,
    stop,
    reload: () => load(reader.currentBook?.id || '')
  };
});
