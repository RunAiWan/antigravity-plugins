<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { apiPost, openExternalUrl } from '@/api/client';
import { repoStore, loadState, closeZentaoPicker } from '@/stores/repo';
import { showToast } from '@/stores/toast';

type ScopeTab = 'assigned' | 'all' | 'finished' | 'bug';

const popoverRef = ref<HTMLElement | null>(null);
const searchRef = ref<HTMLInputElement | null>(null);
const scope = ref<ScopeTab>('assigned');
const query = ref('');
const loading = ref(false);
const loadingMore = ref(false);
const busyTarget = ref('');
const items = ref<any[]>([]);
const warning = ref('');
const finishedMeta = ref<{ loadedPages?: number; pageTotal?: number; total?: number; hasMore?: boolean } | null>(null);
const initialBoundKeys = ref<Set<string>>(new Set());
const posStyle = ref<Record<string, string>>({});

const busy = computed(() => Boolean(busyTarget.value));
const targetBranch = computed(() => repoStore.ztPicker.branch);
const isSelectMode = computed(() => Boolean(repoStore.ztPicker.onSelect));
const isMultiSelectMode = computed(() => Boolean(repoStore.ztPicker.onSelect && repoStore.ztPicker.multiSelect));
const showCheckboxes = computed(() => !isSelectMode.value || isMultiSelectMode.value);
const currentBinding = computed(() =>
  targetBranch.value ? repoStore.repo?.zentaoBindings?.[targetBranch.value] || null : null,
);
const currentBoundItems = computed<any[]>(() => {
  const b = currentBinding.value;
  if (!b) return [];
  if (Array.isArray(b.items) && b.items.length) return b.items;
  return [b];
});
const currentBoundKeySet = computed(() => {
  if (isMultiSelectMode.value) {
    return new Set(repoStore.ztPicker.selectedKeys.map((k) => String(k || '')));
  }
  return new Set(currentBoundItems.value.map((x) => String(x.key || '')));
});
const selectedCount = computed(() =>
  isMultiSelectMode.value ? repoStore.ztPicker.selectedKeys.length : currentBoundItems.value.length,
);
const selfAssigneeId = computed(() => repoStore.repo?.taskSource?.assigneeId || '');

const branchNumbers = computed(() => {
  const nums = new Set<string>();
  const matches = String(targetBranch.value || '').match(/\d{3,7}/g) || [];
  for (const m of matches) nums.add(m);
  return nums;
});

function formatShortPersonName(rawName?: string): string {
  const s = String(rawName || '').trim();
  if (!s) return '';
  return s
    .split('、')
    .map((part) => {
      const p = part.trim();
      const m = p.match(/[（(]([^（）()]+)[）)]/);
      return m && m[1].trim() ? m[1].trim() : p;
    })
    .filter(Boolean)
    .join('、');
}

function formatTaskDisplayId(it: any): string {
  if (!it) return '';
  if (it.displayId) return String(it.displayId);
  if (it.code) return String(it.code);
  return it.type === 'bug' ? `Bug #${it.id}` : `#${it.id}`;
}

function isTriageBug(it: any): boolean {
  if (!it || it.type !== 'bug') return false;
  return String(it.rawState || '').trim().toLowerCase() === 'triage' || ['待处理', '待分派'].includes(String(it.statusLabel || '').trim());
}

function isAssignedToCurrentUser(it: any): boolean {
  const selfId = String(repoStore.repo?.taskSource?.assigneeId || '').trim();
  const aid = String(it?.assigneeId || '').trim();
  if (selfId && aid && aid !== selfId) return false;
  return true;
}

function canReassignBug(it: any): boolean {
  if (!it || it.type !== 'bug') return false;
  return it.provider === 'devcollab'
    && String(it.status || '').trim().toLowerCase() === 'active'
    && isAssignedToCurrentUser(it);
}

function getTaskFlowAction(it: any): 'start' | 'complete' | '' {
  if (!it || !['devcollab', 'zentao'].includes(it.provider)) return '';
  const st = String(it.status || '').trim().toLowerCase();
  if (it.type === 'bug') {
    return st === 'active' && isAssignedToCurrentUser(it) ? 'complete' : '';
  }
  if (st === 'wait' || st === 'pause') return 'start';
  if (st === 'doing') return 'complete';
  return '';
}

function matchScope(it: any, sc: ScopeTab): boolean {
  if (sc === 'bug') return it.type === 'bug';
  if (it.type === 'bug') return false;
  if (sc === 'assigned') return it.scopeTag === 'assigned';
  if (sc === 'finished') return it.scopeTag === 'finished' || ['done', 'resolved', 'closed'].includes(it.status);
  return true;
}

function matchQuery(it: any, q: string): boolean {
  if (!q) return true;
  const hay = `${it.id || ''} ${it.code || ''} ${it.displayId || ''} #${it.id || ''} ${it.title || ''} ${it.story || ''} ${it.storyCode || ''} #${it.story || ''} ${it.projectName || ''} ${it.assigneeName || ''} ${it.backendName || ''} ${it.statusLabel || ''} ${it.boundBranch || ''}`.toLowerCase();
  return hay.includes(q);
}

const scopeCounts = computed(() => ({
  assigned: items.value.filter((it) => it.type !== 'bug' && it.scopeTag === 'assigned').length,
  all: items.value.filter((it) => it.type !== 'bug').length,
  finished: items.value.filter((it) => it.type !== 'bug' && (it.scopeTag === 'finished' || ['done', 'resolved', 'closed'].includes(it.status))).length,
  bug: items.value.filter((it) => it.type === 'bug').length,
}));

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase();
  const branchLower = String(targetBranch.value || '').toLowerCase();
  const curKeys = currentBoundKeySet.value;
  const initKeys = initialBoundKeys.value;
  const nums = branchNumbers.value;

  return items.value
    .filter((it) => matchScope(it, scope.value) && matchQuery(it, q))
    .map((it) => {
      const keyStr = String(it.key || '');
      const isCur = Boolean(keyStr && curKeys.has(keyStr));
      const wasInitialCur = Boolean(keyStr && initKeys.has(keyStr));
      const codeMatch = Boolean(
        (it.code && branchLower.includes(String(it.code).toLowerCase()))
        || (it.storyCode && branchLower.includes(String(it.storyCode).toLowerCase())),
      );
      const numMatch = nums.has(String(it.id || '')) || (Boolean(it.story) && nums.has(String(it.story)));
      const isRec = !isCur && (codeMatch || numMatch);
      const wasInitialRec = !wasInitialCur && (codeMatch || numMatch);
      return { it, isCur, isRec, wasInitialCur, wasInitialRec };
    })
    .sort((a, b) => {
      // 仅按打开弹窗时的初始状态排序，勾选/取消勾选期间保持原位不跳动
      if (a.wasInitialCur !== b.wasInitialCur) return a.wasInitialCur ? -1 : 1;
      if (a.wasInitialRec !== b.wasInitialRec) return a.wasInitialRec ? -1 : 1;
      if (scope.value === 'bug') {
        const aAct = a.it.status === 'active' ? 1 : 0;
        const bAct = b.it.status === 'active' ? 1 : 0;
        if (aAct !== bAct) return bAct - aAct;
      }
      return 0;
    });
});

const otherTypeHits = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q || filteredRows.value.length > 0) return 0;
  return items.value.filter((it) => (scope.value === 'bug' ? it.type !== 'bug' : it.type === 'bug') && matchQuery(it, q)).length;
});

const lookupCandidate = computed(() => {
  const q = query.value.trim();
  if (!q) return '';
  if (/^[A-Za-z][A-Za-z0-9]*-\d+(?:-[A-Za-z]\d+)?$/i.test(q) || /^#?\d{1,8}$/.test(q)) {
    const cleaned = q.replace(/^#/, '');
    const hit = filteredRows.value.some(({ it }) =>
      String(it.id).toLowerCase() === cleaned.toLowerCase() || String(it.code || '').toLowerCase() === cleaned.toLowerCase(),
    );
    return hit ? '' : cleaned;
  }
  return '';
});

function computePosition(): void {
  const rect = repoStore.ztPicker.anchorRect;
  const pad = 8;
  const gap = 4;
  const vw = Math.min(window.innerWidth || 0, document.documentElement.clientWidth || window.innerWidth || 0) || window.innerWidth;
  const vh = Math.min(window.innerHeight || 0, document.documentElement.clientHeight || window.innerHeight || 0) || window.innerHeight;
  const maxW = Math.max(260, vw - pad * 2);
  const desiredW = Math.min(600, maxW);
  if (!rect) {
    posStyle.value = {
      width: `${desiredW}px`,
      left: `${Math.max(pad, Math.round((vw - desiredW) / 2))}px`,
      top: '64px',
      maxHeight: `${Math.max(120, Math.min(390, vh - 72))}px`,
    };
    return;
  }
  const spaceBelow = Math.max(0, vh - rect.bottom - pad - gap);
  const spaceAbove = Math.max(0, rect.top - pad - gap);
  const openBelow = spaceBelow >= 260 || spaceBelow >= spaceAbove;
  const maxLeft = Math.max(pad, vw - desiredW - pad);
  let left = rect.left;
  if (left > maxLeft) left = Math.max(pad, rect.right - desiredW);
  left = Math.min(Math.max(pad, left), maxLeft);

  if (openBelow) {
    const maxH = Math.max(120, Math.min(390, spaceBelow));
    posStyle.value = {
      width: `${desiredW}px`,
      left: `${Math.round(left)}px`,
      top: `${Math.round(rect.bottom + gap)}px`,
      bottom: 'auto',
      maxHeight: `${Math.round(maxH)}px`,
      transformOrigin: 'left top',
    };
  } else {
    const maxH = Math.max(120, Math.min(390, spaceAbove));
    posStyle.value = {
      width: `${desiredW}px`,
      left: `${Math.round(left)}px`,
      top: 'auto',
      bottom: `${Math.round(Math.max(pad, vh - rect.top + gap))}px`,
      maxHeight: `${Math.round(maxH)}px`,
      transformOrigin: 'left bottom',
    };
  }
}

async function loadTasks(force = false, moreFinished = false): Promise<void> {
  const ws = repoStore.ztPicker.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  if (!ws) return;
  if (moreFinished) loadingMore.value = true;
  else loading.value = true;
  warning.value = '';
  try {
    const res = await apiPost<any>('/api/zentao/tasks', {
      workspace: ws,
      mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
      refresh: force,
      loadMoreFinished: moreFinished,
    });
    if (res.ok && Array.isArray(res.items)) {
      items.value = res.items;
      warning.value = res.warning || '';
      finishedMeta.value = res.finishedMeta || null;
      if (res.bindings && typeof res.bindings === 'object' && repoStore.repo) {
        repoStore.repo.zentaoBindings = res.bindings;
      }
    } else if (res.error) {
      warning.value = res.error;
    }
  } catch (err: any) {
    warning.value = err?.message || '拉取任务列表失败';
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

let lastLoadedProvider = '';

watch(
  () => [repoStore.ztPicker.open, repoStore.ztPicker.branch, repoStore.ztPicker.anchorRect] as const,
  async ([open]) => {
    if (!open) return;
    initialBoundKeys.value = new Set(currentBoundKeySet.value);
    query.value = '';
    scope.value = 'assigned';
    const curProvider = String(repoStore.repo?.taskSource?.activeProvider || '');
    if (lastLoadedProvider && curProvider && lastLoadedProvider !== curProvider) {
      items.value = [];
    }
    lastLoadedProvider = curProvider;
    warning.value = '';
    computePosition();
    await nextTick();
    searchRef.value?.focus();
    loadTasks(false, false);
  },
);

async function pickItem(item: any, action: 'toggle' | 'add' = 'toggle'): Promise<void> {
  if (busy.value) return;
  if (repoStore.ztPicker.onSelect) {
    if (isMultiSelectMode.value) {
      const k = String(item?.key || '');
      const has = k && repoStore.ztPicker.selectedKeys.includes(k);
      if (action === 'add' && has) return;
      repoStore.ztPicker.onSelect(item);
      if (k) {
        if (has && action === 'toggle') {
          repoStore.ztPicker.selectedKeys = repoStore.ztPicker.selectedKeys.filter((x) => x !== k);
        } else if (!has) {
          repoStore.ztPicker.selectedKeys = [...repoStore.ztPicker.selectedKeys, k];
        }
      }
      return;
    }
    repoStore.ztPicker.onSelect(item);
    closeZentaoPicker();
    return;
  }
  const ws = repoStore.ztPicker.workspace || repoStore.repo?.repoRoot;
  if (!ws || !targetBranch.value) return;
  busyTarget.value = `pick:${item.key}`;
  try {
    const res = await apiPost('/api/zentao/bind', {
      workspace: ws,
      mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
      branch: targetBranch.value,
      item,
      action,
    });
    if (res.ok) {
      if (res.bindings && repoStore.repo) {
        repoStore.repo.zentaoBindings = res.bindings;
      }
      const idText = formatTaskDisplayId(item);
      if (res.toggled === 'removed') {
        showToast(`已取消关联：${idText}`, 'ok', 2200);
      } else {
        showToast(res.message || `已关联：${idText} ${item.title || ''}`, 'ok', 2200);
      }
      // 后台静默同步一次状态（触发新关联任务的 Bug 检测），保持弹窗打开方便连续多选
      loadState(true);
    } else {
      showToast(res.error || '关联失败', 'err');
    }
  } finally {
    busyTarget.value = '';
  }
}

async function lookupAndBind(type: 'task' | 'bug'): Promise<void> {
  const id = lookupCandidate.value;
  if (!id || busy.value) return;
  busyTarget.value = `lookup:${type}`;
  try {
    const res = await apiPost<any>('/api/zentao/lookup', { id, type });
    if (res.ok && res.item) {
      busyTarget.value = '';
      await pickItem(res.item, 'add');
      query.value = '';
    } else {
      showToast(res.error || `未找到 ${type === 'bug' ? 'Bug' : '任务'} ${id}`, 'err');
    }
  } finally {
    busyTarget.value = '';
  }
}

async function quickFlow(it: any, mode: 'start' | 'complete' | 'reassign'): Promise<void> {
  if (busy.value) return;
  const ws = repoStore.ztPicker.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  if (!ws || !targetBranch.value) return;
  closeZentaoPicker();
  repoStore.taskCompleteTarget = { branch: targetBranch.value, workspace: ws, item: it, mode };
}

function previewDetail(it: any): void {
  if (busy.value) return;
  closeZentaoPicker();
  repoStore.taskDetailItem = it;
}

async function unbind(): Promise<void> {
  if (busy.value) return;
  if (isSelectMode.value && repoStore.ztPicker.onSelect) {
    repoStore.ztPicker.onSelect(null);
    if (isMultiSelectMode.value) {
      repoStore.ztPicker.selectedKeys = [];
      return;
    }
    closeZentaoPicker();
    return;
  }
  const ws = repoStore.ztPicker.workspace || repoStore.repo?.repoRoot;
  if (!ws || !targetBranch.value) return;
  busyTarget.value = 'unbind';
  try {
    const res = await apiPost('/api/zentao/bind', {
      workspace: ws,
      branch: targetBranch.value,
      item: null,
    });
    if (res.ok) {
      showToast('已解除研发任务关联', 'ok');
      closeZentaoPicker();
      await loadState(false);
    } else {
      showToast(res.error || '解绑失败', 'err');
    }
  } finally {
    busyTarget.value = '';
  }
}

function handleDocClick(e: MouseEvent): void {
  if (!repoStore.ztPicker.open) return;
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (popoverRef.value?.contains(t)) return;
  if (t.closest('.zt-trigger') || t.closest('.task-pick-btn')) return;
  closeZentaoPicker();
}

function handleKeydown(e: KeyboardEvent): void {
  if (repoStore.ztPicker.open && e.key === 'Escape') {
    closeZentaoPicker();
  }
}

function handleReposition(): void {
  if (repoStore.ztPicker.open) computePosition();
}

onMounted(() => {
  document.addEventListener('mousedown', handleDocClick);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('resize', handleReposition);
  window.addEventListener('scroll', handleReposition, true);
});
onUnmounted(() => {
  document.removeEventListener('mousedown', handleDocClick);
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('resize', handleReposition);
  window.removeEventListener('scroll', handleReposition, true);
});
</script>

<template>
  <Transition name="gb-pop">
    <div v-if="repoStore.ztPicker.open" ref="popoverRef" class="zt-picker" :style="posStyle">
      <div class="zt-picker-head">
        <div class="zt-picker-branch">
          <template v-if="targetBranch">
            关联到分支 <strong>{{ targetBranch }}</strong>
            <span v-if="selectedCount > 0" class="zt-selected-cnt">已选 {{ selectedCount }}</span>
          </template>
          <template v-else>
            {{ isMultiSelectMode ? '选择要绑定的研发任务（可多选）' : '选择要绑定的研发任务' }}
            <span v-if="isMultiSelectMode && selectedCount > 0" class="zt-selected-cnt">已选 {{ selectedCount }}</span>
          </template>
        </div>
        <button type="button" class="btn btn-xs" :disabled="loading || busy" @click="loadTasks(true, false)">
          {{ loading ? '刷新中' : '↻ 刷新' }}
        </button>
      </div>

      <div class="zt-picker-controls">
        <input
          ref="searchRef"
          v-model="query"
          class="zt-picker-search"
          placeholder="搜索任务编号 / ID、标题或需求号…"
        />
        <div class="zt-picker-tabs">
          <button type="button" class="zt-scope-chip" :class="{ active: scope === 'assigned' }" @click="scope = 'assigned'">
            指派给我<span v-if="items.length" class="zt-tab-cnt">({{ scopeCounts.assigned }})</span>
          </button>
          <button type="button" class="zt-scope-chip" :class="{ active: scope === 'all' }" @click="scope = 'all'">
            全部需求<span v-if="items.length" class="zt-tab-cnt">({{ scopeCounts.all }})</span>
          </button>
          <button type="button" class="zt-scope-chip" :class="{ active: scope === 'finished' }" @click="scope = 'finished'">
            已完成<span v-if="items.length" class="zt-tab-cnt">({{ scopeCounts.finished }})</span>
          </button>
          <button type="button" class="zt-scope-chip is-bug-tab" :class="{ active: scope === 'bug' }" @click="scope = 'bug'">
            缺陷/Bug<span v-if="items.length" class="zt-tab-cnt">({{ scopeCounts.bug }})</span>
          </button>
        </div>
      </div>

      <div v-if="warning" class="zt-picker-warn">{{ warning }}</div>

      <div class="zt-picker-list">
        <div v-if="loading && !items.length" class="zt-picker-empty">
          <span class="zt-spin" style="margin-right:6px"></span>正在加载任务列表…
        </div>
        <div v-else-if="!filteredRows.length" class="zt-picker-empty">
          {{ query.trim() ? `没有匹配的${scope === 'bug' ? '缺陷/Bug' : '任务'}` : `暂无可选${scope === 'bug' ? '缺陷/Bug' : '任务'}，可点右上角「↻ 刷新」重试` }}
        </div>

        <template v-else>
          <div
            v-for="{ it, isCur, isRec } in filteredRows"
            :key="it.key"
            role="button"
            :tabindex="busy ? -1 : 0"
            class="zt-opt"
            :class="{
              'is-selected': isCur,
              'is-bug': it.type === 'bug',
              'is-busy': busyTarget === `pick:${it.key}`,
              'is-disabled': busy && busyTarget !== `pick:${it.key}`,
            }"
            @click="pickItem(it)"
            @keydown.enter.prevent="pickItem(it)"
          >
            <div class="zt-opt-top">
              <span
                v-if="showCheckboxes"
                class="zt-check-box"
                :class="{ checked: isCur, 'is-bug': it.type === 'bug' }"
                aria-hidden="true"
              >
                <svg v-if="isCur" viewBox="0 0 12 12" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="2 6.2 4.8 9 10 3.2" /></svg>
              </span>
              <span class="zt-kind-tag" :class="it.type === 'bug' ? 'is-bug' : 'is-task'">
                {{ it.type === 'bug' ? 'Bug' : '需求' }}
              </span>
              <span class="zt-opt-id">{{ formatTaskDisplayId(it) }}</span>
              <span v-if="it.statusLabel" class="zt-status" :class="it.status ? `st-${it.status}` : ''">
                {{ it.statusLabel }}
              </span>
              <span
                v-if="it.backendName"
                class="zt-opt-meta is-backend"
                :data-tip="`对应后端负责人：${it.backendName}`"
              >
                后端:{{ formatShortPersonName(it.backendName) }}
              </span>
              <span v-if="it.storyCode || it.story" class="zt-opt-meta">
                {{ it.storyCode ? `需求 ${it.storyCode}` : `需求 #${it.story}` }}
              </span>
              <span v-if="it.projectName" class="zt-opt-meta">{{ it.projectName }}</span>
              <span v-if="it.assigneeName && (!selfAssigneeId || it.assigneeId !== selfAssigneeId)" class="zt-opt-meta">
                {{ it.assigneeName }}
              </span>
              <span v-if="isCur && busyTarget !== `pick:${it.key}`" class="zt-opt-meta is-cur">✓ 已关联</span>
              <span v-if="isRec && busyTarget !== `pick:${it.key}`" class="zt-opt-meta is-rec">推荐匹配</span>
              <span
                v-if="!isCur && it.boundBranch && it.boundBranch !== targetBranch && busyTarget !== `pick:${it.key}`"
                class="zt-opt-meta"
                :title="`已绑定分支 ${it.boundBranch}`"
              >
                已绑: {{ it.boundBranch }}
              </span>

              <span v-if="busyTarget === `pick:${it.key}`" class="zt-opt-busy-tag">
                <span class="zt-spin"></span>{{ isCur ? '取消中…' : '绑定中…' }}
              </span>
              <span v-else class="zt-opt-actions" @click.stop>
                <button
                  v-if="!isSelectMode && isCur && getTaskFlowAction(it) === 'start'"
                  type="button"
                  class="zt-open-btn is-start"
                  :disabled="busy"
                  :data-tip="it.status === 'pause' ? `继续任务：${formatTaskDisplayId(it)}` : `开始任务：${formatTaskDisplayId(it)}`"
                  @click="quickFlow(it, 'start')"
                >
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor"><polygon points="4 3 13 8 4 13" /></svg>
                </button>
                <button
                  v-else-if="!isSelectMode && isCur && getTaskFlowAction(it) === 'complete'"
                  type="button"
                  class="zt-open-btn is-complete"
                  :disabled="busy"
                  :data-tip="it.type === 'bug' ? `${isTriageBug(it) ? '解决缺陷' : '提交复测'}：${formatTaskDisplayId(it)}` : `完成任务：${formatTaskDisplayId(it)}`"
                  @click="quickFlow(it, 'complete')"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 8.5 6.5 12 13 4.5" /></svg>
                </button>
                <button
                  v-if="!isSelectMode && isCur && canReassignBug(it)"
                  type="button"
                  class="zt-open-btn"
                  :disabled="busy"
                  :data-tip="`改派缺陷：${formatTaskDisplayId(it)}`"
                  @click="quickFlow(it, 'reassign')"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="5" r="2.4"/><path d="M1.8 13.2c.4-2.1 2-3.4 4.2-3.4s3.8 1.3 4.2 3.4"/><path d="M10.5 6.5h4M12.6 4.4l2 2.1-2 2.1"/></svg>
                </button>
                <button
                  type="button"
                  class="zt-open-btn"
                  :disabled="busy"
                  :data-tip="`查看 ${formatTaskDisplayId(it)} 完整任务与需求明细`"
                  @click="previewDetail(it)"
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z" style="display:none"/><rect x="3" y="2" width="10" height="12" rx="1.5"/><line x1="5.5" y1="5.5" x2="10.5" y2="5.5"/><line x1="5.5" y1="8.2" x2="10.5" y2="8.2"/><line x1="5.5" y1="10.9" x2="8.5" y2="10.9"/></svg>
                </button>
              </span>
            </div>

            <div class="zt-opt-title">{{ it.title || formatTaskDisplayId(it) }}</div>
          </div>
        </template>

        <div v-if="otherTypeHits > 0 && !filteredRows.length" class="zt-lookup-row">
          <button type="button" class="btn btn-sm" @click="scope = scope === 'bug' ? 'all' : 'bug'">
            在「{{ scope === 'bug' ? '全部需求' : '缺陷/Bug' }}」中找到 {{ otherTypeHits }} 条匹配，点击切换
          </button>
        </div>

        <div v-if="lookupCandidate" class="zt-lookup-row">
          <button type="button" class="btn btn-sm btn-primary" :disabled="busy" @click="lookupAndBind('task')">
            <span v-if="busyTarget === 'lookup:task'" class="zt-spin"></span>
            {{ busyTarget === 'lookup:task' ? '正在查询绑定…' : `查询并绑定任务 ${lookupCandidate}` }}
          </button>
          <button type="button" class="btn btn-sm" :disabled="busy" @click="lookupAndBind('bug')">
            <span v-if="busyTarget === 'lookup:bug'" class="zt-spin"></span>
            {{ busyTarget === 'lookup:bug' ? '查询中…' : `缺陷/Bug ${lookupCandidate}` }}
          </button>
        </div>

        <div v-if="finishedMeta?.hasMore && (scope === 'all' || scope === 'finished')" class="zt-lookup-row">
          <button type="button" class="btn btn-sm" :disabled="loadingMore || loading || busy" @click="loadTasks(false, true)">
            <span v-if="loadingMore" class="zt-spin"></span>
            {{ loadingMore ? '正在加载更多已完成任务…' : '加载更多已完成任务' }}
          </button>
        </div>
      </div>

      <div v-if="showCheckboxes" class="zt-picker-foot">
        <button
          v-if="!isSelectMode && currentBinding?.url"
          type="button"
          class="btn btn-xs"
          :disabled="busy"
          @click="openExternalUrl(currentBinding.url)"
        >
          打开平台页面 ↗
        </button>
        <span v-else class="zt-foot-hint">点击任务行可连续多选关联</span>
        <div class="zt-foot-actions">
          <button
            v-if="selectedCount > 0"
            type="button"
            class="btn btn-xs btn-danger"
            :disabled="busy"
            @click="unbind"
          >
            {{ busyTarget === 'unbind' ? '解绑中…' : selectedCount > 1 ? `清空全部 (${selectedCount})` : (isMultiSelectMode ? '清空已选' : '解除绑定') }}
          </button>
          <button type="button" class="btn btn-xs btn-primary" :disabled="busy" @click="closeZentaoPicker">
            完成
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.zt-picker {
  position: fixed;
  z-index: 10005;
  background: color-mix(in srgb, var(--gb-bg) 98%, var(--gb-fg));
  border: 1px solid color-mix(in srgb, var(--gb-fg) 16%, transparent);
  border-radius: 10px;
  box-shadow: var(--gb-shadow-pop);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.zt-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--gb-border);
  flex-shrink: 0;
}
.zt-picker-branch {
  font-size: 11.5px;
  color: var(--gb-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.zt-picker-branch strong {
  color: var(--gb-fg);
  font-family: var(--gb-font-mono);
  font-weight: 600;
}
.zt-selected-cnt {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.6;
  background: color-mix(in srgb, #6366f1 18%, transparent);
  color: color-mix(in srgb, #6366f1 84%, var(--gb-fg));
}
.zt-check-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 3.5px;
  border: 1.4px solid color-mix(in srgb, var(--gb-fg) 26%, transparent);
  background: transparent;
  color: #fff;
  flex-shrink: 0;
  transition: all 0.12s var(--gb-ease);
}
.zt-check-box.checked {
  border-color: #6366f1;
  background: #6366f1;
}
.zt-check-box.checked.is-bug {
  border-color: #f43f5e;
  background: #f43f5e;
}
.zt-foot-hint {
  font-size: 11px;
  color: var(--gb-subtle);
}
.zt-foot-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.zt-picker-controls {
  padding: 7px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-bottom: 1px solid var(--gb-border);
  flex-shrink: 0;
}
.zt-picker-search {
  width: 100%;
  background: var(--gb-card);
  color: var(--gb-fg);
  border: 1px solid var(--gb-border);
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 12px;
  outline: none;
}
.zt-picker-search:focus {
  border-color: var(--gb-primary);
}
.zt-picker-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.zt-scope-chip {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-muted);
  font-size: 11px;
  cursor: pointer;
  transition: all 0.12s;
}
.zt-scope-chip:hover {
  color: var(--gb-fg);
  border-color: color-mix(in srgb, var(--gb-fg) 26%, transparent);
}
.zt-scope-chip.active {
  background: color-mix(in srgb, var(--gb-primary) 18%, transparent);
  color: var(--gb-primary-text);
  border-color: color-mix(in srgb, var(--gb-primary) 48%, transparent);
  font-weight: 600;
}
.zt-scope-chip.is-bug-tab.active {
  background: color-mix(in srgb, var(--gb-red) 16%, transparent);
  color: color-mix(in srgb, var(--gb-red) 84%, var(--gb-fg));
  border-color: color-mix(in srgb, var(--gb-red) 46%, transparent);
}
.zt-tab-cnt {
  opacity: 0.78;
  font-size: 10px;
  margin-left: 2px;
  font-variant-numeric: tabular-nums;
}
.zt-picker-warn {
  padding: 5px 10px;
  font-size: 11px;
  color: color-mix(in srgb, var(--gb-amber) 70%, var(--gb-fg));
  background: rgba(240, 160, 32, 0.12);
  border-bottom: 1px solid var(--gb-border);
}
.zt-picker-list {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 264px;
  overflow-y: auto;
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.zt-picker-empty {
  padding: 18px 10px;
  text-align: center;
  font-size: 11.5px;
  color: var(--gb-subtle);
}
.zt-opt {
  width: 100%;
  text-align: left;
  border: 1px solid transparent;
  background: transparent;
  color: var(--gb-fg);
  border-radius: 7px;
  padding: 7px 8px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: background-color 0.12s, border-color 0.12s;
}
.zt-opt:hover {
  background: var(--gb-card-hover);
  border-color: var(--gb-border);
}
.zt-opt.is-selected {
  background: color-mix(in srgb, #6366f1 16%, transparent);
  border-color: color-mix(in srgb, #6366f1 46%, transparent);
}
.zt-opt.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.zt-opt.is-busy {
  cursor: wait;
  opacity: 1;
  background: color-mix(in srgb, var(--gb-primary) 16%, transparent);
  border-color: color-mix(in srgb, var(--gb-primary) 52%, transparent);
}
.zt-opt-top {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.zt-kind-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  height: 16px;
  line-height: 16px;
  border-radius: 4px;
  flex-shrink: 0;
}
.zt-kind-tag.is-task {
  color: color-mix(in srgb, #6366f1 82%, var(--gb-fg));
  background: color-mix(in srgb, #6366f1 14%, transparent);
}
.zt-kind-tag.is-bug {
  color: color-mix(in srgb, var(--gb-red) 84%, var(--gb-fg));
  background: color-mix(in srgb, var(--gb-red) 15%, transparent);
}
.zt-opt-id {
  font-family: var(--gb-font-mono);
  font-size: 11px;
  font-weight: 600;
  color: color-mix(in srgb, #6366f1 78%, var(--gb-fg));
}
.zt-opt.is-bug .zt-opt-id {
  color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg));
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
.zt-opt-meta {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--gb-fg) 8%, transparent);
  color: var(--gb-subtle);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.zt-opt-meta.is-backend {
  color: color-mix(in srgb, #0891b2 78%, var(--gb-fg));
  background: rgba(6, 182, 212, 0.14);
  border-radius: 999px;
  padding: 0 6px;
}
.zt-opt-meta.is-cur {
  background: color-mix(in srgb, #6366f1 16%, transparent);
  color: color-mix(in srgb, #6366f1 78%, var(--gb-fg));
  font-weight: 600;
}
.zt-opt-meta.is-rec {
  background: color-mix(in srgb, var(--gb-amber) 14%, transparent);
  color: color-mix(in srgb, var(--gb-amber) 78%, var(--gb-fg));
}
.zt-opt-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.zt-open-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 19px;
  height: 19px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid var(--gb-border);
  background: transparent;
  color: var(--gb-muted);
  cursor: pointer;
}
.zt-open-btn:hover {
  color: var(--gb-fg);
  border-color: color-mix(in srgb, var(--gb-fg) 26%, transparent);
  background: var(--gb-card-hover);
}
.zt-open-btn.is-start {
  color: color-mix(in srgb, var(--gb-primary) 86%, var(--gb-fg));
  border-color: color-mix(in srgb, var(--gb-primary) 42%, transparent);
}
.zt-open-btn.is-complete {
  color: color-mix(in srgb, var(--gb-green) 86%, var(--gb-fg));
  border-color: color-mix(in srgb, var(--gb-green) 42%, transparent);
}
.zt-opt-busy-tag {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--gb-primary-text);
  flex-shrink: 0;
}
.zt-opt-title {
  font-size: 12px;
  line-height: 1.38;
  color: var(--gb-fg);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.zt-spin {
  display: inline-block;
  width: 11px;
  height: 11px;
  border: 1.6px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: gb-spin 0.65s linear infinite;
  flex-shrink: 0;
  vertical-align: -1px;
}
.zt-lookup-row {
  padding: 4px 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex-wrap: wrap;
}
.zt-picker-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 10px;
  border-top: 1px solid var(--gb-border);
  background: var(--gb-card);
  flex-shrink: 0;
}
@keyframes gb-spin {
  to { transform: rotate(360deg); }
}
</style>
