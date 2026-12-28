<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost } from '@/api/client';
import { repoStore, loadState } from '@/stores/repo';
import { showToast } from '@/stores/toast';

const reason = ref('');
const submitting = ref(false);

const mode = computed<'start' | 'complete'>(() => repoStore.taskCompleteTarget?.mode || 'complete');
const item = computed<any>(() => repoStore.taskCompleteTarget?.item || null);
const isZentao = computed(() => item.value?.provider === 'zentao');
const isBug = computed(() => item.value?.type === 'bug');
const isResume = computed(() => !isBug.value && item.value?.status === 'pause');

// 对齐原版 openActionModal(mode, item, opts) 文案矩阵（index.html L14159-14186）
const labels = computed(() => {
  if (mode.value === 'start') {
    return {
      heading: isBug.value ? '开始修复' : isResume.value ? '继续任务' : '开始任务',
      confirmText: isBug.value ? '确认开始' : isResume.value ? '确认继续' : '确认开始',
      hint: '可选填本次操作说明。',
      warn: '',
      placeholder: isBug.value
        ? '可选填本次操作说明（留空默认：开始修复缺陷）'
        : isResume.value
          ? '可选填本次操作说明（留空默认：解除阻塞，继续开发）'
          : '可选填本次操作说明（留空默认：开始开发任务）',
      defaultReason: isBug.value ? '开始修复缺陷' : isResume.value ? '解除阻塞，继续开发' : '开始开发任务',
      btnClass: 'btn-primary',
    };
  }
  return {
    heading: isBug.value ? (isZentao.value ? '解决 Bug' : '提交复测') : '完成任务',
    confirmText: isBug.value ? (isZentao.value ? '确认解决' : '确认提交') : '确认完成',
    hint: isBug.value
      ? (isZentao.value ? '可选填修复说明，确认后将同步 Bug 状态为「已解决」。' : '可选填修复说明，确认后将同步缺陷状态为「已解决」（已修复，待测试复测）。')
      : '可选填完成依据。',
    warn: isBug.value ? '' : (isZentao.value ? '同步至禅道后将标记任务为已完成。' : '同步至研发协作平台后不可重开。'),
    placeholder: isBug.value
      ? '可选填修复说明（留空默认：已修复，提交复测）'
      : '可选填完成依据（留空默认：已完成开发）',
    defaultReason: isBug.value ? '已修复，提交复测' : '已完成开发',
    btnClass: 'btn-green',
  };
});

watch(
  () => repoStore.taskCompleteTarget,
  () => {
    reason.value = '';
  },
);

function close(): void {
  if (submitting.value) return;
  repoStore.taskCompleteTarget = null;
}

function onKeydown(e: KeyboardEvent): void {
  if (!repoStore.taskCompleteTarget || e.key !== 'Escape') return;
  e.stopPropagation();
  close();
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));

async function confirmAction(): Promise<void> {
  const target = repoStore.taskCompleteTarget;
  if (!target || submitting.value) return;
  submitting.value = true;
  try {
    const endpoint = mode.value === 'start' ? '/api/zentao/start' : '/api/zentao/complete';
    const res = await apiPost(endpoint, {
      workspace: target.workspace,
      mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
      branch: target.branch,
      item: target.item,
      reason: reason.value.trim() || labels.value.defaultReason,
    });
    if (res.ok) {
      if (res.bindings && repoStore.repo) {
        repoStore.repo.zentaoBindings = res.bindings;
      }
      repoStore.taskCompleteTarget = null;
      showToast(res.message || (mode.value === 'start' ? '任务已开始' : '任务已同步完成'), 'ok');
      await loadState(false);
    } else {
      showToast(res.error || '同步任务状态失败', 'err', 4500);
    }
  } catch (err: any) {
    showToast(err?.message || '同步任务状态失败', 'err', 4500);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Transition name="gb-modal">
    <div v-if="repoStore.taskCompleteTarget" class="gb-modal-mask" @click.self="close">
      <div class="gb-modal tc-modal" role="dialog" aria-modal="true">
        <div class="gb-modal-head">
          <span class="gb-modal-title">{{ labels.heading }}</span>
          <button type="button" class="btn btn-xs" :disabled="submitting" @click="close">✕</button>
        </div>
        <div class="tc-title">
          {{ item?.displayId ? `${item.displayId}  ` : '' }}{{ item?.title || item?.key || item?.displayId || '' }}
        </div>
        <div class="gb-hint">
          {{ labels.hint }}<span v-if="labels.warn" class="tc-warn">{{ labels.warn }}</span>
        </div>
        <textarea
          v-model="reason"
          class="textarea"
          maxlength="4000"
          :disabled="submitting"
          :placeholder="labels.placeholder"
          @keydown.meta.enter.prevent="confirmAction"
          @keydown.ctrl.enter.prevent="confirmAction"
        ></textarea>
        <div class="tc-counter">{{ reason.length }} / 4000</div>
        <div class="gb-modal-foot">
          <span></span>
          <div class="tc-foot-btns">
            <button type="button" class="btn btn-sm" :disabled="submitting" @click="close">取消</button>
            <button type="button" class="btn btn-sm" :class="labels.btnClass" :disabled="submitting" @click="confirmAction">
              <span v-if="submitting" class="spin">⟳</span>
              {{ submitting ? '同步中…' : labels.confirmText }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.tc-modal {
  max-width: 460px;
}
.tc-title {
  font-size: 12.5px;
  font-weight: 600;
}
.tc-warn {
  color: color-mix(in srgb, var(--gb-danger) 80%, var(--gb-fg));
  margin-left: 4px;
}
.tc-counter {
  text-align: right;
  font-size: 11px;
  color: var(--gb-subtle);
}
.tc-foot-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
