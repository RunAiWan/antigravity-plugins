<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost } from '@/api/client';
import { repoStore, applyRepoState } from '@/stores/repo';
import { showToast } from '@/stores/toast';

const name = ref('');
const nameInputRef = ref<HTMLInputElement | null>(null);
const baseBranch = ref('');
const submitting = ref(false);

const baseOptions = computed(() => {
  const r = repoStore.repo;
  if (!r) return [];
  const opts: Array<{ value: string; label: string }> = [];
  const seen = new Set<string>();
  for (const b of r.localBranches) {
    seen.add(b.name);
    opts.push({ value: b.name, label: `${b.name}${b.isCurrent ? ' (当前)' : ''}` });
  }
  for (const rb of r.remoteBranches.slice(0, 60)) {
    if (seen.has(rb.name)) continue;
    seen.add(rb.name);
    opts.push({ value: rb.name, label: `远程: ${rb.name}` });
  }
  if (baseBranch.value && !seen.has(baseBranch.value)) {
    opts.unshift({ value: baseBranch.value, label: baseBranch.value });
  }
  return opts;
});

const baseWarn = computed(() => {
  const b = String(baseBranch.value || '').replace(/^origin\//, '');
  if (!b || b === 'master' || b === 'main') return '';
  return `⚠️ 当前基线为「${baseBranch.value}」（非 master/main），新分支将包含该分支的现有改动`;
});

watch(
  () => [repoStore.showCreateBranch, repoStore.createBranchPresetBase] as const,
  ([open, preset]) => {
    if (!open) return;
    if (preset) {
      baseBranch.value = preset;
      repoStore.createBranchPresetBase = '';
    } else {
      const r = repoStore.repo;
      baseBranch.value =
        r?.remoteBranches.find((b) => b.name === 'origin/master' || b.name === 'origin/main')?.name
        || r?.localBranches.find((b) => b.name === 'master' || b.name === 'main')?.name
        || r?.currentBranch
        || baseOptions.value[0]?.value
        || '';
    }
    nextTick(() => nameInputRef.value?.focus());
  },
  { immediate: true },
);

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && repoStore.showCreateBranch) {
    e.stopPropagation();
    repoStore.showCreateBranch = false;
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown));
onUnmounted(() => window.removeEventListener('keydown', handleKeydown));

async function submit(checkout: boolean): Promise<void> {
  const r = repoStore.repo;
  if (!r || submitting.value) return;
  const branch = name.value.trim();
  if (!branch) {
    showToast('请输入新分支名称', 'warn');
    return;
  }
  submitting.value = true;
  try {
    const res = await apiPost('/api/create', {
      workspace: r.repoRoot,
      name: branch,
      base: baseBranch.value,
      checkout,
    });
    if (res.ok) {
      name.value = '';
      repoStore.showCreateBranch = false;
      applyRepoState(res.state);
      showToast(res.message || (checkout ? `已新建并切换到 ${branch}` : `已在本地创建分支 ${branch}`), 'ok');
    } else {
      showToast(res.error || '新建分支失败', 'err');
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Transition name="gb-panel">
    <div v-if="repoStore.showCreateBranch" class="panel-box">
    <div class="field-row">
      <label class="field-label">新分支名称（在当前工作区原地创建，不新建工作树目录）</label>
      <input
        ref="nameInputRef"
        v-model="name"
        class="input"
        placeholder="例如：feat/order-rule 或 fix/bug-123"
        @keydown.enter.prevent="submit(true)"
      />
    </div>
    <div class="field-row">
      <label class="field-label">基于分支（基线）</label>
      <select v-model="baseBranch" class="select">
        <option v-for="o in baseOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
      </select>
      <div v-if="baseWarn" class="base-warn">{{ baseWarn }}</div>
    </div>
    <div class="actions-row">
      <button class="btn btn-sm" @click="repoStore.showCreateBranch = false">取消</button>
      <button class="btn btn-sm" :class="{ 'is-loading': submitting }" :disabled="submitting" title="仅在本地创建，保持当前分支不变" @click="submit(false)">
        仅创建
      </button>
      <button class="btn btn-sm btn-primary" :class="{ 'is-loading': submitting }" :disabled="submitting" @click="submit(true)">
        {{ submitting ? '创建中...' : '创建并切换' }}
      </button>
    </div>
    </div>
  </Transition>
</template>

<style scoped>
.base-warn {
  font-size: 11px;
  color: color-mix(in srgb, var(--gb-amber) 76%, var(--gb-fg));
  margin-top: 2px;
}
.actions-row {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
</style>
