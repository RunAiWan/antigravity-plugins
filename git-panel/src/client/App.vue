<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  repoStore,
  type MainTab,
  setTab,
  consumePendingTab,
  loadState,
  syncFromHostWorkspaces,
  loadInstalledIdes,
  checkPluginUpdate,
  startRepoPolling,
  isFrameVisibleForPolling,
  openFileInIdeOrPane,
  resetMainScrollTop,
} from '@/stores/repo';
import {
  mrStore,
  checkMrConflictStatus,
  applyConflictFinishEvents,
  syncConflictFinishEvents,
  initConflictSyncListener,
} from '@/stores/mr';
import { loadAiModels } from '@/stores/ai';
import { compareStore, loadCompareData } from '@/stores/compare';
import { servicesStore, loadServices, startServicesPolling, stopServicesPolling } from '@/stores/services';
import { samePath } from '@/utils/path';
import { initCustomSelectPopups, initGlobalTooltip, initAutoClearButtons, initAutoHideScrollbars } from '@/utils/popups';
import { animateMainRepoToggle } from '@/utils/collapse';

import TopBar from '@/components/layout/TopBar.vue';
import MergeConflictBanner from '@/components/layout/MergeConflictBanner.vue';
import StatusCard from '@/components/layout/StatusCard.vue';
import SubmodulesDock from '@/components/layout/SubmodulesDock.vue';
import ChangesTab from '@/components/changes/ChangesTab.vue';
import CreateBranchPanel from '@/components/branches/CreateBranchPanel.vue';
import LocalBranchList from '@/components/branches/LocalBranchList.vue';
import RemoteBranchList from '@/components/branches/RemoteBranchList.vue';
import CreateWorktreePanel from '@/components/worktrees/CreateWorktreePanel.vue';
import WorktreeConflictPanel from '@/components/worktrees/WorktreeConflictPanel.vue';
import WorktreeList from '@/components/worktrees/WorktreeList.vue';
import CommitList from '@/components/history/CommitList.vue';
import StashList from '@/components/history/StashList.vue';
import ServiceList from '@/components/services/ServiceList.vue';
import AiGatewayTab from '@/components/ai-gateway/AiGatewayTab.vue';
import MrPanel from '@/components/mr/MrPanel.vue';
import CompareModal from '@/components/compare/CompareModal.vue';
import AiSettingsModal from '@/components/modals/AiSettingsModal.vue';
import TaskSourceModal from '@/components/modals/TaskSourceModal.vue';
import TaskDetailModal from '@/components/modals/TaskDetailModal.vue';
import TaskCompleteModal from '@/components/modals/TaskCompleteModal.vue';
import ZentaoPickerPopover from '@/components/zentao/ZentaoPickerPopover.vue';
import ToastContainer from '@/components/common/ToastContainer.vue';
import ConfirmDialog from '@/components/common/ConfirmDialog.vue';

// 严格对齐原版 6 个 Tab 计数规则 + 新增「服务」Tab（有当前项目运行中服务时带数量）
const currentRepoServicesCount = computed(() => {
  const r = repoStore.repo;
  if (r?.worktrees?.length) {
    const wts = r.worktrees.filter((w) => w.exists !== false);
    return servicesStore.items.filter((s) =>
      s.cwd && wts.some((w) => {
        const a = s.cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        const b = w.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        return a === b || a.startsWith(`${b}/`);
      }),
    ).length;
  }
  if (repoStore.activeWorkspace) {
    const ws = repoStore.activeWorkspace.replace(/^file:\/\//i, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return servicesStore.items.filter((s) => {
      const a = (s.cwd || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      return Boolean(a && ws && (a === ws || a.startsWith(`${ws}/`)));
    }).length;
  }
  return servicesStore.items.length;
});

const tabs = computed<Array<{ id: MainTab; label: string; count?: number; dot?: boolean }>>(() => {
  const r = repoStore.repo;
  const svcCount = currentRepoServicesCount.value;
  return [
    { id: 'local', label: '本地', count: r?.localBranches.length },
    { id: 'remote', label: '远程', count: r?.remoteBranches.length },
    { id: 'worktrees', label: '工作树', count: r && r.worktrees.length > 1 ? r.worktrees.length : undefined },
    { id: 'changes', label: '提交', count: r?.changes?.total ? r.changes.total : undefined },
    { id: 'stash', label: '贮藏', count: r?.stashes.length ? r.stashes.length : undefined },
    { id: 'commits', label: '日志' },
    { id: 'services', label: '服务', count: svcCount > 0 ? svcCount : undefined, dot: svcCount > 0 },
    { id: 'aigw', label: 'AI 协议转换' },
  ];
});

const searchPlaceholder = computed(() => {
  if (repoStore.tab === 'commits') return '搜索提交说明 / Hash / 作者…';
  if (repoStore.tab === 'worktrees') return '搜索工作树或分支名…';
  if (repoStore.tab === 'services') return '搜索项目名 / 会话 / 端口 / 命令…';
  if (repoStore.tab === 'aigw') return '搜索模型…';
  return '搜索分支名…';
});

const mainBodyRef = ref<HTMLElement | null>(null);

// 主仓库面板折叠/展开：原版平滑高度动画（非生硬 v-show）
watch(
  () => repoStore.mainRepoCollapsed,
  (collapsed) => {
    animateMainRepoToggle(mainBodyRef.value, collapsed);
  },
);

function handleWindowMessage(event: MessageEvent): void {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'workspace-change' && Array.isArray(data.payload?.workspaceUris)) {
    syncFromHostWorkspaces(data.payload.workspaceUris);
  } else if (data.type === 'gb-compare-mutated') {
    loadState(true);
  } else if (data.type === 'gb-open-file-editor') {
    // 独立大窗「打开并定位」经宿主转发回侧栏，由侧栏调用编辑器打开
    const f = String(data.file || '');
    if (f) {
      openFileInIdeOrPane(f, {
        workspace: data.workspace ? String(data.workspace) : undefined,
        line: Number(data.line) > 0 ? Number(data.line) : undefined,
        preferIde: true,
      });
    }
  } else if (data.type === 'gb-open-compare' && compareStore.standalone && data.params) {
    // 宿主复用已加载的 iframe 时走此分支（宿主注入脚本发送的是 gb-open-compare，名字必须一致）
    loadCompareData(data.params).then(() => {
      try {
        window.parent.postMessage({ type: 'gb-compare-ready', reqId: data.reqId }, '*');
      } catch {}
    });
  }
}

async function resyncWorkspaceFromHost(opts: { forceRefresh?: boolean } = {}): Promise<boolean> {
  let uris: string[] | null = null;
  try {
    const sc: any = (window as any).sidecar;
    if (sc && typeof sc.getWorkspaceUris === 'function') {
      uris = await sc.getWorkspaceUris();
    } else if (Array.isArray(sc?.workspaceUris)) {
      uris = sc.workspaceUris;
    }
  } catch {}
  const prev = repoStore.activeWorkspace || '';
  if (!Array.isArray(uris) || uris.length === 0) {
    if (opts.forceRefresh && prev) {
      repoStore.etag = '';
      loadState(false);
    }
    return false;
  }
  const primary = String(uris[0] || '').trim();
  const isSub = (repoStore.repo?.submodules || []).some((s) => samePath(s.path, prev));
  if (isSub && prev && primary && !samePath(prev, primary)) {
    // 用户正在查看子仓库视图：不要被宿主主工作区覆盖，仅按需刷新当前子仓库状态
    if (opts.forceRefresh) {
      repoStore.etag = '';
      loadState(false);
    }
    return false;
  }
  const changed = Boolean(prev && primary && !samePath(prev, primary));
  syncFromHostWorkspaces(uris, { forceRefresh: opts.forceRefresh });
  return changed;
}

async function handleWindowFocus(): Promise<void> {
  // 切回主会话窗口时立刻同步服务端解冲突进度/终态（纯内存接口 <1ms，不受 12~20s 节流限制）
  syncConflictFinishEvents();
  await resyncWorkspaceFromHost();
  if (Date.now() - repoStore.lastLoadAt >= 2000) {
    loadState(true);
    if (mrStore.conflictEnvs.length && repoStore.showMrPanel) {
      checkMrConflictStatus(false);
    }
  }
  if (Date.now() - servicesStore.lastLoadedAt >= 2500) {
    loadServices(true);
  }
}

let lastFrameShown = false;
let frameShownTimer: number | null = null;
let lastForceResyncAt = 0;
function checkFrameShownAndRefresh(): void {
  const shown = isFrameVisibleForPolling();
  const wasShown = lastFrameShown;
  lastFrameShown = shown;
  if (!shown) {
    // 隐藏时取消尚未执行的刷新，避免快速显示/隐藏后在隐藏 iframe 上发多余请求
    if (frameShownTimer !== null) {
      window.clearTimeout(frameShownTimer);
      frameShownTimer = null;
    }
    return;
  }
  if (wasShown) return;
  if (frameShownTimer !== null) window.clearTimeout(frameShownTimer);
  frameShownTimer = window.setTimeout(() => {
    frameShownTimer = null;
    if (!isFrameVisibleForPolling()) return;
    const now = Date.now();
    const forceRefresh = now - lastForceResyncAt >= 300;
    if (forceRefresh) lastForceResyncAt = now;
    // 缓存的会话 iframe 从隐藏态重新显示：向宿主确认当前工作区并按需强制刷新一次，避免停留在旧分支
    resyncWorkspaceFromHost({ forceRefresh }).catch(() => {});
    syncConflictFinishEvents();
    if (Date.now() - servicesStore.lastLoadedAt >= 2500) loadServices(true);
  }, 90);
}

let disposeConflictSyncListener: (() => void) | null = null;

watch(
  () => repoStore.repo?.conflictFinishEvents,
  (events) => {
    if (Array.isArray(events) && events.length) {
      applyConflictFinishEvents(events);
    }
  },
);

watch(
  () => repoStore.activeWorkspace,
  () => {
    loadServices(true);
    nextTick(() => resetMainScrollTop());
  },
);

onMounted(async () => {
  window.addEventListener('message', handleWindowMessage);
  window.addEventListener('focus', handleWindowFocus);
  window.addEventListener('resize', checkFrameShownAndRefresh);
  lastFrameShown = isFrameVisibleForPolling();
  disposeConflictSyncListener = initConflictSyncListener();
  initCustomSelectPopups();
  initGlobalTooltip();
  initAutoClearButtons();
  initAutoHideScrollbars();
  if (repoStore.mainRepoCollapsed && mainBodyRef.value) {
    mainBodyRef.value.classList.add('hidden');
  }

  const sp = new URLSearchParams(location.search);
  if (sp.get('compare') === '1') {
    compareStore.standalone = true;
    const ws = sp.get('workspace') || '';
    const file = sp.get('file') || '';
    if (ws && file) {
      await loadCompareData({
        workspace: ws,
        file,
        staged: sp.get('staged') === '1',
        untracked: sp.get('untracked') === '1',
        conflict: sp.get('conflict') === '1',
        conflictView: sp.get('conflictView') === 'ours-theirs' ? 'ours-theirs' : 'ours-working',
      });
    }
    try {
      window.parent.postMessage({ type: 'gb-compare-booted' }, '*');
      // 首帧数据就绪后再通知宿主展开遮罩（带上 reqId，宿主据此丢弃过期请求）
      window.parent.postMessage({ type: 'gb-compare-ready', reqId: sp.get('reqId') || '' }, '*');
    } catch {}
    return;
  }

  const pending = consumePendingTab();
  if (pending) setTab(pending);

  if (window.sidecar?.onWorkspaceChange) {
    window.sidecar.onWorkspaceChange((uris) => syncFromHostWorkspaces(uris));
  }
  if (Array.isArray(window.sidecar?.workspaceUris) && window.sidecar!.workspaceUris!.length) {
    syncFromHostWorkspaces(window.sidecar!.workspaceUris!);
  } else {
    repoStore.loading = true;
    window.setTimeout(() => {
      if (!repoStore.activeWorkspace && !repoStore.repo) {
        repoStore.loading = false;
      }
    }, 2500);
  }

  loadInstalledIdes();
  loadAiModels(true);
  loadServices(true);
  startServicesPolling();
  checkPluginUpdate(false);
  startRepoPolling(() => {
    if (mrStore.conflictEnvs.length && repoStore.showMrPanel) {
      checkMrConflictStatus(false);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      // 切回可见时零延迟拉取解冲突推送进度/终态，并重新向宿主确认工作区（避免缓存 iframe 停留在旧分支）
      syncConflictFinishEvents();
      checkFrameShownAndRefresh();
      resyncWorkspaceFromHost().then(() => {
        if (Date.now() - repoStore.lastLoadAt >= 2000) loadState(true);
      }).catch(() => {
        if (Date.now() - repoStore.lastLoadAt >= 2000) loadState(true);
      });
    } else {
      lastFrameShown = false;
    }
  });
});

onUnmounted(() => {
  window.removeEventListener('message', handleWindowMessage);
  window.removeEventListener('focus', handleWindowFocus);
  window.removeEventListener('resize', checkFrameShownAndRefresh);
  if (frameShownTimer !== null) { window.clearTimeout(frameShownTimer); frameShownTimer = null; }
  disposeConflictSyncListener?.();
  disposeConflictSyncListener = null;
  stopServicesPolling();
});
</script>

<template>
  <!-- 宿主大弹窗独立对比模式 -->
  <template v-if="compareStore.standalone">
    <CompareModal />
    <ToastContainer />
  </template>

  <!-- 侧边栏 Git 面板主工作台 -->
  <div v-else class="app-shell">
    <TopBar />

    <div v-if="repoStore.error && !repoStore.repo" class="error-banner">
      <div>{{ repoStore.error }}</div>
      <button class="btn btn-xs btn-primary" @click="loadState(false)">重试</button>
    </div>

    <template v-if="repoStore.repo">
      <!-- 合并冲突横幅、冲突详情面板、AI 解决报告与 MR 回退横幅 -->
      <MergeConflictBanner />

      <StatusCard />
      <MrPanel />
      <!-- 新建分支面板：任意标签页均可响应顶部「+ 新分支」平滑展开 -->
      <CreateBranchPanel />
    </template>

    <!-- 主仓库可折叠主体区（.hidden 由折叠动画工具管理，不用 v-show）
         对齐旧版：加载期即渲染主体壳（tabs 栏 + 搜索框），计数待首帧数据后再出现 -->
    <div ref="mainBodyRef" class="mainrepo-body" :class="{ 'aigw-mode': repoStore.tab === 'aigw' }">
        <!-- 顶部标签栏：本地 | 远程 | 工作树 | 提交 | 贮藏 | 日志 | 服务 | AI 协议转换 -->
        <div class="tabs-bar">
          <button
            v-for="t in tabs"
            :key="t.id"
            class="tab-btn"
            :class="{ 'is-active': repoStore.tab === t.id }"
            @click="setTab(t.id); if (t.id === 'services') loadServices(servicesStore.loaded);"
          >
            <span v-if="t.dot" class="tab-live-dot" aria-hidden="true"></span>
            <span>{{ t.label }}</span>
            <span v-if="t.count !== undefined" class="tab-cnt">({{ t.count }})</span>
          </button>
        </div>

        <!-- 仅在工作树 Tab 展开的创建/解冲突表单（需已加载仓库） -->
        <template v-if="repoStore.repo && repoStore.tab === 'worktrees'">
          <CreateWorktreePanel />
          <WorktreeConflictPanel />
        </template>

        <!-- 搜索框（在「提交」和「贮藏」Tab 隐藏，对齐原版；带自动清空按钮） -->
        <div v-if="repoStore.tab !== 'changes' && repoStore.tab !== 'stash' && repoStore.tab !== 'aigw'" class="input-clear-wrap search-wrap">
          <input
            v-model="repoStore.searchQuery"
            class="search-input"
            :placeholder="searchPlaceholder"
          />
          <button
            type="button"
            class="input-clear-btn"
            :class="{ hidden: !repoStore.searchQuery }"
            data-auto-clear
            aria-label="清空"
          >
            ×
          </button>
        </div>

        <!-- 主滚动列表区：空态提示只替换列表内容，不影响上方 tabs 栏（对齐旧版）；「服务」Tab 在非 Git 会话下也可用 -->
        <main class="main-scroll" :class="{ 'aigw-mode': repoStore.tab === 'aigw' }">
          <AiGatewayTab v-if="repoStore.tab === 'aigw'" />
          <ServiceList v-else-if="repoStore.tab === 'services'" />
          <template v-else-if="repoStore.repo">
            <LocalBranchList v-if="repoStore.tab === 'local'" />
            <RemoteBranchList v-else-if="repoStore.tab === 'remote'" />
            <WorktreeList v-else-if="repoStore.tab === 'worktrees'" />
            <ChangesTab v-else-if="repoStore.tab === 'changes'" />
            <StashList v-else-if="repoStore.tab === 'stash'" />
            <CommitList v-else-if="repoStore.tab === 'commits'" />
          </template>
          <div v-else-if="repoStore.loading" class="empty-tip">正在加载工作区与仓库状态…</div>
          <div v-else-if="!repoStore.error" class="empty-tip">当前会话未打开 Git 仓库</div>
        </main>
    </div>

    <template v-if="repoStore.repo && repoStore.tab !== 'aigw' && repoStore.tab !== 'services'">
      <!-- 底部停靠的子仓库独立可下拉面板（AI 协议转换 / 服务 Tab 下隐藏） -->
      <SubmodulesDock />
    </template>

    <!-- 全局弹窗与通知 -->
    <CompareModal />
    <AiSettingsModal />
    <TaskSourceModal />
    <TaskDetailModal />
    <TaskCompleteModal />
    <ZentaoPickerPopover />
    <ConfirmDialog />
    <ToastContainer />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  padding: 10px 12px;
  gap: 8px;
  overflow: hidden;
}
.error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--gb-radius-sm);
  background: rgba(208, 48, 80, 0.14);
  border: 1px solid rgba(208, 48, 80, 0.4);
  color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg));
  font-size: 12px;
}
.mainrepo-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 0 1 auto;
  min-height: 0;
  height: auto;
  opacity: 1;
  overflow: hidden;
  contain: layout paint;
}
.mainrepo-body.is-animating {
  will-change: height, opacity;
  transition:
    height 0.2s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1),
    margin-top 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.mainrepo-body.hidden {
  display: none;
}
/* 子仓库面板展开时压缩主区、撑开子仓库区（严格对齐原版 L2357-2365） */
.app-shell:has(.subrepos-dock.has-open-sub) .mainrepo-body:not(.hidden) {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 48%;
}
.app-shell:has(.subrepos-dock.has-open-sub) :deep(.subrepos-dock.has-open-sub) {
  flex: 1 1 0%;
  min-height: 180px;
  max-height: none;
}
.tabs-bar {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--gb-border);
  overflow-x: auto;
  scrollbar-width: none;
}
.tabs-bar::-webkit-scrollbar {
  display: none;
}
.tab-btn {
  flex: 1 0 auto;
  text-align: center;
  padding: 6px 8px;
  border-radius: 4px 4px 0 0;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  color: var(--gb-muted);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.2s var(--gb-ease), border-color 0.2s var(--gb-ease);
}
.tab-btn:hover {
  color: var(--gb-primary-text);
}
.tab-btn.is-active {
  color: var(--gb-primary-text);
  border-bottom-color: var(--gb-primary);
  font-weight: 600;
}
.tab-cnt {
  font-size: 11px;
  opacity: 0.78;
}
.tab-live-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 4px;
  border-radius: 50%;
  background: var(--gb-green);
  vertical-align: 1px;
}
.search-wrap {
  flex-shrink: 0;
}
.main-scroll {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 2px;
}
.main-scroll > * {
  flex-shrink: 0;
}
.mainrepo-body.aigw-mode {
  flex: 1 1 0;
  min-height: 0;
  height: auto;
}
.main-scroll.aigw-mode {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  padding-right: 0;
  gap: 0;
}
.main-scroll.aigw-mode > * {
  flex-shrink: 1;
  min-height: 0;
}
</style>
