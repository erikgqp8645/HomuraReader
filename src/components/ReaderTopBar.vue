<template>
  <!-- 阅读器顶栏：通栏书眉，左导航胶囊 / 中书眉与章节 / 右排版与书签胶囊 -->
  <header
    class="md-reader-topbar"
    :class="{ 'is-manga': reader.currentBook?.type === 'manga' }"
    :aria-label="t('阅读器工具栏')"
  >
    <div class="md-reader-topbar-side">
      <div class="md-reader-topbar-group">
        <MdTooltip :label="t('返回书架')">
          <MdIconButton
            type="button"
            @click="emit('back')"
            class="md-icon-button"
            :aria-label="t('返回书架')"
          >
            <MdIcon name="arrow_back" />
          </MdIconButton>
        </MdTooltip>
        <MdTooltip :label="t('目录')">
          <MdIconButton
            type="button"
            @click="ui.openToc()"
            class="md-icon-button"
            :aria-label="t('目录')"
            aria-haspopup="dialog"
            aria-controls="reader-toc-drawer"
            :aria-expanded="ui.tocOpen"
          >
            <MdIcon name="toc" />
          </MdIconButton>
        </MdTooltip>
        <MdTooltip :label="search.canSearch ? t('搜索本书 (⌘/Ctrl + F)') : t('此格式没有可搜索的正文')">
          <MdIconButton
            type="button"
            class="md-icon-button"
            :class="{ 'is-active': ui.searchOpen }"
            :disabled="!search.canSearch"
            :aria-label="t('搜索本书')"
            aria-haspopup="dialog"
            aria-controls="reader-search-drawer"
            :aria-expanded="ui.searchOpen"
            @click="search.openSearch()"
          >
            <MdIcon name="search" />
          </MdIconButton>
        </MdTooltip>
        <MdTooltip v-if="annotations.supported" :label="annotations.mode ? t('退出批注模式') : t('批注模式')">
          <MdIconButton
            type="button"
            class="md-icon-button"
            :class="{ 'is-active': annotations.mode }"
            :aria-label="annotations.mode ? t('退出批注模式') : t('批注模式')"
            :aria-pressed="annotations.mode"
            @click="annotations.toggleMode()"
          >
            <MdIcon name="edit" />
          </MdIconButton>
        </MdTooltip>
      </div>
    </div>

    <div class="md-reader-topbar-heading">
      <p class="md-reader-topbar-title">{{ bookTitle }}</p>
      <Transition name="reader-title-swap" mode="out-in">
        <p v-if="currentChapterTitle" :key="currentChapterTitle" class="md-reader-topbar-chapter">{{ currentChapterTitle }}</p>
      </Transition>
    </div>

    <div class="md-reader-topbar-side is-end">
      <div class="md-reader-topbar-group">
        <!-- 全屏切换：默认仅 Windows 桌面显示，移动端窗口本身即全屏，不占位 -->
        <MdTooltip
          v-if="settings.showFullscreenButton"
          class="is-desktop-only"
          :label="ui.fullscreen ? t('退出全屏 (F)') : t('全屏 (F)')"
        >
          <MdIconButton
            type="button"
            preserve-user-activation
            @click="ui.toggleFullscreen()"
            class="md-icon-button is-desktop-only"
            :aria-label="ui.fullscreen ? t('退出全屏 (F)') : t('全屏 (F)')"
            :aria-pressed="ui.fullscreen"
          >
            <MdIcon :name="ui.fullscreen ? 'fullscreen_exit' : 'fullscreen'" />
          </MdIconButton>
        </MdTooltip>
        <!-- 听书：仅流式书籍（小说 / EPUB / TXT / CHM）显示 -->
        <MdTooltip v-if="isReflowable" :label="t('听书')">
          <MdIconButton
            type="button"
            class="md-icon-button"
            :class="{ 'is-active': ui.ttsOpen || isTtsCurrentBook }"
            :aria-label="t('听书')"
            aria-haspopup="dialog"
            aria-controls="reader-tts-drawer"
            :aria-expanded="ui.ttsOpen"
            @click="ui.toggleTts()"
          >
            <MdIcon name="headphones" :filled="isTtsCurrentBook" />
          </MdIconButton>
        </MdTooltip>
        <!-- 打开当前书本详情页，所有格式通用 -->
        <MdTooltip :label="t('书本详情')">
          <MdIconButton
            type="button"
            class="md-icon-button"
            :class="{ 'is-active': ui.readerBookDetailOpen }"
            :aria-label="t('书本详情')"
            aria-haspopup="dialog"
            :aria-expanded="ui.readerBookDetailOpen"
            @click="emit('open-detail', $event.currentTarget as HTMLElement | null)"
          >
            <MdIcon name="info" />
          </MdIconButton>
        </MdTooltip>
        <MdTooltip :label="isReflowable ? t('排版与外观') : t('阅读设置')">
          <MdIconButton
            type="button"
            class="md-icon-button"
            :class="{ 'is-active': ui.settingsOpen }"
            :aria-label="isReflowable ? t('排版与外观') : t('阅读设置')"
            aria-haspopup="dialog"
            aria-controls="reader-settings-drawer"
            :aria-expanded="ui.settingsOpen"
            @click="ui.openSettings()"
          >
            <MdIcon name="settings" />
          </MdIconButton>
        </MdTooltip>
        <MdTooltip :label="reader.isCurrentBookmarked ? t('移除书签') : t('添加书签')">
          <MdIconButton
            type="button"
            class="md-icon-button md-reader-topbar-bookmark"
            :class="{ 'is-bookmarked': reader.isCurrentBookmarked }"
            :aria-label="reader.isCurrentBookmarked ? t('移除书签') : t('添加书签')"
            :aria-pressed="reader.isCurrentBookmarked"
            @click="reader.toggleCurrentBookmark()"
          >
            <MdIcon name="bookmark" :filled="reader.isCurrentBookmarked" />
          </MdIconButton>
        </MdTooltip>
      </div>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { useBookSearchStore } from '../stores/bookSearch.ts';
import { useAnnotationStore } from '../stores/annotations.ts';
import { convertChineseText } from '../services/chineseConversion.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdTooltip from './MdTooltip.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const reader = useReaderStore();
const settings = useSettingsStore();
const tts = useTtsStore();
const ui = useUiStore();
const search = useBookSearchStore();
const annotations = useAnnotationStore();
const emit = defineEmits<{
  back: [];
  'open-detail': [trigger: HTMLElement | null];
}>();

// 漫画与 PDF 的页面是位图，没有字体 / 行距可调
const isReflowable = computed(() => reader.currentBook?.type !== 'manga');
const isTtsCurrentBook = computed(() => (
  tts.isActive && Boolean(reader.currentBook?.id) && tts.bookId === reader.currentBook?.id
));
const bookTitle = computed(() => convertChineseText(reader.currentBook?.title || '', reader.layoutConfig.scriptVariant));
const currentChapterTitle = computed(() => {
  if (reader.currentBook?.type === 'manga') return '';
  const page = reader.activePages[reader.currentIndex];
  const explicit = String(page?.chapterTitle || '').trim();
  if (explicit && explicit !== bookTitle.value) return convertChineseText(explicit, reader.layoutConfig.scriptVariant);
  const chapters = reader.currentBook?.chapters;
  const chapterIndex = page?.chapterIndex;
  if (chapters && Number.isInteger(chapterIndex)) {
    const title = String(chapters[chapterIndex as number]?.title || '').trim();
    if (title && title !== bookTitle.value) return convertChineseText(title, reader.layoutConfig.scriptVariant);
  }
  return '';
});
watch(() => reader.currentBook?.id, () => {
  ui.closeFontMenu();
});
</script>
