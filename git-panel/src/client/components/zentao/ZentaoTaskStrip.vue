<script setup lang="ts">
import { computed } from 'vue';
import type { ZentaoBindingItem } from '@shared/types';
import { apiPost, openExternalUrl } from '@/api/client';
import { repoStore, loadState, openZentaoPicker } from '@/stores/repo';
import { showToast } from '@/stores/toast';
import ChevronIcon from '@/components/common/ChevronIcon.vue';

const props = withDefaults(
  defineProps<{
    branch: string;
    workspace?: string;
    binding?: ZentaoBindingItem | null;
    showUnbound?: boolean;
    compact?: boolean;
  }>(),
  {
    workspace: '',
    binding: null,
    showUnbound: true,
    compact: false,
  },
);

const isPickerOpen = computed(
  () => repoStore.ztPicker.open && !repoStore.ztPicker.onSelect && repoStore.ztPicker.branch === props.branch,
);

const displayId = computed(() => {
  const b = props.binding;
  if (!b) return '';
  if (b.displayId) return String(b.displayId);
  if (b.code) return String(b.code);
  const raw = String(b.id || b.key || '');
  return b.type === 'bug' ? `Bug #${raw}` : `#${raw}`;
});

const backendShort = computed(() => {
  const raw = String(props.binding?.backendName || '').trim();
  if (!raw) return '';
  return raw
    .split('、')
    .map((p) => {
      const m = p.trim().match(/[（(]([^（）()]+)[）)]/);
      return m?.[1]?.trim() || p.trim();
    })
    .filter(Boolean)
    .join('、');
});

const flowAction = computed<'start' | 'complete' | ''>(() => {
  const b = props.binding;
  if (!b || !['devcollab', 'zentao'].includes(b.provider)) return '';
  if (b.type === 'bug') {
    if (b.status !== 'active') return '';
    return String(b.rawState || '').toLowerCase() === 'triage' || b.statusLabel === '待分派'
      ? 'start'
      : 'complete';
  }
  if (b.status === 'wait' || b.status === 'pause') return 'start';
  if (b.status === 'doing') return 'complete';
  return '';
});

function handleOpenPicker(ev: MouseEvent): void {
  openZentaoPicker({
    anchorEl: ev.currentTarget as HTMLElement,
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
  });
}

function openDetail(): void {
  if (!props.binding) return;
  repoStore.taskDetailItem = props.binding;
}

function openStartModal(): void {
  const b = props.binding;
  if (!b) return;
  repoStore.taskCompleteTarget = {
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
    item: b,
    mode: 'start',
  };
}

function openCompleteModal(): void {
  if (!props.binding) return;
  repoStore.taskCompleteTarget = {
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
    item: props.binding,
    mode: 'complete',
  };
}
</script>

<template>
  <div v-if="branch && (binding || showUnbound)" class="zt-strip" :class="{ 'is-compact': compact }">
    <button
      v-if="!binding"
      type="button"
      class="zt-trigger is-unbound"
      :class="{ 'is-open': isPickerOpen }"
      data-tip="点击关联研发任务或缺陷"
      @click.stop="handleOpenPicker"
    >
      <span class="zt-title">关联研发任务</span>
      <ChevronIcon :collapsed="!isPickerOpen" variant="inline" :size="11" />
    </button>

    <template v-else>
      <button
        type="button"
        class="zt-trigger is-bound"
        :class="{ 'is-bug': binding.type === 'bug', 'is-open': isPickerOpen }"
        :data-tip="`${displayId} ${binding.title || ''}（点击切换或解绑）`"
        @click.stop="handleOpenPicker"
      >
        <span class="zt-id-tag">{{ displayId }}</span>
        <span class="zt-title">{{ binding.title || displayId }}</span>
        <span v-if="backendShort" class="zt-backend-pill" :data-tip="`对应后端：${binding.backendName}`">后端:{{ backendShort }}</span>
        <span v-if="binding.statusLabel" class="zt-status" :class="`st-${binding.status || ''}`">
          {{ binding.statusLabel }}
        </span>
        <ChevronIcon :collapsed="!isPickerOpen" variant="inline" :size="11" />
      </button>

      <button type="button" class="zt-open-btn" data-tip="查看任务与需求明细" aria-label="查看任务与需求明细" @click.stop="openDetail">
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 1.8h6.2L13 5.6v8.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path d="M9 1.8v4h4"/><path d="M4.8 9h5.4M4.8 11.8h3.6"/></svg>
      </button>
      <button
        v-if="flowAction === 'start'"
        type="button"
        class="zt-open-btn is-start"
        data-tip="开始任务"
        aria-label="开始任务"
        @click.stop="openStartModal"
      >
        <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor"><path d="M3.8 2.4a.9.9 0 0 1 1.4-.75l8.4 5.6a.9.9 0 0 1 0 1.5l-8.4 5.6A.9.9 0 0 1 3.8 13.6V2.4z"/></svg>
      </button>
      <button
        v-else-if="flowAction === 'complete'"
        type="button"
        class="zt-open-btn is-complete"
        data-tip="完成任务"
        aria-label="完成任务"
        @click.stop="openCompleteModal"
      >
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8.4l3.8 3.8 7.8-8.2"/></svg>
      </button>
      <button
        v-if="binding.url"
        type="button"
        class="zt-open-btn"
        data-tip="在浏览器打开研发协作平台"
        aria-label="在浏览器打开研发协作平台"
        @click.stop="openExternalUrl(binding.url!)"
      >
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3h7.5v7.5"/><path d="M13 3L3 13"/></svg>
      </button>
    </template>
  </div>
</template>

<style scoped>
.zt-strip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.zt-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 11.5px;
  line-height: 1.35;
  cursor: pointer;
  border: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
  color: var(--gb-muted);
  transition: background-color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease), color 0.14s var(--gb-ease);
  text-align: left;
}
.zt-trigger:hover {
  background: color-mix(in srgb, var(--gb-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--gb-primary) 42%, transparent);
  color: var(--gb-fg);
}
.zt-trigger.is-open {
  border-color: color-mix(in srgb, var(--gb-primary) 58%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 16%, transparent);
  color: var(--gb-fg);
}
.zt-trigger.is-unbound {
  border-style: dashed;
  padding: 2px 7px;
  font-size: 11px;
  color: var(--gb-subtle);
  background: transparent;
}
.zt-trigger.is-unbound:hover {
  border-style: solid;
  color: var(--gb-primary-text);
}
.zt-trigger.is-bound {
  color: var(--gb-fg);
  background: color-mix(in srgb, #6366f1 13%, transparent);
  border-color: color-mix(in srgb, #6366f1 36%, transparent);
}
.zt-trigger.is-bound:hover {
  background: color-mix(in srgb, #6366f1 20%, transparent);
  border-color: color-mix(in srgb, #6366f1 56%, transparent);
}
.zt-trigger.is-bound.is-bug {
  background: color-mix(in srgb, #f43f5e 12%, transparent);
  border-color: color-mix(in srgb, #f43f5e 36%, transparent);
}
.zt-trigger.is-bound.is-bug:hover {
  background: color-mix(in srgb, #f43f5e 19%, transparent);
  border-color: color-mix(in srgb, #f43f5e 56%, transparent);
}
.zt-strip.is-compact .zt-trigger {
  padding: 1.5px 6px;
  font-size: 11px;
}
.zt-id-tag {
  font-family: var(--gb-font-mono);
  font-weight: 600;
  font-size: 11px;
  color: color-mix(in srgb, #6366f1 78%, var(--gb-fg));
  flex-shrink: 0;
}
.zt-trigger.is-bug .zt-id-tag {
  color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg));
}
.zt-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1 1 auto;
}
.zt-backend-pill {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  flex: 0 1 auto;
  min-width: 0;
  line-height: 1.55;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: rgba(6, 182, 212, 0.14);
  color: color-mix(in srgb, #0891b2 78%, var(--gb-fg));
}
.zt-status {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  flex-shrink: 0;
  line-height: 1.55;
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
  color: var(--gb-muted);
}
.zt-status.st-doing,
.zt-status.st-active {
  background: rgba(32, 128, 240, 0.14);
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
}
.zt-status.st-done,
.zt-status.st-resolved {
  background: rgba(24, 160, 88, 0.14);
  color: color-mix(in srgb, var(--gb-green) 84%, var(--gb-fg));
}
.zt-status.st-wait,
.zt-status.st-pause {
  background: rgba(240, 160, 32, 0.14);
  color: color-mix(in srgb, var(--gb-amber) 72%, var(--gb-fg));
}
.zt-open-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: all 0.14s var(--gb-ease);
}
.zt-open-btn:hover {
  color: var(--gb-primary-text);
  border-color: color-mix(in srgb, var(--gb-primary) 46%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 12%, transparent);
}
.zt-open-btn.is-start {
  color: var(--gb-primary-text);
  border-color: color-mix(in srgb, var(--gb-primary) 38%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 10%, transparent);
}
.zt-open-btn.is-complete {
  color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg));
  border-color: color-mix(in srgb, var(--gb-green) 36%, transparent);
  background: color-mix(in srgb, var(--gb-green) 10%, transparent);
}
.zt-strip.is-compact .zt-open-btn {
  width: 18px;
  height: 18px;
}
</style>
