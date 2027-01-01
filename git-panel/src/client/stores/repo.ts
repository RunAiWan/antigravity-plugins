import { reactive, computed } from 'vue';
import type { IdeItem, RepoState } from '@shared/types';
import { apiGet, apiPost, copyToClipboard } from '@/api/client';
import { isWinPlatform, normalizeWsPath, samePath } from '@/utils/path';
import { showToast } from '@/stores/toast';

export type MainTab = 'local' | 'remote' | 'worktrees' | 'changes' | 'stash' | 'commits' | 'services' | 'aigw';

const PENDING_TAB_KEY = 'gp_pending_tab';
let loadStateSeq = 0;

export const repoStore = reactive({
  workspaces: [] as string[],
  activeWorkspace: '',
  repo: null as RepoState | null,
  loading: false,
  error: '',
  etag: '',
  lastLoadAt: 0,
  tab: 'local' as MainTab,
  searchQuery: '',
  ides: [] as IdeItem[],
  preferredIdeId: localStorage.getItem('gb_preferred_ide') || localStorage.getItem('gp_ide_id') || '',
  showCreateBranch: false,
  createBranchPresetBase: '',
  showCreateWorktree: false,
  createWorktreePreset: null as { mode: 'new-branch' | 'existing' | 'detach'; base: string } | null,
  showWtConflictBox: false,
  pendingCommitMsg: '',
  pendingSubCommitMsg: {} as Record<string, string>,
  commitDraftByWs: {} as Record<string, string>,
  autoStageAllByWs: {} as Record<string, boolean>,
  showMrPanel: false,
  showAiSettings: false,
  showTaskSourceModal: false,
  ztPicker: {
    open: false,
    branch: '',
    workspace: '',
    anchorRect: null as { left: number; right: number; top: number; bottom: number; width: number; height: number } | null,
    onSelect: null as ((item: any) => void) | null,
    multiSelect: false,
    selectedKeys: [] as string[],
  },
  pendingAction: null as { type: string; target: string } | null,
  taskDetailItem: null as any,
  taskCompleteTarget: null as { branch: string; workspace: string; item: any; mode?: 'start' | 'complete' | 'reassign' } | null,
  mrFallbackBanner: null as { text: string; mrUrl: string; mrCreated?: boolean } | null,
  mainRepoCollapsed: false,
  subPanelOpen: {} as Record<string, boolean>,
  updateInfo: null as { hasUpdate: boolean; localVersion: string; remoteVersion: string; releaseUrl?: string; notes?: string } | null,
  checkingUpdate: false,
  updatingPlugin: false,
  updatePhase: '' as '' | 'updating' | 'reloading',
  updatedBanner: null as { version: string; message: string } | null,
  lastSwitchAttempt: null as { key: string; ts: number } | null,
  inFlightLoad: null as Promise<void> | null,
  mutatingCount: 0,
  conflictFinishing: false,
  conflictFinishMode: '' as '' | 'push' | 'abort',
});

export function beginMutation(): void {
  repoStore.mutatingCount += 1;
}

export function endMutation(): void {
  repoStore.mutatingCount = Math.max(0, repoStore.mutatingCount - 1);
}

export const currentWorktree = computed(() => {
  const r = repoStore.repo;
  if (!r?.worktrees?.length) return null;
  return r.worktrees.find((w) => w.isActive || samePath(w.path, r.repoRoot)) || r.worktrees[0] || null;
});

export const isSubWorktree = computed(() => {
  const r = repoStore.repo;
  if (!r || !r.mainRepoRoot) return false;
  return !samePath(r.repoRoot, r.mainRepoRoot);
});

export const isViewingSubmodule = computed(() => {
  const r = repoStore.repo;
  if (!r?.submodules?.length) return false;
  return r.submodules.some((s) => samePath(s.path, repoStore.activeWorkspace));
});

export function setTab(next: MainTab): void {
  repoStore.tab = next;
  repoStore.pendingAction = null;
}

export function openCreateBranchFrom(baseBranch: string): void {
  if (repoStore.tab === 'worktrees') repoStore.tab = 'local';
  repoStore.showMrPanel = false;
  repoStore.createBranchPresetBase = baseBranch;
  repoStore.showCreateBranch = true;
}

export function openCreateWorktreeFrom(mode: 'new-branch' | 'existing' | 'detach', baseBranch: string): void {
  repoStore.tab = 'worktrees';
  repoStore.showWtConflictBox = false;
  repoStore.createWorktreePreset = { mode, base: baseBranch };
  repoStore.showCreateWorktree = true;
}

export function setPendingAction(type: string, target: string): void {
  repoStore.pendingAction = { type, target };
}

export function clearPendingAction(): void {
  repoStore.pendingAction = null;
}

export function isPendingAction(type: string, target: string): boolean {
  return Boolean(
    repoStore.pendingAction
    && repoStore.pendingAction.type === type
    && repoStore.pendingAction.target === target,
  );
}

let lastPickerAnchorEl: HTMLElement | null = null;

export function openZentaoPicker(opts: {
  anchorEl?: HTMLElement | null;
  branch: string;
  workspace?: string;
  onSelect?: ((item: any) => void) | null;
  multiSelect?: boolean;
  selectedKeys?: string[];
}): void {
  const rect = opts.anchorEl?.getBoundingClientRect();
  // 再次点同一个按钮则关闭（同时兼容分支任务条与新建工作树的 onSelect 模式）
  if (
    repoStore.ztPicker.open
    && (
      (opts.anchorEl && lastPickerAnchorEl === opts.anchorEl)
      || (!opts.onSelect && !repoStore.ztPicker.onSelect && repoStore.ztPicker.branch === opts.branch)
    )
  ) {
    closeZentaoPicker();
    return;
  }
  lastPickerAnchorEl = opts.anchorEl || null;
  repoStore.ztPicker.branch = opts.branch;
  repoStore.ztPicker.workspace = opts.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  repoStore.ztPicker.anchorRect = rect
    ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }
    : null;
  repoStore.ztPicker.onSelect = opts.onSelect || null;
  repoStore.ztPicker.multiSelect = Boolean(opts.multiSelect);
  repoStore.ztPicker.selectedKeys = Array.isArray(opts.selectedKeys) ? [...opts.selectedKeys] : [];
  repoStore.ztPicker.open = true;
}

export function closeZentaoPicker(): void {
  lastPickerAnchorEl = null;
  repoStore.ztPicker.open = false;
  repoStore.ztPicker.onSelect = null;
  repoStore.ztPicker.multiSelect = false;
  repoStore.ztPicker.selectedKeys = [];
}

export function toggleMainRepo(): void {
  repoStore.mainRepoCollapsed = !repoStore.mainRepoCollapsed;
}

export function toggleSubPanel(subPath: string): void {
  if (!subPath) return;
  repoStore.subPanelOpen[subPath] = !repoStore.subPanelOpen[subPath];
}

// 用 localStorage（对齐旧版 gb_pending_tab）：宿主切会话会重建面板 iframe，
// sessionStorage 随旧浏览上下文丢失，导致新 iframe 回到默认 Tab 并整壳重新加载。
export function markPendingTab(tab: MainTab): void {
  try {
    localStorage.setItem(PENDING_TAB_KEY, JSON.stringify({ tab, at: Date.now() }));
  } catch {}
}

export function consumePendingTab(): MainTab | null {
  try {
    const raw = localStorage.getItem(PENDING_TAB_KEY);
    if (!raw) return null;
    localStorage.removeItem(PENDING_TAB_KEY);
    const parsed = JSON.parse(raw);
    if (parsed?.tab && Date.now() - Number(parsed.at || 0) < 15000) {
      return parsed.tab as MainTab;
    }
  } catch {}
  return null;
}

export async function syncStateAfterAction(nextState: RepoState | null | undefined, isSubmodule = false): Promise<void> {
  if (isSubmodule) {
    await loadState(false);
  } else {
    applyRepoState(nextState);
  }
}

export function applyRepoState(nextState: RepoState | null | undefined): void {
  if (!nextState || !nextState.ok) return;
  if (nextState.unchanged) {
    repoStore.lastLoadAt = Date.now();
    return;
  }
  repoStore.repo = nextState;
  repoStore.etag = nextState.etag || '';
  repoStore.error = '';
  repoStore.lastLoadAt = Date.now();
}

export async function loadState(silent = false, fast = false, refreshBugs = false): Promise<void> {
  if (silent && (repoStore.inFlightLoad || repoStore.pendingAction || repoStore.mutatingCount > 0)) return;
  const ws = repoStore.activeWorkspace || repoStore.workspaces[0] || '';
  if (!ws) {
    if (!silent) {
      repoStore.error = '';
      repoStore.loading = false;
    }
    return;
  }
  const seq = ++loadStateSeq;
  const params = new URLSearchParams();
  params.set('workspace', ws);
  if (silent && repoStore.etag) params.set('etag', repoStore.etag);
  if (fast) params.set('fast', '1');
  if (refreshBugs) params.set('refreshBugs', '1');

  let task: Promise<void>;
  const isStale = () => {
    const curWs = repoStore.activeWorkspace || repoStore.workspaces[0] || '';
    return seq !== loadStateSeq || !samePath(ws, curWs);
  };
  task = (async () => {
    if (!silent) repoStore.loading = true;
    try {
      const res = await apiGet<RepoState>(`/api/state?${params.toString()}`);
      if (isStale() || (silent && repoStore.mutatingCount > 0)) return;
      if (!res.ok) {
        if (!silent) repoStore.error = res.error || '加载 Git 仓库状态失败';
        return;
      }
      applyRepoState(res);
    } catch (err: any) {
      if (isStale()) return;
      if (!silent) repoStore.error = err?.message || '连接后台服务失败';
    } finally {
      if (seq === loadStateSeq) {
        if (!silent) repoStore.loading = false;
        repoStore.inFlightLoad = null;
      }
    }
  })();
  repoStore.inFlightLoad = task;
  await task;
}

export function syncFromHostWorkspaces(uris: string[], opts: { forceRefresh?: boolean } = {}): void {
  const cleaned = (uris || []).map((u) => String(u || '').trim()).filter(Boolean);
  repoStore.workspaces = cleaned;
  const primary = cleaned[0] || '';
  if (!primary) {
    if (repoStore.activeWorkspace || repoStore.repo) {
      repoStore.activeWorkspace = '';
      repoStore.repo = null;
      repoStore.etag = '';
      repoStore.error = '';
    }
    return;
  }
  if (!repoStore.activeWorkspace || !samePath(repoStore.activeWorkspace, primary)) {
    const belongsToSameRepo = Boolean(
      repoStore.repo?.worktrees?.some((w) => samePath(w.path, primary))
      || (repoStore.repo?.repoRoot && samePath(repoStore.repo.repoRoot, primary)),
    );
    repoStore.activeWorkspace = primary;
    repoStore.etag = '';
    if (!belongsToSameRepo) {
      repoStore.repo = null;
      repoStore.error = '';
    }
    loadState(false);
    return;
  }
  if (opts.forceRefresh || (!repoStore.repo && !repoStore.loading)) {
    repoStore.etag = '';
    loadState(false);
  }
}

export function resetMainScrollTop(): void {
  if (typeof document === 'undefined') return;
  const doReset = () => {
    const el = document.querySelector<HTMLElement>('.main-scroll');
    if (el) el.scrollTop = 0;
  };
  doReset();
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(doReset);
  }
}

export async function openWorktreeSession(
  wtPath: string,
  branchHint = '',
  forceNew = false,
  triggerTaskPlan = false,
  taskKey = '',
  extraOpts?: { planExtraContext?: string; planExtraDocs?: any[] },
): Promise<boolean> {
  if (!wtPath) return false;
  try {
    const wtKey = normalizeWsPath(wtPath);
    const now = Date.now();
    const bypassCache = Boolean(
      !forceNew
      && repoStore.lastSwitchAttempt
      && repoStore.lastSwitchAttempt.key === wtKey
      && now - repoStore.lastSwitchAttempt.ts < 8000,
    );
    repoStore.lastSwitchAttempt = { key: wtKey, ts: now };
    const matchedWt = (repoStore.repo?.worktrees || []).find((w) => samePath(w.path, wtPath));
    const res = await apiPost('/api/worktree/session', {
      workspace: wtPath,
      worktreePath: wtPath,
      branch: branchHint,
      forceNew,
      bypassCache,
      triggerTaskPlan: Boolean(triggerTaskPlan),
      taskKey: String(taskKey || '').trim(),
      ...(extraOpts?.planExtraContext ? { planExtraContext: extraOpts.planExtraContext } : {}),
      ...(Array.isArray(extraOpts?.planExtraDocs) && extraOpts!.planExtraDocs!.length
        ? { planExtraDocs: extraOpts!.planExtraDocs }
        : {}),
      mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
      isMain: matchedWt ? Boolean(matchedWt.isMain) : undefined,
    });
    if (!res.ok) {
      showToast(res.error || '切换会话失败', 'err');
      return false;
    }
    if (res.conversationId && window.sidecar?.ui?.toggleConversation) {
      if (repoStore.tab === 'worktrees') markPendingTab('worktrees');
      if (res.conversationId !== window.sidecar.conversationId || forceNew) {
        window.sidecar.ui.toggleConversation(res.conversationId);
      } else if (!samePath(wtPath, repoStore.activeWorkspace)) {
        // 宿主未切换 iframe（同一会话 ID）时，至少确保当前面板数据与目标工作区一致
        repoStore.activeWorkspace = wtPath;
        repoStore.etag = '';
        await loadState(false);
      }
      resetMainScrollTop();
      showToast(res.message || '已切换会话窗口', 'ok');
      return true;
    }
    // 无宿主 toggleConversation 时在面板内切换工作区
    repoStore.activeWorkspace = wtPath;
    repoStore.etag = '';
    await loadState(false);
    resetMainScrollTop();
    return true;
  } catch (err: any) {
    showToast(err?.message || '切换会话失败', 'err');
    return false;
  }
}

export async function sendTaskPlanToCurrentSession(
  wtPath: string,
  branchHint = '',
  taskKey = '',
): Promise<boolean> {
  if (!wtPath) return false;
  if (!window.sidecar?.agent?.sendMessage) {
    return openWorktreeSession(wtPath, branchHint, true, true, taskKey);
  }
  try {
    const res = await apiPost('/api/worktree/session', {
      workspace: wtPath,
      worktreePath: wtPath,
      branch: branchHint,
      triggerTaskPlan: true,
      taskKey: String(taskKey || '').trim(),
      promptOnly: true,
      mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
    });
    if (!res.ok || !res.prompt) {
      showToast(res.error || '生成任务计划失败', 'err');
      return false;
    }
    await window.sidecar.agent.sendMessage(res.prompt, { workspace: wtPath });
    resetMainScrollTop();
    showToast(`已向当前对话发送任务计划：${res.title || res.item?.displayId || branchHint}`, 'ok', 4000);
    return true;
  } catch (err: any) {
    showToast(err?.message || '发送任务计划失败', 'err');
    return false;
  }
}

export async function triggerFixBugWithSkill(opts: {
  bugs: any[];
  workspace: string;
  branch: string;
  binding?: any | null;
  isCurrentWorkspace?: boolean;
}): Promise<boolean> {
  const bugs = Array.isArray(opts.bugs) ? opts.bugs.filter(Boolean) : [];
  if (!bugs.length) return false;
  const wtPath = String(opts.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace || '').trim();
  const branch = String(opts.branch || '').trim();
  const activeWs = repoStore.repo?.repoRoot || repoStore.activeWorkspace || '';
  const isCurrent = typeof opts.isCurrentWorkspace === 'boolean'
    ? opts.isCurrentWorkspace
    : Boolean(wtPath && activeWs && samePath(wtPath, activeWs) && (!branch || branch === repoStore.repo?.currentBranch));

  try {
    if (isCurrent && window.sidecar?.agent?.sendMessage) {
      const res = await apiPost('/api/worktree/fix-bug', {
        workspace: wtPath,
        worktreePath: wtPath,
        mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
        branch,
        bugs,
        taskBinding: opts.binding || null,
        promptOnly: true,
      });
      if (!res.ok || !res.prompt) {
        showToast(res.error || '生成修复指令失败', 'err');
        return false;
      }
      if (res.bindings && typeof res.bindings === 'object' && repoStore.repo) {
        repoStore.repo.zentaoBindings = res.bindings;
      }
      await window.sidecar.agent.sendMessage(res.prompt, { workspace: wtPath });
      const codeLabel = Array.isArray(res.codes) && res.codes.length
        ? res.codes.join('、')
        : bugs.map((b) => b.code || b.displayId || b.id).filter(Boolean).join('、');
      showToast(`已向当前对话发送修复指令并变更为修复中：${codeLabel}`, 'ok', 4000);
      loadState(true, true).catch(() => {});
      return true;
    }

    if (!wtPath) {
      showToast('未找到对应工作区路径', 'err');
      return false;
    }
    const matchedWt = (repoStore.repo?.worktrees || []).find((w) => samePath(w.path, wtPath));
    const res = await apiPost('/api/worktree/fix-bug', {
      workspace: wtPath,
      worktreePath: wtPath,
      branch,
      bugs,
      taskBinding: opts.binding || null,
      mainRepoRoot: repoStore.repo?.mainRepoRoot || '',
      isMain: matchedWt ? Boolean(matchedWt.isMain) : undefined,
    });
    if (!res.ok) {
      showToast(res.error || '发起修复会话失败', 'err');
      return false;
    }
    if (res.bindings && typeof res.bindings === 'object' && repoStore.repo) {
      repoStore.repo.zentaoBindings = res.bindings;
    }
    loadState(true, true).catch(() => {});
    if (res.conversationId && window.sidecar?.ui?.toggleConversation) {
      if (repoStore.tab === 'worktrees') markPendingTab('worktrees');
      window.sidecar.ui.toggleConversation(res.conversationId);
      showToast(res.message || '已为该工作树新建会话并触发修复', 'ok', 4000);
      return true;
    }
    if (res.prompt && window.sidecar?.agent?.sendMessage) {
      // SevMind 没有 Antigravity 会话 ID：直接切到目标工作区并让 SevMind 在该工作区的智能体里执行修复指令
      repoStore.activeWorkspace = wtPath;
      repoStore.etag = '';
      await loadState(false);
      await window.sidecar.agent.sendMessage(res.prompt, { workspace: wtPath });
      const codeLabel = Array.isArray(res.codes) && res.codes.length
        ? res.codes.join('、')
        : bugs.map((b) => b.code || b.displayId || b.id).filter(Boolean).join('、');
      showToast(`已向 SevMind 智能体发送修复指令：${codeLabel}`, 'ok', 4000);
      return true;
    }
    showToast(res.message || '已创建缺陷修复会话', 'ok', 4000);
    return true;
  } catch (err: any) {
    showToast(err?.message || '触发缺陷修复失败', 'err');
    return false;
  }
}

export async function switchWorkspace(nextWs: string, syncSession = true): Promise<void> {
  if (!nextWs || samePath(nextWs, repoStore.activeWorkspace)) return;
  const matchedWt = (repoStore.repo?.worktrees || []).find((w) => samePath(w.path, nextWs));
  if (syncSession && (window.sidecar?.isSevMind || (matchedWt && window.sidecar?.ui?.toggleConversation))) {
    const ok = await openWorktreeSession(matchedWt?.path || nextWs, matchedWt?.branch || '', false);
    if (ok) return;
  }
  repoStore.activeWorkspace = nextWs;
  repoStore.etag = '';
  await loadState(false);
  resetMainScrollTop();
}

export async function loadInstalledIdes(): Promise<void> {
  try {
    const res = await apiGet<{ ok: boolean; ides?: IdeItem[] }>('/api/ides');
    if (res.ok && Array.isArray(res.ides)) {
      repoStore.ides = res.ides;
      if (!repoStore.preferredIdeId && res.ides[0]) {
        repoStore.preferredIdeId = res.ides[0].id;
      }
    }
  } catch {}
}

export async function openFileInIdeOrPane(
  file: string,
  opts: { staged?: boolean; untracked?: boolean; conflict?: boolean; preferIde?: boolean; workspace?: string; line?: number } = {},
): Promise<void> {
  const ws = opts.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  if (!ws || !file) return;
  // SevMind：点击文件优先用 SevMind 自带编辑器打开；显式点击「外部 IDE」时仍走外部 IDE
  if (window.sidecar?.isSevMind && !opts.preferIde && window.sidecar?.ui?.toggleAuxPane) {
    try {
      const opened = await window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: '', workspace: ws, file });
      if (opened !== false) return;
    } catch {}
  }
  let line = opts.line && opts.line > 0 ? opts.line : 1;
  if (!opts.line) {
    try {
      const q = new URLSearchParams({
        workspace: ws,
        file,
        staged: opts.staged ? '1' : '0',
        untracked: opts.untracked ? '1' : '0',
        conflict: opts.conflict ? '1' : '0',
      });
      const lr = await apiGet<{ ok: boolean; line?: number }>(`/api/file-change-line?${q.toString()}`);
      if (lr.ok && lr.line) line = lr.line;
    } catch {}
  }

  const res = await apiPost('/api/open-file-ide', {
    workspace: ws,
    file,
    line,
    ideId: repoStore.preferredIdeId || '',
  });
  if (res.ok) return;

  if ((res.noIde || !opts.preferIde) && window.sidecar?.ui?.toggleAuxPane) {
    const normalized = ws.replace(/\\/g, '/').replace(/\/+$/, '');
    // 对齐旧版：逐段 encodeURIComponent（仅盘符段豁免），中文/空格/# 路径宿主才能正确解析
    const segs = normalized.split('/').map((seg, idx) => (/^[a-zA-Z]:$/.test(seg) && idx === 0 ? seg : encodeURIComponent(seg)));
    const prefix = /^[a-zA-Z]:/.test(normalized) ? `file:///${segs.join('/')}` : `file://${segs.join('/')}`;
    const fileSegs = file.replace(/^\/+/, '').split('/').map((seg) => encodeURIComponent(seg)).join('/');
    const baseUri = `${prefix}/${fileSegs}`;
    const uriWithLine = line > 1 ? `${baseUri}#L${line}` : baseUri;
    try {
      const r = await window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: uriWithLine, workspace: ws, file });
      if (r !== false) return;
    } catch {}
    try {
      await window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: baseUri, workspace: ws, file });
      return;
    } catch {}
  }

  showToast(res.error || '打开文件失败', 'err');
}

export async function checkPluginUpdate(force = false, notifyIfNew = false): Promise<void> {
  if (repoStore.checkingUpdate) return;
  repoStore.checkingUpdate = true;
  const prevRemote = repoStore.updateInfo?.hasUpdate ? repoStore.updateInfo.remoteVersion : '';
  try {
    const res = await apiGet<any>(`/api/plugin/check-update${force ? '?force=1' : ''}`);
    if (res.ok) {
      const hasUpdate = Boolean(res.hasUpdate);
      const remoteVersion = res.remoteVersion || '';
      repoStore.updateInfo = {
        hasUpdate,
        localVersion: res.localVersion || '',
        remoteVersion,
        releaseUrl: res.releaseUrl || '',
        notes: res.notes || '',
      };
      if (notifyIfNew && hasUpdate && remoteVersion && remoteVersion !== prevRemote) {
        showToast(`发现新版本 v${remoteVersion}，点击顶栏按钮即可一键更新`, 'info', 4500);
      }
    }
  } catch {
  } finally {
    repoStore.checkingUpdate = false;
  }
}

export async function applyPluginUpdate(): Promise<void> {
  if (repoStore.updatingPlugin) return;
  repoStore.updatingPlugin = true;
  repoStore.updatePhase = 'updating';
  repoStore.updatedBanner = null;
  try {
    const res = await apiPost('/api/plugin/apply-update', {});
    if (res.ok) {
      const nextVer = res.version || repoStore.updateInfo?.remoteVersion || '';
      if (repoStore.updateInfo) {
        repoStore.updateInfo.hasUpdate = false;
        if (nextVer) repoStore.updateInfo.localVersion = nextVer;
      }
      if (res.hotReload) {
        repoStore.updatePhase = 'reloading';
        showToast(res.message || `已更新至 v${nextVer}，正在自动刷新界面…`, 'ok', 3000);
        window.setTimeout(() => {
          window.location.reload();
        }, 550);
        return;
      }
      // 后端 main.mjs 已变化并触发 sidecar 退出重载：停掉旧端口后台轮询防止报红，展示清晰的重启/重开提示条
      if (res.restarting) {
        stopRepoPolling();
      }
      repoStore.updatedBanner = {
        version: nextVer,
        message: res.message || `已更新至 v${nextVer}，请关闭再重开右侧「Git 分支」面板（或重启 Antigravity）生效`,
      };
      showToast(repoStore.updatedBanner.message, 'ok', 6000);
    } else if (res.command) {
      const copied = await copyToClipboard(res.command).catch(() => false);
      showToast(
        copied
          ? '自动更新失败，已复制更新命令到剪贴板，请在外部终端粘贴执行'
          : (res.error || '自动更新失败，请在外部终端执行更新命令'),
        'err',
        5500,
      );
    } else {
      showToast(res.error || '自动更新失败', 'err', 4500);
    }
  } catch (err: any) {
    showToast(err?.message || '自动更新失败', 'err');
  } finally {
    if (repoStore.updatePhase !== 'reloading') {
      repoStore.updatingPlugin = false;
      repoStore.updatePhase = '';
    }
  }
}

let pollTimer: number | null = null;
export function stopRepoPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}
export function isFrameVisibleForPolling(): boolean {
  if (typeof document === 'undefined') return false;
  const de = document.documentElement;
  // Antigravity 会把未激活会话的 sidecar iframe 以 0×0 + visibility:hidden 缓存，
  // 此时 document.visibilityState 仍为 visible；直接跳过，等切回显示时再主动刷新。
  if (de && (de.clientWidth === 0 || de.clientHeight === 0)) return false;
  return document.visibilityState === 'visible';
}

export function startRepoPolling(onTick?: () => void): void {
  if (pollTimer !== null) return;
  const interval = isWinPlatform(repoStore.repo?.platform) ? 10000 : 3000;
  pollTimer = window.setInterval(() => {
    if (isFrameVisibleForPolling()) {
      loadState(true);
      onTick?.();
    }
  }, interval);
}
