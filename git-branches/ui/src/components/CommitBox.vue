<template>
  <div v-if="store.state.tab === 'changes'" class="gb-card" style="display: flex; flex-direction: column; gap: 6px;">
    <div style="position: relative;">
      <n-input
        v-model:value="store.state.commitMsg"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 5 }"
        placeholder="消息（⌘/Ctrl + Enter 提交）"
        @keydown="onKeydown"
      />
      <n-button
        size="tiny"
        type="primary"
        :loading="genLoading"
        style="position: absolute; right: 6px; top: 6px;"
        title="根据改动自动生成提交说明"
        @click="generateMsg"
      >
        ✨ 生成
      </n-button>
    </div>

    <div class="gb-banner-head">
      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
        <n-checkbox v-model:checked="store.state.stageAll" size="small">未暂存时自动暂存全部</n-checkbox>
        <span class="gb-dot" :class="modelHealth?.status || ''" />
        <n-select
          size="tiny"
          style="width: 130px;"
          :value="store.state.selectedAiModel"
          :options="modelOptions"
          @update:value="store.selectAiModel"
        />
        <n-button size="tiny" :loading="modelHealth?.status === 'testing'" @click="store.testAiModel(false)">测可用</n-button>
      </div>
      <div class="gb-actions-row">
        <n-button size="small" :disabled="store.state.busy" @click="doCommit(false)">✓ 提交</n-button>
        <n-button size="small" type="primary" :disabled="store.state.busy || store.state.repo?.detached" @click="doCommit(true)">
          提交并 Push
        </n-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import { NButton, NCheckbox, NInput, NSelect } from 'naive-ui';
import { apiPost } from '../composables/useApi.js';

const props = defineProps({
  store: { type: Object, required: true },
});

const genLoading = ref(false);
const modelOptions = computed(() =>
  (props.store.state.aiModels || []).map((m) => ({ label: m.label || m.id, value: m.id }))
);
const modelHealth = computed(() => props.store.state.aiModelHealth[props.store.state.selectedAiModel] || null);

async function generateMsg() {
  genLoading.value = true;
  try {
    const res = await apiPost('/api/gen-msg', { workspace: props.store.state.activeWorkspace });
    if (res?.ok && res.message) {
      props.store.state.commitMsg = res.message;
      props.store.notify.ok(res.engine === 'ai' ? `AI (${res.model || ''}) 生成成功` : '已根据改动生成提交说明');
    } else {
      props.store.notify.err(res?.error || '生成失败');
    }
  } finally {
    genLoading.value = false;
  }
}

async function doCommit(push) {
  const msg = props.store.state.commitMsg.trim();
  if (!msg) {
    props.store.notify.err('请填写提交说明');
    return;
  }
  const res = await props.store.runSimpleAction(
    '/api/commit',
    { message: msg, stageAll: props.store.state.stageAll, push },
    push ? '提交并推送成功' : '提交成功'
  );
  if (res?.ok) {
    props.store.state.commitMsg = '';
  }
}

function onKeydown(e) {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    doCommit(false);
  }
}
</script>
