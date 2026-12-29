import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve, toNamespacedPath } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const __dirname = dirname(fileURLToPath(import.meta.url));

export const WEBPACK_PRELOAD_PATH = join(__dirname, 'webpack_worktree_preload.cjs');
export const WIN_HIDE_PRELOAD_PATH = join(__dirname, 'win_hide_preload.cjs');

export function buildWinWorktreeTerminalEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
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

export function uriToPath(input) {
  if (!input || typeof input !== 'string') return '';
  const raw = input.replace(/^[\r\n]+|[\r\n]+$/g, '');
  let p = raw.trim();
  if (p.startsWith('file://')) {
    try {
      p = fileURLToPath(p);
    } catch {
      p = decodeURIComponent(p.replace(/^file:\/\//, ''));
      if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(p)) {
        p = p.slice(1);
      }
    }
    return p;
  }
  // 保留真实目录名自带的尾随空格（如 macOS 目录名末尾含空格），仅在原路径不存在时回退 trim 结果
  if (raw !== p && existsSync(raw)) {
    return raw;
  }
  return p;
}

export function samePath(a, b) {
  if (!a || !b) return false;
  const na = resolve(stripWinLongPrefix(uriToPath(String(a)))).normalize('NFC');
  const nb = resolve(stripWinLongPrefix(uriToPath(String(b)))).normalize('NFC');
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function fsPath(p) {
  return process.platform === 'win32' ? toNamespacedPath(p) : p;
}

export function stripWinLongPrefix(p) {
  if (process.platform !== 'win32' || !p) return p;
  if (p.startsWith('\\\\?\\UNC\\')) return '\\\\' + p.slice(8);
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

export function findExecutableInPath(names = []) {
  const pathDirs = String(process.env.PATH || '').split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of pathDirs) {
    for (const name of names) {
      for (const ext of exts) {
        const full = join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
        if (existsSync(full)) return full;
      }
    }
  }
  return '';
}

let cachedWinRegPath = { ts: 0, value: '' };

function expandWindowsEnvVars(rawPath: string): string {
  const envEntries = Object.entries(process.env);
  return String(rawPath || '').replace(/%([^%]+)%/g, (full, name) => {
    const lower = String(name).toLowerCase();
    const hit = envEntries.find(([k]) => k.toLowerCase() === lower);
    return (hit && hit[1]) ? hit[1] : full;
  });
}

export function readWindowsRegistryPath(): string[] {
  if (process.platform !== 'win32') return [];
  const now = Date.now();
  if (cachedWinRegPath.ts && now - cachedWinRegPath.ts < 300000) {
    return cachedWinRegPath.value ? cachedWinRegPath.value.split(';').filter(Boolean) : [];
  }
  const keys = [
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
    'HKCU\\Environment',
  ];
  const parts: string[] = [];
  for (const key of keys) {
    try {
      // Windows 中文系统下强制 chcp 65001 输出 UTF-8，避免含中文用户名的路径乱码
      const res = spawnSync('cmd.exe', ['/d', '/s', '/c', `"chcp 65001 >nul && reg.exe query "${key}" /v Path"`], {
        encoding: 'utf-8',
        timeout: 1500,
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const out = res.status === 0 ? String(res.stdout || '') : '';
      const m = String(out || '').match(/\bPath\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i);
      if (m && m[1]?.trim()) {
        for (const seg of expandWindowsEnvVars(m[1].trim()).split(';')) {
          const clean = seg.trim();
          if (clean) parts.push(clean);
        }
      }
    } catch {}
  }
  cachedWinRegPath = { ts: now, value: parts.join(';') };
  return parts;
}

export function buildExtraPath() {
  const home = homedir();
  const winRegEntries = process.platform === 'win32' ? readWindowsRegistryPath() : [];
  const entries = process.platform === 'win32'
    ? [
        join(home, '.local', 'bin'),
        join(home, 'scoop', 'shims'),
        process.env.APPDATA ? join(process.env.APPDATA, 'npm') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'claude') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'glab') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links') : '',
        process.env.ProgramFiles ? join(process.env.ProgramFiles, 'glab') : '',
        process.env.ProgramFiles ? join(process.env.ProgramFiles, 'GitLab CLI') : '',
        process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'glab') : '',
        process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'GitLab CLI') : '',
        process.env.ProgramData ? join(process.env.ProgramData, 'chocolatey', 'bin') : '',
        ...winRegEntries,
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')];
  const sep = process.platform === 'win32' ? ';' : delimiter;
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const raw of [...entries, ...(process.env.PATH || '').split(sep)]) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = process.platform === 'win32' ? clean.toLowerCase() : clean;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(clean);
  }
  return merged.join(sep);
}

export function findGlabBin() {
  if (process.platform !== 'win32') {
    for (const c of ['/opt/homebrew/bin/glab', '/usr/local/bin/glab', join(homedir(), '.local', 'bin', 'glab')]) {
      if (existsSync(c)) return c;
    }
    return 'glab';
  }
  const extraDirs = buildExtraPath().split(delimiter).map((s) => s.trim()).filter(Boolean);
  const seen = new Set();
  for (const dir of extraDirs) {
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const exe of ['glab.exe', 'glab.cmd', 'glab.bat']) {
      const full = join(dir, exe);
      try {
        if (existsSync(full)) return full;
      } catch {}
    }
  }
  return 'glab.exe';
}

export function findClaudeBin() {
  const home = homedir();
  const candidates = process.platform === 'win32'
    ? [
        process.env.APPDATA ? join(process.env.APPDATA, 'npm', 'claude.cmd') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'claude', 'claude.exe') : '',
        join(home, '.local', 'bin', 'claude.exe'),
      ]
    : [
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
        join(home, '.local', 'bin', 'claude'),
      ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return 'claude';
}

export const ztJsonFileCache = new Map();

export function readJsonSafe(filePath, { bypassCache = false } = {}) {
  if (!filePath) return null;
  const now = Date.now();
  const cached = ztJsonFileCache.get(filePath);
  // Windows NTFS + Defender 下避免高频轮询重复 stat/read 100KB+ JSON
  const statCooldownMs = process.platform === 'win32' ? 1500 : 300;
  if (!bypassCache && cached && now - cached.checkedAt < statCooldownMs) {
    return cached.data;
  }
  try {
    const st = statSync(filePath);
    if (!bypassCache && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      cached.checkedAt = now;
      return cached.data;
    }
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    ztJsonFileCache.set(filePath, { checkedAt: now, mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  } catch {
    ztJsonFileCache.delete(filePath);
    return null;
  }
}

export function writeJsonFileSafe(filePath, payload) {
  const jsonText = JSON.stringify(payload, null, 2);
  const writeOpts: any = process.platform === 'win32' ? { encoding: 'utf-8' } : { encoding: 'utf-8', mode: 0o600 };
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, jsonText, writeOpts);
    // Windows 下防杀毒软件/并发读取短暂占锁导致 EPERM/EBUSY，做小步重试原子替换
    let renamed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) {
          break;
        }
        // 短暂自旋等待句柄释放（<= 25ms）
        const until = Date.now() + 15 * (attempt + 1);
        while (Date.now() < until) {}
      }
    }
    if (!renamed) {
      try { unlinkSync(tmpPath); } catch {}
      writeFileSync(filePath, jsonText, writeOpts);
    }
    ztJsonFileCache.delete(filePath);
    return true;
  } catch {
    try { unlinkSync(tmpPath); } catch {}
    try {
      writeFileSync(filePath, jsonText, writeOpts);
      ztJsonFileCache.delete(filePath);
      return true;
    } catch {
      return false;
    }
  }
}

export async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runOne = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch {
        results[idx] = null;
      }
    }
  };
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, runOne);
  await Promise.all(workers);
  return results;
}

export function killChildTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {}
  }
  try { child.kill('SIGKILL'); } catch {}
}

export function decodeCliBuffer(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf || '');
  const utf8 = buf.toString('utf8');
  if (process.platform === 'win32' && utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {}
  }
  return utf8;
}

export function copyTextToOsClipboard(text) {
  return new Promise((resolve, reject) => {
    const str = String(text ?? '');
    let cmds;
    if (process.platform === 'darwin') {
      cmds = [['pbcopy', []]];
    } else if (process.platform === 'win32') {
      const psCmd = ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::InputEncoding=[System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())']];
      const clipCmd = ['clip.exe', []];
      cmds = /^[\x20-\x7e\t\r\n]+$/.test(str) ? [clipCmd, psCmd] : [psCmd, clipCmd];
    } else {
      cmds = [
        ['wl-copy', []],
        ['xclip', ['-selection', 'clipboard']],
        ['xsel', ['--clipboard', '--input']],
      ];
    }
    const tryNext = (idx) => {
      if (idx >= cmds.length) return reject(new Error('当前系统剪贴板命令不可用'));
      const [bin, args] = cmds[idx];
      let settled = false;
      let timer = null;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) tryNext(idx + 1);
        else resolve(true);
      };
      try {
        const child = spawn(bin, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        timer = setTimeout(() => {
          killChildTree(child);
          done(new Error('clipboard timeout'));
        }, 5000);
        child.on('error', () => done(new Error('spawn error')));
        child.on('close', (code) => done(code === 0 ? null : new Error(`exit ${code}`)));
        child.stdin.on('error', () => {});
        child.stdin.end(str, 'utf8');
      } catch (e) {
        done(e);
      }
    };
    tryNext(0);
  });
}

export function openUrlInBrowser(url) {
  if (!url) return;
  try {
    if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'win32') {
      // 使用 rundll32 直接调用系统协议处理器，避免 cmd.exe 闪黑框以及 & 符号被截断
      const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => {
        try {
          const escaped = String(url).replace(/%/g, '%%').replace(/&/g, '^&');
          spawn('cmd.exe', ['/d', '/c', 'start', '""', escaped], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }).unref();
        } catch {}
      });
      child.unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}
