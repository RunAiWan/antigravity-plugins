<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

const iframeRef = ref<HTMLIFrameElement | null>(null);

function buildSrc(): string {
  const p = new URLSearchParams(location.search || '');
  const qs = new URLSearchParams();
  const token = p.get('token');
  const conversationId = p.get('conversationId');
  if (token) qs.set('token', token);
  if (conversationId) qs.set('conversationId', conversationId);
  const q = qs.toString();
  return q ? `/agw?${q}` : '/agw';
}

const src = buildSrc();
let observer: MutationObserver | null = null;

function sendTheme(): void {
  const win = iframeRef.value?.contentWindow;
  if (!win) return;
  try {
    const bodyStyle = getComputedStyle(document.body);
    const vars: Record<string, string> = {};
    const bg = bodyStyle.backgroundColor;
    const fg = bodyStyle.color;
    if (bg && bg !== 'rgba(0, 0, 0, 0)') vars['--background'] = bg;
    if (fg) vars['--foreground'] = fg;
    win.postMessage({ type: 'theme-change', data: { cssVariables: vars } }, '*');
  } catch {}
}

function onLoad(): void {
  sendTheme();
  setTimeout(sendTheme, 120);
}

onMounted(() => {
  observer = new MutationObserver(() => sendTheme());
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
});

onUnmounted(() => {
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <div class="aigw-wrap">
    <iframe
      ref="iframeRef"
      class="aigw-frame"
      :src="src"
      title="AI 协议转换"
      @load="onLoad"
    />
  </div>
</template>

<style scoped>
.aigw-wrap {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  display: flex;
}
.aigw-frame {
  flex: 1 1 0;
  width: 100%;
  height: 100%;
  min-height: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  display: block;
}
</style>
