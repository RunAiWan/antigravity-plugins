<template>
  <div class="gb-card" style="display: flex; flex-direction: column; gap: 6px;">
    <div class="gb-banner-head">
      <div style="display: flex; align-items: center; gap: 6px; min-width: 0; cursor: pointer;" @click="store.state.mainCollapsed = !store.state.mainCollapsed">
        <span style="font-size: 11px; color: var(--gb-muted);">{{ store.state.mainCollapsed ? '▸' : '▾' }}</span>
        <span class="gb-dot ok" />
        <strong style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          {{ repo?.currentBranch || '-' }}
        </strong>
      </div>
      <div class="gb-actions-row">
        <n-button
          v-if="repo?.isWorktree && repo?.mainRepoPath"
          size="tiny"
          @click="store.openWorktreeSession(repo.mainRepoPath, '')"
        >
          🏠 回主区
        </n-button>
        <n-button
          size="tiny"
          type="warning"
          secondary
          :disabled="store.state.busy || (repo?.changes?.total || 0) === 0"
          title="一键 Stash 贮藏当前所有改动（含未跟踪文件）"
          @click="store.runSimpleAction('/api/stash', { action: 'push' }, '已一键 Stash 贮藏')"
        >
          Stash
        </n-button>
        <n-button size="tiny" type="primary" @click="store.state.createOpen = !store.state.createOpen">
          + 新建
        </n-button>
      </div>
    </div>

    <div class="gb-actions-row">
      <n-tag v-if="repo?.isWorktree" size="small" type="success" :bordered="true">🌲 工作树</n-tag>
      <n-tag v-if="repo?.headHash" size="small" :bordered="true">{{ repo.headHash }}</n-tag>
      <n-tag v-if="(repo?.changes?.total || 0) > 0" size="small" type="warning" :bordered="true" style="cursor: pointer;" @click="store.switchTab('changes')">
        更改 {{ repo.changes.total }}
      </n-tag>
      <n-tag v-else-if="repo?.ok !== false" size="small" type="success" :bordered="true">工作区干净</n-tag>
      <n-tag v-if="(repo?.stashes?.length || 0) > 0" size="small" :bordered="true" style="cursor: pointer;" @click="store.switchTab('stash')">
        Stash {{ repo.stashes.length }}
      </n-tag>
      <n-tag v-if="(repo?.worktrees?.length || 0) > 1" size="small" type="info" :bordered="true" style="cursor: pointer;" @click="store.switchTab('worktrees')">
        🌲 工作树 {{ repo.worktrees.length }}
      </n-tag>
      <n-tag v-if="repo?.ahead > 0" size="small" type="info" :bordered="true">↑ {{ repo.ahead }}</n-tag>
      <n-tag v-if="repo?.behind > 0" size="small" type="warning" :bordered="true">↓ {{ repo.behind }}</n-tag>
    </div>
  </div>

  <!-- 新建分支面板 -->
  <div v-if="store.state.createOpen" class="gb-card" style="display: flex; flex-direction: column; gap: 7px;">
    <n-input v-model:value="newBranchName" size="small" placeholder="新分支名称，例如：feat/order-rule" clearable />
    <n-select v-model:value="baseBranch" size="small" :options="baseOptions" placeholder="选择基线分支" filterable />
    <div class="gb-banner-head">
      <span style="font-size: 11px; color: var(--gb-muted);">基于 {{ baseBranch || '当前分支' }} 创建并切换</span>
      <div class="gb-actions-row">
        <n-button size="small" @click="store.state.createOpen = false">取消</n-button>
        <n-button size="small" type="primary" :loading="store.state.busy" @click="createBranch">创建并切换</n-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { NButton, NSelect, NTag, NInput } from 'naive-ui';

const props = defineProps({
  store: { type: Object, required: true },
});

const repo = computed(() => props.store.state.repo);
const newBranchName = ref('');
const baseBranch = ref('');

const baseOptions = computed(() => {
  const r = repo.value;
  if (!r) return [];
  const opts = [];
  for (const b of r.localBranches || []) opts.push({ label: b.name, value: b.name });
  for (const b of r.remoteBranches || []) opts.push({ label: b.full, value: b.full });
  return opts;
});

watch(
  () => props.store.state.createOpen,
  (open) => {
    if (open && repo.value) {
      baseBranch.value = repo.value.currentBranch || baseOptions.value[0]?.value || '';
    }
  }
);

async function createBranch() {
  const name = newBranchName.value.trim();
  if (!name) {
    props.store.notify.err('请输入新分支名称');
    return;
  }
  const res = await props.store.runSimpleAction('/api/create', { name, base: baseBranch.value, checkout: true }, `已创建并切换到 ${name}`);
  if (res?.ok) {
    newBranchName.value = '';
    props.store.state.createOpen = false;
  }
}
</script>
