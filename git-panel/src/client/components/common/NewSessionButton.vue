<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { openWorktreeSession, sendTaskPlanToCurrentSession } from '@/stores/repo';

const props = defineProps<{
  worktreePath: string;
  branch?: string;
  binding?: any | null;
}>();

const open = ref(false);
const busy = ref(false);
const planTarget = ref<'new' | 'current'>('new');
const menuRef = ref<HTMLElement | null>(null);
const btnRef = ref<HTMLElement | null>(null);
const menuPos = ref<{ left: string; top: string }>({ left: '0px', top: '0px' });

const eligibleItems = computed<any[]>(() => {
  const b = props.binding;
  if (!b) return [];
  const list: any[] = Array.isArray(b.items) && b.items.length ? b.items : [b];
  return list.filter((item: any) => {
    if (!item || !item.id) return false;
    const type = String(item.type || item.itemType || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
    const st = String(item.status || '').trim().toLowerCase();
    return type === 'bug' ? st === 'active' : st === 'doing' || st === 'wait' || st === 'pause';
  });
});

// 严格对齐原版 isZentaoPlanEligible (index.html L11485-11490)，并支持多任务关联
const isPlanEligible = computed(() => eligibleItems.value.length > 0);
const isMultiEligible = computed(() => eligibleItems.value.length > 1);
const canSendCurrent = computed(() => Boolean(window.sidecar?.agent?.sendMessage));

function formatItemId(item: any): string {
  if (!item) return '';
  if (item.displayId) return String(item.displayId);
  if (item.code) return String(item.code);
  const type = String(item.type || item.itemType || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
  return type === 'bug' ? `Bug #${item.id}` : `#${item.id}`;
}

const taskDisplayId = computed(() => {
  const list = eligibleItems.value;
  if (!list.length) return '';
  const firstId = formatItemId(list[0]);
  return list.length > 1 ? `${firstId} 等 ${list.length} 项` : firstId;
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
  planTarget.value = 'new';
  open.value = true;
  await nextTick();
  const anchor = btnRef.value;
  const menu = menuRef.value;
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    const menuW = menu?.offsetWidth || (isMultiEligible.value ? 310 : 220);
    const menuH = menu?.offsetHeight || (isMultiEligible.value ? 220 : 76);
    const pad = 8;
    const left = Math.min(Math.max(pad, rect.right - menuW), window.innerWidth - menuW - pad);
    const top = rect.bottom + 4 + menuH <= window.innerHeight - pad
      ? rect.bottom + 4
      : Math.max(pad, rect.top - menuH - 4);
    menuPos.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  }
}

async function pickBlankSession(): Promise<void> {
  open.value = false;
  if (busy.value) return;
  busy.value = true;
  try {
    await openWorktreeSession(props.worktreePath, props.branch || '', true, false);
  } finally {
    busy.value = false;
  }
}

async function pickPlan(taskKey = '', targetOverride?: 'new' | 'current'): Promise<void> {
  open.value = false;
  if (busy.value) return;
  const target = targetOverride || (isMultiEligible.value ? planTarget.value : 'new');
  busy.value = true;
  try {
    if (target === 'current' && canSendCurrent.value) {
      await sendTaskPlanToCurrentSession(props.worktreePath, props.branch || '', taskKey);
    } else {
      await openWorktreeSession(props.worktreePath, props.branch || '', true, true, taskKey);
    }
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
    <div v-if="open && isPlanEligible" ref="menuRef" class="ctx-menu gb-more-menu" :class="{ 'ns-multi-menu': isMultiEligible }" :style="menuPos">
      <button type="button" class="ctx-item" @click="pickBlankSession">
        <span>新建空白会话</span>
        <span class="ctx-sub">不触发</span>
      </button>

      <template v-if="!isMultiEligible">
        <button type="button" class="ctx-item primary" @click="pickPlan('', 'new')">
          <span>新建会话并触发任务计划</span>
          <span class="ctx-sub">{{ taskDisplayId }}</span>
        </button>
      </template>

      <template v-else>
        <div class="ns-divider"></div>
        <div v-if="canSendCurrent" class="ns-target-row">
          <span class="ns-target-label">触发到</span>
          <div class="ns-seg">
            <button
              type="button"
              class="ns-seg-btn"
              :class="{ active: planTarget === 'new' }"
              @click.stop="planTarget = 'new'"
            >
              新建对话
            </button>
            <button
              type="button"
              class="ns-seg-btn"
              :class="{ active: planTarget === 'current' }"
              title="直接将任务计划发送到当前打开的对话窗口"
              @click.stop="planTarget = 'current'"
            >
              当前对话
            </button>
          </div>
        </div>

        <button type="button" class="ctx-item primary" @click="pickPlan('')">
          <span>{{ planTarget === 'current' ? '发至当前对话：全部计划' : '新建会话：触发全部计划' }}</span>
          <span class="ctx-sub">{{ eligibleItems.length }} 项</span>
        </button>

        <div class="ns-sub-head">或单选某条任务触发计划</div>
        <div class="ns-task-list">
          <button
            v-for="it in eligibleItems"
            :key="it.key || it.id"
            type="button"
            class="ctx-item ns-task-item"
            :title="`${formatItemId(it)} ${it.title || ''}`"
            @click="pickPlan(String(it.key || it.id))"
          >
            <div class="ns-task-top">
              <span class="ns-task-id" :class="{ 'is-bug': it.type === 'bug' }">{{ formatItemId(it) }}</span>
              <span v-if="it.statusLabel" class="ns-task-st" :class="`st-${it.status || ''}`">{{ it.statusLabel }}</span>
              <span class="ns-task-mode">{{ planTarget === 'current' ? '当前对话' : '新建对话' }}</span>
            </div>
            <div class="ns-task-title">{{ it.title || formatItemId(it) }}</div>
          </button>
        </div>
      </template>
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

<style>
.ns-multi-menu {
  width: 316px;
  max-width: calc(100vw - 16px);
}
.ns-divider {
  height: 1px;
  background: var(--gb-border);
  margin: 4px 0;
}
.ns-target-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 6px 5px;
}
.ns-target-label {
  font-size: 11px;
  color: var(--gb-muted);
}
.ns-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--gb-fg) 6%, transparent);
  border: 1px solid var(--gb-border);
  gap: 2px;
}
.ns-seg-btn {
  border: none;
  background: transparent;
  color: var(--gb-muted);
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.12s var(--gb-ease);
}
.ns-seg-btn:hover {
  color: var(--gb-fg);
}
.ns-seg-btn.active {
  background: color-mix(in srgb, var(--gb-primary) 18%, transparent);
  color: var(--gb-primary-text);
  font-weight: 600;
}
.ns-sub-head {
  font-size: 10.5px;
  color: var(--gb-subtle);
  padding: 5px 8px 3px;
}
.ns-task-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 220px;
  overflow-y: auto;
}
.ns-task-item {
  display: flex !important;
  flex-direction: column;
  align-items: flex-start !important;
  gap: 3px;
  padding: 6px 8px !important;
  text-align: left;
  width: 100%;
}
.ns-task-top {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-width: 0;
}
.ns-task-id {
  font-family: var(--gb-font-mono);
  font-weight: 600;
  font-size: 11px;
  color: color-mix(in srgb, #6366f1 82%, var(--gb-fg));
  flex-shrink: 0;
}
.ns-task-id.is-bug {
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
}
.ns-task-st {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  line-height: 1.5;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
  color: var(--gb-muted);
}
.ns-task-st.st-doing,
.ns-task-st.st-active {
  background: rgba(32, 128, 240, 0.14);
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
}
.ns-task-st.st-wait,
.ns-task-st.st-pause {
  background: rgba(240, 160, 32, 0.14);
  color: color-mix(in srgb, var(--gb-amber) 76%, var(--gb-fg));
}
.ns-task-mode {
  margin-left: auto;
  font-size: 10px;
  color: var(--gb-subtle);
  flex-shrink: 0;
}
.ns-task-title {
  font-size: 11.5px;
  color: var(--gb-fg);
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
