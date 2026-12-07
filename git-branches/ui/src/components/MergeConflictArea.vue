<template>
  <template v-if="store.state.repo?.isMerging">
    <div class="gb-banner" :class="bannerClass">
      <div class="gb-banner-head">
        <span>
          <span v-if="aiJob?.running" class="gb-dot testing" style="margin-right: 5px;" />
          {{ bannerText }}
        </span>
        <div class="gb-actions-row">
          <n-button v-if="conflictsCount > 0" size="tiny" @click="toggleConflicts">查看冲突</n-button>
          <n-button
            v-if="conflictsCount > 0 && !aiJob?.running"
            size="tiny"
            type="info"
            @click="store.startAiResolveConflicts()"
          >
            AI 解决冲突
          </n-button>
          <n-button v-if="aiJob?.running" size="tiny" @click="store.cancelAiResolve()">停止等待</n-button>
          <n-button v-if="aiReport" size="tiny" @click="store.state.aiReportPanelOpen = !store.state.aiReportPanelOpen">
            查看解决详情
          </n-button>
          <n-button
            v-if="conflictsCount === 0"
            size="tiny"
            type="primary"
            :disabled="store.state.busy"
            @click="store.runSimpleAction('/api/merge', { action: 'finish' }, '合并提交完成')"
          >
            完成合并
          </n-button>
          <n-button
            v-if="conflictsCount === 0"
            size="tiny"
            type="success"
            :disabled="store.state.busy"
            @click="store.runSimpleAction('/api/merge', { action: 'finish', push: true }, '合并并推送完成')"
          >
            完成并 Push
          </n-button>
          <n-button
            size="tiny"
            type="error"
            secondary
            :disabled="store.state.busy"
            @click="store.runSimpleAction('/api/merge', { action: 'abort' }, '已中止合并')"
          >
            中止合并
          </n-button>
        </div>
      </div>

      <div class="gb-ai-bar">
        <span class="gb-dot" :class="modelHealth?.status || ''" />
        <span>AI 模型:</span>
        <n-select
          size="tiny"
          style="width: 155px;"
          :value="store.state.selectedAiModel"
          :options="modelOptions"
          @update:value="store.selectAiModel"
        />
        <n-button size="tiny" :loading="modelHealth?.status === 'testing'" @click="store.testAiModel(false)">
          测试可用性
        </n-button>
        <n-text
          :type="modelHealth?.status === 'ok' ? 'success' : modelHealth?.status === 'err' ? 'error' : undefined"
          depth="3"
          style="font-size: 11px; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;"
        >
          {{ modelHealth?.msg || '未测试' }}
        </n-text>
      </div>
    </div>

    <!-- 冲突详情预览 -->
    <div v-if="store.state.conflictPanelOpen" class="gb-card" style="max-height: 40vh; overflow-y: auto;">
      <div class="gb-banner-head" style="margin-bottom: 6px;">
        <strong>冲突文件详情 ({{ store.state.conflictDetails.length }})</strong>
        <div class="gb-actions-row">
          <n-button size="tiny" @click="store.loadConflicts()">刷新</n-button>
          <n-button size="tiny" @click="store.state.conflictPanelOpen = false">收起</n-button>
        </div>
      </div>
      <div v-for="f in store.state.conflictDetails" :key="f.file" style="margin-bottom: 8px; border: 1px solid var(--gb-border); border-radius: 6px; padding: 6px;">
        <div class="gb-banner-head" style="margin-bottom: 4px;">
          <n-button text type="info" size="tiny" @click="openFileInApp(f.file, store.state.repo?.repoRoot, store.notify)">
            {{ f.file }}
          </n-button>
          <div class="gb-actions-row">
            <n-button size="tiny" type="success" secondary @click="resolveSide(f.file, 'ours')">用我的</n-button>
            <n-button size="tiny" type="info" secondary @click="resolveSide(f.file, 'theirs')">用他们的</n-button>
          </div>
        </div>
        <div v-for="(h, idx) in f.hunks || []" :key="idx" style="font-family: monospace; font-size: 11px; margin-top: 4px;">
          <div class="gb-diff-add" style="padding: 3px 6px; border-radius: 4px; white-space: pre-wrap;">{{ h.ours }}</div>
          <div class="gb-diff-hunk" style="padding: 3px 6px; border-radius: 4px; white-space: pre-wrap; margin-top: 2px;">{{ h.theirs }}</div>
        </div>
      </div>
    </div>

    <!-- AI 解决详情 -->
    <div v-if="store.state.aiReportPanelOpen && aiReport" class="gb-card" style="border-color: rgba(34, 197, 94, 0.45); max-height: 36vh; overflow-y: auto;">
      <div class="gb-banner-head" style="margin-bottom: 6px;">
        <strong>AI 解决详情</strong>
        <div class="gb-actions-row">
          <n-button size="tiny" type="primary" @click="store.runSimpleAction('/api/stage', { action: 'stage-all' }, '已确认暂存全部')">确认暂存全部</n-button>
          <n-button size="tiny" type="error" secondary @click="restoreConflicts">恢复冲突重解</n-button>
          <n-button size="tiny" @click="store.state.aiReportPanelOpen = false">收起</n-button>
        </div>
      </div>
      <div v-for="item in aiReport.files || []" :key="item.file" style="margin-bottom: 6px; font-size: 11.5px;">
        <div><strong>{{ item.file }}</strong> — {{ item.summary || '已解决' }}</div>
      </div>
    </div>
  </template>

  <div v-if="store.state.mrFallback" class="gb-banner ai">
    <div class="gb-banner-head">
      <span>{{ store.state.mrFallback.text }}</span>
      <div class="gb-actions-row">
        <n-button tag="a" size="tiny" type="primary" :href="store.state.mrFallback.url" target="_blank">打开 GitLab 建 MR</n-button>
        <n-button size="tiny" @click="store.state.mrFallback = null">关闭</n-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { NButton, NSelect, NText } from 'naive-ui';
import { apiPost, openFileInApp } from '../composables/useApi.js';

const props = defineProps({
  store: { type: Object, required: true },
});

const conflictsCount = computed(() => props.store.state.repo?.changes?.conflicts || 0);
const aiJob = computed(() => props.store.state.aiResolvingByWs[props.store.state.activeWorkspace] || null);
const aiReport = computed(() => props.store.state.aiResolveReportByWs[props.store.state.activeWorkspace] || null);

const bannerClass = computed(() => {
  if (aiJob.value?.running) return 'ai';
  if (conflictsCount.value === 0) return 'ready';
  return '';
});

const bannerText = computed(() => {
  if (aiJob.value?.running) return aiJob.value.progressText || 'AI 正在解决冲突…';
  if (conflictsCount.value > 0) return `合并存在 ${conflictsCount.value} 个冲突文件，请先解决或使用 AI 解决`;
  return '冲突已全部解决，可直接完成合并提交';
});

const modelOptions = computed(() =>
  (props.store.state.aiModels || []).map((m) => ({ label: m.label || m.id, value: m.id }))
);

const modelHealth = computed(() => props.store.state.aiModelHealth[props.store.state.selectedAiModel] || null);

async function toggleConflicts() {
  props.store.state.conflictPanelOpen = !props.store.state.conflictPanelOpen;
  if (props.store.state.conflictPanelOpen) {
    await props.store.loadConflicts();
  }
}

async function resolveSide(file, side) {
  await props.store.runSimpleAction('/api/resolve-conflict', { file, side }, `已用${side === 'ours' ? '我的' : '他们的'}版本解决`);
  if (props.store.state.conflictPanelOpen) await props.store.loadConflicts();
}

async function restoreConflicts() {
  const files = (aiReport.value?.files || []).map((f) => f.file).filter(Boolean);
  const res = await apiPost('/api/restore-conflicts', { workspace: props.store.state.activeWorkspace, files });
  if (res?.ok) {
    props.store.notify.ok(res.message || '已恢复冲突标记');
    await props.store.loadState(false);
  } else {
    props.store.notify.err(res?.error || '恢复失败');
  }
}
</script>
