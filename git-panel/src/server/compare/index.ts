import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep, toNamespacedPath } from 'node:path';
import { homedir } from 'node:os';
import { isSameGitUser, runGit } from '../git/core.js';

export function parseFirstChangedLineFromDiff(diffText) {
  const m = String(diffText || '').match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/m);
  if (!m) return 1;
  const line = Number.parseInt(m[1], 10);
  return Number.isFinite(line) && line > 0 ? line : 1;
}

export function findFirstConflictMarkerLine(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('<<<<<<<')) return i + 1;
  }
  return 1;
}

export async function readGitBlobSafe(repoRoot, spec) {
  try {
    const { stdout } = await runGit(repoRoot, ['show', spec]);
    return { ok: true, text: stdout };
  } catch {
    return { ok: false, text: '' };
  }
}

export function readWorktreeFileSafe(repoRoot, relFile, maxBytes = 256 * 1024) {
  const abs = resolve(repoRoot, relFile);
  const rootPrefix = resolve(repoRoot);
  if (abs !== rootPrefix && !abs.startsWith(rootPrefix + sep)) {
    throw new Error('非法文件路径');
  }
  // Windows 超长路径（>260 字符）需 \\?\ 前缀，否则 existsSync/readFileSync 直接 ENOENT
  const safeAbs = process.platform === 'win32' ? toNamespacedPath(abs) : abs;
  if (!existsSync(safeAbs)) return { exists: false, isBinary: false, truncated: false, text: '' };
  const st = statSync(safeAbs);
  if (st.isDirectory()) return { exists: false, isBinary: false, truncated: false, text: '' };
  const buf = readFileSync(safeAbs);
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  const isBinary = sample.includes(0);
  if (isBinary) return { exists: true, isBinary: true, truncated: false, text: '' };
  const truncated = buf.length > maxBytes;
  const slice = truncated ? buf.subarray(0, maxBytes) : buf;
  return { exists: true, isBinary: false, truncated, text: slice.toString('utf-8') };
}

export function isSafeGitRef(ref) {
  const s = String(ref || '').trim();
  if (!s || s.length > 200) return false;
  if (s.startsWith('-')) return false;
  if (/[\s\x00-\x1f\x7f~:?*[\]\\]/.test(s.replace(/[~^]/g, ''))) return false;
  if (s.includes('..') || s.includes('@{')) return false;
  return true;
}

export function formatRefShortLabel(ref) {
  if (ref === 'WORKTREE') return '工作区 (Worktree)';
  if (ref === 'INDEX') return '暂存区 (Index)';
  if (ref === 'EMPTY') return '空文件';
  if (/^[0-9a-f]{12,40}(\^\d*|~\d+)?$/i.test(ref)) {
    const suffix = ref.slice(ref.search(/[\^~]|$/));
    return ref.slice(0, 7) + suffix;
  }
  return ref;
}

export async function readCompareSide(repoRoot, ref, gitFile, rawFile, maxBytes) {
  if (ref === 'EMPTY') {
    return { ok: true, exists: false, isBinary: false, truncated: false, text: '', label: '空文件' };
  }
  if (ref === 'WORKTREE') {
    const wt = readWorktreeFileSafe(repoRoot, rawFile, maxBytes);
    return { ...wt, ok: wt.exists, label: wt.exists ? '工作区 (Worktree)' : '已删除 (工作区)' };
  }
  if (ref === 'INDEX') {
    const blob = await readGitBlobSafe(repoRoot, `:0:${gitFile}`);
    return {
      ok: blob.ok,
      exists: blob.ok,
      isBinary: blob.text.includes('\x00'),
      truncated: false,
      text: blob.text || '',
      label: blob.ok ? '暂存区 (Index)' : '暂存区 (无)',
    };
  }
  const blob = await readGitBlobSafe(repoRoot, `${ref}:${gitFile}`);
  const short = formatRefShortLabel(ref);
  return {
    ok: blob.ok,
    exists: blob.ok,
    isBinary: blob.text.includes('\x00'),
    truncated: false,
    text: blob.text || '',
    label: blob.ok ? short : `${short} (不存在)`,
  };
}

export function parsePorcelainBlame(stdout, currentUser) {
  const linesArr = String(stdout || '').split(/\r?\n/);
  const commits = {};
  const lines = [];
  let curHash = '';
  let curOrigLine = 0;
  let curFinalLine = 0;
  let meta = null;
  for (let i = 0; i < linesArr.length; i += 1) {
    const line = linesArr[i];
    if (!line) continue;
    if (line.startsWith('\t')) {
      if (curHash && curFinalLine > 0) {
        if (!commits[curHash] && meta) {
          const isUncommitted = /^0+$/.test(curHash);
          const author = isUncommitted ? (currentUser?.name || 'Unknown') : (meta.author || 'Unknown');
          const authorMail = isUncommitted ? (currentUser?.email || '') : (meta.authorMail || '');
          commits[curHash] = {
            hash: curHash,
            shortHash: isUncommitted ? '未提交' : curHash.slice(0, 7),
            uncommitted: isUncommitted,
            author,
            authorMail,
            authorTime: Number(meta.authorTime) || 0,
            summary: isUncommitted ? '未提交的更改' : (meta.summary || ''),
            isSelf: isUncommitted || isSameGitUser(author, authorMail, currentUser),
            filename: meta.filename || '',
          };
        }
        lines[curFinalLine - 1] = [curHash, curOrigLine];
      }
      curHash = '';
      meta = null;
      continue;
    }
    const headerM = line.match(/^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/);
    if (headerM) {
      curHash = headerM[1];
      curOrigLine = Number.parseInt(headerM[2], 10);
      curFinalLine = Number.parseInt(headerM[3], 10);
      meta = commits[curHash] ? null : { author: '', authorMail: '', authorTime: 0, summary: '', filename: '' };
      continue;
    }
    if (!meta) continue;
    if (line.startsWith('author ')) meta.author = line.slice(7).trim();
    else if (line.startsWith('author-mail ')) meta.authorMail = line.slice(12).replace(/^<|>$/g, '').trim();
    else if (line.startsWith('author-time ')) meta.authorTime = Number.parseInt(line.slice(12).trim(), 10) || 0;
    else if (line.startsWith('summary ')) meta.summary = line.slice(8).trim();
    else if (line.startsWith('filename ')) meta.filename = line.slice(9).trim();
  }
  return { commits, lines };
}

export function extractLineSnippetFromDiff(diffText, targetLine) {
  const all = String(diffText || '').split(/\r?\n/);
  const hunks = [];
  let cur = null;
  let oldLn = 0;
  let newLn = 0;
  for (const line of all) {
    const hm = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (hm) {
      if (cur) hunks.push(cur);
      oldLn = Number.parseInt(hm[1], 10);
      newLn = Number.parseInt(hm[3], 10);
      cur = { header: line, newStart: newLn, newEnd: newLn + Math.max(0, Number.parseInt(hm[4] ?? '1', 10) - 1), rows: [] };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      cur.rows.push({ type: 'add', line: newLn, text: line.slice(1) });
      newLn += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cur.rows.push({ type: 'del', line: oldLn, text: line.slice(1) });
      oldLn += 1;
    } else if (line.startsWith(' ')) {
      cur.rows.push({ type: 'ctx', line: newLn, text: line.slice(1) });
      oldLn += 1;
      newLn += 1;
    }
  }
  if (cur) hunks.push(cur);
  if (!hunks.length) return [];

  let chosen = null;
  if (targetLine > 0) {
    chosen = hunks.find((h) => h.rows.some((r) => r.type === 'add' && r.line === targetLine))
      || hunks.find((h) => targetLine >= h.newStart && targetLine <= h.newEnd);
  }
  if (!chosen) chosen = hunks[0];
  let centerIdx = chosen.rows.findIndex((r) => r.type === 'add' && r.line === targetLine);
  if (centerIdx < 0) centerIdx = chosen.rows.findIndex((r) => r.type !== 'ctx');
  if (centerIdx < 0) centerIdx = 0;
  const start = Math.max(0, centerIdx - 2);
  const end = Math.min(chosen.rows.length, start + 5);
  return chosen.rows.slice(start, end).map((r, idx) => ({
    ...r,
    isTarget: start + idx === centerIdx && targetLine > 0,
  }));
}

export function parseNumstatNewPath(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s.includes('=>')) return s;
  const braceM = s.match(/^(.*)\{([^{}]*?)\s*=>\s*([^{}]*?)\}(.*)$/);
  if (braceM) {
    return `${braceM[1]}${braceM[3]}${braceM[4]}`.replace(/\/+/g, '/').replace(/^\//, '');
  }
  const arrowIdx = s.lastIndexOf('=>');
  return arrowIdx >= 0 ? s.slice(arrowIdx + 2).trim() : s;
}

export function resolveAntigravityPortFile() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    const roamingPath = join(appData, 'Antigravity', 'DevToolsActivePort');
    if (existsSync(roamingPath)) return roamingPath;
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const localPath = join(localAppData, 'Antigravity', 'DevToolsActivePort');
    if (existsSync(localPath)) return localPath;
    return roamingPath;
  }
  if (process.platform === 'linux') {
    const cfg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
    return join(cfg, 'Antigravity', 'DevToolsActivePort');
  }
  return join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
}

export function connectCdpWs(wsUrl, timeoutMs = 1800): Promise<any> {
  const u = new URL(wsUrl);
  return new Promise<any>((resolvePromise, rejectPromise) => {
    const sock = net.createConnection(Number(u.port), u.hostname);
    const key = randomUUID().replace(/-/g, '').slice(0, 16);
    const wsKey = Buffer.from(key).toString('base64');
    let upgraded = false;
    let buf = Buffer.alloc(0);
    let nextId = 1;
    const pending = new Map();

    const timer = setTimeout(() => {
      sock.destroy();
      rejectPromise(new Error('CDP connect timeout'));
    }, timeoutMs);

    sock.on('connect', () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        upgraded = true;
        clearTimeout(timer);
        buf = buf.subarray(idx + 4);
        resolvePromise({
          call(method, params = {}) {
            const id = nextId++;
            const payload = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
            const mask = Buffer.from([
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
            ]);
            let hdr;
            if (payload.length < 126) {
              hdr = Buffer.from([0x81, 0x80 | payload.length]);
            } else if (payload.length < 65536) {
              hdr = Buffer.from([0x81, 0x80 | 126, (payload.length >> 8) & 255, payload.length & 255]);
            } else {
              hdr = Buffer.alloc(10);
              hdr[0] = 0x81;
              hdr[1] = 0x80 | 127;
              hdr.writeBigUInt64BE(BigInt(payload.length), 2);
            }
            const masked = Buffer.alloc(payload.length);
            for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i] ^ mask[i & 3];
            sock.write(Buffer.concat([hdr, mask, masked]));
            return new Promise((res, rej) => {
              const t = setTimeout(() => {
                pending.delete(id);
                rej(new Error('CDP call timeout'));
              }, timeoutMs);
              pending.set(id, { res, rej, t });
            });
          },
          close() {
            try { sock.end(); } catch {}
          },
        });
      }

      while (buf.length >= 2) {
        const b1 = buf[1] & 127;
        let offset = 2;
        let len = b1;
        if (b1 === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (b1 === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (buf.length < offset + len) break;
        const frame = buf.subarray(offset, offset + len);
        const opcode = buf[0] & 0x0f;
        buf = buf.subarray(offset + len);
        if (opcode === 8) {
          sock.end();
          break;
        }
        if (opcode === 1) {
          try {
            const msg = JSON.parse(frame.toString('utf8'));
            if (msg.id && pending.has(msg.id)) {
              const { res, t } = pending.get(msg.id);
              clearTimeout(t);
              pending.delete(msg.id);
              res(msg);
            }
          } catch {}
        }
      }
    });

    sock.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
  });
}

export function buildHostCompareScript(compareUrl, compareParams = null) {
  return `(() => {
    const URL_STR = ${JSON.stringify(compareUrl)};
    const PARAMS = ${JSON.stringify(compareParams)};
    const VERSION = 3;

    const parseUrlObj = (u) => {
      try { return new URL(u); } catch { return null; }
    };
    const isLightBg = (bg) => {
      if (!bg) return false;
      const m = String(bg).match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/i);
      if (m) return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 > 140;
      if (/^#([0-9a-f]{6})$/i.test(bg)) {
        const h = bg.slice(1);
        return (parseInt(h.slice(0, 2), 16) * 299 + parseInt(h.slice(2, 4), 16) * 587 + parseInt(h.slice(4, 6), 16) * 114) / 1000 > 140;
      }
      return false;
    };

    const parsed = parseUrlObj(URL_STR);
    const sp = parsed?.searchParams;
    const bgParam = PARAMS?.bg || sp?.get('bg') || '';
    const lightMode = isLightBg(bgParam);
    const boxBg = lightMode ? '#F8F8F8' : '#181818';
    const colorScheme = lightMode ? 'light' : 'dark';
    const targetOriginPath = parsed ? (parsed.origin + parsed.pathname) : '';
    const resolvedParams = PARAMS || {
      workspace: sp?.get('workspace') || '',
      file: sp?.get('file') || '',
      staged: sp?.get('staged') === '1',
      untracked: sp?.get('untracked') === '1',
      conflict: sp?.get('conflict') === '1',
      conflictView: sp?.get('conflictView') || 'ours-working',
      bg: bgParam,
      fg: sp?.get('fg') || '',
    };

    let st = document.getElementById('gb-host-compare-style');
    if (!st) {
      st = document.createElement('style');
      st.id = 'gb-host-compare-style';
      document.head.appendChild(st);
    }
    st.textContent = \`
        #gb-host-compare-mask {
          position: fixed;
          inset: 0;
          z-index: 99998;
          background: rgba(0, 0, 0, 0.58);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 12px;
          opacity: 0;
          visibility: hidden;
          pointer-events: none;
          will-change: opacity;
          transition: opacity 0.12s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0.12s;
        }
        #gb-host-compare-mask.open {
          opacity: 1;
          visibility: visible;
          pointer-events: auto;
          transition: opacity 0.14s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0s;
        }
        #gb-host-compare-box {
          width: min(1560px, 96vw);
          height: min(93vh, 980px);
          border-radius: 10px;
          border: 1px solid rgba(128, 128, 128, 0.28);
          box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52);
          overflow: hidden;
          background: \${boxBg};
          color-scheme: \${colorScheme};
          transform: translate3d(0, 6px, 0);
          opacity: 0;
          will-change: transform, opacity;
          backface-visibility: hidden;
          transition: transform 0.14s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.12s cubic-bezier(0.22, 1, 0.36, 1);
        }
        #gb-host-compare-mask.open #gb-host-compare-box {
          transform: translate3d(0, 0, 0);
          opacity: 1;
        }
        #gb-host-compare-frame {
          width: 100%;
          height: 100%;
          border: none;
          display: block;
          background: \${boxBg};
          color-scheme: \${colorScheme};
        }
      \`;

    let stateObj = window.__gbHostCompareState;
    if (!stateObj || stateObj.version !== VERSION) {
      const oldMask = document.getElementById('gb-host-compare-mask');
      if (oldMask) oldMask.remove();
      if (stateObj?.onMessage) window.removeEventListener('message', stateObj.onMessage);
      if (stateObj?.onKeydown) window.removeEventListener('keydown', stateObj.onKeydown);
      if (stateObj?.fallbackTimer) clearTimeout(stateObj.fallbackTimer);
      stateObj = {
        version: VERSION,
        booted: false,
        loadedOriginPath: '',
        pendingReqId: 0,
        fallbackTimer: null,
        onMessage: null,
        onKeydown: null,
      };
      window.__gbHostCompareState = stateObj;
    }

    let mask = document.getElementById('gb-host-compare-mask');
    let frame = document.getElementById('gb-host-compare-frame');
    const closeModal = () => {
      stateObj.pendingReqId += 1;
      if (stateObj.fallbackTimer) {
        clearTimeout(stateObj.fallbackTimer);
        stateObj.fallbackTimer = null;
      }
      mask?.classList.remove('open');
    };
    const revealIfCurrent = (reqId) => {
      if (reqId !== undefined && reqId !== '' && String(reqId) !== String(stateObj.pendingReqId)) return;
      if (stateObj.fallbackTimer) {
        clearTimeout(stateObj.fallbackTimer);
        stateObj.fallbackTimer = null;
      }
      if (mask && !mask.classList.contains('open')) {
        mask.classList.add('open');
      }
      try { frame?.contentWindow?.focus?.(); } catch {}
    };

    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'gb-host-compare-mask';
      mask.innerHTML = '<div id="gb-host-compare-box"><iframe id="gb-host-compare-frame" allowtransparency="true"></iframe></div>';
      document.body.appendChild(mask);
      frame = document.getElementById('gb-host-compare-frame');

      mask.addEventListener('mousedown', (e) => {
        if (e.target === mask) closeModal();
      });
      stateObj.onKeydown = (e) => {
        if (e.key === 'Escape' && mask.classList.contains('open')) closeModal();
      };
      window.addEventListener('keydown', stateObj.onKeydown);

      stateObj.onMessage = (e) => {
        const d = e.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'gb-compare-booted') {
          stateObj.booted = true;
        } else if (d.type === 'gb-compare-ready') {
          stateObj.booted = true;
          revealIfCurrent(d.reqId);
        } else if (d.type === 'gb-close-host-compare') {
          closeModal();
        } else if (d.type === 'gb-open-file-editor') {
          closeModal();
          const sidecarFrame = Array.from(document.querySelectorAll('iframe')).find(
            (f) => f.id !== 'gb-host-compare-frame' && f.src && (f.src.includes('git-panel') || f.src.includes('git-branches'))
          );
          if (sidecarFrame?.contentWindow) {
            sidecarFrame.contentWindow.postMessage(d, '*');
          }
        } else if (d.type === 'gb-compare-mutated') {
          const sidecarFrame = Array.from(document.querySelectorAll('iframe')).find(
            (f) => f.id !== 'gb-host-compare-frame' && f.src && (f.src.includes('git-panel') || f.src.includes('git-branches'))
          );
          if (sidecarFrame?.contentWindow) {
            sidecarFrame.contentWindow.postMessage(d, '*');
          }
        }
      };
      window.addEventListener('message', stateObj.onMessage);
    }

    const reqId = ++stateObj.pendingReqId;
    if (stateObj.fallbackTimer) {
      clearTimeout(stateObj.fallbackTimer);
      stateObj.fallbackTimer = null;
    }

    const canReuse = Boolean(
      frame &&
      frame.contentWindow &&
      stateObj.booted &&
      targetOriginPath &&
      stateObj.loadedOriginPath === targetOriginPath
    );

    if (canReuse) {
      try {
        frame.contentWindow.postMessage({ type: 'gb-open-compare', reqId, params: resolvedParams }, '*');
        stateObj.fallbackTimer = setTimeout(() => revealIfCurrent(reqId), 450);
        return true;
      } catch {}
    }

    stateObj.booted = false;
    stateObj.loadedOriginPath = targetOriginPath;
    if (frame) {
      let nextUrl = URL_STR;
      if (parsed) {
        parsed.searchParams.set('reqId', String(reqId));
        nextUrl = parsed.toString();
      }
      frame.src = nextUrl;
    }
    stateObj.fallbackTimer = setTimeout(() => revealIfCurrent(reqId), 650);
    return true;
  })()`;
}

export let cachedCompareCdpWsUrl = '';

export function get_cachedCompareCdpWsUrl(): any { return cachedCompareCdpWsUrl; }
export function set_cachedCompareCdpWsUrl(v: any): void { cachedCompareCdpWsUrl = v; }
