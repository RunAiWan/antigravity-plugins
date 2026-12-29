import { randomUUID } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { startTopbarInjector } from './topbar_injector.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PTY_BRIDGE_PATH = join(__dirname, 'pty_bridge.py');
const WEBPACK_PRELOAD_PATH = join(__dirname, 'webpack_worktree_preload.cjs');
const MAX_CHUNKS = 2000;

function buildTerminalEnv(baseEnv = process.env) {
  const env = {
    ...baseEnv,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  if (process.platform === 'win32' && existsSync(WEBPACK_PRELOAD_PATH)) {
    const posixPreload = WEBPACK_PRELOAD_PATH.replace(/\\/g, '/');
    const existing = String(env.NODE_OPTIONS || '').trim();
    if (!existing.includes('webpack_worktree_preload.cjs')) {
      env.NODE_OPTIONS = existing ? `${existing} --require "${posixPreload}"` : `--require "${posixPreload}"`;
    }
    env.GB_WORKTREE_WEBPACK_FIX = '1';
  }
  return env;
}

function findInPath(cmd) {
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const d of dirs) {
    for (const ext of exts) {
      const full = join(d, cmd.endsWith(ext) ? cmd : cmd + ext);
      if (existsSync(full)) return full;
    }
  }
  return '';
}

function isRealPythonBin(binPath) {
  if (!binPath || !existsSync(binPath)) return false;
  if (process.platform === 'win32' && binPath.toLowerCase().includes('\\microsoft\\windowsapps\\')) return false;
  try {
    execFileSync(binPath, ['--version'], { stdio: 'ignore', timeout: 3000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function findWinInstalledPython() {
  const roots = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'Python') : '',
    process.env.ProgramFiles ? join(process.env.ProgramFiles) : '',
    'C:\\',
  ].filter(Boolean);
  for (const root of roots) {
    try {
      if (!existsSync(root)) continue;
      const entries = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^Python3\d+$/i.test(d.name))
        .sort((a, b) => b.name.localeCompare(a.name));
      for (const d of entries) {
        const exe = join(root, d.name, 'python.exe');
        if (isRealPythonBin(exe)) return exe;
      }
    } catch {}
  }
  return '';
}

function findPythonBin() {
  if (process.platform === 'win32') {
    for (const cmd of ['python3', 'python']) {
      const found = findInPath(cmd);
      if (isRealPythonBin(found)) return found;
    }
    const installed = findWinInstalledPython();
    if (installed) return installed;
    return 'python';
  }
  return findInPath('python3') || findInPath('python') || 'python3';
}

function uriToPath(input) {
  if (!input || typeof input !== 'string') return '';
  let p = input.trim();
  if (p.startsWith('file://')) {
    try {
      p = fileURLToPath(p);
    } catch {
      p = decodeURIComponent(p.replace(/^file:\/\//, ''));
    }
  }
  return p;
}

async function fetchWorkspaceFromLS(conversationId) {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) return '';
  try {
    const res = await fetch(`http://${lsAddr}/exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-codeium-csrf-token': csrf,
      },
      body: '{}',
    });
    if (!res.ok) return '';
    const json = await res.json();
    const summaries = json?.trajectorySummaries || {};
    const targetCid = conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || '';
    if (targetCid && summaries[targetCid]?.workspaces?.length) {
      return summaries[targetCid].workspaces[0].workspaceFolderAbsoluteUri || '';
    }
    // fallback: pick first trajectory with workspaces sorted by lastModifiedTime
    const entries = Object.values(summaries)
      .filter((s) => Array.isArray(s?.workspaces) && s.workspaces.length > 0)
      .sort((a, b) => String(b.lastModifiedTime || '').localeCompare(String(a.lastModifiedTime || '')));
    return entries[0]?.workspaces?.[0]?.workspaceFolderAbsoluteUri || '';
  } catch {
    return '';
  }
}

async function resolveCwd(workspaceInput, conversationId) {
  let raw = uriToPath(workspaceInput) || uriToPath(process.env.ANTIGRAVITY_PROJECT_ID) || '';
  if (!raw || !existsSync(raw)) {
    const lsUri = await fetchWorkspaceFromLS(conversationId);
    raw = uriToPath(lsUri);
  }
  if (raw && existsSync(raw)) {
    try {
      return statSync(raw).isDirectory() ? raw : dirname(raw);
    } catch {
      return homedir();
    }
  }
  return homedir();
}

function getDirIdentity(dirPath) {
  if (!dirPath) return '';
  try {
    const st = statSync(dirPath);
    if (!st.isDirectory()) return '';
    return st.ino
      ? `${st.dev}:${st.ino}:${Math.round(st.birthtimeMs || 0)}`
      : `birth:${Math.round(st.birthtimeMs || 0)}`;
  } catch {
    return '';
  }
}

function sameDirPath(a, b) {
  if (!a || !b) return false;
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function isSessionCwdStale(session) {
  if (!session?.cwdIdentity) return false;
  const curId = getDirIdentity(session.cwd);
  return !curId || curId !== session.cwdIdentity;
}

function destroySession(session) {
  if (!session) return;
  if (session.cleanupTimer) clearTimeout(session.cleanupTimer);
  // 先发 kill 指令让 pty_bridge.py 清理整个子进程树（含 Windows ConPTY 后代），250ms 后兜底强杀 bridge 进程
  writeToPty(session, { type: 'kill' });
  session.exited = true;
  if (session.pendingRequests?.size) {
    for (const req of session.pendingRequests.values()) {
      clearTimeout(req.timer);
      req.resolve(null);
    }
    session.pendingRequests.clear();
  }
  notifyWaiters(session);
  const proc = session.proc;
  setTimeout(() => {
    try {
      if (proc && proc.exitCode === null) proc.kill('SIGTERM');
    } catch {}
  }, 250);
  sessions.delete(session.id);
  scheduleRegistrySync();
}

const sessions = new Map();
let tabSeq = 0;

const SESSIONS_REGISTRY_FILE = join(homedir(), '.gemini', 'ghostty-terminal-sessions.json');
let registrySyncTimer = null;

function flushSessionsRegistry() {
  registrySyncTimer = null;
  try {
    const dir = dirname(SESSIONS_REGISTRY_FILE);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const list = [];
    for (const s of sessions.values()) {
      if (s.exited) continue;
      list.push({
        id: s.id,
        seq: s.seq,
        title: s.title,
        cwd: s.cwd,
        conversationId: s.conversationId || '',
        bridgePid: s.proc?.pid || 0,
        urls: Array.isArray(s.urls) ? [...s.urls] : [],
      });
    }
    const payload = JSON.stringify({
      updatedAt: Date.now(),
      sidecarPid: process.pid,
      sessions: list,
    });
    const tmp = `${SESSIONS_REGISTRY_FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, payload, 'utf-8');
    try {
      renameSync(tmp, SESSIONS_REGISTRY_FILE);
    } catch {
      writeFileSync(SESSIONS_REGISTRY_FILE, payload, 'utf-8');
      try { rmSync(tmp, { force: true }); } catch {}
    }
  } catch {}
}

function scheduleRegistrySync(immediate = false) {
  if (immediate) {
    if (registrySyncTimer) {
      clearTimeout(registrySyncTimer);
      registrySyncTimer = null;
    }
    flushSessionsRegistry();
    return;
  }
  if (registrySyncTimer) return;
  registrySyncTimer = setTimeout(flushSessionsRegistry, 80);
  if (typeof registrySyncTimer.unref === 'function') registrySyncTimer.unref();
}

function notifyWaiters(session) {
  if (!session.waiters.length) return;
  const list = session.waiters.splice(0, session.waiters.length);
  for (const w of list) {
    clearTimeout(w.timer);
    w.resolve();
  }
}

const ANSI_RE = /\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g;
const SERVICE_URL_RE = /https?:\/\/(?:[a-zA-Z0-9.-]+|\[[^\]]+\]):\d{2,5}(?:\/[^\s"'`<>()[\]{}]*)?/gi;

function extractServiceUrls(session, base64Data) {
  if (!base64Data) return;
  let text = '';
  try {
    text = Buffer.from(base64Data, 'base64').toString('utf-8').replace(ANSI_RE, '');
  } catch {
    return;
  }
  const matches = text.match(SERVICE_URL_RE);
  if (!matches) return;
  const prevKey = session.urls.join('|');
  for (const raw of matches) {
    const cleaned = raw
      .replace(/[.,;:!?]+$/, '')
      .replace(/\/\/(?:0\.0\.0\.0|\[::\]):/, '//localhost:');
    if (!cleaned || /lazy-compilation/i.test(cleaned)) continue;
    if (/\.(?:js|css|map|png|jpe?g|svg|woff2?|ico)(?:$|\?)/i.test(cleaned)) continue;
    let parsed;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }
    if (!parsed.port) continue;
    const normalized = parsed.origin + (parsed.pathname === '/' ? '/' : parsed.pathname);
    const sameHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    const existingIdx = session.urls.findIndex((u) => {
      try {
        const pu = new URL(u);
        return pu.port === parsed.port && (pu.hostname === parsed.hostname || (sameHost && (pu.hostname === 'localhost' || pu.hostname === '127.0.0.1')));
      } catch {
        return false;
      }
    });
    if (existingIdx !== -1) {
      session.urls.splice(existingIdx, 1);
    }
    session.urls.unshift(normalized);
  }
  // 优先展示自定义本地域名，其次 localhost/127.0.0.1，最多保留 4 条
  session.urls.sort((a, b) => {
    const aLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1):/i.test(a) ? 1 : 0;
    const bLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1):/i.test(b) ? 1 : 0;
    return aLocal - bLocal;
  });
  if (session.urls.length > 4) {
    session.urls.length = 4;
  }
  if (session.urls.join('|') !== prevKey) {
    scheduleRegistrySync();
  }
}

function pushChunk(session, base64Data) {
  session.chunks.push(base64Data);
  session.cursor += 1;
  if (session.chunks.length > MAX_CHUNKS) {
    const drop = session.chunks.length - MAX_CHUNKS;
    session.chunks.splice(0, drop);
    session.baseCursor += drop;
  }
  extractServiceUrls(session, base64Data);
  notifyWaiters(session);
}

async function createSession({ workspace, conversationId, cols = 80, rows = 24 }) {
  const cwd = await resolveCwd(workspace, conversationId);
  const cwdIdentity = getDirIdentity(cwd);
  const id = randomUUID().slice(0, 8);
  tabSeq += 1;
  const title = basename(cwd) || `zsh-${tabSeq}`;

  const proc = spawn(findPythonBin(), [PTY_BRIDGE_PATH, cwd, String(cols), String(rows)], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: buildTerminalEnv(process.env),
  });

  const session = {
    id,
    seq: tabSeq,
    title,
    cwd,
    cwdIdentity,
    conversationId: conversationId || '',
    urls: [],
    proc,
    chunks: [],
    baseCursor: 0,
    cursor: 0,
    exited: false,
    exitCode: null,
    waiters: [],
    pendingRequests: new Map(),
    cleanupTimer: null,
  };

  const rl = createInterface({ input: proc.stdout });
  rl.on('line', (line) => {
    if (!line) return;
    try {
      const msg = JSON.parse(line);
      if (msg.type === 'out' && msg.data) {
        pushChunk(session, msg.data);
      } else if (msg.type === 'interrupted') {
        if (msg.hadChildren && session.urls.length) {
          session.urls = [];
          notifyWaiters(session);
          scheduleRegistrySync();
        }
        const pending = msg.reqId ? session.pendingRequests.get(msg.reqId) : null;
        if (pending) {
          clearTimeout(pending.timer);
          session.pendingRequests.delete(msg.reqId);
          pending.resolve(msg);
        }
      } else if (msg.type === 'busy_result') {
        const pending = msg.reqId ? session.pendingRequests.get(msg.reqId) : null;
        if (pending) {
          clearTimeout(pending.timer);
          session.pendingRequests.delete(msg.reqId);
          pending.resolve(msg);
        }
      } else if (msg.type === 'exit') {
        session.exited = true;
        session.exitCode = msg.code;
        notifyWaiters(session);
      }
    } catch {}
  });

  proc.stderr.on('data', (buf) => {
    const txt = buf.toString('utf-8');
    if (txt.trim()) {
      pushChunk(session, Buffer.from(txt, 'utf-8').toString('base64'));
    }
  });

  proc.on('exit', (code) => {
    session.exited = true;
    if (session.exitCode === null) session.exitCode = code ?? 0;
    notifyWaiters(session);
    scheduleRegistrySync();
    session.cleanupTimer = setTimeout(() => {
      sessions.delete(id);
    }, 60000);
  });

  sessions.set(id, session);
  scheduleRegistrySync();
  return session;
}

function writeToPty(session, obj) {
  if (!session || session.exited || !session.proc.stdin.writable) return false;
  try {
    session.proc.stdin.write(JSON.stringify(obj) + '\n');
    return true;
  } catch {
    return false;
  }
}

const app = new SidecarApp();

app.page('/', () => new Response(readFileSync(join(__dirname, 'index.html'), 'utf-8'), {
  contentType: 'text/html; charset=utf-8',
}));

app.page('/xterm.css', () => new Response(readFileSync(join(__dirname, 'vendor', 'xterm.css'), 'utf-8'), {
  contentType: 'text/css; charset=utf-8',
}));

app.page('/xterm.js', () => new Response(readFileSync(join(__dirname, 'vendor', 'xterm.js'), 'utf-8'), {
  contentType: 'application/javascript; charset=utf-8',
}));

app.page('/addon-fit.js', () => new Response(readFileSync(join(__dirname, 'vendor', 'addon-fit.js'), 'utf-8'), {
  contentType: 'application/javascript; charset=utf-8',
}));

app.api('/api/term/list', async (data) => {
  const hasScope = Boolean(data?.workspace || data?.conversationId);
  const targetCwd = hasScope ? await resolveCwd(data.workspace, data.conversationId) : '';
  for (const s of Array.from(sessions.values())) {
    if (isSessionCwdStale(s)) {
      destroySession(s);
    }
  }
  const list = Array.from(sessions.values())
    .filter((s) => {
      if (targetCwd) return sameDirPath(s.cwd, targetCwd);
      if (data?.conversationId) return s.conversationId === data.conversationId;
      return true;
    })
    .map((s) => ({
      id: s.id,
      seq: s.seq,
      title: s.title,
      cwd: s.cwd,
      urls: s.urls || [],
      cursor: s.cursor,
      exited: s.exited,
      exitCode: s.exitCode,
    }));
  return { ok: true, sessions: list };
}, 'GET');

app.api('/api/term/create', async (data) => {
  const cols = Math.max(10, Number(data.cols) || 80);
  const rows = Math.max(2, Number(data.rows) || 24);
  const s = await createSession({
    workspace: data.workspace,
    conversationId: data.conversationId,
    cols,
    rows,
  });
  return {
    ok: true,
    session: {
      id: s.id,
      seq: s.seq,
      title: s.title,
      cwd: s.cwd,
      urls: s.urls || [],
      cursor: s.cursor,
      exited: s.exited,
    },
  };
}, 'POST');

app.api('/api/term/poll', async (data) => {
  const session = sessions.get(String(data.id || ''));
  if (!session) {
    return { ok: false, notFound: true, error: '终端会话不存在或已关闭' };
  }
  if (!session.exited && isSessionCwdStale(session)) {
    destroySession(session);
    return { ok: false, notFound: true, cwdStale: true, error: '工作区目录已重建，原终端会话已失效' };
  }
  const reqCursor = Math.max(session.baseCursor, Number(data.cursor) || 0);
  if (session.cursor <= reqCursor && !session.exited) {
    await new Promise((resolve) => {
      const waiter = {
        resolve,
        timer: setTimeout(() => {
          const idx = session.waiters.indexOf(waiter);
          if (idx !== -1) session.waiters.splice(idx, 1);
          resolve();
        }, 15000),
      };
      session.waiters.push(waiter);
    });
  }
  const startIdx = Math.max(0, reqCursor - session.baseCursor);
  const chunks = session.chunks.slice(startIdx);
  return {
    ok: true,
    chunks,
    cursor: session.cursor,
    urls: session.urls || [],
    exited: session.exited,
    exitCode: session.exitCode,
  };
}, 'GET');

function execLines(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 1500, windowsHide: true }, (err, stdout) => {
      if (err) return resolve([]);
      resolve(String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    });
  });
}

function requestFromPty(session, payload, timeoutMs = 1500) {
  return new Promise((resolve) => {
    if (!session || session.exited || !session.proc?.stdin?.writable) {
      return resolve(null);
    }
    const reqId = randomUUID().slice(0, 8);
    const timer = setTimeout(() => {
      session.pendingRequests?.delete(reqId);
      resolve(null);
    }, timeoutMs);
    session.pendingRequests.set(reqId, { resolve, timer });
    const ok = writeToPty(session, { ...payload, reqId });
    if (!ok) {
      clearTimeout(timer);
      session.pendingRequests.delete(reqId);
      resolve(null);
    }
  });
}

async function checkSessionBusy(session) {
  if (!session || session.exited || !session.proc?.pid) return false;
  const res = await requestFromPty(session, { type: 'check_busy' }, 1000);
  if (res && typeof res.busy === 'boolean') return res.busy;
  if (process.platform === 'win32') return false;
  const shells = await execLines('pgrep', ['-P', String(session.proc.pid)]);
  if (!shells.length) return false;
  for (const shPid of shells) {
    const children = await execLines('pgrep', ['-P', shPid]);
    if (children.length > 0) return true;
  }
  return false;
}

app.api('/api/term/check-busy', async (data) => {
  const session = sessions.get(String(data.id || ''));
  if (!session || session.exited) return { ok: true, busy: false };
  const busy = await checkSessionBusy(session);
  return { ok: true, busy };
}, 'GET');

app.api('/api/term/input', async (data) => {
  const session = sessions.get(String(data.id || ''));
  if (!session) return { ok: false, error: '会话不存在' };
  let b64 = data.dataBase64 || '';
  if (!b64 && typeof data.data === 'string') {
    b64 = Buffer.from(data.data, 'utf-8').toString('base64');
  }
  if (!b64) return { ok: true };
  const written = writeToPty(session, { type: 'in', data: b64 });
  return { ok: written };
}, 'POST');

app.api('/api/term/resize', async (data) => {
  const session = sessions.get(String(data.id || ''));
  if (!session) return { ok: false };
  const cols = Math.max(10, Number(data.cols) || 80);
  const rows = Math.max(2, Number(data.rows) || 24);
  const ok = writeToPty(session, { type: 'resize', cols, rows });
  return { ok };
}, 'POST');

app.api('/api/term/interrupt', async (data) => {
  const session = sessions.get(String(data.id || ''));
  if (!session) return { ok: false, error: '会话不存在' };
  const force = Boolean(data.force);
  const res = await requestFromPty(session, { type: 'interrupt', force }, 2500);
  if (!res) {
    return { ok: !session.exited, hadChildren: false, forced: force, killed: 0 };
  }
  return {
    ok: true,
    superseded: Boolean(res.superseded),
    hadChildren: Boolean(res.hadChildren),
    forced: Boolean(res.forced),
    killed: Number(res.killed || 0),
  };
}, 'POST');

app.api('/api/term/close', async (data) => {
  const id = String(data.id || '');
  const session = sessions.get(id);
  if (!session) return { ok: true };
  destroySession(session);
  return { ok: true };
}, 'POST');

function hasMacApp(appName) {
  return (
    existsSync(`/Applications/${appName}.app`) ||
    existsSync(join(homedir(), 'Applications', `${appName}.app`))
  );
}

function detectExternalTerminals() {
  if (process.platform === 'darwin') {
    const list = [];
    if (hasMacApp('Ghostty') || findInPath('ghostty')) {
      list.push({ id: 'ghostty', name: 'Ghostty' });
    }
    if (hasMacApp('iTerm')) {
      list.push({ id: 'iterm2', name: 'iTerm2' });
    }
    if (hasMacApp('Warp')) {
      list.push({ id: 'warp', name: 'Warp' });
    }
    if (hasMacApp('Alacritty') || findInPath('alacritty')) {
      list.push({ id: 'alacritty', name: 'Alacritty' });
    }
    list.push({ id: 'terminal', name: 'macOS 终端' });
    return list;
  }

  if (process.platform === 'win32') {
    const list = [];
    const localApp = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const wtPath = findInPath('wt.exe') || join(localApp, 'Microsoft', 'WindowsApps', 'wt.exe');
    if (wtPath && existsSync(wtPath)) {
      list.push({ id: 'wt', name: 'Windows Terminal', bin: wtPath });
    }
    const pwshPath = findInPath('pwsh.exe');
    if (pwshPath) {
      list.push({ id: 'pwsh', name: 'PowerShell 7', bin: pwshPath });
    }
    list.push({ id: 'powershell', name: 'PowerShell', bin: findInPath('powershell.exe') || 'powershell.exe' });
    list.push({ id: 'cmd', name: 'CMD', bin: process.env.COMSPEC || 'cmd.exe' });
    const gitBashCandidates = [
      join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Git', 'git-bash.exe'),
      join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'git-bash.exe'),
      join(localApp, 'Programs', 'Git', 'git-bash.exe'),
    ];
    const gitBash = gitBashCandidates.find((p) => existsSync(p));
    if (gitBash) {
      list.push({ id: 'gitbash', name: 'Git Bash', bin: gitBash });
    }
    return list;
  }

  const list = [];
  for (const [id, name, bin] of [
    ['ghostty', 'Ghostty', 'ghostty'],
    ['alacritty', 'Alacritty', 'alacritty'],
    ['kitty', 'Kitty', 'kitty'],
    ['gnome-terminal', 'GNOME Terminal', 'gnome-terminal'],
    ['konsole', 'Konsole', 'konsole'],
    ['xterm', 'XTerm', 'xterm'],
  ]) {
    const found = findInPath(bin);
    if (found) list.push({ id, name, bin: found });
  }
  return list;
}

function launchExternalTerminal(termId, targetDir) {
  const terminals = detectExternalTerminals();
  const selected = terminals.find((t) => t.id === termId) || terminals[0];
  if (!selected) {
    return Promise.resolve({ ok: false, error: '未检测到可用的外部终端' });
  }

  return new Promise((resolve) => {
    const done = (err) => {
      if (err) resolve({ ok: false, error: err.message });
      else resolve({ ok: true, cwd: targetDir, terminalId: selected.id, terminalName: selected.name });
    };

    if (process.platform === 'darwin') {
      const appMap = {
        ghostty: 'Ghostty',
        iterm2: 'iTerm',
        warp: 'Warp',
        alacritty: 'Alacritty',
        terminal: 'Terminal',
      };
      const appName = appMap[selected.id] || 'Terminal';
      execFile('open', ['-a', appName, targetDir], done);
      return;
    }

    if (process.platform === 'win32') {
      const termEnv = buildTerminalEnv(process.env);
      if (selected.id === 'wt') {
        execFile(selected.bin, ['-d', targetDir], { env: termEnv, windowsHide: true }, done);
        return;
      }
      if (selected.id === 'gitbash') {
        const child = spawn(selected.bin, [`--cd=${targetDir}`], { detached: true, stdio: 'ignore', env: termEnv });
        child.unref();
        done(null);
        return;
      }
      if (selected.id === 'pwsh' || selected.id === 'powershell') {
        const escaped = targetDir.replace(/'/g, "''");
        execFile('cmd.exe', ['/c', 'start', '', selected.bin, '-NoExit', '-Command', `Set-Location -LiteralPath '${escaped}'`], { env: termEnv, windowsHide: true }, done);
        return;
      }
      execFile('cmd.exe', ['/c', 'start', '', 'cmd.exe', '/K', `cd /d "${targetDir}"`], { env: termEnv, windowsHide: true }, done);
      return;
    }

    const argsMap = {
      'gnome-terminal': [`--working-directory=${targetDir}`],
      konsole: ['--workdir', targetDir],
      alacritty: ['--working-directory', targetDir],
      kitty: ['--directory', targetDir],
    };
    const child = spawn(selected.bin, argsMap[selected.id] || [], {
      cwd: targetDir,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    done(null);
  });
}

app.api('/api/term/terminals', async () => {
  const terminals = detectExternalTerminals().map(({ id, name }) => ({ id, name }));
  return { ok: true, terminals, defaultId: terminals[0]?.id || '' };
}, 'GET');

async function handleOpenExternal(data) {
  const session = data.id ? sessions.get(String(data.id)) : null;
  const targetDir = session?.cwd || await resolveCwd(data.workspace, data.conversationId);
  return launchExternalTerminal(String(data.terminalId || ''), targetDir);
}

app.api('/api/term/open-external', handleOpenExternal, 'POST');
app.api('/api/term/open-ghostty', handleOpenExternal, 'POST');

app.api('/api/term/open-url', async (data) => {
  const url = String(data.url || '').trim();
  if (!/^https?:\/\/\S+$/i.test(url)) {
    return { ok: false, error: '无效的链接地址' };
  }
  return new Promise((resolve) => {
    const cb = (err) => {
      if (err) resolve({ ok: false, error: err.message });
      else resolve({ ok: true, url });
    };
    if (process.platform === 'win32') {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, cb);
    } else if (process.platform === 'linux') {
      execFile('xdg-open', [url], cb);
    } else {
      execFile('open', [url], cb);
    }
  });
}, 'POST');

const UPDATE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let updateCheckMemCache = null;

function parseSemverTuple(raw) {
  const m = String(raw || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function compareSemver(a, b) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function readLocalPluginVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'plugin.json'), 'utf8'));
    return String(pkg?.version || '1.0.0').trim();
  } catch {
    return '1.0.0';
  }
}

async function fetchRemoteReleaseInfo(pluginDir) {
  const rawHeaders = { 'User-Agent': 'antigravity-plugins', 'Cache-Control': 'no-cache' };
  const apiHeaders = { 'User-Agent': 'antigravity-plugins', Accept: 'application/vnd.github+json' };
  try {
    const rawRes = await fetch(
      `https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/${pluginDir}/plugin.json?t=${Date.now()}`,
      { headers: rawHeaders, signal: AbortSignal.timeout(5000) }
    );
    if (rawRes.ok) {
      const json = await rawRes.json();
      const ver = String(json?.version || '').trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: '',
        };
      }
    }
  } catch {}
  try {
    const res = await fetch(
      `https://api.github.com/repos/RunAiWan/antigravity-plugins/contents/${pluginDir}/plugin.json?ref=main`,
      { headers: apiHeaders, signal: AbortSignal.timeout(5000) }
    );
    if (res.ok) {
      const json = await res.json();
      const content = json?.content ? Buffer.from(String(json.content).replace(/\s+/g, ''), 'base64').toString('utf8') : '';
      const parsed = content ? JSON.parse(content) : null;
      const ver = String(parsed?.version || '').trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: '',
        };
      }
    }
  } catch {}
  return null;
}

app.api('/api/plugin/check-update', async (data) => {
  const localVersion = readLocalPluginVersion();
  const force = Boolean(data?.force);
  const now = Date.now();
  if (!force && updateCheckMemCache && now - updateCheckMemCache.at < UPDATE_CACHE_TTL_MS) {
    return { ...updateCheckMemCache.data, localVersion, hasUpdate: compareSemver(updateCheckMemCache.data.remoteVersion, localVersion) > 0 };
  }
  const cachePath = join(homedir(), '.gemini', 'antigravity', 'cache', 'antigravity-plugins-update-ghostty-terminal.json');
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
        updateCheckMemCache = { at: Number(cached.at), data: out };
        return out;
      }
    } catch {}
  }
  const remote = await fetchRemoteReleaseInfo('ghostty-terminal');
  if (!remote) return { ok: false, localVersion, hasUpdate: false };
  const out = {
    ok: true,
    localVersion,
    remoteVersion: remote.remoteVersion,
    hasUpdate: compareSemver(remote.remoteVersion, localVersion) > 0,
    releaseUrl: remote.releaseUrl,
    notes: remote.notes,
  };
  updateCheckMemCache = { at: now, data: out };
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ at: now, ...remote }), 'utf8');
  } catch {}
  return out;
});

app.api('/api/plugin/apply-update', async () => {
  const repoDir = join(homedir(), '.antigravity-plugins');
  const winCmd = 'irm https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.ps1 | iex';
  const unixCmd = 'curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.sh | sh';
  const fallbackCmd = process.platform === 'win32' ? winCmd : unixCmd;
  const runGitCmd = (gitArgs, timeout = 30000) => new Promise((resolvePromise, rejectPromise) => {
    execFile('git', gitArgs, { timeout, windowsHide: true }, (err) => (err ? rejectPromise(err) : resolvePromise()));
  });
  try {
    if (existsSync(join(repoDir, '.git'))) {
      try {
        await runGitCmd(['-C', repoDir, 'pull', '--ff-only'], 30000);
      } catch {
        await runGitCmd(['-C', repoDir, 'fetch', '--depth', '1', 'origin', 'main'], 35000);
        await runGitCmd(['-C', repoDir, 'reset', '--hard', 'origin/main'], 15000);
      }
    } else {
      if (existsSync(repoDir)) {
        try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
      }
      await runGitCmd(['clone', '--depth', '1', 'https://github.com/RunAiWan/antigravity-plugins.git', repoDir], 45000);
    }
    const destRoot = join(homedir(), '.gemini', 'config', 'plugins');
    const src = join(repoDir, 'ghostty-terminal');
    const dest = join(destRoot, 'ghostty-terminal');
    const mainMjsPath = join(dest, 'sidecars', 'ghostty_terminal', 'main.mjs');
    const oldMainBuf = existsSync(mainMjsPath) ? readFileSync(mainMjsPath) : null;
    if (existsSync(src) && existsSync(dest)) {
      cpSync(src, dest, { recursive: true, force: true });
    }
    const newMainBuf = existsSync(mainMjsPath) ? readFileSync(mainMjsPath) : null;
    const backendChanged = Boolean(
      (oldMainBuf && !newMainBuf)
      || (!oldMainBuf && newMainBuf)
      || (oldMainBuf && newMainBuf && Buffer.compare(oldMainBuf, newMainBuf) !== 0)
    );
    updateCheckMemCache = null;
    const cachePath = join(homedir(), '.gemini', 'antigravity', 'cache', 'antigravity-plugins-update-ghostty-terminal.json');
    try { rmSync(cachePath, { force: true }); } catch {}
    const newVer = readLocalPluginVersion();
    if (backendChanged) {
      setTimeout(() => { try { process.exit(0); } catch {} }, 600);
      return { ok: true, updated: true, restarting: true, hotReload: false, version: newVer, message: `已更新至 v${newVer} 并触发后台服务重载，请关闭再重开终端面板（或重启 Antigravity）生效` };
    }
    return { ok: true, updated: true, restarting: false, hotReload: true, version: newVer, message: `已更新至 v${newVer}，正在自动刷新界面…` };
  } catch (err) {
    return { ok: false, needExternalCmd: true, command: fallbackCmd, error: err?.message || '自动更新失败，已复制更新命令到剪贴板，请在外部终端执行' };
  }
}, 'POST');

app.run().then((server) => {
  const port = server?.address?.()?.port;
  if (port) {
    startTopbarInjector(port, process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '');
  }
});
