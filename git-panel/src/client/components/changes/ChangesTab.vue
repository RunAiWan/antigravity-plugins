<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import type { FileChangeItem } from '@shared/types';
import { apiGet, apiPost } from '@/api/client';
import { repoStore, currentWorktree, beginMutation, endMutation, syncStateAfterAction, openFileInIdeOrPane, switchWorkspace, setPendingAction, clearPendingAction, isPendingAction } from '@/stores/repo';
import { aiStore, selectAiModel, testSelectedAiModel } from '@/stores/ai';
import { openFileCompare } from '@/stores/compare';
import { markEnvsResolvedInMrPanel, notifyConflictFinishStart, notifyConflictFinishDone } from '@/stores/mr';
import { showToast } from '@/stores/toast';
import { extBadgeInfo, normalizeWsPath, samePath } from '@/utils/path';

const props = defineProps<{
  repoData?: any;
  workspace?: string;
  isSubmodule?: boolean;
}>();

const activeRepo = computed(() => props.repoData ?? repoStore.repo);
const activeWorkspace = computed(() => props.workspace || activeRepo.value?.repoRoot || activeRepo.value?.path || '');
const pendingDiscardKey = (file: string) => (props.isSubmodule ? `${activeWorkspace.value}:${file}` : file);
const pendingDiscardAllKey = computed(() => (props.isSubmodule ? `sub:${activeWorkspace.value}` : 'main'));

const draftKey = computed(() => normalizeWsPath(activeWorkspace.value) || '__default__');
const commitMsg = computed<string>({
  get: () => repoStore.commitDraftByWs[draftKey.value] ?? '',
  set: (val) => {
    const k = draftKey.value;
    if (val) repoStore.commitDraftByWs[k] = val;
    else delete repoStore.commitDraftByWs[k];
  },
});
const commitInputRef = ref<HTMLTextAreaElement | null>(null);
const autoStageAll = computed<boolean>({
  get: () => Boolean(repoStore.autoStageAllByWs[draftKey.value]),
  set: (val) => {
    repoStore.autoStageAllByWs[draftKey.value] = Boolean(val);
  },
});
const collapsedGroups = reactive<Record<string, boolean>>({});

function autoResizeCommitInput(): void {
  const el = commitInputRef.value;
  if (!el || el.offsetParent === null) return;
  el.style.height = 'auto';
  const next = Math.min(Math.max(el.scrollHeight + 2, 54), 220);
  el.style.height = `${next}px`;
}

function clearCommitMsg(): void {
  commitMsg.value = '';
  nextTick(() => {
    autoResizeCommitInput();
    commitInputRef.value?.focus();
  });
}

watch(commitMsg, () => {
  nextTick(autoResizeCommitInput);
});
watch(
  () => (props.isSubmodule ? repoStore.pendingSubCommitMsg[activeWorkspace.value] : repoStore.pendingCommitMsg),
  (msg) => {
    if (!msg) return;
    commitMsg.value = msg;
    if (props.isSubmodule) {
      delete repoStore.pendingSubCommitMsg[activeWorkspace.value];
    } else {
      repoStore.pendingCommitMsg = '';
    }
    nextTick(() => {
      autoResizeCommitInput();
      commitInputRef.value?.focus();
    });
  },
  { immediate: true },
);
onMounted(() => {
  nextTick(autoResizeCommitInput);
});
const committing = ref(false);
const commitAction = ref<'only' | 'push' | ''>('');
const busyFile = ref('');
const busyDiscardFile = ref('');
const expandedDiffKey = ref('');
const diffCache = reactive<Record<string, { loading: boolean; lines: Array<{ cls: string; text: string }> }>>({});

const changes = computed(() => activeRepo.value?.changes || null);
const health = computed(() => (aiStore.selectedModel ? aiStore.healthByModel[aiStore.selectedModel] || null : null));

const activeConflictTargetEnv = computed(() => {
  if (props.isSubmodule) return '';
  const r = activeRepo.value;
  const activeWt = (r?.worktrees || []).find((w: any) => w.isActive);
  return activeWt?.conflictTarget?.targetEnv || '';
});

const isDetachedNoTarget = computed(() => Boolean(activeRepo.value?.detached && !activeConflictTargetEnv.value));

const isUnpublished = computed(() => {
  const r = activeRepo.value;
  if (!r || r.detached) return false;
  const up = String(r.upstream || '');
  const upBr = up.includes('/') ? up.split('/').slice(1).join('/') : up;
  return !up || upBr !== r.currentBranch;
});

// 严格对齐原版 L5667-5696：仅在无改动且进入纯发布/纯推送模式时隐藏「✓ 提交」
const showCommitOnlyBtn = computed(() => {
  if (isDetachedNoTarget.value) return true;
  const total = changes.value?.total || 0;
  if (total === 0 && isUnpublished.value) return false;
  if (total === 0 && !isUnpublished.value && (activeRepo.value?.ahead || 0) > 0) return false;
  return true;
});

const commitPushLabel = computed(() => {
  const total = changes.value?.total || 0;
  if (isDetachedNoTarget.value) return '提交并 Push';
  if (total === 0 && isUnpublished.value) return '发布 Branch';
  if (total === 0 && !isUnpublished.value && (activeRepo.value?.ahead || 0) > 0) return `Push ↑${activeRepo.value!.ahead}`;
  if (activeConflictTargetEnv.value) return `提交并推至 ${activeConflictTargetEnv.value}`;
  return isUnpublished.value ? '发布 Branch' : '提交并 Push';
});

function statusCodeTip(item: FileChangeItem, code: string): string {
  if (item.resolved) return '已解决冲突，待确认暂存';
  const map: Record<string, string> = {
    M: '已修改 (Modified)',
    U: '未跟踪新文件 (Untracked)',
    A: '已新增 (Added)',
    D: '已删除 (Deleted)',
    R: '已重命名 (Renamed)',
    C: '存在合并冲突 (Conflict)',
  };
  return map[code] || code;
}

function parseDiffLines(raw: string): Array<{ cls: string; text: string }> {
  return String(raw || '')
    .split('\n')
    .map((line) => {
      let cls = '';
      if (line.startsWith('@@')) cls = 'diff-hunk';
      else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) cls = 'diff-meta';
      else if (line.startsWith('+')) cls = 'diff-add';
      else if (line.startsWith('-')) cls = 'diff-del';
      return { cls, text: line || ' ' };
    });
}

async function toggleInlineDiff(item: FileChangeItem, staged: boolean): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws) return;
  const key = `${staged ? 1 : 0}:${item.file}`;
  if (expandedDiffKey.value === key) {
    expandedDiffKey.value = '';
    return;
  }
  expandedDiffKey.value = key;
  diffCache[key] = { loading: true, lines: [] };
  try {
    const q = new URLSearchParams({
      workspace: ws,
      file: item.file,
      staged: staged ? '1' : '0',
      untracked: item.isUntracked ? '1' : '0',
    });
    const res = await apiGet<any>(`/api/diff?${q.toString()}`);
    diffCache[key] = {
      loading: false,
      lines: parseDiffLines(res.ok ? res.diff : res.error || '读取 Diff 失败'),
    };
  } catch {
    diffCache[key] = { loading: false, lines: [{ cls: 'diff-del', text: '加载 Diff 失败' }] };
  }
}

async function stageFiles(files: string[], action: 'stage' | 'unstage' | 'stage-all' | 'unstage-all'): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyFile.value) return;
  busyFile.value = files[0] || action;
  beginMutation();
  try {
    let res: any;
    if (!files.length || action === 'stage-all' || action === 'unstage-all') {
      res = await apiPost('/api/stage', { workspace: ws, action });
    } else {
      for (const f of files) {
        res = await apiPost('/api/stage', { workspace: ws, action, file: f });
        if (!res.ok) break;
      }
    }
    if (res?.ok) await syncStateAfterAction(res.state, props.isSubmodule);
    else showToast(res?.error || '暂存操作失败', 'err');
  } finally {
    endMutation();
    busyFile.value = '';
  }
}

async function confirmDiscardFile(item: FileChangeItem): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyDiscardFile.value) return;
  clearPendingAction();
  busyDiscardFile.value = item.file;
  beginMutation();
  try {
    const res = await apiPost('/api/discard', {
      workspace: ws,
      file: item.file,
      untracked: item.isUntracked,
    });
    if (res.ok) {
      expandedDiffKey.value = '';
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(`已撤销：${item.name}`, 'ok');
    } else {
      showToast(res.error || '撤销失败', 'err');
    }
  } finally {
    endMutation();
    busyDiscardFile.value = '';
  }
}

async function confirmDiscardAll(): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyDiscardFile.value) return;
  clearPendingAction();
  busyDiscardFile.value = '__all__';
  beginMutation();
  try {
    const res = await apiPost('/api/discard', {
      workspace: ws,
      all: true,
    });
    if (res.ok) {
      expandedDiffKey.value = '';
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || '已放弃所有未暂存更改', 'ok');
    } else {
      showToast(res.error || '放弃更改失败', 'err');
    }
  } finally {
    endMutation();
    busyDiscardFile.value = '';
  }
}

async function handleGenerateMsg(): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || aiStore.generatingMsg) return;
  const targetDraftKey = normalizeWsPath(ws) || '__default__';
  aiStore.generatingMsg = true;
  try {
    const res = await apiPost('/api/gen-msg', { workspace: ws });
    if (res.ok && res.message) {
      repoStore.commitDraftByWs[targetDraftKey] = res.message;
      await nextTick();
      autoResizeCommitInput();
      commitInputRef.value?.focus();
      const srcText = res.source === 'staged' ? '暂存区' : '工作区';
      if (res.engine === 'ai') {
        showToast(`已生成提交说明（${res.model || aiStore.selectedShortName || 'AI'}）`, 'ok');
      } else {
        const warn = res.aiError ? `：${res.aiError}` : '';
        showToast(`已按本地规则生成（${srcText}）${warn}`, res.aiError ? 'warn' : 'ok', 4200);
      }
    } else {
      showToast(res.error || '生成提交说明失败', 'err');
    }
  } finally {
    aiStore.generatingMsg = false;
  }
}

async function handleCommit(pushAfter = false): Promise<void> {
  const r = activeRepo.value;
  const ws = activeWorkspace.value;
  if (!r || !ws || committing.value) return;
  const conflictEnv = !props.isSubmodule ? (currentWorktree.value?.conflictTarget?.targetEnv || '') : '';
  if (pushAfter && r.changes.total === 0 && (isUnpublished.value || r.ahead > 0)) {
    committing.value = true;
    commitAction.value = 'push';
    beginMutation();
    if (conflictEnv) {
      repoStore.conflictFinishing = true;
      repoStore.conflictFinishMode = 'push';
      notifyConflictFinishStart(conflictEnv, `正在推送并合入 origin/${conflictEnv}，完成后自动销毁临时工作树并切回 MR 面板…`);
    }
    try {
      const res = await apiPost('/api/push', { workspace: ws });
      if (res.ok) {
        await syncStateAfterAction(res.state, props.isSubmodule);
        showToast(res.message || '推送成功', 'ok');
      } else {
        showToast(res.error || '推送失败', 'err', 4500);
      }
    } finally {
      if (conflictEnv) {
        notifyConflictFinishDone(conflictEnv);
        repoStore.conflictFinishing = false;
        repoStore.conflictFinishMode = '';
      }
      endMutation();
      committing.value = false;
      commitAction.value = '';
    }
    return;
  }
  const msg = commitMsg.value.trim();
  if (!msg && !r.isMerging) {
    showToast('请输入提交说明，或点击「✨ 生成」', 'warn');
    return;
  }
  committing.value = true;
  commitAction.value = pushAfter ? 'push' : 'only';
  beginMutation();
  if (pushAfter && conflictEnv) {
    repoStore.conflictFinishing = true;
    repoStore.conflictFinishMode = 'push';
    notifyConflictFinishStart(conflictEnv, `正在暂存并完成 ${conflictEnv} 合并提交，随后推送并销毁临时工作树…`);
  }
  try {
    const res = await apiPost('/api/commit', {
      workspace: ws,
      message: msg,
      stageAll: autoStageAll.value && r.changes.staged === 0,
      push: pushAfter,
    });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      commitMsg.value = '';
      expandedDiffKey.value = '';
      showToast(res.message || (pushAfter ? '提交并推送成功' : '提交成功'), 'ok', 3800);
      if (!props.isSubmodule) {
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
      }
    } else {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.error || '提交失败', 'err', 4500);
    }
  } finally {
    if (pushAfter && conflictEnv) {
      notifyConflictFinishDone(conflictEnv);
      repoStore.conflictFinishing = false;
      repoStore.conflictFinishMode = '';
    }
    endMutation();
    committing.value = false;
    commitAction.value = '';
  }
}
</script>

<template>
  <div v-if="changes" class="changes-tab">
    <!-- 提交区（完全对齐原版 commitBox） -->
    <div class="panel-box commit-panel">
      <div class="commit-input-wrap">
        <textarea
          ref="commitInputRef"
          v-model="commitMsg"
          class="textarea commit-textarea"
          :placeholder="activeRepo?.isMerging ? (activeRepo.mergeMessage || '输入合并提交说明...') : '消息（⌘Enter 提交）'"
          @input="autoResizeCommitInput"
          @keydown.meta.enter.prevent="handleCommit(false)"
          @keydown.ctrl.enter.prevent="handleCommit(false)"
        ></textarea>
        <button
          type="button"
          class="gen-btn"
          :class="{ 'is-loading': aiStore.generatingMsg }"
          :disabled="aiStore.generatingMsg"
          title="根据改动自动生成提交说明"
          @click="handleGenerateMsg"
        >
          {{ aiStore.generatingMsg ? '生成中…' : '✨ 生成' }}
        </button>
        <button
          v-if="commitMsg"
          type="button"
          class="textarea-clear-btn"
          aria-label="清空"
          title="清空提交说明"
          @click="clearCommitMsg"
        >
          ×
        </button>
      </div>

      <div class="commit-controls">
        <div class="commit-left">
          <label class="checkbox-label">
            <input v-model="autoStageAll" type="checkbox" />
            未暂存时自动暂存全部
          </label>
          <span
            class="ai-dot"
            :class="health?.testing ? 'testing' : health ? (health.ok ? 'ok' : 'err') : ''"
            :title="health?.testing ? '检测中…' : health ? (health.ok ? `可用 (${health.latencyMs}ms)` : `不可用${health.error ? `: ${health.error}` : ''}`) : '模型可用性状态：未测试'"
          ></span>
          <select
            class="select model-select"
            :value="aiStore.selectedModel"
            title="切换生成提交信息的 AI 模型"
            @change="selectAiModel(($event.target as HTMLSelectElement).value)"
          >
            <option v-if="!aiStore.models.length" value="">未检测到模型</option>
            <option v-for="m in aiStore.models" :key="m.id" :value="m.id">
              {{ m.label || m.shortLabel || m.id }}
            </option>
          </select>
          <button class="btn btn-xs" :class="{ 'is-loading': health?.testing }" :disabled="health?.testing" @click="testSelectedAiModel(false)">测可用</button>
          <button class="btn btn-xs" @click="repoStore.showAiSettings = true">⚙ 配置</button>
        </div>

        <div class="commit-right">
          <button
            v-if="showCommitOnlyBtn"
            class="btn btn-sm"
            :class="{ 'is-loading': committing && commitAction === 'only' }"
            :disabled="committing || changes.conflicts > 0"
            @click="handleCommit(false)"
          >
            ✓ 提交
          </button>
          <button
            class="btn btn-sm btn-primary"
            :class="{ 'is-loading': committing && commitAction === 'push' }"
            :disabled="committing || changes.conflicts > 0 || isDetachedNoTarget"
            @click="handleCommit(true)"
          >
            {{ committing && commitAction === 'push' ? '处理中…' : commitPushLabel }}
          </button>
        </div>
      </div>
    </div>

    <!-- 改动文件列表 -->
    <div v-if="changes.total === 0" class="empty-tip">当前工作区干净，没有待提交的更改</div>

    <template v-else>
      <!-- 合并冲突 -->
      <div v-if="changes.conflictFiles?.length" class="file-group">
        <div class="group-bar">
          <span class="group-title" style="cursor:pointer" @click="collapsedGroups.conflict = !collapsedGroups.conflict">
            {{ collapsedGroups.conflict ? '▸' : '▾' }} 合并冲突 ({{ changes.conflictFiles.length }})
          </span>
        </div>
        <template v-if="!collapsedGroups.conflict">
          <div v-for="item in changes.conflictFiles" :key="`c:${item.file}`" class="file-wrap">
            <div class="file-row">
              <span class="ext-pill" :class="extBadgeInfo(item.name).cls">{{ extBadgeInfo(item.name).text }}</span>
              <span class="file-name" :data-tip="item.file" @click="openFileCompare({ workspace: activeWorkspace, file: item.file, conflict: true })">
                {{ item.name }}
              </span>
              <div class="row-actions">
                <button class="btn btn-xs" data-tip="打开大窗口双栏对比" @click="openFileCompare({ workspace: activeWorkspace, file: item.file, conflict: true })">对比</button>
                <button class="btn btn-xs" data-tip="在 IDE 中打开文件并定位到冲突位置" @click="openFileInIdeOrPane(item.file, { workspace: activeWorkspace, conflict: true })">↗</button>
                <button class="btn btn-xs" data-tip="标记为已解决并暂存" :class="{ 'is-loading': busyFile === item.file }" :disabled="Boolean(busyFile)" @click="stageFiles([item.file], 'stage')">+</button>
                <span class="code-tag is-red" data-tip="存在合并冲突 (Conflict)">C</span>
              </div>
            </div>
          </div>
        </template>
      </div>

      <!-- 已暂存 -->
      <div v-if="changes.stagedFiles.length" class="file-group">
        <div class="group-bar">
          <span class="group-title" style="cursor:pointer" @click="collapsedGroups.staged = !collapsedGroups.staged">
            {{ collapsedGroups.staged ? '▸' : '▾' }} 暂存的更改 ({{ changes.stagedFiles.length }})
          </span>
          <button class="btn btn-xs" data-tip="取消暂存全部" :class="{ 'is-loading': busyFile === 'unstage-all' }" :disabled="Boolean(busyFile)" @click="stageFiles([], 'unstage-all')">− 全部取消</button>
        </div>
        <template v-if="!collapsedGroups.staged">
          <div v-for="item in changes.stagedFiles" :key="`s:${item.file}`" class="file-wrap">
            <div class="file-row">
              <span class="ext-pill" :class="extBadgeInfo(item.name).cls">{{ extBadgeInfo(item.name).text }}</span>
              <span class="file-name" :data-tip="`${item.file}（点击查看 Diff）`" @click="toggleInlineDiff(item, true)">
                {{ item.name }}
              </span>
              <span v-if="item.resolved" class="badge badge-green">已解冲突</span>
              <div class="row-actions">
                <button class="btn btn-xs" data-tip="打开大窗口双栏对比" @click="openFileCompare({ workspace: activeWorkspace, file: item.file, staged: true })">对比</button>
                <button class="btn btn-xs" data-tip="在 IDE 中打开文件并定位到修改位置" @click="openFileInIdeOrPane(item.file, { workspace: activeWorkspace, staged: true })">↗</button>
                <button class="btn btn-xs" data-tip="取消暂存" :class="{ 'is-loading': busyFile === item.file }" :disabled="Boolean(busyFile)" @click="stageFiles([item.file], 'unstage')">−</button>
                <span class="code-tag is-green" :data-tip="statusCodeTip(item, item.stagedCode || 'M')">{{ item.stagedCode || 'M' }}</span>
              </div>
            </div>
            <div v-if="expandedDiffKey === `1:${item.file}`" class="diff-viewer">
              <div v-if="diffCache[`1:${item.file}`]?.loading" class="diff-line diff-meta">加载 Diff...</div>
              <div
                v-for="(l, li) in diffCache[`1:${item.file}`]?.lines || []"
                v-else
                :key="li"
                class="diff-line"
                :class="l.cls"
              >
                {{ l.text }}
              </div>
            </div>
          </div>
        </template>
      </div>

      <!-- 更改（未暂存） -->
      <div v-if="changes.unstagedFiles.length" class="file-group">
        <div class="group-bar">
          <span class="group-title" style="cursor:pointer" @click="collapsedGroups.unstaged = !collapsedGroups.unstaged">
            {{ collapsedGroups.unstaged ? '▸' : '▾' }} 更改 ({{ changes.unstagedFiles.length }})
          </span>
          <div class="group-actions">
            <template v-if="isPendingAction('discard-all', pendingDiscardAllKey)">
              <button
                class="btn btn-xs btn-danger"
                :class="{ 'is-loading': busyDiscardFile === '__all__' }"
                :disabled="Boolean(busyDiscardFile)"
                @click="confirmDiscardAll"
              >
                {{ busyDiscardFile === '__all__' ? '放弃中…' : `确认放弃 (${changes.unstagedFiles.length})` }}
              </button>
              <button class="btn btn-xs" :disabled="Boolean(busyDiscardFile)" @click="clearPendingAction">取消</button>
            </template>
            <template v-else>
              <button
                class="btn btn-xs btn-danger"
                data-tip="放弃所有未暂存更改（含删除未跟踪新文件，不影响已暂存）"
                :disabled="Boolean(busyFile || busyDiscardFile)"
                @click="setPendingAction('discard-all', pendingDiscardAllKey)"
              >
                ↺ 放弃所有更改
              </button>
              <button
                class="btn btn-xs"
                data-tip="暂存全部更改"
                :class="{ 'is-loading': busyFile === 'stage-all' }"
                :disabled="Boolean(busyFile || busyDiscardFile)"
                @click="stageFiles([], 'stage-all')"
              >
                + 全部暂存
              </button>
            </template>
          </div>
        </div>
        <template v-if="!collapsedGroups.unstaged">
          <div v-for="item in changes.unstagedFiles" :key="`u:${item.file}`" class="file-wrap">
            <div class="file-row">
              <span class="ext-pill" :class="extBadgeInfo(item.name).cls">{{ extBadgeInfo(item.name).text }}</span>
              <span class="file-name" :data-tip="`${item.file}（点击查看 Diff）`" @click="toggleInlineDiff(item, false)">
                {{ item.name }}
              </span>
              <span v-if="item.resolved" class="badge badge-green">已解冲突</span>
              <div class="row-actions">
                <template v-if="isPendingAction('discard', pendingDiscardKey(item.file))">
                  <button class="btn btn-xs btn-danger" :class="{ 'is-loading': busyDiscardFile === item.file }" :disabled="Boolean(busyDiscardFile)" @click="confirmDiscardFile(item)">
                    {{ item.resolved ? '确认恢复冲突' : '确认撤销' }}
                  </button>
                  <button class="btn btn-xs" :disabled="Boolean(busyDiscardFile)" @click="clearPendingAction">取消</button>
                </template>
                <template v-else>
                  <button class="btn btn-xs" data-tip="打开大窗口双栏对比" @click="openFileCompare({ workspace: activeWorkspace, file: item.file, untracked: item.isUntracked })">对比</button>
                  <button class="btn btn-xs" data-tip="在 IDE 中打开文件并定位到修改位置" @click="openFileInIdeOrPane(item.file, { workspace: activeWorkspace, untracked: item.isUntracked })">↗</button>
                  <button class="btn btn-xs btn-danger" :data-tip="item.isUntracked ? '删除未跟踪新文件' : (item.resolved ? '恢复到原始合并冲突状态' : '撤销此文件更改')" @click="setPendingAction('discard', pendingDiscardKey(item.file))">↺</button>
                  <button class="btn btn-xs" data-tip="暂存更改" :class="{ 'is-loading': busyFile === item.file }" :disabled="Boolean(busyFile)" @click="stageFiles([item.file], 'stage')">+</button>
                  <span class="code-tag" :class="item.isUntracked ? 'is-green' : 'is-amber'" :data-tip="statusCodeTip(item, item.unstagedCode || 'M')">
                    {{ item.unstagedCode || 'M' }}
                  </span>
                </template>
              </div>
            </div>
            <div v-if="expandedDiffKey === `0:${item.file}`" class="diff-viewer">
              <div v-if="diffCache[`0:${item.file}`]?.loading" class="diff-line diff-meta">加载 Diff...</div>
              <div
                v-for="(l, li) in diffCache[`0:${item.file}`]?.lines || []"
                v-else
                :key="li"
                class="diff-line"
                :class="l.cls"
              >
                {{ l.text }}
              </div>
            </div>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.changes-tab {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.commit-panel {
  padding: 8px 9px;
}
.commit-input-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
}
.commit-textarea {
  resize: vertical;
  min-height: 54px;
  max-height: 220px;
  line-height: 1.45;
  overflow-y: auto;
  padding-right: 68px;
}
.gen-btn {
  position: absolute;
  top: 5px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 1px 6px;
  font-size: 10.5px;
  line-height: 1.4;
  border-radius: 4px;
  background: var(--gb-purple);
  color: #fff;
  border: none;
  cursor: pointer;
  font-weight: 500;
  transition: background-color 0.2s var(--gb-ease);
}
.gen-btn:hover:not(:disabled) {
  background: var(--gb-purple-hover);
}
.gen-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.textarea-clear-btn {
  position: absolute;
  top: 27px;
  right: 10px;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
  color: var(--gb-muted);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.12s var(--gb-ease), color 0.12s var(--gb-ease);
}
.textarea-clear-btn:hover {
  background: color-mix(in srgb, var(--gb-red) 18%, transparent);
  color: color-mix(in srgb, var(--gb-red) 85%, var(--gb-fg));
}
.commit-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.commit-left,
.commit-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.ai-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--gb-subtle);
}
.ai-dot.ok { background: #34d399; }
.ai-dot.err { background: #f43f5e; }
.ai-dot.testing { background: #f59e0b; }
.model-select {
  width: auto;
  max-width: 140px;
  padding: 2px 24px 2px 7px;
  background-position: right 6px center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}
.ai-status {
  font-size: 11px;
  color: var(--gb-muted);
}
.ai-status.ok { color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg)); }
.ai-status.err { color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg)); }
.file-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.group-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 2px;
}
.group-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.group-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--gb-muted);
}
.file-wrap {
  border: 1px solid var(--gb-border);
  border-radius: 5px;
  background: var(--gb-card);
  overflow: hidden;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  min-width: 0;
}
.file-row:hover {
  background: var(--gb-card-hover);
}
.ext-pill {
  flex-shrink: 0;
  min-width: 20px;
  text-align: center;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 700;
  font-family: var(--gb-font-mono);
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
  color: var(--gb-muted);
}
.ext-vue { color: color-mix(in srgb, var(--gb-green) 78%, var(--gb-fg)); background: rgba(24, 160, 88, 0.14); }
.ext-ts { color: color-mix(in srgb, #0284c7 80%, var(--gb-fg)); background: rgba(56, 189, 248, 0.14); }
.ext-js { color: color-mix(in srgb, #d97706 78%, var(--gb-fg)); background: rgba(250, 204, 21, 0.14); }
.ext-css { color: color-mix(in srgb, var(--gb-purple) 80%, var(--gb-fg)); background: rgba(139, 92, 246, 0.14); }
.ext-json { color: color-mix(in srgb, #ea580c 80%, var(--gb-fg)); background: rgba(251, 146, 60, 0.14); }
.file-name {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  cursor: pointer;
}
.file-name:hover {
  color: var(--gb-primary-text);
  text-decoration: underline;
}
.row-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}
.code-tag {
  width: 14px;
  text-align: center;
  font-family: var(--gb-font-mono);
  font-size: 11px;
  font-weight: 700;
}
.code-tag.is-green { color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg)); }
.code-tag.is-amber { color: color-mix(in srgb, var(--gb-amber) 78%, var(--gb-fg)); }
.diff-viewer {
  border-top: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 4%, var(--gb-bg));
  max-height: 220px;
  overflow: auto;
  font-family: var(--gb-font-mono);
  font-size: 11px;
  line-height: 1.45;
  padding: 4px 0;
}
.diff-line {
  padding: 0 8px;
  white-space: pre;
}
.diff-hunk { color: color-mix(in srgb, #0284c7 80%, var(--gb-fg)); background: rgba(56, 189, 248, 0.1); }
.diff-meta { color: var(--gb-muted); }
.diff-add { color: color-mix(in srgb, var(--gb-green) 78%, var(--gb-fg)); background: rgba(24, 160, 88, 0.16); }
.diff-del { color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg)); background: rgba(208, 48, 80, 0.16); }
</style>
