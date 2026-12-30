<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { RemoteBranchItem } from '@shared/types';
import { apiPost, copyToClipboard } from '@/api/client';
import {
  repoStore,
  syncStateAfterAction,
  openCreateBranchFrom,
  openCreateWorktreeFrom,
  setPendingAction,
  clearPendingAction,
  isPendingAction,
} from '@/stores/repo';
import { showToast } from '@/stores/toast';
import { computeFloatingPosition, syncFloatingMenuStyle, type FloatingMenuStyle } from '@/utils/popups';

const props = defineProps<{
  repoData?: any;
  workspace?: string;
  searchQuery?: string;
  isSubmodule?: boolean;
}>();

const emit = defineEmits<{
  (e: 'create-from-base', branch: string): void;
}>();

const activeRepo = computed(() => props.repoData ?? repoStore.repo);
const activeWorkspace = computed(() => props.workspace || activeRepo.value?.repoRoot || activeRepo.value?.path || '');
const activeQuery = computed(() => (props.searchQuery !== undefined ? props.searchQuery : repoStore.searchQuery));
const pendingKey = (name: string) => (props.isSubmodule ? `${activeWorkspace.value}:${name}` : name);

const pageSize = 100;
const visibleCount = ref(pageSize);
const busyName = ref('');
const busyAction = ref('');

// 更多悬浮菜单状态
const activeMoreBranch = ref<RemoteBranchItem | null>(null);
const moreAnchorEl = ref<HTMLElement | null>(null);
const moreMenuRef = ref<HTMLElement | null>(null);
const moreMenuPos = ref<FloatingMenuStyle>({
  left: '0px',
  top: '0px',
  bottom: 'auto',
  maxHeight: '320px',
  maxWidth: 'calc(100vw - 16px)',
  transformOrigin: 'right top',
});
const confirmingKey = ref('');
const menuLoadingKey = ref('');
let morePosRaf = 0;

const MORE_MENU_POS_OPTS = {
  align: 'right' as const,
  fallbackWidth: 204,
  fallbackHeight: 150,
  maxHeight: 320,
  minMaxHeight: 110,
};

const PROTECTED = ['master', 'main', 'uat', 'test', 'demo', 'stage', 'pre_prod'];

function isProtectedRemote(name: string): boolean {
  return PROTECTED.some((p) => name === `origin/${p}` || name.endsWith(`/${p}`));
}

const filtered = computed(() => {
  const list = activeRepo.value?.remoteBranches || [];
  const q = activeQuery.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((b: RemoteBranchItem) => b.name.toLowerCase().includes(q));
});

const visibleItems = computed(() => filtered.value.slice(0, visibleCount.value));

watch(() => activeQuery.value, () => {
  visibleCount.value = pageSize;
});

function cancelMorePosRaf(): void {
  if (morePosRaf) {
    window.cancelAnimationFrame(morePosRaf);
    morePosRaf = 0;
  }
}

function closeMoreMenu(force = false): void {
  if (menuLoadingKey.value && !force) return;
  cancelMorePosRaf();
  activeMoreBranch.value = null;
  moreAnchorEl.value = null;
  confirmingKey.value = '';
  if (force) menuLoadingKey.value = '';
}

function syncMoreMenuPosition(): void {
  if (!activeMoreBranch.value) return;
  moreMenuPos.value = syncFloatingMenuStyle(
    moreAnchorEl.value,
    moreMenuRef.value,
    moreMenuPos.value,
    MORE_MENU_POS_OPTS,
  );
}

function scheduleMoreMenuPosition(): void {
  if (morePosRaf) return;
  morePosRaf = window.requestAnimationFrame(() => {
    morePosRaf = 0;
    syncMoreMenuPosition();
  });
}

async function openMoreMenu(b: RemoteBranchItem, ev: MouseEvent): Promise<void> {
  if (menuLoadingKey.value) return;
  const btn = ev.currentTarget as HTMLElement | null;
  if (activeMoreBranch.value?.name === b.name) {
    closeMoreMenu();
    return;
  }
  confirmingKey.value = '';
  activeMoreBranch.value = b;
  moreAnchorEl.value = btn;
  await nextTick();
  if (btn) {
    moreMenuPos.value = {
      ...computeFloatingPosition(btn, moreMenuRef.value, MORE_MENU_POS_OPTS),
      visibility: 'visible',
      opacity: '1',
      pointerEvents: 'auto',
    };
  }
}

async function fetchOnly(b: RemoteBranchItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyName.value) return;
  busyName.value = b.name;
  busyAction.value = 'fetch-only';
  try {
    const res = await apiPost('/api/fetch', { workspace: ws, branch: b.name });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || `已拉取 ${b.name}`, 'ok');
    } else {
      showToast(res.error || '拉取失败', 'err');
    }
  } finally {
    clearPendingAction();
    busyName.value = '';
    busyAction.value = '';
  }
}

async function checkoutRemote(b: RemoteBranchItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyName.value) return;
  busyName.value = b.name;
  busyAction.value = 'checkout';
  try {
    const res = await apiPost('/api/checkout', { workspace: ws, branch: b.name, isRemote: true });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || `已检出 ${b.name}`, 'ok');
    } else {
      showToast(res.error || '检出远程分支失败', 'err', 4000);
    }
  } finally {
    busyName.value = '';
    busyAction.value = '';
  }
}

async function mergeRemote(b: RemoteBranchItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyName.value) return;
  busyName.value = b.name;
  busyAction.value = 'fetch-merge';
  try {
    const res = await apiPost('/api/merge', { workspace: ws, branch: b.name, fetchFirst: true });
    await syncStateAfterAction(res.state, props.isSubmodule);
    if (res.ok) showToast(res.message || `已合并 ${b.name}`, 'ok');
    else showToast(res.error || '合并失败或存在冲突', 'err', 4500);
  } finally {
    clearPendingAction();
    busyName.value = '';
    busyAction.value = '';
  }
}

async function confirmDeleteRemote(b: RemoteBranchItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyName.value || isProtectedRemote(b.name)) return;
  clearPendingAction();
  busyName.value = b.name;
  try {
    const res = await apiPost('/api/delete-remote', { workspace: ws, branch: b.name });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || `已删除远端分支 ${b.name}`, 'ok');
    } else {
      showToast(res.error || '删除远端分支失败', 'err');
    }
  } finally {
    busyName.value = '';
  }
}

function handleCreateBranchFromRemote(branch: string): void {
  closeMoreMenu();
  if (props.isSubmodule) emit('create-from-base', branch);
  else openCreateBranchFrom(branch);
}

async function handleMenuDeleteRemote(b: RemoteBranchItem): Promise<void> {
  if (menuLoadingKey.value) return;
  if (confirmingKey.value !== 'del-remote-only') {
    confirmingKey.value = 'del-remote-only';
    return;
  }
  confirmingKey.value = '';
  menuLoadingKey.value = 'del-remote-only';
  nextTick(() => syncMoreMenuPosition());
  try {
    await confirmDeleteRemote(b);
  } finally {
    closeMoreMenu(true);
  }
}

async function copyName(name: string): Promise<void> {
  if (await copyToClipboard(name)) showToast(`已复制分支名：${name}`, 'ok');
}

function handleDocMouseDown(e: MouseEvent): void {
  if (!activeMoreBranch.value || menuLoadingKey.value) return;
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (moreMenuRef.value?.contains(t) || t.closest('[data-remote-more-btn]')) return;
  closeMoreMenu();
}

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') closeMoreMenu();
}

function handleScroll(e?: Event): void {
  const target = (e?.target as Node | null) || null;
  if (target && moreMenuRef.value?.contains(target)) return;
  if (!activeMoreBranch.value) return;
  if (!menuLoadingKey.value) {
    closeMoreMenu();
    return;
  }
  scheduleMoreMenuPosition();
}

function handleResize(): void {
  if (!activeMoreBranch.value) return;
  if (!menuLoadingKey.value) {
    closeMoreMenu();
    return;
  }
  scheduleMoreMenuPosition();
}

onMounted(() => {
  document.addEventListener('mousedown', handleDocMouseDown);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('scroll', handleScroll, true);
  window.addEventListener('resize', handleResize);
});
onUnmounted(() => {
  cancelMorePosRaf();
  document.removeEventListener('mousedown', handleDocMouseDown);
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('scroll', handleScroll, true);
  window.removeEventListener('resize', handleResize);
});
</script>

<template>
  <div class="list-wrap">
    <div v-if="!filtered.length" class="empty-tip">没有匹配的远程分支（可先点 Fetch）</div>
    <div v-for="b in visibleItems" :key="b.name" class="remote-item">
      <div class="ri-main">
        <div class="ri-name" :title="b.name" @click="copyName(b.name)">{{ b.name }}</div>
        <div class="ri-sub" :data-tip="`${b.hash} · ${b.relTime}${b.subject ? ` · ${b.subject}` : ''}`" data-tip-overflow>
          {{ b.hash }} · {{ b.relTime }}{{ b.subject ? ` · ${b.subject}` : '' }}
        </div>
      </div>
      <div class="ri-actions">
        <template v-if="isPendingAction('confirm-fetch-merge', pendingKey(b.name))">
          <button
            class="btn btn-sm btn-primary"
            :class="{ 'is-loading': busyName === b.name && busyAction === 'fetch-merge' }"
            :disabled="busyName === b.name"
            @click="mergeRemote(b)"
          >
            确认拉并合并
          </button>
          <button class="btn btn-sm" :disabled="busyName === b.name" @click="clearPendingAction">取消</button>
        </template>
        <template v-else-if="isPendingAction('fetch-merge', pendingKey(b.name))">
          <button
            class="btn btn-sm"
            :class="{ 'is-loading': busyName === b.name && busyAction === 'fetch-only' }"
            :disabled="busyName === b.name"
            @click="fetchOnly(b)"
          >
            仅拉取
          </button>
          <button class="btn btn-sm btn-primary" :disabled="busyName === b.name" @click="setPendingAction('confirm-fetch-merge', pendingKey(b.name))">拉并合并</button>
          <button class="btn btn-sm" :disabled="busyName === b.name" @click="clearPendingAction">取消</button>
        </template>
        <template v-else>
          <button
            class="btn btn-sm btn-primary"
            :disabled="busyName === b.name"
            data-tip="选择仅拉取或拉取并合并到当前分支"
            @click="setPendingAction('fetch-merge', pendingKey(b.name))"
          >
            拉取
          </button>
          <button
            class="btn btn-sm"
            :class="{ 'is-loading': busyName === b.name && busyAction === 'checkout' }"
            :disabled="busyName === b.name"
            data-tip="检出该远程分支到本地并跟踪"
            @click="checkoutRemote(b)"
          >
            检出
          </button>
          <button
            type="button"
            class="btn btn-sm btn-more"
            :class="{
              'is-open': activeMoreBranch?.name === b.name,
              'is-loading': Boolean(menuLoadingKey && activeMoreBranch?.name === b.name),
            }"
            :disabled="Boolean(menuLoadingKey && activeMoreBranch?.name === b.name)"
            data-remote-more-btn
            title="更多操作（+分支、+树、删除）"
            @click="openMoreMenu(b, $event)"
          >
            更多
          </button>
        </template>
      </div>
    </div>

    <button
      v-if="visibleCount < filtered.length"
      class="btn btn-sm load-more"
      @click="visibleCount += pageSize"
    >
      显示更多（剩余 {{ filtered.length - visibleCount }} 个，输入关键词可搜全部）
    </button>

    <!-- 远程分支「更多」悬浮菜单（完全对齐原版 L12191-12199） -->
    <Teleport to="body">
      <div
        v-if="activeMoreBranch"
        ref="moreMenuRef"
        class="ctx-menu gb-more-menu"
        :style="moreMenuPos"
      >
        <button
          type="button"
          class="ctx-item"
          :disabled="Boolean(menuLoadingKey)"
          @click="() => { const n = activeMoreBranch!.name; closeMoreMenu(); copyName(n); }"
        >
          <span class="ctx-item-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>
            <span>复制分支名</span>
          </span>
          <span class="ctx-sub">复制</span>
        </button>

        <button
          type="button"
          class="ctx-item"
          :disabled="Boolean(menuLoadingKey)"
          @click="handleCreateBranchFromRemote(activeMoreBranch!.name)"
        >
          <span class="ctx-item-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="4" r="2"/><circle cx="11" cy="6" r="2"/><circle cx="5" cy="12" r="2"/><path d="M5 6v4M11 8a3 3 0 0 1-3 3H7"/></svg>
            <span>基于此新建分支</span>
          </span>
          <span class="ctx-sub">+分支</span>
        </button>

        <button
          v-if="!isSubmodule"
          type="button"
          class="ctx-item"
          :disabled="Boolean(menuLoadingKey)"
          @click="() => { const n = activeMoreBranch!.name; closeMoreMenu(); openCreateWorktreeFrom('new-branch', n); }"
        >
          <span class="ctx-item-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2 4 7h2.5L3.5 11.5h9L9.5 7H12z"/><line x1="8" y1="11.5" x2="8" y2="14.5"/></svg>
            <span>基于此新建工作树</span>
          </span>
          <span class="ctx-sub">+树</span>
        </button>

        <template v-if="!isProtectedRemote(activeMoreBranch.name)">
          <div class="ctx-sep"></div>
          <button
            type="button"
            class="ctx-item danger"
            :class="{ 'is-confirming': confirmingKey === 'del-remote-only', 'is-loading': menuLoadingKey === 'del-remote-only' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="handleMenuDeleteRemote(activeMoreBranch)"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
              <span class="ctx-label">
                {{ menuLoadingKey === 'del-remote-only' ? '正在删除远程分支...' : confirmingKey === 'del-remote-only' ? '再次点击确认删除远程分支' : '删除远程分支' }}
              </span>
            </span>
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.list-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.remote-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--gb-card);
  transition: background-color 0.16s var(--gb-ease), border-color 0.16s var(--gb-ease);
}
.remote-item:hover {
  background: var(--gb-card-hover);
  border-color: var(--gb-border);
}
.ri-main {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ri-name {
  font-family: var(--gb-font-mono);
  font-size: 12.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.ri-sub {
  font-size: 11px;
  color: var(--gb-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ri-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  flex-wrap: nowrap;
}
.load-more {
  margin-top: 4px;
  align-self: center;
}
</style>
