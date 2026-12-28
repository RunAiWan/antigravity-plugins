<script setup lang="ts">
import { computed, ref } from 'vue';
import { apiPost, copyToClipboard, openExternalUrl } from '@/api/client';
import {
  repoStore,
  currentWorktree,
  isSubWorktree,
  applyRepoState,
  switchWorkspace,
  setTab,
  toggleMainRepo,
  setPendingAction,
  clearPendingAction,
  isPendingAction,
  beginMutation,
  endMutation,
} from '@/stores/repo';
import { showToast } from '@/stores/toast';
import {
  mrStore,
  markEnvsResolvedInMrPanel,
  markConflictFinishEventConsumed,
  notifyConflictFinishStart,
  notifyConflictFinishDone,
} from '@/stores/mr';
import { samePath } from '@/utils/path';
import ZentaoTaskStrip from '@/components/zentao/ZentaoTaskStrip.vue';
import ChevronIcon from '@/components/common/ChevronIcon.vue';

const stashing = ref(false);
const finishingConflict = ref(false);
const destroyingConflict = ref(false);

const curBranch = computed(() => repoStore.repo?.currentBranch || '');
const currentBinding = computed(() => {
  const r = repoStore.repo;
  if (!r?.zentaoBindings || !r.currentBranch) return null;
  return r.zentaoBindings[r.currentBranch] || null;
});

const conflictTarget = computed(() => currentWorktree.value?.conflictTarget || null);
const hasConflictMergeCommit = computed(() => (currentWorktree.value?.unpushedCount || 0) > 0);
const isConflictEnvFinishing = computed(() => {
  const env = conflictTarget.value?.targetEnv;
  if (!env) return false;
  if (repoStore.conflictFinishing || finishingConflict.value || destroyingConflict.value) return true;
  const ev = mrStore.conflictFinishing[env];
  return Boolean(ev && (ev.phase === 'committing' || ev.phase === 'pushing' || ev.phase === 'cleaning'));
});
const canFinishConflict = computed(() => {
  const r = repoStore.repo;
  return Boolean(conflictTarget.value && hasConflictMergeCommit.value && r && r.changes.conflicts === 0 && r.changes.total === 0);
});

async function handleCopyBranch(): Promise<void> {
  if (!curBranch.value) return;
  const ok = await copyToClipboard(curBranch.value);
  if (ok) showToast(`已复制分支名：${curBranch.value}`, 'ok');
}

async function handleQuickStash(): Promise<void> {
  const r = repoStore.repo;
  if (!r || stashing.value) return;
  if (r.changes.total === 0) {
    showToast('当前工作区干净，无需 Stash', 'info');
    return;
  }
  stashing.value = true;
  try {
    const res = await apiPost('/api/stash', {
      workspace: r.repoRoot,
      action: 'push',
    });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(res.message || '已 Stash 全部改动', 'ok');
    } else {
      showToast(res.error || 'Stash 失败', 'err');
    }
  } finally {
    stashing.value = false;
  }
}

async function handleBackMain(): Promise<void> {
  const mainRoot = repoStore.repo?.mainRepoRoot;
  if (!mainRoot) return;
  await switchWorkspace(mainRoot, true);
}

function toggleCreateBranch(): void {
  repoStore.showCreateBranch = !repoStore.showCreateBranch;
  if (repoStore.showCreateBranch) {
    repoStore.showCreateWorktree = false;
    repoStore.showMrPanel = false;
  }
}

async function handleFinishConflictWorktree(): Promise<void> {
  const r = repoStore.repo;
  const ct = conflictTarget.value;
  if (!r || !ct || finishingConflict.value) return;

  finishingConflict.value = true;
  repoStore.conflictFinishing = true;
  repoStore.conflictFinishMode = 'push';
  beginMutation();
  notifyConflictFinishStart(ct.targetEnv, `正在推送并合入 origin/${ct.targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`);
  try {
    const res = await apiPost('/api/worktree/conflict-finish', {
      workspace: r.repoRoot,
      worktreePath: r.repoRoot,
      canSwitchConversation: Boolean(window.sidecar?.ui?.toggleConversation),
      currentConversationId: window.sidecar?.conversationId || '',
    });
    if (res.ok) {
      const canSwitchBackConv = Boolean(
        res.returnConversationId
        && window.sidecar?.ui?.toggleConversation
        && res.returnConversationId !== window.sidecar.conversationId,
      );
      if (canSwitchBackConv) {
        notifyConflictFinishDone(ct.targetEnv);
        window.sidecar!.ui!.toggleConversation!(res.returnConversationId);
        return;
      }
      if (res.finishEventId) markConflictFinishEventConsumed(res.finishEventId);
      showToast(res.message || `已完成合并并推送到 ${ct.targetEnv}`, 'ok', 4500);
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
      if (res.state) applyRepoState(res.state);
      const nextWs = res.switchedTo || res.switchedWorkspace || res.mainRepoRoot;
      if (nextWs && !samePath(nextWs, repoStore.activeWorkspace)) {
        await switchWorkspace(nextWs, true);
      }
    } else {
      showToast(res.error || '完成合并推送失败', 'err', 5000);
      if (res.state) applyRepoState(res.state);
    }
  } finally {
    notifyConflictFinishDone(ct.targetEnv);
    repoStore.conflictFinishing = false;
    repoStore.conflictFinishMode = '';
    endMutation();
    finishingConflict.value = false;
    clearPendingAction();
  }
}

async function handleDestroyAbandonedConflictWorktree(): Promise<void> {
  const r = repoStore.repo;
  const ct = conflictTarget.value;
  if (!r || !ct || destroyingConflict.value) return;

  destroyingConflict.value = true;
  repoStore.conflictFinishing = true;
  repoStore.conflictFinishMode = 'abort';
  beginMutation();
  try {
    const res = await apiPost('/api/merge', { workspace: r.repoRoot, action: 'abort' });
    if (res.ok) {
      const canSwitchBackConv = Boolean(
        res.returnConversationId
        && window.sidecar?.ui?.toggleConversation
        && res.returnConversationId !== window.sidecar.conversationId,
      );
      if (canSwitchBackConv) {
        notifyConflictFinishDone(ct.targetEnv);
        window.sidecar!.ui!.toggleConversation!(res.returnConversationId);
        return;
      }
      if (res.finishEventId) markConflictFinishEventConsumed(res.finishEventId);
      if (res.state) applyRepoState(res.state);
      showToast(res.message || `已销毁 ${ct.targetEnv} 解冲突工作树`, 'ok');
      const nextWs = res.switchedTo || res.mainRepoRoot;
      if (nextWs && !samePath(nextWs, repoStore.activeWorkspace)) {
        await switchWorkspace(nextWs, true);
      }
    } else {
      showToast(res.error || '销毁解冲突工作树失败', 'err');
    }
  } finally {
    repoStore.conflictFinishing = false;
    repoStore.conflictFinishMode = '';
    endMutation();
    destroyingConflict.value = false;
    clearPendingAction();
  }
}
</script>

<template>
  <section v-if="repoStore.repo" class="status-card" :class="{ 'is-worktree': isSubWorktree }">
    <div class="status-top">
      <div class="branch-title-wrap">
        <button
          type="button"
          class="collapse-btn"
          data-tip="折叠/展开主仓库面板"
          @click="toggleMainRepo"
        >
          <ChevronIcon :collapsed="repoStore.mainRepoCollapsed" variant="box" />
        </button>
        <span class="dot" :class="repoStore.repo.changes.conflicts > 0 ? 'is-err' : repoStore.repo.changes.total > 0 ? 'is-amber' : 'is-ok'"></span>
        <span class="branch-name" data-tip="点击复制当前分支名" @click="handleCopyBranch">{{ curBranch }}</span>
      </div>
      <div class="status-actions">
        <button v-if="isSubWorktree" class="btn btn-sm" data-tip="一键切回主工作区及其会话" @click="handleBackMain">
          🏠 回主区
        </button>
        <span
          class="tip-inline"
          :data-tip="repoStore.repo.changes.total === 0 ? '当前工作区干净，暂无可贮藏的改动' : '一键贮藏当前所有未提交改动（含未跟踪文件，可在「贮藏」页恢复）'"
        >
          <button
            class="btn btn-sm btn-amber"
            :class="{ 'is-loading': stashing }"
            :disabled="stashing || repoStore.repo.changes.total === 0"
            @click="handleQuickStash"
          >
            Stash
          </button>
        </span>
        <button class="btn btn-sm btn-primary" data-tip="在当前工作区原地新建分支" @click="toggleCreateBranch">
          + 新分支
        </button>
      </div>
    </div>

    <div class="meta-badges">
      <span v-if="conflictTarget" class="badge badge-blue">⚡ 解冲突 → {{ conflictTarget.targetEnv }}</span>
      <span v-else-if="isSubWorktree" class="badge badge-blue">🌲 工作树</span>
      <span v-if="repoStore.repo.headHash" class="badge badge-mono">{{ repoStore.repo.headHash }}</span>
      <span v-if="repoStore.repo.isMerging" class="badge badge-amber">合并中</span>
      <button v-if="repoStore.repo.changes.conflicts > 0" class="badge badge-red badge-btn" @click="setTab('changes')">
        冲突 {{ repoStore.repo.changes.conflicts }}
      </button>
      <button v-else-if="repoStore.repo.changes.total > 0" class="badge badge-amber badge-btn" @click="setTab('changes')">
        改动 {{ repoStore.repo.changes.total }}
      </button>
      <span v-else class="badge badge-green">工作区干净</span>
      <span v-if="repoStore.repo.ahead > 0" class="badge badge-blue">↑{{ repoStore.repo.ahead }}</span>
      <span v-if="repoStore.repo.behind > 0" class="badge badge-amber">↓{{ repoStore.repo.behind }}</span>
      <button
        v-if="repoStore.repo.stashes?.length"
        class="badge badge-amber badge-btn"
        data-tip="查看并管理已贮藏的改动记录"
        @click="setTab('stash')"
      >
        Stash {{ repoStore.repo.stashes.length }}
      </button>
      <button
        v-if="repoStore.repo.worktrees.length > 1"
        class="badge badge-blue badge-btn"
        @click="setTab('worktrees')"
      >
        🌲 工作树 {{ repoStore.repo.worktrees.length }}
      </button>
    </div>

    <!-- 当前分支研发任务条（完全对齐原版） -->
    <ZentaoTaskStrip
      v-if="repoStore.repo.zentaoAvailable && !repoStore.repo.detached"
      :branch="curBranch"
      :workspace="repoStore.repo.repoRoot"
      :binding="currentBinding"
      :is-current-workspace="true"
      :show-unbound="true"
    />

    <!-- 冲突工作树完成按钮条（合并中、正在推送销毁途中或上方已展示受保护分支 MR 回退横幅时隐藏，杜绝重复显示） -->
    <div v-if="conflictTarget && !repoStore.repo.isMerging && !isConflictEnvFinishing && !repoStore.mrFallbackBanner" class="conflict-finish-bar" :class="{ 'is-empty': !hasConflictMergeCommit }">
      <span class="cf-desc">
        <template v-if="repoStore.repo.changes.conflicts > 0">尚有 {{ repoStore.repo.changes.conflicts }} 个冲突未解</template>
        <template v-else-if="repoStore.repo.changes.total > 0">存在未提交改动，请先提交后再推送并销毁</template>
        <template v-else-if="hasConflictMergeCommit">已合并提交，可推送合入并销毁工作树</template>
        <template v-else>尚未产生合并提交，可直接销毁并回 MR 面板</template>
      </span>
      <div class="cf-actions">
        <template v-if="hasConflictMergeCommit">
          <template v-if="isPendingAction('status-conflict-finish', conflictTarget.targetEnv)">
            <button
              class="btn btn-sm btn-green"
              :class="{ 'is-loading': finishingConflict }"
              :disabled="finishingConflict"
              @click="handleFinishConflictWorktree"
            >
              {{ finishingConflict ? '正在推送并销毁…' : '确认推送并销毁' }}
            </button>
            <button class="btn btn-sm" :disabled="finishingConflict" @click="clearPendingAction">取消</button>
          </template>
          <button
            v-else
            class="btn btn-sm btn-green"
            :class="{ 'is-loading': finishingConflict }"
            :disabled="!canFinishConflict || finishingConflict"
            @click="setPendingAction('status-conflict-finish', conflictTarget.targetEnv)"
          >
            {{ finishingConflict ? '正在推送并销毁…' : `推送至 ${conflictTarget.targetEnv} 并销毁` }}
          </button>
        </template>
        <button
          v-else
          class="btn btn-sm btn-danger"
          :class="{ 'is-loading': destroyingConflict }"
          :disabled="destroyingConflict"
          @click="handleDestroyAbandonedConflictWorktree"
        >
          {{ destroyingConflict ? '正在销毁…' : '销毁并回 MR 面板' }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.status-card {
  background: var(--gb-card);
  border: 1px solid var(--gb-border);
  border-radius: var(--gb-radius);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}
.status-card.is-worktree {
  border-color: color-mix(in srgb, var(--gb-info) 48%, transparent);
  background: color-mix(in srgb, var(--gb-info) 8%, var(--gb-card));
}
.status-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.branch-title-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.collapse-btn {
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  cursor: pointer;
  flex-shrink: 0;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.dot.is-ok { background: #34d399; }
.dot.is-amber { background: #f59e0b; }
.dot.is-err { background: #f43f5e; }
.branch-name {
  font-weight: 600;
  font-size: 13px;
  font-family: var(--gb-font-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.status-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.meta-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.badge-btn {
  cursor: pointer;
}
.badge-btn:hover {
  filter: brightness(1.15);
}
.conflict-finish-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  padding: 5px 8px;
  border-radius: var(--gb-radius-sm);
  background: color-mix(in srgb, var(--gb-green) 10%, var(--gb-bg));
  border: 1px solid color-mix(in srgb, var(--gb-green) 32%, transparent);
  font-size: 11.5px;
}
.conflict-finish-bar.is-empty {
  background: color-mix(in srgb, var(--gb-amber) 10%, var(--gb-bg));
  border-color: color-mix(in srgb, var(--gb-amber) 34%, transparent);
}
.cf-desc {
  min-width: 0;
}
.cf-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.zt-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px dashed var(--gb-border);
  font-size: 11.5px;
}
.zt-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--gb-muted);
}
.zt-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
</style>
