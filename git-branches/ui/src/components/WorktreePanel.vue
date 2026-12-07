<template>
  <!-- 新建工作树表单 -->
  <div v-if="store.state.wtFormOpen && store.state.tab === 'worktrees'" class="gb-card" style="display: flex; flex-direction: column; gap: 7px;">
    <n-button-group size="small" style="display: grid; grid-template-columns: repeat(3, 1fr);">
      <n-button :type="wtMode === 'new-branch' ? 'primary' : 'default'" @click="wtMode = 'new-branch'">✨ 新建分支</n-button>
      <n-button :type="wtMode === 'existing' ? 'primary' : 'default'" @click="wtMode = 'existing'">📂 已有分支</n-button>
      <n-button :type="wtMode === 'detach' ? 'primary' : 'default'" @click="wtMode = 'detach'">🔍 临时游离</n-button>
    </n-button-group>

    <n-input v-if="wtMode === 'new-branch'" v-model:value="newBranch" size="small" placeholder="新分支名称，例如：feat/xxx 或 fix/bug-123" clearable />
    <n-select v-model:value="baseBranch" size="small" :options="baseOptions" filterable placeholder="选择基线/目标分支" />
    <n-input v-model:value="dirName" size="small" placeholder="目录名称（留空自动按分支名生成）" clearable />

    <n-space :size="10" wrap>
      <n-checkbox v-model:checked="linkDeps">共享主仓库 node_modules</n-checkbox>
      <n-checkbox v-model:checked="openSession">创建后自动切入会话</n-checkbox>
      <n-checkbox v-if="(store.state.repo?.changes?.total || 0) > 0" v-model:checked="carryChanges">带走当前未提交改动</n-checkbox>
    </n-space>

    <div class="gb-banner-head">
      <span style="font-size: 11px; color: var(--gb-muted);">{{ modeHint }}</span>
      <div class="gb-actions-row">
        <n-button size="small" @click="store.state.wtFormOpen = false">取消</n-button>
        <n-button size="small" type="primary" :loading="store.state.busy" @click="createWorktree">一键创建</n-button>
      </div>
    </div>
  </div>

  <!-- MR 解冲突工作树表单 -->
  <div v-if="store.state.wtConflictOpen && store.state.tab === 'worktrees'" class="gb-card" style="display: flex; flex-direction: column; gap: 7px;">
    <div style="font-size: 11.5px; color: var(--gb-muted);">目标环境分支（基于最新远端 --detach 隔离检出并自动合并）</div>
    <n-select v-model:value="conflictEnv" size="small" :options="envOptions" />
    <div class="gb-banner-head">
      <span style="font-size: 11px; color: var(--gb-muted);">源分支：{{ store.state.repo?.currentBranch || '-' }}</span>
      <div class="gb-actions-row">
        <n-button size="small" @click="store.state.wtConflictOpen = false">取消</n-button>
        <n-button size="small" type="primary" :loading="store.state.busy" @click="resolveInWorktree">⚡ 拉起解冲突工作树</n-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { NButton, NButtonGroup, NCheckbox, NInput, NSelect, NSpace } from 'naive-ui';
import { apiPost } from '../composables/useApi.js';
import { markPendingTab } from '../composables/useGitStore.js';

const props = defineProps({
  store: { type: Object, required: true },
});

const wtMode = ref('new-branch');
const newBranch = ref('');
const baseBranch = ref('');
const dirName = ref('');
const linkDeps = ref(true);
const openSession = ref(true);
const carryChanges = ref(false);
const conflictEnv = ref('uat');

const envOptions = ['uat', 'test', 'demo', 'stage', 'pre_prod'].map((e) => ({
  label: `${e} (origin/${e})`,
  value: e,
}));

const modeHint = computed(() => {
  if (wtMode.value === 'new-branch') return '适合并行开发新需求';
  if (wtMode.value === 'existing') return '检出已有分支（环境分支自动 --detach）';
  return '临时游离检查代码，不污染本地分支';
});

const baseOptions = computed(() => {
  const r = props.store.state.repo;
  if (!r) return [];
  const opts = [];
  for (const b of r.remoteBranches || []) opts.push({ label: b.full, value: b.full });
  for (const b of r.localBranches || []) opts.push({ label: b.name, value: b.name });
  return opts;
});

watch(
  () => props.store.state.wtFormOpen,
  (open) => {
    if (open) {
      const masterOpt = baseOptions.value.find((o) => o.value === 'origin/master' || o.value === 'origin/main' || o.value === 'master' || o.value === 'main');
      baseBranch.value = masterOpt?.value || baseOptions.value[0]?.value || '';
    }
  }
);

watch(
  () => props.store.state.mrConflictEnvs,
  (envs) => {
    if (Array.isArray(envs) && envs.length) conflictEnv.value = envs[0];
  }
);

async function createWorktree() {
  if (wtMode.value === 'new-branch' && !newBranch.value.trim()) {
    props.store.notify.err('请输入新分支名称');
    return;
  }
  const res = await apiPost('/api/worktree/create', {
    workspace: props.store.state.activeWorkspace,
    mode: wtMode.value,
    newBranch: newBranch.value.trim(),
    baseBranch: baseBranch.value,
    dirName: dirName.value.trim(),
    linkDeps: linkDeps.value,
    openSession: openSession.value,
    carryChanges: carryChanges.value,
  });
  if (res?.ok) {
    props.store.notify.ok(res.message || '工作树创建成功');
    props.store.state.wtFormOpen = false;
    newBranch.value = '';
    dirName.value = '';
    if (openSession.value) markPendingTab('worktrees');
    await props.store.loadState(false);
  } else {
    props.store.notify.err(res?.error || '创建工作树失败');
  }
}

async function resolveInWorktree() {
  const res = await apiPost('/api/worktree/conflict-resolve', {
    workspace: props.store.state.activeWorkspace,
    envBranch: conflictEnv.value,
    sourceBranch: props.store.state.repo?.currentBranch || '',
  });
  if (res?.ok) {
    props.store.notify.ok(res.message || '已拉起解冲突工作树');
    props.store.state.wtConflictOpen = false;
    await props.store.loadState(false);
  } else {
    props.store.notify.err(res?.error || '拉起解冲突工作树失败');
  }
}
</script>
