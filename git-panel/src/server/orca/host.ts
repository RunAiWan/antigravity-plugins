import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { samePath, stripWinLongPrefix, uriToPath } from '../platform/runtime.js';
import { inferMainRepoFromWorktreePath } from '../git/core.js';

/** Minimal subset of the SevMind `trusted-worker` API (`activate(orca)` parameter, legacy protocol name) that we call. */
export interface OrcaWorkerLike {
  host: {
    call(name: string, params?: any, options?: { signal?: AbortSignal }): Promise<any>;
    has(name: string): boolean;
  };
  panels: {
    handle(name: string, handler: (input: any, context?: any) => any): { dispose(): void };
  };
  log?: (message: string) => void;
}

export interface OrcaWorkspaceRow {
  id: string;
  kind?: string;
  name: string;
  project?: string | null;
  projectId?: string | null;
  path: string;
  branch?: string | null;
  hostId?: string | null;
}

export interface OrcaFocusedContext {
  workspaceId?: string;
  workspacePath: string;
  path: string;
  branch: string;
  displayName: string;
  terminals: Array<{ id: string; title?: string }>;
  workspacePaths: string[];
}

const DEFAULT_AGENT = 'antigravity';

let orcaWorker: OrcaWorkerLike | null = null;
let workspaceListCache: { ts: number; rows: OrcaWorkspaceRow[] } = { ts: 0, rows: [] };
const WORKSPACE_LIST_TTL_MS = 1000;

export function setOrcaWorker(worker: OrcaWorkerLike | null): void {
  orcaWorker = worker;
  workspaceListCache = { ts: 0, rows: [] };
}

export function getOrcaWorker(): OrcaWorkerLike | null {
  return orcaWorker;
}

/** True when running inside the SevMind plugin worker (Antigravity sidecar leaves this false). */
export function isOrcaHost(): boolean {
  return orcaWorker !== null;
}

export async function listOrcaWorkspaces(force = false): Promise<OrcaWorkspaceRow[]> {
  if (!orcaWorker) return [];
  const now = Date.now();
  if (!force && workspaceListCache.rows.length && now - workspaceListCache.ts < WORKSPACE_LIST_TTL_MS) {
    return workspaceListCache.rows;
  }
  try {
    const res = await orcaWorker.host.call('workspace.list', undefined);
    const rows: OrcaWorkspaceRow[] = Array.isArray(res?.workspaces)
      ? res.workspaces
          .filter((w: any) => w && typeof w.path === 'string' && w.path)
          .map((w: any) => ({
            id: String(w.id || ''),
            kind: w.kind,
            name: String(w.name || ''),
            project: w.project ?? null,
            projectId: w.projectId ?? null,
            path: uriToPath(String(w.path)),
            branch: w.branch ?? null,
            hostId: w.hostId ?? null,
          }))
      : [];
    workspaceListCache = { ts: now, rows };
    return rows;
  } catch {
    return workspaceListCache.rows;
  }
}

export async function getOrcaFocusedContext(): Promise<OrcaFocusedContext | null> {
  if (!orcaWorker) return null;
  let ctx: any = null;
  try {
    ctx = await orcaWorker.host.call('workspace.readContext', undefined);
  } catch {
    ctx = null;
  }
  if (!ctx) return null;
  const rows = await listOrcaWorkspaces(true);
  const workspaceId = ctx.workspaceId ? String(ctx.workspaceId) : '';
  const matched = workspaceId ? rows.find((w) => w.id === workspaceId) : undefined;
  const path = matched?.path || '';
  // Include other workspaces of the same project so the panel can offer context switches.
  const related = matched?.projectId
    ? rows.filter((w) => w.projectId === matched.projectId).map((w) => w.path)
    : [];
  const workspacePaths = path
    ? [path, ...related.filter((p) => p && !samePath(p, path))]
    : [];
  return {
    workspaceId: workspaceId || undefined,
    workspacePath: path,
    path,
    branch: String(ctx.branch || matched?.branch || ''),
    displayName: String(ctx.displayName || matched?.name || ''),
    terminals: Array.isArray(ctx.terminals) ? ctx.terminals : [],
    workspacePaths,
  };
}

export async function findOrcaWorkspaceByPath(workspacePath: string): Promise<OrcaWorkspaceRow | null> {
  const target = stripWinLongPrefix(uriToPath(String(workspacePath || '')));
  if (!target) return null;
  const rows = await listOrcaWorkspaces(false);
  return rows.find((row) => samePath(row.path, target)) || null;
}

export interface OrcaProjectRow {
  id: string;
  name?: string;
  kind?: string;
  hostId?: string | null;
  path: string;
}

export interface OrcaAttachWorktreeResult {
  ok: boolean;
  error?: string;
  workspaceId?: string;
  imported?: boolean;
  /** True when SevMind actually imported/revealed/opened the worktree in the sidebar. */
  linked?: boolean;
}

export async function listOrcaProjects(force = true): Promise<OrcaProjectRow[]> {
  if (!orcaWorker) return [];
  try {
    const res = await orcaWorker.host.call('project.list', undefined);
    if (!Array.isArray(res?.projects)) return [];
    return res.projects
      .filter((p: any) => p && typeof p.path === 'string' && p.path && p.id)
      .map((p: any) => ({
        id: String(p.id),
        name: String(p.name || ''),
        kind: p.kind,
        hostId: p.hostId ?? null,
        path: uriToPath(String(p.path)),
      }));
  } catch {
    return [];
  }
}

async function resolveOrcaProjectForPath(
  worktreePath: string,
  mainRepoRoot?: string,
): Promise<OrcaProjectRow | null> {
  const projects = await listOrcaProjects();
  if (!projects.length) return null;
  const candidates = [mainRepoRoot, inferMainRepoFromWorktreePath(worktreePath), worktreePath]
    .map((p) => (p ? stripWinLongPrefix(uriToPath(String(p))) : ''))
    .filter(Boolean);
  for (const candidate of candidates) {
    const gitHit = projects.find((p) => p.kind !== 'folder' && samePath(p.path, candidate));
    if (gitHit) return gitHit;
    const anyHit = projects.find((p) => samePath(p.path, candidate));
    if (anyHit) return anyHit;
  }
  return null;
}

/**
 * SevMind integration:
 *  - `open`: import (make visible) the external git-panel worktree under its project/group in the
 *    SevMind sidebar and reveal/select it.
 *  - `new-thread`: same, and start a fresh chat thread inside that worktree.
 */
export async function orcaAttachWorktree(args: {
  worktreePath: string;
  mainRepoRoot?: string;
  mode?: 'open' | 'new-thread';
  prompt?: string;
  conflict?: boolean;
}): Promise<OrcaAttachWorktreeResult> {
  if (!orcaWorker) return { ok: false, error: '当前不在 SevMind 插件环境' };
  const wtPath = stripWinLongPrefix(uriToPath(String(args.worktreePath || '')));
  if (!wtPath) return { ok: false, error: '未指定工作树路径' };
  const mode = args.mode || 'open';
  const prompt = String(args.prompt || '').trim().slice(0, 4096);
  try {
    if (orcaWorker.host.has('workspace.openExternalWorktree')) {
      const project = await resolveOrcaProjectForPath(wtPath, args.mainRepoRoot);
      if (project) {
        const res = await orcaWorker.host.call('workspace.openExternalWorktree', {
          projectId: project.id,
          worktreePath: wtPath,
          mode,
          ...(prompt ? { prompt } : {}),
          ...(args.conflict ? { conflict: true } : {}),
          ...(project.hostId ? { hostId: project.hostId } : {}),
        });
        return {
          ok: true,
          workspaceId: res?.workspaceId ? String(res.workspaceId) : undefined,
          imported: Boolean(res?.imported),
          linked: true,
        };
      }
    }
    if (mode === 'open') {
      const row = await findOrcaWorkspaceByPath(wtPath);
      if (row?.id) {
        await orcaWorker.host.call('workspace.open', { workspaceId: row.id });
        return { ok: true, workspaceId: row.id, linked: true };
      }
    }
    return { ok: false, error: '未在 SevMind 项目中找到对应仓库，无法联动左侧分支树' };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function orcaOpenWorkspace(
  workspacePath: string,
  mainRepoRoot?: string,
): Promise<{ ok: boolean; error?: string }> {
  const attached = await orcaAttachWorktree({
    worktreePath: workspacePath,
    mainRepoRoot,
    mode: 'open',
  });
  return attached.ok ? { ok: true } : { ok: false, error: attached.error };
}

export async function orcaOpenFileInEditor(
  workspacePath: string,
  file: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!orcaWorker) return { ok: false, error: '当前不在 SevMind 插件环境' };
  try {
    const row = await findOrcaWorkspaceByPath(workspacePath);
    if (!row?.id) return { ok: false, error: 'SevMind 尚未索引该工作区' };
    const rootAbs = resolve(row.path);
    const absFile = resolve(rootAbs, String(file || '').replace(/\\/g, '/').replace(/^\/+/, ''));
    const rel = relative(rootAbs, absFile).split('\\').join('/');
    if (!rel || rel.startsWith('..') || !existsSync(absFile)) {
      return { ok: false, error: '文件不存在或不在工作区内' };
    }
    await orcaWorker.host.call('editor.open', { workspaceId: row.id, path: rel });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export async function orcaSendToAgent(
  text: string,
  workspacePath?: string,
): Promise<{ ok: boolean; error?: string; terminalId?: string; agent?: string; workspaceId?: string }> {
  if (!orcaWorker) return { ok: false, error: '当前不在 SevMind 插件环境' };
  const prompt = String(text || '').trim();
  if (!prompt) return { ok: false, error: '发送内容为空' };
  try {
    // Prefer creating a visible SevMind thread inside the target worktree (and importing it into
    // the sidebar when needed), so task plans / bug fixes show up in the left branch tree.
    const targetPath = String(workspacePath || '').trim()
      || (await getOrcaFocusedContext())?.path
      || '';
    if (targetPath) {
      const attached = await orcaAttachWorktree({
        worktreePath: targetPath,
        mode: 'new-thread',
        prompt,
      });
      if (attached.ok && attached.linked) {
        return { ok: true, agent: 'orca-thread', workspaceId: attached.workspaceId };
      }
    }
    let workspaceId = '';
    if (workspacePath) {
      const row = await findOrcaWorkspaceByPath(workspacePath);
      workspaceId = row?.id || '';
    }
    if (!workspaceId) {
      const focused = await getOrcaFocusedContext();
      workspaceId = focused?.workspaceId || '';
    }
    if (!workspaceId) {
      return { ok: false, error: '未找到当前工作区，请先在 SevMind 中打开该工作区' };
    }
    const res = await orcaWorker.host.call('agent.launch', {
      workspaceId,
      agent: DEFAULT_AGENT,
      prompt,
    });
    return { ok: true, terminalId: res?.terminalId ? String(res.terminalId) : undefined, agent: DEFAULT_AGENT };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}
