<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost } from '@/api/client';
import { repoStore, applyRepoState, openWorktreeSession, openZentaoPicker, markPendingTab, beginMutation, endMutation } from '@/stores/repo';
import { showToast } from '@/stores/toast';

function isPlanEligible(task: any): boolean {
  if (!task) return false;
  const type = String(task.itemType || task.type || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
  const status = String(task.status || '').trim().toLowerCase();
  const rawState = String(task.rawState || '').trim().toLowerCase();
  if (type === 'bug') {
    if (['retest', 'closed', 'resolved'].includes(rawState)) return false;
    return status === 'active';
  }
  if (['closed', 'done', 'resolved', 'cancelled', 'completed', 'released', 'testing', 'in_test', 'retest'].includes(rawState)) return false;
  return status === 'wait' || status === 'doing' || status === 'pause';
}

const mode = ref<'new-branch' | 'existing' | 'detach'>('new-branch');
const branchName = ref('');
const baseBranch = ref('');
const dirName = ref('');
const linkDeps = ref(true);
const openSession = ref(true);
const carryChanges = ref(false);
const triggerTaskPlan = ref(false);
const selectedTask = ref<any>(null);
const creating = ref(false);

const availableExisting = computed(() => {
  const r = repoStore.repo;
  if (!r) return [];
  return r.localBranches.filter((b) => !b.isCurrent && !b.worktreePath);
});

const baseOptions = computed(() => {
  const r = repoStore.repo;
  if (!r) return [];
  if (mode.value === 'existing') {
    const list = availableExisting.value.map((b) => ({ value: b.name, label: b.name }));
    const seen = new Set(list.map((o) => o.value));
    for (const rb of r.remoteBranches.slice(0, 60)) {
      if (seen.has(rb.name)) continue;
      seen.add(rb.name);
      list.push({ value: rb.name, label: `远程: ${rb.name}` });
    }
    if (baseBranch.value && !seen.has(baseBranch.value)) {
      list.unshift({ value: baseBranch.value, label: baseBranch.value });
    }
    return list;
  }
  const seen = new Set<string>();
  const list: Array<{ value: string; label: string }> = [];
  for (const b of r.localBranches) {
    seen.add(b.name);
    list.push({ value: b.name, label: `${b.name}${b.isCurrent ? ' (当前)' : ''}` });
  }
  for (const b of r.remoteBranches.slice(0, 60)) {
    if (seen.has(b.name)) continue;
    seen.add(b.name);
    list.push({ value: b.name, label: `远程: ${b.name}` });
  }
  if (baseBranch.value && !seen.has(baseBranch.value)) {
    list.unshift({ value: baseBranch.value, label: baseBranch.value });
  }
  return list;
});

const baseWarn = computed(() => {
  if (mode.value === 'existing') {
    const b = String(baseBranch.value || '');
    if (/^(?:origin\/)?(?:master|main|uat|test|demo|stage|pre_prod)$/.test(b) && b.startsWith('origin/')) {
      return `⚠️ 远程受保护/环境分支「${b}」将以游离模式 (--detach) 创建工作树`;
    }
    return '';
  }
  if (mode.value !== 'new-branch') return '';
  const b = String(baseBranch.value || '').replace(/^origin\//, '');
  if (!b || b === 'master' || b === 'main') return '';
  return `⚠️ 基线「${baseBranch.value}」非 master/main，新工作树分支将携带其未合入提交`;
});

const pathPreview = computed(() => {
  const mainRoot = repoStore.repo?.mainRepoRoot || repoStore.repo?.repoRoot || '';
  if (!mainRoot) return '-';
  const slug = ((dirName.value.trim() || branchName.value.trim() || baseBranch.value || 'wt')
    .replace(/^origin\//, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)) || 'wt';
  const norm = mainRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  const parent = idx > 0 ? norm.slice(0, idx) : '';
  const repoBase = idx > 0 ? norm.slice(idx + 1) : norm;
  return `${parent}/${repoBase}-worktrees/${slug}`;
});

const hasCurrentChanges = computed(() => (repoStore.repo?.changes?.total || 0) > 0);
const canTriggerPlan = computed(() =>
  Boolean(mode.value !== 'detach' && selectedTask.value && openSession.value && isPlanEligible(selectedTask.value)),
);

function pickDefaultBase(): string {
  const r = repoStore.repo;
  if (!r) return '';
  return (
    r.remoteBranches.find((b) => b.name === 'origin/master' || b.name === 'origin/main')?.name
    || r.localBranches.find((b) => b.name === 'master' || b.name === 'main')?.name
    || r.currentBranch
    || baseOptions.value[0]?.value
    || ''
  );
}

watch(
  () => [repoStore.showCreateWorktree, repoStore.createWorktreePreset] as const,
  ([open, preset]) => {
    if (!open) return;
    if (preset) {
      mode.value = preset.mode;
      baseBranch.value = preset.base;
      repoStore.createWorktreePreset = null;
      return;
    }
    if (mode.value === 'existing') {
      baseBranch.value = availableExisting.value[0]?.name || baseOptions.value[0]?.value || '';
    } else {
      baseBranch.value = pickDefaultBase();
    }
  },
  { immediate: true },
);

watch(mode, (nextMode, prevMode) => {
  if (!repoStore.showCreateWorktree || nextMode === prevMode) return;
  if (repoStore.createWorktreePreset) return;
  if (nextMode === 'existing') {
    if (!availableExisting.value.some((b) => b.name === baseBranch.value)) {
      baseBranch.value = availableExisting.value[0]?.name || baseOptions.value[0]?.value || '';
    }
  } else if (!baseBranch.value) {
    baseBranch.value = pickDefaultBase();
  }
});

watch(baseBranch, (b) => {
  if (mode.value !== 'existing' || !b) return;
  const bound = repoStore.repo?.zentaoBindings?.[b];
  if (bound && !selectedTask.value) {
    selectedTask.value = bound;
  }
});

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && repoStore.showCreateWorktree) {
    e.stopPropagation();
    repoStore.showCreateWorktree = false;
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown));
onUnmounted(() => window.removeEventListener('keydown', handleKeydown));

function pickTask(ev: MouseEvent): void {
  openZentaoPicker({
    anchorEl: ev.currentTarget as HTMLElement,
    branch: '',
    onSelect: (item: any) => {
      selectedTask.value = item;
    },
  });
}

function clearForm(): void {
  branchName.value = '';
  dirName.value = '';
  selectedTask.value = null;
  carryChanges.value = false;
  triggerTaskPlan.value = false;
}

async function submit(): Promise<void> {
  const r = repoStore.repo;
  if (!r || creating.value) return;
  if (mode.value === 'new-branch' && !branchName.value.trim()) {
    showToast('请输入新分支名称', 'warn');
    return;
  }
  if (!baseBranch.value) {
    showToast('请选择基线分支', 'warn');
    return;
  }
  creating.value = true;
  beginMutation();
  try {
    const res = await apiPost('/api/worktree/create', {
      workspace: r.repoRoot,
      mode: mode.value,
      newBranch: mode.value === 'new-branch' ? branchName.value.trim() : '',
      base: baseBranch.value,
      dirName: dirName.value.trim(),
      fetchFirst: true,
      linkDeps: linkDeps.value,
      openSession: openSession.value,
      carryChanges: hasCurrentChanges.value && carryChanges.value,
      triggerTaskPlan: Boolean(canTriggerPlan.value && triggerTaskPlan.value),
      zentaoItem: selectedTask.value || undefined,
    });
    if (res.ok) {
      clearForm();
      repoStore.showCreateWorktree = false;
      applyRepoState(res.state);
      showToast(res.message || '工作树创建成功', 'ok', 4000);
      if (openSession.value && res.conversationId && window.sidecar?.ui?.toggleConversation) {
        // 对齐旧版：切会话前先标记待回「工作树」Tab（localStorage 跨 iframe 重建存活），
        // 避免宿主重建面板后落在默认 Tab 引发整壳重新加载观感
        markPendingTab('worktrees');
        window.sidecar.ui.toggleConversation(res.conversationId);
      } else if (openSession.value && res.worktreePath) {
        await openWorktreeSession(res.worktreePath, res.branch || '', false, triggerTaskPlan.value && !res.conversationId);
      }
    } else {
      showToast(res.error || '创建工作树失败', 'err', 4500);
    }
  } finally {
    endMutation();
    creating.value = false;
  }
}
</script>

<template>
  <Transition name="gb-panel">
    <div v-if="repoStore.showCreateWorktree" class="panel-box">
    <div class="wt-modes">
      <button type="button" class="wt-mode-btn" :class="{ active: mode === 'new-branch' }" @click="mode = 'new-branch'">
        ✨ 新建分支
      </button>
      <button type="button" class="wt-mode-btn" :class="{ active: mode === 'existing' }" @click="mode = 'existing'">
        📂 已有分支
      </button>
      <button type="button" class="wt-mode-btn" :class="{ active: mode === 'detach' }" @click="mode = 'detach'">
        🔍 临时游离
      </button>
    </div>

    <div v-if="mode === 'new-branch'" class="field-row">
      <label class="field-label">新分支名称</label>
      <input
        v-model="branchName"
        class="input"
        placeholder="例如：feat/xxx 或 fix/bug-123"
        @keydown.enter.prevent="submit"
      />
    </div>

    <div class="field-row">
      <label class="field-label">
        {{ mode === 'existing' ? '选择已有本地分支' : mode === 'detach' ? '基于引用（游离检出）' : '基于分支（基线）' }}
      </label>
      <select v-model="baseBranch" class="select">
        <option v-for="o in baseOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
      </select>
      <div v-if="baseWarn" class="base-warn">{{ baseWarn }}</div>
    </div>

    <!-- 关联研发任务（可选） -->
    <div v-if="repoStore.repo?.zentaoAvailable && mode !== 'detach'" class="field-row">
      <label class="field-label">关联研发任务（可选）</label>
      <div class="task-pick-row">
        <button type="button" class="btn btn-sm task-pick-btn" @click="pickTask($event)">
          <span class="tp-text">
            {{ selectedTask ? `#${selectedTask.displayId || selectedTask.id} ${selectedTask.title}` : '选择要绑定的研发任务（留空不绑定）' }}
          </span>
          <span>▾</span>
        </button>
        <button v-if="selectedTask" type="button" class="btn btn-xs" @click="selectedTask = null">×</button>
      </div>
    </div>

    <div class="field-row">
      <label class="field-label">目录名称（留空自动按分支名生成）</label>
      <input v-model="dirName" class="input" placeholder="留空自动生成" />
      <div class="path-preview" :title="pathPreview">路径预览：{{ pathPreview }}</div>
    </div>

    <div class="opts-row">
      <label class="checkbox-label">
        <input v-model="linkDeps" type="checkbox" /> 克隆主仓库 node_modules
      </label>
      <label class="checkbox-label">
        <input v-model="openSession" type="checkbox" /> 创建后自动切入会话
      </label>
      <label v-if="canTriggerPlan" class="checkbox-label">
        <input v-model="triggerTaskPlan" type="checkbox" /> 立即触发任务计划
      </label>
      <label v-if="hasCurrentChanges" class="checkbox-label">
        <input v-model="carryChanges" type="checkbox" /> 带走当前未提交改动 ({{ repoStore.repo?.changes.total }})
      </label>
    </div>

    <div class="actions-row">
      <span class="field-label">
        {{ mode === 'new-branch' ? '适合并行开发新需求' : mode === 'existing' ? '把已有分支独立拉出工作树' : '临时查看/测试某分支代码' }}
      </span>
      <div class="right-btns">
        <button v-if="branchName || dirName || selectedTask" class="btn btn-sm" @click="clearForm">清空</button>
        <button class="btn btn-sm" @click="repoStore.showCreateWorktree = false">取消</button>
        <button class="btn btn-sm btn-primary" :class="{ 'is-loading': creating }" :disabled="creating" @click="submit">
          {{ creating ? '创建中...' : '一键创建' }}
        </button>
      </div>
    </div>
    </div>
  </Transition>
</template>

<style scoped>
.wt-modes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.wt-mode-btn {
  padding: 5px 6px;
  border-radius: 5px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-muted);
  font-size: 11.5px;
  cursor: pointer;
}
.wt-mode-btn.active {
  background: color-mix(in srgb, var(--gb-primary) 16%, var(--gb-bg));
  border-color: var(--gb-primary);
  color: var(--gb-primary-text);
  font-weight: 600;
}
.base-warn {
  font-size: 11px;
  color: #fbbf24;
  margin-top: 2px;
}
.task-pick-row {
  display: flex;
  gap: 5px;
  align-items: center;
}
.task-pick-btn {
  flex: 1;
  min-width: 0;
  justify-content: space-between;
}
.tp-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.path-preview {
  font-family: var(--gb-font-mono);
  font-size: 10.5px;
  color: var(--gb-subtle);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.opts-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.actions-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.right-btns {
  display: flex;
  gap: 5px;
}
</style>
