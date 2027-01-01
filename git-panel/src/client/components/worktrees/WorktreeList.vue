<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import type { WorktreeItem } from '@shared/types';
import { apiPost } from '@/api/client';
import { repoStore, applyRepoState, loadState, openWorktreeSession, switchWorkspace, setPendingAction, clearPendingAction, isPendingAction } from '@/stores/repo';
import { showToast } from '@/stores/toast';
import {
  mrStore,
  markEnvsResolvedInMrPanel,
  markConflictFinishEventConsumed,
  checkMrConflictStatus,
  notifyConflictFinishStart,
  notifyConflictFinishDone,
} from '@/stores/mr';
import { isWinPlatform, samePath } from '@/utils/path';
import { computeFloatingPosition, syncFloatingMenuStyle, type FloatingMenuStyle } from '@/utils/popups';
import ZentaoTaskStrip from '@/components/zentao/ZentaoTaskStrip.vue';
import NewSessionButton from '@/components/common/NewSessionButton.vue';

const PROTECTED_BRANCHES = new Set(['master', 'main', 'uat', 'test', 'demo', 'stage', 'pre_prod']);

const busyPath = ref('');
const switchingPath = ref('');
const cleaningMerged = ref(false);
const pruning = ref(false);

// 悬浮菜单状态（IDE 下拉 & 更多操作下拉，Teleport 到 body，避免被裁切）
const activeIdeWt = ref<WorktreeItem | null>(null);
const ideMenuRef = ref<HTMLElement | null>(null);
const ideMenuPos = ref<FloatingMenuStyle>({
  left: '0px',
  top: '0px',
  bottom: 'auto',
  maxHeight: '360px',
  maxWidth: 'calc(100vw - 16px)',
  transformOrigin: 'right top',
});

const activeMoreWt = ref<WorktreeItem | null>(null);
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

// 工作树备注编辑弹窗状态
const noteModalWt = ref<WorktreeItem | null>(null);
const noteDraft = ref('');
const noteSaving = ref(false);
const noteInputRef = ref<HTMLInputElement | null>(null);

const isMac = computed(() => {
  const plat = String(repoStore.repo?.platform || '').toLowerCase();
  if (plat) return plat === 'darwin';
  return /mac/i.test(navigator.platform || navigator.userAgent || '');
});
const folderLabel = computed(() =>
  isMac.value ? '在访达中显示' : isWinPlatform(repoStore.repo?.platform) ? '在资源管理器打开' : '打开目录',
);
const folderSubLabel = computed(() => (isMac.value ? '访达' : '目录'));

const allWts = computed(() => repoStore.repo?.worktrees || []);

const worktrees = computed(() => {
  const r = repoStore.repo;
  const q = repoStore.searchQuery.trim().toLowerCase();
  const list = allWts.value.filter((w) => {
    if (!q) return true;
    const zt = r?.zentaoBindings?.[w.branch];
    const ztItems = zt ? (Array.isArray(zt.items) && zt.items.length ? zt.items : [zt]) : [];
    const ztHay = ztItems
      .map((it: any) => `${it.id || ''} ${it.code || ''} ${it.displayId || ''} ${it.title || ''} ${it.backendName || ''}`)
      .join(' ')
      .toLowerCase();
    return (
      (w.branch || '').toLowerCase().includes(q)
      || (w.name || '').toLowerCase().includes(q)
      || (w.path || '').toLowerCase().includes(q)
      || (w.note || '').toLowerCase().includes(q)
      || ztHay.includes(q)
    );
  });
  return [...list].sort((a, b) => Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)));
});

const hasPrunable = computed(() => allWts.value.some((w) => w.prunable || !w.exists));
const hasConflictSignal = computed(() =>
  Boolean(
    repoStore.showWtConflictBox
    || repoStore.repo?.isMerging
    || (repoStore.repo?.changes?.conflicts || 0) > 0
    || mrStore.conflictEnvs.length > 0
    || allWts.value.some((w) => w.isMerging || (w.conflictsCount || 0) > 0 || w.conflictTarget),
  ),
);
const mergedCleanableCount = computed(
  () =>
    allWts.value.filter(
      (w) =>
        !w.isMain
        && !w.detached
        && !w.conflictTarget
        && w.isMergedToMain
        && w.changesCount === 0
        && w.conflictsCount === 0
        && !w.isMerging
        && !(w.unpushedCount && w.unpushedCount > 0),
    ).length,
);

function titleBranch(wt: WorktreeItem): string {
  return wt.branch || (wt.detached ? `detached @ ${wt.shortHash || ''}` : wt.name);
}

function isConflictWt(wt: WorktreeItem): boolean {
  return Boolean(wt.conflictTarget?.targetEnv || /^resolve-/.test(wt.name || ''));
}

function canDelBranch(wt: WorktreeItem): boolean {
  return Boolean(wt.branch && !PROTECTED_BRANCHES.has(wt.branch));
}

function toggleCreate(): void {
  repoStore.showCreateWorktree = !repoStore.showCreateWorktree;
  if (repoStore.showCreateWorktree) repoStore.showWtConflictBox = false;
}

function toggleConflict(): void {
  repoStore.showWtConflictBox = !repoStore.showWtConflictBox;
  if (repoStore.showWtConflictBox) repoStore.showCreateWorktree = false;
}

function cancelMorePosRaf(): void {
  if (morePosRaf) {
    window.cancelAnimationFrame(morePosRaf);
    morePosRaf = 0;
  }
}

function closeMenus(force = false): void {
  if (menuLoadingKey.value && !force) return;
  cancelMorePosRaf();
  activeIdeWt.value = null;
  activeMoreWt.value = null;
  moreAnchorEl.value = null;
  confirmingKey.value = '';
  if (force) menuLoadingKey.value = '';
}

const MORE_MENU_POS_OPTS = {
  align: 'right' as const,
  fallbackWidth: 210,
  fallbackHeight: 160,
  maxHeight: 360,
  minMaxHeight: 120,
};

function positionFloatingMenu(anchor: HTMLElement, menuEl: HTMLElement | null): FloatingMenuStyle {
  return computeFloatingPosition(anchor, menuEl, MORE_MENU_POS_OPTS);
}

function syncMoreMenuPosition(): void {
  if (!activeMoreWt.value) return;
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

async function handleIdeButtonClick(wt: WorktreeItem, ev: MouseEvent): Promise<void> {
  const btn = ev.currentTarget as HTMLElement | null;
  if (repoStore.ides.length <= 1) {
    closeMenus();
    await openTarget(wt, 'ide');
    return;
  }
  if (activeIdeWt.value && samePath(activeIdeWt.value.path, wt.path)) {
    activeIdeWt.value = null;
    return;
  }
  activeMoreWt.value = null;
  confirmingKey.value = '';
  activeIdeWt.value = wt;
  await nextTick();
  if (btn) {
    ideMenuPos.value = positionFloatingMenu(btn, ideMenuRef.value);
  }
}

async function handleMoreButtonClick(wt: WorktreeItem, ev: MouseEvent): Promise<void> {
  if (menuLoadingKey.value) return;
  const btn = ev.currentTarget as HTMLElement | null;
  if (activeMoreWt.value && samePath(activeMoreWt.value.path, wt.path)) {
    closeMenus();
    return;
  }
  activeIdeWt.value = null;
  confirmingKey.value = '';
  activeMoreWt.value = wt;
  moreAnchorEl.value = btn;
  await nextTick();
  if (btn) {
    moreMenuPos.value = {
      ...positionFloatingMenu(btn, moreMenuRef.value),
      visibility: 'visible',
      opacity: '1',
      pointerEvents: 'auto',
    };
  }
}

async function switchToWorktree(wt: WorktreeItem): Promise<void> {
  if (!wt?.path || switchingPath.value) return;
  switchingPath.value = wt.path;
  try {
    await openWorktreeSession(wt.path, wt.branch || '', false);
  } finally {
    if (switchingPath.value === wt.path) switchingPath.value = '';
  }
}

async function openTarget(wt: WorktreeItem, target: 'ide' | 'terminal' | 'finder', ideId?: string): Promise<void> {
  activeIdeWt.value = null;
  const useIde = ideId || repoStore.preferredIdeId || '';
  if (ideId) {
    repoStore.preferredIdeId = ideId;
    try { localStorage.setItem('gp_ide_id', ideId); } catch {}
  }
  const res = await apiPost('/api/worktree/open', {
    workspace: repoStore.repo?.repoRoot,
    worktreePath: wt.path,
    target,
    ideId: useIde,
  });
  if (res.ok) showToast(res.message || '已打开', 'ok');
  else showToast(res.error || '打开失败', 'err');
}

async function linkDeps(wt: WorktreeItem): Promise<void> {
  const r = repoStore.repo;
  if (!r || busyPath.value) return;
  busyPath.value = wt.path;
  try {
    const res = await apiPost('/api/worktree/link-deps', {
      workspace: r.repoRoot,
      worktreePath: wt.path,
    });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(res.message || '依赖克隆完成', 'ok');
      if (res.cloningInBackground) {
        window.setTimeout(() => { loadState(false); }, 3000);
        window.setTimeout(() => { loadState(false); }, 8000);
      }
    } else {
      showToast(res.error || '依赖克隆失败', 'err');
    }
  } finally {
    busyPath.value = '';
  }
}

async function finishConflict(wt: WorktreeItem): Promise<void> {
  const r = repoStore.repo;
  if (!r || !wt.conflictTarget || busyPath.value) return;
  busyPath.value = wt.path;
  notifyConflictFinishStart(
    wt.conflictTarget.targetEnv,
    wt.isMerging
      ? `正在暂存并完成 ${wt.conflictTarget.targetEnv} 合并提交，随后推送并销毁临时工作树…`
      : `正在推送并合入 origin/${wt.conflictTarget.targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`,
  );
  try {
    const res = await apiPost('/api/worktree/conflict-finish', {
      workspace: wt.path,
      worktreePath: wt.path,
      targetEnv: wt.conflictTarget.targetEnv,
      canSwitchConversation: Boolean(wt.isActive && window.sidecar?.ui?.toggleConversation),
      currentConversationId: window.sidecar?.conversationId || '',
    });
    if (res.ok) {
      const canSwitchBackConv = Boolean(
        wt.isActive
        && res.returnConversationId
        && window.sidecar?.ui?.toggleConversation
        && res.returnConversationId !== window.sidecar.conversationId,
      );
      if (canSwitchBackConv) {
        notifyConflictFinishDone(wt.conflictTarget.targetEnv);
        window.sidecar!.ui!.toggleConversation!(res.returnConversationId);
        return;
      }
      if (res.finishEventId) markConflictFinishEventConsumed(res.finishEventId);
      showToast(res.message || '已完成合并推送并销毁工作树', 'ok', 4500);
      if (res.targetEnv && (res.mrMerged || !res.usedMrFallback)) {
        markEnvsResolvedInMrPanel([res.targetEnv]);
        checkMrConflictStatus(true);
      } else if (res.usedMrFallback && !res.mrMerged && res.mrUrl) {
        repoStore.mrFallbackBanner = {
          text: `${res.message || '受保护分支无法自动合并'}${res.mrError ? `（原因：${res.mrError}）` : ''}`,
          mrUrl: res.mrUrl,
        };
      }
      if (res.state) applyRepoState(res.state);
      const nextWs = res.switchedWorkspace || res.switchedTo || res.mainRepoRoot;
      if (nextWs && !samePath(nextWs, repoStore.activeWorkspace)) {
        await switchWorkspace(nextWs, true);
      }
    } else {
      if (res.state) applyRepoState(res.state);
      showToast(res.error || '完成合并推送失败', 'err', 5000);
    }
  } finally {
    if (wt.conflictTarget?.targetEnv) {
      notifyConflictFinishDone(wt.conflictTarget.targetEnv);
    }
    busyPath.value = '';
    clearPendingAction();
  }
}

async function confirmRemoveWorktree(
  wt: WorktreeItem,
  deleteBranch: boolean,
  deleteRemote: boolean,
  force = false,
  overrideBranch?: string,
): Promise<void> {
  const r = repoStore.repo;
  if (!r || wt.isMain || busyPath.value) return;
  busyPath.value = wt.path;
  try {
    const res = await apiPost('/api/worktree/remove', {
      workspace: r.repoRoot,
      worktreePath: wt.path,
      force,
      deleteBranch,
      deleteRemote,
      branch: overrideBranch || wt.branch || wt.remoteTempBranch || '',
    });
    if (res.ok) {
      clearPendingAction();
      const wasActive = samePath(wt.path, repoStore.activeWorkspace);
      const mainRoot = r.mainRepoRoot || r.repoRoot;
      repoStore.workspaces = repoStore.workspaces.filter((p) => !samePath(p, wt.path));
      applyRepoState(res.state);
      showToast(res.message || `已移除工作树 ${wt.name}`, 'ok');
      if (wasActive && mainRoot && !samePath(mainRoot, repoStore.activeWorkspace)) {
        await switchWorkspace(mainRoot, true);
      }
    } else if (!force && (res.needForce || /contains modified|untracked|not fully merged|force|未提交|未合并/i.test(String(res.error || '')))) {
      const nextType = deleteRemote ? 'wt-force-remove-del-remote' : deleteBranch ? 'wt-force-remove-del-branch' : 'wt-force-remove';
      setPendingAction(nextType, wt.path);
      showToast('该工作树含未提交改动或未合入分支，请点「强制移除」确认', 'warn');
    } else {
      clearPendingAction();
      showToast(res.error || '移除工作树失败', 'err', 4500);
    }
  } finally {
    busyPath.value = '';
  }
}

async function runMoreMenuAction(key: string, requireConfirm: boolean, fn: () => Promise<void>): Promise<void> {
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
    closeMenus(true);
  }
}

async function openNoteModal(wt: WorktreeItem): Promise<void> {
  closeMenus(true);
  noteModalWt.value = wt;
  noteDraft.value = wt.note || '';
  await nextTick();
  noteInputRef.value?.focus();
  noteInputRef.value?.select();
}

function closeNoteModal(): void {
  if (noteSaving.value) return;
  noteModalWt.value = null;
  noteDraft.value = '';
}

async function saveWorktreeNote(overrideNote?: string): Promise<void> {
  const wt = noteModalWt.value;
  const r = repoStore.repo;
  if (!wt || !r || noteSaving.value) return;
  const nextNote = overrideNote !== undefined ? overrideNote : noteDraft.value;
  noteSaving.value = true;
  try {
    const res = await apiPost('/api/worktree/note', {
      workspace: r.repoRoot,
      worktreePath: wt.path,
      note: nextNote,
    });
    if (res.ok) {
      if (res.state) applyRepoState(res.state);
      showToast(res.message || (res.note ? '已保存工作树备注' : '已清空工作树备注'), 'ok');
      noteModalWt.value = null;
      noteDraft.value = '';
    } else {
      showToast(res.error || '保存备注失败', 'err', 4000);
    }
  } finally {
    noteSaving.value = false;
  }
}

async function pruneWorktrees(): Promise<void> {
  const r = repoStore.repo;
  if (!r || pruning.value) return;
  pruning.value = true;
  try {
    const res = await apiPost('/api/worktree/prune', { workspace: r.repoRoot });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(res.message || '已清理残留记录', 'ok');
    } else {
      showToast(res.error || '清理失败', 'err');
    }
  } finally {
    pruning.value = false;
  }
}

async function confirmCleanMerged(): Promise<void> {
  const r = repoStore.repo;
  if (!r || cleaningMerged.value) return;
  cleaningMerged.value = true;
  try {
    const res = await apiPost('/api/worktree/clean-merged', { workspace: r.repoRoot });
    if (res.ok) {
      const mainRoot = r.mainRepoRoot || r.repoRoot;
      const alivePaths = new Set((res.state?.worktrees || []).map((w: any) => String(w.path || '')));
      applyRepoState(res.state);
      showToast(res.message || '清理完成', 'ok');
      if (alivePaths.size && !alivePaths.has(repoStore.activeWorkspace) && mainRoot) {
        await switchWorkspace(mainRoot, true);
      }
    } else {
      showToast(res.error || '清理失败', 'err');
    }
  } finally {
    clearPendingAction();
    cleaningMerged.value = false;
  }
}

function handleDocMouseDown(e: MouseEvent): void {
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (activeIdeWt.value && !ideMenuRef.value?.contains(t) && !t.closest('[data-wt-ide-btn]')) {
    activeIdeWt.value = null;
  }
  if (activeMoreWt.value && !menuLoadingKey.value && !moreMenuRef.value?.contains(t) && !t.closest('[data-wt-more-btn]')) {
    closeMenus();
  }
}

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (noteModalWt.value) {
      closeNoteModal();
      return;
    }
    closeMenus();
  }
}

function handleScroll(e?: Event): void {
  const target = (e?.target as Node | null) || null;
  if (target && (moreMenuRef.value?.contains(target) || ideMenuRef.value?.contains(target))) {
    return;
  }
  if (activeIdeWt.value) {
    activeIdeWt.value = null;
  }
  if (!activeMoreWt.value) return;
  if (!menuLoadingKey.value) {
    closeMenus();
    return;
  }
  scheduleMoreMenuPosition();
}

function handleResize(): void {
  if (activeIdeWt.value) activeIdeWt.value = null;
  if (!activeMoreWt.value) return;
  if (!menuLoadingKey.value) {
    closeMenus();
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
  <div class="wt-wrap">
    <div class="wt-toolbar">
      <span class="field-label">共 {{ allWts.length }} 个工作树（免 stash 并行开发）</span>
      <div class="wt-tb-actions">
        <template v-if="mergedCleanableCount > 0">
          <template v-if="isPendingAction('wt-clean-merged', 'all')">
            <button
              class="btn btn-sm btn-green"
              :class="{ 'is-loading': cleaningMerged }"
              :disabled="cleaningMerged"
              @click="confirmCleanMerged"
            >
              确认清理 ({{ mergedCleanableCount }})
            </button>
            <button class="btn btn-sm" :disabled="cleaningMerged" @click="clearPendingAction">取消</button>
          </template>
          <button
            v-else
            class="btn btn-sm btn-green"
            :disabled="cleaningMerged"
            @click="setPendingAction('wt-clean-merged', 'all')"
          >
            🧹 清理已合入 ({{ mergedCleanableCount }})
          </button>
        </template>
        <button class="btn btn-sm" :class="{ 'is-loading': pruning }" :disabled="pruning" @click="pruneWorktrees">
          {{ hasPrunable ? '清理失效' : '清理残留' }}
        </button>
        <button v-if="hasConflictSignal" class="btn btn-sm btn-purple" @click="toggleConflict">
          {{ repoStore.showWtConflictBox ? '收起解冲突' : '⚡ 解冲突' }}
        </button>
        <button class="btn btn-sm btn-primary" @click="toggleCreate">
          {{ repoStore.showCreateWorktree ? '收起表单' : '+ 新建工作树' }}
        </button>
      </div>
    </div>

    <div v-if="!worktrees.length" class="empty-tip">没有匹配的工作树</div>

    <div
      v-for="wt in worktrees"
      :key="wt.path"
      class="wt-card"
      :class="{ 'is-active': wt.isActive }"
    >
      <!-- 第一行：左侧工作树名称+提交摘要，右侧操作按钮（严格对齐原版） -->
      <div class="wt-top-row">
        <div class="wt-main">
          <div
            class="wt-name"
            :title="wt.isMain ? `主工作区 (${wt.name}) · 当前分支 ${titleBranch(wt)}` : titleBranch(wt)"
          >
            <span v-if="wt.isActive" class="branch-dot"></span>
            <template v-if="wt.isMain">
              <span class="wt-name-text">🏠 主工作区</span>
              <span class="wt-name-sub">({{ wt.name }})</span>
            </template>
            <template v-else>
              <span class="wt-name-text">{{ titleBranch(wt) }}</span>
              <span v-if="wt.name && wt.name !== titleBranch(wt)" class="wt-name-sub">({{ wt.name }})</span>
            </template>
          </div>
          <div class="wt-sub" :data-tip="wt.subject || wt.path" data-tip-overflow>
            {{ wt.shortHash || '-' }} · {{ wt.relTime || '-' }} · {{ wt.subject || '' }}
          </div>
        </div>

        <!-- 右侧操作按钮 -->
        <div class="wt-actions">
          <!-- 强制移除确认态 -->
          <template
            v-if="
              isPendingAction('wt-force-remove', wt.path)
              || isPendingAction('wt-force-remove-del-branch', wt.path)
              || isPendingAction('wt-force-remove-del-remote', wt.path)
            "
          >
            <button
              class="btn btn-sm btn-danger"
              :class="{ 'is-loading': busyPath === wt.path }"
              :disabled="busyPath === wt.path"
              data-tip="确认强制删除（可能丢失未提交或未推送代码）"
              @click="
                confirmRemoveWorktree(
                  wt,
                  isPendingAction('wt-force-remove-del-branch', wt.path) || isPendingAction('wt-force-remove-del-remote', wt.path),
                  isPendingAction('wt-force-remove-del-remote', wt.path),
                  true,
                )
              "
            >
              {{
                isPendingAction('wt-force-remove-del-remote', wt.path)
                  ? '强移+删本地与远程'
                  : isPendingAction('wt-force-remove-del-branch', wt.path)
                    ? '强移+强删本地'
                    : '强制移除'
              }}
            </button>
            <button class="btn btn-sm" @click="clearPendingAction">取消</button>
          </template>

          <!-- 推送并销毁二次确认态 -->
          <template v-else-if="isPendingAction('wt-conflict-finish', wt.path) && wt.conflictTarget">
            <button
              class="btn btn-sm btn-green"
              :class="{ 'is-loading': busyPath === wt.path }"
              :disabled="busyPath === wt.path"
              @click="finishConflict(wt)"
            >
              {{ busyPath === wt.path ? '处理中…' : '确认推送并销毁' }}
            </button>
            <button class="btn btn-sm" :disabled="busyPath === wt.path" @click="clearPendingAction">取消</button>
          </template>

          <!-- 常规操作态（仅非当前活跃工作树在此显示，避免与顶部横幅/状态卡重复出现两个按钮） -->
          <template v-else>
            <button
              v-if="!wt.isActive && wt.conflictTarget && wt.exists && !wt.isMerging && !wt.changesCount && (wt.unpushedCount || 0) > 0"
              class="btn btn-sm btn-green"
              :class="{ 'is-loading': busyPath === wt.path }"
              :disabled="busyPath === wt.path"
              :data-tip="`推送合并结果到 origin/${wt.conflictTarget.targetEnv} 并销毁临时工作树（需二次确认）`"
              @click="setPendingAction('wt-conflict-finish', wt.path)"
            >
              推送至 {{ wt.conflictTarget.targetEnv }} 并销毁
            </button>
            <button
              v-if="!wt.isActive && wt.exists"
              class="btn btn-sm btn-primary"
              :class="{ 'is-loading': switchingPath === wt.path }"
              :disabled="Boolean(switchingPath) || busyPath === wt.path"
              data-tip="切入此工作树并自动切换/创建对应会话窗口"
              @click="switchToWorktree(wt)"
            >
              {{ switchingPath === wt.path ? '切入中…' : '切入' }}
            </button>
            <NewSessionButton
              v-if="wt.exists"
              :worktree-path="wt.path"
              :branch="wt.branch || ''"
              :binding="repoStore.repo?.zentaoAvailable && wt.branch ? repoStore.repo?.zentaoBindings?.[wt.branch] || null : null"
            />
            <button
              v-if="wt.exists"
              type="button"
              class="btn btn-sm ide-trigger-btn"
              :class="{ 'is-open': activeIdeWt && samePath(activeIdeWt.path, wt.path) }"
              data-wt-ide-btn
              data-tip="选择本地已安装的 IDE 打开该工作树目录"
              @click="handleIdeButtonClick(wt, $event)"
            >
              <span>IDE</span>
              <svg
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
            <button
              type="button"
              class="btn btn-sm btn-more"
              :class="{
                'is-open': activeMoreWt && samePath(activeMoreWt.path, wt.path),
                'is-loading': Boolean(menuLoadingKey && activeMoreWt && samePath(activeMoreWt.path, wt.path)),
              }"
              :disabled="Boolean(menuLoadingKey && activeMoreWt && samePath(activeMoreWt.path, wt.path))"
              data-wt-more-btn
              title="更多操作（终端、访达/目录、依赖、移除）"
              @click="handleMoreButtonClick(wt, $event)"
            >
              更多
            </button>
          </template>
        </div>
      </div>

      <!-- 第二行：工作树行内研发任务操作条 -->
      <ZentaoTaskStrip
        v-if="repoStore.repo?.zentaoAvailable && wt.branch"
        :branch="wt.branch"
        :workspace="wt.path"
        :binding="repoStore.repo.zentaoBindings?.[wt.branch] || null"
        :is-current-workspace="Boolean(wt.isActive)"
        :can-fix-bug="wt.exists !== false"
        :show-unbound="true"
      />

      <!-- 第三行：完整状态徽章 -->
      <div class="wt-badges">
        <span v-if="wt.isMain" class="badge badge-blue">分支: {{ wt.branch || 'HEAD' }}</span>
        <span v-if="wt.isActive" class="badge badge-green">当前面板</span>
        <span v-if="wt.conflictTarget" class="badge badge-blue">⚡ 解冲突 → {{ wt.conflictTarget.targetEnv }}</span>
        <span v-else-if="wt.detached" class="badge badge-amber">detached</span>
        <span v-if="wt.prunable || !wt.exists" class="badge badge-red">目录失效</span>
        <span v-if="wt.isMerging || wt.conflictsCount" class="badge badge-red">合并冲突 {{ wt.conflictsCount || '' }}</span>
        <span v-else-if="wt.changesCount" class="badge badge-amber">改动 {{ wt.changesCount }}</span>
        <span v-else-if="wt.exists" class="badge badge-green">干净</span>
        <span v-if="!wt.isMain && wt.unpushedCount" class="badge badge-amber">↑{{ wt.unpushedCount }} 未推</span>
        <span v-if="!wt.isMain && wt.isMergedToMain && !wt.changesCount && !wt.unpushedCount" class="badge badge-green">
          ✅ 已合入主干
        </span>
        <template v-if="!wt.isMain && wt.exists && wt.hasDepsTargets !== false">
          <span v-if="wt.depsCloning" class="badge badge-blue">⏳ 克隆依赖中...</span>
          <span
            v-else-if="!wt.hasNodeModules"
            class="badge badge-amber"
            :data-tip="wt.depsDirs?.length ? `待同步依赖目录：${wt.depsDirs.join(', ')}` : '可在「更多」中一键克隆主仓库 node_modules'"
          >
            未装依赖
          </span>
          <span
            v-else-if="wt.isNodeModulesSymlink || wt.nodeModulesMode === 'symlink'"
            class="badge"
            :class="{ 'badge-amber': !isWinPlatform(repoStore.repo?.platform) }"
            :data-tip="
              (isWinPlatform(repoStore.repo?.platform)
                ? 'Windows Junction 毫秒级共享依赖（在悬浮终端及插件打开的终端中已自动注入 Webpack 5 快照与缓存隔离）；如需脱离插件终端使用，可在「更多」中转硬链克隆'
                : '旧软链共享模式可能导致 Webpack 5 热更新/懒编译卡死，建议在「更多」中转硬链克隆修复')
              + (wt.depsDirs?.length ? `（${wt.depsDirs.join(', ')}）` : '')
            "
          >
            {{ isWinPlatform(repoStore.repo?.platform) ? '⚡ 秒建依赖' : '⚠️ 软链依赖' }}
          </span>
          <span
            v-else-if="wt.nodeModulesMode === 'cow'"
            class="badge"
            :data-tip="`APFS/ReFS 零拷贝克隆（0 额外磁盘空间，与主仓库完全隔离，兼容 Webpack/Vite HMR）${wt.depsDirs?.length ? `（${wt.depsDirs.join(', ')}）` : ''}`"
          >
            ⚡ 零拷贝依赖
          </span>
          <span
            v-else-if="wt.nodeModulesMode === 'hardlink'"
            class="badge"
            :data-tip="`实体目录 + 硬链接克隆（0 额外磁盘空间，兼容 Webpack/Vite HMR）${wt.depsDirs?.length ? `（${wt.depsDirs.join(', ')}）` : ''}`"
          >
            ⚡ 硬链克隆
          </span>
          <span v-else class="badge" :data-tip="`独立实体 node_modules 目录${wt.depsDirs?.length ? `（${wt.depsDirs.join(', ')}）` : ''}`">📦 独立依赖</span>
        </template>
        <button
          v-if="wt.note"
          type="button"
          class="badge wt-note-badge"
          :data-tip="`备注：${wt.note}（点击编辑）`"
          @click="openNoteModal(wt)"
        >
          <svg class="wt-note-ico" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M11.5 2.5a1.5 1.5 0 0 1 2.1 2.1L6.2 12l-3 .8.8-3 7.5-7.3z" />
          </svg>
          <span class="wt-note-text">{{ wt.note }}</span>
        </button>
      </div>
    </div>

    <!-- IDE 选择悬浮菜单 -->
    <Teleport to="body">
      <div
        v-if="activeIdeWt && repoStore.ides.length > 1"
        ref="ideMenuRef"
        class="ctx-menu gb-more-menu"
        :style="ideMenuPos"
      >
        <button
          v-for="ide in repoStore.ides"
          :key="ide.id"
          type="button"
          class="ctx-item"
          @click="openTarget(activeIdeWt, 'ide', ide.id)"
        >
          <span class="ctx-item-left">
            <span>{{ ide.name }}</span>
          </span>
          <span v-if="repoStore.preferredIdeId === ide.id" class="ctx-sub">默认</span>
        </button>
      </div>
    </Teleport>

    <!-- 更多操作悬浮菜单（严格对齐原版 worktree 菜单项与二次确认交互） -->
    <Teleport to="body">
      <div
        v-if="activeMoreWt"
        ref="moreMenuRef"
        class="ctx-menu gb-more-menu"
        :style="moreMenuPos"
      >
        <template v-if="activeMoreWt.exists">
          <button
            type="button"
            class="ctx-item"
            :class="{ 'is-loading': menuLoadingKey === 'open-terminal' }"
            :disabled="Boolean(menuLoadingKey)"
            @click="runMoreMenuAction('open-terminal', false, () => openTarget(activeMoreWt!, 'terminal'))"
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
            @click="runMoreMenuAction('open-finder', false, () => openTarget(activeMoreWt!, 'finder'))"
          >
            <span class="ctx-item-left">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"/></svg>
              <span>{{ folderLabel }}</span>
            </span>
            <span class="ctx-sub">{{ folderSubLabel }}</span>
          </button>
        </template>

        <button
          type="button"
          class="ctx-item"
          :disabled="Boolean(menuLoadingKey)"
          @click="openNoteModal(activeMoreWt!)"
        >
          <span class="ctx-item-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5a1.5 1.5 0 0 1 2.1 2.1L6.2 12l-3 .8.8-3 7.5-7.3z"/></svg>
            <span>{{ activeMoreWt.note ? '编辑备注' : '添加备注' }}</span>
          </span>
          <span v-if="activeMoreWt.note" class="ctx-sub">已填</span>
        </button>

        <button
          v-if="!activeMoreWt.isMain && activeMoreWt.exists && activeMoreWt.hasDepsTargets !== false && !activeMoreWt.hasNodeModules && !activeMoreWt.depsCloning"
          type="button"
          class="ctx-item primary"
          :class="{ 'is-loading': menuLoadingKey === 'link-deps' }"
          :disabled="Boolean(menuLoadingKey)"
          @click="runMoreMenuAction('link-deps', false, () => linkDeps(activeMoreWt!))"
        >
          <span class="ctx-item-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2 2.5 5v6L8 14l5.5-3V5L8 2z"/><path d="M2.5 5 8 8l5.5-3M8 8v6"/></svg>
            <span>{{ menuLoadingKey === 'link-deps' ? '正在克隆依赖...' : '克隆主仓库 node_modules' }}</span>
          </span>
        </button>
        <button
          v-else-if="!activeMoreWt.isMain && activeMoreWt.exists && (activeMoreWt.isNodeModulesSymlink || activeMoreWt.nodeModulesMode === 'symlink')"
          type="button"
          class="ctx-item primary"
          :class="{ 'is-loading': menuLoadingKey === 'link-deps' }"
          :disabled="Boolean(menuLoadingKey)"
          @click="runMoreMenuAction('link-deps', false, () => linkDeps(activeMoreWt!))"
        >
          <span class="ctx-item-left">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2 2.5 5v6L8 14l5.5-3V5L8 2z"/><path d="M2.5 5 8 8l5.5-3M8 8v6"/></svg>
            <span>{{ menuLoadingKey === 'link-deps' ? '正在转克隆依赖...' : '软链转零拷贝/硬链克隆' }}</span>
          </span>
        </button>

        <template v-if="!activeMoreWt.isMain">
          <div class="ctx-sep"></div>

          <!-- 冲突工作树移除项 -->
          <template v-if="isConflictWt(activeMoreWt)">
            <button
              type="button"
              class="ctx-item danger"
              :class="{ 'is-confirming': confirmingKey === 'rm-conflict-local', 'is-loading': menuLoadingKey === 'rm-conflict-local' }"
              :disabled="Boolean(menuLoadingKey)"
              @click="
                runMoreMenuAction('rm-conflict-local', true, () =>
                  confirmRemoveWorktree(activeMoreWt!, true, false, false, activeMoreWt!.branch || activeMoreWt!.remoteTempBranch || activeMoreWt!.name),
                )
              "
            >
              <span class="ctx-item-left">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
                <span class="ctx-label">
                  {{ menuLoadingKey === 'rm-conflict-local' ? '正在移除工作树...' : confirmingKey === 'rm-conflict-local' ? '再次点击确认删除本地' : '删除本地（含临时分支）' }}
                </span>
              </span>
            </button>
            <button
              type="button"
              class="ctx-item danger"
              :class="{ 'is-confirming': confirmingKey === 'rm-conflict-remote', 'is-loading': menuLoadingKey === 'rm-conflict-remote' }"
              :disabled="Boolean(menuLoadingKey)"
              @click="
                runMoreMenuAction('rm-conflict-remote', true, () =>
                  confirmRemoveWorktree(activeMoreWt!, true, true, false, activeMoreWt!.branch || activeMoreWt!.remoteTempBranch || activeMoreWt!.name),
                )
              "
            >
              <span class="ctx-item-left">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
                <span class="ctx-label">
                  {{ menuLoadingKey === 'rm-conflict-remote' ? '正在移除工作树...' : confirmingKey === 'rm-conflict-remote' ? '再次点击确认删本地及远程' : '删除本地及远端临时分支' }}
                </span>
              </span>
            </button>
          </template>

          <!-- 普通工作树移除项 -->
          <template v-else>
            <button
              type="button"
              class="ctx-item"
              :class="{ 'is-confirming': confirmingKey === 'rm-dir-only', 'is-loading': menuLoadingKey === 'rm-dir-only' }"
              :disabled="Boolean(menuLoadingKey)"
              @click="runMoreMenuAction('rm-dir-only', true, () => confirmRemoveWorktree(activeMoreWt!, false, false, false))"
            >
              <span class="ctx-item-left">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
                <span class="ctx-label">
                  {{ menuLoadingKey === 'rm-dir-only' ? '正在移除工作树...' : confirmingKey === 'rm-dir-only' ? '再次点击确认仅移目录' : '仅移工作树目录（保留分支）' }}
                </span>
              </span>
            </button>
            <button
              v-if="canDelBranch(activeMoreWt)"
              type="button"
              class="ctx-item danger"
              :class="{ 'is-confirming': confirmingKey === 'rm-del-local', 'is-loading': menuLoadingKey === 'rm-del-local' }"
              :disabled="Boolean(menuLoadingKey)"
              @click="runMoreMenuAction('rm-del-local', true, () => confirmRemoveWorktree(activeMoreWt!, true, false, false))"
            >
              <span class="ctx-item-left">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
                <span class="ctx-label">
                  {{
                    menuLoadingKey === 'rm-del-local'
                      ? '正在移除工作树...'
                      : confirmingKey === 'rm-del-local'
                        ? '再次点击确认移目录+删本地'
                        : `${activeMoreWt.unpushedCount ? '⚠️ ' : ''}移除目录并删本地分支`
                  }}
                </span>
              </span>
            </button>
            <button
              v-if="canDelBranch(activeMoreWt) && activeMoreWt.hasRemote"
              type="button"
              class="ctx-item danger"
              :class="{ 'is-confirming': confirmingKey === 'rm-del-remote', 'is-loading': menuLoadingKey === 'rm-del-remote' }"
              :disabled="Boolean(menuLoadingKey)"
              @click="runMoreMenuAction('rm-del-remote', true, () => confirmRemoveWorktree(activeMoreWt!, true, true, false))"
            >
              <span class="ctx-item-left">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
                <span class="ctx-label">
                  {{
                    menuLoadingKey === 'rm-del-remote'
                      ? '正在移除工作树...'
                      : confirmingKey === 'rm-del-remote'
                        ? '再次点击确认删本地及远程'
                        : `${activeMoreWt.unpushedCount ? '⚠️ ' : ''}移除目录并删本地与远程`
                  }}
                </span>
              </span>
            </button>
            <button
              v-else-if="activeMoreWt.remoteTempBranch"
              type="button"
              class="ctx-item danger"
              :class="{ 'is-confirming': confirmingKey === 'rm-del-remote-temp', 'is-loading': menuLoadingKey === 'rm-del-remote-temp' }"
              :disabled="Boolean(menuLoadingKey)"
              @click="
                runMoreMenuAction('rm-del-remote-temp', true, () =>
                  confirmRemoveWorktree(activeMoreWt!, true, true, false, activeMoreWt!.remoteTempBranch),
                )
              "
            >
              <span class="ctx-item-left">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4.5 13 4.5"/><path d="M5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>
                <span class="ctx-label">
                  {{
                    menuLoadingKey === 'rm-del-remote-temp'
                      ? '正在移除工作树...'
                      : confirmingKey === 'rm-del-remote-temp'
                        ? '再次点击确认删本地及远程'
                        : '移除目录并删远端临时分支'
                  }}
                </span>
              </span>
            </button>
          </template>
        </template>
      </div>
    </Teleport>

    <!-- 工作树备注弹窗 -->
    <Teleport to="body">
      <div v-if="noteModalWt" class="gb-modal-mask wt-note-mask" @click.self="closeNoteModal">
        <div class="gb-modal wt-note-modal" role="dialog" aria-modal="true">
          <div class="gb-modal-head">
            <span class="gb-modal-title">{{ noteModalWt.note ? '编辑工作树备注' : '添加工作树备注' }}</span>
            <button type="button" class="wt-note-close" :disabled="noteSaving" aria-label="关闭" @click="closeNoteModal">✕</button>
          </div>
          <div class="gb-modal-body">
            <div class="wt-note-target">
              <span class="wt-note-target-lbl">目标工作树：</span>
              <span class="wt-note-target-val">{{ noteModalWt.isMain ? `主工作区 (${noteModalWt.branch || noteModalWt.name})` : titleBranch(noteModalWt) }}</span>
            </div>
            <input
              ref="noteInputRef"
              v-model="noteDraft"
              type="text"
              class="input wt-note-input"
              maxlength="120"
              placeholder="输入备注信息（如需求用途、联调说明等）..."
              :disabled="noteSaving"
              @keydown.enter.prevent="saveWorktreeNote()"
            />
            <div class="wt-note-hint">
              <span>保存后将在工作树列表与服务列表中同步展示，留空保存可清空备注</span>
              <span class="wt-note-cnt">{{ noteDraft.trim().length }}/120</span>
            </div>
          </div>
          <div class="modal-footer wt-note-footer">
            <button
              v-if="noteModalWt.note"
              type="button"
              class="btn btn-sm btn-danger wt-note-clear"
              :disabled="noteSaving"
              @click="saveWorktreeNote('')"
            >
              清空备注
            </button>
            <div class="wt-note-footer-right">
              <button type="button" class="btn btn-sm" :disabled="noteSaving" @click="closeNoteModal">取消</button>
              <button
                type="button"
                class="btn btn-sm btn-primary"
                :class="{ 'is-loading': noteSaving }"
                :disabled="noteSaving"
                @click="saveWorktreeNote()"
              >
                {{ noteSaving ? '保存中…' : '保存' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.wt-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.wt-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 5px;
}
.wt-tb-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  justify-content: flex-end;
}
.wt-card {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--gb-card);
  transition: background-color 0.16s var(--gb-ease), border-color 0.16s var(--gb-ease);
}
.wt-card:hover {
  background: var(--gb-card-hover);
  border-color: var(--gb-border);
}
.wt-card.is-active {
  border-color: color-mix(in srgb, var(--gb-primary) 45%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 8%, var(--gb-card));
}
.wt-top-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.wt-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.wt-name {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-weight: 500;
  font-size: 12.5px;
}
.wt-name-text {
  font-family: var(--gb-font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.wt-name-sub {
  font-size: 11px;
  color: var(--gb-subtle);
  font-weight: 400;
  flex-shrink: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wt-sub {
  font-size: 11px;
  color: var(--gb-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wt-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 3px;
  flex-shrink: 0;
}
.ide-trigger-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.wt-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.wt-note-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: auto;
  max-width: 100%;
  min-width: 0;
  font-family: inherit;
  border-color: color-mix(in srgb, var(--gb-amber) 32%, var(--gb-border));
  background: color-mix(in srgb, var(--gb-amber) 10%, transparent);
  color: color-mix(in srgb, var(--gb-amber) 76%, var(--gb-fg));
  cursor: pointer;
  transition: background-color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease);
}
.wt-note-badge:hover {
  background: color-mix(in srgb, var(--gb-amber) 17%, transparent);
  border-color: color-mix(in srgb, var(--gb-amber) 48%, var(--gb-border));
}
.wt-note-ico {
  flex-shrink: 0;
  opacity: 0.85;
}
.wt-note-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wt-note-mask {
  z-index: 10025;
}
.wt-note-modal {
  max-width: 400px;
}
.wt-note-close {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: var(--gb-radius-sm);
  background: transparent;
  color: var(--gb-muted);
  cursor: pointer;
  font-size: 12px;
}
.wt-note-close:hover:not(:disabled) {
  color: var(--gb-fg);
  background: var(--gb-card-hover);
  border-color: var(--gb-border);
}
.wt-note-target {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  min-width: 0;
}
.wt-note-target-lbl {
  color: var(--gb-muted);
  flex-shrink: 0;
}
.wt-note-target-val {
  font-family: var(--gb-font-mono);
  color: var(--gb-fg);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wt-note-input {
  width: 100%;
}
.wt-note-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: var(--gb-subtle);
}
.wt-note-cnt {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.wt-note-footer {
  justify-content: space-between;
}
.wt-note-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
</style>
