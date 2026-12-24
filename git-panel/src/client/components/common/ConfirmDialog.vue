<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import { toastState, resolveConfirm } from '@/stores/toast';

function onKeydown(e: KeyboardEvent): void {
  if (!toastState.confirm.open || e.key !== 'Escape') return;
  e.stopPropagation();
  resolveConfirm(false);
}

onMounted(() => window.addEventListener('keydown', onKeydown, true));
onUnmounted(() => window.removeEventListener('keydown', onKeydown, true));
</script>

<template>
  <Transition name="gb-modal">
    <div v-if="toastState.confirm.open" class="gb-modal-mask" @click.self="resolveConfirm(false)">
      <div class="gb-modal confirm-card" role="dialog" aria-modal="true">
        <div class="gb-modal-head">
          <span class="gb-modal-title">{{ toastState.confirm.title }}</span>
          <button type="button" class="btn btn-xs" @click="resolveConfirm(false)">✕</button>
        </div>
        <div class="confirm-msg">{{ toastState.confirm.message }}</div>
        <label v-if="toastState.confirm.checkboxLabel" class="checkbox-label">
          <input v-model="toastState.confirm.checked" type="checkbox" />
          <span>{{ toastState.confirm.checkboxLabel }}</span>
        </label>
        <div class="gb-modal-foot">
          <span></span>
          <div class="confirm-btns">
            <button type="button" class="btn btn-sm" @click="resolveConfirm(false)">{{ toastState.confirm.cancelText }}</button>
            <button
              type="button"
              class="btn btn-sm"
              :class="toastState.confirm.danger ? 'btn-danger' : 'btn-primary'"
              @click="resolveConfirm(true)"
            >
              {{ toastState.confirm.confirmText }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.confirm-card {
  max-width: 420px;
}
.confirm-msg {
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
.confirm-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
