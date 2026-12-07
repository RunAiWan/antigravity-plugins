<template>
  <div v-if="store.state.mrOpen" class="gb-card" style="display: flex; flex-direction: column; gap: 7px;">
    <div style="font-size: 11.5px; color: var(--gb-muted);">
      目标环境分支（可多选，勾选 pre_prod 时脚本自动补全前置环境）
    </div>
    <n-checkbox-group v-model:value="mr.targets">
      <n-space :size="6">
        <n-checkbox v-for="env in envList" :key="env" :value="env" :label="env" />
      </n-space>
    </n-checkbox-group>

    <n-space :size="10" align="center">
      <n-checkbox v-model:checked="mr.autoMerge">自动合并</n-checkbox>
      <n-checkbox v-model:checked="mr.toMaster">联动 master</n-checkbox>
      <n-checkbox v-model:checked="mr.jenkins">触发 Jenkins</n-checkbox>
      <n-select
        v-if="pkgOptions.length > 1"
        v-model:value="mr.pkg"
        size="tiny"
        style="width: 130px;"
        :options="pkgOptions"
      />
    </n-space>

    <n-input v-model:value="mr.title" size="small" placeholder="MR 标题（留空则自动从 Commit 提取）" clearable />

    <div class="gb-banner-head">
      <span style="font-size: 11px; color: var(--gb-muted);">源分支：{{ store.state.repo?.currentBranch || '-' }}</span>
      <div class="gb-actions-row">
        <n-button v-if="mr.running" size="small" type="error" secondary @click="stopMr">中止</n-button>
        <n-button size="small" @click="store.state.mrOpen = false">关闭</n-button>
        <n-button size="small" type="primary" :loading="mr.running" @click="startMr">开始建 MR</n-button>
      </div>
    </div>

    <div v-if="mr.links.length || mr.mergedBanner || mr.conflictEnvs.length || mr.promptText || mr.log" style="display: flex; flex-direction: column; gap: 6px;">
      <div v-if="mr.links.length" class="gb-actions-row">
        <n-button
          v-for="lnk in mr.links"
          :key="lnk.url"
          tag="a"
          size="tiny"
          type="info"
          secondary
          :href="lnk.url"
          target="_blank"
        >
          {{ lnk.label || '查看 MR' }}
        </n-button>
      </div>

      <div v-if="mr.mergedBanner" class="gb-banner ready">{{ mr.mergedBanner }}</div>

      <div v-if="mr.conflictEnvs.length" class="gb-banner">
        <div class="gb-banner-head">
          <span>⚡ 检测到合并冲突，可拉起隔离工作树解决：</span>
          <div class="gb-actions-row">
            <n-button
              v-for="env in mr.conflictEnvs"
              :key="env"
              size="tiny"
              type="primary"
              @click="openConflictWorktree(env)"
            >
              ⚡ {{ env }}
            </n-button>
            <n-button size="tiny" @click="checkMrStatus">刷新状态</n-button>
          </div>
        </div>
      </div>

      <div v-if="mr.promptText" class="gb-banner" style="border-color: rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.12);">
        <span>{{ mr.promptText }}</span>
        <div class="gb-actions-row">
          <n-input v-model:value="promptInput" size="tiny" style="width: 170px;" placeholder="输入后发送，留空跳过" @keydown.enter="sendPrompt(promptInput)" />
          <n-button size="tiny" type="primary" @click="sendPrompt(promptInput)">发送</n-button>
          <n-button size="tiny" type="error" secondary @click="sendPrompt('a')">关闭全部 (a)</n-button>
          <n-button size="tiny" @click="sendPrompt('')">跳过关闭</n-button>
        </div>
      </div>

      <pre v-if="mr.log" class="gb-mr-log">{{ mr.log }}</pre>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import { NButton, NCheckbox, NCheckboxGroup, NInput, NSelect, NSpace } from 'naive-ui';
import { apiGet, apiPost } from '../composables/useApi.js';

const props = defineProps({
  store: { type: Object, required: true },
});

const mr = props.store.mrState;
const envList = ['uat', 'test', 'demo', 'stage', 'pre_prod'];
const promptInput = ref('');
let mrPollTimer = null;

const pkgOptions = computed(() => {
  const subs = props.store.state.subRepos || [];
  if (!subs.length) return [];
  const subLabel = subs[0]?.name ? `子包 (${subs[0].name})` : '子包';
  return [
    { label: '主仓库', value: 'root' },
    { label: subLabel, value: 'mods' },
    { label: '全部仓库', value: 'all' },
  ];
});

async function startMr() {
  if (!mr.targets.length) {
    props.store.notify.err('请至少选择一个目标环境分支');
    return;
  }
  mr.running = true;
  mr.log = '';
  mr.links = [];
  mr.mergedBanner = '';
  mr.conflictEnvs = [];
  mr.promptText = '';
  try {
    const res = await apiPost('/api/create-mr/start', {
      workspace: props.store.state.activeWorkspace,
      targets: mr.targets,
      autoMerge: mr.autoMerge,
      toMaster: mr.toMaster,
      jenkins: mr.jenkins,
      pkg: mr.pkg,
      title: mr.title.trim(),
    });
    if (!res?.ok || !res.jobId) {
      mr.running = false;
      props.store.notify.err(res?.error || '启动建 MR 失败');
      return;
    }
    mr.jobId = res.jobId;
    if (mrPollTimer) clearInterval(mrPollTimer);
    mrPollTimer = setInterval(pollMr, 500);
  } catch (e) {
    mr.running = false;
    props.store.notify.err(e?.message || '建 MR 启动失败');
  }
}

async function pollMr() {
  if (!mr.jobId) return;
  try {
    const st = await apiGet(`/api/create-mr/status?jobId=${encodeURIComponent(mr.jobId)}`);
    if (!st) return;
    if (st.log !== undefined) mr.log = st.log;
    if (Array.isArray(st.links)) mr.links = st.links;
    if (Array.isArray(st.conflictEnvs)) mr.conflictEnvs = st.conflictEnvs;
    mr.promptText = st.promptText || '';
    if (st.done) {
      clearInterval(mrPollTimer);
      mrPollTimer = null;
      mr.running = false;
      if (st.ok) mr.mergedBanner = st.summary || '✅ MR 流程已完成';
    }
  } catch {}
}

async function sendPrompt(val) {
  if (!mr.jobId) return;
  await apiPost('/api/create-mr/input', { jobId: mr.jobId, input: val }).catch(() => {});
  promptInput.value = '';
  mr.promptText = '';
}

async function stopMr() {
  if (!mr.jobId) return;
  await apiPost('/api/create-mr/cancel', { jobId: mr.jobId }).catch(() => {});
  if (mrPollTimer) { clearInterval(mrPollTimer); mrPollTimer = null; }
  mr.running = false;
}

async function checkMrStatus() {
  const res = await apiPost('/api/mr/check-status', {
    workspace: props.store.state.activeWorkspace,
    sourceBranch: props.store.state.repo?.currentBranch || '',
    envs: mr.conflictEnvs,
  });
  if (res?.ok && res.message) props.store.notify.ok(res.message);
}

function openConflictWorktree(env) {
  props.store.state.mrConflictEnvs = [env];
  props.store.switchTab('worktrees');
  props.store.state.wtConflictOpen = true;
}
</script>
