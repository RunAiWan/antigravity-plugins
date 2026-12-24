<script setup lang="ts">
import { dismissToast, toastState } from '@/stores/toast';
</script>

<template>
  <div class="toast-stack" aria-live="polite">
    <TransitionGroup name="n-msg">
      <div
        v-for="item in toastState.items"
        :key="item.id"
        class="toast-item"
        :class="`is-${item.type}`"
      >
        <span class="toast-icon" aria-hidden="true">
          <!-- 成功 -->
          <svg v-if="item.type === 'ok'" viewBox="0 0 16 16" width="15" height="15" fill="currentColor">
            <path d="M8 1.3a6.7 6.7 0 1 0 0 13.4A6.7 6.7 0 0 0 8 1.3zm3.15 5.15-3.6 3.9a.6.6 0 0 1-.88.01L4.85 8.54a.6.6 0 1 1 .85-.85l1.38 1.38 3.18-3.44a.6.6 0 1 1 .89.82z"/>
          </svg>
          <!-- 错误 -->
          <svg v-else-if="item.type === 'err'" viewBox="0 0 16 16" width="15" height="15" fill="currentColor">
            <path d="M8 1.3a6.7 6.7 0 1 0 0 13.4A6.7 6.7 0 0 0 8 1.3zm2.35 8.2a.6.6 0 1 1-.85.85L8 8.85l-1.5 1.5a.6.6 0 1 1-.85-.85L7.15 8l-1.5-1.5a.6.6 0 1 1 .85-.85L8 7.15l1.5-1.5a.6.6 0 1 1 .85.85L8.85 8l1.5 1.5z"/>
          </svg>
          <!-- 警告 -->
          <svg v-else-if="item.type === 'warn'" viewBox="0 0 16 16" width="15" height="15" fill="currentColor">
            <path d="M8.56 2.1a.65.65 0 0 0-1.12 0L1.42 12.6a.65.65 0 0 0 .56.97h12.04a.65.65 0 0 0 .56-.97L8.56 2.1zM8 5.6a.6.6 0 0 1 .6.6v3.1a.6.6 0 1 1-1.2 0V6.2A.6.6 0 0 1 8 5.6zm0 6.25a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5z"/>
          </svg>
          <!-- 信息 -->
          <svg v-else viewBox="0 0 16 16" width="15" height="15" fill="currentColor">
            <path d="M8 1.3a6.7 6.7 0 1 0 0 13.4A6.7 6.7 0 0 0 8 1.3zm0 3.1a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5zM8.6 11.4a.6.6 0 1 1-1.2 0V7.3a.6.6 0 1 1 1.2 0v4.1z"/>
          </svg>
        </span>
        <span class="toast-text">{{ item.message }}</span>
        <button
          type="button"
          class="toast-close"
          aria-label="关闭提示"
          title="关闭"
          @click="dismissToast(item.id)"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  top: 12px;
  left: 12px;
  right: 12px;
  z-index: 10090;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}
.toast-item {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(420px, calc(100vw - 24px));
  padding: 7px 10px 7px 14px;
  border-radius: 6px;
  font-size: 12.5px;
  line-height: 1.45;
  font-weight: 500;
  color: var(--gb-fg);
  background: color-mix(in srgb, var(--gb-bg) 94%, var(--gb-fg));
  border: 1px solid color-mix(in srgb, var(--gb-fg) 14%, transparent);
  box-shadow:
    0 3px 10px -2px color-mix(in srgb, var(--gb-fg) 8%, rgba(0, 0, 0, 0.16)),
    0 10px 28px -4px color-mix(in srgb, var(--gb-fg) 6%, rgba(0, 0, 0, 0.22));
  word-break: break-word;
  pointer-events: auto;
  transform-origin: top center;
  backdrop-filter: blur(8px);
}
.toast-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.toast-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  margin-left: 2px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--gb-muted);
  cursor: pointer;
  transition: background-color 0.16s ease, color 0.16s ease;
}
.toast-close:hover {
  color: var(--gb-fg);
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
}
.toast-close:active {
  background: color-mix(in srgb, var(--gb-fg) 16%, transparent);
}
.toast-close:focus-visible {
  outline: 2px solid var(--gb-primary);
  outline-offset: 1px;
}
.toast-item.is-ok {
  border-color: color-mix(in srgb, #18a058 42%, var(--gb-border));
}
.toast-item.is-ok .toast-icon {
  color: color-mix(in srgb, #18a058 80%, var(--gb-fg));
}
.toast-item.is-err {
  border-color: color-mix(in srgb, #d03050 45%, var(--gb-border));
}
.toast-item.is-err .toast-icon {
  color: color-mix(in srgb, #d03050 80%, var(--gb-fg));
}
.toast-item.is-warn {
  border-color: color-mix(in srgb, #d97706 45%, var(--gb-border));
}
.toast-item.is-warn .toast-icon {
  color: color-mix(in srgb, #d97706 80%, var(--gb-fg));
}
.toast-item.is-info {
  border-color: color-mix(in srgb, #0284c7 42%, var(--gb-border));
}
.toast-item.is-info .toast-icon {
  color: color-mix(in srgb, #0284c7 80%, var(--gb-fg));
}

/* Naive UI NMessage 风格进出场 + 队列平滑位移动画 */
.n-msg-move {
  transition: transform 0.28s cubic-bezier(0.4, 0, 0.2, 1);
}
.n-msg-enter-active {
  transition:
    opacity 0.26s cubic-bezier(0, 0, 0.2, 1),
    transform 0.3s cubic-bezier(0, 0, 0.2, 1);
}
.n-msg-leave-active {
  position: absolute;
  transition:
    opacity 0.22s cubic-bezier(0.4, 0, 1, 1),
    transform 0.24s cubic-bezier(0.4, 0, 1, 1);
}
.n-msg-enter-from {
  opacity: 0;
  transform: translateY(-12px) scale(0.92);
}
.n-msg-leave-to {
  opacity: 0;
  transform: translateY(-10px) scale(0.92);
}
</style>
