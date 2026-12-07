import { reactive, ref } from 'vue';
import { apiGet, apiPost, normalizeWsPath } from './useApi.js';

export function markPendingTab(tab) {
  try {
    localStorage.setItem('gb_pending_tab', JSON.stringify({ tab, ts: Date.now() }));
  } catch {}
}

export function consumePendingTab() {
  try {
    const raw = localStorage.getItem('gb_pending_tab');
    if (!raw) return '';
    localStorage.removeItem('gb_pending_tab');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.tab && Date.now() - Number(parsed.ts || 0) < 15000) {
      return String(parsed.tab);
    }
  } catch {}
  return '';
}

export function createGitStore(messageApi) {
  const state = reactive({
    workspaces: [],
    subRepos: [],
    activeWorkspace: '',
    repo: null,
    etag: '',
    tab: 'local',
    query: '',
    busy: false,
    polling: false,
    expandedDiffKey: null,
    diffCache: {},
    expandedCommitHash: null,
    commitDetailCache: {},
    expandedCommitFileKey: null,
    commitFileDiffCache: {},
    collapsedGroups: { staged: false, unstaged: false },
    subPanelOpen: {},
    subTabs: {},
    subQueries: {},
    subCommitMsgs: {},
    subStageAll: {},
    mainCollapsed: false,
    createOpen: false,
    createTargetWorkspace: '',
    wtFormOpen: false,
    wtConflictOpen: false,
    mrOpen: false,
    mrConflictEnvs: [],
    mrFallback: null,
    conflictPanelOpen: false,
    conflictDetails: [],
    aiReportPanelOpen: false,
    aiResolvingByWs: {},
    aiModels: [],
    selectedAiModel: '',
    aiModelHealth: {},
    aiModelsLoaded: false,
    aiResolveReportByWs: {},
    commitMsg: '',
    stageAll: false,
    updateInfo: { hasUpdate: false, remoteVersion: '', localVersion: '' },
    updatingPlugin: false,
  });

  const mrState = reactive({
    targets: ['uat'],
    autoMerge: true,
    toMaster: false,
    jenkins: false,
    pkg: 'root',
    title: '',
    running: false,
    jobId: '',
    log: '',
    links: [],
    mergedBanner: '',
    conflictEnvs: [],
    promptText: '',
    jenkinsChoices: [],
  });

  let pollTimer = null;
  let aiPollTimer = null;
  let mrPollTimer = null;

  const notify = {
    ok: (msg) => messageApi?.success(msg, { duration: 3200 }),
    err: (msg) => messageApi?.error(msg, { duration: 4200 }),
    info: (msg) => messageApi?.info(msg, { duration: 3500 }),
  };

  async function loadState(silent = false) {
    if (!state.activeWorkspace) return;
    if (silent && (state.busy || state.polling || document.visibilityState !== 'visible')) return;
    if (silent) state.polling = true;
    else state.busy = true;
    try {
      const etagParam = silent && state.etag ? `&etag=${encodeURIComponent(state.etag)}` : '';
      const res = await apiGet(`/api/state?workspace=${encodeURIComponent(state.activeWorkspace)}${etagParam}`);
      if (res.unchanged) return;
      if (!res.ok) {
        if (!silent) {
          state.repo = { ok: false, error: res.error || '无法读取 Git 状态' };
        }
        return;
      }
      state.repo = res;
      if (Array.isArray(res.submodules) && res.submodules.length) {
        state.subRepos = res.submodules.map((s) => ({ name: s.name, path: s.path, relPath: s.relPath }));
      }
      state.etag = res.etag || '';
      state.diffCache = {};
      if (res.isMerging && !state.aiModelsLoaded) {
        loadAiModels();
      }
    } catch (e) {
      if (!silent) notify.err(e?.message || '读取状态失败');
    } finally {
      if (silent) state.polling = false;
      else state.busy = false;
    }
  }

  function syncFromHostWorkspaces(uris) {
    const list = Array.isArray(uris) ? uris : [];
    state.workspaces = list;
    const primary = list[0] || '';
    if (primary && normalizeWsPath(primary) !== normalizeWsPath(state.activeWorkspace)) {
      state.activeWorkspace = primary;
      state.etag = '';
      state.expandedDiffKey = null;
      state.expandedCommitHash = null;
      state.expandedCommitFileKey = null;
      state.commitDetailCache = {};
      state.commitFileDiffCache = {};
      loadState(false);
    } else if (!state.repo && primary) {
      state.activeWorkspace = primary;
      loadState(false);
    }
  }

  function selectWorkspace(ws) {
    if (!ws || normalizeWsPath(ws) === normalizeWsPath(state.activeWorkspace)) return;
    state.activeWorkspace = ws;
    state.etag = '';
    state.expandedDiffKey = null;
    state.expandedCommitHash = null;
    state.expandedCommitFileKey = null;
    loadState(false);
  }

  function switchTab(tab) {
    state.tab = tab;
    if (tab === 'changes' && !state.aiModelsLoaded) {
      loadAiModels();
    }
  }

  async function loadAiModels() {
    try {
      const res = await apiGet('/api/ai/models');
      if (res?.ok && Array.isArray(res.models)) {
        state.aiModels = res.models;
        state.selectedAiModel = res.selected || res.models[0]?.id || '';
        state.aiModelsLoaded = true;
      }
    } catch {}
  }

  async function selectAiModel(modelId) {
    state.selectedAiModel = modelId;
    await apiPost('/api/ai/model', { model: modelId }).catch(() => {});
  }

  async function testAiModel(silent = false) {
    const model = state.selectedAiModel || state.aiModels[0]?.id || '';
    if (!model) {
      if (!silent) notify.err('未找到可测试的模型');
      return;
    }
    state.aiModelHealth[model] = { status: 'testing', msg: '测试中…' };
    try {
      const res = await apiPost('/api/ai/test', { workspace: state.activeWorkspace, model });
      if (res?.ok) {
        state.aiModelHealth[model] = { status: 'ok', msg: `可用 (${res.elapsedMs || 0}ms)` };
        if (!silent) notify.ok(`模型 ${model} 可用`);
      } else {
        state.aiModelHealth[model] = { status: 'err', msg: `不可用: ${res?.error || '失败'}` };
        if (!silent) notify.err(res?.error || '模型测试失败');
      }
    } catch (e) {
      state.aiModelHealth[model] = { status: 'err', msg: `不可用: ${e?.message || '异常'}` };
    }
  }

  async function runSimpleAction(endpoint, payload = {}, okMsg = '') {
    state.busy = true;
    try {
      const res = await apiPost(endpoint, { workspace: state.activeWorkspace, ...payload });
      if (res?.state) {
        state.repo = res.state;
        state.etag = res.state.etag || '';
        state.diffCache = {};
      } else {
        await loadState(false);
      }
      if (!res?.ok) notify.err(res?.error || '操作失败');
      else if (okMsg || res?.message) notify.ok(res?.message || okMsg);
      return res;
    } catch (e) {
      notify.err(e?.message || '请求失败');
      return { ok: false, error: e?.message };
    } finally {
      state.busy = false;
    }
  }

  async function checkPluginUpdate() {
    try {
      const res = await apiGet('/api/plugin/check-update');
      if (res?.hasUpdate && res.remoteVersion) {
        state.updateInfo = {
          hasUpdate: true,
          remoteVersion: res.remoteVersion,
          localVersion: res.localVersion || '',
        };
      }
    } catch {}
  }

  async function applyPluginUpdate() {
    if (state.updatingPlugin) return;
    state.updatingPlugin = true;
    try {
      const res = await apiPost('/api/plugin/apply-update', {});
      if (res?.ok && res.updated) {
        notify.ok(res.message || `已更新至 v${state.updateInfo.remoteVersion}，请重启 Antigravity 生效`);
        state.updateInfo.hasUpdate = false;
      } else if (res?.command) {
        try { await navigator.clipboard?.writeText(res.command); } catch {}
        notify.info('自动更新未完成，已复制更新命令，请在外部终端粘贴运行');
      } else {
        notify.err(res?.error || '更新失败');
      }
    } catch {
      notify.err('更新请求失败，请检查网络');
    } finally {
      state.updatingPlugin = false;
    }
  }

  async function openWorktreeSession(wtPath, branchName = '') {
    const res = await apiPost('/api/worktree/session', {
      workspace: state.activeWorkspace,
      worktreePath: wtPath,
      branch: branchName,
    });
    if (res?.ok) notify.ok(res.message || '已切入工作树会话');
    else notify.err(res?.error || '切换会话失败');
    return res;
  }

  async function loadConflicts() {
    const res = await apiGet(`/api/conflicts?workspace=${encodeURIComponent(state.activeWorkspace)}`);
    if (res?.ok) {
      state.conflictDetails = res.files || [];
    } else {
      notify.err(res?.error || '读取冲突详情失败');
    }
  }

  async function startAiResolveConflicts() {
    const ws = state.activeWorkspace;
    if (!ws) return;
    state.aiResolvingByWs[ws] = { running: true, progressText: '正在启动 AI 解决冲突…' };
    try {
      const res = await apiPost('/api/ai-resolve-conflicts', {
        workspace: ws,
        model: state.selectedAiModel || '',
      });
      if (!res?.ok) {
        delete state.aiResolvingByWs[ws];
        notify.err(res?.error || '启动 AI 解冲突失败');
        return;
      }
      if (aiPollTimer) clearInterval(aiPollTimer);
      aiPollTimer = setInterval(async () => {
        try {
          const st = await apiGet(`/api/ai-resolve-status?workspace=${encodeURIComponent(ws)}`);
          if (!st?.running) {
            clearInterval(aiPollTimer);
            aiPollTimer = null;
            delete state.aiResolvingByWs[ws];
            if (st?.report) {
              state.aiResolveReportByWs[ws] = st.report;
              state.aiReportPanelOpen = true;
            }
            if (st?.ok) notify.ok(st.message || 'AI 冲突解决完成，请确认后暂存');
            else if (st?.error) notify.err(st.error);
            await loadState(false);
          } else {
            state.aiResolvingByWs[ws] = { running: true, progressText: st.progressText || 'AI 正在解决冲突…' };
          }
        } catch {}
      }, 1800);
    } catch (e) {
      delete state.aiResolvingByWs[ws];
      notify.err(e?.message || 'AI 解冲突异常');
    }
  }

  async function cancelAiResolve() {
    const ws = state.activeWorkspace;
    await apiPost('/api/ai-resolve-cancel', { workspace: ws }).catch(() => {});
    if (aiPollTimer) { clearInterval(aiPollTimer); aiPollTimer = null; }
    delete state.aiResolvingByWs[ws];
    notify.info('已停止等待 AI 解决冲突');
  }

  function startTimers() {
    const initTab = consumePendingTab();
    if (initTab && ['local', 'remote', 'worktrees', 'changes', 'stash', 'commits'].includes(initTab)) {
      switchTab(initTab);
    }
    window.sidecar?.onWorkspaceChange?.((uris) => syncFromHostWorkspaces(uris));
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'workspace-change' && Array.isArray(event.data?.payload?.workspaceUris)) {
        syncFromHostWorkspaces(event.data.payload.workspaceUris);
      }
    });
    pollTimer = setInterval(() => loadState(true), 3000);
    window.addEventListener('focus', () => loadState(true));
    setTimeout(checkPluginUpdate, 1500);
    setTimeout(() => {
      if (!state.aiModelsLoaded) loadAiModels();
    }, 500);
  }

  function stopTimers() {
    if (pollTimer) clearInterval(pollTimer);
    if (aiPollTimer) clearInterval(aiPollTimer);
    if (mrPollTimer) clearInterval(mrPollTimer);
  }

  return {
    state,
    mrState,
    notify,
    loadState,
    syncFromHostWorkspaces,
    selectWorkspace,
    switchTab,
    loadAiModels,
    selectAiModel,
    testAiModel,
    runSimpleAction,
    checkPluginUpdate,
    applyPluginUpdate,
    openWorktreeSession,
    loadConflicts,
    startAiResolveConflicts,
    cancelAiResolve,
    startTimers,
    stopTimers,
  };
}
