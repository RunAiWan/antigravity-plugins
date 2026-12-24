<script setup lang="ts">
import { computed, ref } from 'vue';
import type { StashItem } from '@shared/types';
import { apiPost } from '@/api/client';
import { repoStore, syncStateAfterAction, setPendingAction, clearPendingAction, isPendingAction } from '@/stores/repo';
import { showToast } from '@/stores/toast';

const props = defineProps<{
  repoData?: any;
  workspace?: string;
  isSubmodule?: boolean;
}>();

const busyRef = ref('');
const busyAction = ref<'push' | 'apply' | 'pop' | 'drop' | ''>('');

const activeRepo = computed(() => props.repoData ?? repoStore.repo);
const activeWorkspace = computed(() => props.workspace || activeRepo.value?.repoRoot || activeRepo.value?.path || '');
const stashes = computed(() => activeRepo.value?.stashes || []);
const totalChanges = computed(() => activeRepo.value?.changes?.total || 0);
const pendingKey = (refName: string) => (props.isSubmodule ? `${activeWorkspace.value}:${refName}` : refName);

async function pushStash(): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || totalChanges.value === 0 || busyRef.value) return;
  busyRef.value = '__push__';
  busyAction.value = 'push';
  try {
    const res = await apiPost('/api/stash', {
      workspace: ws,
      action: 'push',
    });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || '已贮藏当前全部改动', 'ok');
    } else {
      showToast(res.error || '贮藏失败', 'err');
    }
  } finally {
    busyRef.value = '';
    busyAction.value = '';
  }
}

async function runStashAction(item: StashItem, action: 'apply' | 'pop' | 'drop'): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || busyRef.value) return;
  busyRef.value = item.ref;
  busyAction.value = action;
  try {
    const res = await apiPost('/api/stash', {
      workspace: ws,
      action,
      ref: item.ref,
    });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || `Stash ${action} 成功`, 'ok');
    } else {
      showToast(res.error || 'Stash 操作失败', 'err');
    }
  } finally {
    clearPendingAction();
    busyRef.value = '';
    busyAction.value = '';
  }
}
</script>

<template>
  <div class="list-wrap">
    <div class="stash-head">
      <span class="field-label">Stash 贮藏列表 ({{ stashes.length }})</span>
      <span
        class="tip-inline"
        :data-tip="totalChanges === 0 ? '当前工作区干净，暂无可贮藏的改动' : '将当前工作区所有未提交改动（含未跟踪文件）暂存到贮藏列表 (git stash push -u)'"
      >
        <button
          class="btn btn-sm btn-amber"
          :class="{ 'is-loading': busyRef === '__push__' && busyAction === 'push' }"
          :disabled="totalChanges === 0 || Boolean(busyRef)"
          @click="pushStash"
        >
          + 贮藏当前改动
        </button>
      </span>
    </div>
    <div v-if="!stashes.length" class="empty-tip">暂无 Stash 贮藏记录</div>
    <div v-for="s in stashes" :key="s.ref" class="stash-item">
      <div class="st-main">
        <div class="st-msg" :data-tip="`${s.ref} · ${s.message}`" data-tip-overflow>{{ s.ref }} · {{ s.message }}</div>
        <div class="st-sub">{{ s.relTime }}</div>
      </div>
      <div class="st-actions">
        <template v-if="isPendingAction('stash-drop', pendingKey(s.ref))">
          <button
            class="btn btn-sm btn-danger"
            :class="{ 'is-loading': busyRef === s.ref && busyAction === 'drop' }"
            :disabled="busyRef === s.ref"
            data-tip="确认永久丢弃该条贮藏记录，删除后无法恢复"
            @click="runStashAction(s, 'drop')"
          >
            确认丢弃
          </button>
          <button class="btn btn-sm" :disabled="busyRef === s.ref" @click="clearPendingAction">取消</button>
        </template>
        <template v-else>
          <button
            class="btn btn-sm btn-primary"
            :class="{ 'is-loading': busyRef === s.ref && busyAction === 'pop' }"
            :disabled="busyRef === s.ref"
            data-tip="恢复此条贮藏改动到工作区，并从贮藏列表中移除 (git stash pop)"
            @click="runStashAction(s, 'pop')"
          >
            Pop
          </button>
          <button
            class="btn btn-sm"
            :class="{ 'is-loading': busyRef === s.ref && busyAction === 'apply' }"
            :disabled="busyRef === s.ref"
            data-tip="恢复此条贮藏改动到工作区，同时保留该条贮藏记录 (git stash apply)"
            @click="runStashAction(s, 'apply')"
          >
            应用
          </button>
          <button
            class="btn btn-sm btn-danger"
            :disabled="busyRef === s.ref"
            data-tip="丢弃此条贮藏记录 (git stash drop)"
            @click="setPendingAction('stash-drop', pendingKey(s.ref))"
          >
            删
          </button>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.list-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.stash-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.stash-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--gb-radius-sm);
  border: 1px solid var(--gb-border);
  background: var(--gb-card);
}
.st-main {
  flex: 1 1 0;
  min-width: 0;
}
.st-msg {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.st-sub {
  font-size: 11px;
  color: var(--gb-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 2px;
}
.st-actions {
  display: flex;
  gap: 3px;
  flex-shrink: 0;
}
</style>
