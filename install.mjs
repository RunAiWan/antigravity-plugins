#!/usr/bin/env node
/**
 * Antigravity 插件一键安装 / 更新 / 卸载脚本（支持 macOS / Windows / Linux）
 *
 * 用法：
 *   node install.mjs              # 交互式选择要安装的插件（回车默认全部）
 *   node install.mjs --all        # 不询问，直接安装/更新全部插件
 *   node install.mjs --only=git-panel,ai-gateway-bridge      # 仅安装指定插件
 *   node install.mjs --skip=ghostty-terminal                 # 跳过指定插件
 *   node install.mjs --symlink    # 软链接/目录联接模式（部分客户端版本可能不识别软链）
 *   node install.mjs --uninstall  # 卸载插件（同样支持 --only / --skip / --all）
 */

import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isWin = process.platform === 'win32';
const args = new Set(process.argv.slice(2));
const GIT_PANEL_DEV_ENTRIES = new Set([
  'src', 'scripts', 'dist', '.vite', '.ai-tmp', '.git', '.gitignore',
  'index.html', 'package.json', 'package-lock.json', 'README.md',
  'tsconfig.json', 'tsconfig.server.json', 'vite.config.ts',
]);
const GIT_PANEL_DEV_ASSETS = new Set(['logo-dev.svg', 'webpack_worktree_preload.cjs', 'win_hide_preload.cjs']);
const GIT_PANEL_SRC_ROOT = resolve(__dirname, 'git-panel');
const COPY_FILTER = (src) => {
  if (/(^|[\\/])(\.DS_Store|node_modules)(\/|$)|\.log$/i.test(src)) return false;
  const normSrc = resolve(src);
  if (normSrc.startsWith(`${GIT_PANEL_SRC_ROOT}${process.platform === 'win32' ? '\\' : '/'}`)) {
    const rel = normSrc.slice(GIT_PANEL_SRC_ROOT.length + 1).replace(/\\/g, '/');
    const top = rel.split('/')[0];
    if (GIT_PANEL_DEV_ENTRIES.has(top)) return false;
    if (top === 'assets' && rel.includes('/')) {
      const assetFile = rel.slice('assets/'.length);
      if (GIT_PANEL_DEV_ASSETS.has(assetFile)) return false;
    }
  }
  return true;
};
const useSymlink = args.has('--symlink');
const isUninstall = args.has('--uninstall');

const PLUGINS = [
  { dir: 'git-panel', title: 'GitFlow 工作台', desc: '分支 / 工作树 / Diff / AI 提交说明 / 解冲突 / 一键建 MR（Vue 3 + TS）' },
  { dir: 'ghostty-terminal', title: '悬浮终端面板', desc: '顶栏悬浮终端与多标签交互终端（macOS PTY / Windows ConPTY）' },
  { dir: 'ai-gateway-bridge', title: 'AI 协议转换', desc: '将仅支持 Anthropic 的上游网关模型转为 GenAI / OpenAI 协议接入 AGY / CC Switch' },
];
const PLUGIN_ID_RE = '(git[-_]panel|git[-_]branches|ghostty[-_]terminal|ai[-_]gateway[-_]bridge)';

function readVersionAt(baseDir, dir) {
  try {
    const p = join(baseDir, dir, 'plugin.json');
    if (!existsSync(p)) return '';
    return String(JSON.parse(readFileSync(p, 'utf8'))?.version || '').trim();
  } catch {
    return '';
  }
}

function isPluginInstalled(dir) {
  return existsSync(join(targetRoot, dir, 'plugin.json'));
}

/**
 * 解析插件选择：支持 --all / --only=a,b / --skip=c / --yes；
 * 交互式终端下未指定任何选择参数时询问用户，非交互（如客户端内自动更新）默认全部。
 */
async function resolveSelection() {
  const argv = process.argv.slice(2);
  const findValue = (flag) => {
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] || '' : '';
  };
  const normalizeInput = (raw) => String(raw || '')
    // 兼容中文输入法全角数字（０-９）及常见全角/中文分隔符（，、；）
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .trim()
    .toLowerCase();
  const SPLIT_RE = /[,\uFF0C\u3001;\uFF1B/\s+|]+/;
  const norm = (raw) => normalizeInput(raw).split(SPLIT_RE).filter(Boolean);
  const aliasToDir = (s) => ((s === 'gp' || s === 'gb' || s === 'git-branches') ? 'git-panel' : s === 'gt' ? 'ghostty-terminal' : (s === 'agb' || s === 'bridge') ? 'ai-gateway-bridge' : s);
  const known = new Set(PLUGINS.map(p => p.dir));
  const pick = (list) => {
    const hit = new Set(norm(list).map(aliasToDir));
    const dirs = PLUGINS.filter(p => hit.has(p.dir) || hit.has(p.dir.replace(/-/g, '_'))).map(p => p.dir);
    return dirs.length ? dirs : null;
  };

  if (argv.includes('--all') || argv.includes('--yes') || argv.includes('-y')) return PLUGINS.map(p => p.dir);
  const only = pick(findValue('--only'));
  if (only) return only;
  const skip = new Set(pick(findValue('--skip')) || []);
  if (skip.size) return PLUGINS.map(p => p.dir).filter(d => !skip.has(d));

  const hasKnownFlag = argv.some(a => a.startsWith('--only') || a.startsWith('--skip'));
  if (hasKnownFlag) return PLUGINS.map(p => p.dir);

  if (!process.stdin.isTTY) return PLUGINS.map(p => p.dir);

  const actionWord = isUninstall ? '卸载' : '安装';
  console.log(`请选择要${actionWord}的插件（直接回车默认全部）：`);
  PLUGINS.forEach((p, i) => {
    const pkgVer = readVersionAt(__dirname, p.dir);
    const installedVer = readVersionAt(targetRoot, p.dir);
    const state = isPluginInstalled(p.dir) ? `已安装${installedVer ? ` v${installedVer}` : ''}` : '未安装';
    console.log(`  [${i + 1}] ${p.title}${pkgVer ? ` v${pkgVer}` : ''} (${state})`);
    console.log(`      ${p.desc}`);
  });
  console.log('');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let answer = '';
  try {
    answer = normalizeInput(await rl.question(`输入编号（支持 1,2,3 / 1，2，3 / 1 3 / 13；回车或 a=全部；n=取消）: `));
  } finally {
    rl.close();
  }
  if (answer === 'n' || answer === 'none' || answer === 'q') {
    console.log(`已取消，未${actionWord}任何插件。`);
    process.exit(0);
  }
  if (!answer || answer === 'a' || answer === 'all') return PLUGINS.map(p => p.dir);
  const tokens = answer.split(SPLIT_RE).filter(Boolean).flatMap((tok) => {
    // 兼容连写数字（如 13 / 123）
    if (/^\d{2,}$/.test(tok) && !PLUGINS[Number(tok) - 1]) {
      return tok.split('');
    }
    return [tok];
  });
  const dirs = tokens.map((s) => {
    const byIdx = /^\d+$/.test(s) ? PLUGINS[Number(s) - 1]?.dir : '';
    const mapped = aliasToDir(s);
    const byName = known.has(mapped)
      ? mapped
      : (PLUGINS.find(p => p.dir.replace(/-/g, '_') === mapped)?.dir || '');
    return byIdx || byName || '';
  }).filter(Boolean);
  const uniq = [...new Set(dirs)];
  if (uniq.length === 0) {
    console.log(`未识别到有效选项，默认${actionWord}全部插件。`);
    return PLUGINS.map(p => p.dir);
  }
  return uniq;
}

const geminiDir = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
const targetRoot = join(geminiDir, 'config', 'plugins');

function entryExists(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

const BUSY_ERR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);

function isBusyErr(err) {
  return Boolean(err && BUSY_ERR_CODES.has(err.code));
}

function safeRemoveEntry(p) {
  if (!entryExists(p)) return;
  const st = lstatSync(p);
  if (st.isSymbolicLink()) {
    try {
      unlinkSync(p);
      return;
    } catch (err) {
      if (isWin) {
        try {
          rmdirSync(p);
          return;
        } catch {}
      }
      throw err;
    }
  }
  if (isWin && st.isDirectory()) {
    // Windows Junction 可能被识别为目录，优先 unlink / rmdir（绝不递归清空源目录）
    try {
      unlinkSync(p);
      return;
    } catch {}
    try {
      rmdirSync(p);
      return;
    } catch {}
  }
  rmSync(p, { recursive: true, force: true });
}

async function safeRemoveEntryWithRetry(p, maxAttempts = 6) {
  const delays = [250, 350, 500, 650, 800];
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      safeRemoveEntry(p);
      return;
    } catch (err) {
      lastErr = err;
      if (!isBusyErr(err) || attempt >= maxAttempts - 1) throw err;
      await sleep(delays[Math.min(attempt, delays.length - 1)]);
    }
  }
  if (lastErr) throw lastErr;
}

async function copyPluginInPlace(srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  // 顺手清理上次热覆写可能残留的 .gb-old.* 备份文件
  try {
    for (const entry of readdirSync(destDir, { withFileTypes: true })) {
      if (entry.isFile() && /\.gb-old\.\d+$/i.test(entry.name)) {
        try { unlinkSync(join(destDir, entry.name)); } catch {}
      }
    }
  } catch {}

  const entries = readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);
    if (!COPY_FILTER(srcPath)) continue;
    const dstPath = join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyPluginInPlace(srcPath, dstPath);
    } else if (entry.isFile()) {
      let copied = false;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          copyFileSync(srcPath, dstPath);
          copied = true;
          break;
        } catch (err) {
          lastErr = err;
          if (!isBusyErr(err)) throw err;
          await sleep(200 * (attempt + 1));
        }
      }
      if (!copied) {
        // Windows 允许重命名正被打开的文件：先改名避让再写入新版本
        const backupPath = `${dstPath}.gb-old.${Date.now()}`;
        try {
          renameSync(dstPath, backupPath);
          copyFileSync(srcPath, dstPath);
        } catch {
          throw lastErr;
        }
      }
    }
  }
}

function checkCmd(cmd) {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getWinAntigravityState() {
  if (!isWin) return { running: false, sidecarsRunning: false, exePath: '', isAncestor: false };
  try {
    const ps = [
      '$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue;',
      '$byPid = @{}; foreach ($p in $procs) { $byPid[[int]$p.ProcessId] = $p };',
      '$ancSet = @{}; $cur = ' + process.pid + '; $anc = $false;',
      'for ($i = 0; $i -lt 24 -and $cur -gt 0; $i++) { $ancSet[$cur] = $true; $p = $byPid[$cur]; if (-not $p) { break }; if ($p.Name -eq "Antigravity.exe" -or ($p.CommandLine -and $p.CommandLine -match "' + PLUGIN_ID_RE + '")) { $anc = $true }; $cur = [int]$p.ParentProcessId };',
      '$ag = $procs | Where-Object { $_.Name -eq "Antigravity.exe" -and $_.ExecutablePath } | Select-Object -First 1;',
      'if (-not $ag) { $ag = $procs | Where-Object { $_.Name -eq "Antigravity.exe" } | Select-Object -First 1 };',
      '$exe = if ($ag -and $ag.ExecutablePath) { $ag.ExecutablePath } else { "" };',
      '$sc = $procs | Where-Object { -not $ancSet.ContainsKey([int]$_.ProcessId) -and $_.Name -in @("node.exe","python.exe","pythonw.exe","Antigravity Helper.exe") -and $_.CommandLine -and $_.CommandLine -match "' + PLUGIN_ID_RE + '" } | Select-Object -First 1;',
      'Write-Output ("RUNNING=" + [bool]$ag);',
      'Write-Output ("SIDECARS=" + [bool]$sc);',
      'Write-Output ("ANCESTOR=" + $anc);',
      'Write-Output ("EXE=" + $exe);',
    ].join(' ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    const running = /RUNNING=True/i.test(out);
    const sidecarsRunning = /SIDECARS=True/i.test(out);
    const isAncestor = /ANCESTOR=True/i.test(out);
    const exeMatch = out.match(/EXE=(.+)/);
    const exePath = exeMatch ? exeMatch[1].trim() : '';
    return { running, sidecarsRunning, exePath, isAncestor };
  } catch {
    return { running: false, sidecarsRunning: false, exePath: '', isAncestor: false };
  }
}

function stopWinAntigravityAndSidecars(includeHost = true) {
  if (!isWin) return;
  if (includeHost) {
    // 1. 优先用 taskkill /F /T 一次性终止 Antigravity 主进程及整棵子进程树（含 language_server 与 node sidecar）
    try {
      execFileSync('taskkill', ['/F', '/T', '/IM', 'Antigravity.exe'], {
        stdio: 'ignore',
        timeout: 10000,
        windowsHide: true,
      });
    } catch {}
  }
  // 2. 精准清扫可能脱离进程树的孤儿插件 sidecar（node.exe / python.exe / language_server），严格排除当前安装脚本及其祖先进程
  try {
    const hostFilter = includeHost
      ? '$_.Name -eq "Antigravity.exe" -or $_.Name -like "language_server*" -or '
      : '';
    const ps = [
      '$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue;',
      '$byPid = @{}; foreach ($p in $procs) { $byPid[[int]$p.ProcessId] = $p };',
      '$ancSet = @{}; $cur = ' + process.pid + ';',
      'for ($i = 0; $i -lt 24 -and $cur -gt 0; $i++) { $ancSet[$cur] = $true; $p = $byPid[$cur]; if (-not $p) { break }; $cur = [int]$p.ParentProcessId };',
      '$targets = $procs | Where-Object { -not $ancSet.ContainsKey([int]$_.ProcessId) -and (' + hostFilter + '($_.Name -in @("node.exe","python.exe","pythonw.exe","Antigravity Helper.exe") -and $_.CommandLine -and $_.CommandLine -match "' + PLUGIN_ID_RE + '")) };',
      'foreach ($t in $targets) { Stop-Process -Id $t.ProcessId -Force -ErrorAction SilentlyContinue };',
    ].join(' ');
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      stdio: 'ignore',
      timeout: 15000,
      windowsHide: true,
    });
  } catch {}
}

async function waitWinProcessesStopped(includeHost = true, maxWaitMs = 5000) {
  if (!isWin) return;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const st = getWinAntigravityState();
    const stillBusy = (includeHost && st.running) || st.sidecarsRunning;
    if (!stillBusy) {
      await sleep(250);
      return;
    }
    await sleep(300);
  }
}

function findWinAntigravityExe() {
  if (!isWin) return '';
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const candidates = [
    join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
    join(localAppData, 'Antigravity', 'Antigravity.exe'),
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'Antigravity', 'Antigravity.exe') : '',
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'Antigravity', 'Antigravity.exe') : '',
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return '';
}

function relaunchWinAntigravity(exePath) {
  const targetExe = (exePath && existsSync(exePath)) ? exePath : findWinAntigravityExe();
  if (!isWin || !targetExe || !existsSync(targetExe)) return false;
  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  delete cleanEnv.NODE_OPTIONS;
  delete cleanEnv.ANTIGRAVITY_LS_ADDRESS;
  delete cleanEnv.ANTIGRAVITY_CSRF_TOKEN;
  delete cleanEnv.ANTIGRAVITY_SIDECAR_WEB_PORT;
  delete cleanEnv.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  try {
    // 使用 PowerShell Start-Process 走 ShellExecute 独立会话启动，脱离控制台 Job Object 且安全处理空格/中文路径
    execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Process -FilePath $env:AGY_RELAUNCH_EXE'], {
      env: { ...cleanEnv, AGY_RELAUNCH_EXE: targetExe },
      stdio: 'ignore',
      timeout: 10000,
      windowsHide: true,
    });
    return true;
  } catch {}
  try {
    const child = spawn(targetExe, [], { detached: true, stdio: 'ignore', env: cleanEnv });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

console.log('========================================');
console.log(' Antigravity 插件管理工具 (Mac / Windows)');
console.log('========================================');
console.log(`目标插件目录: ${targetRoot}\n`);

const SELECTED = new Set(await resolveSelection());
const ACTIVE_PLUGINS = PLUGINS.filter((p) => SELECTED.has(p.dir));
console.log(`\n本次${isUninstall ? '卸载' : '安装'}: ${ACTIVE_PLUGINS.map((p) => p.dir).join(', ')}\n`);

let winRestartExe = '';
let winInsideAntigravity = false;
if (isWin) {
  const winState = getWinAntigravityState();
  winInsideAntigravity = winState.isAncestor;
  if (winState.isAncestor) {
    console.log('ℹ️  检测到当前在 Antigravity 内部终端运行，将自动采用热覆写更新（不关闭当前窗口）...');
  } else if (winState.running || winState.sidecarsRunning) {
    console.log('🔄 检测到 Antigravity 或插件后台进程正在运行，正在自动终止进程树以释放文件占用...');
    stopWinAntigravityAndSidecars(winState.running);
    await waitWinProcessesStopped(winState.running, 5000);
    if (winState.running) winRestartExe = winState.exePath || findWinAntigravityExe();
  }
}

if (isUninstall) {
  for (const p of ACTIVE_PLUGINS) {
    const dest = join(targetRoot, p.dir);
    if (entryExists(dest)) {
      try {
        await safeRemoveEntryWithRetry(dest);
        console.log(`✅ 已卸载: ${p.dir} (${p.title})`);
      } catch (err) {
        if (isBusyErr(err)) {
          console.error(`❌ 卸载失败 (${p.dir}): 目录正在被占用 (${err.code})。请先完全退出 Antigravity 客户端（及任务管理器中残留的 node.exe / python.exe）后重试。`);
          process.exitCode = 1;
        } else {
          throw err;
        }
      }
    } else {
      console.log(`ℹ️  未安装，跳过: ${p.dir}`);
    }
  }
  console.log('\n卸载完成，请重启 Antigravity 客户端生效。');
  process.exit(process.exitCode || 0);
}

mkdirSync(targetRoot, { recursive: true });

for (const p of ACTIVE_PLUGINS) {
  const src = resolve(__dirname, p.dir);
  const dest = join(targetRoot, p.dir);

  if (!existsSync(join(src, 'plugin.json'))) {
    console.error(`❌ 未找到插件源码: ${src}`);
    process.exitCode = 1;
    continue;
  }

  let useInPlaceFallback = false;
  if (entryExists(dest)) {
    const isDestLink = (() => {
      try { return lstatSync(dest).isSymbolicLink(); } catch { return false; }
    })();
    if (isWin && winInsideAntigravity && !useSymlink && !isDestLink) {
      useInPlaceFallback = true;
    } else {
      try {
        await safeRemoveEntryWithRetry(dest);
      } catch (err) {
        if (isBusyErr(err) && !isDestLink) {
          // 目录句柄仍被外部进程占用（如残留终端 CWD），自动无缝降级为原地热覆写
          useInPlaceFallback = true;
        } else if (isBusyErr(err)) {
          console.error(`❌ 更新/覆盖失败 (${p.dir}): 旧目录正在被占用 (${err.code})。请先完全退出 Antigravity 客户端（及任务管理器中残留的 node.exe / python.exe）后重试。`);
          process.exitCode = 1;
          continue;
        } else {
          throw err;
        }
      }
    }
  }

  let installedMode = '';
  if (useInPlaceFallback) {
    try {
      await copyPluginInPlace(src, dest);
      installedMode = useSymlink ? '原地热覆写 (软链降级)' : '原地热覆写';
    } catch (err) {
      if (isBusyErr(err)) {
        console.error(`❌ 更新/覆盖失败 (${p.dir}): 文件仍被占用 (${err.code})。请先完全退出 Antigravity 客户端后重试。`);
        process.exitCode = 1;
        continue;
      }
      throw err;
    }
  } else if (useSymlink) {
    try {
      symlinkSync(src, dest, isWin ? 'junction' : 'dir');
      installedMode = isWin ? '目录联接 (Junction)' : '软链接 (Symlink)';
    } catch {
      cpSync(src, dest, { recursive: true, filter: COPY_FILTER });
      installedMode = '复制模式 (降级)';
    }
  } else {
    cpSync(src, dest, { recursive: true, filter: COPY_FILTER });
    installedMode = '复制模式';
  }
  console.log(`✅ 已安装: ${p.dir} (${p.title}) [${installedMode}]`);
}

function findWinPythonExe() {
  if (!isWin) return '';
  const roots = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'Python') : '',
    process.env.ProgramFiles || '',
    'C:\\',
  ].filter(Boolean);
  for (const root of roots) {
    try {
      if (!existsSync(root)) continue;
      const dirs = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^Python3\d+$/i.test(d.name))
        .sort((a, b) => b.name.localeCompare(a.name));
      for (const d of dirs) {
        const exe = join(root, d.name, 'python.exe');
        if (existsSync(exe)) {
          try {
            execFileSync(exe, ['--version'], { stdio: 'ignore', timeout: 3000, windowsHide: true });
            return exe;
          } catch {}
        }
      }
    } catch {}
  }
  return '';
}

function hasPython3() {
  if (checkCmd('python3') || checkCmd('python')) return true;
  if (isWin && findWinPythonExe()) return true;
  return false;
}

function refreshWinPathEnv() {
  if (!isWin) return;
  try {
    const ps = '[Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")';
    const nextPath = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    }).trim();
    if (nextPath) process.env.PATH = nextPath;
  } catch {}
}

function tryAutoInstallPython3() {
  if (isWin) {
    if (!checkCmd('winget')) return false;
    for (const id of ['Python.Python.3.12', 'Python.Python.3.13']) {
      try {
        console.log(`⏳ 正在通过 winget 自动安装 ${id}（用户目录，无需管理员权限）...`);
        execFileSync(
          'winget',
          ['install', '-e', '--id', id, '--scope', 'user', '--silent', '--accept-package-agreements', '--accept-source-agreements'],
          { stdio: 'inherit', timeout: 180000, windowsHide: true }
        );
        refreshWinPathEnv();
        if (hasPython3()) return true;
      } catch {}
    }
    return hasPython3();
  }
  if (process.platform === 'darwin' && checkCmd('brew')) {
    try {
      console.log('⏳ 正在通过 Homebrew 自动安装 Python 3...');
      execFileSync('brew', ['install', 'python3'], { stdio: 'inherit', timeout: 180000 });
      return hasPython3();
    } catch {}
  }
  return false;
}

console.log('\n--- 环境依赖检查 ---');
const hasGit = checkCmd('git');
console.log(`${hasGit ? '✅' : '⚠️ '} Git: ${hasGit ? '已就绪' : '未检测到 git，请先安装 Git 并加入 PATH'}`);
const needPython = SELECTED.has('ghostty-terminal');
if (needPython) {
  let hasPy = hasPython3();
  if (hasPy) {
    console.log('✅ Python 3: 已就绪（终端插件可用）');
  } else {
    console.log('⚠️  Python 3: 未检测到');
    console.log('   用途说明：仅「ghostty-terminal 侧边栏内嵌终端」需要用 Python 3 调用系统 ConPTY/PTY 桥接默认终端；');
    console.log('             「git-panel GitFlow 工作台」「ai-gateway-bridge 协议转换」与 Antigravity 自带底部终端均不依赖 Python。');
    let shouldInstallPy = args.has('--with-python');
    if (!shouldInstallPy && process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await rl.question('   是否现在自动安装 Python 3？(y/N): ');
        shouldInstallPy = /^y(es)?$/i.test(answer.trim());
      } finally {
        rl.close();
      }
    }
    if (shouldInstallPy) {
      hasPy = tryAutoInstallPython3();
      console.log(
        `${hasPy ? '✅' : '⚠️ '} Python 3: ${
          hasPy
            ? '已就绪（终端插件可用）'
            : '自动安装未完成（请通过 Microsoft Store / python.org 手动安装 Python 3 并勾选 Add to PATH）'
        }`
      );
    } else {
      console.log('ℹ️  已跳过安装 Python 3（不影响 git-panel / ai-gateway-bridge 使用，后续需要内嵌终端时再安装即可）。');
    }
  }
} else {
  console.log('ℹ️  本次未选择 ghostty-terminal，跳过 Python 3 依赖检查。');
}

const relaunched = winRestartExe ? relaunchWinAntigravity(winRestartExe) : false;
if (relaunched) {
  console.log('\n🎉 安装完成！已为你自动重启 Antigravity 客户端，在右侧面板即可使用。');
} else {
  console.log('\n🎉 安装完成！请重启 Antigravity 客户端（或在「自定义/插件」设置中启用）即可在右侧面板使用。');
}
