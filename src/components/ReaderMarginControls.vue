<template>
  <div class="reader-margin-controls">
    <div class="reader-margin-control-row">
      <div class="reader-margin-control-head">
        <span class="reader-margin-control-label">{{ t('左边距') }}</span>
        <output class="reader-margin-control-value font-mono tabular-nums">{{ left }} px</output>
      </div>
      <MdRange
        :model-value="left"
        :min="READER_MARGIN_MIN"
        :max="max"
        :step="READER_MARGIN_STEP"
        :aria-label="t('左边距滑块')"
        :aria-value-text="`${left} px`"
        @update:model-value="value => emit('update:left', Number(value))"
      />
    </div>
    <div class="reader-margin-control-row">
      <div class="reader-margin-control-head">
        <span class="reader-margin-control-label">{{ t('右边距') }}</span>
        <output class="reader-margin-control-value font-mono tabular-nums">{{ right }} px</output>
      </div>
      <MdRange
        :model-value="right"
        :min="READER_MARGIN_MIN"
        :max="max"
        :step="READER_MARGIN_STEP"
        :aria-label="t('右边距滑块')"
        :aria-value-text="`${right} px`"
        @update:model-value="value => emit('update:right', Number(value))"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { READER_MARGIN_SLIDER_MAX, READER_MARGIN_MIN, READER_MARGIN_STEP } from '../services/readerLayout.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdRange from './MdRange.vue';

defineProps({
  left: { type: Number, required: true },
  right: { type: Number, required: true },
  max: { type: Number, default: READER_MARGIN_SLIDER_MAX }
});
const emit = defineEmits<{
  'update:left': [value: number];
  'update:right': [value: number];
}>();
const { t } = useI18n();
</script>

<style scoped>
.reader-margin-controls {
  display: grid;
  gap: 14px;
  width: 100%;
  padding: 4px 0 2px;
}

.reader-margin-control-row {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.reader-margin-control-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.reader-margin-control-label {
  color: var(--md-on-surface);
  font-size: 12px;
  font-weight: 600;
}

.reader-margin-control-value {
  min-width: 52px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  text-align: right;
}
</style>
