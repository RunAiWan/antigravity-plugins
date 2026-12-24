import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { buildWinWorktreeTerminalEnv, findExecutableInPath } from './runtime.js';

export function detectInstalledIdes() {
  if (process.platform === 'darwin') {
    const appRoots = ['/Applications', join(homedir(), 'Applications')];
    const candidates = [
      { id: 'antigravity-ide', name: 'Antigravity IDE', apps: ['Antigravity IDE.app'], cli: 'Contents/Resources/app/bin/antigravity-ide' },
      { id: 'antigravity-code', name: 'Antigravity Code', apps: ['Antigravity Code.app'], cli: 'Contents/Resources/app/bin/antigravity-ide' },
      { id: 'antigravity', name: 'Antigravity', apps: ['Antigravity.app'], cli: 'Contents/Resources/app/bin/antigravity', requireCli: true },
      { id: 'cursor', name: 'Cursor', apps: ['Cursor.app'], cli: 'Contents/Resources/app/bin/cursor' },
      { id: 'vscode', name: 'VS Code', apps: ['Visual Studio Code.app'], cli: 'Contents/Resources/app/bin/code' },
      { id: 'vscode-insiders', name: 'VS Code Insiders', apps: ['Visual Studio Code - Insiders.app'], cli: 'Contents/Resources/app/bin/code-insiders' },
      { id: 'trae', name: 'Trae', apps: ['Trae.app'], cli: 'Contents/Resources/app/bin/trae' },
      { id: 'windsurf', name: 'Windsurf', apps: ['Windsurf.app'], cli: 'Contents/Resources/app/bin/windsurf' },
      { id: 'kiro', name: 'Kiro', apps: ['Kiro.app'], cli: 'Contents/Resources/app/bin/kiro' },
      { id: 'zed', name: 'Zed', apps: ['Zed.app'] },
      { id: 'webstorm', name: 'WebStorm', apps: ['WebStorm.app'] },
      { id: 'idea', name: 'IntelliJ IDEA', apps: ['IntelliJ IDEA.app', 'IntelliJ IDEA CE.app'] },
      { id: 'pycharm', name: 'PyCharm', apps: ['PyCharm.app', 'PyCharm CE.app'] },
      { id: 'goland', name: 'GoLand', apps: ['GoLand.app'] },
      { id: 'fleet', name: 'Fleet', apps: ['Fleet.app'] },
      { id: 'sublime', name: 'Sublime Text', apps: ['Sublime Text.app'], cli: 'Contents/SharedSupport/bin/subl' },
      { id: 'xcode', name: 'Xcode', apps: ['Xcode.app'] },
    ];
    const found = [];
    for (const item of candidates) {
      let matchedPath = '';
      for (const root of appRoots) {
        for (const appName of item.apps) {
          const full = join(root, appName);
          if (existsSync(full)) {
            matchedPath = full;
            break;
          }
        }
        if (matchedPath) break;
      }
      if (!matchedPath) continue;
      const cliPath = item.cli && existsSync(join(matchedPath, item.cli)) ? join(matchedPath, item.cli) : '';
      if (item.requireCli && !cliPath) continue;
      found.push({ id: item.id, name: item.name, path: matchedPath, cliPath });
    }
    return found;
  }

  const localPrograms = process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs') : '';
  const candidates = [
    { id: 'antigravity', name: 'Antigravity', bins: ['antigravity', 'agy'], winPaths: ['Antigravity/Antigravity.exe'] },
    { id: 'cursor', name: 'Cursor', bins: ['cursor'], winPaths: ['cursor/Cursor.exe'] },
    { id: 'vscode', name: 'VS Code', bins: ['code'], winPaths: ['Microsoft VS Code/Code.exe'] },
    { id: 'vscode-insiders', name: 'VS Code Insiders', bins: ['code-insiders'], winPaths: ['Microsoft VS Code Insiders/Code - Insiders.exe'] },
    { id: 'trae', name: 'Trae', bins: ['trae'], winPaths: ['Trae/Trae.exe'] },
    { id: 'windsurf', name: 'Windsurf', bins: ['windsurf'], winPaths: ['Windsurf/Windsurf.exe'] },
    { id: 'kiro', name: 'Kiro', bins: ['kiro'], winPaths: ['Kiro/Kiro.exe'] },
    { id: 'zed', name: 'Zed', bins: ['zed'], winPaths: [] },
    { id: 'webstorm', name: 'WebStorm', bins: ['webstorm', 'webstorm64'], winPaths: [] },
    { id: 'idea', name: 'IntelliJ IDEA', bins: ['idea', 'idea64'], winPaths: [] },
    { id: 'fleet', name: 'Fleet', bins: ['fleet'], winPaths: ['Fleet/Fleet.exe'] },
    { id: 'sublime', name: 'Sublime Text', bins: ['subl'], winPaths: [] },
  ];
  const found = [];
  for (const item of candidates) {
    let binPath = findExecutableInPath(item.bins);
    if (!binPath && localPrograms && Array.isArray(item.winPaths)) {
      for (const rel of item.winPaths) {
        const full = join(localPrograms, rel);
        if (existsSync(full)) {
          binPath = full;
          break;
        }
      }
    }
    if (binPath) found.push({ id: item.id, name: item.name, path: binPath });
  }
  return found;
}

export function openFileInIde(workspacePath, relFile, line = 0, ideId = '') {
  return new Promise((resolveOpen, rejectOpen) => {
    if (!workspacePath || !existsSync(workspacePath)) {
      return rejectOpen(new Error('工作区目录不存在'));
    }
    const cleanRel = String(relFile || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel) return rejectOpen(new Error('未指定文件'));
    const rootAbs = resolve(workspacePath);
    const absFile = resolve(rootAbs, cleanRel);
    const relCheck = relative(rootAbs, absFile);
    if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
      return rejectOpen(new Error('非法文件路径'));
    }
    if (!existsSync(absFile)) {
      return rejectOpen(new Error('文件不存在或已被删除'));
    }
    const ides = detectInstalledIdes();
    if (!ides.length) {
      const err: any = new Error('未检测到已安装的 IDE');
      err.code = 'NO_IDE';
      return rejectOpen(err);
    }
    const chosen = (ideId && ides.find((i) => i.id === ideId)) || ides[0];
    const targetLine = Number(line) > 0 ? Math.floor(Number(line)) : 0;
    const isVscodeFamily = ['antigravity-ide', 'antigravity-code', 'antigravity', 'cursor', 'vscode', 'vscode-insiders', 'trae', 'windsurf', 'kiro'].includes(chosen.id);
    const isJetbrains = ['webstorm', 'idea', 'pycharm', 'goland'].includes(chosen.id);
    const isColonLine = chosen.id === 'sublime' || chosen.id === 'zed';
    const fileWithLine = targetLine > 0 ? `${absFile}:${targetLine}` : absFile;
    const okPayload = {
      ideId: chosen.id,
      ideName: chosen.name,
      message: `已在 ${chosen.name} 中打开`,
    };

    if (process.platform === 'darwin') {
      const cleanEnv = {
        HOME: homedir(),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
        USER: process.env.USER || '',
        LOGNAME: process.env.LOGNAME || process.env.USER || '',
        TMPDIR: process.env.TMPDIR || '/tmp',
      };
      if (chosen.cliPath && isVscodeFamily) {
        const cliArgs = targetLine > 0 ? [rootAbs, '-g', fileWithLine] : [rootAbs, absFile];
        execFile(chosen.cliPath, cliArgs, { env: cleanEnv, timeout: 15000 }, (err) => {
          if (err) {
            execFile('/usr/bin/open', ['-a', chosen.path, rootAbs, absFile], { env: cleanEnv }, (openErr) =>
              (openErr ? rejectOpen(openErr) : resolveOpen(okPayload)));
          } else {
            resolveOpen(okPayload);
          }
        });
        return;
      }
      if (chosen.cliPath && isColonLine) {
        execFile(chosen.cliPath, [rootAbs, fileWithLine], { env: cleanEnv, timeout: 15000 }, (err) => (err ? rejectOpen(err) : resolveOpen(okPayload)));
        return;
      }
      if (isJetbrains) {
        const jbArgs = targetLine > 0
          ? ['-a', chosen.path, '--args', rootAbs, '--line', String(targetLine), absFile]
          : ['-a', chosen.path, '--args', rootAbs, absFile];
        execFile('/usr/bin/open', jbArgs, { env: cleanEnv }, (err) =>
          (err ? rejectOpen(err) : resolveOpen(okPayload)));
        return;
      }
      execFile('/usr/bin/open', ['-a', chosen.path, rootAbs, absFile], { env: cleanEnv }, (err) => (err ? rejectOpen(err) : resolveOpen(okPayload)));
      return;
    }

    const cliArgs = isVscodeFamily
      ? (targetLine > 0 ? [rootAbs, '-g', fileWithLine] : [rootAbs, absFile])
      : isJetbrains
        ? (targetLine > 0 ? [rootAbs, '--line', String(targetLine), absFile] : [rootAbs, absFile])
        : isColonLine
          ? [rootAbs, fileWithLine]
          : [rootAbs, absFile];

    if (process.platform === 'win32') {
      let settled = false;
      const done = (payload) => {
        if (!settled) {
          settled = true;
          resolveOpen(payload);
        }
      };
      const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
      const cmdLine = [quoteWinArg(chosen.path), ...cliArgs.map(quoteWinArg)].join(' ');
      const child = /\.(cmd|bat)$/i.test(chosen.path)
        ? spawn('cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
        : spawn(chosen.path, cliArgs, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          rejectOpen(err);
        }
      });
      child.unref();
      setTimeout(() => done(okPayload), 180);
      return;
    }

    const child = spawn(chosen.path, cliArgs, { detached: true, stdio: 'ignore' });
    child.on('error', (err) => rejectOpen(err));
    child.unref();
    setTimeout(() => resolveOpen(okPayload), 180);
  });
}

export function openWorktreeTarget(worktreePath, target = 'finder', ideId = '') {
  return new Promise((resolveOpen, rejectOpen) => {
    if (!worktreePath || !existsSync(worktreePath)) {
      return rejectOpen(new Error('工作树目录不存在'));
    }
    const absPath = resolve(worktreePath);
    if (target === 'ide') {
      const ides = detectInstalledIdes();
      if (!ides.length) {
        return rejectOpen(new Error('未检测到已安装的 IDE'));
      }
      const chosen = (ideId && ides.find((i) => i.id === ideId)) || ides[0];
      if (process.platform === 'darwin') {
        const openArgs = chosen.cliPath
          ? ['-n', '-a', chosen.path, '--args', '-n', absPath]
          : ['-a', chosen.path, absPath];
        const cleanEnv = {
          HOME: homedir(),
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
          USER: process.env.USER || '',
          LOGNAME: process.env.LOGNAME || process.env.USER || '',
          TMPDIR: process.env.TMPDIR || '/tmp',
        };
        execFile('/usr/bin/open', openArgs, { env: cleanEnv }, (err) => (err ? rejectOpen(err) : resolveOpen(`已在 ${chosen.name} 中打开`)));
      } else if (process.platform === 'win32') {
        let settled = false;
        const done = (msg) => {
          if (!settled) {
            settled = true;
            resolveOpen(msg);
          }
        };
        const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
        const cmdLine = `${quoteWinArg(chosen.path)} ${quoteWinArg(absPath)}`;
        const child = /\.(cmd|bat)$/i.test(chosen.path)
          ? spawn('cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true })
          : spawn(chosen.path, [absPath], { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', (err) => {
          if (!settled) {
            settled = true;
            rejectOpen(err);
          }
        });
        child.unref();
        setTimeout(() => done(`已在 ${chosen.name} 中打开`), 180);
      } else {
        const child = spawn(chosen.path, [absPath], { detached: true, stdio: 'ignore' });
        child.on('error', (err) => rejectOpen(err));
        child.unref();
        setTimeout(() => resolveOpen(`已在 ${chosen.name} 中打开`), 180);
      }
      return;
    }
    if (target === 'terminal') {
      if (process.platform === 'darwin') {
        const app = existsSync('/Applications/Ghostty.app') ? 'Ghostty' : 'Terminal';
        execFile('open', ['-a', app, absPath], (err) => (err ? rejectOpen(err) : resolveOpen(`已在 ${app} 中打开`)));
      } else if (process.platform === 'win32') {
        // 优先使用 Windows Terminal (wt.exe)，未安装时自动回退到 PowerShell / CMD
        let settled = false;
        const done = (msg) => {
          if (!settled) {
            settled = true;
            resolveOpen(msg);
          }
        };
        const termEnv = buildWinWorktreeTerminalEnv(process.env);
        const wtChild = spawn('wt.exe', ['-d', absPath], { detached: true, stdio: 'ignore', windowsHide: true, env: termEnv });
        wtChild.on('error', () => {
          try {
            const ps = spawn('cmd.exe', ['/c', 'start', '""', '/D', absPath, 'powershell.exe'], {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
              env: termEnv,
            });
            ps.on('error', (err) => {
              if (!settled) {
                settled = true;
                rejectOpen(err);
              }
            });
            ps.unref();
            done('已在 PowerShell 中打开');
          } catch (err) {
            if (!settled) {
              settled = true;
              rejectOpen(err);
            }
          }
        });
        wtChild.unref();
        setTimeout(() => done('已在终端中打开'), 180);
      } else {
        const term = spawn('x-terminal-emulator', ['--working-directory', absPath], { detached: true, stdio: 'ignore' });
        term.on('error', () => rejectOpen(new Error('未找到可用的系统终端')));
        term.unref();
        setTimeout(() => resolveOpen('已在终端中打开'), 180);
      }
      return;
    }
    if (process.platform === 'darwin') {
      execFile('open', [absPath], (err) => (err ? rejectOpen(err) : resolveOpen('已在访达中打开')));
    } else if (process.platform === 'win32') {
      spawn('explorer.exe', [absPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      resolveOpen('已在资源管理器中打开');
    } else {
      spawn('xdg-open', [absPath], { detached: true, stdio: 'ignore' }).unref();
      resolveOpen('已在文件管理器中打开');
    }
  });
}

export let ideEditorSettingsCache = null;

export let ideEditorSettingsCacheAt = 0;

export function readIdeEditorSettings() {
  const now = Date.now();
  if (ideEditorSettingsCache && now - ideEditorSettingsCacheAt < 15000) {
    return ideEditorSettingsCache;
  }
  const res = { tabSize: 2, wordWrap: 'on', fontSize: 12 };
  for (const p of getIdeUserSettingsPaths()) {
    try {
      if (!existsSync(p)) continue;
      const raw = readFileSync(p, 'utf-8');
      const tabM = raw.match(/"editor\.tabSize"\s*:\s*(\d+)/);
      if (tabM) {
        const n = Number.parseInt(tabM[1], 10);
        if (n >= 1 && n <= 8) res.tabSize = n;
      }
      const wrapM = raw.match(/"editor\.wordWrap"\s*:\s*"([^"]+)"/);
      if (wrapM) res.wordWrap = wrapM[1];
      const fsM = raw.match(/"editor\.fontSize"\s*:\s*(\d+)/);
      if (fsM) {
        const n = Number.parseInt(fsM[1], 10);
        if (n >= 10 && n <= 24) res.fontSize = n;
      }
      break;
    } catch {}
  }
  ideEditorSettingsCache = res;
  ideEditorSettingsCacheAt = now;
  return res;
}

export let ideWorktreeSettingEnsured = false;

export function getIdeUserSettingsPaths() {
  const home = homedir();
  const appNames = ['Antigravity', 'Code', 'Code - Insiders', 'Cursor'];
  if (process.platform === 'darwin') {
    const base = join(home, 'Library', 'Application Support');
    return appNames.map((n) => join(base, n, 'User', 'settings.json'));
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming');
    return appNames.map((n) => join(appData, n, 'User', 'settings.json'));
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(home, '.config');
  return appNames.map((n) => join(xdg, n, 'User', 'settings.json'));
}

// JSONC 安全写入 "git.detectWorktrees": false（保留注释与行尾风格，尊重用户已有显式配置）
export function patchJsoncDisableDetectWorktrees(raw) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  if (!raw.trim()) {
    return `{${eol}  "git.detectWorktrees": false${eol}}${eol}`;
  }
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  let stripped = '';
  let lastCloseBrace = -1;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        stripped += '\n';
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      stripped += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === '}') {
      lastCloseBrace = i;
    }
    stripped += ch;
  }

  if (/"git\.detectWorktrees"\s*:/.test(stripped)) return null;
  if (lastCloseBrace < 0) return null;

  inString = false;
  escaped = false;
  inLineComment = false;
  inBlockComment = false;
  let lastSigIdx = -1;
  let lastSigChar = '';
  for (let i = 0; i < lastCloseBrace; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      lastSigIdx = i;
      lastSigChar = ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      lastSigIdx = i;
      lastSigChar = ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (!/\s/.test(ch)) {
      lastSigIdx = i;
      lastSigChar = ch;
    }
  }

  if (lastSigChar === '{') {
    const before = raw.slice(0, lastCloseBrace).replace(/[ \t]*$/, '');
    const prefix = before.endsWith('\n') ? before : `${before}${eol}`;
    return `${prefix}  "git.detectWorktrees": false${eol}${raw.slice(lastCloseBrace)}`;
  }

  let head = raw.slice(0, lastCloseBrace);
  if (lastSigIdx >= 0 && lastSigChar !== ',') {
    head = `${head.slice(0, lastSigIdx + 1)},${head.slice(lastSigIdx + 1)}`;
  }
  const headTrimRight = head.replace(/[ \t]*$/, '');
  const prefix = headTrimRight.endsWith('\n') ? headTrimRight : `${headTrimRight}${eol}`;
  return `${prefix}  "git.detectWorktrees": false${eol}${raw.slice(lastCloseBrace)}`;
}

export function ensureIdeWorktreeDetectionDisabled() {
  if (ideWorktreeSettingEnsured) return;
  ideWorktreeSettingEnsured = true;
  for (const settingsPath of getIdeUserSettingsPaths()) {
    try {
      const userDir = dirname(settingsPath);
      if (!existsSync(userDir)) continue;
      const raw = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : '';
      const next = patchJsoncDisableDetectWorktrees(raw);
      if (next !== null && next !== raw) {
        writeFileSync(settingsPath, next, 'utf-8');
      }
    } catch {}
  }
}
