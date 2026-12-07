<template>
  <div class="gb-topbar">
    <div class="gb-repo-select">
      <n-select
        v-if="workspaceOptions.length > 1"
        size="small"
        :value="store.state.activeWorkspace"
        :options="workspaceOptions"
        @update:value="store.selectWorkspace"
      />
      <n-text v-else strong style="font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block;">
        {{ repoTitle }}
      </n-text>
    </div>

    <div class="gb-actions-row">
      <n-button size="small" :disabled="store.state.busy" title="同步远端分支 (git fetch --prune)" @click="store.runSimpleAction('/api/fetch', {}, 'Fetch 完成')">
        Fetch
      </n-button>
      <n-button size="small" :disabled="store.state.busy" title="拉取更新 (git pull --ff-only)" @click="store.runSimpleAction('/api/pull', {}, 'Pull 完成')">
        Pull
      </n-button>
      <n-button
        size="small"
        type="success"
        secondary
        :disabled="store.state.busy || store.state.repo?.detached"
        title="推送当前分支到远端"
        @click="store.runSimpleAction('/api/push', {}, 'Push 成功')"
      >
        Push
      </n-button>
      <n-button
        v-if="store.state.repo?.hasMrScript"
        size="small"
        type="primary"
        secondary
        @click="store.state.mrOpen = !store.state.mrOpen"
      >
        建 MR
      </n-button>
      <n-button
        v-if="store.state.updateInfo.hasUpdate"
        size="small"
        type="warning"
        secondary
        :loading="store.state.updatingPlugin"
        :title="`当前 v${store.state.updateInfo.localVersion} → 最新 v${store.state.updateInfo.remoteVersion}，点击一键更新`"
        @click="store.applyPluginUpdate"
      >
        🆕 v{{ store.state.updateInfo.remoteVersion }}
      </n-button>
      <n-button size="small" :loading="store.state.busy" title="立即刷新状态" @click="store.loadState(false)">
        刷新
      </n-button>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { NButton, NSelect, NText } from 'naive-ui';
import { normalizeWsPath } from '../composables/useApi.js';

const props = defineProps({
  store: { type: Object, required: true },
});

const repoTitle = computed(() => {
  const repo = props.store.state.repo;
  if (repo?.repoName) return repo.repoName;
  if (props.store.state.activeWorkspace) {
    return normalizeWsPath(props.store.state.activeWorkspace, false).split('/').pop() || 'Git 仓库';
  }
  return '加载工作区中…';
});

const workspaceOptions = computed(() => {
  const list = [];
  for (const ws of props.store.state.workspaces || []) {
    const name = normalizeWsPath(ws, false).split('/').pop() || ws;
    list.push({ label: name, value: ws });
  }
  for (const sub of props.store.state.subRepos || []) {
    list.push({ label: `📦 ${sub.name}`, value: sub.path });
  }
  return list;
});
</script>
