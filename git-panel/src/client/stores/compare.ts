import { reactive } from 'vue';
import type { BlameLineInfo, CompareData, FileHistoryCommit } from '@shared/types';
import { apiGet, apiPost } from '@/api/client';
import { formatTimeAgo } from '@/utils/path';
import { repoStore, loadState } from '@/stores/repo';
import { showToast } from '@/stores/toast';

export interface CompareOpenParams {
  workspace?: string;
  file: string;
  staged?: boolean;
  untracked?: boolean;
  conflict?: boolean;
  conflictView?: 'ours-working' | 'ours-theirs';
  leftRef?: string;
  rightRef?: string;
  leftFile?: string;
  rightFile?: string;
  customBadge?: string;
}

export const compareStore = reactive({
  open: false,
  standalone: false,
  loading: false,
  error: '',
  params: null as CompareOpenParams | null,
  data: null as CompareData | null,
  viewMode: 'sbs' as 'sbs' | 'diff',
  ignoreWs: false,
  wordWrap: false,
  wrapTouched: false,
  showHistory: false,
  historyLoading: false,
  history: [] as FileHistoryCommit[],
  refs: [] as Array<{ ref: string; label: string; kind?: string }>,
  historyHasMore: false,
  blameEnabled: true,
  blameLoading: false,
  blameByLine: {} as Record<number, BlameLineInfo>,
  blameLeftByLine: {} as Record<number, BlameLineInfo>,
  searchOpen: false,
  searchQuery: '',
});

let revertHunkInFlight = false;
let compareDataSeq = 0;
let compareBlameSeq = 0;
let compareBlameLeftSeq = 0;
let compareRefsSeq = 0;

export async function openFileCompare(params: CompareOpenParams): Promise<void> {
  const ws = params.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  if (!ws || !params.file) return;

  // 非独立且非 SevMind 模式优先尝试在 Antigravity 宿主大窗口打开（SevMind 下直接走内置对比弹窗）
  if (!compareStore.standalone && !window.sidecar?.isSevMind) {
    try {
      const qs = new URLSearchParams({
        compare: '1',
        workspace: ws,
        file: params.file,
        staged: params.staged ? '1' : '0',
        untracked: params.untracked ? '1' : '0',
        conflict: params.conflict ? '1' : '0',
        conflictView: params.conflictView || 'ours-working',
      });
      const cs = getComputedStyle(document.documentElement);
      const bg = cs.getPropertyValue('--gb-bg').trim() || getComputedStyle(document.body).backgroundColor;
      const fg = cs.getPropertyValue('--gb-fg').trim() || getComputedStyle(document.body).color;
      if (bg) qs.set('bg', bg);
      if (fg) qs.set('fg', fg);
      const compareUrl = `${location.origin}${location.pathname}?${qs.toString()}`;
      const hostRes = await apiPost('/api/compare/open-host', {
        compareUrl,
        params: { workspace: ws, ...params },
      });
      if (hostRes.ok) return;
    } catch {}
  }

  // 回退或独立模式下直接在本页渲染 Vue CompareModal
  await loadCompareData({ ...params, workspace: ws });
}

export async function loadCompareData(params: CompareOpenParams): Promise<void> {
  const seq = ++compareDataSeq;
  compareStore.open = true;
  compareStore.loading = true;
  compareStore.error = '';
  compareStore.params = params;
  compareStore.blameByLine = {};
  compareStore.blameLeftByLine = {};
  compareStore.history = [];
  compareStore.historyHasMore = false;
  compareStore.refs = [];
  compareStore.searchQuery = '';
  compareBlameSeq += 1;
  compareRefsSeq += 1;
  compareStore.blameLoading = false;

  const ws = params.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  const q = new URLSearchParams({
    workspace: ws,
    file: params.file,
    staged: params.staged ? '1' : '0',
    untracked: params.untracked ? '1' : '0',
    conflict: params.conflict ? '1' : '0',
    conflictView: params.conflictView || 'ours-working',
    ignoreWs: compareStore.ignoreWs ? '1' : '0',
  });
  if (params.leftRef) q.set('leftRef', params.leftRef);
  if (params.rightRef) q.set('rightRef', params.rightRef);
  if (params.leftFile) q.set('leftFile', params.leftFile);
  if (params.rightFile) q.set('rightFile', params.rightFile);

  try {
    const res = await apiGet<CompareData>(`/api/file-compare?${q.toString()}`);
    if (seq !== compareDataSeq) return;
    if (!res.ok) {
      compareStore.error = res.error || '加载文件对比失败';
      compareStore.data = null;
      return;
    }
    compareStore.data = res;
    // blame 以服务端实际使用的左右基线为准（对齐 git-branches getRefForSide）：
    // THEIRS/EMPTY 无法 blame 须跳过；staged 场景 params.rightRef 为空时必须用 res.rightRef(INDEX)，否则行号错位
    if (compareStore.blameEnabled && !params.untracked) {
      const rRef = String(res.rightRef || '');
      const lRef = String(res.leftRef || '');
      if (rRef && rRef !== 'THEIRS' && rRef !== 'EMPTY') loadCompareBlame(ws, params.file, rRef, 'right');
      if (lRef && lRef !== 'THEIRS' && lRef !== 'EMPTY') loadCompareBlame(ws, params.file, lRef, 'left');
    }
    loadCompareRefs(ws, params.file);
  } catch (err: any) {
    if (seq !== compareDataSeq) return;
    compareStore.error = err?.message || '加载对比失败';
  } finally {
    if (seq === compareDataSeq) compareStore.loading = false;
  }
}

export async function loadCompareBlame(workspace: string, file: string, ref = '', side: 'right' | 'left' = 'right'): Promise<void> {
  const seq = side === 'left' ? ++compareBlameLeftSeq : ++compareBlameSeq;
  compareStore.blameLoading = true;
  try {
    const q = new URLSearchParams({ workspace, file });
    if (ref && ref !== 'WORKTREE') q.set('ref', ref);
    const res = await apiGet<any>(`/api/file-blame?${q.toString()}`);
    if (seq !== (side === 'left' ? compareBlameLeftSeq : compareBlameSeq)) return;
    // 后端返回 lines 为「按最终行号下标排列的 [hash, origLine] 二元组」，作者信息在 commits 映射里，
    // 必须在此拼装成行号 -> BlameLineInfo，否则内联 Blame 永远取不到数据（对齐 git-branches 的 lines[n-1] 取法）。
    if (res.ok && Array.isArray(res.lines)) {
      const commits = res.commits && typeof res.commits === 'object' ? res.commits : {};
      const map: Record<number, BlameLineInfo> = {};
      for (let i = 0; i < res.lines.length; i += 1) {
        const entry = res.lines[i];
        if (!Array.isArray(entry)) continue;
        const hash = String(entry[0] || '');
        const meta = commits[hash];
        if (!hash || !meta) continue;
        map[i + 1] = {
          line: i + 1,
          hash: meta.hash || hash,
          shortHash: meta.shortHash || hash.slice(0, 7),
          author: meta.author || '',
          authorMail: meta.authorMail || '',
          authorTime: Number(meta.authorTime) || 0,
          summary: meta.summary || '',
          isUncommitted: Boolean(meta.uncommitted),
          isSelf: Boolean(meta.isSelf),
          filename: meta.filename || '',
        };
      }
      compareStore[side === 'left' ? 'blameLeftByLine' : 'blameByLine'] = map;
    }
  } catch {}
  finally {
    if (seq === (side === 'left' ? compareBlameLeftSeq : compareBlameSeq)) compareStore.blameLoading = false;
  }
}

export async function loadCompareRefs(workspace: string, file: string): Promise<void> {
  const seq = ++compareRefsSeq;
  try {
    const q = new URLSearchParams({ workspace, file });
    const res = await apiGet<any>(`/api/file-refs?${q.toString()}`);
    if (seq !== compareRefsSeq) return;
    if (!res.ok) return;
    const list: Array<{ ref: string; label: string; kind?: string }> = [];
    for (const b of Array.isArray(res.localBranches) ? res.localBranches : []) {
      list.push({ ref: String(b), label: `分支 ${b}`, kind: 'branch' });
    }
    for (const b of Array.isArray(res.remoteBranches) ? res.remoteBranches : []) {
      list.push({ ref: String(b), label: `远程 ${b}`, kind: 'remote' });
    }
    for (const c of Array.isArray(res.recentCommits) ? res.recentCommits : []) {
      list.push({ ref: String(c.hash), label: `${c.shortHash || String(c.hash).slice(0, 7)} ${c.subject || ''}`, kind: 'commit' });
    }
    compareStore.refs = list;
  } catch {}
}

export async function loadCompareHistory(historySearchQuery = '', append = false): Promise<void> {
  if (!compareStore.params) return;
  const ws = compareStore.params.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  compareStore.historyLoading = true;
  try {
    const skip = append ? compareStore.history.length : 0;
    const q = new URLSearchParams({
      workspace: ws,
      file: compareStore.params.file,
      limit: '40',
      skip: String(skip),
      query: historySearchQuery || '',
    });
    const res = await apiGet<any>(`/api/file-history?${q.toString()}`);
    if (res.ok) {
      // 后端返回 authorTime（Unix 秒），面板渲染 relTime，必须在此换算（对齐 git-branches 的 formatRelativeZh）
      const items = (Array.isArray(res.items) ? res.items : []).map((it: any) => ({
        ...it,
        relTime: formatTimeAgo(Number(it?.authorTime) || 0),
      }));
      compareStore.history = append ? [...compareStore.history, ...items] : items;
      compareStore.historyHasMore = Boolean(res.hasMore);
    }
  } catch {}
  compareStore.historyLoading = false;
}

export async function revertCompareHunk(payload: {
  rightStartLine: number;
  rightDeleteCount: number;
  expectedRightLines: string[];
  leftLines: string[];
}): Promise<boolean> {
  if (!compareStore.params) return false;
  if (revertHunkInFlight) return false;
  revertHunkInFlight = true;
  const ws = compareStore.params.workspace || repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  try {
    const res = await apiPost('/api/revert-hunk', {
      workspace: ws,
      file: compareStore.params.file,
      hunk: {
        rightStartLine: payload.rightStartLine,
        rightDeleteCount: payload.rightDeleteCount,
        expectedRightLines: payload.expectedRightLines,
        leftLines: payload.leftLines,
      },
    });
    if (!res.ok) {
      showToast(res.error || '撤销该块改动失败', 'err');
      return false;
    }
    showToast('已撤销该块改动', 'ok');
    if (compareStore.standalone) {
      try {
        window.parent.postMessage({ type: 'gb-compare-mutated', workspace: ws, file: compareStore.params.file }, '*');
      } catch {}
    } else {
      await loadState(true);
    }
    await loadCompareData(compareStore.params);
    return true;
  } catch (err: any) {
    showToast(err?.message || '撤销改动失败', 'err');
    return false;
  } finally {
    revertHunkInFlight = false;
  }
}

export function closeCompare(): void {
  if (compareStore.standalone) {
    try {
      window.parent.postMessage({ type: 'gb-close-host-compare' }, '*');
    } catch {}
  }
  compareStore.open = false;
  // 对齐 git-branches close()：收起查找条与历史抽屉，避免下次打开残留会话状态（查找词保留便于复用）
  compareStore.searchOpen = false;
  compareStore.showHistory = false;
}
