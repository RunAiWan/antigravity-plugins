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

const SHOW_FIX_BUG_ACTIONS = true;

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
  if (item.type === 'bug') return st === 'active' ? 10 : 11;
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

const boundTaskRows = computed(() =>
  boundRows.value.filter((r) => r.item.type !== 'bug').sort((a, b) => a.rank - b.rank),
);

const boundBugRows = computed(() =>
  boundRows.value.filter((r) => r.item.type === 'bug').sort((a, b) => a.rank - b.rank),
);

const boundBugIdSet = computed(() => {
  const s = new Set<string>();
  for (const r of boundBugRows.value) {
    if (r.item.id) s.add(String(r.item.id));
    if (r.item.code) s.add(String(r.item.code));
  }
  return s;
});

function getUnlistedTaskBugs(bugs: RelatedBugItem[]): RelatedBugItem[] {
  const listed = boundBugIdSet.value;
  return bugs.filter((b) => !listed.has(String(b.id || '')) && !listed.has(String(b.code || '')));
}

function bindingItemToRelatedBug(item: ZentaoBindingItem): RelatedBugItem {
  return {
    id: String(item.id || ''),
    code: String(item.code || item.displayId || ''),
    displayId: getDisplayId(item),
    title: String(item.title || getDisplayId(item)),
    status: String(item.status || 'active'),
    statusLabel: String(item.statusLabel || '待处理'),
    rawState: String(item.rawState || ''),
    assigneeId: String(item.assigneeId || ''),
    assigneeName: String(item.assigneeName || ''),
    story: String(item.story || ''),
    projectId: String(item.projectId || ''),
    url: String(item.url || ''),
  };
}

const sortedBoundRows = computed(() => [...boundTaskRows.value, ...boundBugRows.value]);

const hasMixedBoundTypes = computed(() => boundTaskRows.value.length > 0 && boundBugRows.value.length > 0);

const multiMenuHeading = computed(() => {
  const tCnt = boundTaskRows.value.length;
  const bCnt = boundBugRows.value.length;
  if (tCnt > 0 && bCnt > 0) return `已关联（${tCnt} 任务 · ${bCnt} 缺陷）`;
  if (bCnt > 0) return `已关联缺陷（${bCnt}）`;
  return `已关联任务（${tCnt}）`;
});

const primaryRow = computed(() => boundTaskRows.value[0] || boundBugRows.value[0] || null);
const extraCount = computed(() => Math.max(0, boundRows.value.length - 1));

const allPendingBugs = computed<RelatedBugItem[]>(() => {
  const merged: RelatedBugItem[] = [];
  const seen = new Set<string>();
  const sources = boundRows.value.flatMap((r) => r.pendingBugs);
  const topBugs = Array.isArray(props.binding?.relatedBugs) ? props.binding!.relatedBugs : [];
  for (const bug of [...sources, ...topBugs]) {
    if (!bug || !(bug.code || bug.displayId || bug.id)) continue;
    if (!isAssignedToCurrentUser(bug)) continue;
    const bid = String(bug.id || bug.code || bug.displayId);
    if (seen.has(bid)) continue;
    seen.add(bid);
    merged.push(bug);
  }
  return merged.sort((a, b) =>
    String(a.displayId || a.code || a.id).localeCompare(String(b.displayId || b.code || b.id), undefined, { numeric: true }),
  );
});

const multiBtnTooltip = computed(() => {
  if (boundRows.value.length <= 1) return '';
  const tCnt = boundTaskRows.value.length;
  const bCnt = boundBugRows.value.length;
  const head = tCnt > 0 && bCnt > 0
    ? `共关联 ${tCnt} 个任务、${bCnt} 个缺陷（点击展开逐条操作）`
    : bCnt > 0
      ? `共关联 ${bCnt} 个缺陷（点击展开逐条操作）`
      : `共关联 ${tCnt} 个任务（点击展开逐条操作）`;
  const lines = [head];
  const formatRow = (r: (typeof boundRows.value)[number], idx: number) => {
    const title = String(r.item.title || '').trim();
    const shortTitle = title.length > 48 ? `${title.slice(0, 48)}…` : title;
    const st = r.item.statusLabel ? `[${r.item.statusLabel}]` : '';
    return `${idx + 1}. ${r.displayId}${st ? ` ${st}` : ''}${shortTitle ? ` ${shortTitle}` : ''}`;
  };
  if (tCnt > 0 && bCnt > 0) {
    lines.push('【研发任务】');
    boundTaskRows.value.forEach((r, i) => lines.push(formatRow(r, i)));
    lines.push('【缺陷 / Bug】');
    boundBugRows.value.forEach((r, i) => lines.push(formatRow(r, i)));
  } else {
    sortedBoundRows.value.forEach((r, i) => lines.push(formatRow(r, i)));
  }
  return lines.join('\n');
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

function isTriageBug(b: ZentaoBindingItem | null | undefined): boolean {
  if (!b || b.type !== 'bug') return false;
  return String(b.rawState || '').toLowerCase() === 'triage' || ['待处理', '待分派'].includes(String(b.statusLabel || '').trim());
}

function isAssignedToCurrentUser(b: ZentaoBindingItem | RelatedBugItem | null | undefined): boolean {
  const selfId = selfAssigneeId.value;
  const aid = String(b?.assigneeId || '').trim();
  if (selfId && aid && aid !== selfId) return false;
  return true;
}

function isReassignedToOther(b: ZentaoBindingItem | null | undefined): boolean {
  return Boolean(b && b.type === 'bug' && !isAssignedToCurrentUser(b) && b.assigneeName);
}

function canReassignBug(b: ZentaoBindingItem | null | undefined): boolean {
  if (!b || b.type !== 'bug') return false;
  return b.provider === 'devcollab' && b.status === 'active' && isAssignedToCurrentUser(b);
}

function getFlowAction(b: ZentaoBindingItem | null | undefined): 'start' | 'complete' | '' {
  if (!b || !['devcollab', 'zentao'].includes(b.provider)) return '';
  if (b.type === 'bug') {
    return b.status === 'active' && isAssignedToCurrentUser(b) ? 'complete' : '';
  }
  if (b.status === 'wait' || b.status === 'pause') return 'start';
  if (b.status === 'doing') return 'complete';
  return '';
}

function getFixBugTooltip(bugs: RelatedBugItem[]): string {
  if (!bugs.length) return '';
  const targetDesc = effectiveIsCurrentWorkspace.value ? '当前对话' : '新建工作树会话';
  const sorted = [...bugs].sort((a, b) =>
    String(a.displayId || a.code || a.id).localeCompare(String(b.displayId || b.code || b.id), undefined, { numeric: true }),
  );
  const actionTip = sorted.length === 1
    ? `点击在${targetDesc}触发修复`
    : `点击选择并在${targetDesc}触发修复`;
  const lines = [`指派给我的待处理缺陷（${sorted.length} 个）· ${actionTip}`];
  const maxShow = 8;
  sorted.slice(0, maxShow).forEach((b, idx) => {
    const title = String(b.title || '').trim();
    const shortTitle = title.length > 56 ? `${title.slice(0, 56)}…` : title;
    const st = b.statusLabel ? `[${b.statusLabel}]` : '';
    lines.push(`${idx + 1}. ${b.displayId}${st ? ` ${st}` : ''}${shortTitle ? ` ${shortTitle}` : ''}`);
  });
  if (sorted.length > maxShow) {
    lines.push(`… 其余 ${sorted.length - maxShow} 个请点击展开查看`);
  }
  return lines.join('\n');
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
  bugMenuOpen.value = false;
  activeBugRow.value = null;
  repoStore.taskDetailItem = item;
}

function openBugDetail(bug: RelatedBugItem, parentTask?: ZentaoBindingItem | null): void {
  if (!bug?.id) return;
  multiMenuOpen.value = false;
  bugMenuOpen.value = false;
  activeBugRow.value = null;
  repoStore.taskDetailItem = {
    key: `dc:bug:${bug.id}`,
    provider: 'devcollab',
    type: 'bug',
    id: bug.id,
    code: bug.code || bug.displayId || '',
    displayId: bug.displayId || bug.code || String(bug.id).slice(0, 8),
    title: bug.title || bug.displayId || '',
    status: bug.status || 'active',
    statusLabel: bug.statusLabel || '待处理',
    rawState: bug.rawState || '',
    story: bug.story || parentTask?.story || '',
    storyCode: parentTask?.storyCode || '',
    storyTitle: parentTask?.storyTitle || '',
    projectId: bug.projectId || parentTask?.projectId || '',
    assigneeId: bug.assigneeId || '',
    assigneeName: bug.assigneeName || '',
    url: bug.url || parentTask?.url || '',
  };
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

function openReassignModal(item: ZentaoBindingItem): void {
  if (!item) return;
  multiMenuOpen.value = false;
  repoStore.taskCompleteTarget = {
    branch: props.branch,
    workspace: props.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace,
    item,
    mode: 'reassign',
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
        v-if="canReassignBug(primaryRow.item)"
        type="button"
        class="zt-open-btn is-reassign"
        data-tip="改派缺陷"
        aria-label="改派缺陷"
        @click.stop="openReassignModal(primaryRow.item)"
      >
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="5" r="2.4"/><path d="M1.8 13.2c.4-2.1 2-3.4 4.2-3.4s3.8 1.3 4.2 3.4"/><path d="M10.5 6.5h4M12.6 4.4l2 2.1-2 2.1"/></svg>
      </button>
      <button
        v-if="primaryRow.flowAction === 'start'"
        type="button"
        class="zt-open-btn is-start"
        :data-tip="primaryRow.item.status === 'pause' ? '继续任务' : '开始任务'"
        aria-label="开始任务"
        @click.stop="openStartModal(primaryRow.item)"
      >
        <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor"><path d="M3.8 2.4a.9.9 0 0 1 1.4-.75l8.4 5.6a.9.9 0 0 1 0 1.5l-8.4 5.6A.9.9 0 0 1 3.8 13.6V2.4z"/></svg>
      </button>
      <button
        v-else-if="primaryRow.flowAction === 'complete'"
        type="button"
        class="zt-open-btn is-complete"
        :data-tip="primaryRow.item.type === 'bug' ? (isTriageBug(primaryRow.item) ? '解决缺陷' : '提交复测') : '完成任务'"
        :aria-label="primaryRow.item.type === 'bug' ? (isTriageBug(primaryRow.item) ? '解决缺陷' : '提交复测') : '完成任务'"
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
        v-if="SHOW_FIX_BUG_ACTIONS && canFixBug && allPendingBugs.length > 0"
        type="button"
        class="zt-fix-bug-btn"
        :class="{ 'is-open': bugMenuOpen, 'is-loading': Boolean(fixingBugKey) }"
        :disabled="Boolean(fixingBugKey)"
        :data-tip="getFixBugTooltip(allPendingBugs)"
        @click.stop="handleFixBugClick(primaryRow.item, allPendingBugs, $event)"
      >
        <svg class="zt-bug-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5.5 6.6A2.5 2.5 0 0 1 10.5 6.6v4a2.5 2.5 0 0 1-5 0v-4z" />
          <path d="M6.3 4.3L5 2.9M9.7 4.3L11 2.9M2.5 7.6h3M10.5 7.6h3M2.5 10.6h3M10.5 10.6h3" />
        </svg>
        <span class="zt-fix-bug-label">解决 Bug</span>
        <span v-if="allPendingBugs.length > 1" class="zt-bug-count">{{ allPendingBugs.length }}</span>
        <ChevronIcon v-if="allPendingBugs.length > 1" :collapsed="!bugMenuOpen" variant="inline" :size="10" />
      </button>
    </div>
  </div>

  <Teleport to="body">
    <div v-if="multiMenuOpen && sortedBoundRows.length > 1" ref="multiMenuRef" class="ctx-menu gb-more-menu zt-multi-menu" :style="multiMenuPos">
      <div class="zt-multi-menu-head">
        <span>{{ multiMenuHeading }}</span>
        <button type="button" class="zt-multi-manage-link" data-tip="打开选择器增删当前分支关联的任务与缺陷" @click="openPickerFromMultiMenu">管理多选</button>
      </div>
      <div class="zt-multi-menu-list">
        <template v-if="boundTaskRows.length > 0">
          <div v-if="hasMixedBoundTypes" class="zt-multi-group-label is-task">
            <span class="zt-multi-group-dot"></span>
            <span>研发任务（{{ boundTaskRows.length }}）</span>
          </div>
          <div
            v-for="row in boundTaskRows"
            :key="row.item.key"
            class="zt-multi-item"
          >
            <div class="zt-multi-item-top">
              <span class="zt-multi-item-code">{{ row.displayId }}</span>
              <span v-if="row.item.statusLabel" class="zt-status" :class="`st-${row.item.status || ''}`">{{ row.item.statusLabel }}</span>
              <span v-if="row.backendShort" class="zt-backend-pill" :data-tip="`对应后端：${row.item.backendName}`">后端:{{ row.backendShort }}</span>
              <div class="zt-multi-item-actions">
                <button type="button" class="zt-open-btn" data-tip="查看任务与需求明细" aria-label="查看任务与需求明细" @click.stop="openDetail(row.item)">
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 1.8h6.2L13 5.6v8.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path d="M9 1.8v4h4"/><path d="M4.8 9h5.4M4.8 11.8h3.6"/></svg>
                </button>
                <button
                  v-if="row.flowAction === 'start'"
                  type="button"
                  class="zt-open-btn is-start"
                  :data-tip="row.item.status === 'pause' ? '继续任务' : '开始任务'"
                  :aria-label="row.item.status === 'pause' ? '继续任务' : '开始任务'"
                  @click.stop="openStartModal(row.item)"
                >
                  <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor"><path d="M3.8 2.4a.9.9 0 0 1 1.4-.75l8.4 5.6a.9.9 0 0 1 0 1.5l-8.4 5.6A.9.9 0 0 1 3.8 13.6V2.4z"/></svg>
                </button>
                <button
                  v-else-if="row.flowAction === 'complete'"
                  type="button"
                  class="zt-open-btn is-complete"
                  data-tip="完成任务"
                  aria-label="完成任务"
                  @click.stop="openCompleteModal(row.item)"
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8.4l3.8 3.8 7.8-8.2"/></svg>
                </button>
                <button
                  v-if="row.item.url"
                  type="button"
                  class="zt-open-btn"
                  data-tip="在浏览器打开对应任务页面"
                  aria-label="在浏览器打开对应任务页面"
                  @click.stop="openExternalUrl(row.item.url!)"
                >
                  <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3h7.5v7.5"/><path d="M13 3L3 13"/></svg>
                </button>
                <button
                  v-if="SHOW_FIX_BUG_ACTIONS && canFixBug && getUnlistedTaskBugs(row.pendingBugs).length > 0"
                  type="button"
                  class="zt-fix-bug-btn is-mini"
                  :disabled="Boolean(fixingBugKey)"
                  :data-tip="getFixBugTooltip(getUnlistedTaskBugs(row.pendingBugs))"
                  @click.stop="handleFixBugClick(row.item, getUnlistedTaskBugs(row.pendingBugs), $event)"
                >
                  <svg class="zt-bug-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5.5 6.6A2.5 2.5 0 0 1 10.5 6.6v4a2.5 2.5 0 0 1-5 0v-4z" />
                    <path d="M6.3 4.3L5 2.9M9.7 4.3L11 2.9M2.5 7.6h3M10.5 7.6h3M2.5 10.6h3M10.5 10.6h3" />
                  </svg>
                  <span class="zt-fix-bug-label">Bug</span>
                  <span v-if="getUnlistedTaskBugs(row.pendingBugs).length > 1" class="zt-bug-count">{{ getUnlistedTaskBugs(row.pendingBugs).length }}</span>
                </button>
              </div>
            </div>
            <div class="zt-multi-item-title" data-tip-overflow :data-tip="row.item.title || row.displayId">{{ row.item.title || row.displayId }}</div>
          </div>
        </template>

        <template v-if="boundBugRows.length > 0">
          <div v-if="hasMixedBoundTypes" class="zt-multi-group-label is-bug">
            <span class="zt-multi-group-dot"></span>
            <span>缺陷 / Bug（{{ boundBugRows.length }}）</span>
          </div>
          <div
            v-for="row in boundBugRows"
            :key="row.item.key"
            class="zt-multi-item is-bug"
          >
            <div class="zt-multi-item-top">
              <span class="zt-multi-item-code is-bug">{{ row.displayId }}</span>
              <span v-if="row.item.statusLabel" class="zt-status" :class="`st-${row.item.status || ''}`">{{ row.item.statusLabel }}</span>
              <span
                v-if="isReassignedToOther(row.item)"
                class="zt-reassigned-pill"
                :data-tip="`已改派给 ${row.item.assigneeName}`"
              >已转:{{ shortPersonName(row.item.assigneeName) }}</span>
              <span v-if="row.backendShort" class="zt-backend-pill" :data-tip="`对应后端：${row.item.backendName}`">后端:{{ row.backendShort }}</span>
              <div class="zt-multi-item-actions">
                <button type="button" class="zt-open-btn" data-tip="查看缺陷与需求明细" aria-label="查看缺陷与需求明细" @click.stop="openDetail(row.item)">
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 1.8h6.2L13 5.6v8.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path d="M9 1.8v4h4"/><path d="M4.8 9h5.4M4.8 11.8h3.6"/></svg>
                </button>
                <button
                  v-if="canReassignBug(row.item)"
                  type="button"
                  class="zt-open-btn is-reassign"
                  data-tip="改派缺陷给其他项目成员"
                  aria-label="改派缺陷"
                  @click.stop="openReassignModal(row.item)"
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="5" r="2.4"/><path d="M1.8 13.2c.4-2.1 2-3.4 4.2-3.4s3.8 1.3 4.2 3.4"/><path d="M10.5 6.5h4M12.6 4.4l2 2.1-2 2.1"/></svg>
                </button>
                <button
                  v-if="row.flowAction === 'complete'"
                  type="button"
                  class="zt-open-btn is-complete"
                  :data-tip="isTriageBug(row.item) ? '解决缺陷并指派复测人' : '提交复测并填写解决结论'"
                  :aria-label="isTriageBug(row.item) ? '解决缺陷' : '提交复测'"
                  @click.stop="openCompleteModal(row.item)"
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 8.4l3.8 3.8 7.8-8.2"/></svg>
                </button>
                <button
                  v-if="row.item.url"
                  type="button"
                  class="zt-open-btn"
                  data-tip="在浏览器打开对应缺陷页面"
                  aria-label="在浏览器打开对应缺陷页面"
                  @click.stop="openExternalUrl(row.item.url!)"
                >
                  <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3h7.5v7.5"/><path d="M13 3L3 13"/></svg>
                </button>
                <button
                  v-if="SHOW_FIX_BUG_ACTIONS && canFixBug && row.item.status === 'active' && isAssignedToCurrentUser(row.item)"
                  type="button"
                  class="zt-fix-bug-btn is-mini"
                  :disabled="Boolean(fixingBugKey)"
                  :data-tip="`使用 AI 修复缺陷 ${row.displayId}（${effectiveIsCurrentWorkspace ? '发至当前对话' : '新建工作树会话'}）`"
                  @click.stop="runFixBugs(row.item, [bindingItemToRelatedBug(row.item)])"
                >
                  <svg class="zt-bug-icon" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5.5 6.6A2.5 2.5 0 0 1 10.5 6.6v4a2.5 2.5 0 0 1-5 0v-4z" />
                    <path d="M6.3 4.3L5 2.9M9.7 4.3L11 2.9M2.5 7.6h3M10.5 7.6h3M2.5 10.6h3M10.5 10.6h3" />
                  </svg>
                  <span class="zt-fix-bug-label">修复</span>
                </button>
              </div>
            </div>
            <div class="zt-multi-item-title" data-tip-overflow :data-tip="row.item.title || row.displayId">{{ row.item.title || row.displayId }}</div>
          </div>
        </template>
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
        <div
          v-for="bug in activeBugRow.bugs"
          :key="bug.id"
          role="button"
          tabindex="0"
          class="ctx-item zt-bug-menu-item"
          :data-tip="`${bug.displayId} ${bug.title}${bug.assigneeName ? `（${bug.assigneeName}）` : ''} — 点击触发 AI 修复`"
          @click="runFixBugs(activeBugRow.item, [bug])"
          @keydown.enter.prevent="runFixBugs(activeBugRow.item, [bug])"
          @keydown.space.prevent="runFixBugs(activeBugRow.item, [bug])"
        >
          <div class="zt-bug-item-top">
            <span class="zt-bug-item-code">{{ bug.displayId }}</span>
            <span class="zt-bug-item-state" :class="bug.rawState === 'in_progress' ? 'is-doing' : 'is-triage'">
              {{ bug.statusLabel }}
            </span>
            <span v-if="bug.assigneeName" class="zt-bug-item-who" :class="{ 'is-me': isAssignedToSelf(bug) }">
              {{ isAssignedToSelf(bug) ? '我' : shortPersonName(bug.assigneeName) }}
            </span>
            <div class="zt-bug-item-actions" @click.stop>
              <button
                type="button"
                class="zt-bug-act-btn"
                data-tip="查看缺陷与需求明细"
                aria-label="查看缺陷与需求明细"
                @click.stop="openBugDetail(bug, activeBugRow.item)"
              >
                <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 1.8h6.2L13 5.6v8.6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path d="M9 1.8v4h4"/><path d="M4.8 9h5.4M4.8 11.8h3.6"/></svg>
              </button>
              <button
                v-if="bug.url"
                type="button"
                class="zt-bug-act-btn"
                data-tip="在浏览器打开对应缺陷页面"
                aria-label="在浏览器打开对应缺陷页面"
                @click.stop="openExternalUrl(bug.url)"
              >
                <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3h7.5v7.5"/><path d="M13 3L3 13"/></svg>
              </button>
            </div>
          </div>
          <div class="zt-bug-item-title">{{ bug.title }}</div>
        </div>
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
  justify-content: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, #f43f5e 42%, transparent);
  background: color-mix(in srgb, #f43f5e 14%, transparent);
  color: color-mix(in srgb, #f43f5e 84%, var(--gb-fg));
  transition: background-color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease), color 0.14s var(--gb-ease);
}
.zt-fix-bug-btn .zt-bug-icon {
  display: block;
  flex-shrink: 0;
}
.zt-fix-bug-btn .zt-fix-bug-label {
  display: inline-flex;
  align-items: center;
  line-height: 1;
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
  max-height: 290px;
  overflow-y: auto;
}
.zt-multi-group-label {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 2px 4px 1px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--gb-muted);
}
.zt-multi-group-label.is-bug {
  margin-top: 4px;
  padding-top: 6px;
  border-top: 1px dashed var(--gb-border);
  color: color-mix(in srgb, #f43f5e 82%, var(--gb-fg));
}
.zt-multi-group-label.is-task {
  color: color-mix(in srgb, #6366f1 82%, var(--gb-fg));
}
.zt-multi-group-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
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
.zt-multi-menu .zt-reassigned-pill {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  line-height: 1.55;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: rgba(240, 160, 32, 0.16);
  color: color-mix(in srgb, var(--gb-amber) 78%, var(--gb-fg));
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
  justify-content: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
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
.zt-bug-item-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}
.zt-bug-act-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid var(--gb-border);
  background: color-mix(in srgb, var(--gb-fg) 4%, transparent);
  color: var(--gb-muted);
  cursor: pointer;
  transition: background-color 0.12s var(--gb-ease), border-color 0.12s var(--gb-ease), color 0.12s var(--gb-ease);
}
.zt-bug-act-btn:hover {
  color: var(--gb-fg);
  border-color: color-mix(in srgb, var(--gb-primary) 52%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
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
