import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { SidecarApp } from 'sidecar_sdk';
import { buildExtraPath } from '../platform/runtime.js';
import { UPDATE_CACHE_TTL_MS, compareSemver, fetchRemoteReleaseInfo, get_updateCheckMemCache, readLocalPluginManifest, readLocalPluginVersion, set_updateCheckMemCache } from '../updater/index.js';
import { isOrcaHost } from '../orca/host.js';

function runGitUpdate(args: string[], timeoutMs = 30000): Promise<void> {
  const env = { ...process.env, PATH: buildExtraPath() };
  return new Promise<void>((resolvePromise, rejectPromise) => {
    execFile('git', args, { timeout: timeoutMs, windowsHide: true, env }, (err) => {
      if (err) rejectPromise(err);
      else resolvePromise();
    });
  });
}

const SUPPORTED_UPDATE_PLUGINS = new Set(['git-panel', 'git-branches']);

export function registerUpdaterRoutes(app: SidecarApp): void {
const checkUpdateHandler = async (data) => {
  const manifest = readLocalPluginManifest();
  const localVersion = manifest.version;
  if (isOrcaHost()) {
    return {
      ok: true,
      localVersion,
      remoteVersion: '',
      hasUpdate: false,
      channelUnsupported: true,
      releaseUrl: '',
      notes: '',
    };
  }
  const force = data?.force === '1' || data?.force === 'true' || data?.force === 1 || data?.force === true;
  if (!SUPPORTED_UPDATE_PLUGINS.has(manifest.name)) {
    return {
      ok: true,
      localVersion,
      remoteVersion: '',
      hasUpdate: false,
      channelUnsupported: true,
      releaseUrl: '',
      notes: '',
    };
  }
  const now = Date.now();
  if (!force && get_updateCheckMemCache() && now - get_updateCheckMemCache().at < UPDATE_CACHE_TTL_MS) {
    return { ...get_updateCheckMemCache().data, localVersion, hasUpdate: compareSemver(get_updateCheckMemCache().data.remoteVersion, localVersion) > 0 };
  }
  const cachePath = join(homedir(), '.gemini', 'antigravity', 'cache', `antigravity-plugins-update-${manifest.name}.json`);
  if (!force && existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (cached && now - Number(cached.at || 0) < UPDATE_CACHE_TTL_MS && cached.remoteVersion) {
        const out = {
          ok: true,
          localVersion,
          remoteVersion: cached.remoteVersion,
          hasUpdate: compareSemver(cached.remoteVersion, localVersion) > 0,
          releaseUrl: cached.releaseUrl || 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: cached.notes || '',
        };
        set_updateCheckMemCache({ at: Number(cached.at), data: out });
        return out;
      }
    } catch {}
  }
  const remote = await fetchRemoteReleaseInfo(manifest.name);
  if (!remote) return { ok: false, localVersion, hasUpdate: false };
  const out = {
    ok: true,
    localVersion,
    remoteVersion: remote.remoteVersion,
    hasUpdate: compareSemver(remote.remoteVersion, localVersion) > 0,
    releaseUrl: remote.releaseUrl,
    notes: remote.notes,
  };
  set_updateCheckMemCache({ at: now, data: out });
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ at: now, ...remote }), 'utf8');
  } catch {}
  return out;
};
app.api('/api/plugin/check-update', checkUpdateHandler, 'GET');
app.api('/api/plugin/check-update', checkUpdateHandler, 'POST');

app.api('/api/plugin/apply-update', async () => {
  if (isOrcaHost()) {
    return { ok: false, needExternalCmd: false, error: 'Orca 插件请通过 Orca 的插件管理进行更新' };
  }
  const manifest = readLocalPluginManifest();
  if (!SUPPORTED_UPDATE_PLUGINS.has(manifest.name)) {
    return {
      ok: false,
      needExternalCmd: false,
      error: `当前插件（${manifest.name || 'unknown'}）暂未接入公开仓库自动更新通道`,
    };
  }
  const pluginDirName = manifest.name;
  const sidecarSubDir = pluginDirName.replace(/-/g, '_');
  const repoDir = join(homedir(), '.antigravity-plugins');
  const winCmd = 'irm https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.ps1 | iex';
  const unixCmd = 'curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.sh | sh';
  const fallbackCmd = process.platform === 'win32' ? winCmd : unixCmd;
  try {
    if (existsSync(join(repoDir, '.git'))) {
      try {
        await runGitUpdate(['-C', repoDir, 'pull', '--ff-only'], 30000);
      } catch {
        // 本地缓存仓可能因浅克隆或脏状态导致 --ff-only 失败，自动 fetch + reset 兜底
        await runGitUpdate(['-C', repoDir, 'fetch', '--depth', '1', 'origin', 'main'], 35000);
        await runGitUpdate(['-C', repoDir, 'reset', '--hard', 'origin/main'], 15000);
      }
    } else {
      if (existsSync(repoDir)) {
        try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
      }
      await runGitUpdate(['clone', '--depth', '1', 'https://github.com/RunAiWan/antigravity-plugins.git', repoDir], 45000);
    }
    const destRoot = join(homedir(), '.gemini', 'config', 'plugins');
    const src = join(repoDir, pluginDirName);
    const dest = join(destRoot, pluginDirName);
    const mainMjsPath = join(dest, 'sidecars', sidecarSubDir, 'main.mjs');
    const oldMainBuf = existsSync(mainMjsPath) ? readFileSync(mainMjsPath) : null;
    if (existsSync(src) && existsSync(dest)) {
      // 仅复制运行时必需文件（plugin.json / assets/logo.svg / sidecars/），过滤 src/scripts 等开发源码
      const srcPluginJson = join(src, 'plugin.json');
      if (existsSync(srcPluginJson)) cpSync(srcPluginJson, join(dest, 'plugin.json'), { force: true });
      const srcLogo = join(src, 'assets', 'logo.svg');
      if (existsSync(srcLogo)) {
        mkdirSync(join(dest, 'assets'), { recursive: true });
        cpSync(srcLogo, join(dest, 'assets', 'logo.svg'), { force: true });
      }
      const srcSidecars = join(src, 'sidecars');
      if (existsSync(srcSidecars)) {
        cpSync(srcSidecars, join(dest, 'sidecars'), { recursive: true, force: true });
      }
    }
    const newMainBuf = existsSync(mainMjsPath) ? readFileSync(mainMjsPath) : null;
    const backendChanged = Boolean(
      (oldMainBuf && !newMainBuf)
      || (!oldMainBuf && newMainBuf)
      || (oldMainBuf && newMainBuf && Buffer.compare(oldMainBuf, newMainBuf) !== 0),
    );
    set_updateCheckMemCache(null);
    const cachePath = join(homedir(), '.gemini', 'antigravity', 'cache', `antigravity-plugins-update-${manifest.name}.json`);
    try { rmSync(cachePath, { force: true }); } catch {}
    const newVer = readLocalPluginVersion();
    if (backendChanged) {
      // 响应发回后主动退出，由 Antigravity sidecar restart_policy="always" 自动拉起新版 main.mjs
      setTimeout(() => {
        try { process.exit(0); } catch {}
      }, 600);
      return {
        ok: true,
        updated: true,
        restarting: true,
        hotReload: false,
        version: newVer,
        message: `已更新至 v${newVer}，请重开面板或重启应用生效`,
      };
    }
    return {
      ok: true,
      updated: true,
      restarting: false,
      hotReload: true,
      version: newVer,
      message: `已更新至 v${newVer}，正在刷新…`,
    };
  } catch (err) {
    return { ok: false, needExternalCmd: true, command: fallbackCmd, error: err?.message || '自动更新失败，已复制更新命令到剪贴板，请在外部终端执行' };
  }
}, 'POST');
}
