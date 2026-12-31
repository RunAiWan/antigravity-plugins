<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { DevScriptItem, DevServiceItem, WorktreeItem } from '@shared/types';
import { copyToClipboard, openExternalUrl } from '@/api/client';
import { openWorktreeSession, repoStore, resetMainScrollTop } from '@/stores/repo';
import {
  servicesStore,
  getCustomLaunchPref,
  getLastScriptForRepo,
  loadScriptsForDir,
  loadServices,
  saveCustomLaunchPref,
  startService,
  stopAllServices,
  stopService,
  toggleServiceLogs,
} from '@/stores/services';
import { showToast } from '@/stores/toast';
import { normalizeWsPath, samePath } from '@/utils/path';
import { computeFloatingPosition, isFloatingAnchorVisible, type FloatingMenuStyle } from '@/utils/popups';

interface WorktreeRow {
  wt: WorktreeItem;
  branchLabel: string;
  services: DevServiceItem[];
  starting: boolean;
}

const copiedUrl = ref('');
let copiedTimer: number | null = null;
const switchingKey = ref('');
// 默认仅展示当前仓库/项目；手动点「全部」可查看/管理跨项目运行中服务
const scopeMode = ref<'current' | 'all'>('current');

// 切换项目工作区时自动重置回「当前项目」视图，避免残留上一个项目的视图
// 注意：必须用多源数组 + 归一化路径值对比，避免后台轮询替换 repoStore.repo 对象时误触发 closePicker()
watch(
  [
    () => normalizeWsPath(repoStore.activeWorkspace || '').toLowerCase(),
    () => normalizeWsPath(repoStore.repo?.mainRepoRoot || repoStore.repo?.repoRoot || '').toLowerCase(),
  ],
  ([nextWs, nextRoot], [prevWs, prevRoot]) => {
    if (nextWs === prevWs && nextRoot === prevRoot) return;
    scopeMode.value = 'current';
    closePicker();
  },
);

// 启动脚本悬浮菜单（Teleport 到 body，防滚动容器裁切）
const pickerWt = ref<WorktreeItem | null>(null);
const pickerAnchorEl = ref<HTMLElement | null>(null);
const pickerLoading = ref(false);
const pickerError = ref('');
const pickerPm = ref<'npm' | 'pnpm' | 'yarn' | 'bun'>('npm');
const pickerScripts = ref<DevScriptItem[]>([]);
const pickerPackageDirs = ref<string[]>([]);
const pickerSubDir = ref('');
const pickerCustomCmd = ref('');
const pickerRecentCmds = ref<string[]>([]);
const pickerCustomOpen = ref(false);
const pickerShowAll = ref(false);
const pickerMenuRef = ref<HTMLElement | null>(null);
const pickerPos = ref<FloatingMenuStyle>({
  left: '0px',
  top: '0px',
  bottom: 'auto',
  maxHeight: '400px',
  maxWidth: 'calc(100vw - 16px)',
  transformOrigin: 'right top',
});

const repoKey = computed(() => normalizeWsPath(repoStore.repo?.mainRepoRoot || repoStore.repo?.repoRoot || '').toLowerCase());
const repoTitle = computed(() => repoStore.repo?.mainRepoName || repoStore.repo?.repoName || '');
const hasProjectContext = computed(() => Boolean(existingWorktrees.value.length > 0 || repoStore.activeWorkspace));
const effectiveScope = computed<'current' | 'all'>(() => (hasProjectContext.value ? scopeMode.value : 'all'));

function belongsToCurrentProject(svc: DevServiceItem): boolean {
  if (!svc.cwd) return false;
  const wts = existingWorktrees.value;
  if (wts.length > 0) {
    return wts.some((w) => samePath(svc.cwd, w.path) || isSubOrSame(svc.cwd, w.path));
  }
  if (repoStore.activeWorkspace) {
    return samePath(svc.cwd, repoStore.activeWorkspace) || isSubOrSame(svc.cwd, repoStore.activeWorkspace);
  }
  return false;
}

const currentProjectServices = computed(() =>
  servicesStore.items.filter((s) => belongsToCurrentProject(s)),
);

const visibleScopedServices = computed(() =>
  effectiveScope.value === 'all' ? servicesStore.items : currentProjectServices.value,
);

const visibleTotalMemLabel = computed(() => {
  const sum = visibleScopedServices.value.reduce((acc, s) => acc + (s.memoryMb || 0), 0);
  return formatMemory(sum);
});

const otherProjectsRunningCount = computed(() =>
  servicesStore.items.filter((s) => !belongsToCurrentProject(s)).length,
);

function isSubOrSame(childPath: string, parentPath: string): boolean {
  const c = normalizeWsPath(childPath).toLowerCase();
  const p = normalizeWsPath(parentPath).toLowerCase();
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}/`);
}

function matchQuery(hay: string): boolean {
  const q = repoStore.searchQuery.trim().toLowerCase();
  if (!q) return true;
  return hay.toLowerCase().includes(q);
}

const existingWorktrees = computed(() =>
  (repoStore.repo?.worktrees || []).filter((w) => w.exists !== false),
);

const worktreeRows = computed<WorktreeRow[]>(() => {
  const wts = existingWorktrees.value;
  if (!wts.length) return [];

  const rows: WorktreeRow[] = [];
  for (const wt of wts) {
    const matchedServices = servicesStore.items.filter((s) => s.cwd && (samePath(s.cwd, wt.path) || isSubOrSame(s.cwd, wt.path)));
    const branchLabel = wt.branch || (wt.detached ? `detached @ ${wt.shortHash || ''}` : wt.name);
    const svcHay = matchedServices
      .map((s) => `${s.command} ${s.fullCommand} ${s.conversationTitle || ''} ${s.sourceLabel} ${s.ports.map((p) => p.url).join(' ')}`)
      .join(' ');
    const hay = `${branchLabel} ${wt.name} ${wt.note || ''} ${wt.path} ${svcHay}`;
    if (!matchQuery(hay)) continue;

    rows.push({
      wt,
      branchLabel,
      services: matchedServices,
      starting: Boolean(servicesStore.startingPaths[normalizeWsPath(wt.path).toLowerCase()]),
    });
  }

  // 排序：当前激活工作树优先 → 正在运行服务的工作树优先 → 主工作区 → 其余按分支名
  rows.sort((a, b) => {
    const actDiff = Number(Boolean(b.wt.isActive)) - Number(Boolean(a.wt.isActive));
    if (actDiff !== 0) return actDiff;
    const runDiff = Number(b.services.length > 0) - Number(a.services.length > 0);
    if (runDiff !== 0) return runDiff;
    const mainDiff = Number(Boolean(b.wt.isMain)) - Number(Boolean(a.wt.isMain));
    if (mainDiff !== 0) return mainDiff;
    return a.branchLabel.localeCompare(b.branchLabel);
  });
  return rows;
});

const repoRunningCount = computed(() =>
  worktreeRows.value.reduce((sum, r) => sum + r.services.length, 0),
);

// 不属于当前仓库工作树的其他运行中服务（仅在「全部」视图或无工作区上下文时展示）
const otherRunningServices = computed(() => {
  const wts = existingWorktrees.value;
  return servicesStore.items.filter((s) => {
    if (effectiveScope.value === 'current') {
      // 当前项目无 Git 仓库（仅有普通工作区目录）时，仅展示属于该工作区的服务
      if (wts.length > 0) return false;
      if (!belongsToCurrentProject(s)) return false;
    } else if (wts.length > 0) {
      const belongsToCurRepo = s.cwd && wts.some((w) => samePath(s.cwd, w.path) || isSubOrSame(s.cwd, w.path));
      if (belongsToCurRepo) return false;
    }
    const hay = `${s.projectName} ${s.command} ${s.fullCommand} ${s.cwd} ${s.conversationTitle || ''} ${s.sourceLabel} ${s.ports.map((p) => p.url).join(' ')}`;
    return matchQuery(hay);
  });
});

const pickerDevScripts = computed(() => {
  const last = getLastScriptForRepo(repoKey.value);
  const devList = pickerScripts.value.filter((s) => s.isDev);
  if (!last) return devList;
  return [...devList].sort((a, b) => Number(b.name === last) - Number(a.name === last));
});

const pickerOtherScripts = computed(() => pickerScripts.value.filter((s) => !s.isDev));

function formatMemory(mb: number): string {
  if (!mb || mb <= 0) return '';
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb} MB`;
}

function shortPath(p: string): string {
  if (!p) return '';
  return p.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/i, '~');
}

function isCurrentConversation(conversationId?: string): boolean {
  const curId = window.sidecar?.conversationId;
  return Boolean(conversationId && curId && conversationId === curId);
}

function isServiceInCurrentSession(svc: DevServiceItem): boolean {
  return Boolean(svc.isCurrentWorkspace) || isCurrentConversation(svc.conversationId);
}

function canSwitchConversation(svc?: DevServiceItem): boolean {
  if (!window.sidecar?.ui?.toggleConversation) return false;
  if (svc?.conversationId && isCurrentConversation(svc.conversationId)) return false;
  return true;
}

function jumpToConversation(svc: DevServiceItem): void {
  if (!svc.conversationId || isCurrentConversation(svc.conversationId)) return;
  if (window.sidecar?.ui?.toggleConversation) {
    window.sidecar.ui.toggleConversation(svc.conversationId);
    resetMainScrollTop();
  } else {
    showToast('当前环境暂不支持直接跳转会话', 'info');
  }
}

async function handleSwitchWorktreeSession(row: WorktreeRow): Promise<void> {
  if (!row.wt.path || switchingKey.value) return;
  switchingKey.value = row.wt.path;
  try {
    await openWorktreeSession(row.wt.path, row.wt.branch || '', false);
  } finally {
    if (switchingKey.value === row.wt.path) switchingKey.value = '';
  }
}

async function handleSwitchServiceSession(svc: DevServiceItem): Promise<void> {
  const key = svc.id || String(svc.rootPid);
  if (switchingKey.value) return;
  if (svc.conversationId && window.sidecar?.ui?.toggleConversation) {
    window.sidecar.ui.toggleConversation(svc.conversationId);
    resetMainScrollTop();
    return;
  }
  if (!svc.cwd) {
    showToast('未识别到该服务的工作目录，无法切入会话', 'info');
    return;
  }
  switchingKey.value = key;
  try {
    await openWorktreeSession(svc.cwd, svc.projectName || '', false);
  } finally {
    if (switchingKey.value === key) switchingKey.value = '';
  }
}

function openPort(url: string): void {
  openExternalUrl(url);
}

async function copyUrl(url: string): Promise<void> {
  const ok = await copyToClipboard(url);
  if (ok) {
    copiedUrl.value = url;
    if (copiedTimer !== null) window.clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => {
      if (copiedUrl.value === url) copiedUrl.value = '';
      copiedTimer = null;
    }, 1500);
    showToast(`已复制 ${url}`, 'ok', 1800);
  }
}

let pickerPosRaf = 0;

function cancelPickerPosRaf(): void {
  if (pickerPosRaf) {
    window.cancelAnimationFrame(pickerPosRaf);
    pickerPosRaf = 0;
  }
}

function closePicker(): void {
  cancelPickerPosRaf();
  pickerWt.value = null;
  pickerAnchorEl.value = null;
  pickerError.value = '';
  pickerShowAll.value = false;
  pickerCustomOpen.value = false;
}

function positionPicker(anchor: HTMLElement | null): void {
  if (!anchor) return;
  pickerPos.value = computeFloatingPosition(anchor, pickerMenuRef.value, {
    align: 'right',
    pad: 8,
    gap: 4,
    fallbackWidth: 296,
    fallbackHeight: 260,
    maxHeight: 400,
    minMaxHeight: 140,
  });
}

async function refreshPickerScripts(wt: WorktreeItem, subDir: string, force = false): Promise<void> {
  pickerLoading.value = true;
  pickerError.value = '';
  const res = await loadScriptsForDir(wt.path, subDir, force);
  if (!pickerWt.value || !samePath(pickerWt.value.path, wt.path)) return;
  pickerLoading.value = false;
  pickerPackageDirs.value = Array.isArray(res.packageDirs) ? res.packageDirs : [];
  if (res.ok) {
    pickerPm.value = res.packageManager;
    pickerScripts.value = res.scripts;
    if (res.subDir !== undefined && !subDir && res.subDir) {
      pickerSubDir.value = res.subDir;
    }
    if (!res.scripts.some((s) => s.isDev) && res.scripts.length > 0) {
      pickerShowAll.value = true;
    }
    if (res.scripts.length === 0) {
      pickerCustomOpen.value = true;
    }
  } else {
    pickerScripts.value = [];
    pickerError.value = res.error || '无法读取启动脚本';
    pickerCustomOpen.value = true;
  }
  await nextTick();
  positionPicker(pickerAnchorEl.value);
}

async function openScriptPicker(wt: WorktreeItem, ev: MouseEvent): Promise<void> {
  const btn = ev.currentTarget as HTMLElement | null;
  if (pickerWt.value && samePath(pickerWt.value.path, wt.path)) {
    closePicker();
    return;
  }
  const pref = getCustomLaunchPref(repoKey.value);
  pickerWt.value = wt;
  pickerAnchorEl.value = btn;
  pickerScripts.value = [];
  pickerPackageDirs.value = [];
  pickerSubDir.value = pref.subDir;
  pickerCustomCmd.value = pref.lastCommand;
  pickerRecentCmds.value = pref.recentCommands;
  pickerCustomOpen.value = false;
  pickerShowAll.value = false;
  await nextTick();
  positionPicker(btn);
  await refreshPickerScripts(wt, pref.subDir);
}

async function applyPickerSubDir(nextSub?: string): Promise<void> {
  const wt = pickerWt.value;
  if (!wt) return;
  if (nextSub !== undefined) {
    pickerSubDir.value = nextSub;
  }
  const cleanSub = pickerSubDir.value.trim();
  if (repoKey.value) {
    saveCustomLaunchPref(repoKey.value, { subDir: cleanSub });
  }
  await refreshPickerScripts(wt, cleanSub, true);
}

async function handlePickScript(scriptName: string): Promise<void> {
  const wt = pickerWt.value;
  if (!wt) return;
  const subDir = pickerSubDir.value.trim();
  closePicker();
  await startService(wt.path, scriptName, repoKey.value, { subDir });
}

async function handleRunCustomCommand(cmdOverride?: string): Promise<void> {
  const wt = pickerWt.value;
  if (!wt) return;
  const cmd = (cmdOverride ?? pickerCustomCmd.value).trim();
  if (!cmd) {
    showToast('请输入启动命令（如 npm run dev、python app.py）', 'warn');
    return;
  }
  const subDir = pickerSubDir.value.trim();
  closePicker();
  await startService(wt.path, '', repoKey.value, { subDir, customCommand: cmd });
}

function handleDocMouseDown(e: MouseEvent): void {
  if (!pickerWt.value) return;
  const target = e.target as Node | null;
  if (pickerMenuRef.value && target && pickerMenuRef.value.contains(target)) return;
  if (target instanceof Element && target.closest('.svc-start-btn')) return;
  closePicker();
}

function handleKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && pickerWt.value) {
    closePicker();
  }
}

function schedulePickerReposition(): void {
  if (pickerPosRaf) return;
  pickerPosRaf = window.requestAnimationFrame(() => {
    pickerPosRaf = 0;
    if (!pickerWt.value) return;
    const anchor = pickerAnchorEl.value;
    if (!isFloatingAnchorVisible(anchor)) {
      closePicker();
      return;
    }
    positionPicker(anchor);
  });
}

function handleViewportResize(): void {
  if (pickerWt.value && pickerAnchorEl.value) {
    schedulePickerReposition();
  }
}

function handleViewportScroll(e: Event): void {
  if (!pickerWt.value) return;
  const rawTarget = e.target;
  const target = rawTarget instanceof Node ? rawTarget : null;
  if (pickerMenuRef.value && target && pickerMenuRef.value.contains(target)) return;
  const anchor = pickerAnchorEl.value;
  if (!anchor || !anchor.isConnected) {
    closePicker();
    return;
  }
  // 忽略与锚点无关的局部滚动容器（例如其他运行中服务的日志面板自动滚动）
  if (target && target !== document && !target.contains(anchor)) {
    return;
  }
  schedulePickerReposition();
}

onMounted(() => {
  loadServices(servicesStore.loaded);
  document.addEventListener('mousedown', handleDocMouseDown);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('resize', handleViewportResize);
  window.addEventListener('scroll', handleViewportScroll, true);
});

onUnmounted(() => {
  cancelPickerPosRaf();
  document.removeEventListener('mousedown', handleDocMouseDown);
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('resize', handleViewportResize);
  window.removeEventListener('scroll', handleViewportScroll, true);
  if (copiedTimer !== null) {
    window.clearTimeout(copiedTimer);
    copiedTimer = null;
  }
});
</script>

<template>
  <div class="svc-panel">
    <!-- 顶部统计与批量操作条 -->
    <div class="svc-toolbar">
      <div class="svc-summary">
        <span class="svc-dot" :class="{ 'is-live': visibleScopedServices.length > 0 }"></span>
        <span v-if="visibleScopedServices.length > 0">
          {{ effectiveScope === 'all' ? '全局' : '当前项目' }} <b>{{ visibleScopedServices.length }}</b> 个运行中
          <template v-if="visibleTotalMemLabel"> · {{ visibleTotalMemLabel }}</template>
        </span>
        <span v-else class="svc-muted">
          {{ effectiveScope === 'all' ? '暂无运行中的项目服务' : '当前项目暂无运行中服务' }}
        </span>
      </div>
      <div class="svc-actions">
        <button
          v-if="hasProjectContext && (otherProjectsRunningCount > 0 || scopeMode === 'all')"
          type="button"
          class="btn btn-xs"
          :class="{ 'is-active': scopeMode === 'all' }"
          :data-tip="scopeMode === 'all' ? '切回仅看当前仓库/项目' : `查看其他项目正在运行的 ${otherProjectsRunningCount} 个服务`"
          @click="scopeMode = scopeMode === 'all' ? 'current' : 'all'"
        >
          {{ scopeMode === 'all' ? '仅看当前' : `全部(${servicesStore.items.length})` }}
        </button>
        <button
          type="button"
          class="btn btn-xs"
          :class="{ 'is-loading': servicesStore.loading }"
          :disabled="servicesStore.loading || servicesStore.stoppingAll"
          data-tip="重新扫描本机终端与后台运行中的项目服务"
          @click="loadServices(false)"
        >
          刷新
        </button>
        <button
          v-if="visibleScopedServices.length > 0"
          type="button"
          class="btn btn-xs btn-danger"
          :class="{ 'is-loading': servicesStore.stoppingAll }"
          :disabled="servicesStore.stoppingAll"
          :data-tip="effectiveScope === 'all' ? '一键停止全部已识别的项目开发服务' : '一键停止当前项目运行中的全部服务'"
          @click="stopAllServices(effectiveScope === 'all' ? undefined : currentProjectServices)"
        >
          {{ servicesStore.stoppingAll ? '关闭中…' : '全部关闭' }}
        </button>
      </div>
    </div>

    <div v-if="servicesStore.error" class="svc-err">{{ servicesStore.error }}</div>

    <!-- 区块 1：当前仓库的工作树列表（仅显示当前仓库工作树，可直接按分支启动/停止服务） -->
    <section v-if="existingWorktrees.length > 0" class="svc-section">
      <div class="svc-sec-head">
        <span class="svc-sec-title">
          {{ repoTitle }} 工作树
          <span class="svc-sec-cnt">({{ worktreeRows.length }})</span>
        </span>
        <span v-if="repoRunningCount > 0" class="svc-sec-live">{{ repoRunningCount }} 运行中</span>
      </div>

      <div v-if="!worktreeRows.length" class="svc-empty-mini">未匹配到对应工作树</div>

      <div v-else class="svc-list">
        <article
          v-for="row in worktreeRows"
          :key="row.wt.path"
          class="svc-card"
          :class="{ 'is-current': row.wt.isActive, 'is-running': row.services.length > 0 }"
        >
          <!-- 工作树分支头部 -->
          <div class="svc-head">
            <div class="svc-title-wrap">
              <span class="svc-live-dot" :class="{ 'is-idle': row.services.length === 0 }" aria-hidden="true"></span>
              <span
                class="svc-proj"
                :title="`${row.branchLabel}${!row.wt.isMain && row.wt.name && row.wt.name !== row.branchLabel ? ` (${row.wt.name})` : ''}${row.wt.note ? `\n备注：${row.wt.note}` : ''}\n${row.wt.path}`"
              >
                {{ row.branchLabel }}
              </span>
              <span
                v-if="!row.wt.isMain && row.wt.name && row.wt.name !== row.branchLabel"
                class="svc-proj-sub"
                :data-tip="row.wt.name"
                data-tip-overflow
              >
                ({{ row.wt.name }})
              </span>
              <span v-if="row.wt.isActive" class="svc-tag svc-tag-cur">当前</span>
              <span v-if="row.wt.isMain" class="svc-tag">主区</span>
              <span v-else-if="row.wt.conflictTarget?.targetEnv" class="svc-tag svc-src-external">
                解冲突:{{ row.wt.conflictTarget.targetEnv }}
              </span>
            </div>
            <div class="svc-head-actions">
              <button
                v-if="!row.wt.isActive"
                type="button"
                class="btn btn-xs btn-primary svc-switch-btn"
                :class="{ 'is-loading': switchingKey === row.wt.path }"
                :disabled="Boolean(switchingKey) || servicesStore.stoppingAll"
                data-tip="切入该工作树对应的会话窗口"
                @click="handleSwitchWorktreeSession(row)"
              >
                {{ switchingKey === row.wt.path ? '切入中…' : '切入会话' }}
              </button>
              <button
                type="button"
                class="btn btn-xs svc-start-btn"
                :class="{ 'is-loading': row.starting, 'btn-green': row.services.length === 0 }"
                :disabled="row.starting || servicesStore.stoppingAll"
                data-tip="选择该工作树 package.json 中的脚本直接启动服务"
                @click="openScriptPicker(row.wt, $event)"
              >
                {{ row.starting ? '启动中…' : '▶ 启动 ▾' }}
              </button>
            </div>
          </div>

          <!-- 工作树自定义备注 -->
          <div v-if="row.wt.note" class="svc-wt-note" :data-tip="row.wt.note" data-tip-overflow>
            <svg class="svc-wt-note-ico" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M11.5 2.5a1.5 1.5 0 0 1 2.1 2.1L6.2 12l-3 .8.8-3 7.5-7.3z" />
            </svg>
            <span class="svc-wt-note-text">{{ row.wt.note }}</span>
          </div>

          <!-- 该工作树下正在运行的服务明细 -->
          <div v-if="row.services.length > 0" class="svc-wt-runs">
            <div v-for="svc in row.services" :key="svc.id" class="svc-run-item">
              <div class="svc-run-top">
                <div class="svc-run-cmd-wrap">
                  <span class="svc-tag" :class="`svc-src-${svc.source}`">{{ svc.sourceLabel }}</span>
                  <span class="svc-cmd" :title="svc.fullCommand">{{ svc.command }}</span>
                </div>
                <div class="svc-run-btns">
                  <button
                    v-if="svc.hasLogs"
                    type="button"
                    class="btn btn-xs"
                    :class="{ 'is-active': Boolean(servicesStore.openLogPids[svc.rootPid]) }"
                    data-tip="查看/收起实时启动日志"
                    @click="toggleServiceLogs(svc.rootPid)"
                  >
                    日志
                  </button>
                  <button
                    type="button"
                    class="btn btn-xs btn-danger svc-stop-btn"
                    :class="{ 'is-loading': Boolean(servicesStore.stoppingPids[svc.rootPid]) }"
                    :disabled="Boolean(servicesStore.stoppingPids[svc.rootPid]) || servicesStore.stoppingAll"
                    :data-tip="`停止该服务进程树 (PID ${svc.rootPid})`"
                    @click="stopService(svc)"
                  >
                    {{ servicesStore.stoppingPids[svc.rootPid] ? '停止中…' : '停止' }}
                  </button>
                </div>
              </div>

              <!-- 关联会话 -->
              <div v-if="svc.conversationTitle" class="svc-conv-row">
                <button
                  type="button"
                  class="svc-conv-btn"
                  :disabled="!canSwitchConversation(svc)"
                  :data-tip="canSwitchConversation(svc) ? `点击切换到会话：${svc.conversationTitle}` : svc.conversationTitle"
                  @click="jumpToConversation(svc)"
                >
                  <span class="svc-conv-ico" aria-hidden="true">💬</span>
                  <span class="svc-conv-name">{{ svc.conversationTitle }}</span>
                  <span v-if="canSwitchConversation(svc)" class="svc-conv-arrow">↗</span>
                </button>
              </div>

              <!-- 完整访问链接 + 复制图标 -->
              <div v-if="svc.ports.length" class="svc-urls">
                <div v-for="p in svc.ports" :key="p.url" class="svc-url-row">
                  <button
                    type="button"
                    class="svc-url-link"
                    :data-tip="`在浏览器打开 ${p.url}`"
                    @click="openPort(p.url)"
                  >
                    <span class="svc-url-text">{{ p.url }}</span>
                    <span class="svc-url-open">↗</span>
                  </button>
                  <button
                    type="button"
                    class="svc-url-copy"
                    :class="{ 'is-copied': copiedUrl === p.url }"
                    :data-tip="copiedUrl === p.url ? '已复制' : '复制访问地址'"
                    aria-label="复制访问地址"
                    @click="copyUrl(p.url)"
                  >
                    <svg v-if="copiedUrl === p.url" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <polyline points="3.5 8.5 6.5 11.5 12.5 4.5" />
                    </svg>
                    <svg v-else width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                      <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
                    </svg>
                  </button>
                </div>
              </div>

              <!-- 实时日志展开区 -->
              <div v-if="servicesStore.openLogPids[svc.rootPid]" class="svc-log-box">
                <pre class="svc-log-pre">{{ (servicesStore.logsByPid[svc.rootPid]?.lines || ['正在读取日志…']).slice(-40).join('\n') }}</pre>
              </div>

              <!-- 底部元信息 -->
              <div class="svc-foot">
                <span v-if="!svc.ports.length" class="svc-port-pending">
                  <span class="svc-pending-spinner" aria-hidden="true"></span>
                  <span>编译中 / 暂未监听端口</span>
                </span>
                <span v-else class="svc-port-ready">运行中</span>
                <div class="svc-meta">
                  <span v-if="svc.memoryMb > 0">{{ formatMemory(svc.memoryMb) }}</span>
                  <span v-if="svc.uptime">{{ svc.uptime }}</span>
                  <span class="svc-pid">PID {{ svc.rootPid }}</span>
                </div>
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>

    <!-- 区块 2：其他运行中的服务（跨项目兜底；未打开 Git 仓库时直接展示全部运行中服务） -->
    <section v-if="otherRunningServices.length > 0" class="svc-section">
      <div v-if="existingWorktrees.length > 0" class="svc-sec-head">
        <span class="svc-sec-title">
          其他项目运行中服务
          <span class="svc-sec-cnt">({{ otherRunningServices.length }})</span>
        </span>
      </div>

      <div class="svc-list">
        <article
          v-for="svc in otherRunningServices"
          :key="svc.id"
          class="svc-card is-running"
          :class="{ 'is-current': svc.isCurrentWorkspace }"
        >
          <div class="svc-head">
            <div class="svc-title-wrap">
              <span class="svc-live-dot" aria-hidden="true"></span>
              <span class="svc-proj" :title="svc.cwd || svc.projectName">{{ svc.projectName }}</span>
              <span v-if="svc.isCurrentWorkspace" class="svc-tag svc-tag-cur">当前</span>
              <span class="svc-tag" :class="`svc-src-${svc.source}`">{{ svc.sourceLabel }}</span>
            </div>
            <div class="svc-run-btns">
              <button
                v-if="(svc.conversationId || svc.cwd) && !isServiceInCurrentSession(svc)"
                type="button"
                class="btn btn-xs btn-primary svc-switch-btn"
                :class="{ 'is-loading': switchingKey === (svc.id || String(svc.rootPid)) }"
                :disabled="Boolean(switchingKey) || servicesStore.stoppingAll"
                data-tip="切入该服务对应的会话窗口"
                @click="handleSwitchServiceSession(svc)"
              >
                {{ switchingKey === (svc.id || String(svc.rootPid)) ? '切入中…' : '切入会话' }}
              </button>
              <button
                v-if="svc.hasLogs"
                type="button"
                class="btn btn-xs"
                :class="{ 'is-active': Boolean(servicesStore.openLogPids[svc.rootPid]) }"
                data-tip="查看/收起实时启动日志"
                @click="toggleServiceLogs(svc.rootPid)"
              >
                日志
              </button>
              <button
                type="button"
                class="btn btn-xs btn-danger svc-stop-btn"
                :class="{ 'is-loading': Boolean(servicesStore.stoppingPids[svc.rootPid]) }"
                :disabled="Boolean(servicesStore.stoppingPids[svc.rootPid]) || servicesStore.stoppingAll"
                :data-tip="`停止该服务进程树 (PID ${svc.rootPid})`"
                @click="stopService(svc)"
              >
                {{ servicesStore.stoppingPids[svc.rootPid] ? '停止中…' : '停止' }}
              </button>
            </div>
          </div>

          <div v-if="svc.conversationTitle" class="svc-conv-row">
            <button
              type="button"
              class="svc-conv-btn"
              :disabled="!canSwitchConversation(svc)"
              :data-tip="canSwitchConversation(svc) ? `点击切换到会话：${svc.conversationTitle}` : svc.conversationTitle"
              @click="jumpToConversation(svc)"
            >
              <span class="svc-conv-ico" aria-hidden="true">💬</span>
              <span class="svc-conv-name">{{ svc.conversationTitle }}</span>
              <span v-if="canSwitchConversation(svc)" class="svc-conv-arrow">↗</span>
            </button>
          </div>

          <div class="svc-cmd" :title="svc.fullCommand">{{ svc.command }}</div>

          <div v-if="svc.ports.length" class="svc-urls">
            <div v-for="p in svc.ports" :key="p.url" class="svc-url-row">
              <button
                type="button"
                class="svc-url-link"
                :data-tip="`在浏览器打开 ${p.url}`"
                @click="openPort(p.url)"
              >
                <span class="svc-url-text">{{ p.url }}</span>
                <span class="svc-url-open">↗</span>
              </button>
              <button
                type="button"
                class="svc-url-copy"
                :class="{ 'is-copied': copiedUrl === p.url }"
                :data-tip="copiedUrl === p.url ? '已复制' : '复制访问地址'"
                aria-label="复制访问地址"
                @click="copyUrl(p.url)"
              >
                <svg v-if="copiedUrl === p.url" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
                <svg v-else width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                  <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
                </svg>
              </button>
            </div>
          </div>

          <div v-if="servicesStore.openLogPids[svc.rootPid]" class="svc-log-box">
            <pre class="svc-log-pre">{{ (servicesStore.logsByPid[svc.rootPid]?.lines || ['正在读取日志…']).slice(-40).join('\n') }}</pre>
          </div>

          <div v-if="svc.cwd" class="svc-cwd" :title="svc.cwd">{{ shortPath(svc.cwd) }}</div>

          <div class="svc-foot">
            <span v-if="!svc.ports.length" class="svc-port-pending">
              <span class="svc-pending-spinner" aria-hidden="true"></span>
              <span>编译中 / 暂未监听端口</span>
            </span>
            <span v-else class="svc-port-ready">运行中</span>
            <div class="svc-meta">
              <span v-if="svc.memoryMb > 0">{{ formatMemory(svc.memoryMb) }}</span>
              <span v-if="svc.uptime">{{ svc.uptime }}</span>
              <span class="svc-pid">PID {{ svc.rootPid }}</span>
            </div>
          </div>
        </article>
      </div>
    </section>

    <!-- 无仓库且无运行中服务时的空态 -->
    <div v-if="!existingWorktrees.length && !otherRunningServices.length && !(servicesStore.loading && !servicesStore.loaded)" class="svc-empty">
      <div class="svc-empty-title">
        {{ repoStore.searchQuery.trim() ? '未匹配到相关服务' : (effectiveScope === 'current' ? '当前项目暂无运行中的服务' : '当前没有运行中的项目服务') }}
      </div>
      <div class="svc-empty-sub">
        <template v-if="effectiveScope === 'current' && otherProjectsRunningCount > 0">
          其他项目另有 {{ otherProjectsRunningCount }} 个运行中服务，点击右上角「全部({{ servicesStore.items.length }})」可跨项目查看或一键关闭。
        </template>
        <template v-else>
          打开任意 Git 仓库后，可在此直接按工作树分支一键启动/停止开发服务；也会自动识别悬浮终端、Agent 后台与外部终端中的运行中服务。
        </template>
      </div>
    </div>

    <div v-if="servicesStore.loading && !servicesStore.loaded && !existingWorktrees.length" class="empty-tip">
      正在扫描运行中的终端与项目服务…
    </div>

    <!-- 脚本选择悬浮弹窗（Teleport 到 body，避免被滚动区裁切） -->
    <Teleport to="body">
      <div
        v-if="pickerWt"
        ref="pickerMenuRef"
        class="svc-picker-pop"
        :style="pickerPos"
      >
        <div class="svc-picker-head">
          <span class="svc-picker-title" :title="pickerWt.branch || pickerWt.name">
            启动 · {{ pickerWt.branch || pickerWt.name }}
          </span>
          <span class="svc-picker-pm">{{ pickerPm }}</span>
        </div>

        <div class="svc-picker-body">
          <!-- 自动探测到的多子目录快选（有子目录 package.json 时展示） -->
          <div v-if="pickerPackageDirs.length > 1 || (pickerPackageDirs.length === 1 && pickerPackageDirs[0])" class="svc-picker-subdirs">
            <span class="svc-picker-sub-lbl">目录：</span>
            <button
              v-for="dir in pickerPackageDirs"
              :key="dir || '.'"
              type="button"
              class="svc-picker-dir-chip"
              :class="{ 'is-active': pickerSubDir.trim() === dir }"
              @click="applyPickerSubDir(dir)"
            >
              {{ dir || '根目录' }}
            </button>
          </div>

          <div v-if="pickerLoading" class="svc-picker-tip">正在读取启动脚本…</div>
          <div v-else-if="pickerError" class="svc-picker-tip is-err">{{ pickerError }}</div>
          <div v-else-if="!pickerScripts.length" class="svc-picker-tip">
            当前目录未找到 package.json 脚本，可在下方指定目录或直接输入命令启动
          </div>

          <div v-else class="svc-picker-list">
            <button
              v-for="sc in pickerDevScripts"
              :key="sc.name"
              type="button"
              class="svc-picker-item"
              :title="sc.command"
              @click="handlePickScript(sc.name)"
            >
              <div class="svc-picker-item-top">
                <span class="svc-picker-name">{{ sc.name }}</span>
                <span v-if="sc.name === getLastScriptForRepo(repoKey)" class="svc-picker-badge is-last">常用</span>
                <span v-else class="svc-picker-badge">dev</span>
              </div>
              <div class="svc-picker-cmd">{{ sc.command }}</div>
            </button>

            <template v-if="pickerOtherScripts.length > 0">
              <button
                type="button"
                class="svc-picker-more"
                @click="pickerShowAll = !pickerShowAll; nextTick(() => positionPicker(pickerAnchorEl))"
              >
                {{ pickerShowAll ? '收起其他脚本' : `展开其他脚本 (${pickerOtherScripts.length})` }}
              </button>
              <template v-if="pickerShowAll">
                <button
                  v-for="sc in pickerOtherScripts"
                  :key="sc.name"
                  type="button"
                  class="svc-picker-item"
                  :title="sc.command"
                  @click="handlePickScript(sc.name)"
                >
                  <div class="svc-picker-item-top">
                    <span class="svc-picker-name">{{ sc.name }}</span>
                  </div>
                  <div class="svc-picker-cmd">{{ sc.command }}</div>
                </button>
              </template>
            </template>
          </div>

          <!-- 自定义启动目录 & 手动输入启动命令 -->
          <div class="svc-picker-custom">
            <button
              v-if="pickerScripts.length > 0"
              type="button"
              class="svc-picker-custom-toggle"
              @click="pickerCustomOpen = !pickerCustomOpen; nextTick(() => positionPicker(pickerAnchorEl))"
            >
              <span>{{ pickerCustomOpen ? '▾ 自定义目录 / 命令启动' : '▸ 自定义目录 / 命令启动' }}</span>
            </button>

            <div v-if="pickerCustomOpen || !pickerScripts.length" class="svc-picker-custom-form">
              <label class="svc-picker-field">
                <span class="svc-picker-lbl">启动目录（相对工作树或绝对路径，可留空）</span>
                <div class="svc-picker-input-row">
                  <input
                    v-model="pickerSubDir"
                    type="text"
                    class="svc-picker-input"
                    placeholder="如 frontend/web 或 packages/app"
                    @keydown.enter.prevent="applyPickerSubDir()"
                  />
                  <button
                    type="button"
                    class="btn btn-xs"
                    data-tip="按该目录重新扫描 package.json 脚本"
                    @click="applyPickerSubDir()"
                  >
                    读取
                  </button>
                </div>
              </label>

              <label class="svc-picker-field">
                <span class="svc-picker-lbl">手动启动命令</span>
                <div class="svc-picker-input-row">
                  <input
                    v-model="pickerCustomCmd"
                    type="text"
                    class="svc-picker-input"
                    placeholder="如 npm run dev、python app.py、go run ."
                    @keydown.enter.prevent="handleRunCustomCommand()"
                  />
                  <button
                    type="button"
                    class="btn btn-xs btn-green"
                    :disabled="!pickerCustomCmd.trim()"
                    @click="handleRunCustomCommand()"
                  >
                    启动
                  </button>
                </div>
              </label>

              <div v-if="pickerRecentCmds.length > 0" class="svc-picker-recents">
                <span class="svc-picker-sub-lbl">最近：</span>
                <button
                  v-for="rc in pickerRecentCmds"
                  :key="rc"
                  type="button"
                  class="svc-picker-dir-chip"
                  :title="`点击直接运行：${rc}`"
                  @click="handleRunCustomCommand(rc)"
                >
                  {{ rc }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.svc-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.svc-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--gb-radius-sm);
  background: var(--gb-card);
  border: 1px solid var(--gb-border);
}
.svc-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--gb-fg);
  min-width: 0;
}
.svc-summary b {
  font-weight: 600;
}
.svc-muted {
  color: var(--gb-muted);
}
.svc-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--gb-subtle);
  flex-shrink: 0;
}
.svc-dot.is-live {
  background: var(--gb-green);
  box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--gb-green) 24%, transparent);
}
.svc-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.svc-err {
  padding: 6px 8px;
  border-radius: var(--gb-radius-sm);
  background: rgba(208, 48, 80, 0.12);
  border: 1px solid rgba(208, 48, 80, 0.35);
  color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg));
  font-size: 11.5px;
}
.svc-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.svc-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 2px;
}
.svc-sec-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--gb-muted);
}
.svc-sec-cnt {
  font-weight: 400;
  opacity: 0.8;
}
.svc-sec-live {
  font-size: 10.5px;
  color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg));
}
.svc-empty-mini {
  padding: 14px 8px;
  text-align: center;
  font-size: 11.5px;
  color: var(--gb-subtle);
}
.svc-empty {
  padding: 26px 14px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.svc-empty-title {
  font-size: 12.5px;
  color: var(--gb-muted);
}
.svc-empty-sub {
  font-size: 11px;
  line-height: 1.55;
  color: var(--gb-subtle);
}
.svc-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.svc-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 9px;
  border-radius: var(--gb-radius);
  background: var(--gb-card);
  border: 1px solid var(--gb-border);
  transition: border-color 0.16s var(--gb-ease), background-color 0.16s var(--gb-ease);
}
.svc-card:hover {
  border-color: color-mix(in srgb, var(--gb-fg) 22%, transparent);
  background: var(--gb-card-hover);
}
.svc-card.is-current {
  border-color: color-mix(in srgb, var(--gb-primary) 42%, var(--gb-border));
}
.svc-card.is-running {
  border-color: color-mix(in srgb, var(--gb-green) 36%, var(--gb-border));
}
.svc-card.is-current.is-running {
  border-color: color-mix(in srgb, var(--gb-primary) 48%, var(--gb-border));
}
.svc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.svc-title-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.svc-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--gb-green);
  flex-shrink: 0;
}
.svc-live-dot.is-idle {
  background: var(--gb-subtle);
  opacity: 0.55;
}
.svc-proj {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--gb-fg);
  min-width: 0;
  flex-shrink: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-proj-sub {
  font-size: 11px;
  font-weight: 400;
  color: var(--gb-subtle);
  min-width: 0;
  flex-shrink: 2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-wt-note {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 4px;
  width: auto;
  max-width: 100%;
  min-width: 0;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--gb-amber) 32%, var(--gb-border));
  background: color-mix(in srgb, var(--gb-amber) 10%, transparent);
  color: color-mix(in srgb, var(--gb-amber) 76%, var(--gb-fg));
  font-size: 11px;
  font-weight: 500;
  line-height: 1.45;
}
.svc-wt-note-ico {
  flex-shrink: 0;
  opacity: 0.85;
}
.svc-wt-note-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-tag {
  font-size: 10px;
  line-height: 1.3;
  padding: 1px 5px;
  border-radius: 999px;
  border: 1px solid var(--gb-border);
  color: var(--gb-muted);
  white-space: nowrap;
  flex-shrink: 0;
}
.svc-tag-cur {
  border-color: color-mix(in srgb, var(--gb-primary) 45%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
  color: var(--gb-primary-text);
}
.svc-src-ghostty {
  border-color: color-mix(in srgb, var(--gb-green) 40%, transparent);
  background: color-mix(in srgb, var(--gb-green) 12%, transparent);
  color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg));
}
.svc-src-panel {
  border-color: color-mix(in srgb, var(--gb-primary) 42%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 12%, transparent);
  color: var(--gb-primary-text);
}
.svc-src-agent {
  border-color: color-mix(in srgb, var(--gb-purple) 45%, transparent);
  background: color-mix(in srgb, var(--gb-purple) 14%, transparent);
  color: color-mix(in srgb, var(--gb-purple) 78%, var(--gb-fg));
}
.svc-src-external {
  border-color: color-mix(in srgb, var(--gb-amber) 42%, transparent);
  background: color-mix(in srgb, var(--gb-amber) 12%, transparent);
  color: color-mix(in srgb, var(--gb-amber) 72%, var(--gb-fg));
}
.svc-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.svc-switch-btn,
.svc-start-btn,
.svc-stop-btn {
  flex-shrink: 0;
}
.svc-wt-runs {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 5px;
  border-top: 1px dashed var(--gb-border);
}
.svc-run-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.svc-run-item + .svc-run-item {
  padding-top: 5px;
  border-top: 1px dashed var(--gb-border);
}
.svc-run-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.svc-run-cmd-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.svc-run-btns {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.svc-conv-row {
  display: flex;
  align-items: center;
  min-width: 0;
}
.svc-conv-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 6px;
  border-radius: var(--gb-radius-sm);
  border: 1px solid color-mix(in srgb, var(--gb-primary) 26%, var(--gb-border));
  background: color-mix(in srgb, var(--gb-primary) 8%, transparent);
  color: var(--gb-primary-text);
  font-size: 11px;
  line-height: 1.35;
  cursor: pointer;
  transition: background-color 0.15s var(--gb-ease), border-color 0.15s var(--gb-ease);
}
.svc-conv-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--gb-primary) 16%, transparent);
  border-color: color-mix(in srgb, var(--gb-primary) 50%, transparent);
}
.svc-conv-btn:disabled {
  cursor: default;
  opacity: 0.85;
}
.svc-conv-ico {
  font-size: 10.5px;
  flex-shrink: 0;
}
.svc-conv-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-conv-arrow {
  font-size: 10px;
  opacity: 0.75;
  flex-shrink: 0;
}
.svc-cmd {
  font-family: var(--gb-font-mono);
  font-size: 11px;
  color: var(--gb-fg);
  opacity: 0.9;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-cwd {
  font-size: 10.5px;
  color: var(--gb-subtle);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.svc-urls {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.svc-url-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.svc-url-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 0 1 auto;
  max-width: calc(100% - 28px);
  padding: 2px 7px;
  border-radius: var(--gb-radius-sm);
  border: 1px solid color-mix(in srgb, var(--gb-green) 36%, var(--gb-border));
  background: color-mix(in srgb, var(--gb-green) 10%, transparent);
  color: color-mix(in srgb, var(--gb-green) 86%, var(--gb-fg));
  font-family: var(--gb-font-mono);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease);
}
.svc-url-link:hover {
  background: color-mix(in srgb, var(--gb-green) 18%, transparent);
  border-color: var(--gb-green);
}
.svc-url-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-url-open {
  font-size: 10px;
  opacity: 0.78;
  flex-shrink: 0;
}
.svc-url-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: var(--gb-radius-sm);
  border: 1px solid var(--gb-border);
  background: var(--gb-card);
  color: var(--gb-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease), background-color 0.14s var(--gb-ease);
}
.svc-url-copy:hover {
  color: var(--gb-fg);
  border-color: color-mix(in srgb, var(--gb-fg) 26%, transparent);
  background: var(--gb-card-hover);
}
.svc-url-copy.is-copied {
  color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg));
  border-color: color-mix(in srgb, var(--gb-green) 45%, transparent);
  background: color-mix(in srgb, var(--gb-green) 12%, transparent);
}
.svc-log-box {
  max-height: 150px;
  overflow: auto;
  padding: 6px 8px;
  border-radius: var(--gb-radius-sm);
  background: color-mix(in srgb, var(--gb-fg) 5%, var(--gb-bg));
  border: 1px solid var(--gb-border);
}
.svc-log-pre {
  margin: 0;
  font-family: var(--gb-font-mono);
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--gb-fg);
  white-space: pre-wrap;
  word-break: break-all;
}
.svc-port-ready {
  font-size: 10.5px;
  color: color-mix(in srgb, var(--gb-green) 76%, var(--gb-muted));
}
.svc-port-pending {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: var(--gb-subtle);
}
.svc-pending-spinner {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 1.5px solid color-mix(in srgb, var(--gb-primary) 28%, var(--gb-border));
  border-top-color: var(--gb-primary);
  animation: gb-spin 0.75s linear infinite;
  flex-shrink: 0;
}
.svc-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 10.5px;
  color: var(--gb-muted);
  font-family: var(--gb-font-mono);
}
.svc-pid {
  color: var(--gb-subtle);
}
</style>

<style>
/* Teleport 到 body 的启动脚本悬浮菜单（自适应深浅色主题） */
.svc-picker-pop {
  position: fixed;
  z-index: 9990;
  width: 296px;
  max-width: calc(100vw - 16px);
  max-height: min(400px, calc(100vh - 16px));
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--gb-bg) 98%, var(--gb-fg));
  color: var(--gb-fg);
  border: 1px solid color-mix(in srgb, var(--gb-fg) 16%, transparent);
  border-radius: var(--gb-radius);
  box-shadow: var(--gb-shadow-pop);
  overflow: hidden;
  backdrop-filter: blur(10px);
  animation: gb-pop-in 0.14s var(--gb-ease);
}
.svc-picker-body {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  min-height: 0;
}
.svc-picker-subdirs,
.svc-picker-recents {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 6px 8px 2px;
}
.svc-picker-recents {
  padding: 2px 0 0;
}
.svc-picker-sub-lbl {
  font-size: 10.5px;
  color: var(--gb-subtle);
}
.svc-picker-dir-chip {
  max-width: 100%;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--gb-border);
  background: var(--gb-card);
  color: var(--gb-muted);
  font-family: var(--gb-font-mono);
  font-size: 10px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease), background-color 0.14s var(--gb-ease);
}
.svc-picker-dir-chip:hover {
  color: var(--gb-fg);
  border-color: color-mix(in srgb, var(--gb-fg) 26%, transparent);
  background: var(--gb-card-hover);
}
.svc-picker-dir-chip.is-active {
  border-color: color-mix(in srgb, var(--gb-primary) 48%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
  color: var(--gb-primary-text);
}
.svc-picker-custom {
  flex-shrink: 0;
  border-top: 1px solid var(--gb-border);
  background: var(--gb-card);
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.svc-picker-custom-toggle {
  padding: 2px 0;
  border: none;
  background: transparent;
  color: var(--gb-muted);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}
.svc-picker-custom-toggle:hover {
  color: var(--gb-fg);
}
.svc-picker-custom-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.svc-picker-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.svc-picker-lbl {
  font-size: 10.5px;
  color: var(--gb-muted);
}
.svc-picker-input-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.svc-picker-input {
  flex: 1;
  min-width: 0;
  padding: 3px 6px;
  border-radius: var(--gb-radius-sm);
  border: 1px solid var(--gb-border);
  background: var(--gb-bg);
  color: var(--gb-fg);
  font-family: var(--gb-font-mono);
  font-size: 11px;
  outline: none;
}
.svc-picker-input:focus {
  border-color: var(--gb-primary);
}
.svc-picker-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 9px;
  border-bottom: 1px solid var(--gb-border);
  background: var(--gb-card);
}
.svc-picker-title {
  font-size: 11.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-picker-pm {
  font-family: var(--gb-font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 999px;
  border: 1px solid var(--gb-border);
  color: var(--gb-muted);
  flex-shrink: 0;
}
.svc-picker-tip {
  flex-shrink: 0;
  padding: 12px 10px;
  font-size: 11.5px;
  color: var(--gb-muted);
  text-align: center;
}
.svc-picker-tip.is-err {
  color: color-mix(in srgb, var(--gb-red) 82%, var(--gb-fg));
}
.svc-picker-list {
  flex-shrink: 0;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.svc-picker-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 5px 7px;
  border: 1px solid transparent;
  border-radius: var(--gb-radius-sm);
  background: transparent;
  color: var(--gb-fg);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s var(--gb-ease), border-color 0.14s var(--gb-ease);
}
.svc-picker-item:hover {
  background: var(--gb-card-hover);
  border-color: var(--gb-border);
}
.svc-picker-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.svc-picker-name {
  font-family: var(--gb-font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--gb-fg);
}
.svc-picker-badge {
  font-size: 9.5px;
  padding: 0 5px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--gb-green) 40%, transparent);
  background: color-mix(in srgb, var(--gb-green) 12%, transparent);
  color: color-mix(in srgb, var(--gb-green) 80%, var(--gb-fg));
}
.svc-picker-badge.is-last {
  border-color: color-mix(in srgb, var(--gb-primary) 45%, transparent);
  background: color-mix(in srgb, var(--gb-primary) 14%, transparent);
  color: var(--gb-primary-text);
}
.svc-picker-cmd {
  font-family: var(--gb-font-mono);
  font-size: 10px;
  color: var(--gb-subtle);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.svc-picker-more {
  margin-top: 2px;
  padding: 5px 7px;
  border: none;
  border-top: 1px dashed var(--gb-border);
  background: transparent;
  color: var(--gb-primary-text);
  font-size: 11px;
  cursor: pointer;
  text-align: center;
}
.svc-picker-more:hover {
  text-decoration: underline;
}
</style>
