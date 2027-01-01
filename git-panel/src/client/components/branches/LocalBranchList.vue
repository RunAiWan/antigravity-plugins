<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import type { LocalBranchItem } from '@shared/types';
import { apiPost, copyToClipboard } from '@/api/client';
import {
  repoStore,
  syncStateAfterAction,
  loadState,
  openWorktreeSession,
  openZentaoPicker,
  openCreateBranchFrom,
  openCreateWorktreeFrom,
  setPendingAction,
  clearPendingAction,
  isPendingAction,
} from '@/stores/repo';
import { showToast } from '@/stores/toast';
import { isWinPlatform, samePath } from '@/utils/path';
import { computeFloatingPosition, syncFloatingMenuStyle, type FloatingMenuStyle } from '@/utils/popups';
import ZentaoTaskStrip from '@/components/zentao/ZentaoTaskStrip.vue';
import NewSessionButton from '@/components/common/NewSessionButton.vue';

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

const busyBranch = ref('');
const switchingPath = ref('');
const busyAction = ref('');
const PROTECTED = new Set(['master', 'main', 'uat', 'test', 'demo', 'stage', 'pre_prod']);

// 更多菜单状态（Teleport 到 body）
const activeMoreBranch = ref<LocalBranchItem | null>(null);
const moreAnchorEl = ref<HTMLElement | null>(null);
const moreMenuRef = ref<HTMLElement | null>(null);
const moreMenuPos = ref<FloatingMenuStyle>({
  left: '0px',
  top: '0px',
  bottom: 'auto',
  maxHeight: '360px',
  maxWidth: 'calc(100vw - 16px)',
  transformOrigin: 'right top',
});
const confirmingKey = ref('');
const menuLoadingKey = ref('');
let morePosRaf = 0;

const MORE_MENU_POS_OPTS = {
  align: 'right' as const,
  fallbackWidth: 210,
  fallbackHeight: 180,
  maxHeight: 360,
  minMaxHeight: 120,
};

const isMac = computed(() => {
  const plat = String(repoStore.repo?.platform || activeRepo.value?.platform || '').toLowerCase();
  if (plat) return plat === 'darwin';
  return /mac/i.test(navigator.platform || navigator.userAgent || '');
});
const folderLabel = computed(() =>
  isMac.value ? '在访达中显示' : isWinPlatform(repoStore.repo?.platform || activeRepo.value?.platform) ? '在资源管理器打开' : '打开目录',
);
const folderSubLabel = computed(() => (isMac.value ? '访达' : '目录'));

const filteredBranches = computed(() => {
  const r = activeRepo.value;
  const list = r?.localBranches || [];
  const q = activeQuery.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((b: LocalBranchItem) => {
    const zt = !props.isSubmodule ? r?.zentaoBindings?.[b.name] : null;
    const ztItems = zt ? (Array.isArray(zt.items) && zt.items.length ? zt.items : [zt]) : [];
    const ztHay = ztItems
      .map((it: any) => `${it.id || ''} ${it.code || ''} ${it.displayId || ''} ${it.title || ''} ${it.backendName || ''}`)
      .join(' ')
      .toLowerCase();
    return b.name.toLowerCase().includes(q) || ztHay.includes(q);
  });
});

function formatTaskTag(item: any): string {
  if (!item) return '';
  const list = Array.isArray(item.items) && item.items.length ? item.items : [item];
  const first = list[0];
  const base = first.displayId
    ? String(first.displayId)
    : first.code
      ? String(first.code)
      : (String(first.type || first.itemType || 'task').toLowerCase() === 'bug' ? `Bug #${first.id}` : `#${first.id}`);
  return list.length > 1 ? `${base} 等 ${list.length} 项` : base;
}

function needsPush(b: LocalBranchItem): boolean {
  if (PROTECTED.has(b.name)) return false;
  return Boolean((b.ahead || 0) > 0 || !b.upstream || b.gone);
}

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

async function openMoreMenu(b: LocalBranchItem, ev: MouseEvent): Promise<void> {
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

async function runMenuAsync(key: string, requireConfirm: boolean, fn: () => Promise<void>): Promise<void> {
  if (menuLoadingKey.value) return;
  if (requireConfirm && confirmingKey.value !== key) {
    confirmingKey.value = key;
    return;
  }
  confirmingKey.value = '';
  menuLoadingKey.value = key;
  nextTick(() => syncMoreMenuPosition());
  try {
    await fn();
  } finally {
    closeMoreMenu(true);
  }
}

async function switchToWorktree(b: LocalBranchItem): Promise<void> {
  if (!b.worktreePath || switchingPath.value) return;
  switchingPath.value = b.worktreePath;
  try {
    await openWorktreeSession(b.worktreePath, b.name, false);
  } finally {
    if (switchingPath.value === b.worktreePath) switchingPath.value = '';
  }
}

async function checkoutBranch(b: LocalBranchItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || b.isCurrent || busyBranch.value || switchingPath.value) return;
  if (!props.isSubmodule && b.worktreePath) {
    await switchToWorktree(b);
    return;
  }
  busyBranch.value = b.name;
  busyAction.value = 'checkout';
  try {
    const res = await apiPost('/api/checkout', { workspace: ws, branch: b.name });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || `已切换到 ${b.name}`, 'ok');
    } else {
      showToast(res.error || '切换分支失败', 'err', 4000);
    }
  } finally {
    busyBranch.value = '';
    busyAction.value = '';
  }
}

async function fetchOnly(b: LocalBranchItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyBranch.value) return;
  busyBranch.value = b.name;
  busyAction.value = 'fetch-only';
  try {
    const res = await apiPost('/api/fetch', {
      workspace: ws,
      branch: b.upstream || `origin/${b.name}`,
      localBranch: b.name,
    });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || `已拉取更新 ${b.name}`, 'ok');
    } else {
      showToast(res.error || '拉取失败', 'err');
    }
  } finally {
    clearPendingAction();
    busyBranch.value = '';
    busyAction.value = '';
  }
}

async function fetchAndMerge(b: LocalBranchItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || b.isCurrent || busyBranch.value) return;
  const target = b.upstream && !b.gone ? b.upstream : b.name;
  busyBranch.value = b.name;
  busyAction.value = 'fetch-merge';
  try {
    const res = await apiPost('/api/merge', {
      workspace: ws,
      branch: target,
      localBranch: b.name,
      fetchFirst: Boolean(b.upstream && !b.gone),
    });
    await syncStateAfterAction(res.state, props.isSubmodule);
    if (res.ok) showToast(res.message || `已合并 ${target}`, 'ok');
    else showToast(res.error || '合并存在冲突或失败', 'err', 4500);
  } finally {
    clearPendingAction();
    busyBranch.value = '';
    busyAction.value = '';
  }
}

async function pullWorktree(wtPath: string): Promise<void> {
  const ws = activeWorkspace.value;
  if (!wtPath) return;
  const res = await apiPost('/api/pull', { workspace: wtPath });
  if (res.ok) {
    if (!props.isSubmodule && ws && samePath(wtPath, ws) && res.state) {
      await syncStateAfterAction(res.state, false);
    } else {
      await loadState(false);
    }
    showToast(res.message || '已拉取工作树更新', 'ok');
  } else {
    showToast(res.error || '拉取失败', 'err', 4000);
  }
}

async function pushBranch(b: LocalBranchItem, targetWs?: string): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyBranch.value) return;
  const useWs = targetWs || ws;
  busyBranch.value = b.name;
  try {
    const res = await apiPost('/api/push', {
      workspace: useWs,
      branch: b.name,
    });
    if (res.ok) {
      if (!props.isSubmodule && samePath(useWs, ws) && res.state) {
        await syncStateAfterAction(res.state, false);
      } else {
        await loadState(false);
      }
      showToast(res.message || `已推送 ${b.name}`, 'ok');
    } else {
      showToast(res.error || '推送失败', 'err', 4000);
    }
  } finally {
    busyBranch.value = '';
  }
}

async function openWtTarget(wtPath: string, target: 'terminal' | 'finder'): Promise<void> {
  const res = await apiPost('/api/worktree/open', {
    workspace: activeWorkspace.value,
    worktreePath: wtPath,
    target,
  });
  if (res.ok) showToast(res.message || '已打开', 'ok');
  else showToast(res.error || '打开失败', 'err');
}

async function confirmDeleteBranch(b: LocalBranchItem, deleteRemote: boolean, force: boolean): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || b.isCurrent || busyBranch.value) return;
  const isProtected = PROTECTED.has(b.name);
  busyBranch.value = b.name;
  busyAction.value = 'force-del';
  try {
    const res = await apiPost('/api/delete', {
      workspace: ws,
      branch: b.name,
      force,
      deleteRemote: !isProtected && deleteRemote,
    });
    if (res.ok) {
      clearPendingAction();
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || `已删除分支 ${b.name}`, 'ok');
    } else if (!force && /not fully merged|git branch -D|未完全合并/i.test(String(res.error || ''))) {
      setPendingAction(deleteRemote ? 'force-del-remote' : 'force-del', pendingKey(b.name));
      showToast(`分支 ${b.name} 尚未完全合并，请点「强制删除」确认`, 'warn');
    } else {
      clearPendingAction();
      showToast(res.error || '删除分支失败', 'err', 4000);
    }
  } finally {
    busyBranch.value = '';
    busyAction.value = '';
  }
}

async function copyName(name: string): Promise<void> {
  if (await copyToClipboard(name)) showToast(`已复制分支名：${name}`, 'ok');
}

function handleMenuBindTask(b: LocalBranchItem): void {
  const anchor = moreAnchorEl.value;
  closeMoreMenu();
  openZentaoPicker({
    anchorEl: anchor,
    branch: b.name,
    workspace: b.worktreePath || activeWorkspace.value,
  });
}

function handleMenuBranchFrom(b: LocalBranchItem): void {
  closeMoreMenu();
  if (props.isSubmodule) emit('create-from-base', b.name);
  else openCreateBranchFrom(b.name);
}

function handleMenuWtFromLocal(b: LocalBranchItem): void {
  closeMoreMenu();
  openCreateWorktreeFrom('existing', b.name);
}

function handleDocMouseDown(e: MouseEvent): void {
  if (!activeMoreBranch.value || menuLoadingKey.value) return;
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (moreMenuRef.value?.contains(t) || t.closest('[data-local-more-btn]')) return;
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
    <div v-if="!filteredBranches.length" class="empty-tip">没有匹配的本地分支</div>
    <div
      v-for="b in filteredBranches"
      :key="b.name"
      class="branch-item"
      :class="{ 'is-current': b.isCurrent }"
    >
      <div class="bi-main">
        <div class="bi-top">
          <span class="bi-name" :title="b.name" @click="copyName(b.name)">
            <span v-if="b.isCurrent" class="branch-dot"></span>
            <span class="bi-name-text">{{ b.name }}</span>
          </span>
          <span v-if="b.behind > 0" class="badge">{{ b.behind }}↓</span>
          <span v-if="b.ahead > 0" class="badge badge-blue">{{ b.ahead }}↑</span>
          <span v-if="b.worktreePath" class="badge badge-blue">🌲 工作树中</span>
          <span v-if="b.gone" class="badge badge-red">gone</span>
        </div>
        <div class="bi-sub" :data-tip="`${b.hash} · ${b.relTime}${b.subject ? ` · ${b.subject}` : ''}`" data-tip-overflow>
          {{ b.hash }} · {{ b.relTime }}{{ b.subject ? ` · ${b.subject}` : '' }}
        </div>
        <ZentaoTaskStrip
          v-if="!isSubmodule && repoStore.repo?.zentaoAvailable && repoStore.repo?.zentaoBindings?.[b.name]"
          :branch="b.name"
          :workspace="b.worktreePath || activeWorkspace"
          :binding="repoStore.repo.zentaoBindings[b.name]"
          :is-current-workspace="Boolean(b.isCurrent)"
          :can-fix-bug="Boolean(b.isCurrent || b.worktreePath)"
          :show-unbound="false"
        />
      </div>

      <div class="bi-actions">
        <span v-if="b.isCurrent" class="badge badge-green">当前</span>
        <template v-else-if="!isSubmodule && b.worktreePath">
          <button
            class="btn btn-sm btn-primary"
            :class="{ 'is-loading': switchingPath === b.worktreePath }"
            :disabled="Boolean(switchingPath)"
            data-tip="切入该分支所在的工作树及对应会话窗口"
            @click="switchToWorktree(b)"
          >
            {{ switchingPath === b.worktreePath ? '切入中…' : '切入' }}
          </button>
          <NewSessionButton
            :worktree-path="b.worktreePath"
            :branch="b.name"
            :binding="repoStore.repo?.zentaoAvailable ? repoStore.repo?.zentaoBindings?.[b.name] || null : null"
          />
          <button
            type="button"
            class="btn btn-sm btn-more"
            :class="{
              'is-open': activeMoreBranch?.name === b.name,
              'is-loading': Boolean(menuLoadingKey && activeMoreBranch?.name === b.name),
            }"
            :disabled="Boolean(menuLoadingKey && activeMoreBranch?.name === b.name)"
            data-local-more-btn
            title="更多操作（复制分支名、拉取、打开目录/终端）"
            @click="openMoreMenu(b, $event)"
          >
            更多
          </button>
        </template>
        <template v-else-if="isPendingAction('force-del', pendingKey(b.name)) || isPendingAction('force-del-remote', pendingKey(b.name))">
          <button
            class="btn btn-sm btn-danger"
            :class="{ 'is-loading': busyBranch === b.name && busyAction === 'force-del' }"
            :disabled="busyBranch === b.name"
            data-tip="使用 git branch -D 强制删除未完全合并的分支"
            @click="confirmDeleteBranch(b, isPendingAction('force-del-remote', pendingKey(b.name)), true)"
          >
            强制删除
          </button>
          <button class="btn btn-sm" :disabled="busyBranch === b.name" @click="clearPendingAction">取消</button>
        </template>
        <template v-else-if="isPendingAction('confirm-fetch-merge', pendingKey(b.name))">
          <button
            class="btn btn-sm btn-primary"
            :class="{ 'is-loading': busyBranch === b.name && busyAction === 'fetch-merge' }"
            :disabled="busyBranch === b.name"
            @click="fetchAndMerge(b)"
          >
            确认拉并合并
          </button>
          <button class="btn btn-sm" :disabled="busyBranch === b.name" @click="clearPendingAction">取消</button>
        </template>
        <template v-else-if="isPendingAction('fetch-merge', pendingKey(b.name))">
          <button
            class="btn btn-sm"
            :class="{ 'is-loading': busyBranch === b.name && busyAction === 'fetch-only' }"
            :disabled="busyBranch === b.name"
            @click="fetchOnly(b)"
          >
            仅拉取
          </button>
          <button class="btn btn-sm btn-primary" :disabled="busyBranch === b.name" @click="setPendingAction('confirm-fetch-merge', pendingKey(b.name))">拉并合并</button>
          <button class="btn btn-sm" :disabled="busyBranch === b.name" @click="clearPendingAction">取消</button>
        </template>
        <template v-else>
          <button
            v-if="b.upstream && !b.gone"
            class="btn btn-sm btn-primary"
            :disabled="busyBranch === b.name"
            data-tip="选择仅拉取更新或拉取并合并到当前分支"
            @click="setPendingAction('fetch-merge', pendingKey(b.name))"
          >
            拉取
          </button>
          <button
            class="btn btn-sm"
            :class="{ 'is-loading': busyBranch === b.name && busyAction === 'checkout' }"
            :disabled="busyBranch === b.name"
            :data-tip="`切换到分支 ${b.name}`"
            @click="checkoutBranch(b)"
          >
            切换
          </button>
          <button
            type="button"
            class="btn btn-sm btn-more"
            :class="{
              'is-open': activeMoreBranch?.name === b.name,
              'is-loading': Boolean(menuLoadingKey && activeMoreBranch?.name === b.name),
            }"
            :disabled="Boolean(menuLoadingKey && activeMoreBranch?.name === b.name)"
            data-local-more-btn
            title="更多操作（+树、推送、删除）"
            @click="openMoreMenu(b, $event)"
          >
            更多
          </button>
        </template>
      </div>
    </div>

    <!-- 本地分支 / 本地工作树分支「更多」悬浮菜单（完全对齐原版 L12148-12191） -->
    <Teleport to="body">
      <div
        v-if="activeMoreBranch"
        ref="moreMenuRef"
        class="ctx-menu gb-more-menu"
        :style="moreMenuPos"
      >
        <!-- 1. 绑定 / 切换研发任务 -->
        <button
          v-if="!isSubmodule && repoStore.repo?.zentaoAvailable && activeMoreBranch.name"
          type="button"
          class="ctx-item primary"
          :disabled="Boolean(menuLoadingKey)"
          @click="handleMenuBindTask(activeMoreBranch)"
        >
          <span class="ctx-item-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="4" r="2"/><circle cx="11" cy="6" r="2"/><circle cx="5" cy="12" r="2"/><path d="M5 6v4M11 8a3 3 0 0 1-3 3H7"/></svg>
            <span>
              {{
                repoStore.repo?.zentaoBindings?.[activeMoreBranch.name]
                  ? `切换研发任务 (${formatTaskTag(repoStore.repo.zentaoBindings[activeMoreBranch.name])})`
                  : '绑定研发任务'
              }}
            </span>
          </span>
          <span class="ctx-sub">任务</span>
        </button>

        <!-- 2. 复制分支名 -->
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

        <!-- 3A. 工作树分支专属项 -->
        <template v-if="!isSubmodule && activeMoreBranch.worktreePath">
          <button
            type="button"
            class="ctx-item"
            :disabled="Boolean(menuLoadingKey)"
            @click="handleMenuBranchFrom(activeMoreBranch)"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="4" r="2"/><circle cx="11" cy="6" r="2"/><circle cx="5" cy="12" r="2"/><path d="M5 6v4M11 8a3 3 0 0 1-3 3H7"/></svg>
              <span>基于此新建分支</span>
            </span>
            <span class="ctx-sub">+分支</span>
          </button>

          <button
            v-if="activeMoreBranch.upstream && !activeMoreBranch.gone"
            type="button"
            class="ctx-item"
            :class="{ 'is-loading': menuLoadingKey === 'pull-wt' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMenuAsync('pull-wt', false, () => pullWorktree(activeMoreBranch!.worktreePath!))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10"/></svg>
              <span>{{ menuLoadingKey === 'pull-wt' ? '正在拉取...' : '拉取工作树更新' }}</span>
            </span>
            <span class="ctx-sub">Pull</span>
          </button>

          <button
            v-if="needsPush(activeMoreBranch)"
            type="button"
            class="ctx-item primary"
            :class="{ 'is-confirming': confirmingKey === 'push-wt', 'is-loading': menuLoadingKey === 'push-wt' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMenuAsync('push-wt', true, () => pushBranch(activeMoreBranch!, activeMoreBranch!.worktreePath!))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V5M4.5 8.5 8 5l3.5 3.5M3 2.5h10"/></svg>
              <span class="ctx-label">
                {{
                  menuLoadingKey === 'push-wt'
                    ? '正在推送...'
                    : confirmingKey === 'push-wt'
                      ? '再次点击确认推送'
                      : activeMoreBranch.ahead > 0
                        ? `推送 ${activeMoreBranch.ahead} 个提交`
                        : '推送到远端'
                }}
              </span>
            </span>
            <span class="ctx-sub">{{ activeMoreBranch.ahead > 0 ? `↑${activeMoreBranch.ahead}` : 'Push' }}</span>
          </button>

          <div class="ctx-sep"></div>
          <button
            type="button"
            class="ctx-item"
            :class="{ 'is-loading': menuLoadingKey === 'open-term' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMenuAsync('open-term', false, () => openWtTarget(activeMoreBranch!.worktreePath!, 'terminal'))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 5 7 8 3 11"/><line x1="8.5" y1="11" x2="13" y2="11"/></svg>
              <span>在终端中打开</span>
            </span>
            <span class="ctx-sub">终端</span>
          </button>
          <button
            type="button"
            class="ctx-item"
            :class="{ 'is-loading': menuLoadingKey === 'open-finder' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMenuAsync('open-finder', false, () => openWtTarget(activeMoreBranch!.worktreePath!, 'finder'))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"/></svg>
              <span>{{ folderLabel }}</span>
            </span>
            <span class="ctx-sub">{{ folderSubLabel }}</span>
          </button>
        </template>

        <!-- 3B. 普通本地分支专属项 -->
        <template v-else>
          <button
            v-if="isSubmodule"
            type="button"
            class="ctx-item"
            :disabled="Boolean(menuLoadingKey)"
            @click="handleMenuBranchFrom(activeMoreBranch)"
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
            @click="handleMenuWtFromLocal(activeMoreBranch)"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2 4 7h2.5L3.5 11.5h9L9.5 7H12z"/><line x1="8" y1="11.5" x2="8" y2="14.5"/></svg>
              <span>基于此新建工作树</span>
            </span>
            <span class="ctx-sub">+树</span>
          </button>

          <button
            v-if="needsPush(activeMoreBranch)"
            type="button"
            class="ctx-item primary"
            :class="{ 'is-confirming': confirmingKey === 'push-local', 'is-loading': menuLoadingKey === 'push-local' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMenuAsync('push-local', true, () => pushBranch(activeMoreBranch!))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V5M4.5 8.5 8 5l3.5 3.5M3 2.5h10"/></svg>
              <span class="ctx-label">
                {{
                  menuLoadingKey === 'push-local'
                    ? '正在推送...'
                    : confirmingKey === 'push-local'
                      ? '再次点击确认推送'
                      : activeMoreBranch.ahead > 0
                        ? `推送 ${activeMoreBranch.ahead} 个提交`
                        : '推送到远端'
                }}
              </span>
            </span>
            <span class="ctx-sub">{{ activeMoreBranch.ahead > 0 ? `↑${activeMoreBranch.ahead}` : 'Push' }}</span>
          </button>

          <div class="ctx-sep"></div>
          <button
            type="button"
            class="ctx-item danger"
            :class="{ 'is-confirming': confirmingKey === 'del-local', 'is-loading': menuLoadingKey === 'del-local' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMenuAsync('del-local', true, () => confirmDeleteBranch(activeMoreBranch!, false, false))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
              <span class="ctx-label">
                {{ menuLoadingKey === 'del-local' ? '正在删除分支...' : confirmingKey === 'del-local' ? '再次点击确认仅删本地' : '仅删除本地分支' }}
              </span>
            </span>
          </button>
          <button
            v-if="!PROTECTED.has(activeMoreBranch.name)"
            type="button"
            class="ctx-item danger"
            :class="{ 'is-confirming': confirmingKey === 'del-remote', 'is-loading': menuLoadingKey === 'del-remote' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMenuAsync('del-remote', true, () => confirmDeleteBranch(activeMoreBranch!, true, false))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
              <span class="ctx-label">
                {{ menuLoadingKey === 'del-remote' ? '正在删除分支...' : confirmingKey === 'del-remote' ? '再次点击确认删本地+远程' : '删除本地及远程分支' }}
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
.branch-item {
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
.branch-item:hover {
  background: var(--gb-card-hover);
  border-color: var(--gb-border);
}
.branch-item.is-current {
  border-color: color-mix(in srgb, var(--gb-primary) 45%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 8%, var(--gb-card));
}
.bi-main {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bi-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.bi-top .badge {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 1.3;
  padding: 0 4px;
  border-radius: 3px;
}
.bi-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-family: var(--gb-font-mono);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
}
.bi-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.bi-sub {
  font-size: 11px;
  color: var(--gb-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bi-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  flex-wrap: nowrap;
}
</style>
