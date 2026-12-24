<script setup lang="ts">
import { computed, ref } from 'vue';
import { apiPost } from '@/api/client';
import {
  repoStore,
  applyRepoState,
  loadState,
  switchWorkspace,
  checkPluginUpdate,
  applyPluginUpdate,
  currentWorktree,
  beginMutation,
  endMutation,
} from '@/stores/repo';
import { showToast } from '@/stores/toast';
import { mrStore, resetMrResult, markEnvsResolvedInMrPanel, checkMrConflictStatus, syncBgJenkinsBuilds, notifyConflictFinishStart, notifyConflictFinishDone } from '@/stores/mr';
import { samePath, normalizeWsPath } from '@/utils/path';

const fetching = ref(false);
const pulling = ref(false);
const pushing = ref(false);

const workspaceOptions = computed(() => {
  const r = repoStore.repo;
  const list: Array<{ path: string; label: string }> = [];
  const seen = new Set<string>();
  const addOpt = (p: string, label: string) => {
    // 用 normalizeWsPath 做去重键：剥 file:// 前缀 / URL 解码 / 去尾斜杠，
    // 避免宿主工作区 URI 与 worktrees 绝对路径同一目录出两条（对齐旧版 renderRepoHeader）
    const key = normalizeWsPath(p).toLowerCase();
    if (!p || !key || seen.has(key)) return;
    seen.add(key);
    list.push({ path: p, label });
  };
  if (r?.worktrees?.length) {
    for (const wt of r.worktrees) {
      if (wt.exists === false) continue;
      const tag = wt.isMain ? '主区' : wt.conflictTarget ? `解冲突:${wt.conflictTarget.targetEnv}` : '工作树';
      addOpt(wt.path, `${wt.branch || wt.name} (${tag})`);
    }
  }
  for (const ws of repoStore.workspaces) {
    const name = normalizeWsPath(ws).split('/').filter(Boolean).pop() || ws;
    addOpt(ws, name);
  }
  if (r?.submodules?.length) {
    for (const sub of r.submodules) {
      addOpt(sub.path, `子仓库: ${sub.name || sub.relPath}`);
    }
  }
  if (!list.length && r?.repoRoot) {
    addOpt(r.repoRoot, r.repoName || r.repoRoot);
  }
  return list;
});

const selectedWs = computed({
  get: () => {
    const current = repoStore.repo?.repoRoot || repoStore.activeWorkspace;
    if (!current) return '';
    // Windows 下 repoRoot（Node resolve 反斜杠）与 worktree.path（git porcelain 正斜杠）
    // 或 file:// URI / 路径大小写可能不一致，直接 === 匹配会导致原生 <select> 显示空白，
    // 需通过 samePath() 命中对应 option 的真实 value
    const matched = workspaceOptions.value.find((opt) => samePath(opt.path, current));
    return matched ? matched.path : current;
  },
  set: (val: string) => {
    if (val && !samePath(val, repoStore.activeWorkspace)) {
      switchWorkspace(val, true);
    }
  },
});

const pushDisabled = computed(() => {
  const r = repoStore.repo;
  if (!r || pushing.value) return true;
  return Boolean(r.detached && !currentWorktree.value?.conflictTarget);
});

const pushLabel = computed(() => {
  const ct = currentWorktree.value?.conflictTarget;
  const ahead = repoStore.repo?.ahead || 0;
  if (ct?.targetEnv) return ahead > 0 ? `Push ↑${ahead} → ${ct.targetEnv}` : `Push → ${ct.targetEnv}`;
  return ahead > 0 ? `Push ↑${ahead}` : 'Push';
});

async function handleFetch(): Promise<void> {
  if (fetching.value || !repoStore.repo) return;
  fetching.value = true;
  try {
    const res = await apiPost('/api/fetch', { workspace: repoStore.repo.repoRoot });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(res.message || 'Fetch 完成', 'ok');
      if (mrStore.conflictEnvs.length) checkMrConflictStatus(true);
    } else {
      showToast(res.error || 'Fetch 失败', 'err');
    }
  } finally {
    fetching.value = false;
  }
}

async function handlePull(): Promise<void> {
  if (pulling.value || !repoStore.repo) return;
  pulling.value = true;
  try {
    const res = await apiPost('/api/pull', { workspace: repoStore.repo.repoRoot });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(res.message || 'Pull 完成', 'ok');
    } else {
      applyRepoState(res.state);
      showToast(res.error || 'Pull 失败', 'err', 4000);
    }
  } finally {
    pulling.value = false;
  }
}

async function handlePush(): Promise<void> {
  if (pushing.value || !repoStore.repo) return;
  pushing.value = true;
  const conflictEnv = currentWorktree.value?.conflictTarget?.targetEnv || '';
  beginMutation();
  if (conflictEnv) {
    repoStore.conflictFinishing = true;
    repoStore.conflictFinishMode = 'push';
    notifyConflictFinishStart(conflictEnv, `正在推送合并至 ${conflictEnv} 并销毁临时工作树…`);
  }
  try {
    const res = await apiPost('/api/push', { workspace: repoStore.repo.repoRoot });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(res.message || '推送成功', 'ok', 4000);
      if (res.targetEnv && (res.mrMerged || !res.usedMrFallback)) {
        markEnvsResolvedInMrPanel([res.targetEnv]);
      } else if (res.usedMrFallback && !res.mrMerged && res.mrUrl) {
        repoStore.mrFallbackBanner = {
          text: res.mrCreated
            ? `⚡ ${res.targetEnv} 为受保护分支，已创建 MR（${res.tempBranch} → ${res.targetEnv}），请点击合并`
            : `${res.message || '受保护分支无法自动合并'}${res.mrError ? `（原因：${res.mrError}）` : ''}`,
          mrUrl: res.mrUrl,
          mrCreated: Boolean(res.mrCreated),
        };
      }
      const nextWs = res.switchedTo || res.switchedWorkspace || res.mainRepoRoot;
      if (nextWs && !samePath(nextWs, repoStore.activeWorkspace)) {
        await switchWorkspace(nextWs, true);
      }
    } else {
      applyRepoState(res.state);
      showToast(res.error || '推送失败', 'err', 4500);
    }
  } finally {
    if (conflictEnv) {
      notifyConflictFinishDone(conflictEnv);
      repoStore.conflictFinishing = false;
      repoStore.conflictFinishMode = '';
    }
    endMutation();
    pushing.value = false;
  }
}

function toggleMrPanel(): void {
  const willOpen = !repoStore.showMrPanel;
  repoStore.showMrPanel = willOpen;
  if (willOpen) {
    repoStore.showCreateBranch = false;
    repoStore.showCreateWorktree = false;
    if (!mrStore.running && !mrStore.activeJobId) {
      resetMrResult(true);
    }
    syncBgJenkinsBuilds().catch(() => {});
  } else if (!mrStore.running && !mrStore.activeJobId) {
    resetMrResult(true);
  }
}
</script>

<template>
  <header class="topbar-wrap">
    <div class="topbar">
      <div class="repo-select-wrap">
        <select
          v-if="workspaceOptions.length > 1"
          v-model="selectedWs"
          class="repo-select"
          title="切换当前工作区 / Worktree"
        >
          <option v-for="opt in workspaceOptions" :key="opt.path" :value="opt.path">
            {{ opt.label }}
          </option>
        </select>
        <span v-else class="repo-name" :title="repoStore.repo?.repoRoot">
          {{ repoStore.repo?.repoName || 'GitFlow 工作台' }}
        </span>
      </div>

      <div class="icon-actions">
        <button class="btn btn-sm" :class="{ 'is-loading': fetching }" :disabled="fetching || !repoStore.repo" data-tip="同步远端分支 (git fetch --prune)" @click="handleFetch">
          {{ 'Fetch' }}
        </button>
        <button class="btn btn-sm" :class="{ 'is-loading': pulling }" :disabled="pulling || !repoStore.repo" data-tip="拉取更新 (git pull --ff-only)" @click="handlePull">
          {{ 'Pull' }}
        </button>
        <button class="btn btn-sm btn-green" :class="{ 'is-loading': pushing }" :disabled="pushDisabled" data-tip="推送当前分支到远端" @click="handlePush">
          {{ pushLabel }}
        </button>
        <button
          v-if="repoStore.repo?.hasMrScript"
          class="btn btn-sm btn-purple"
          :class="{ 'is-active': repoStore.showMrPanel }"
          :data-tip="mrStore.bgJenkinsBuilds.some((b) => b.active) ? 'Jenkins 正在后台构建，点击查看或继续建 MR' : '调用项目 npm run mr 快捷建 MR 并合并'"
          @click="toggleMrPanel"
        >
          {{ mrStore.bgJenkinsBuilds.some((b) => b.active) ? '建 MR ●' : '建 MR' }}
        </button>
        <button
          class="btn btn-sm"
          data-tip="配置研发协作平台任务源（OpenAPI）"
          @click="repoStore.showTaskSourceModal = true"
        >
          任务源
        </button>
        <button
          v-if="repoStore.updateInfo?.hasUpdate || repoStore.updatingPlugin"
          class="btn btn-sm btn-amber"
          :class="{ 'is-loading': repoStore.updatingPlugin }"
          :disabled="repoStore.updatingPlugin"
          :data-tip="repoStore.updatingPlugin ? '正在拉取并安装插件更新…' : `当前 v${repoStore.updateInfo?.localVersion} → 最新 v${repoStore.updateInfo?.remoteVersion}，点击一键更新`"
          @click="applyPluginUpdate"
        >
          {{ repoStore.updatePhase === 'reloading' ? '重载中…' : repoStore.updatingPlugin ? '更新中…' : `🆕 v${repoStore.updateInfo?.remoteVersion}` }}
        </button>
        <button
          class="btn btn-sm"
          :class="{ 'is-loading': repoStore.loading || repoStore.checkingUpdate }"
          :disabled="repoStore.loading || repoStore.updatingPlugin"
          data-tip="立即刷新状态并检测新版本"
          @click="loadState(false).then(() => { if (mrStore.conflictEnvs.length) checkMrConflictStatus(true); }); checkPluginUpdate(true, true);"
        >
          刷新
        </button>
      </div>
    </div>

    <!-- 更新中 / 更新完成重载提示条（兼容深浅色主题） -->
    <div v-if="repoStore.updatingPlugin" class="update-banner is-loading-bar">
      <span class="ub-spinner" aria-hidden="true"></span>
      <span class="ub-text">
        {{ repoStore.updatePhase === 'reloading' ? '更新完成，正在自动刷新界面…' : `正在拉取并安装 v${repoStore.updateInfo?.remoteVersion || ''} 更新，请稍候…` }}
      </span>
    </div>
    <div v-else-if="repoStore.updatedBanner" class="update-banner is-done">
      <span class="ub-text">✅ {{ repoStore.updatedBanner.message }}</span>
      <button class="btn btn-xs" @click="repoStore.updatedBanner = null">知道了</button>
    </div>
  </header>
</template>

<style scoped>
.topbar-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.repo-select-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 120px;
  flex: 1;
}
.repo-name {
  font-weight: 600;
  font-size: 13.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.repo-select {
  appearance: none;
  -webkit-appearance: none;
  background-color: var(--gb-card);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239ca3af' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  color: var(--gb-fg);
  border: 1px solid var(--gb-border);
  border-radius: var(--gb-radius-sm);
  padding: 4px 26px 4px 9px;
  font-size: 12.5px;
  font-weight: 600;
  max-width: 100%;
  outline: none;
  cursor: pointer;
  transition: border-color 0.2s var(--gb-ease), background-color 0.2s var(--gb-ease), box-shadow 0.2s var(--gb-ease);
}
.repo-select:hover {
  border-color: var(--gb-primary);
  background-color: var(--gb-card-hover);
}
.repo-select:focus {
  border-color: var(--gb-primary);
  box-shadow: 0 0 0 2px rgba(32, 128, 240, 0.22);
}
.icon-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.btn-purple.is-active {
  background: var(--gb-purple);
  color: #fff;
  border-color: transparent;
}
.update-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: var(--gb-radius-sm);
  font-size: 11.5px;
  line-height: 1.45;
}
.update-banner.is-loading-bar {
  justify-content: flex-start;
  border: 1px solid color-mix(in srgb, var(--gb-amber) 48%, transparent);
  background: color-mix(in srgb, var(--gb-amber) 12%, var(--gb-card));
  color: color-mix(in srgb, var(--gb-amber) 60%, var(--gb-fg));
}
.update-banner.is-done {
  border: 1px solid color-mix(in srgb, var(--gb-green) 48%, transparent);
  background: color-mix(in srgb, var(--gb-green) 12%, var(--gb-card));
  color: color-mix(in srgb, var(--gb-green) 58%, var(--gb-fg));
}
.ub-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}
.ub-spinner {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--gb-amber) 32%, transparent);
  border-top-color: var(--gb-amber);
  flex-shrink: 0;
  animation: gb-ub-spin 0.75s linear infinite;
}
@keyframes gb-ub-spin {
  to { transform: rotate(360deg); }
}
</style>
