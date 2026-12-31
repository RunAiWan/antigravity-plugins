import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { SidecarApp } from 'sidecar_sdk';
import { __dirname, buildExtraPath } from '../platform/runtime.js';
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

const SEVMIND_PLUGIN_REPO = 'https://github.com/RunAiWan/antigravity-plugins.git';
const SEVMIND_PLUGIN_SUBDIR = 'git-panel';

function sourceDirHasBuild(sourceDir: string): boolean {
  if (!sourceDir || !existsSync(join(sourceDir, 'package.json'))) return false;
  return existsSync(join(sourceDir, 'scripts', 'build-sevmind.mjs'))
    || existsSync(join(sourceDir, 'scripts', 'build-orca.mjs'));
}

function resolveSevMindPluginSourceDir(): string {
  // Development plugin path: <repo>/git-panel/dist/orca-plugin -> <repo>/git-panel
  const fromDist = resolve(__dirname, '..', '..');
  if (sourceDirHasBuild(fromDist)) return fromDist;
  const cached = join(homedir(), '.sevmind', 'git-panel-src', SEVMIND_PLUGIN_SUBDIR);
  if (sourceDirHasBuild(cached)) return cached;
  return '';
}

function runCommand(command: string, args: string[], cwd: string, timeoutMs: number): Promise<string> {
  const env = { ...process.env, PATH: buildExtraPath() };
  return new Promise<string>((resolvePromise, rejectPromise) => {
    execFile(
      command,
      args,
      {
        cwd,
        timeout: timeoutMs,
        windowsHide: true,
        env,
        shell: process.platform === 'win32',
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || stdout || err.message || '').trim().split(/\r?\n/).slice(-4).join(' | ');
          rejectPromise(new Error(detail || err.message));
        } else {
          resolvePromise(String(stdout || ''));
        }
      },
    );
  });
}

function copyBuiltSevMindPlugin(sourceOutDir: string, targetOutDir: string): void {
  if (resolve(sourceOutDir) === resolve(targetOutDir)) return;
  for (const name of readdirSync(sourceOutDir)) {
    cpSync(join(sourceOutDir, name), join(targetOutDir, name), { recursive: true, force: true });
  }
}

async function applySevMindUpdate(): Promise<any> {
  const pluginOutDir = __dirname;
  let sourceDir = resolveSevMindPluginSourceDir();
  const manualFallback = () => {
    const cdTarget = sourceDir || join(homedir(), '.sevmind', 'git-panel-src', SEVMIND_PLUGIN_SUBDIR);
    return `cd "${cdTarget}" && git pull --ff-only && npm run build:sevmind`;
  };
  try {
    if (!sourceDir) {
      // Installed (non-dev) plugin: clone source next to plugin data and build from there.
      const cacheRoot = join(homedir(), '.sevmind', 'git-panel-src');
      const cloneDir = join(cacheRoot, SEVMIND_PLUGIN_SUBDIR);
      mkdirSync(cacheRoot, { recursive: true });
      if (existsSync(join(cacheRoot, '.git'))) {
        try {
          await runCommand('git', ['-C', cacheRoot, 'pull', '--ff-only'], cacheRoot, 60000);
        } catch {
          await runCommand('git', ['-C', cacheRoot, 'fetch', '--depth', '1', 'origin', 'main'], cacheRoot, 60000);
          await runCommand('git', ['-C', cacheRoot, 'reset', '--hard', 'origin/main'], cacheRoot, 30000);
        }
      } else {
        if (existsSync(cacheRoot)) {
          try { rmSync(cacheRoot, { recursive: true, force: true }); } catch {}
        }
        await runCommand('git', ['clone', '--depth', '1', SEVMIND_PLUGIN_REPO, cacheRoot], homedir(), 90000);
      }
      sourceDir = cloneDir;
    } else {
      // Local checkout (dev plugin): update from the remote repository without touching user changes on failure.
      const inside = await runCommand('git', ['-C', sourceDir, 'rev-parse', '--is-inside-work-tree'], sourceDir, 10000);
      if (inside.trim() === 'true') {
        try {
          await runCommand('git', ['-C', sourceDir, 'pull', '--ff-only'], sourceDir, 60000);
        } catch (pullErr: any) {
          const status = await runCommand('git', ['-C', sourceDir, 'status', '--porcelain'], sourceDir, 10000);
          if (status.trim()) {
            throw new Error(`本地仓库有未提交改动，无法自动快进更新：${pullErr?.message || pullErr}`);
          }
          await runCommand('git', ['-C', sourceDir, 'fetch', '--depth', '1', 'origin', 'main'], sourceDir, 60000);
          await runCommand('git', ['-C', sourceDir, 'reset', '--hard', 'origin/main'], sourceDir, 30000);
        }
      }
    }
    if (!existsSync(join(sourceDir, 'node_modules'))) {
      await runCommand('npm', ['install', '--no-audit', '--no-fund'], sourceDir, 180000);
    }
    await runCommand('npm', ['run', 'build:sevmind'], sourceDir, 180000);
    const builtOutDir = join(sourceDir, 'dist', 'orca-plugin');
    if (!existsSync(join(builtOutDir, 'orca-plugin.json'))) {
      throw new Error(`构建产物缺失: ${builtOutDir}`);
    }
    copyBuiltSevMindPlugin(builtOutDir, pluginOutDir);
    set_updateCheckMemCache(null);
    const cachePath = join(homedir(), '.gemini', 'antigravity', 'cache', `antigravity-plugins-update-git-panel.json`);
    try { rmSync(cachePath, { force: true }); } catch {}
    const newVer = readLocalPluginVersion();
    return {
      ok: true,
      updated: true,
      restarting: false,
      hotReload: true,
      version: newVer,
      message: `已从远程仓库更新至 v${newVer}，正在刷新…`,
    };
  } catch (err: any) {
    return {
      ok: false,
      needExternalCmd: true,
      command: manualFallback(),
      error: err?.message || '从远程仓库更新失败',
    };
  }
}

app.api('/api/plugin/apply-update', async () => {
  if (isOrcaHost()) {
    return await applySevMindUpdate();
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
