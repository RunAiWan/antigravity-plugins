<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import type { RelatedBugItem, ZentaoBindingItem } from '@shared/types';
import { openExternalUrl } from '@/api/client';
import { repoStore, openZentaoPicker, triggerFixBugWithSkill } from '@/stores/repo';
import { samePath } from '@/utils/path';
import ChevronIcon from '@/components/common/ChevronIcon.vue';

const props = withDefaults(
  defineProps<{
    branch: string;
    workspace?: string;
    binding?: ZentaoBindingItem | null;
    isCurrentWorkspace?: boolean;
    canFixBug?: boolean;
    showUnbound?: boolean;
    compact?: boolean;
  }>(),
  {
    workspace: '',
    binding: null,
    isCurrentWorkspace: undefined,
    canFixBug: true,
    showUnbound: true,
    compact: false,
  },
);

const bugMenuOpen = ref(false);
const activeBugRow = ref<{ item: ZentaoBindingItem; bugs: RelatedBugItem[] } | null>(null);
const fixingBugKey = ref('');
const bugMenuRef = ref<HTMLElement | null>(null);
const bugMenuPos = ref<{ left: string; top: string }>({ left: '0px', top: '0px' });

const multiMenuOpen = ref(false);
const multiBtnRef = ref<HTMLElement | null>(null);
const multiMenuRef = ref<HTMLElement | null>(null);
const multiMenuPos = ref<{ left: string; top: string }>({ left: '0px', top: '0px' });
const triggerBtnRef = ref<HTMLElement | null>(null);

const isPickerOpen = computed(
  () => repoStore.ztPicker.open && !repoStore.ztPicker.onSelect && repoStore.ztPicker.branch === props.branch,
);

const boundItems = computed<ZentaoBindingItem[]>(() => {
  const b = props.binding;
  if (!b) return [];
  if (Array.isArray(b.items) && b.items.length) return b.items;
  return [b];
});

const selfAssigneeId = computed(() => String(repoStore.repo?.taskSource?.assigneeId || '').trim());

const effectiveIsCurrentWorkspace = computed(() => {
  if (typeof props.isCurrentWorkspace === 'boolean') return props.isCurrentWorkspace;
  const targetWs = props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  const activeWs = repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  return Boolean(targetWs && activeWs && samePath(targetWs, activeWs) && props.branch === repoStore.repo?.currentBranch);
});

function taskPriorityRank(item: ZentaoBindingItem): number {
  const st = String(item.status || '').trim().toLowerCase();
  if (item.type === 'bug') return st === 'active' ? 0 : 3;
  if (st === 'doing') return 0;
  if (st === 'wait' || st === 'pause') return 1;
  return 2;
}

const boundRows = computed(() => {
  return boundItems.value.map((item) => {
    const rawBugs = Array.isArray(item.relatedBugs) ? item.relatedBugs : [];
    const rowBugs: RelatedBugItem[] = [];
    const seen = new Set<string>();
    for (const bug of rawBugs) {
      if (!bug || !(bug.code || bug.displayId || bug.id)) continue;
      const bid = String(bug.id || bug.code || bug.displayId);
      if (seen.has(bid)) continue;
      seen.add(bid);
      rowBugs.push(bug);
    }
    return {
      item,
      displayId: getDisplayId(item),
      backendShort: getBackendShort(item),
      flowAction: getFlowAction(item),
      pendingBugs: rowBugs,
      rank: taskPriorityRank(item),
    };
  });
});

const sortedBoundRows = computed(() => {
  return [...boundRows.value].sort((a, b) => a.rank - b.rank);
});

const primaryRow = computed(() => sortedBoundRows.value[0] || null);
const extraCount = computed(() => Math.max(0, boundRows.value.length - 1));

const allPendingBugs = computed<RelatedBugItem[]>(() => {
  const merged: RelatedBugItem[] = [];
  const seen = new Set<string>();
  const sources = boundRows.value.flatMap((r) => r.pendingBugs);
  const topBugs = Array.isArray(props.binding?.relatedBugs) ? props.binding!.relatedBugs : [];
  for (const bug of [...sources, ...topBugs]) {
    if (!bug || !(bug.code || bug.displayId || bug.id)) continue;
    const bid = String(bug.id || bug.code || bug.displayId);
    if (seen.has(bid)) continue;
    seen.add(bid);
    merged.push(bug);
  }
  return merged;
});

const multiBtnTooltip = computed(() => {
  if (boundRows.value.length <= 1) return '';
  const summary = sortedBoundRows.value
    .map((r) => `${r.displayId}${r.item.statusLabel ? `[${r.item.statusLabel}]` : ''} ${r.item.title || ''}`.trim())
    .join(' / ');
  return `共关联 ${boundRows.value.length} 个任务（点击展开逐条操作）：${summary}`;
});

function getDisplayId(b: ZentaoBindingItem | null | undefined): string {
  if (!b) return '';
  if (b.displayId) return String(b.displayId);
  if (b.code) return String(b.code);
  const raw = String(b.id || b.key || '');
  return b.type === 'bug' ? `Bug #${raw}` : `#${raw}`;
}

function getBackendShort(b: ZentaoBindingItem | null | undefined): string {
  const raw = String(b?.backendName || '').trim();
  if (!raw) return '';
  return raw
    .split('、')
    .map((p) => {
      const m = p.trim().match(/[（(]([^（）()]+)[）)]/);
      return m?.[1]?.trim() || p.trim();
    })
    .filter(Boolean)
    .join('、');
}

function getFlowAction(b: ZentaoBindingItem | null | undefined): 'start' | 'complete' | '' {
  if (!b || !['devcollab', 'zentao'].includes(b.provider)) return '';
  if (b.type === 'bug') {
    if (b.status !== 'active') return '';
    return String(b.rawState || '').toLowerCase() === 'triage' || ['待处理', '待分派'].includes(String(b.statusLabel || '').trim())
      ? 'start'
      : 'complete';
  }
  if (b.status === 'wait' || b.status === 'pause') return 'start';
  if (b.status === 'doing') return 'complete';
  return '';
}

function getFixBugTooltip(bugs: RelatedBugItem[]): string {
  if (!bugs.length) return '';
  const targetDesc = effectiveIsCurrentWorkspace.value ? '当前对话' : '新建工作树会话';
  if (bugs.length === 1) {
    const b = bugs[0];
    return `检测到指派给我的待处理缺陷 ${b.displayId} [${b.statusLabel}] ${b.title} — 点击在${targetDesc}触发修复`;
  }
  return `检测到 ${bugs.length} 个指派给我的待处理缺陷 — 点击选择编号并在${targetDesc}触发修复`;
}

function shortPersonName(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/[（(]([^（）()]+)[）)]/);
  return m?.[1]?.trim() || s;
}

function isAssignedToSelf(bug: RelatedBugItem): boolean {
  return Boolean(selfAssigneeId.value && bug.assigneeId && bug.assigneeId === selfAssigneeId.value);
}

function handleOpenPicker(ev: MouseEvent): void {
  multiMenuOpen.value = false;
  bugMenuOpen.value = false;
  activeBugRow.value = null;
  openZentaoPicker({
    anchorEl: ev.currentTarget as HTMLElement,
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
  });
}

function openPickerFromMultiMenu(): void {
  multiMenuOpen.value = false;
  const anchor = triggerBtnRef.value || multiBtnRef.value;
  if (!anchor) return;
  openZentaoPicker({
    anchorEl: anchor,
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
  });
}

async function toggleMultiMenu(): Promise<void> {
  if (multiMenuOpen.value) {
    multiMenuOpen.value = false;
    return;
  }
  bugMenuOpen.value = false;
  activeBugRow.value = null;
  multiMenuOpen.value = true;
  await nextTick();
  const anchor = multiBtnRef.value;
  const menu = multiMenuRef.value;
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    const menuW = menu?.offsetWidth || 350;
    const menuH = menu?.offsetHeight || 200;
    const pad = 8;
    const left = Math.min(Math.max(pad, rect.right - menuW), window.innerWidth - menuW - pad);
    const top = rect.bottom + 4 + menuH <= window.innerHeight - pad
      ? rect.bottom + 4
      : Math.max(pad, rect.top - menuH - 4);
    multiMenuPos.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  }
}

function openDetail(item: ZentaoBindingItem): void {
  if (!item) return;
  multiMenuOpen.value = false;
  repoStore.taskDetailItem = item;
}

function openStartModal(item: ZentaoBindingItem): void {
  if (!item) return;
  multiMenuOpen.value = false;
  repoStore.taskCompleteTarget = {
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
    item,
    mode: 'start',
  };
}

function openCompleteModal(item: ZentaoBindingItem): void {
  if (!item) return;
  multiMenuOpen.value = false;
  repoStore.taskCompleteTarget = {
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
    item,
    mode: 'complete',
  };
}

function resolveTaskBindingForBugs(bugs: RelatedBugItem[], fallback: ZentaoBindingItem): ZentaoBindingItem {
  if (!bugs.length) return fallback;
  const matched = new Map<string, ZentaoBindingItem>();
  for (const bug of bugs) {
    const byId = boundRows.value.find((r) => r.item.type === 'bug' && String(r.item.id) === String(bug.id))?.item;
    if (byId) {
      matched.set(byId.key, byId);
      continue;
    }
    if (bug.story) {
      const byStory = boundRows.value.find((r) => r.item.story && String(r.item.story) === String(bug.story))?.item;
      if (byStory) matched.set(byStory.key, byStory);
    }
  }
  if (matched.size === 1) {
    return Array.from(matched.values())[0];
  }
  return fallback;
}

async function runFixBugs(item: ZentaoBindingItem, bugs: RelatedBugItem[]): Promise<void> {
  multiMenuOpen.value = false;
  bugMenuOpen.value = false;
  activeBugRow.value = null;
  if (fixingBugKey.value || !bugs.length) return;
  const targetTask = resolveTaskBindingForBugs(bugs, item);
  fixingBugKey.value = targetTask.key || String(targetTask.id || 'bug');
  try {
    await triggerFixBugWithSkill({
      bugs,
      workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
      branch: props.branch,
      binding: targetTask,
      isCurrentWorkspace: effectiveIsCurrentWorkspace.value,
    });
  } finally {
    fixingBugKey.value = '';
  }
}

async function handleFixBugClick(item: ZentaoBindingItem, bugs: RelatedBugItem[], ev: MouseEvent): Promise<void> {
  if (fixingBugKey.value || !bugs.length) return;
  multiMenuOpen.value = false;
  if (bugs.length === 1) {
    await runFixBugs(item, [bugs[0]]);
    return;
  }
  if (bugMenuOpen.value && activeBugRow.value?.item.key === item.key) {
    bugMenuOpen.value = false;
    activeBugRow.value = null;
    return;
  }
  const anchor = ev.currentTarget as HTMLElement | null;
  activeBugRow.value = { item, bugs };
  bugMenuOpen.value = true;
  await nextTick();
  const menu = bugMenuRef.value;
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    const menuW = menu?.offsetWidth || 300;
    const menuH = menu?.offsetHeight || 160;
    const pad = 8;
    const left = Math.min(Math.max(pad, rect.right - menuW), window.innerWidth - menuW - pad);
    const top = rect.bottom + 4 + menuH <= window.innerHeight - pad
      ? rect.bottom + 4
      : Math.max(pad, rect.top - menuH - 4);
    bugMenuPos.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  }
}

function handleDocMouseDown(e: MouseEvent): void {
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (bugMenuOpen.value && !bugMenuRef.value?.contains(t) && !t.closest('.zt-fix-bug-btn')) {
    bugMenuOpen.value = false;
    activeBugRow.value = null;
  }
  if (multiMenuOpen.value && !multiMenuRef.value?.contains(t) && !multiBtnRef.value?.contains(t)) {
    multiMenuOpen.value = false;
  }
}

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (bugMenuOpen.value) {
      bugMenuOpen.value = false;
      activeBugRow.value = null;
    }
    if (multiMenuOpen.value) {
      multiMenuOpen.value = false;
    }
  }
}

function handleScroll(): void {
  if (bugMenuOpen.value) {
    bugMenuOpen.value = false;
    activeBugRow.value = null;
  }
  if (multiMenuOpen.value) {
    multiMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener('mousedown', handleDocMouseDown);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('scroll', handleScroll, true);
});

onUnmounted(() => {
  document.removeEventListener('mousedown', handleDocMouseDown);
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('scroll', handleScroll, true);
});
</script>

<template>
  <div v-if="branch && (primaryRow || showUnbound)" class="zt-strip-wrap" :class="{ 'is-compact': compact }">
    <div v-if="!primaryRow" class="zt-strip">
      <button
        type="button"
        class="zt-trigger is-unbound"
        :class="{ 'is-open': isPickerOpen }"
        data-tip="点击关联研发任务或缺陷（支持多选）"
        @click.stop="handleOpenPicker"
      >
        <span class="zt-title">关联研发任务</span>
        <ChevronIcon :collapsed="!isPickerOpen" variant="inline" :size="11" />
      </button>
    </div>

    <div v-else class="zt-strip">
      <button
        ref="triggerBtnRef"
        type="button"
        class="zt-trigger is-bound"
        :class="{ 'is-bug': primaryRow.item.type === 'bug', 'is-open': isPickerOpen }"
        :data-tip="`${primaryRow.displayId} ${primaryRow.item.title || ''}（点击多选管理或解绑）`"
        @click.stop="handleOpenPicker"
      >
        <span class="zt-id-tag">{{ primaryRow.displayId }}</span>
        <span class="zt-title">{{ primaryRow.item.title || primaryRow.displayId }}</span>
        <span v-if="primaryRow.backendShort" class="zt-backend-pill" :data-tip="`对应后端：${primaryRow.item.backendName}`">后端:{{ primaryRow.backendShort }}</span>
        <span v-if="primaryRow.item.statusLabel" class="zt-status" :class="`st-${primaryRow.item.status || ''}`">
          {{ primaryRow.item.statusLabel }}
        </span>
        <ChevronIcon :collapsed="!isPickerOpen" variant="inline" :size="11" />
      </button>

      <button type="button" class="zt-open-btn" data-tip="查看任务与需求明细" aria-label="查看任务与需求明细" @click.stop="openDetail(primaryRow.item)">
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 1.8h6.2L13 5.6v8.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path d="M9 1.8v4h4"/><path d="M4.8 9h5.4M4.8 11.8h3.6"/></svg>
      </button>
      <button
        v-if="primaryRow.flowAction === 'start'"
        type="button"
        class="zt-open-btn is-start"
        :data-tip="primaryRow.item.type === 'bug' ? '开始修复' : primaryRow.item.status === 'pause' ? '继续任务' : '开始任务'"
        aria-label="开始任务"
        @click.stop="openStartModal(primaryRow.item)"
      >
        <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor"><path d="M3.8 2.4a.9.9 0 0 1 1.4-.75l8.4 5.6a.9.9 0 0 1 0 1.5l-8.4 5.6A.9.9 0 0 1 3.8 13.6V2.4z"/></svg>
      </button>
      <button
        v-else-if="primaryRow.flowAction === 'complete'"
        type="button"
        class="zt-open-btn is-complete"
        :data-tip="primaryRow.item.type === 'bug' ? '提交复测' : '完成任务'"
        aria-label="完成任务"
        @click.stop="openCompleteModal(primaryRow.item)"
      >
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8.4l3.8 3.8 7.8-8.2"/></svg>
      </button>
      <button
        v-if="primaryRow.item.url"
        type="button"
        class="zt-open-btn"
        :data-tip="primaryRow.item.type === 'bug' ? '在浏览器打开对应缺陷页面' : '在浏览器打开对应任务页面'"
        aria-label="在浏览器打开对应任务页面"
        @click.stop="openExternalUrl(primaryRow.item.url!)"
      >
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3h7.5v7.5"/><path d="M13 3L3 13"/></svg>
      </button>

      <button
        v-if="extraCount > 0"
        ref="multiBtnRef"
        type="button"
        class="zt-more-tasks-btn"
        :class="{ 'is-open': multiMenuOpen }"
        :data-tip="multiBtnTooltip"
        @click.stop="toggleMultiMenu"
      >
        <span>+{{ extraCount }}</span>
        <ChevronIcon :collapsed="!multiMenuOpen" variant="inline" :size="10" />
      </button>

      <button
        v-if="canFixBug && allPendingBugs.length > 0"
        type="button"
        class="zt-fix-bug-btn"
        :class="{ 'is-open': bugMenuOpen, 'is-loading': Boolean(fixingBugKey) }"
        :disabled="Boolean(fixingBugKey)"
        :data-tip="getFixBugTooltip(allPendingBugs)"
        @click.stop="handleFixBugClick(primaryRow.item, allPendingBugs, $event)"
      >
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5.5 5.5A2.5 2.5 0 0 1 10.5 5.5v4a2.5 2.5 0 0 1-5 0v-4z" />
          <path d="M6.3 3.2L5 1.8M9.7 3.2L11 1.8M2.5 6.5h3M10.5 6.5h3M2.5 9.5h3M10.5 9.5h3" />
        </svg>
        <span>解决 Bug</span>
        <span v-if="allPendingBugs.length > 1" class="zt-bug-count">{{ allPendingBugs.length }}</span>
        <ChevronIcon v-if="allPendingBugs.length > 1" :collapsed="!bugMenuOpen" variant="inline" :size="10" />
      </button>
    </div>
  </div>

  <Teleport to="body">
    <div v-if="multiMenuOpen && sortedBoundRows.length > 1" ref="multiMenuRef" class="ctx-menu gb-more-menu zt-multi-menu" :style="multiMenuPos">
      <div class="zt-multi-menu-head">
        <span>已关联任务（{{ sortedBoundRows.length }}）</span>
        <button type="button" class="zt-multi-manage-link" @click="openPickerFromMultiMenu">管理多选</button>
      </div>
      <div class="zt-multi-menu-list">
        <div
          v-for="row in sortedBoundRows"
          :key="row.item.key"
          class="zt-multi-item"
          :class="{ 'is-bug': row.item.type === 'bug' }"
        >
          <div class="zt-multi-item-top">
            <span class="zt-multi-item-code" :class="{ 'is-bug': row.item.type === 'bug' }">{{ row.displayId }}</span>
            <span v-if="row.item.statusLabel" class="zt-status" :class="`st-${row.item.status || ''}`">{{ row.item.statusLabel }}</span>
            <span v-if="row.backendShort" class="zt-backend-pill" :title="`对应后端：${row.item.backendName}`">后端:{{ row.backendShort }}</span>
            <div class="zt-multi-item-actions">
              <button type="button" class="zt-open-btn" title="查看任务与需求明细" @click.stop="openDetail(row.item)">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 1.8h6.2L13 5.6v8.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path d="M9 1.8v4h4"/><path d="M4.8 9h5.4M4.8 11.8h3.6"/></svg>
              </button>
              <button
                v-if="row.flowAction === 'start'"
                type="button"
                class="zt-open-btn is-start"
                :title="row.item.type === 'bug' ? '开始修复' : row.item.status === 'pause' ? '继续任务' : '开始任务'"
                @click.stop="openStartModal(row.item)"
              >
                <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor"><path d="M3.8 2.4a.9.9 0 0 1 1.4-.75l8.4 5.6a.9.9 0 0 1 0 1.5l-8.4 5.6A.9.9 0 0 1 3.8 13.6V2.4z"/></svg>
              </button>
              <button
                v-else-if="row.flowAction === 'complete'"
                type="button"
                class="zt-open-btn is-complete"
                :title="row.item.type === 'bug' ? '提交复测' : '完成任务'"
                @click.stop="openCompleteModal(row.item)"
              >
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8.4l3.8 3.8 7.8-8.2"/></svg>
              </button>
              <button
                v-if="row.item.url"
                type="button"
                class="zt-open-btn"
                :title="row.item.type === 'bug' ? '在浏览器打开对应缺陷页面' : '在浏览器打开对应任务页面'"
                @click.stop="openExternalUrl(row.item.url!)"
              >
                <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3h7.5v7.5"/><path d="M13 3L3 13"/></svg>
              </button>
              <button
                v-if="canFixBug && row.pendingBugs.length > 0"
                type="button"
                class="zt-fix-bug-btn is-mini"
                :disabled="Boolean(fixingBugKey)"
                :title="getFixBugTooltip(row.pendingBugs)"
                @click.stop="handleFixBugClick(row.item, row.pendingBugs, $event)"
              >
                <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5.5 5.5A2.5 2.5 0 0 1 10.5 5.5v4a2.5 2.5 0 0 1-5 0v-4z" />
                  <path d="M6.3 3.2L5 1.8M9.7 3.2L11 1.8M2.5 6.5h3M10.5 6.5h3M2.5 9.5h3M10.5 9.5h3" />
                </svg>
                <span>Bug</span>
                <span v-if="row.pendingBugs.length > 1" class="zt-bug-count">{{ row.pendingBugs.length }}</span>
              </button>
            </div>
          </div>
          <div class="zt-multi-item-title" :title="row.item.title || row.displayId">{{ row.item.title || row.displayId }}</div>
        </div>
      </div>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="bugMenuOpen && activeBugRow && activeBugRow.bugs.length > 1" ref="bugMenuRef" class="ctx-menu gb-more-menu zt-bug-menu" :style="bugMenuPos">
      <div class="zt-bug-menu-head">
        <span>选择要修复的缺陷（{{ activeBugRow.bugs.length }}）</span>
        <span class="zt-bug-menu-target">{{ effectiveIsCurrentWorkspace ? '发至当前对话' : '新建工作树会话' }}</span>
      </div>
      <div class="zt-bug-menu-list">
        <button
          v-for="bug in activeBugRow.bugs"
          :key="bug.id"
          type="button"
          class="ctx-item zt-bug-menu-item"
          :title="`${bug.displayId} ${bug.title}${bug.assigneeName ? `（${bug.assigneeName}）` : ''}`"
          @click="runFixBugs(activeBugRow.item, [bug])"
        >
          <div class="zt-bug-item-top">
            <span class="zt-bug-item-code">{{ bug.displayId }}</span>
            <span class="zt-bug-item-state" :class="bug.rawState === 'in_progress' ? 'is-doing' : 'is-triage'">
              {{ bug.statusLabel }}
            </span>
            <span v-if="bug.assigneeName" class="zt-bug-item-who" :class="{ 'is-me': isAssignedToSelf(bug) }">
              {{ isAssignedToSelf(bug) ? '我' : shortPersonName(bug.assigneeName) }}
            </span>
          </div>
          <div class="zt-bug-item-title">{{ bug.title }}</div>
        </button>
      </div>
      <div class="zt-bug-menu-foot">
        <button type="button" class="ctx-item primary zt-bug-fix-all" @click="runFixBugs(activeBugRow.item, activeBugRow.bugs)">
          <span>全部一起修复（{{ activeBugRow.bugs.length }} 个）</span>
          <span class="ctx-sub">自动修复</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.zt-strip-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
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
.zt-strip-wrap.is-compact .zt-trigger {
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
.zt-strip-wrap.is-compact .zt-open-btn {
  width: 18px;
  height: 18px;
}
.zt-fix-bug-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, #f43f5e 42%, transparent);
  background: color-mix(in srgb, #f43f5e 14%, transparent);
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
  transition: background-color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease), color 0.14s var(--gb-ease);
}
.zt-fix-bug-btn:hover:not(:disabled),
.zt-fix-bug-btn.is-open {
  background: color-mix(in srgb, #f43f5e 22%, transparent);
  border-color: color-mix(in srgb, #f43f5e 66%, transparent);
  color: color-mix(in srgb, #f43f5e 94%, var(--gb-fg));
}
.zt-fix-bug-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.zt-bug-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 14px;
  padding: 0 4px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  font-family: var(--gb-font-mono);
  background: color-mix(in srgb, #f43f5e 26%, transparent);
  color: inherit;
}
.zt-strip-wrap.is-compact .zt-fix-bug-btn {
  height: 19px;
  padding: 0 6px;
  font-size: 10.5px;
}
.zt-more-tasks-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 20px;
  padding: 0 6px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--gb-font-mono);
  cursor: pointer;
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, #6366f1 40%, transparent);
  background: color-mix(in srgb, #6366f1 14%, transparent);
  color: color-mix(in srgb, #6366f1 84%, var(--gb-fg));
  transition: background-color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease), color 0.14s var(--gb-ease);
}
.zt-more-tasks-btn:hover,
.zt-more-tasks-btn.is-open {
  background: color-mix(in srgb, #6366f1 24%, transparent);
  border-color: color-mix(in srgb, #6366f1 64%, transparent);
  color: var(--gb-fg);
}
.zt-strip-wrap.is-compact .zt-more-tasks-btn {
  height: 18px;
  padding: 0 5px;
  font-size: 10px;
}
</style>

<style>
.zt-multi-menu {
  width: 360px;
  max-width: calc(100vw - 16px);
  padding: 6px;
}
.zt-multi-menu-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px 6px;
  font-size: 11px;
  color: var(--gb-muted);
  border-bottom: 1px solid var(--gb-border);
  margin-bottom: 4px;
}
.zt-multi-manage-link {
  border: none;
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
  color: var(--gb-primary-text);
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 0.12s var(--gb-ease);
}
.zt-multi-manage-link:hover {
  background: color-mix(in srgb, var(--gb-primary) 24%, transparent);
}
.zt-multi-menu-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 280px;
  overflow-y: auto;
}
.zt-multi-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 3%, transparent);
}
.zt-multi-item.is-bug {
  border-color: color-mix(in srgb, #f43f5e 30%, transparent);
  background: color-mix(in srgb, #f43f5e 6%, transparent);
}
.zt-multi-item-top {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.zt-multi-item-code {
  font-family: var(--gb-font-mono);
  font-weight: 600;
  font-size: 11px;
  color: color-mix(in srgb, #6366f1 82%, var(--gb-fg));
  flex-shrink: 0;
}
.zt-multi-item-code.is-bug {
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
}
.zt-multi-item-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.zt-multi-item-title {
  font-size: 11.5px;
  color: var(--gb-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.zt-multi-menu .zt-status {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  flex-shrink: 0;
  line-height: 1.55;
  background: color-mix(in srgb, var(--gb-fg) 10%, transparent);
  color: var(--gb-muted);
}
.zt-multi-menu .zt-status.st-doing,
.zt-multi-menu .zt-status.st-active {
  background: rgba(32, 128, 240, 0.14);
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
}
.zt-multi-menu .zt-status.st-done,
.zt-multi-menu .zt-status.st-resolved {
  background: rgba(24, 160, 88, 0.14);
  color: color-mix(in srgb, var(--gb-green) 84%, var(--gb-fg));
}
.zt-multi-menu .zt-status.st-wait,
.zt-multi-menu .zt-status.st-pause {
  background: rgba(240, 160, 32, 0.14);
  color: color-mix(in srgb, var(--gb-amber) 72%, var(--gb-fg));
}
.zt-multi-menu .zt-backend-pill {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  line-height: 1.55;
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: rgba(6, 182, 212, 0.14);
  color: color-mix(in srgb, #0891b2 78%, var(--gb-fg));
}
.zt-multi-menu .zt-open-btn {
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
}
.zt-multi-menu .zt-open-btn:hover {
  color: var(--gb-primary-text);
  border-color: color-mix(in srgb, var(--gb-primary) 46%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 12%, transparent);
}
.zt-multi-menu .zt-open-btn.is-start {
  color: var(--gb-primary-text);
  border-color: color-mix(in srgb, var(--gb-primary) 38%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 10%, transparent);
}
.zt-multi-menu .zt-open-btn.is-complete {
  color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg));
  border-color: color-mix(in srgb, var(--gb-green) 36%, transparent);
  background: color-mix(in srgb, var(--gb-green) 10%, transparent);
}
.zt-multi-menu .zt-fix-bug-btn.is-mini {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, #f43f5e 42%, transparent);
  background: color-mix(in srgb, #f43f5e 14%, transparent);
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
}
.zt-multi-menu .zt-fix-bug-btn.is-mini:hover:not(:disabled) {
  background: color-mix(in srgb, #f43f5e 24%, transparent);
  border-color: color-mix(in srgb, #f43f5e 66%, transparent);
}
.zt-multi-menu .zt-fix-bug-btn.is-mini .zt-bug-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 14px;
  height: 13px;
  padding: 0 3px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 600;
  font-family: var(--gb-font-mono);
  background: color-mix(in srgb, #f43f5e 26%, transparent);
}
.zt-bug-menu {
  width: 310px;
  max-width: calc(100vw - 16px);
  padding: 6px;
}
.zt-bug-menu-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 6px 6px;
  font-size: 11px;
  color: var(--gb-muted);
  border-bottom: 1px solid var(--gb-border);
  margin-bottom: 4px;
}
.zt-bug-menu-target {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
  color: var(--gb-primary-text);
  flex-shrink: 0;
}
.zt-bug-menu-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 240px;
  overflow-y: auto;
}
.zt-bug-menu-item {
  display: flex !important;
  flex-direction: column;
  align-items: flex-start !important;
  gap: 3px;
  padding: 6px 8px !important;
  text-align: left;
  width: 100%;
}
.zt-bug-item-top {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-width: 0;
}
.zt-bug-item-code {
  font-family: var(--gb-font-mono);
  font-weight: 600;
  font-size: 11px;
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
  flex-shrink: 0;
}
.zt-bug-item-state {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  line-height: 1.5;
  flex-shrink: 0;
}
.zt-bug-item-state.is-doing {
  background: rgba(32, 128, 240, 0.14);
  color: color-mix(in srgb, var(--gb-primary) 82%, var(--gb-fg));
}
.zt-bug-item-state.is-triage {
  background: rgba(240, 160, 32, 0.14);
  color: color-mix(in srgb, var(--gb-amber) 76%, var(--gb-fg));
}
.zt-bug-item-who {
  margin-left: auto;
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  line-height: 1.5;
  background: color-mix(in srgb, var(--gb-fg) 8%, transparent);
  color: var(--gb-muted);
  max-width: 84px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.zt-bug-item-who.is-me {
  background: color-mix(in srgb, #f43f5e 16%, transparent);
  color: color-mix(in srgb, #f43f5e 86%, var(--gb-fg));
  font-weight: 600;
}
.zt-bug-item-title {
  font-size: 11.5px;
  color: var(--gb-fg);
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.zt-bug-menu-foot {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--gb-border);
}
.zt-bug-fix-all {
  width: 100%;
}
</style>
