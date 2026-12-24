<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { openWorktreeSession } from '@/stores/repo';

const props = defineProps<{
  worktreePath: string;
  branch?: string;
  binding?: any | null;
}>();

const open = ref(false);
const busy = ref(false);
const menuRef = ref<HTMLElement | null>(null);
const btnRef = ref<HTMLElement | null>(null);
const menuPos = ref<{ left: string; top: string }>({ left: '0px', top: '0px' });

// 严格对齐原版 isZentaoPlanEligible (index.html L11485-11490)
const isPlanEligible = computed(() => {
  const item = props.binding;
  if (!item || !item.id) return false;
  const type = String(item.type || item.itemType || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
  const st = String(item.status || '').trim().toLowerCase();
  return type === 'bug' ? st === 'active' : st === 'doing' || st === 'wait' || st === 'pause';
});

const taskDisplayId = computed(() => {
  const item = props.binding;
  if (!item) return '';
  if (item.displayId) return String(item.displayId);
  if (item.code) return String(item.code);
  const type = String(item.type || item.itemType || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
  return type === 'bug' ? `Bug #${item.id}` : `#${item.id}`;
});

async function handleButtonClick(): Promise<void> {
  if (busy.value) return;
  if (!isPlanEligible.value) {
    busy.value = true;
    try {
      await openWorktreeSession(props.worktreePath, props.branch || '', true, false);
    } finally {
      busy.value = false;
    }
    return;
  }
  if (open.value) {
    open.value = false;
    return;
  }
  open.value = true;
  await nextTick();
  const anchor = btnRef.value;
  const menu = menuRef.value;
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    const menuW = menu?.offsetWidth || 220;
    const menuH = menu?.offsetHeight || 76;
    const pad = 8;
    const left = Math.min(Math.max(pad, rect.right - menuW), window.innerWidth - menuW - pad);
    const top = rect.bottom + 4 + menuH <= window.innerHeight - pad
      ? rect.bottom + 4
      : Math.max(pad, rect.top - menuH - 4);
    menuPos.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  }
}

async function pickMode(triggerPlan: boolean): Promise<void> {
  open.value = false;
  if (busy.value) return;
  busy.value = true;
  try {
    await openWorktreeSession(props.worktreePath, props.branch || '', true, triggerPlan);
  } finally {
    busy.value = false;
  }
}

function handleDocMouseDown(e: MouseEvent): void {
  if (!open.value) return;
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (menuRef.value?.contains(t) || btnRef.value?.contains(t)) return;
  open.value = false;
}

function handleKeydown(e: KeyboardEvent): void {
  if (open.value && e.key === 'Escape') open.value = false;
}

function handleScroll(): void {
  if (open.value) open.value = false;
}

onMounted(() => {
  document.addEventListener('mousedown', handleDocMouseDown);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('scroll', handleScroll, true);
});
onUnmounted(() => {
  document.removeEventListener('mousedown', handleDocMouseDown);
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('scroll', handleScroll, true);
});
</script>

<template>
  <button
    ref="btnRef"
    type="button"
    class="btn btn-sm new-session-btn"
    :class="{ 'is-open': open, 'is-loading': busy }"
    :disabled="busy"
    :data-tip="isPlanEligible ? '选择新建空白会话，或带关联任务自动触发计划' : '为该工作树新建一个 Antigravity 会话窗口'"
    @click.stop="handleButtonClick"
  >
    <span>+会话</span>
    <svg
      v-if="isPlanEligible"
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <polyline points="4 6 8 10 12 6" />
    </svg>
  </button>

  <Teleport to="body">
    <div v-if="open && isPlanEligible" ref="menuRef" class="ctx-menu gb-more-menu" :style="menuPos">
      <button type="button" class="ctx-item" @click="pickMode(false)">
        <span>新建空白会话</span>
        <span class="ctx-sub">不触发</span>
      </button>
      <button type="button" class="ctx-item primary" @click="pickMode(true)">
        <span>新建会话并触发任务计划</span>
        <span class="ctx-sub">{{ taskDisplayId }}</span>
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.new-session-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.new-session-btn.is-open {
  color: var(--gb-primary-text);
  border-color: color-mix(in srgb, var(--gb-primary) 42%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 12%, transparent);
}
</style>
