import { reactive } from 'vue';
import type {
  DevScriptsResult,
  DevServiceItem,
  DevServiceLogsResult,
  DevServicesResult,
} from '@shared/types';
import { apiGet, apiPost } from '@/api/client';
import { repoStore } from '@/stores/repo';
import { openConfirm, showToast } from '@/stores/toast';
import { normalizeWsPath } from '@/utils/path';

const LAST_SCRIPT_STORAGE_KEY = 'gp_last_dev_script_v1';
const CUSTOM_LAUNCH_STORAGE_KEY = 'gp_custom_service_launch_v1';

export interface CustomLaunchPref {
  subDir: string;
  lastCommand: string;
  recentCommands: string[];
}

function readCustomLaunchMap(): Record<string, CustomLaunchPref> {
  try {
    const raw = localStorage.getItem(CUSTOM_LAUNCH_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function getCustomLaunchPref(repoKey: string): CustomLaunchPref {
  const empty: CustomLaunchPref = { subDir: '', lastCommand: '', recentCommands: [] };
  if (!repoKey) return empty;
  const hit = readCustomLaunchMap()[repoKey];
  if (!hit) return empty;
  return {
    subDir: String(hit.subDir || ''),
    lastCommand: String(hit.lastCommand || ''),
    recentCommands: Array.isArray(hit.recentCommands) ? hit.recentCommands.filter(Boolean).slice(0, 5) : [],
  };
}

export function saveCustomLaunchPref(repoKey: string, patch: { subDir?: string; command?: string }): void {
  if (!repoKey) return;
  try {
    const map = readCustomLaunchMap();
    const prev = getCustomLaunchPref(repoKey);
    const nextSub = patch.subDir !== undefined ? patch.subDir.trim() : prev.subDir;
    const cmd = patch.command !== undefined ? patch.command.trim() : '';
    const recent = cmd
      ? [cmd, ...prev.recentCommands.filter((c) => c !== cmd)].slice(0, 5)
      : prev.recentCommands;
    map[repoKey] = {
      subDir: nextSub,
      lastCommand: cmd || prev.lastCommand,
      recentCommands: recent,
    };
    localStorage.setItem(CUSTOM_LAUNCH_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function readLastScriptMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LAST_SCRIPT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLastScript(repoKey: string, script: string): void {
  if (!repoKey || !script) return;
  try {
    const map = readLastScriptMap();
    map[repoKey] = script;
    localStorage.setItem(LAST_SCRIPT_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

export function getLastScriptForRepo(repoKey: string): string {
  if (!repoKey) return '';
  return readLastScriptMap()[repoKey] || '';
}

export const servicesStore = reactive({
  items: [] as DevServiceItem[],
  totalMemoryMb: 0,
  loading: false,
  loaded: false,
  error: '',
  lastLoadedAt: 0,
  stoppingPids: {} as Record<number, boolean>,
  startingPaths: {} as Record<string, boolean>,
  stoppingAll: false,
  scriptsCache: {} as Record<string, { ts: number; data: DevScriptsResult }>,
  logsByPid: {} as Record<number, DevServiceLogsResult>,
  openLogPids: {} as Record<number, boolean>,
});

let inFlightPromise: Promise<void> | null = null;
let pollTimer: number | null = null;

function pathKey(p: string): string {
  return normalizeWsPath(p).toLowerCase();
}

function applyServicesResult(res: DevServicesResult | null | undefined): void {
  if (!res) return;
  if (res.ok) {
    servicesStore.items = Array.isArray(res.services) ? res.services : [];
    servicesStore.totalMemoryMb = Number(res.totalMemoryMb) || 0;
    servicesStore.error = '';
    servicesStore.loaded = true;
    servicesStore.lastLoadedAt = Date.now();
  } else if (res.error) {
    servicesStore.error = res.error;
  }
}

function getWorkspaceParam(): string {
  return repoStore.repo?.repoRoot || repoStore.activeWorkspace || repoStore.workspaces[0] || '';
}

export async function loadServices(silent = false): Promise<void> {
  if (inFlightPromise) return inFlightPromise;
  if (!silent) servicesStore.loading = true;
  const run = (async () => {
    try {
      const ws = getWorkspaceParam();
      const qs = ws ? `?workspace=${encodeURIComponent(ws)}` : '';
      const res = await apiGet<DevServicesResult>(`/api/services${qs}`);
      applyServicesResult(res);
    } catch (err: any) {
      if (!silent) {
        servicesStore.error = err?.message || '读取运行中的服务失败';
      }
    } finally {
      if (!silent) servicesStore.loading = false;
    }
  })();
  inFlightPromise = run;
  try {
    await run;
  } finally {
    if (inFlightPromise === run) inFlightPromise = null;
  }
}

export async function loadScriptsForDir(cwd: string, subDir = '', force = false): Promise<DevScriptsResult> {
  const cleanSub = String(subDir || '').trim();
  const key = `${pathKey(cwd)}|${cleanSub.toLowerCase()}`;
  const cached = servicesStore.scriptsCache[key];
  if (!force && cached && Date.now() - cached.ts < 15000) {
    return cached.data;
  }
  try {
    const params = new URLSearchParams({ cwd });
    if (cleanSub) params.set('subDir', cleanSub);
    const res = await apiGet<DevScriptsResult>(`/api/services/scripts?${params.toString()}`);
    if (res?.ok) {
      servicesStore.scriptsCache[key] = { ts: Date.now(), data: res };
    }
    return res;
  } catch (err: any) {
    return {
      ok: false,
      cwd,
      runCwd: cwd,
      subDir: cleanSub,
      packageDirs: [],
      packageManager: 'npm',
      scripts: [],
      error: err?.message || '读取启动脚本失败',
    };
  }
}

export async function startService(
  cwd: string,
  script: string,
  repoKey = '',
  options: { subDir?: string; customCommand?: string } = {},
): Promise<boolean> {
  const key = pathKey(cwd);
  const customCommand = String(options.customCommand || '').trim();
  const subDir = String(options.subDir || '').trim();
  if (!cwd || (!script && !customCommand) || servicesStore.startingPaths[key]) return false;
  servicesStore.startingPaths[key] = true;
  try {
    const res = await apiPost('/api/services/start', {
      cwd,
      script,
      subDir,
      customCommand,
      workspace: getWorkspaceParam(),
    });
    if (res.result) applyServicesResult(res.result);
    if (res.ok) {
      if (repoKey) {
        if (script) saveLastScript(repoKey, script);
        if (subDir || customCommand) {
          saveCustomLaunchPref(repoKey, { subDir, command: customCommand });
        }
      }
      showToast(res.message || `已启动 ${customCommand || script}`, 'ok');
      if (res.rootPid) {
        loadServiceLogs(Number(res.rootPid)).catch(() => {});
      }
      window.setTimeout(() => loadServices(true), 2200);
      return true;
    }
    showToast(res.error || '启动服务失败', 'err', 4200);
    return false;
  } catch (err: any) {
    showToast(err?.message || '启动服务失败', 'err', 4200);
    return false;
  } finally {
    delete servicesStore.startingPaths[key];
  }
}

export async function loadServiceLogs(rootPid: number): Promise<DevServiceLogsResult | null> {
  if (!rootPid) return null;
  try {
    const res = await apiGet<DevServiceLogsResult>(`/api/services/logs?rootPid=${encodeURIComponent(String(rootPid))}`);
    if (res?.ok) {
      servicesStore.logsByPid[rootPid] = res;
    }
    return res;
  } catch {
    return null;
  }
}

export function toggleServiceLogs(rootPid: number): void {
  if (!rootPid) return;
  const next = !servicesStore.openLogPids[rootPid];
  if (next) {
    servicesStore.openLogPids[rootPid] = true;
    loadServiceLogs(rootPid);
  } else {
    delete servicesStore.openLogPids[rootPid];
  }
}

export async function stopService(svc: DevServiceItem): Promise<void> {
  if (!svc?.rootPid || servicesStore.stoppingPids[svc.rootPid] || servicesStore.stoppingAll) return;
  servicesStore.stoppingPids[svc.rootPid] = true;
  try {
    const res = await apiPost('/api/services/stop', {
      rootPid: svc.rootPid,
      workspace: getWorkspaceParam(),
    });
    if (res.result) applyServicesResult(res.result);
    if (res.ok) {
      delete servicesStore.openLogPids[svc.rootPid];
      showToast(res.message || `已停止 ${svc.projectName}`, 'ok');
    } else {
      showToast(res.error || '停止服务失败', 'err');
    }
  } catch (err: any) {
    showToast(err?.message || '停止服务失败', 'err');
  } finally {
    delete servicesStore.stoppingPids[svc.rootPid];
  }
}

export async function stopAllServices(targetItems?: DevServiceItem[]): Promise<void> {
  const list = Array.isArray(targetItems) ? targetItems : servicesStore.items;
  if (servicesStore.stoppingAll || !list.length) return;
  const isScoped = Array.isArray(targetItems) && targetItems.length < servicesStore.items.length;
  const count = list.length;
  const names = list
    .slice(0, 5)
    .map((s) => `• ${s.projectName}${s.ports.length ? ` (${s.ports.map((p) => p.url).join(', ')})` : ''} — ${s.command}`)
    .join('\n');
  const more = count > 5 ? `\n…等共 ${count} 个服务` : '';
  const { confirmed } = await openConfirm({
    title: isScoped ? '关闭当前项目运行中的服务' : '全部关闭运行中的服务',
    message: `确定停止以下 ${count} 个项目服务吗？\n\n${names}${more}`,
    confirmText: isScoped ? '关闭当前项目服务' : '全部关闭',
    cancelText: '取消',
    danger: true,
  });
  if (!confirmed) return;

  servicesStore.stoppingAll = true;
  try {
    const res = await apiPost('/api/services/stop-all', {
      workspace: getWorkspaceParam(),
      ...(isScoped ? { rootPids: list.map((s) => s.rootPid) } : {}),
    });
    if (res.result) applyServicesResult(res.result);
    if (res.ok) {
      if (isScoped) {
        for (const s of list) delete servicesStore.openLogPids[s.rootPid];
      } else {
        servicesStore.openLogPids = {};
      }
      showToast(res.message || `已关闭 ${count} 个服务`, 'ok');
    } else {
      showToast(res.error || '全部关闭失败', 'err');
    }
  } catch (err: any) {
    showToast(err?.message || '全部关闭失败', 'err');
  } finally {
    servicesStore.stoppingAll = false;
  }
}

export function startServicesPolling(): void {
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (servicesStore.stoppingAll || Object.keys(servicesStore.stoppingPids).length > 0) return;

    // Refresh open inline logs smoothly while on services tab
    if (repoStore.tab === 'services') {
      const openPids = Object.keys(servicesStore.openLogPids).map(Number).filter((n) => n > 0);
      for (const pid of openPids) {
        loadServiceLogs(pid);
      }
    }

    const hasPendingPort = servicesStore.items.some((s) => s.source === 'panel' && !s.ports.length);
    const minInterval = repoStore.tab === 'services' ? (hasPendingPort ? 2200 : 4500) : 14000;
    if (Date.now() - servicesStore.lastLoadedAt < minInterval) return;
    loadServices(true);
  }, 2500);
}

export function stopServicesPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}
