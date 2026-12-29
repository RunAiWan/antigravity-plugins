<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { apiGet, apiPost, openExternalUrl } from '@/api/client';
import {
  repoStore,
  currentWorktree,
  applyRepoState,
  loadState,
  openFileInIdeOrPane,
  switchWorkspace,
  beginMutation,
  endMutation,
} from '@/stores/repo';
import {
  aiStore,
  selectAiModel,
  testSelectedAiModel,
  startAiResolveConflicts,
  cancelAiResolve,
} from '@/stores/ai';
import { openFileCompare } from '@/stores/compare';
import {
  mrStore,
  markEnvsResolvedInMrPanel,
  markConflictFinishEventConsumed,
  notifyConflictFinishStart,
  notifyConflictFinishDone,
} from '@/stores/mr';
import { showToast, openConfirm } from '@/stores/toast';
import { normalizeWsPath, samePath } from '@/utils/path';

const showConflictDetail = ref(false);
const conflictDetailLoading = ref(false);
const conflictItems = ref<any[]>([]);
const showAiReport = ref(false);
const busy = ref(false);
const busyAction = ref<'' | 'finish' | 'finish-push' | 'abort' | 'stage-all' | 'restore'>('');
const busyFile = ref('');

const wsKey = computed(() => normalizeWsPath(repoStore.repo?.repoRoot || repoStore.activeWorkspace));
const resolving = computed(() => (wsKey.value ? aiStore.resolvingByWs[wsKey.value] || null : null));
const aiReport = computed(() => (wsKey.value ? aiStore.reportByWs[wsKey.value] || null : null));
const health = computed(() => (aiStore.selectedModel ? aiStore.healthByModel[aiStore.selectedModel] || null : null));
const nowTick = ref(Date.now());
let elapsedTimer: number | null = null;

watch(
  () => Boolean(resolving.value?.running),
  (running) => {
    if (running) {
      nowTick.value = Date.now();
      if (elapsedTimer === null) {
        elapsedTimer = window.setInterval(() => {
          nowTick.value = Date.now();
        }, 1000);
      }
    } else if (elapsedTimer !== null) {
      window.clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  if (elapsedTimer !== null) {
    window.clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
});

const isMerging = computed(() => Boolean(repoStore.repo?.isMerging));
const conflictsCount = computed(() => repoStore.repo?.changes?.conflicts || 0);
const pendingStageCount = computed(() => repoStore.repo?.changes?.resolvedUnstagedCount || 0);
const mergeReady = computed(() => isMerging.value && conflictsCount.value === 0);
const conflictTargetEnv = computed(() => currentWorktree.value?.conflictTarget?.targetEnv || '');
const isDetachedNoTarget = computed(() => Boolean(repoStore.repo?.detached && !conflictTargetEnv.value));
const activeEnvFinishEvent = computed(() => {
  const env = conflictTargetEnv.value;
  if (!env) return null;
  const ev = mrStore.conflictFinishing[env];
  return ev && (ev.phase === 'committing' || ev.phase === 'pushing' || ev.phase === 'cleaning') ? ev : null;
});
const isFinishingConflict = computed(() =>
  Boolean(conflictTargetEnv.value && (repoStore.conflictFinishing || activeEnvFinishEvent.value)),
);

watch(
  () => aiReport.value?.at,
  (at, prev) => {
    if (at && at !== prev) {
      showConflictDetail.value = false;
      showAiReport.value = true;
    }
  },
);

const bannerText = computed(() => {
  if (isFinishingConflict.value && conflictTargetEnv.value) {
    if (busyAction.value === 'abort' || repoStore.conflictFinishMode === 'abort') {
      return `正在中止 ${conflictTargetEnv.value} 合并并销毁临时工作树…`;
    }
    return activeEnvFinishEvent.value?.detail || `正在合并推送至 ${conflictTargetEnv.value} 并销毁临时工作树，完成后自动切回 MR 面板…`;
  }
  if (busyAction.value === 'finish-push' && conflictTargetEnv.value) {
    return `正在合并并推送至 ${conflictTargetEnv.value}，完成后将自动销毁工作树并切回 MR 面板…`;
  }
  if (busyAction.value === 'abort' && conflictTargetEnv.value) {
    return `正在中止 ${conflictTargetEnv.value} 合并并销毁临时工作树…`;
  }
  if (resolving.value?.running) {
    const r = resolving.value;
    const elapsed = Math.max(0, Math.floor((nowTick.value - r.startedAt) / 1000));
    if (r.starting) {
      return `正在启动 AI (${r.shortName || '默认'}) 解决冲突…`;
    }
    const progress = r.total > 0
      ? `第 ${Math.min(r.done + 1, r.total)}/${r.total} 个文件${r.currentFile ? `：${r.currentFile}` : ''}`
      : `${conflictsCount.value} 个冲突文件`;
    return `AI (${r.shortName || '默认'}) 正在解决 ${progress}…（已耗时 ${elapsed}s）`;
  }
  if (mergeReady.value) {
    if (conflictTargetEnv.value) {
      if (pendingStageCount.value > 0) {
        return `冲突已解决（${pendingStageCount.value} 个待确认暂存），点击「完成合并推至 ${conflictTargetEnv.value} 并销毁」一步自动暂存、提交并推送`;
      }
      return `冲突已全部解决，可一步完成合并、推至 ${conflictTargetEnv.value} 并销毁临时工作树`;
    }
    if (pendingStageCount.value > 0) {
      return `冲突已解决（${pendingStageCount.value} 个待确认暂存），确认后点「完成合并」或「完成并 Push」将自动暂存`;
    }
    return '冲突已全部解决，可直接完成合并提交';
  }
  if (conflictsCount.value > 0) {
    return `当前正在合并，存在 ${conflictsCount.value} 个冲突文件`;
  }
  return '当前正在合并（存在冲突），请先解决冲突或中止合并';
});

function formatOursBlock(h: any): string {
  const label = h.oursLabel || 'HEAD';
  const body = String(h.ours ?? '');
  const more = h.oursMore ? `\n…(+${h.oursMore} 行)` : '';
  return `<<<<<<< ${label}\n${body}${more}`;
}

function formatTheirsBlock(h: any): string {
  const label = h.theirsLabel || 'incoming';
  const body = String(h.theirs ?? '');
  const more = h.theirsMore ? `\n…(+${h.theirsMore} 行)` : '';
  return `>>>>>>> ${label}\n${body}${more}`;
}

function parseRawConflictLines(raw: string): Array<{ cls: string; text: string }> {
  const lines = String(raw || '').split(/\r?\n/);
  let zone: 'ours' | 'theirs' | 'none' = 'none';
  return lines.map((line) => {
    if (line.startsWith('<<<<<<<')) {
      zone = 'ours';
      return { cls: 'is-marker-ours', text: line };
    }
    if (line.startsWith('=======')) {
      zone = 'theirs';
      return { cls: 'is-marker-sep', text: line };
    }
    if (line.startsWith('>>>>>>>')) {
      zone = 'none';
      return { cls: 'is-marker-theirs', text: line };
    }
    if (zone === 'ours') return { cls: 'is-ours', text: line || ' ' };
    if (zone === 'theirs') return { cls: 'is-theirs', text: line || ' ' };
    return { cls: '', text: line || ' ' };
  });
}

async function loadConflictDetails(): Promise<void> {
  const ws = repoStore.repo?.repoRoot;
  if (!ws) return;
  conflictDetailLoading.value = true;
  try {
    const res = await apiGet<any>(`/api/conflicts?workspace=${encodeURIComponent(ws)}`);
    if (res.ok && Array.isArray(res.files)) {
      conflictItems.value = res.files;
    } else {
      conflictItems.value = [];
    }
  } finally {
    conflictDetailLoading.value = false;
  }
}

async function toggleConflictPanel(): Promise<void> {
  showConflictDetail.value = !showConflictDetail.value;
  if (showConflictDetail.value) {
    await loadConflictDetails();
  }
}

async function resolveOne(file: string, side: 'ours' | 'theirs'): Promise<void> {
  const ws = repoStore.repo?.repoRoot;
  if (!ws || busy.value) return;
  busy.value = true;
  busyFile.value = `${side}:${file}`;
  try {
    const res = await apiPost('/api/resolve-conflict', { workspace: ws, file, side });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(res.message || `已处理冲突：${file}`, 'ok');
      if (showConflictDetail.value) await loadConflictDetails();
    } else {
      showToast(res.error || '处理冲突失败', 'err');
    }
  } finally {
    busy.value = false;
    busyFile.value = '';
  }
}

async function markResolvedAndStage(file: string): Promise<void> {
  const ws = repoStore.repo?.repoRoot;
  if (!ws || busy.value) return;
  busy.value = true;
  busyFile.value = `mark:${file}`;
  try {
    const res = await apiPost('/api/stage', { workspace: ws, action: 'stage', file });
    if (res.ok) {
      applyRepoState(res.state);
      showToast(`已标记为已解决并暂存：${file}`, 'ok');
      if (showConflictDetail.value) await loadConflictDetails();
    } else {
      showToast(res.error || '暂存失败', 'err');
    }
  } finally {
    busy.value = false;
    busyFile.value = '';
  }
}

async function finishMerge(pushAfter: boolean): Promise<void> {
  const r = repoStore.repo;
  if (!r || busy.value) return;
  busy.value = true;
  busyAction.value = pushAfter ? 'finish-push' : 'finish';
  const targetEnv = conflictTargetEnv.value;
  // 锁定后台静默轮询，防止 commit 完成、push/销毁尚在进行中的中间态把横幅刷没、闪出下方 StatusCard 的「推送并销毁」按钮
  beginMutation();
  if (pushAfter && targetEnv) {
    repoStore.conflictFinishing = true;
    repoStore.conflictFinishMode = 'push';
    notifyConflictFinishStart(targetEnv, `正在暂存并完成 ${targetEnv} 合并提交，随后推送并销毁临时工作树…`);
  }
  try {
    const msg = r.mergeMessage || `Merge branch into ${conflictTargetEnv.value || r.currentBranch}`;
    const res = await apiPost('/api/commit', {
      workspace: r.repoRoot,
      message: msg,
      stageAll: true,
      push: pushAfter,
      canSwitchConversation: Boolean(window.sidecar?.ui?.toggleConversation),
      currentConversationId: window.sidecar?.conversationId || '',
    });
    if (res.ok) {
      showConflictDetail.value = false;
      showAiReport.value = false;
      const canSwitchBackConv = Boolean(
        res.returnConversationId
        && window.sidecar?.ui?.toggleConversation
        && res.returnConversationId !== window.sidecar.conversationId,
      );
      if (canSwitchBackConv) {
        // 即将切回主会话窗口：不在即将关闭的旧工作树会话里重复弹 Toast 或刷新死目录，
        // 交给主会话 MR 面板按 finishEventId 严格只弹 1 次并即时翻绿
        if (targetEnv) notifyConflictFinishDone(targetEnv);
        window.sidecar!.ui!.toggleConversation!(res.returnConversationId);
        return;
      }
      // 留在本窗口时先标记该事件已消费，避免后续 applyRepoState 的 watch 重复弹第 2 条 Toast
      if (res.finishEventId) markConflictFinishEventConsumed(res.finishEventId);
      if (res.state) applyRepoState(res.state);
      showToast(res.message || (pushAfter ? '已完成合并并推送' : '已完成合并提交'), 'ok', 4200);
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
      if (res.state) applyRepoState(res.state);
      showToast(res.error || '完成合并失败', 'err', 4500);
    }
  } finally {
    if (pushAfter && targetEnv) {
      notifyConflictFinishDone(targetEnv);
      repoStore.conflictFinishing = false;
      repoStore.conflictFinishMode = '';
    }
    endMutation();
    busy.value = false;
    busyAction.value = '';
  }
}

async function abortMerge(): Promise<void> {
  const r = repoStore.repo;
  if (!r || busy.value) return;
  const targetEnv = conflictTargetEnv.value;
  const { confirmed } = await openConfirm(
    targetEnv
      ? {
          title: '中止并销毁解冲突工作树',
          message: `将中止本次 ${targetEnv} 合并、删除临时解冲突工作树及临时分支，并自动切回原工作区 / MR 面板。是否继续？`,
          confirmText: '确认中止并销毁',
          danger: true,
        }
      : {
          title: '中止合并',
          message: '将执行 git merge --abort，恢复合并前状态并丢弃本次合并解冲突改动。是否继续？',
          confirmText: '确认中止合并',
          danger: true,
        },
  );
  if (!confirmed) return;
  busy.value = true;
  busyAction.value = 'abort';
  beginMutation();
  if (targetEnv) {
    repoStore.conflictFinishing = true;
    repoStore.conflictFinishMode = 'abort';
  }
  try {
    const res = await apiPost('/api/merge', { workspace: r.repoRoot, action: 'abort' });
    if (res.ok) {
      showConflictDetail.value = false;
      showAiReport.value = false;
      const canSwitchBackConv = Boolean(
        res.returnConversationId
        && window.sidecar?.ui?.toggleConversation
        && res.returnConversationId !== window.sidecar.conversationId,
      );
      if (canSwitchBackConv) {
        if (targetEnv) notifyConflictFinishDone(targetEnv);
        window.sidecar!.ui!.toggleConversation!(res.returnConversationId);
        return;
      }
      if (res.finishEventId) markConflictFinishEventConsumed(res.finishEventId);
      if (res.state) applyRepoState(res.state);
      showToast(res.message || '已中止合并', 'ok');
      const nextWs = res.switchedTo || res.mainRepoRoot;
      if (nextWs && !samePath(nextWs, repoStore.activeWorkspace)) {
        await switchWorkspace(nextWs, true);
      }
    } else {
      showToast(res.error || '中止合并失败', 'err');
    }
  } finally {
    if (targetEnv) {
      repoStore.conflictFinishing = false;
      repoStore.conflictFinishMode = '';
    }
    endMutation();
    busy.value = false;
    busyAction.value = '';
  }
}

async function stageAllResolved(): Promise<void> {
  const ws = repoStore.repo?.repoRoot;
  if (!ws || busy.value) return;
  busy.value = true;
  busyAction.value = 'stage-all';
  try {
    const res = await apiPost('/api/stage', { workspace: ws, action: 'stage-all', files: [] });
    if (res.ok) {
      applyRepoState(res.state);
      showToast('已将解决结果全部加入暂存区', 'ok');
    } else {
      showToast(res.error || '暂存失败', 'err');
    }
  } finally {
    busy.value = false;
    busyAction.value = '';
  }
}

async function restoreConflicts(): Promise<void> {
  const ws = repoStore.repo?.repoRoot;
  if (!ws || busy.value) return;
  busy.value = true;
  busyAction.value = 'restore';
  try {
    const files = (aiReport.value?.resolvedFiles || []).map((r: any) => r.file).filter(Boolean);
    const res = await apiPost('/api/restore-conflicts', {
      workspace: ws,
      files: files.length ? files : undefined,
    });
    if (res.ok) {
      showAiReport.value = false;
      await loadState(false);
      showConflictDetail.value = true;
      await loadConflictDetails();
      showToast(res.message || '已恢复原始冲突标记', 'ok');
    } else {
      showToast(res.error || '恢复冲突失败', 'err');
    }
  } finally {
    busy.value = false;
    busyAction.value = '';
  }
}
</script>

<template>
  <div class="banners-stack">
    <!-- 合并中 / 冲突主横幅（一键推送/中止销毁途中保持可见，防中间态切换闪烁） -->
    <div v-if="isMerging || isFinishingConflict" class="merge-banner" :class="{ 'is-ready': mergeReady && !isFinishingConflict, 'is-ai': resolving?.running || isFinishingConflict }">
      <div class="mb-top">
        <span class="mb-text">
          <span v-if="resolving?.running || isFinishingConflict" class="ai-spinner" aria-hidden="true"></span>
          {{ bannerText }}
        </span>
        <div v-if="!isFinishingConflict" class="mb-actions">
          <button v-if="conflictsCount > 0" class="btn btn-sm" @click="toggleConflictPanel">
            {{ showConflictDetail ? '收起冲突' : '查看冲突' }}
          </button>
          <button
            v-if="conflictsCount > 0 && !resolving?.running"
            class="btn btn-sm btn-primary"
            :disabled="busy"
            @click="startAiResolveConflicts()"
          >
            AI 解决冲突
          </button>
          <button v-if="resolving?.running" class="btn btn-sm btn-danger" @click="cancelAiResolve">
            停止等待
          </button>
          <button v-if="aiReport" class="btn btn-sm" @click="showAiReport = !showAiReport">
            {{ showAiReport ? '收起详情' : '查看解决详情' }}
          </button>
          <button v-if="mergeReady" class="btn btn-sm btn-primary" :class="{ 'is-loading': busyAction === 'finish' }" :disabled="busy" @click="finishMerge(false)">
            {{ busyAction === 'finish' ? '合并提交中…' : (conflictTargetEnv ? '仅完成合并' : '完成合并') }}
          </button>
          <button v-if="mergeReady && !isDetachedNoTarget" class="btn btn-sm btn-green" :class="{ 'is-loading': busyAction === 'finish-push' }" :disabled="busy" @click="finishMerge(true)">
            {{
              busyAction === 'finish-push'
                ? (conflictTargetEnv ? '正在合并推送并销毁…' : '正在合并并推送…')
                : (conflictTargetEnv ? `完成合并推至 ${conflictTargetEnv} 并销毁` : '完成并 Push')
            }}
          </button>
          <button class="btn btn-sm btn-danger" :class="{ 'is-loading': busyAction === 'abort' }" :disabled="busy" @click="abortMerge">
            {{ busyAction === 'abort' ? (conflictTargetEnv ? '中止销毁中…' : '中止中…') : (conflictTargetEnv ? '中止并销毁' : '中止合并') }}
          </button>
        </div>
      </div>

      <!-- AI 模型状态与测活条（一键推送/销毁收尾途中隐藏，保持清爽专注的 loading 提示） -->
      <div v-if="!isFinishingConflict" class="ai-model-bar">
        <span
          class="ai-dot"
          :class="health?.testing ? 'testing' : health ? (health.ok ? 'ok' : 'err') : ''"
        ></span>
        <span>AI 模型:</span>
        <select
          class="select ai-select"
          :value="aiStore.selectedModel"
          :disabled="Boolean(resolving?.running)"
          @change="selectAiModel(($event.target as HTMLSelectElement).value)"
        >
          <option v-if="!aiStore.models.length" value="">未检测到模型</option>
          <option v-for="m in aiStore.models" :key="m.id" :value="m.id">
            {{ m.label || m.shortLabel || m.id }}
          </option>
        </select>
        <button class="btn btn-xs" :class="{ 'is-loading': health?.testing }" :disabled="health?.testing" @click="testSelectedAiModel(false)">
          测试可用性
        </button>
        <button class="btn btn-xs" @click="repoStore.showAiSettings = true">⚙ 配置</button>
        <span class="ai-status" :class="health ? (health.ok ? 'ok' : 'err') : ''">
          <template v-if="health?.testing">检测中…</template>
          <template v-else-if="health?.ok">可用 ({{ health.latencyMs }}ms)</template>
          <template v-else-if="health">不可用</template>
          <template v-else>未测试</template>
        </span>
      </div>
    </div>

    <!-- 冲突文件详情预览面板 -->
    <div v-if="isMerging && showConflictDetail" class="conflict-panel">
      <div class="cp-head">
        <strong>冲突文件详情 ({{ conflictItems.length }})</strong>
        <div class="mb-actions">
          <button class="btn btn-sm" :class="{ 'is-loading': conflictDetailLoading }" :disabled="conflictDetailLoading" @click="loadConflictDetails">刷新</button>
        </div>
      </div>
      <div v-if="conflictDetailLoading" class="empty-tip">加载冲突块...</div>
      <div v-else-if="!conflictItems.length" class="empty-tip">暂无冲突文件</div>
      <div v-else class="cp-list">
        <div v-for="item in conflictItems" :key="item.file" class="cp-item">
          <div class="cp-item-top">
            <span
              class="cp-file is-clickable"
              :data-tip="`点击在编辑器中打开 ${item.file}`"
              @click="openFileInIdeOrPane(item.file, { conflict: true })"
            >{{ item.file }}</span>
            <span v-if="item.hunkCount || item.blocksCount" class="badge badge-red">
              {{ item.hunkCount || item.blocksCount }} 处冲突
            </span>
          </div>
          <div v-if="item.hunks?.length" class="cp-hunks">
            <div v-for="(h, hi) in item.hunks" :key="hi" class="conflict-hunk">
              <div class="conflict-hunk-meta">
                冲突 #{{ hi + 1 }}<template v-if="h.startLine"> · 第 {{ h.startLine }}-{{ h.endLine }} 行</template>
              </div>
              <pre class="conflict-side conflict-ours">{{ formatOursBlock(h) }}</pre>
              <pre class="conflict-side conflict-theirs">{{ formatTheirsBlock(h) }}</pre>
            </div>
          </div>
          <div v-else class="conflict-hunk">
            <div class="conflict-hunk-meta">未检测到文本冲突标记（可能是删除/新增树冲突），请点击文件名查看</div>
          </div>
          <div class="mb-actions">
            <button class="btn btn-xs" :class="{ 'is-loading': busyFile === `ours:${item.file}` }" :disabled="busy || Boolean(resolving?.running)" data-tip="使用“我的”版本解决（保留当前分支的更改）" @click="resolveOne(item.file, 'ours')">用我的</button>
            <button class="btn btn-xs" :class="{ 'is-loading': busyFile === `theirs:${item.file}` }" :disabled="busy || Boolean(resolving?.running)" data-tip="使用“他们的”版本解决（接受传入的更改）" @click="resolveOne(item.file, 'theirs')">用他们的</button>
            <button class="btn btn-xs" :class="{ 'is-loading': busyFile === `mark:${item.file}` }" :disabled="busy || Boolean(resolving?.running)" data-tip="标记为已解决并暂存" @click="markResolvedAndStage(item.file)">标记已解决</button>
            <button class="btn btn-xs btn-purple" :disabled="busy || Boolean(resolving?.running)" data-tip="仅使用 AI 解决此文件冲突" @click="startAiResolveConflicts([item.file])">AI 解决</button>
            <button class="btn btn-xs" :disabled="busy" data-tip="打开大窗口双栏对比" @click="openFileCompare({ file: item.file, conflict: true })">对比</button>
            <button class="btn btn-xs" :disabled="busy" data-tip="在 IDE 中打开文件并定位到冲突位置" @click="openFileInIdeOrPane(item.file, { conflict: true })">打开</button>
          </div>
        </div>
      </div>
    </div>

    <!-- AI 解决结果详情面板 -->
    <div v-if="aiReport && showAiReport" class="conflict-panel is-report">
      <div class="cp-head">
        <strong>AI 解决详情（{{ aiReport.resolvedFiles.length }} 个文件{{ aiReport.shortName ? ` · ${aiReport.shortName}` : '' }}）</strong>
        <div class="mb-actions">
          <button v-if="pendingStageCount > 0" class="btn btn-sm btn-primary" :class="{ 'is-loading': busyAction === 'stage-all' }" :disabled="busy" data-tip="确认无误后将已解决的文件放入暂存区" @click="stageAllResolved">确认暂存全部</button>
          <button class="btn btn-sm btn-danger" :class="{ 'is-loading': busyAction === 'restore' }" :disabled="busy" data-tip="不满意时一键恢复原始冲突标记，方便换模型重解或手动选择" @click="restoreConflicts">恢复冲突重解</button>
          <button class="btn btn-sm" @click="showAiReport = false">收起</button>
        </div>
      </div>
      <div class="cp-list">
        <div v-for="r in aiReport.resolvedFiles" :key="r.file" class="cp-item">
          <div class="cp-item-top">
            <span
              class="cp-file is-clickable"
              :data-tip="`点击在编辑器中打开 ${r.file}`"
              @click="openFileInIdeOrPane(r.file)"
            >{{ r.file }}</span>
            <span v-if="r.error" class="badge badge-red">失败</span>
            <span v-else class="badge badge-green">
              {{ (r.resolvedBlocks || r.blocks?.length) ? `已解决 ${r.resolvedBlocks || r.blocks?.length} 处` : '已解决' }}
            </span>
          </div>
          <div class="ai-report-summary" :class="{ 'is-err': Boolean(r.error) }">
            {{ r.error ? r.error : `策略：${r.summary || '已完成自动合并'}` }}
          </div>
          <div v-if="r.blocks?.length" class="cp-hunks">
            <div v-for="(b, bi) in r.blocks" :key="b.id || bi" class="conflict-hunk">
              <div class="conflict-hunk-meta">
                冲突 #{{ b.id || bi + 1 }}<template v-if="b.startLine"> · 原第 {{ b.startLine }}–{{ b.endLine }} 行</template> → 解决结果
              </div>
              <pre class="ai-report-code">{{ b.resolved || '（空 / 已删除该冲突块）' }}</pre>
              <details v-if="b.rawBlock" class="ai-report-orig">
                <summary>对照原冲突标记 (&lt;&lt;&lt;&lt;&lt;&lt;&lt; / ======= / &gt;&gt;&gt;&gt;&gt;&gt;&gt;)</summary>
                <div class="ai-report-orig-code">
                  <div
                    v-for="(ln, li) in parseRawConflictLines(b.rawBlock)"
                    :key="li"
                    class="orig-line"
                    :class="ln.cls"
                  >{{ ln.text }}</div>
                </div>
              </details>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 受保护分支 MR 回退横幅 -->
    <div v-if="repoStore.mrFallbackBanner" class="merge-banner is-info">
      <div class="mb-top">
        <span class="mb-text">⚡ {{ repoStore.mrFallbackBanner.text.replace(/^⚡\s*/, '') }}</span>
        <div class="mb-actions">
          <button
            v-if="repoStore.mrFallbackBanner.mrUrl"
            class="btn btn-sm btn-primary"
            @click="openExternalUrl(repoStore.mrFallbackBanner!.mrUrl)"
          >
            {{ repoStore.mrFallbackBanner.mrCreated ? '打开 GitLab 合并 MR' : '打开 GitLab 建 MR' }}
          </button>
          <button class="btn btn-sm" @click="repoStore.mrFallbackBanner = null">关闭</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.banners-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}
.banners-stack:empty {
  display: none;
}
.merge-banner {
  padding: 7px 9px;
  border-radius: var(--gb-radius);
  border: 1px solid rgba(208, 48, 80, 0.42);
  background: rgba(208, 48, 80, 0.12);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}
.merge-banner.is-ready {
  border-color: rgba(24, 160, 88, 0.44);
  background: rgba(24, 160, 88, 0.12);
}
.merge-banner.is-ai,
.merge-banner.is-info {
  border-color: rgba(32, 128, 240, 0.42);
  background: rgba(32, 128, 240, 0.12);
}
.mb-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.mb-text {
  font-weight: 500;
  word-break: break-word;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ai-spinner {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 2px solid rgba(56, 189, 248, 0.35);
  border-top-color: var(--gb-primary);
  display: inline-block;
  flex-shrink: 0;
  animation: gb-ai-spin 0.75s linear infinite;
}
@keyframes gb-ai-spin {
  to { transform: rotate(360deg); }
}
.mb-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.ai-model-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 11.5px;
  padding-top: 5px;
  border-top: 1px dashed var(--gb-border);
}
.ai-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--gb-subtle);
  flex-shrink: 0;
}
.ai-dot.ok { background: #34d399; }
.ai-dot.err { background: #f43f5e; }
.ai-dot.testing { background: #f59e0b; }
.ai-select {
  width: auto;
  max-width: 150px;
  padding: 2px 6px;
  font-size: 11px;
}
.ai-status {
  font-size: 11px;
  color: var(--gb-muted);
}
.ai-status.ok { color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg)); }
.ai-status.err { color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg)); }
.conflict-panel {
  border: 1px solid var(--gb-border);
  border-radius: var(--gb-radius);
  background: var(--gb-card);
  padding: 7px 9px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 420px;
  overflow-y: auto;
}
.conflict-panel.is-report {
  border-color: rgba(34, 197, 94, 0.45);
}
.cp-hunks {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
}
.cp-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cp-item {
  padding: 6px 8px;
  border-radius: 5px;
  border: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-bg) 55%, var(--gb-card));
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.cp-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.cp-file {
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-file.is-clickable {
  cursor: pointer;
}
.cp-file.is-clickable:hover {
  color: var(--gb-primary-text);
  text-decoration: underline;
}
.conflict-hunk {
  padding: 5px 7px;
  border-radius: 4px;
  border: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-bg) 70%, var(--gb-card));
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
  line-height: 1.45;
}
.conflict-hunk-meta {
  font-family: var(--gb-font-sans);
  color: var(--gb-muted);
  margin-bottom: 4px;
  font-size: 10.5px;
}
.conflict-side {
  margin: 0;
  padding: 5px 8px;
  border-radius: 4px;
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 180px;
  overflow: auto;
}
.conflict-ours {
  background: rgba(34, 197, 94, 0.12);
  border-left: 3px solid #22c55e;
  color: color-mix(in srgb, var(--gb-green) 42%, var(--gb-fg));
  margin-bottom: 4px;
}
.conflict-theirs {
  background: rgba(59, 130, 246, 0.12);
  border-left: 3px solid #3b82f6;
  color: color-mix(in srgb, var(--gb-primary) 42%, var(--gb-fg));
}
.ai-report-summary {
  font-size: 11.5px;
  line-height: 1.45;
  color: color-mix(in srgb, var(--gb-green) 60%, var(--gb-fg));
  padding: 4px 8px;
  background: rgba(34, 197, 94, 0.1);
  border-left: 2px solid rgba(34, 197, 94, 0.55);
  border-radius: 4px;
  word-break: break-word;
}
.ai-report-summary.is-err {
  color: color-mix(in srgb, var(--gb-red) 65%, var(--gb-fg));
  background: rgba(239, 68, 68, 0.1);
  border-left-color: rgba(239, 68, 68, 0.55);
}
.ai-report-code {
  margin: 0;
  padding: 6px 8px;
  border-radius: 4px;
  background: rgba(34, 197, 94, 0.11);
  border: 1px solid rgba(34, 197, 94, 0.3);
  border-left: 3px solid #22c55e;
  color: color-mix(in srgb, var(--gb-green) 35%, var(--gb-fg));
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 220px;
  overflow: auto;
}
.ai-report-orig {
  margin-top: 5px;
  font-family: var(--gb-font-sans);
  font-size: 11px;
  color: var(--gb-muted);
}
.ai-report-orig summary {
  cursor: pointer;
  user-select: none;
  color: color-mix(in srgb, var(--gb-red) 62%, var(--gb-fg));
}
.ai-report-orig summary:hover {
  text-decoration: underline;
}
.ai-report-orig-code {
  margin-top: 4px;
  padding: 4px 0;
  border-radius: 4px;
  border: 1px solid rgba(239, 68, 68, 0.28);
  background: rgba(239, 68, 68, 0.05);
  font-family: var(--gb-font-mono);
  font-size: 11px;
  line-height: 1.45;
  max-height: 200px;
  overflow: auto;
}
.orig-line {
  padding: 0 8px;
  white-space: pre-wrap;
  word-break: break-all;
}
.orig-line.is-marker-ours {
  background: rgba(34, 197, 94, 0.2);
  color: color-mix(in srgb, var(--gb-green) 70%, var(--gb-fg));
  font-weight: 600;
}
.orig-line.is-ours {
  background: rgba(34, 197, 94, 0.09);
  border-left: 2px solid #22c55e;
  color: color-mix(in srgb, var(--gb-green) 38%, var(--gb-fg));
}
.orig-line.is-marker-sep {
  background: rgba(239, 68, 68, 0.16);
  color: color-mix(in srgb, var(--gb-red) 72%, var(--gb-fg));
  font-weight: 600;
}
.orig-line.is-theirs {
  background: rgba(59, 130, 246, 0.09);
  border-left: 2px solid #3b82f6;
  color: color-mix(in srgb, var(--gb-primary) 38%, var(--gb-fg));
}
.orig-line.is-marker-theirs {
  background: rgba(59, 130, 246, 0.2);
  color: color-mix(in srgb, var(--gb-primary) 70%, var(--gb-fg));
  font-weight: 600;
}
</style>
