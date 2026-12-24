<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { CommitItem } from '@shared/types';
import { apiGet, apiPost, copyToClipboard } from '@/api/client';
import { repoStore, syncStateAfterAction, setTab, openFileInIdeOrPane, setPendingAction, clearPendingAction, isPendingAction } from '@/stores/repo';
import { openFileCompare } from '@/stores/compare';
import { showToast } from '@/stores/toast';
import ChevronIcon from '@/components/common/ChevronIcon.vue';

const props = defineProps<{
  repoData?: any;
  workspace?: string;
  searchQuery?: string;
  isSubmodule?: boolean;
}>();

const emit = defineEmits<{
  (e: 'switch-to-changes'): void;
}>();

interface CommitDetail {
  loading: boolean;
  files: Array<{ status: string; file: string; adds?: string; dels?: string }>;
  body?: string;
  author?: string;
  date?: string;
}

const details = reactive<Record<string, CommitDetail>>({});
const expanded = reactive<Record<string, boolean>>({});

const activeRepo = computed(() => props.repoData ?? repoStore.repo);
const activeWorkspace = computed(() => props.workspace || activeRepo.value?.repoRoot || activeRepo.value?.path || '');
const activeQuery = computed(() => (props.searchQuery !== undefined ? props.searchQuery : repoStore.searchQuery));
const resetTargetKey = computed(() => (props.isSubmodule ? `${activeWorkspace.value}:HEAD` : 'HEAD'));

const filtered = computed(() => {
  const list = activeRepo.value?.commits || [];
  const q = activeQuery.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (c: CommitItem) =>
      c.hash.toLowerCase().includes(q)
      || c.subject.toLowerCase().includes(q)
      || c.author.toLowerCase().includes(q),
  );
});

async function toggleCommit(c: CommitItem): Promise<void> {
  const nextOpen = !expanded[c.hash];
  for (const k of Object.keys(expanded)) {
    if (k !== c.hash) expanded[k] = false;
  }
  expanded[c.hash] = nextOpen;
  if (!nextOpen || details[c.hash]) return;
  const ws = activeWorkspace.value;
  if (!ws) return;
  details[c.hash] = { loading: true, files: [] };
  try {
    const res = await apiGet<any>(`/api/commit-detail?workspace=${encodeURIComponent(ws)}&hash=${encodeURIComponent(c.hash)}`);
    if (res.ok) {
      details[c.hash] = {
        loading: false,
        files: Array.isArray(res.files) ? res.files : [],
        body: res.body || '',
      };
    } else {
      details[c.hash] = { loading: false, files: [] };
    }
  } catch {
    details[c.hash] = { loading: false, files: [] };
  }
}

async function copyHash(hash: string): Promise<void> {
  if (await copyToClipboard(hash)) {
    showToast(`已复制提交哈希：${hash}`, 'ok');
  }
}

const resettingLast = ref(false);

async function confirmResetLastCommit(): Promise<void> {
  const ws = activeWorkspace.value;
  if (!ws || resettingLast.value) return;
  resettingLast.value = true;
  try {
    const res = await apiPost('/api/reset-last', { workspace: ws });
    if (res.ok) {
      await syncStateAfterAction(res.state, props.isSubmodule);
      showToast(res.message || '已撤回上一次提交', 'ok');
      if (res.lastMessage) {
        if (props.isSubmodule) {
          repoStore.pendingSubCommitMsg[ws] = String(res.lastMessage);
          emit('switch-to-changes');
        } else {
          repoStore.pendingCommitMsg = String(res.lastMessage);
          setTab('changes');
        }
      }
    } else {
      showToast(res.error || '撤回失败', 'err');
    }
  } finally {
    clearPendingAction();
    resettingLast.value = false;
  }
}
</script>

<template>
  <div class="list-wrap">
    <div v-if="!filtered.length" class="empty-tip">暂无提交记录</div>
    <div v-for="(c, idx) in filtered" :key="c.hash" class="commit-card">
      <div class="commit-head" @click="toggleCommit(c)">
        <div class="cm-top">
          <ChevronIcon :collapsed="!expanded[c.hash]" variant="box" />
          <span class="cm-hash" data-tip="点击复制哈希" @click.stop="copyHash(c.hash)">{{ c.hash }}</span>
          <span class="cm-subj" :data-tip="c.subject" data-tip-overflow>{{ c.subject }}</span>
          <template v-if="activeRepo?.headHash ? c.hash === activeRepo.headHash : (idx === 0 && !activeQuery.trim())">
            <template v-if="isPendingAction('reset-last', resetTargetKey)">
              <button
                class="btn btn-sm btn-danger"
                :class="{ 'is-loading': resettingLast }"
                :disabled="resettingLast"
                @click.stop="confirmResetLastCommit"
              >
                确认撤回
              </button>
              <button class="btn btn-sm" :disabled="resettingLast" @click.stop="clearPendingAction">取消</button>
            </template>
            <button
              v-else
              class="btn btn-sm btn-amber"
              title="撤回上次提交，保留所有改动到暂存区 (git reset --soft HEAD~1)"
              @click.stop="setPendingAction('reset-last', resetTargetKey)"
            >
              撤回
            </button>
          </template>
        </div>
        <div class="cm-sub">{{ c.author }} · {{ c.relTime }}</div>
      </div>

      <div class="commit-detail-collapse" :class="{ 'is-open': Boolean(expanded[c.hash]) }">
        <div class="commit-detail-inner">
          <div v-if="expanded[c.hash] || details[c.hash]" class="commit-detail">
            <div v-if="details[c.hash]?.loading" class="detail-loading">加载改动文件...</div>
            <template v-else>
              <div class="detail-meta">
                {{ details[c.hash]?.author || c.author }} · {{ details[c.hash]?.date || c.relTime }} · 改动 {{ details[c.hash]?.files?.length || 0 }} 个文件
              </div>
              <div v-if="details[c.hash]?.body" class="commit-body">{{ details[c.hash].body }}</div>
              <div
                v-for="f in details[c.hash]?.files || []"
                :key="f.file"
                class="commit-file"
                @click="openFileCompare({ workspace: activeWorkspace, file: f.file, leftRef: `${c.hash}^`, rightRef: c.hash })"
              >
                <span class="cf-status">{{ f.status || 'M' }}</span>
                <span class="cf-path" :data-tip="f.file" data-tip-overflow>{{ f.file }}</span>
                <button
                  type="button"
                  class="btn btn-xs cf-open-btn"
                  data-tip="在 IDE 中打开文件"
                  @click.stop="openFileInIdeOrPane(f.file, { workspace: activeWorkspace })"
                >
                  ↗
                </button>
              </div>
              <div v-if="!(details[c.hash]?.files?.length)" class="detail-loading">无文件改动</div>
            </template>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.list-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.commit-card {
  border: 1px solid var(--gb-border);
  border-radius: var(--gb-radius-sm);
  background: var(--gb-card);
  overflow: hidden;
}
.commit-head {
  padding: 6px 8px;
  cursor: pointer;
}
.commit-head:hover {
  background: var(--gb-card-hover);
}
.cm-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.cm-hash {
  font-family: var(--gb-font-mono);
  font-size: 11px;
  padding: 0 5px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
  color: var(--gb-primary-text);
  flex-shrink: 0;
}
.cm-subj {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
}
.cm-sub {
  font-size: 11px;
  color: var(--gb-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 2px;
}
.commit-detail-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 0.22s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}
.commit-detail-collapse.is-open {
  grid-template-rows: 1fr;
  opacity: 1;
}
.commit-detail-inner {
  min-height: 0;
  overflow: hidden;
}
.commit-detail {
  padding: 5px 8px 7px;
  border-top: 1px dashed var(--gb-border);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.detail-loading {
  font-size: 11px;
  color: var(--gb-muted);
}
.commit-body {
  font-size: 11.5px;
  color: var(--gb-muted);
  white-space: pre-wrap;
  margin-bottom: 3px;
}
.commit-file {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  padding: 2px 4px;
  border-radius: 3px;
  cursor: pointer;
}
.commit-file:hover {
  background: var(--gb-card-hover);
  color: var(--gb-primary-text);
}
.cf-status {
  font-family: var(--gb-font-mono);
  font-weight: 700;
  width: 14px;
  text-align: center;
  color: var(--gb-amber);
}
.cf-path {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--gb-font-mono);
}
</style>
