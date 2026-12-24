<script setup lang="ts">
import { ref } from 'vue';
import { repoStore } from '@/stores/repo';
import { resolveConflictInWorktree } from '@/stores/mr';

const targetEnv = ref('uat');
const busy = ref(false);

async function submit(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await resolveConflictInWorktree(targetEnv.value);
    repoStore.showWtConflictBox = false;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Transition name="gb-panel">
    <div v-if="repoStore.showWtConflictBox" class="panel-box">
    <div class="field-row">
      <label class="field-label">目标环境分支（将基于最新远端 --detach 隔离检出并自动合并）</label>
      <select v-model="targetEnv" class="select">
        <option value="uat">uat (origin/uat)</option>
        <option value="test">test (origin/test)</option>
        <option value="demo">demo (origin/demo)</option>
        <option value="stage">stage (origin/stage)</option>
        <option value="pre_prod">pre_prod (origin/pre_prod)</option>
      </select>
    </div>
    <div class="actions-row">
      <span class="field-label">源分支：{{ repoStore.repo?.currentBranch || '-' }}</span>
      <div class="right-btns">
        <button class="btn btn-sm" @click="repoStore.showWtConflictBox = false">取消</button>
        <button class="btn btn-sm btn-purple-solid" :class="{ 'is-loading': busy }" :disabled="busy" @click="submit">
          {{ busy ? '拉起中...' : '⚡ 拉起解冲突工作树' }}
        </button>
      </div>
    </div>
    </div>
  </Transition>
</template>

<style scoped>
.actions-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.right-btns {
  display: flex;
  gap: 5px;
}
</style>
