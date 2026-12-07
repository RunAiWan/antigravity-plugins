#!/usr/bin/env node
/**
 * Antigravity 插件一键安装 / 更新 / 卸载脚本（支持 macOS / Windows / Linux）
 *
 * 用法：
 *   node install.mjs              # 默认复制安装（兼容 Antigravity 客户端插件扫描）
 *   node install.mjs --symlink    # 软链接/目录联接模式（部分客户端版本可能不识别软链）
 *   node install.mjs --uninstall  # 卸载这两款插件
 */

import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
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
const COPY_FILTER = (src) => !/(^|[\\/])(\.DS_Store|node_modules)(\/|$)|\.log$/i.test(src);
const useSymlink = args.has('--symlink');
const isUninstall = args.has('--uninstall');

const PLUGINS = [
  { dir: 'git-branches', title: 'Git 分支 & Worktree 管理' },
  { dir: 'ghostty-terminal', title: 'Ghostty 终端面板' },
];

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

function safeRemoveEntry(p) {
  if (!entryExists(p)) return;
  const st = lstatSync(p);
  if (st.isSymbolicLink()) {
    unlinkSync(p);
    return;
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
  if (!isWin) return { running: false, exePath: '', isAncestor: false };
  try {
    const ps = [
      '$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue;',
      '$byPid = @{}; foreach ($p in $procs) { $byPid[[int]$p.ProcessId] = $p };',
      '$ag = $procs | Where-Object { $_.Name -eq "Antigravity.exe" } | Select-Object -First 1;',
      '$exe = if ($ag) { $ag.ExecutablePath } else { "" };',
      '$cur = ' + process.pid + '; $anc = $false;',
      'for ($i = 0; $i -lt 16 -and $cur -gt 0; $i++) { $p = $byPid[$cur]; if (-not $p) { break }; if ($p.Name -eq "Antigravity.exe") { $anc = $true; break }; $cur = [int]$p.ParentProcessId };',
      'Write-Output ("RUNNING=" + [bool]$ag);',
      'Write-Output ("ANCESTOR=" + $anc);',
      'Write-Output ("EXE=" + $exe);',
    ].join(' ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    const running = /RUNNING=True/i.test(out);
    const isAncestor = /ANCESTOR=True/i.test(out);
    const exeMatch = out.match(/EXE=(.+)/);
    const exePath = exeMatch ? exeMatch[1].trim() : '';
    return { running, exePath, isAncestor };
  } catch {
    return { running: false, exePath: '', isAncestor: false };
  }
}

function stopWinAntigravityAndSidecars() {
  if (!isWin) return;
  try {
    const ps = [
      'Get-CimInstance Win32_Process -Filter "Name=\'python.exe\' OR Name=\'pythonw.exe\'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match "ghostty[_-]terminal" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };',
      'Get-Process -Name "Antigravity" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue;',
    ].join(' ');
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      stdio: 'ignore',
      timeout: 5000,
      windowsHide: true,
    });
  } catch {}
}

function relaunchWinAntigravity(exePath) {
  if (!isWin || !exePath || !existsSync(exePath)) return false;
  try {
    const child = spawn(exePath, [], { detached: true, stdio: 'ignore' });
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

let winRestartExe = '';
if (isWin) {
  const winState = getWinAntigravityState();
  if (winState.running && !winState.isAncestor) {
    console.log('🔄 检测到 Antigravity 正在运行，正在自动关闭以释放文件占用...');
    stopWinAntigravityAndSidecars();
    await sleep(900);
    winRestartExe = winState.exePath;
  }
}

  if (isUninstall) {
    for (const p of PLUGINS) {
      const dest = join(targetRoot, p.dir);
      if (entryExists(dest)) {
        try {
          safeRemoveEntry(dest);
          console.log(`✅ 已卸载: ${p.dir} (${p.title})`);
        } catch (err) {
          if (err && (err.code === 'EBUSY' || err.code === 'EPERM')) {
            console.error(`❌ 卸载失败 (${p.dir}): 目录正在被占用 (${err.code})。请先完全退出 Antigravity 客户端（及任务管理器中残留的 python.exe）后重试。`);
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

for (const p of PLUGINS) {
  const src = resolve(__dirname, p.dir);
  const dest = join(targetRoot, p.dir);

  if (!existsSync(join(src, 'plugin.json'))) {
    console.error(`❌ 未找到插件源码: ${src}`);
    process.exitCode = 1;
    continue;
  }

  if (entryExists(dest)) {
    try {
      safeRemoveEntry(dest);
    } catch (err) {
      if (err && (err.code === 'EBUSY' || err.code === 'EPERM')) {
        console.error(`❌ 更新/覆盖失败 (${p.dir}): 旧目录正在被占用 (${err.code})。请先完全退出 Antigravity 客户端（及任务管理器中残留的 python.exe）后重试。`);
        process.exitCode = 1;
        continue;
      }
      throw err;
    }
  }

  let installedMode = '';
  if (useSymlink) {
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
let hasPy = hasPython3();
console.log(`${hasGit ? '✅' : '⚠️ '} Git: ${hasGit ? '已就绪' : '未检测到 git，请先安装 Git 并加入 PATH'}`);
if (hasPy) {
  console.log('✅ Python 3: 已就绪（终端插件可用）');
} else {
  console.log('⚠️  Python 3: 未检测到');
  console.log('   用途说明：仅「ghostty-terminal 侧边栏内嵌终端」需要用 Python 3 调用系统 ConPTY/PTY 桥接默认终端；');
  console.log('             「git-branches 分支/Worktree 管理」与 Antigravity 自带底部终端均不依赖 Python。');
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
    console.log('ℹ️  已跳过安装 Python 3（不影响 git-branches 使用，后续需要内嵌终端时再安装即可）。');
  }
}

const relaunched = winRestartExe ? relaunchWinAntigravity(winRestartExe) : false;
if (relaunched) {
  console.log('\n🎉 安装完成！已为你自动重启 Antigravity 客户端，在右侧面板即可使用。');
} else {
  console.log('\n🎉 安装完成！请重启 Antigravity 客户端（或在「自定义/插件」设置中启用）即可在右侧面板使用。');
}
