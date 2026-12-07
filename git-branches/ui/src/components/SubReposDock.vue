<template>
  <div v-if="store.state.subRepos.length" class="gb-subrepos-dock">
    <div v-for="sub in store.state.subRepos" :key="sub.path" class="gb-card" style="padding: 6px 8px;">
      <div class="gb-banner-head">
        <div style="display: flex; align-items: center; gap: 6px; min-width: 0; cursor: pointer;" @click="store.selectWorkspace(sub.path)">
          <span>📦</span>
          <strong style="font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">{{ sub.name }}</strong>
          <n-tag v-if="isViewing(sub.path)" size="tiny" type="info" :bordered="false">当前查看</n-tag>
        </div>
        <n-button size="tiny" @click="store.selectWorkspace(isViewing(sub.path) ? store.state.workspaces[0] : sub.path)">
          {{ isViewing(sub.path) ? '切回主库' : '管理子库' }}
        </n-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { NButton, NTag } from 'naive-ui';
import { normalizeWsPath } from '../composables/useApi.js';

const props = defineProps({
  store: { type: Object, required: true },
});

function isViewing(p) {
  return normalizeWsPath(p) === normalizeWsPath(props.store.state.activeWorkspace);
}
</script>
