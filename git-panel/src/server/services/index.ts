import { execFile, spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import tls from 'node:tls';
import type {
  DevScriptItem,
  DevScriptsResult,
  DevServiceItem,
  DevServiceLogsResult,
  DevServicePort,
  DevServiceSource,
  DevServicesResult,
} from '../../shared/types.js';
import { buildExtraPath, buildWinWorktreeTerminalEnv, samePath, uriToPath } from '../platform/runtime.js';
import { callAntigravityLs } from '../worktree/session.js';

interface ProcEntry {
  pid: number;
  ppid: number;
  pgid: number;
  rssKb: number;
  etime: string;
  tty: string;
  command: string;
}

interface TrajectoryEntry {
  id: string;
  title: string;
  workspaces: string[];
  lastModifiedMs: number;
}

interface GhosttySessionRecord {
  id: string;
  seq?: number;
  title?: string;
  cwd: string;
  conversationId?: string;
  bridgePid?: number;
  urls: string[];
}

const GHOSTTY_REGISTRY_FILE = join(homedir(), '.gemini', 'ghostty-terminal-sessions.json');
const PANEL_SERVICES_DIR = join(homedir(), '.gemini', 'git-panel-services');
const PANEL_REGISTRY_FILE = join(PANEL_SERVICES_DIR, 'registry.json');
const HOST_WATCHDOG_SCRIPT_FILE = join(PANEL_SERVICES_DIR, 'host-watchdog.cjs');
const MAX_INCREMENTAL_LOG_READ_BYTES = 128 * 1024;
const tlsProbeCache = new Map<string, { ts: number; https: boolean; certHost?: string }>();
const devConfigCache = new Map<string, { ts: number; host?: string; https?: boolean; basePort?: number }>();

const SOURCE_LABELS: Record<DevServiceSource, string> = {
  ghostty: '悬浮终端',
  panel: '工作台',
  agent: 'Agent 后台',
  external: '外部终端',
};

interface PersistedManagedService {
  rootPid: number;
  hostPid?: number;
  cwd: string;
  runCwd: string;
  script: string;
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  command: string;
  startedAt: number;
  logFile: string;
  urls?: string[];
  exited?: boolean;
  exitCode?: number | null;
  exitedAt?: number;
}

interface ManagedServiceRecord {
  rootPid: number;
  hostPid: number;
  cwd: string;
  runCwd: string;
  script: string;
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  command: string;
  startedAt: number;
  logFile: string;
  logReadOffset: number;
  urls: string[];
  logs: string[];
  partialLine: string;
  exited: boolean;
  exitCode: number | null;
  exitedAt?: number;
  proc?: ChildProcess;
}

const managedServices = new Map<number, ManagedServiceRecord>();
let registryHydrated = false;
let cachedHostPid: number | null = null;
let hostPidPromise: Promise<number> | null = null;

function ensurePanelServicesDir(): void {
  try {
    mkdirSync(PANEL_SERVICES_DIR, { recursive: true });
  } catch {}
}

function safeUnlinkFile(filePath: string): void {
  if (!filePath) return;
  try {
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {}
}

function persistManagedServicesRegistry(): void {
  try {
    ensurePanelServicesDir();
    const list: PersistedManagedService[] = [];
    for (const rec of managedServices.values()) {
      list.push({
        rootPid: rec.rootPid,
        hostPid: rec.hostPid || undefined,
        cwd: rec.cwd,
        runCwd: rec.runCwd,
        script: rec.script,
        packageManager: rec.packageManager,
        command: rec.command,
        startedAt: rec.startedAt,
        logFile: rec.logFile,
        urls: rec.urls,
        exited: rec.exited,
        exitCode: rec.exitCode,
        exitedAt: rec.exitedAt,
      });
    }
    writeFileSync(PANEL_REGISTRY_FILE, JSON.stringify({ updatedAt: Date.now(), services: list }, null, 2), 'utf-8');
  } catch {}
}

/**
 * 向上追溯当前 sidecar 的宿主 Antigravity 主进程 PID（macOS / Linux / Windows 通用）：
 * - 优先定位最顶层 Antigravity 主进程（区别于插件 sidecar 重载/重开）；
 * - 找不到时退回 language_server，再退回 process.ppid。
 */
async function resolveAntigravityHostPid(): Promise<number> {
  if (cachedHostPid !== null && cachedHostPid > 1 && isPidAlive(cachedHostPid)) {
    return cachedHostPid;
  }
  if (hostPidPromise) return hostPidPromise;

  hostPidPromise = (async () => {
    try {
      const parentMap = new Map<number, { ppid: number; cmd: string }>();
      if (process.platform === 'win32') {
        const ps = '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);'
          + 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress';
        const out = await execOut('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 4000);
        if (out.trim()) {
          const parsed = JSON.parse(out.trim());
          const rows: any[] = Array.isArray(parsed) ? parsed : [parsed];
          for (const r of rows) {
            const pid = Number(r?.ProcessId) || 0;
            const ppid = Number(r?.ParentProcessId) || 0;
            const cmd = String(r?.CommandLine || r?.Name || '').trim();
            if (pid > 0) parentMap.set(pid, { ppid, cmd });
          }
        }
      } else {
        const out = await execOut('ps', ['-axo', 'pid=,ppid=,command='], 3000);
        for (const line of out.split(/\r?\n/)) {
          const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
          if (!m) continue;
          const pid = Number(m[1]) || 0;
          const ppid = Number(m[2]) || 0;
          if (pid > 0) parentMap.set(pid, { ppid, cmd: (m[3] || '').trim() });
        }
      }

      let cur = process.ppid;
      let guard = 0;
      let topAntigravityPid = 0;
      let lsPid = 0;
      while (cur && cur > 1 && guard++ < 16) {
        const info = parentMap.get(cur);
        if (!info) break;
        const cmd = info.cmd;
        const isMainHost = process.platform === 'win32'
          ? /Antigravity\.exe/i.test(cmd) && !/--type=/i.test(cmd)
          : /Antigravity\.app\/Contents\/MacOS\/Antigravity(?:\s|$)/i.test(cmd)
            || (/Antigravity/i.test(cmd) && !/Helper|language_server|sidecar/i.test(cmd));
        if (isMainHost) {
          topAntigravityPid = cur;
        } else if (/language_server/i.test(cmd) && !lsPid) {
          lsPid = cur;
        }
        if (info.ppid === cur || info.ppid <= 1) break;
        cur = info.ppid;
      }

      const resolved = topAntigravityPid || lsPid || (process.ppid > 1 ? process.ppid : 0);
      if (resolved > 1) cachedHostPid = resolved;
      return resolved;
    } catch {
      const fallback = process.ppid > 1 ? process.ppid : 0;
      if (fallback > 1) cachedHostPid = fallback;
      return fallback;
    } finally {
      hostPidPromise = null;
    }
  })();

  return hostPidPromise;
}

const HOST_WATCHDOG_SOURCE = `'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const hostPid = Number(process.argv[2]) || 0;
const registryFile = String(process.argv[3] || '');
const pidFile = String(process.argv[4] || '');

if (hostPid <= 1 || !registryFile) process.exit(0);

function isAlive(pid) {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function readRegistry() {
  try {
    if (!fs.existsSync(registryFile)) return [];
    const raw = JSON.parse(fs.readFileSync(registryFile, 'utf-8'));
    return Array.isArray(raw && raw.services) ? raw.services : [];
  } catch {
    return [];
  }
}

function cleanupPidFile() {
  if (!pidFile) return;
  try {
    if (fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf-8').trim()) === process.pid) {
      fs.unlinkSync(pidFile);
    }
  } catch {}
}

function sleepSync(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(80, end - Date.now())); } catch {}
  }
}

function terminateTree(rootPid) {
  if (!isAlive(rootPid)) return;
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/T', '/PID', String(rootPid)], { windowsHide: true, timeout: 3000 }); } catch {}
    sleepSync(800);
    if (isAlive(rootPid)) {
      try { spawnSync('taskkill', ['/F', '/T', '/PID', String(rootPid)], { windowsHide: true, timeout: 3500 }); } catch {}
    }
    return;
  }
  const sendSig = (sig) => {
    try { process.kill(-rootPid, sig); } catch {}
    try { process.kill(rootPid, sig); } catch {}
  };
  sendSig('SIGTERM');
  const deadline = Date.now() + 1200;
  while (Date.now() < deadline && isAlive(rootPid)) {
    sleepSync(80);
  }
  if (isAlive(rootPid)) {
    sendSig('SIGKILL');
  }
}

function shutdownHostServices() {
  const list = readRegistry();
  const now = Date.now();
  let changed = false;
  for (const item of list) {
    if (!item || item.exited) continue;
    if (Number(item.hostPid) !== hostPid) continue;
    const pid = Number(item.rootPid) || 0;
    if (pid > 1 && isAlive(pid)) {
      terminateTree(pid);
    }
    item.exited = true;
    item.exitedAt = now;
    changed = true;
    if (item.logFile) {
      try { if (fs.existsSync(item.logFile)) fs.unlinkSync(item.logFile); } catch {}
    }
  }
  if (changed) {
    try {
      fs.writeFileSync(registryFile, JSON.stringify({ updatedAt: now, services: list }, null, 2), 'utf-8');
    } catch {}
  }
  cleanupPidFile();
  process.exit(0);
}

try {
  if (pidFile) fs.writeFileSync(pidFile, String(process.pid), 'utf-8');
} catch {}

let idleTicks = 0;
const timer = setInterval(() => {
  if (!isAlive(hostPid)) {
    clearInterval(timer);
    shutdownHostServices();
    return;
  }
  const list = readRegistry();
  const hasActive = list.some(
    (s) => s && !s.exited && Number(s.hostPid) === hostPid && isAlive(Number(s.rootPid) || 0),
  );
  if (!hasActive) {
    idleTicks += 1;
    if (idleTicks >= 3) {
      clearInterval(timer);
      cleanupPidFile();
      process.exit(0);
    }
  } else {
    idleTicks = 0;
  }
}, 2000);
`;

function ensureHostWatchdog(hostPid: number): void {
  if (!hostPid || hostPid <= 1) return;
  try {
    ensurePanelServicesDir();
    const pidFile = join(PANEL_SERVICES_DIR, `watchdog-${hostPid}.pid`);
    if (existsSync(pidFile)) {
      const existingPid = Number(readFileSync(pidFile, 'utf-8').trim()) || 0;
      if (existingPid > 1 && isPidAlive(existingPid)) {
        return;
      }
    }
    writeFileSync(HOST_WATCHDOG_SCRIPT_FILE, HOST_WATCHDOG_SOURCE, 'utf-8');
    const wd = spawn(
      process.execPath,
      [HOST_WATCHDOG_SCRIPT_FILE, String(hostPid), PANEL_REGISTRY_FILE, pidFile],
      {
        cwd: PANEL_SERVICES_DIR,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      },
    );
    wd.unref();
  } catch {}
}

function syncManagedServiceLogFromFile(rec: ManagedServiceRecord): void {
  if (!rec.logFile) return;
  let fd: number | null = null;
  try {
    if (!existsSync(rec.logFile)) return;
    const st = statSync(rec.logFile);
    if (!st.isFile()) return;
    const size = st.size;
    if (size < rec.logReadOffset) {
      rec.logReadOffset = 0;
    }
    if (size <= rec.logReadOffset) return;

    let startOffset = rec.logReadOffset;
    if (size - startOffset > MAX_INCREMENTAL_LOG_READ_BYTES) {
      startOffset = size - MAX_INCREMENTAL_LOG_READ_BYTES;
      rec.partialLine = '';
    }
    const bytesToRead = size - startOffset;
    const buf = Buffer.allocUnsafe(bytesToRead);
    fd = openSync(rec.logFile, 'r');
    let totalRead = 0;
    while (totalRead < bytesToRead) {
      const n = readSync(fd, buf, totalRead, bytesToRead - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    rec.logReadOffset = startOffset + totalRead;
    if (totalRead > 0) {
      appendManagedLogChunk(rec, buf.subarray(0, totalRead));
    }
  } catch {
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

function isTrackedManagedPid(pid: number): boolean {
  const rec = managedServices.get(pid);
  return Boolean(rec && !rec.exited);
}

function hydrateManagedServicesFromDisk(): void {
  if (registryHydrated) return;
  registryHydrated = true;
  const nowMs = Date.now();
  const activeLogFiles = new Set<string>();
  let changed = false;

  try {
    if (existsSync(PANEL_REGISTRY_FILE)) {
      const raw = JSON.parse(readFileSync(PANEL_REGISTRY_FILE, 'utf-8'));
      const list: PersistedManagedService[] = Array.isArray(raw?.services) ? raw.services : [];
      for (const item of list) {
        if (!item || !Number.isInteger(item.rootPid) || item.rootPid <= 1) continue;
        const alive = !item.exited && isPidAlive(item.rootPid);
        const exitedAt = alive ? undefined : (item.exitedAt || nowMs);
        if (!alive && exitedAt && nowMs - exitedAt > 300000) {
          safeUnlinkFile(item.logFile);
          changed = true;
          continue;
        }
        const rec: ManagedServiceRecord = {
          rootPid: item.rootPid,
          hostPid: Number(item.hostPid) || 0,
          cwd: String(item.cwd || ''),
          runCwd: String(item.runCwd || item.cwd || ''),
          script: String(item.script || ''),
          packageManager: item.packageManager || 'npm',
          command: String(item.command || ''),
          startedAt: Number(item.startedAt) || nowMs,
          logFile: String(item.logFile || ''),
          logReadOffset: 0,
          urls: Array.isArray(item.urls) ? [...item.urls] : [],
          logs: [],
          partialLine: '',
          exited: !alive,
          exitCode: alive ? null : (item.exitCode ?? null),
          exitedAt,
        };
        if (rec.logFile) activeLogFiles.add(normalizeForMatch(rec.logFile));
        syncManagedServiceLogFromFile(rec);
        managedServices.set(rec.rootPid, rec);
        if (alive && rec.hostPid > 1 && isPidAlive(rec.hostPid)) {
          ensureHostWatchdog(rec.hostPid);
        }
        if (!alive && !item.exited) changed = true;
      }
    }
  } catch {}

  // Sweep orphaned log files older than 24h so ~/.gemini/git-panel-services stays clean
  try {
    if (existsSync(PANEL_SERVICES_DIR)) {
      for (const name of readdirSync(PANEL_SERVICES_DIR)) {
        if (!name.endsWith('.log')) continue;
        const full = join(PANEL_SERVICES_DIR, name);
        if (activeLogFiles.has(normalizeForMatch(full))) continue;
        try {
          const st = statSync(full);
          if (nowMs - st.mtimeMs > 24 * 60 * 60 * 1000) {
            unlinkSync(full);
          }
        } catch {}
      }
    }
  } catch {}

  if (changed) {
    persistManagedServicesRegistry();
  }
}
const ANSI_RE = /\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g;
const SERVICE_URL_RE = /https?:\/\/(?:[a-zA-Z0-9.-]+|\[[^\]]+\]):\d{2,5}(?:\/[^\s"'`<>()[\]{}]*)?/gi;
const DEV_SCRIPT_NAME_RE = /^(?:dev|serve|start|preview|watch)(?:$|:|-)/i;

const SHELL_BIN_RE = /(?:^|[/\\])(?:-)?(?:zsh|bash|sh|fish|csh|tcsh|ksh|dash|pwsh|powershell|cmd)(?:\.exe)?(?:\s|$)/i;

const EXCLUDE_SELF_RE = new RegExp(
  [
    '/System/',
    '/usr/libexec/',
    '^[A-Za-z]:[/\\\\]Windows[/\\\\]System32[/\\\\]',
    'Antigravity(?:\\s+Helper|\\s+IDE|\\s+Code)?(?:\\.app|\\.exe)',
    'Visual Studio Code\\.app',
    'Microsoft VS Code[/\\\\]Code\\.exe',
    'Cursor(?:\\.app|\\.exe)',
    'Windsurf(?:\\.app|\\.exe)',
    'Trae(?:\\.app|\\.exe)',
    'WeWorkMac',
    'WXWork(?:\\.exe)?',
    '企业微信',
    '\\.lingma',
    'Lingma(?:\\.app|\\.exe)',
    'PopClip',
    'ControlCenter',
    'rapportd',
    'cc-switch',
    'agent-server',
    'language_server',
    'sidecar_sdk',
    'ghostty_terminal[/\\\\]main\\.mjs',
    'git_panel[/\\\\]main\\.mjs',
    'ai_gateway_bridge',
    'obsidian-prism',
    'agy-code-highlight',
    'agy-fast[/\\\\]',
    'agy-tune[/\\\\]',
    'better-view[/\\\\]mcp',
    'gemini-local-master-hub',
    'chrome-devtools-plugin',
    'cua-driver',
    'mcp-server',
    'mcp_server',
    '\\.gemini[/\\\\]config[/\\\\]plugins[/\\\\]',
    'Raycast\\.app',
    'OrbStack',
    'com\\.docker',
    'dockerd',
    'clash',
    'mihomo',
    'sing-box',
    'tailscaled',
    'postgres',
    'mysqld',
    'redis-server',
    'mongod',
  ].join('|'),
  'i',
);

// 祖先链路排除：排除第三方软件内置 node、MCP、Sidecar，但不误伤 Agent run_command 在 language_server 下启动的真实项目服务
const EXCLUDE_ANCESTOR_RE = new RegExp(
  [
    'WeWorkMac',
    'WXWork(?:\\.exe)?',
    '企业微信',
    '\\.lingma',
    'Lingma(?:\\.app|\\.exe)',
    'PopClip',
    'cc-switch',
    'sidecar_sdk',
    'ghostty_terminal[/\\\\]main\\.mjs',
    'git_panel[/\\\\]main\\.mjs',
    'ai_gateway_bridge',
    'obsidian-prism',
    'agy-fast[/\\\\]',
    'agy-tune[/\\\\]',
    'better-view[/\\\\]mcp',
    'gemini-local-master-hub',
    'chrome-devtools-plugin',
    'cua-driver',
    'mcp-server',
    'mcp_server',
    '\\.gemini[/\\\\]config[/\\\\]plugins[/\\\\]',
    'Raycast\\.app',
    'OrbStack',
    'com\\.docker',
  ].join('|'),
  'i',
);

// 兼容原名称用于单进程判断
const EXCLUDE_CMD_RE = EXCLUDE_SELF_RE;

const DEV_RUNTIME_RE = new RegExp(
  '(?:^|[/\\\\\\s])(?:'
  + [
    'node',
    'npm',
    'npx',
    'pnpm',
    'yarn',
    'bun',
    'deno',
    'tsx',
    'ts-node',
    'nodemon',
    'vite',
    'vue-cli-service',
    'webpack',
    'webpack-dev-server',
    'next',
    'nuxt',
    'umi',
    'rsbuild',
    'rspack',
    'esbuild',
    'parcel',
    'astro',
    'storybook',
    'http-server',
    'live-server',
    'react-scripts',
    'ng',
    'python',
    'python3',
    'uvicorn',
    'gunicorn',
    'flask',
    'django',
    'fastapi',
    'streamlit',
    'gradio',
    'java',
    'mvn',
    'gradle',
    'go',
    'air',
    'cargo',
    'php',
    'ruby',
    'rails',
    'dotnet',
    'mix',
    'tauri',
  ].join('|')
  + ')(?:\\.exe|\\.cmd)?(?:\\s|$)',
  'i',
);

const TRIVIAL_SHELL_CHILD_RE = /(?:^|[/\\])(?:starship|git|gitstatusd|zoxide|fzf|ps|lsof|sleep|cat|head|tail|grep|awk|sed|wc|tr|cut|sort|uniq|env|which|dirname|basename|tput|stty|locale|pbcopy|pbpaste|conhost|openconsole)(?:\.exe)?(?:\s|$)/i;

let trajectoryCache: { ts: number; items: TrajectoryEntry[] } = { ts: 0, items: [] };

function execOut(cmd: string, args: string[], timeout = 4000): Promise<string> {
  return new Promise((resolveOut) => {
    execFile(
      cmd,
      args,
      { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err && !stdout) return resolveOut('');
        resolveOut(String(stdout || ''));
      },
    );
  });
}

function normalizeForMatch(p: string): string {
  const cleaned = uriToPath(String(p || '').trim());
  if (!cleaned) return '';
  try {
    const abs = resolve(cleaned).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? abs.toLowerCase() : abs;
  } catch {
    return cleaned.replace(/\\/g, '/').replace(/\/+$/, '');
  }
}

function isSubOrSamePath(childPath: string, parentPath: string): boolean {
  const c = normalizeForMatch(childPath);
  const p = normalizeForMatch(parentPath);
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}/`);
}

function isSafeServiceCwd(cwd: string): boolean {
  if (!cwd) return true;
  const norm = normalizeForMatch(cwd);
  if (!norm || norm === '/' || /^[a-z]:$/i.test(norm)) return false;
  if (/^\/(?:System|Library|Applications|usr|bin|sbin|private\/var)/i.test(norm)) return false;
  if (/^[a-z]:\/(?:windows|program files(?:\s*\(x86\))?|programdata)(?:\/|$)/i.test(norm)) return false;
  if (/\/\.gemini\/config\/plugins(?:\/|$)/i.test(norm)) return false;
  if (/\/\.gemini\/antigravity\/(?!scratch(?:\/|$))/i.test(norm)) return false;
  return true;
}

function formatEtime(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  // ps etime formats: MM:SS, HH:MM:SS, DD-HH:MM:SS
  const dayMatch = s.match(/^(\d+)-(\d+):(\d+):(\d+)$/);
  if (dayMatch) {
    return `${Number(dayMatch[1])}d ${Number(dayMatch[2])}h`;
  }
  const hmsMatch = s.match(/^(\d+):(\d+):(\d+)$/);
  if (hmsMatch) {
    const h = Number(hmsMatch[1]);
    const m = Number(hmsMatch[2]);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }
  const msMatch = s.match(/^(\d+):(\d+)$/);
  if (msMatch) {
    const m = Number(msMatch[1]);
    const sec = Number(msMatch[2]);
    return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
  }
  return s;
}

function formatSecondsUptime(secTotal: number): string {
  const s = Math.max(0, Math.floor(secTotal));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

function shortenCommand(rawCmd: string): string {
  let cmd = String(rawCmd || '').trim().replace(/\s+/g, ' ');
  if (!cmd) return '';
  // "C:\Program Files\nodejs\node.exe" "...\node_modules\.bin\vite" -> vite ...
  cmd = cmd.replace(/^"?(?:[^"]*[/\\])?node(?:\.exe)?"?\s+["']?[^"']*[/\\]node_modules[/\\]\.bin[/\\]([^\s"']+)["']?/i, '$1');
  // "C:\...\node.exe" script.js -> node script.js
  cmd = cmd.replace(/^"?(?:[^"]*[/\\])?(node|python3?|npm|pnpm|yarn|bun|deno|java|go|cargo|php|ruby)(?:\.exe|\.cmd)?"?(?=\s|$)/i, '$1');
  // Strip long absolute script directory when redundant
  cmd = cmd.replace(/((?:^|\s))(?:\/[^\s/]+){3,}\/([^\s/]+)/g, (m, pre, base) => {
    if (base === 'node_modules' || /^\./.test(base)) return m;
    return `${pre}${base}`;
  });
  return cmd.length > 110 ? `${cmd.slice(0, 108)}…` : cmd;
}

function parsePtyBridgeCwd(cmd: string): string {
  const m = String(cmd || '').match(/pty_bridge\.py["']?\s+(.+?)\s+["']?\d+["']?\s+["']?\d+["']?\s*$/i);
  if (!m || !m[1]) return '';
  return m[1].trim().replace(/^["']|["']$/g, '');
}

function extractCwdFromCommand(cmd: string): string {
  const nm = String(cmd || '').match(/["']?((?:\/|[A-Za-z]:[/\\])[^\n"']+?)[/\\]node_modules[/\\]/);
  if (nm && nm[1]) {
    const candidate = nm[1].trim().replace(/^["']|["']$/g, '');
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

function parseListenHostPort(rawName: string): DevServicePort | null {
  // Examples: *:8446, 127.0.0.1:5173, [::1]:3000, [::]:8080, 192.168.1.5:8446
  const cleaned = String(rawName || '').trim().replace(/\s+\(LISTEN\)$/i, '');
  const m = cleaned.match(/^(.*):(\d+)$/);
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return null;
  const rawHost = m[1].replace(/^\[|\]$/g, '');
  const host = !rawHost || rawHost === '*' || rawHost === '0.0.0.0' || rawHost === '::' || rawHost === '::1'
    ? 'localhost'
    : rawHost;
  return {
    port,
    host,
    url: `http://${host}:${port}/`,
  };
}

function dedupePorts(list: DevServicePort[]): DevServicePort[] {
  const byKey = new Map<string, DevServicePort>();
  const byPort = new Map<number, DevServicePort[]>();
  for (const item of list) {
    const k = `${item.url.toLowerCase()}`;
    if (byKey.has(k)) continue;
    byKey.set(k, item);
    const arr = byPort.get(item.port);
    if (arr) arr.push(item);
    else byPort.set(item.port, [item]);
  }
  const merged: DevServicePort[] = [];
  for (const entries of byPort.values()) {
    const custom = entries.filter((e) => !/^(?:localhost|127\.0\.0\.1)$/i.test(e.host));
    const chosen = custom.length ? custom : [entries[0]];
    merged.push(...chosen);
  }
  return merged.sort((a, b) => a.port - b.port);
}

function readGhosttySessionsRegistry(): GhosttySessionRecord[] {
  try {
    if (!existsSync(GHOSTTY_REGISTRY_FILE)) return [];
    const raw = JSON.parse(readFileSync(GHOSTTY_REGISTRY_FILE, 'utf-8'));
    if (!raw || !Array.isArray(raw.sessions)) return [];
    return raw.sessions.filter((s: any) => s && typeof s === 'object');
  } catch {
    return [];
  }
}

function parseUrlToServicePort(rawUrl: string): DevServicePort | null {
  try {
    const u = new URL(rawUrl);
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    if (!Number.isFinite(port) || port <= 0) return null;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const normalized = u.origin + (u.pathname === '/' ? '/' : u.pathname);
    return { port, host, url: normalized };
  } catch {
    return null;
  }
}

function isGenericLocalHost(domain: string): boolean {
  const clean = String(domain || '').replace(/^\[|\]$/g, '');
  return !clean
    || clean.includes(':')
    || /^(?:localhost(?:\.localdomain)?|127\.0\.0\.1|0\.0\.0\.0)$/i.test(clean)
    || /\.(?:localdomain|lvh\.me)$/i.test(clean)
    || /^lvh\.me$/i.test(clean);
}

function extractCertDomain(cert: any): string {
  if (!cert) return '';
  const alt = String(cert.subjectaltname || '');
  const dnsMatches = alt.match(/DNS:([^,\s]+)/gi) || [];
  for (const m of dnsMatches) {
    const domain = m.replace(/^DNS:/i, '').trim();
    if (domain && !domain.includes('*') && !isGenericLocalHost(domain)) {
      return domain;
    }
  }
  const cn = String(cert.subject?.CN || '').trim();
  if (cn && !cn.includes('*') && cn.includes('.') && !isGenericLocalHost(cn)) {
    return cn;
  }
  return '';
}

function probePortTls(pid: number, port: number): Promise<{ https: boolean; certHost?: string }> {
  const key = `${pid}:${port}`;
  const now = Date.now();
  const cached = tlsProbeCache.get(key);
  if (cached && now - cached.ts < 60000) {
    return Promise.resolve({ https: cached.https, certHost: cached.certHost });
  }
  return new Promise((resolveProbe) => {
    let settled = false;
    const finish = (https: boolean, certHost = '') => {
      if (settled) return;
      settled = true;
      tlsProbeCache.set(key, { ts: Date.now(), https, certHost: certHost || undefined });
      if (tlsProbeCache.size > 128) {
        const firstKey = tlsProbeCache.keys().next().value;
        if (firstKey) tlsProbeCache.delete(firstKey);
      }
      resolveProbe({ https, certHost: certHost || undefined });
    };
    const sock = tls.connect({
      host: '127.0.0.1',
      port,
      rejectUnauthorized: false,
      timeout: 120,
    });
    sock.once('secureConnect', () => {
      let certHost = '';
      try {
        certHost = extractCertDomain(sock.getPeerCertificate());
      } catch {}
      sock.destroy();
      finish(true, certHost);
    });
    sock.once('timeout', () => {
      sock.destroy();
      finish(false);
    });
    sock.once('error', () => {
      sock.destroy();
      finish(false);
    });
  });
}

async function fetchRecentTrajectories(): Promise<TrajectoryEntry[]> {
  const now = Date.now();
  if (trajectoryCache.ts && now - trajectoryCache.ts < 6000) {
    return trajectoryCache.items;
  }
  try {
    const res = await callAntigravityLs('exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories', {});
    const summaries = res?.trajectorySummaries || {};
    const items: TrajectoryEntry[] = [];
    for (const [id, info] of Object.entries<any>(summaries)) {
      const wsList = Array.isArray(info?.workspaces)
        ? info.workspaces
          .map((w: any) => uriToPath(w?.workspaceFolderAbsoluteUri || w?.uri || ''))
          .filter(Boolean)
        : [];
      const lm = info?.lastModifiedTime ? Date.parse(String(info.lastModifiedTime)) : 0;
      items.push({
        id,
        title: String(info?.summary || info?.title || '').trim() || `会话 ${id.slice(0, 8)}`,
        workspaces: wsList,
        lastModifiedMs: Number.isFinite(lm) ? lm : 0,
      });
    }
    items.sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
    trajectoryCache = { ts: now, items };
    return items;
  } catch {
    return trajectoryCache.items;
  }
}

function matchConversationForCwd(cwd: string, trajectories: TrajectoryEntry[]): { conversationId?: string; conversationTitle?: string } {
  if (!cwd || !trajectories.length) return {};
  // 1. Exact workspace match (most recently modified wins)
  for (const t of trajectories) {
    if (t.workspaces.some((w) => samePath(w, cwd))) {
      return { conversationId: t.id, conversationTitle: t.title };
    }
  }
  // 2. Service runs inside a subdirectory of a conversation workspace (closest ancestor, then recency)
  let best: { entry: TrajectoryEntry; len: number } | null = null;
  for (const t of trajectories) {
    for (const w of t.workspaces) {
      if (isSubOrSamePath(cwd, w)) {
        const len = normalizeForMatch(w).length;
        if (!best || len > best.len) {
          best = { entry: t, len };
        }
      }
    }
  }
  if (best) {
    return { conversationId: best.entry.id, conversationTitle: best.entry.title };
  }
  return {};
}

function isExcludedByChain(pid: number, procMap: Map<number, ProcEntry>): boolean {
  const self = procMap.get(pid);
  if (!self) return true;
  if (EXCLUDE_SELF_RE.test(self.command)) return true;
  if (isTrackedManagedPid(pid)) return false;
  let cur: number | undefined = self.ppid;
  let guard = 0;
  while (cur && cur > 1 && guard++ < 16) {
    const p = procMap.get(cur);
    if (!p) break;
    if (/pty_bridge\.py/i.test(p.command)) return false;
    if (isTrackedManagedPid(cur)) return false;
    if (EXCLUDE_ANCESTOR_RE.test(p.command)) return true;
    if (p.ppid === cur) break;
    cur = p.ppid;
  }
  return false;
}

function detectSourceByAncestors(pid: number, procMap: Map<number, ProcEntry>): { source: DevServiceSource; ptyBridgeCmd?: string } {
  let cur: number | undefined = pid;
  let guard = 0;
  while (cur && cur > 1 && guard++ < 16) {
    const p = procMap.get(cur);
    if (!p) break;
    if (/pty_bridge\.py/i.test(p.command)) {
      return { source: 'ghostty', ptyBridgeCmd: p.command };
    }
    if (/language_server|Antigravity/i.test(p.command)) {
      return { source: 'agent' };
    }
    if (p.ppid === cur) break;
    cur = p.ppid;
  }
  return { source: 'external' };
}

function collectSubtreePids(rootPid: number, childrenMap: Map<number, number[]>, pgidFilter?: number, procMap?: Map<number, ProcEntry>): number[] {
  const visited = new Set<number>([rootPid]);
  const queue = [rootPid];
  let idx = 0;
  while (idx < queue.length) {
    const cur = queue[idx++];
    for (const c of childrenMap.get(cur) || []) {
      if (!visited.has(c)) {
        visited.add(c);
        queue.push(c);
      }
    }
  }
  if (pgidFilter && pgidFilter > 1 && procMap) {
    for (const [pid, p] of procMap) {
      if (p.pgid === pgidFilter && !visited.has(pid) && !SHELL_BIN_RE.test(p.command)) {
        visited.add(pid);
      }
    }
  }
  return Array.from(visited);
}

async function resolveUnixCwds(pids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  const unique = Array.from(new Set(pids.filter((n) => n > 1)));
  if (!unique.length) return map;

  if (process.platform === 'linux') {
    for (const pid of unique) {
      try {
        map.set(pid, readlinkSync(`/proc/${pid}/cwd`));
      } catch {}
    }
    return map;
  }

  const out = await execOut('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', unique.join(',')], 3500);
  let curPid = 0;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('p')) {
      curPid = Number(line.slice(1)) || 0;
    } else if (line.startsWith('n') && curPid > 0) {
      const dir = line.slice(1).trim();
      if (dir && dir.startsWith('/')) {
        map.set(curPid, dir);
      }
    }
  }
  return map;
}

function parseEnvFile(filePath: string, out: Record<string, string>): void {
  try {
    if (!existsSync(filePath)) return;
    const text = readFileSync(filePath, 'utf-8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      } else {
        const hashIdx = val.indexOf(' #');
        if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
      }
      out[key] = val;
    }
  } catch {}
}

function extractBalancedBlock(text: string, openBraceIdx: number): string {
  if (openBraceIdx < 0 || text[openBraceIdx] !== '{') return '';
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(openBraceIdx, i + 1);
    }
  }
  return '';
}

function resolveTemplateExpr(raw: string, envMap: Record<string, string>): string {
  return String(raw || '')
    .trim()
    .replace(/\$\{\s*process\.env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (_, k) => envMap[k] || process.env[k] || '')
    .trim();
}

function parseServerBlockFields(block: string, envMap: Record<string, string>): { host?: string; https?: boolean; basePort?: number } {
  const res: { host?: string; https?: boolean; basePort?: number } = {};
  const hostMatch = block.match(/\bhost\s*:\s*(?:`([^`]+)`|'([^']+)'|"([^"]+)")/);
  if (hostMatch) {
    const rawHost = hostMatch[1] ?? hostMatch[2] ?? hostMatch[3] ?? '';
    const resolved = resolveTemplateExpr(rawHost, envMap);
    if (resolved && !resolved.includes('$') && !isGenericLocalHost(resolved)) {
      res.host = resolved;
    }
  }
  const httpsMatch = block.match(/\bhttps\s*:\s*(true|false|\{)/);
  if (httpsMatch) {
    res.https = httpsMatch[1] !== 'false';
  }
  const portMatch = block.match(/\bport\s*:\s*(\d{2,5})\b/);
  if (portMatch) {
    const p = Number(portMatch[1]);
    if (Number.isFinite(p) && p > 0 && p <= 65535) res.basePort = p;
  }
  return res;
}

function resolveRelativeJsFile(baseDir: string, spec: string): string {
  const raw = resolve(baseDir, spec);
  const candidates = [raw, `${raw}.js`, `${raw}.cjs`, `${raw}.mjs`, `${raw}.ts`, join(raw, 'index.js'), join(raw, 'index.ts')];
  for (const c of candidates) {
    try {
      if (existsSync(c) && !c.endsWith('/') && !c.endsWith('\\')) return c;
    } catch {}
  }
  return '';
}

function inferDevServerConfig(cwd: string, treeCommands: string[]): { host?: string; https?: boolean; basePort?: number } {
  const joinedCmd = treeCommands.join(' ');
  // 1. Direct CLI flags (--host / -H / --https)
  const cliResult: { host?: string; https?: boolean; basePort?: number } = {};
  const cliHost = joinedCmd.match(/(?:--host|-H)(?:=|\s+)([A-Za-z0-9.-]+)/);
  if (cliHost && cliHost[1] && !isGenericLocalHost(cliHost[1])) {
    cliResult.host = cliHost[1];
  }
  if (/(?:^|\s)--https(?:\s|$|=true)/i.test(joinedCmd)) {
    cliResult.https = true;
  }
  const cliPort = joinedCmd.match(/(?:--port|-p)(?:=|\s+)(\d{2,5})\b/);
  if (cliPort) {
    cliResult.basePort = Number(cliPort[1]);
  }
  if (cliResult.host) return cliResult;
  if (!cwd) return cliResult;

  // 2. Determine active mode from CLI (--mode <name>) or npm script (dev:<mode>)
  let mode = '';
  const modeArg = joinedCmd.match(/--mode(?:=|\s+)([A-Za-z0-9._-]+)/);
  if (modeArg && modeArg[1]) {
    mode = modeArg[1];
  } else {
    const npmScript = joinedCmd.match(/\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:dev|serve|start):([A-Za-z0-9._:-]+)/i);
    if (npmScript && npmScript[1]) mode = npmScript[1].replace(/:/g, '.');
  }

  const cacheKey = `${normalizeForMatch(cwd)}|${mode}`;
  const now = Date.now();
  const cached = devConfigCache.get(cacheKey);
  if (cached && now - cached.ts < 30000) {
    return {
      host: cliResult.host || cached.host,
      https: cliResult.https ?? cached.https,
      basePort: cliResult.basePort ?? cached.basePort,
    };
  }

  // 3. Load .env & .env.<mode>
  const envMap: Record<string, string> = {};
  parseEnvFile(join(cwd, '.env'), envMap);
  parseEnvFile(join(cwd, '.env.local'), envMap);
  if (mode) {
    parseEnvFile(join(cwd, `.env.${mode}`), envMap);
    parseEnvFile(join(cwd, `.env.${mode}.local`), envMap);
  }
  const envKeyCandidates = Array.from(new Set([
    envMap.VUE_APP_NODE_ENV,
    envMap.VITE_APP_ENV,
    envMap.APP_ENV,
    mode,
    mode === 'prod' ? 'production' : '',
    mode === 'production' ? 'prod' : '',
  ].filter(Boolean) as string[]));

  // 4. Inspect standard dev-server config files (pure static read, zero eval)
  const configFiles = [
    'vue.config.js',
    'vue.config.cjs',
    'vite.config.ts',
    'vite.config.js',
    'vite.config.mjs',
    'webpack.config.js',
    'rsbuild.config.ts',
    'rsbuild.config.js',
    'nuxt.config.ts',
    'nuxt.config.js',
  ];

  const textsToScan: string[] = [];
  for (const fname of configFiles) {
    const full = join(cwd, fname);
    if (!existsSync(full)) continue;
    try {
      const content = readFileSync(full, 'utf-8');
      textsToScan.push(content);
      // Follow one relative require/import specifically exporting devServer/server config
      const reqMatch = content.match(/(?:const|let|var)\s+\{[^}]*\b(?:devServer|server)\b[^}]*\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/)
        || content.match(/import\s+\{[^}]*\b(?:devServer|server)\b[^}]*\}\s+from\s+['"]([^'"]+)['"]/);
      if (reqMatch && reqMatch[1] && reqMatch[1].startsWith('.')) {
        const linked = resolveRelativeJsFile(cwd, reqMatch[1]);
        if (linked) {
          textsToScan.push(readFileSync(linked, 'utf-8'));
        }
      }
    } catch {}
  }

  let parsed: { host?: string; https?: boolean; basePort?: number } = {};
  for (const text of textsToScan) {
    // Look for `const devServer = { ... }` or `devServer: { ... }` or `server: { ... }`
    const blockRe = /\b(?:devServer|server)\s*(?:=|:)\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(text)) !== null) {
      const bracePos = m.index + m[0].length - 1;
      const outerBlock = extractBalancedBlock(text, bracePos);
      if (!outerBlock) continue;

      // Try mode-keyed sub-object first (e.g. 'pre': { host: ..., port: ..., https: ... })
      let matchedSub = false;
      for (const envKey of envKeyCandidates) {
        const escaped = envKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const subRe = new RegExp(`(?:['"]${escaped}['"]|\\b${escaped}\\b)\\s*:\\s*\\{`);
        const sm = subRe.exec(outerBlock);
        if (sm) {
          const subBlock = extractBalancedBlock(outerBlock, sm.index + sm[0].length - 1);
          if (subBlock) {
            const subFields = parseServerBlockFields(subBlock, envMap);
            if (subFields.host || subFields.https !== undefined || subFields.basePort) {
              parsed = { ...parsed, ...subFields };
              matchedSub = true;
              break;
            }
          }
        }
      }
      if (matchedSub && parsed.host) break;

      // Otherwise parse flat devServer/server block directly
      if (!matchedSub) {
        const flatFields = parseServerBlockFields(outerBlock, envMap);
        if (flatFields.host || flatFields.https !== undefined || flatFields.basePort) {
          parsed = { ...flatFields, ...parsed };
        }
      }
      if (parsed.host) break;
    }
    if (parsed.host) break;
  }

  devConfigCache.set(cacheKey, { ts: now, ...parsed });
  if (devConfigCache.size > 64) {
    const first = devConfigCache.keys().next().value;
    if (first) devConfigCache.delete(first);
  }
  return {
    host: cliResult.host || parsed.host,
    https: cliResult.https ?? parsed.https,
    basePort: cliResult.basePort ?? parsed.basePort,
  };
}

type ScannedService = Omit<DevServiceItem, 'conversationId' | 'conversationTitle' | 'isCurrentWorkspace'> & {
  bridgePid?: number;
  treeCommands?: string[];
};

async function scanUnixServices(): Promise<ScannedService[]> {
  const [psOut, lsofOut] = await Promise.all([
    execOut('ps', ['-axo', 'pid=,ppid=,pgid=,rss=,etime=,tty=,command='], 3500),
    execOut('lsof', ['-iTCP', '-sTCP:LISTEN', '-P', '-n', '-F', 'pn'], 3500),
  ]);

  const procMap = new Map<number, ProcEntry>();
  const childrenMap = new Map<number, number[]>();

  for (const line of psOut.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const pgid = Number(m[3]);
    const rssKb = Number(m[4]) || 0;
    const etime = m[5] || '';
    const tty = m[6] || '';
    const command = (m[7] || '').trim();
    if (!pid || !command) continue;
    procMap.set(pid, { pid, ppid, pgid, rssKb, etime, tty, command });
    if (pid !== ppid) {
      const list = childrenMap.get(ppid);
      if (list) list.push(pid);
      else childrenMap.set(ppid, [pid]);
    }
  }

  const portsByPid = new Map<number, DevServicePort[]>();
  let curPid = 0;
  for (const line of lsofOut.split(/\r?\n/)) {
    if (line.startsWith('p')) {
      curPid = Number(line.slice(1)) || 0;
    } else if (line.startsWith('n') && curPid > 0) {
      const parsed = parseListenHostPort(line.slice(1));
      if (parsed) {
        const list = portsByPid.get(curPid);
        if (list) list.push(parsed);
        else portsByPid.set(curPid, [parsed]);
      }
    }
  }

  interface RawService {
    rootPid: number;
    pgid: number;
    pids: number[];
    bridgePid?: number;
    treeCommands: string[];
    command: string;
    fullCommand: string;
    hintCwd: string;
    ports: DevServicePort[];
    source: DevServiceSource;
    uptime: string;
    memoryMb: number;
  }

  const rawServices: RawService[] = [];
  const claimedPids = new Set<number>();

  // 1. Scan ghostty-terminal pty_bridge.py sessions first (even while compiling before port opens)
  for (const p of procMap.values()) {
    if (!/pty_bridge\.py/i.test(p.command)) continue;
    const bridgeCwd = parsePtyBridgeCwd(p.command);
    const shells = (childrenMap.get(p.pid) || [])
      .map((cid) => procMap.get(cid))
      .filter((c): c is ProcEntry => Boolean(c));

    for (const sh of shells) {
      const shellPgid = sh.pgid;
      const directJobs = (childrenMap.get(sh.pid) || [])
        .map((cid) => procMap.get(cid))
        .filter((c): c is ProcEntry => Boolean(c));

      for (const job of directJobs) {
        if (claimedPids.has(job.pid)) continue;
        // Skip shell prompt/hook helpers running in shellPgid (starship, git, zoxide, etc.)
        if (job.pgid === shellPgid) continue;
        if (TRIVIAL_SHELL_CHILD_RE.test(job.command)) continue;
        if (EXCLUDE_CMD_RE.test(job.command)) continue;

        const treePids = collectSubtreePids(job.pid, childrenMap, job.pgid !== shellPgid ? job.pgid : undefined, procMap);
        const ports: DevServicePort[] = [];
        let rssKb = 0;
        for (const tp of treePids) {
          claimedPids.add(tp);
          const pe = procMap.get(tp);
          if (pe) rssKb += pe.rssKb;
          const lp = portsByPid.get(tp);
          if (lp) ports.push(...lp);
        }

        // Require either listening port OR dev-runtime command (or child dev runtime)
        const hasDevRuntime = treePids.some((tp) => {
          const pe = procMap.get(tp);
          return pe ? DEV_RUNTIME_RE.test(pe.command) : false;
        });
        if (!ports.length && !hasDevRuntime) continue;

        rawServices.push({
          rootPid: job.pid,
          pgid: job.pgid,
          pids: treePids,
          bridgePid: p.pid,
          treeCommands: treePids.map((tp) => procMap.get(tp)?.command || '').filter(Boolean),
          command: shortenCommand(job.command),
          fullCommand: job.command,
          hintCwd: bridgeCwd || extractCwdFromCommand(job.command),
          ports: dedupePorts(ports),
          source: 'ghostty',
          uptime: formatEtime(job.etime),
          memoryMb: Math.round(rssKb / 1024),
        });
      }
    }
  }

  // 2. Scan all remaining listening dev servers (Agent background tasks + external terminals)
  for (const [listenPid, listenPorts] of portsByPid.entries()) {
    if (claimedPids.has(listenPid)) continue;
    const proc = procMap.get(listenPid);
    if (!proc) continue;
    if (proc.pid === process.pid) continue;
    if (isExcludedByChain(listenPid, procMap)) continue;

    // Walk up to find the top-level dev command right beneath a shell / init / language_server
    let root = proc;
    let hasDev = DEV_RUNTIME_RE.test(proc.command);
    let cur = proc;
    let guard = 0;
    while (cur.ppid > 1 && guard++ < 12) {
      if (isTrackedManagedPid(cur.pid)) break;
      const parent = procMap.get(cur.ppid);
      if (!parent) break;
      if (isTrackedManagedPid(parent.pid)) {
        hasDev = true;
        root = parent;
        break;
      }
      if (SHELL_BIN_RE.test(parent.command)) break;
      if (/pty_bridge\.py|language_server|Antigravity|Terminal|iTerm|Ghostty|Warp|Alacritty|tmux|screen|sshd|login/i.test(parent.command)) break;
      if (EXCLUDE_CMD_RE.test(parent.command)) break;
      if (DEV_RUNTIME_RE.test(parent.command)) {
        hasDev = true;
        root = parent;
        cur = parent;
        continue;
      }
      // If child is a dev runtime (e.g. esbuild/node) under npm/sh wrapper
      if (hasDev && /(?:^|[/\\])(?:sh|env|cross-env)(?:\s|$)/i.test(parent.command)) {
        root = parent;
        cur = parent;
        continue;
      }
      break;
    }

    if (!hasDev) continue;
    if (claimedPids.has(root.pid)) continue;

    const { source, ptyBridgeCmd } = detectSourceByAncestors(root.pid, procMap);
    const parentProc = procMap.get(root.ppid);
    const sameGroupAsShell = Boolean(parentProc && SHELL_BIN_RE.test(parentProc.command) && parentProc.pgid === root.pgid);
    const treePids = collectSubtreePids(root.pid, childrenMap, !sameGroupAsShell && root.pgid > 1 ? root.pgid : undefined, procMap);

    const allPorts: DevServicePort[] = [...listenPorts];
    let rssKb = 0;
    for (const tp of treePids) {
      claimedPids.add(tp);
      const pe = procMap.get(tp);
      if (pe) rssKb += pe.rssKb;
      if (tp !== listenPid) {
        const lp = portsByPid.get(tp);
        if (lp) allPorts.push(...lp);
      }
    }

    const hintCwd = (ptyBridgeCmd ? parsePtyBridgeCwd(ptyBridgeCmd) : '')
      || extractCwdFromCommand(root.command)
      || extractCwdFromCommand(proc.command);

    rawServices.push({
      rootPid: root.pid,
      pgid: sameGroupAsShell ? 0 : root.pgid,
      pids: treePids,
      treeCommands: treePids.map((tp) => procMap.get(tp)?.command || '').filter(Boolean),
      command: shortenCommand(root.command),
      fullCommand: root.command,
      hintCwd,
      ports: dedupePorts(allPorts),
      source,
      uptime: formatEtime(root.etime),
      memoryMb: Math.round(rssKb / 1024),
    });
  }

  // Batch resolve live CWDs via lsof (single call)
  const cwdTargets = rawServices.map((s) => s.rootPid);
  const resolvedCwds = await resolveUnixCwds(cwdTargets);

  const results: ScannedService[] = [];
  for (const s of rawServices) {
    const liveCwd = resolvedCwds.get(s.rootPid) || '';
    const cwd = (liveCwd && isSafeServiceCwd(liveCwd)) ? liveCwd : s.hintCwd;
    if (cwd && !isSafeServiceCwd(cwd)) continue;
    const projectName = cwd ? (basename(cwd) || cwd) : (s.command.split(/\s+/)[0] || `PID ${s.rootPid}`);
    results.push({
      id: `${s.source}:${s.pgid || s.rootPid}:${s.rootPid}`,
      rootPid: s.rootPid,
      pgid: s.pgid,
      pids: s.pids,
      bridgePid: s.bridgePid,
      treeCommands: s.treeCommands,
      command: s.command,
      fullCommand: s.fullCommand,
      cwd,
      projectName,
      ports: s.ports,
      source: s.source,
      sourceLabel: SOURCE_LABELS[s.source],
      uptime: s.uptime,
      memoryMb: s.memoryMb,
    });
  }

  return results;
}

async function scanWindowsServices(): Promise<ScannedService[]> {
  const psScript = [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);',
    '$procs = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,@{n="StartEpoch";e={if($_.CreationDate){[int64](([DateTimeOffset]$_.CreationDate).ToUnixTimeSeconds())}else{0}}};',
    '$conns = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object OwningProcess,LocalAddress,LocalPort);',
    'if($conns.Count -eq 0){ $conns = @(netstat -ano -p tcp 2>$null | ForEach-Object { if($_ -match "^\\s*TCP\\s+(\\S+):(\\d+)\\s+\\S+\\s+LISTENING\\s+(\\d+)"){ @{OwningProcess=[int]$matches[3];LocalAddress=$matches[1];LocalPort=[int]$matches[2]} } }) };',
    '@{procs=$procs;conns=$conns} | ConvertTo-Json -Depth 4 -Compress',
  ].join(' ');

  const out = await execOut('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], 5500);
  if (!out.trim()) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(out.trim());
  } catch {
    return [];
  }

  const rawProcs: any[] = Array.isArray(parsed?.procs) ? parsed.procs : parsed?.procs ? [parsed.procs] : [];
  const rawConns: any[] = Array.isArray(parsed?.conns) ? parsed.conns : parsed?.conns ? [parsed.conns] : [];

  const procMap = new Map<number, ProcEntry & { startEpoch: number }>();
  const childrenMap = new Map<number, number[]>();
  const nowSec = Math.floor(Date.now() / 1000);

  for (const item of rawProcs) {
    const pid = Number(item?.ProcessId) || 0;
    const ppid = Number(item?.ParentProcessId) || 0;
    const cmd = String(item?.CommandLine || item?.Name || '').trim();
    if (!pid || !cmd) continue;
    const startEpoch = Number(item?.StartEpoch) || 0;
    const rssKb = Math.round((Number(item?.WorkingSetSize) || 0) / 1024);
    procMap.set(pid, {
      pid,
      ppid,
      pgid: pid,
      rssKb,
      etime: startEpoch > 0 ? formatSecondsUptime(nowSec - startEpoch) : '',
      tty: '',
      command: cmd,
      startEpoch,
    });
    if (pid !== ppid) {
      const list = childrenMap.get(ppid);
      if (list) list.push(pid);
      else childrenMap.set(ppid, [pid]);
    }
  }

  const portsByPid = new Map<number, DevServicePort[]>();
  for (const c of rawConns) {
    const pid = Number(c?.OwningProcess) || 0;
    const port = Number(c?.LocalPort) || 0;
    if (!pid || !port) continue;
    const rawHost = String(c?.LocalAddress || '').trim();
    const host = !rawHost || rawHost === '0.0.0.0' || rawHost === '::' || rawHost === '::1' ? 'localhost' : rawHost;
    const entry: DevServicePort = { port, host, url: `http://${host}:${port}/` };
    const list = portsByPid.get(pid);
    if (list) list.push(entry);
    else portsByPid.set(pid, [entry]);
  }

  const results: ScannedService[] = [];
  const claimedPids = new Set<number>();

  // 1. ghostty-terminal pty_bridge.py sessions
  for (const p of procMap.values()) {
    if (!/pty_bridge\.py/i.test(p.command)) continue;
    const bridgeCwd = parsePtyBridgeCwd(p.command);
    const shells = (childrenMap.get(p.pid) || [])
      .map((cid) => procMap.get(cid))
      .filter((c): c is ProcEntry & { startEpoch: number } => Boolean(c));
    for (const sh of shells) {
      for (const cid of childrenMap.get(sh.pid) || []) {
        const job = procMap.get(cid);
        if (!job || claimedPids.has(job.pid)) continue;
        if (TRIVIAL_SHELL_CHILD_RE.test(job.command) || EXCLUDE_CMD_RE.test(job.command)) continue;
        const treePids = collectSubtreePids(job.pid, childrenMap);
        const ports: DevServicePort[] = [];
        let rssKb = 0;
        let hasDev = false;
        for (const tp of treePids) {
          claimedPids.add(tp);
          const pe = procMap.get(tp);
          if (pe) {
            rssKb += pe.rssKb;
            if (DEV_RUNTIME_RE.test(pe.command)) hasDev = true;
          }
          const lp = portsByPid.get(tp);
          if (lp) ports.push(...lp);
        }
        if (!ports.length && !hasDev) continue;
        const cwd = bridgeCwd || extractCwdFromCommand(job.command);
        results.push({
          id: `ghostty:${job.pid}`,
          rootPid: job.pid,
          pgid: job.pid,
          pids: treePids,
          bridgePid: p.pid,
          treeCommands: treePids.map((tp) => procMap.get(tp)?.command || '').filter(Boolean),
          command: shortenCommand(job.command),
          fullCommand: job.command,
          cwd,
          projectName: cwd ? (basename(cwd) || cwd) : (shortenCommand(job.command).split(/\s+/)[0] || `PID ${job.pid}`),
          ports: dedupePorts(ports),
          source: 'ghostty',
          sourceLabel: SOURCE_LABELS.ghostty,
          uptime: job.etime,
          memoryMb: Math.round(rssKb / 1024),
        });
      }
    }
  }

  // 2. Remaining listening dev servers
  for (const [listenPid, listenPorts] of portsByPid.entries()) {
    if (claimedPids.has(listenPid) || listenPid === process.pid) continue;
    const proc = procMap.get(listenPid);
    if (!proc || isExcludedByChain(listenPid, procMap)) continue;
    let root = proc;
    let hasDev = DEV_RUNTIME_RE.test(proc.command);
    let cur = proc;
    let guard = 0;
    while (cur.ppid > 1 && guard++ < 12) {
      if (isTrackedManagedPid(cur.pid)) break;
      const parent = procMap.get(cur.ppid);
      if (!parent) break;
      if (isTrackedManagedPid(parent.pid)) {
        hasDev = true;
        root = parent;
        break;
      }
      if (SHELL_BIN_RE.test(parent.command) || /pty_bridge\.py|language_server|Antigravity/i.test(parent.command) || EXCLUDE_CMD_RE.test(parent.command)) break;
      if (DEV_RUNTIME_RE.test(parent.command)) {
        hasDev = true;
        root = parent;
        cur = parent;
        continue;
      }
      break;
    }
    if (!hasDev || claimedPids.has(root.pid)) continue;
    const { source, ptyBridgeCmd } = detectSourceByAncestors(root.pid, procMap);
    const treePids = collectSubtreePids(root.pid, childrenMap);
    const ports: DevServicePort[] = [...listenPorts];
    let rssKb = 0;
    for (const tp of treePids) {
      claimedPids.add(tp);
      const pe = procMap.get(tp);
      if (pe) rssKb += pe.rssKb;
      if (tp !== listenPid) {
        const lp = portsByPid.get(tp);
        if (lp) ports.push(...lp);
      }
    }
    const cwd = (ptyBridgeCmd ? parsePtyBridgeCwd(ptyBridgeCmd) : '')
      || extractCwdFromCommand(root.command)
      || extractCwdFromCommand(proc.command);
    if (cwd && !isSafeServiceCwd(cwd)) continue;
    results.push({
      id: `${source}:${root.pid}`,
      rootPid: root.pid,
      pgid: root.pid,
      pids: treePids,
      treeCommands: treePids.map((tp) => procMap.get(tp)?.command || '').filter(Boolean),
      command: shortenCommand(root.command),
      fullCommand: root.command,
      cwd,
      projectName: cwd ? (basename(cwd) || cwd) : (shortenCommand(root.command).split(/\s+/)[0] || `PID ${root.pid}`),
      ports: dedupePorts(ports),
      source,
      sourceLabel: SOURCE_LABELS[source],
      uptime: root.etime,
      memoryMb: Math.round(rssKb / 1024),
    });
  }

  return results;
}

export async function listRunningServices(activeWorkspace = ''): Promise<DevServicesResult> {
  try {
    hydrateManagedServicesFromDisk();
    const nowMs = Date.now();
    let registryDirty = false;
    // Refresh live log tails & prune old exited managed records (> 5 min)
    for (const [mpid, rec] of managedServices) {
      if (!rec.exited && !isPidAlive(rec.rootPid)) {
        rec.exited = true;
        rec.exitedAt = nowMs;
        registryDirty = true;
      }
      if (rec.exited && rec.exitedAt && nowMs - rec.exitedAt > 300000) {
        safeUnlinkFile(rec.logFile);
        managedServices.delete(mpid);
        registryDirty = true;
        continue;
      }
      syncManagedServiceLogFromFile(rec);
    }
    if (registryDirty) {
      persistManagedServicesRegistry();
    }

    const [rawList, trajectories] = await Promise.all([
      process.platform === 'win32' ? scanWindowsServices() : scanUnixServices(),
      fetchRecentTrajectories(),
    ]);
    const ghosttySessions = readGhosttySessionsRegistry();
    const trajById = new Map<string, TrajectoryEntry>();
    for (const t of trajectories) trajById.set(t.id, t);

    const activeNorm = activeWorkspace ? normalizeForMatch(activeWorkspace) : '';

    const matchedManagedPids = new Set<number>();
    const services: DevServiceItem[] = await Promise.all(
      rawList.map(async (item) => {
        const { bridgePid, treeCommands = [item.fullCommand], ...baseItem } = item;
        const matchedManaged = managedServices.get(baseItem.rootPid)
          || Array.from(managedServices.values()).find(
            (m) => !m.exited && (m.rootPid === baseItem.rootPid || baseItem.pids.includes(m.rootPid)),
          );
        if (matchedManaged) {
          matchedManagedPids.add(matchedManaged.rootPid);
        }

        // 1. Match ghostty-terminal captured session (exact bridgePid first, then cwd)
        const matchedGhostty = !matchedManaged && item.source === 'ghostty'
          ? (ghosttySessions.find((g) => bridgePid && g.bridgePid === bridgePid)
            || ghosttySessions.find((g) => g.cwd && item.cwd && samePath(g.cwd, item.cwd)))
          : undefined;

        let finalPorts = baseItem.ports;
        let usedCapturedUrls = false;
        const capturedUrls = matchedManaged?.urls?.length
          ? matchedManaged.urls
          : (matchedGhostty?.urls || []);

        if (capturedUrls.length > 0 && baseItem.ports.length > 0) {
          const livePortSet = new Set(baseItem.ports.map((p) => p.port));
          const parsedUrls = capturedUrls
            .map(parseUrlToServicePort)
            .filter((u): u is DevServicePort => Boolean(u && livePortSet.has(u.port)));
          if (parsedUrls.length > 0) {
            finalPorts = dedupePorts(parsedUrls);
            usedCapturedUrls = true;
          }
        }

        const effectiveCwd = matchedManaged?.cwd || baseItem.cwd;
        const effectiveProjectName = effectiveCwd ? (basename(effectiveCwd) || effectiveCwd) : baseItem.projectName;

        // 2. Generic project devServer/env config + TLS probe fallback (works for external terminals & pre-restart tabs!)
        if (!usedCapturedUrls && finalPorts.length > 0) {
          const inferred = inferDevServerConfig(effectiveCwd, treeCommands);
          // If project defines a basePort (e.g. 8443 -> auto-incremented 8445/8446/8447), filter out unrelated internal ports (e.g. webpack lazy-compilation)
          if (inferred.basePort && finalPorts.length > 1) {
            const nearBase = finalPorts.filter((p) => p.port >= inferred.basePort! && p.port <= inferred.basePort! + 120);
            if (nearBase.length > 0) {
              finalPorts = nearBase;
            }
          }
          finalPorts = await Promise.all(
            finalPorts.map(async (p) => {
              const probe = await probePortTls(baseItem.rootPid, p.port);
              const useHttps = probe.https || Boolean(inferred.https && (!inferred.basePort || (p.port >= inferred.basePort && p.port <= inferred.basePort + 120)));
              const proto = useHttps ? 'https' : 'http';
              const host = inferred.host
                || probe.certHost
                || (p.host === '127.0.0.1' ? 'localhost' : p.host)
                || 'localhost';
              return {
                port: p.port,
                host,
                url: `${proto}://${host}:${p.port}/`,
              };
            }),
          );
          const httpsPorts = finalPorts.filter((p) => p.url.startsWith('https://'));
          if (httpsPorts.length > 0 && httpsPorts.length < finalPorts.length) {
            finalPorts = httpsPorts;
          }
        }

        // 3. Conversation attribution: prefer exact conversationId from ghostty-terminal, fallback to cwd match
        let conv = matchConversationForCwd(effectiveCwd, trajectories);
        if (matchedGhostty?.conversationId) {
          const exactTraj = trajById.get(matchedGhostty.conversationId);
          conv = {
            conversationId: matchedGhostty.conversationId,
            conversationTitle: exactTraj?.title || conv.conversationTitle || `会话 ${matchedGhostty.conversationId.slice(0, 8)}`,
          };
        }

        const isCurrentWorkspace = Boolean(activeNorm && effectiveCwd && isSubOrSamePath(effectiveCwd, activeNorm));
        return {
          ...baseItem,
          cwd: effectiveCwd,
          projectName: effectiveProjectName,
          command: matchedManaged ? matchedManaged.command : baseItem.command,
          source: matchedManaged ? 'panel' : baseItem.source,
          sourceLabel: matchedManaged ? SOURCE_LABELS.panel : baseItem.sourceLabel,
          hasLogs: Boolean(matchedManaged),
          ports: finalPorts,
          ...conv,
          isCurrentWorkspace,
        };
      }),
    );

    // Include newly started managed services still compiling before opening a TCP port
    for (const m of managedServices.values()) {
      if (m.exited || matchedManagedPids.has(m.rootPid)) continue;
      if (!isPidAlive(m.rootPid)) {
        m.exited = true;
        m.exitedAt = nowMs;
        continue;
      }
      const conv = matchConversationForCwd(m.cwd, trajectories);
      const isCurrentWorkspace = Boolean(activeNorm && m.cwd && isSubOrSamePath(m.cwd, activeNorm));
      const parsedUrls = m.urls.map(parseUrlToServicePort).filter((u): u is DevServicePort => Boolean(u));
      services.push({
        id: `panel:${m.rootPid}:${m.rootPid}`,
        rootPid: m.rootPid,
        pgid: m.rootPid,
        pids: [m.rootPid],
        command: m.command,
        fullCommand: m.command,
        cwd: m.cwd,
        projectName: basename(m.cwd) || m.cwd,
        ports: dedupePorts(parsedUrls),
        source: 'panel',
        sourceLabel: SOURCE_LABELS.panel,
        hasLogs: true,
        ...conv,
        isCurrentWorkspace,
        uptime: formatSecondsUptime((nowMs - m.startedAt) / 1000),
        memoryMb: 0,
      });
    }

    // Sort: current workspace first -> panel/ghostty -> agent -> external -> memory desc -> pid asc
    const sourceRank: Record<DevServiceSource, number> = { panel: 0, ghostty: 0, agent: 1, external: 2 };
    services.sort((a, b) => {
      const curDiff = Number(Boolean(b.isCurrentWorkspace)) - Number(Boolean(a.isCurrentWorkspace));
      if (curDiff !== 0) return curDiff;
      const srcDiff = sourceRank[a.source] - sourceRank[b.source];
      if (srcDiff !== 0) return srcDiff;
      if (b.memoryMb !== a.memoryMb) return b.memoryMb - a.memoryMb;
      return a.rootPid - b.rootPid;
    });

    const totalMemoryMb = services.reduce((sum, s) => sum + (s.memoryMb || 0), 0);
    return {
      ok: true,
      services,
      totalMemoryMb,
      scannedAt: Date.now(),
    };
  } catch (err: any) {
    return {
      ok: false,
      services: [],
      totalMemoryMb: 0,
      scannedAt: Date.now(),
      error: err?.message || '扫描运行中的服务失败',
    };
  }
}

function isPidAlive(pid: number): boolean {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function terminateVerifiedService(svc: DevServiceItem): Promise<{ ok: boolean; forced: boolean }> {
  if (process.platform === 'win32') {
    await execOut('taskkill', ['/T', '/PID', String(svc.rootPid)], 2500);
    await sleep(350);
    const stillAlive = svc.pids.some((p) => isPidAlive(p));
    if (!stillAlive) return { ok: true, forced: false };
    await execOut('taskkill', ['/F', '/T', '/PID', String(svc.rootPid)], 3000);
    for (const pid of svc.pids) {
      if (pid !== svc.rootPid && isPidAlive(pid)) {
        await execOut('taskkill', ['/F', '/T', '/PID', String(pid)], 2000);
      }
    }
    return { ok: true, forced: true };
  }

  const sendSig = (sig: NodeJS.Signals) => {
    if (svc.pgid > 1) {
      try {
        process.kill(-svc.pgid, sig);
      } catch {}
    }
    for (const pid of svc.pids) {
      try {
        process.kill(pid, sig);
      } catch {}
    }
  };

  const anyAlive = () => svc.pids.some((p) => isPidAlive(p));

  // Escalate: SIGINT -> 300ms -> SIGTERM -> 350ms -> SIGKILL (strictly scoped to verified PIDs/PGID)
  sendSig('SIGINT');
  const d1 = Date.now() + 300;
  while (Date.now() < d1) {
    await sleep(45);
    if (!anyAlive()) return { ok: true, forced: false };
  }

  sendSig('SIGTERM');
  const d2 = Date.now() + 350;
  while (Date.now() < d2) {
    await sleep(45);
    if (!anyAlive()) return { ok: true, forced: true };
  }

  sendSig('SIGKILL');
  await sleep(80);
  return { ok: true, forced: true };
}

export async function stopRunningService(rootPid: number, activeWorkspace = ''): Promise<{ ok: boolean; message?: string; error?: string; forced?: boolean; result?: DevServicesResult }> {
  if (!rootPid || !Number.isInteger(rootPid) || rootPid <= 1) {
    return { ok: false, error: '无效的服务进程 ID' };
  }
  const snapshot = await listRunningServices(activeWorkspace);
  const target = snapshot.services.find((s) => s.rootPid === rootPid || s.pids.includes(rootPid));
  if (!target) {
    return { ok: true, message: '该服务已停止', result: snapshot };
  }
  const { forced } = await terminateVerifiedService(target);
  const after = await listRunningServices(activeWorkspace);
  return {
    ok: true,
    forced,
    message: `已停止 ${target.projectName}（${target.command}）`,
    result: after,
  };
}

export async function stopAllRunningServices(
  activeWorkspace = '',
  filterRootPids?: number[],
): Promise<{ ok: boolean; stoppedCount: number; message: string; result: DevServicesResult }> {
  const snapshot = await listRunningServices(activeWorkspace);
  const pidFilter = Array.isArray(filterRootPids) && filterRootPids.length > 0
    ? new Set(filterRootPids.map(Number).filter((n) => Number.isInteger(n) && n > 1))
    : null;
  const targets = pidFilter
    ? snapshot.services.filter((s) => pidFilter.has(s.rootPid))
    : snapshot.services;
  if (!targets.length) {
    return { ok: true, stoppedCount: 0, message: '当前没有运行中的项目服务', result: snapshot };
  }
  await Promise.all(targets.map((svc) => terminateVerifiedService(svc)));
  const after = await listRunningServices(activeWorkspace);
  const stoppedCount = targets.length;
  return {
    ok: true,
    stoppedCount,
    message: pidFilter ? `已关闭当前项目 ${stoppedCount} 个运行中的服务` : `已关闭全部 ${stoppedCount} 个运行中的服务`,
    result: after,
  };
}

function resolveUserNodeBins(): string[] {
  if (process.platform === 'win32') return [];
  const home = homedir();
  const bins: string[] = [];
  // Resolve nvm default version cleanly (e.g. alias/default -> "20" or "v20.20.1")
  const nvmDir = process.env.NVM_DIR || join(home, '.nvm');
  const versionsDir = join(nvmDir, 'versions', 'node');
  try {
    if (existsSync(versionsDir)) {
      const dirs = readdirSync(versionsDir)
        .filter((d) => /^v\d+\./.test(d))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      const aliasFile = join(nvmDir, 'alias', 'default');
      let wanted = '';
      if (existsSync(aliasFile)) {
        wanted = readFileSync(aliasFile, 'utf-8').trim();
        if (wanted && !wanted.startsWith('v') && /^\d+/.test(wanted)) {
          wanted = `v${wanted}`;
        }
      }
      const matched = wanted ? dirs.find((d) => d === wanted || d.startsWith(`${wanted}.`)) : dirs[0];
      const chosen = matched || dirs[0];
      if (chosen) {
        const b = join(versionsDir, chosen, 'bin');
        if (existsSync(b)) bins.push(b);
      }
    }
  } catch {}
  for (const extra of [
    join(home, '.volta', 'bin'),
    join(home, '.fnm', 'current', 'bin'),
    join(home, '.asdf', 'shims'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]) {
    if (existsSync(extra)) bins.push(extra);
  }
  return bins;
}

function buildLaunchEnv(): NodeJS.ProcessEnv {
  const base = process.platform === 'win32'
    ? buildWinWorktreeTerminalEnv(process.env)
    : { ...process.env };
  const extraPath = buildExtraPath();
  const nodeBins = resolveUserNodeBins();
  const sep = process.platform === 'win32' ? ';' : delimiter;
  const parts = [...nodeBins, ...extraPath.split(sep)].filter(Boolean);
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const p of parts) {
    const k = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(p);
  }
  base.PATH = merged.join(sep);
  return base;
}

const PKG_SCAN_SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.output',
  '.cache', '.venv', 'venv', '__pycache__', 'vendor', 'coverage',
]);

function discoverPackageDirs(rootAbs: string, maxDepth = 2, maxCount = 12): string[] {
  const found: string[] = [];
  if (existsSync(join(rootAbs, 'package.json'))) found.push('');
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || found.length >= maxCount) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (found.length >= maxCount) break;
      if (!name || name.startsWith('.') || PKG_SCAN_SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      if (existsSync(join(full, 'package.json'))) {
        found.push(relative(rootAbs, full).replace(/\\/g, '/'));
      } else if (depth < maxDepth) {
        walk(full, depth + 1);
      }
    }
  };
  walk(rootAbs, 1);
  return found;
}

function resolveRunDirectory(baseCwd: string, rawSubDir = ''): { ok: boolean; runCwd: string; subDir: string; error?: string } {
  const cleanSub = String(rawSubDir || '').trim();
  if (!cleanSub) return { ok: true, runCwd: baseCwd, subDir: '' };
  const resolved = isAbsolute(cleanSub) ? resolve(cleanSub) : resolve(baseCwd, cleanSub);
  if (!existsSync(resolved)) {
    return { ok: false, runCwd: resolved, subDir: cleanSub, error: `启动目录不存在：${cleanSub}` };
  }
  try {
    if (!statSync(resolved).isDirectory()) {
      return { ok: false, runCwd: resolved, subDir: cleanSub, error: `不是有效的目录：${cleanSub}` };
    }
  } catch {
    return { ok: false, runCwd: resolved, subDir: cleanSub, error: `无法访问目录：${cleanSub}` };
  }
  if (!isSafeServiceCwd(resolved)) {
    return { ok: false, runCwd: resolved, subDir: cleanSub, error: '不允许在系统或受保护目录启动服务' };
  }
  return { ok: true, runCwd: resolved, subDir: cleanSub };
}

function detectPackageManager(dir: string): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(dir, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb'))) return 'bun';
  return 'npm';
}

export function getProjectDevScripts(rawCwd: string, rawSubDir = ''): DevScriptsResult {
  const cwd = resolve(uriToPath(String(rawCwd || '').trim()));
  if (!cwd || !existsSync(cwd) || !isSafeServiceCwd(cwd)) {
    return { ok: false, cwd, runCwd: '', packageDirs: [], packageManager: 'npm', scripts: [], error: '目录不存在或不可访问' };
  }
  const packageDirs = discoverPackageDirs(cwd, 2, 12);
  let subDir = String(rawSubDir || '').trim();
  let runCwd = cwd;
  if (subDir) {
    const r = resolveRunDirectory(cwd, subDir);
    if (!r.ok) {
      return { ok: false, cwd, runCwd: r.runCwd, subDir, packageDirs, packageManager: 'npm', scripts: [], error: r.error };
    }
    runCwd = r.runCwd;
  } else if (packageDirs.length > 0 && packageDirs[0] !== '') {
    // 根目录无 package.json 但子目录有时，默认选中第一个子目录
    subDir = packageDirs[0];
    runCwd = resolve(cwd, subDir);
  }
  if (!existsSync(join(runCwd, 'package.json'))) {
    return { ok: true, cwd, runCwd, subDir, packageDirs, packageManager: 'npm', scripts: [] };
  }
  try {
    const pkg = JSON.parse(readFileSync(join(runCwd, 'package.json'), 'utf-8'));
    const rawScripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    const devItems: DevScriptItem[] = [];
    const otherItems: DevScriptItem[] = [];
    for (const [name, val] of Object.entries(rawScripts)) {
      if (typeof val !== 'string' || !val.trim()) continue;
      const isDev = DEV_SCRIPT_NAME_RE.test(name);
      const item: DevScriptItem = { name, command: val.trim(), isDev };
      if (isDev) devItems.push(item);
      else otherItems.push(item);
    }
    return {
      ok: true,
      cwd,
      runCwd,
      subDir,
      packageDirs,
      packageManager: detectPackageManager(runCwd),
      scripts: [...devItems, ...otherItems],
    };
  } catch (err: any) {
    return { ok: false, cwd, runCwd, subDir, packageDirs, packageManager: 'npm', scripts: [], error: err?.message || '解析 package.json 失败' };
  }
}

function appendManagedLogChunk(rec: ManagedServiceRecord, chunk: Buffer | string): void {
  const text = String(chunk || '').replace(ANSI_RE, '');
  if (!text) return;

  // Extract service URLs verbatim (same rules as ghostty-terminal)
  const matches = text.match(SERVICE_URL_RE);
  if (matches) {
    for (const raw of matches) {
      const cleaned = raw
        .replace(/[.,;:!?]+$/, '')
        .replace(/\/\/(?:0\.0\.0\.0|\[::\]):/, '//localhost:');
      if (!cleaned || /lazy-compilation/i.test(cleaned)) continue;
      if (/\.(?:js|css|map|png|jpe?g|svg|woff2?|ico)(?:$|\?)/i.test(cleaned)) continue;
      let parsed: URL;
      try {
        parsed = new URL(cleaned);
      } catch {
        continue;
      }
      if (!parsed.port) continue;
      const normalized = parsed.origin + (parsed.pathname === '/' ? '/' : parsed.pathname);
      const sameHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
      const idx = rec.urls.findIndex((u) => {
        try {
          const pu = new URL(u);
          return pu.port === parsed.port && (pu.hostname === parsed.hostname || (sameHost && (pu.hostname === 'localhost' || pu.hostname === '127.0.0.1')));
        } catch {
          return false;
        }
      });
      if (idx !== -1) rec.urls.splice(idx, 1);
      rec.urls.unshift(normalized);
    }
    rec.urls.sort((a, b) => {
      const aLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1):/i.test(a) ? 1 : 0;
      const bLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1):/i.test(b) ? 1 : 0;
      return aLocal - bLocal;
    });
    if (rec.urls.length > 4) rec.urls.length = 4;
  }

  // Append lines into ring buffer (max 150 lines)
  const combined = rec.partialLine + text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const parts = combined.split('\n');
  rec.partialLine = parts.pop() || '';
  for (const line of parts) {
    const trimmedEnd = line.replace(/\s+$/, '');
    if (!trimmedEnd) continue;
    rec.logs.push(trimmedEnd);
  }
  if (rec.logs.length > 150) {
    rec.logs.splice(0, rec.logs.length - 150);
  }
}

export async function startProjectService(
  rawCwd: string,
  scriptName: string,
  activeWorkspace = '',
  options: { subDir?: string; customCommand?: string } = {},
): Promise<{ ok: boolean; rootPid?: number; command?: string; message?: string; error?: string; result?: DevServicesResult }> {
  const baseCwd = resolve(uriToPath(String(rawCwd || '').trim()));
  if (!baseCwd || !existsSync(baseCwd) || !isSafeServiceCwd(baseCwd)) {
    return { ok: false, error: '工作树目录不存在或不可访问' };
  }
  const customCommand = String(options?.customCommand || '').trim();
  const rawSubDir = String(options?.subDir || '').trim();
  let runCwd = baseCwd;
  let pm: 'npm' | 'pnpm' | 'yarn' | 'bun' = 'npm';
  let displayCmd = '';
  let dedupeKey = '';
  let spawnCmd = '';
  let spawnArgs: string[] = [];

  if (customCommand) {
    const dirRes = resolveRunDirectory(baseCwd, rawSubDir);
    if (!dirRes.ok) return { ok: false, error: dirRes.error || '启动目录无效' };
    runCwd = dirRes.runCwd;
    pm = detectPackageManager(runCwd);
    displayCmd = customCommand;
    dedupeKey = `cmd:${customCommand}`;
    if (process.platform === 'win32') {
      spawnCmd = 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', `"${customCommand}"`];
    } else {
      spawnCmd = '/bin/sh';
      spawnArgs = ['-c', customCommand];
    }
  } else {
    const cleanScript = String(scriptName || '').trim();
    if (!cleanScript || !/^[A-Za-z0-9._:@/-]+$/.test(cleanScript)) {
      return { ok: false, error: '无效的启动脚本名称' };
    }
    const info = getProjectDevScripts(baseCwd, rawSubDir);
    if (!info.ok) return { ok: false, error: info.error || '读取项目脚本失败' };
    if (!info.scripts.find((s) => s.name === cleanScript)) {
      return { ok: false, error: `package.json 中未找到脚本 "${cleanScript}"` };
    }
    runCwd = info.runCwd;
    pm = info.packageManager;
    displayCmd = `${pm} run ${cleanScript}`;
    dedupeKey = cleanScript;
    if (process.platform === 'win32') {
      spawnCmd = 'cmd.exe';
      spawnArgs = ['/d', '/s', '/c', `"${pm} run ${cleanScript}"`];
    } else {
      spawnCmd = pm;
      spawnArgs = ['run', cleanScript];
    }
  }

  // 同一启动目录 + 同一脚本/命令正在运行时防重复拉起
  hydrateManagedServicesFromDisk();
  const existing = Array.from(managedServices.values()).find(
    (m) => !m.exited && samePath(m.runCwd, runCwd) && m.script === dedupeKey && isPidAlive(m.rootPid),
  );
  if (existing) {
    const result = await listRunningServices(activeWorkspace);
    return {
      ok: true,
      rootPid: existing.rootPid,
      command: existing.command,
      message: `${basename(baseCwd)} 的「${existing.command}」已在运行中`,
      result,
    };
  }

  ensurePanelServicesDir();
  const logFile = join(PANEL_SERVICES_DIR, `svc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`);
  try {
    writeFileSync(logFile, `$ ${displayCmd}  (${runCwd})\n`, 'utf-8');
  } catch (err: any) {
    return { ok: false, error: `创建服务日志文件失败：${err?.message || err}` };
  }

  const env = buildLaunchEnv();
  let child: ChildProcess;
  let logFd: number | null = null;
  try {
    // 使用文件描述符重定向 stdout/stderr + detached: true，彻底脱离插件 sidecar 生命周期：
    // 即使重启 Antigravity、重载或更新 git-panel，已启动的 dev 服务也绝不会因管道断开触发 SIGPIPE/EPIPE 暴毙
    logFd = openSync(logFile, 'a');
    child = process.platform === 'win32'
      ? spawn(spawnCmd, spawnArgs, {
          cwd: runCwd,
          env,
          detached: true,
          stdio: ['ignore', logFd, logFd],
          windowsHide: true,
          windowsVerbatimArguments: true,
        })
      : spawn(spawnCmd, spawnArgs, {
          cwd: runCwd,
          env,
          detached: true,
          stdio: ['ignore', logFd, logFd],
        });
  } catch (err: any) {
    safeUnlinkFile(logFile);
    return { ok: false, error: `启动失败：${err?.message || err}` };
  } finally {
    if (logFd !== null) {
      try { closeSync(logFd); } catch {}
    }
  }

  if (!child.pid) {
    safeUnlinkFile(logFile);
    return { ok: false, error: `无法启动 ${displayCmd}（未获取到进程 PID）` };
  }

  const hostPid = await resolveAntigravityHostPid();
  const rec: ManagedServiceRecord = {
    rootPid: child.pid,
    hostPid,
    cwd: baseCwd,
    runCwd,
    script: dedupeKey,
    packageManager: pm,
    command: displayCmd,
    startedAt: Date.now(),
    logFile,
    logReadOffset: 0,
    urls: [],
    logs: [],
    partialLine: '',
    exited: false,
    exitCode: null,
    proc: child,
  };
  managedServices.set(child.pid, rec);
  persistManagedServicesRegistry();
  if (hostPid > 1) {
    ensureHostWatchdog(hostPid);
  }

  let spawnError = '';
  child.on('error', (err) => {
    spawnError = err?.message || String(err);
    rec.logs.push(`[error] ${spawnError}`);
    rec.exited = true;
    rec.exitCode = -1;
    rec.exitedAt = Date.now();
    persistManagedServicesRegistry();
  });
  child.on('exit', (code) => {
    syncManagedServiceLogFromFile(rec);
    if (rec.partialLine.trim()) {
      rec.logs.push(rec.partialLine.trim());
      rec.partialLine = '';
    }
    rec.exited = true;
    rec.exitCode = code ?? 0;
    rec.exitedAt = Date.now();
    persistManagedServicesRegistry();
  });
  try { child.unref(); } catch {}

  // Wait briefly to surface immediate spawn/missing-binary errors
  await sleep(200);
  syncManagedServiceLogFromFile(rec);
  if (spawnError || (rec.exited && rec.exitCode !== 0)) {
    const tail = rec.logs.slice(-3).join(' | ');
    return { ok: false, error: spawnError || `进程启动后立即退出 (code ${rec.exitCode})：${tail}` };
  }

  const result = await listRunningServices(activeWorkspace);
  return {
    ok: true,
    rootPid: child.pid,
    command: displayCmd,
    message: `已启动 ${basename(baseCwd)}（${displayCmd}）`,
    result,
  };
}

export function getManagedServiceLogs(rootPid: number): DevServiceLogsResult {
  hydrateManagedServicesFromDisk();
  const rec = managedServices.get(rootPid);
  if (!rec) {
    return {
      ok: false,
      rootPid,
      lines: [],
      exited: false,
      exitCode: null,
      urls: [],
      error: '仅工作台内直接启动的服务支持查看实时日志',
    };
  }
  syncManagedServiceLogFromFile(rec);
  if (!rec.exited && !isPidAlive(rec.rootPid)) {
    rec.exited = true;
    rec.exitedAt = Date.now();
    persistManagedServicesRegistry();
  }
  const lines = rec.partialLine.trim() ? [...rec.logs, rec.partialLine.trim()] : [...rec.logs];
  return {
    ok: true,
    rootPid,
    lines,
    exited: rec.exited,
    exitCode: rec.exitCode,
    urls: [...rec.urls],
  };
}
