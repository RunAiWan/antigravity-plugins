import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function resolvePortFiles() {
  const candidates = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(appData, 'Antigravity', 'DevToolsActivePort'),
      path.join(localAppData, 'Antigravity', 'DevToolsActivePort'),
    );
  } else if (process.platform === 'linux') {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    candidates.push(
      path.join(cfg, 'Antigravity', 'DevToolsActivePort'),
      path.join(os.homedir(), '.config', 'Antigravity', 'DevToolsActivePort'),
    );
  } else {
    candidates.push(path.join(os.homedir(), 'Library/Application Support/Antigravity/DevToolsActivePort'));
  }

  const seen = new Set();
  const existing = [];
  for (const file of candidates) {
    if (!file || seen.has(file)) continue;
    seen.add(file);
    try {
      const st = fs.statSync(file);
      if (st.isFile()) existing.push({ file, mtimeMs: st.mtimeMs || 0 });
    } catch {}
  }
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return existing.map((x) => x.file);
}

const INJECT_VERSION = '15';

function connectWS(wsUrl) {
  const u = new URL(wsUrl);
  const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port: Number(u.port) });
    const key = crypto.randomBytes(16).toString('base64');
    let upgraded = false;
    let buf = Buffer.alloc(0);
    let nextId = 1;
    const pending = new Map();

    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('WS connect timeout'));
    }, 4000);

    sock.on('connect', () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const headText = buf.subarray(0, idx).toString('utf8');
        if (!/^HTTP\/1\.1\s+101\b/i.test(headText)) {
          clearTimeout(timer);
          sock.destroy();
          reject(new Error('WS upgrade failed'));
          return;
        }
        upgraded = true;
        clearTimeout(timer);
        buf = buf.subarray(idx + 4);
        resolve({
          call(method, params = {}) {
            const id = nextId++;
            const payload = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
            const mask = crypto.randomBytes(4);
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
            for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
            sock.write(Buffer.concat([hdr, mask, masked]));
            return new Promise((res, rej) => {
              const t = setTimeout(() => {
                pending.delete(id);
                rej(new Error('CDP call timeout'));
              }, 4000);
              pending.set(id, {
                res: (v) => { clearTimeout(t); res(v); },
                rej: (e) => { clearTimeout(t); rej(e); },
              });
            });
          },
          close() { sock.end(); },
        });
      }
      while (buf.length >= 2) {
        let len = buf[1] & 127;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) break;
        const opcode = buf[0] & 0x0f;
        const data = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (opcode === 8) {
          sock.end();
          break;
        }
        try {
          const msg = JSON.parse(data.toString('utf8'));
          if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) p.rej(msg.error);
            else p.res(msg.result);
          }
        } catch {}
      }
    });

    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function buildInjectScript(port, token) {
  const fallbackUrl = `plugin://ghostty-terminal--ghostty_terminal-${port}/?token=${encodeURIComponent(token || '')}`;
  return `(() => {
    const VER = ${JSON.stringify(INJECT_VERSION)};
    window.__agyGhosttyFallbackUrl = ${JSON.stringify(fallbackUrl)};

    function resolvePluginUrl() {
      const cidMatch = location.pathname.match(/\\/c\\/([a-z0-9-]+)/i);
      const currentCid = cidMatch ? cidMatch[1] : '';
      const existing = Array.from(document.querySelectorAll('iframe')).find(
        (f) => f.id !== 'gt-float-iframe' && f.src && f.src.startsWith('plugin://ghostty-terminal--')
      );
      if (existing) {
        if (!currentCid) return existing.src;
        try {
          const u = new URL(existing.src);
          if (u.searchParams.get('conversationId') !== currentCid) {
            u.searchParams.delete('workspace');
            u.searchParams.set('conversationId', currentCid);
          }
          return u.toString();
        } catch {
          return existing.src;
        }
      }
      const base = window.__agyGhosttyFallbackUrl || '';
      return currentCid ? base + '&conversationId=' + currentCid : base;
    }

    function ensurePopover() {
      let box = document.getElementById('gt-float-box');
      if (box) return box;

      if (!document.getElementById('gt-float-style')) {
        const st = document.createElement('style');
        st.id = 'gt-float-style';
        st.textContent = \`
          #gt-float-box {
            box-sizing: border-box;
            position: fixed;
            top: 44px;
            right: 16px;
            width: 680px;
            height: 440px;
            min-width: 380px;
            min-height: 240px;
            max-width: calc(100vw - 16px);
            max-height: calc(100vh - 52px);
            background: #18181c;
            border: 1px solid rgba(255, 255, 255, 0.11);
            border-radius: 8px;
            box-shadow: 0 6px 16px -9px rgba(0, 0, 0, 0.48), 0 9px 28px 0 rgba(0, 0, 0, 0.36), 0 12px 48px 16px rgba(0, 0, 0, 0.24);
            font-family: v-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
            display: none;
            flex-direction: column;
            overflow: hidden;
            z-index: 99999;
            opacity: 0;
            transform: translateY(-6px) scale(0.985);
            transform-origin: top right;
            transition:
              opacity 0.18s cubic-bezier(0.4, 0, 0.2, 1),
              transform 0.18s cubic-bezier(0.4, 0, 0.2, 1),
              display 0.18s allow-discrete;
          }
          @starting-style {
            #gt-float-box.open {
              opacity: 0;
              transform: translateY(-6px) scale(0.985);
            }
          }
          #gt-float-box.open {
            display: flex;
            opacity: 1;
            transform: translateY(0) scale(1);
          }
          #gt-float-box.dragging #gt-float-iframe {
            pointer-events: none;
          }
          body.gt-float-interacting iframe,
          body.gt-float-interacting webview {
            pointer-events: none !important;
          }
          #gt-float-drag-shield {
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            display: none;
            background: transparent;
            user-select: none;
          }
          #gt-float-drag-shield.active {
            display: block;
          }
          .gt-resize-handle {
            position: absolute;
            z-index: 10;
          }
          .gt-resize-w {
            top: 36px;
            left: 0;
            bottom: 10px;
            width: 6px;
            cursor: ew-resize;
          }
          .gt-resize-e {
            top: 36px;
            right: 0;
            bottom: 10px;
            width: 6px;
            cursor: ew-resize;
          }
          .gt-resize-s {
            left: 10px;
            right: 10px;
            bottom: 0;
            height: 6px;
            cursor: ns-resize;
          }
          .gt-resize-sw {
            left: 0;
            bottom: 0;
            width: 12px;
            height: 12px;
            cursor: nesw-resize;
          }
          .gt-resize-se {
            right: 0;
            bottom: 0;
            width: 12px;
            height: 12px;
            cursor: nwse-resize;
          }
          #gt-float-header {
            height: 36px;
            padding: 0 12px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            background: #141418;
            border-bottom: 1px solid rgba(255, 255, 255, 0.09);
            color: rgba(255, 255, 255, 0.86);
            font-size: 12.5px;
            font-weight: 500;
            user-select: none;
            cursor: move;
            flex-shrink: 0;
          }
          #gt-float-title {
            display: flex;
            align-items: center;
            gap: 6px;
          }
          .gt-float-hbtns {
            display: flex;
            align-items: center;
            gap: 4px;
          }
          .gt-float-hbtn {
            width: 24px;
            height: 24px;
            border: none;
            border-radius: 4px;
            background: transparent;
            color: rgba(255, 255, 255, 0.56);
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-size: 13px;
            transition: background-color 0.2s cubic-bezier(0.4, 0, 0.2, 1), color 0.2s cubic-bezier(0.4, 0, 0.2, 1);
          }
          .gt-float-hbtn:hover {
            background: rgba(255, 255, 255, 0.09);
            color: rgba(255, 255, 255, 0.92);
          }
          #gt-float-close:hover {
            background: rgba(232, 128, 128, 0.16);
            color: #e88080;
          }
          #gt-float-iframe {
            flex: 1;
            width: 100%;
            height: 100%;
            border: none;
            background: #1e1e2e;
          }
          #gt-float-loading {
            position: absolute;
            top: 36px;
            left: 0;
            right: 0;
            bottom: 0;
            background: #1e1e2e;
            display: none;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 10px;
            color: rgba(255, 255, 255, 0.62);
            font-size: 12px;
            z-index: 5;
            pointer-events: none;
          }
          #gt-float-box.loading #gt-float-loading {
            display: flex;
          }
          .gt-float-spinner {
            width: 20px;
            height: 20px;
            border: 2px solid rgba(255, 255, 255, 0.12);
            border-top-color: #70c0e8;
            border-radius: 50%;
            animation: gt-spin 0.75s linear infinite;
          }
          @keyframes gt-spin {
            to { transform: rotate(360deg); }
          }
        \`;
        document.head.appendChild(st);
      }

      box = document.createElement('div');
      box.id = 'gt-float-box';
      box.innerHTML = \`
        <div id="gt-float-header">
          <div id="gt-float-title">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#70c0e8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="4 17 10 11 4 5"></polyline>
              <line x1="12" y1="19" x2="20" y2="19"></line>
            </svg>
            <span>终端 (Ghostty)</span>
          </div>
          <div class="gt-float-hbtns">
            <button id="gt-float-max" class="gt-float-hbtn" title="放大/还原">⛶</button>
            <button id="gt-float-close" class="gt-float-hbtn" title="收起">✕</button>
          </div>
        </div>
        <iframe id="gt-float-iframe" allow="clipboard-read; clipboard-write"></iframe>
        <div id="gt-float-loading">
          <div class="gt-float-spinner"></div>
          <span>正在加载终端...</span>
        </div>
        <div class="gt-resize-handle gt-resize-w" data-dir="w"></div>
        <div class="gt-resize-handle gt-resize-e" data-dir="e"></div>
        <div class="gt-resize-handle gt-resize-s" data-dir="s"></div>
        <div class="gt-resize-handle gt-resize-sw" data-dir="sw"></div>
        <div class="gt-resize-handle gt-resize-se" data-dir="se"></div>
      \`;
      document.body.appendChild(box);

      const STORE_KEY = 'agy_ghostty_float_rect_v1';
      function saveRect() {
        try {
          const r = box.getBoundingClientRect();
          if (r.width >= 380 && r.height >= 240) {
            localStorage.setItem(STORE_KEY, JSON.stringify({
              left: Math.round(r.left),
              top: Math.round(r.top),
              width: Math.round(r.width),
              height: Math.round(r.height),
            }));
          }
        } catch {}
      }
      try {
        const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
        if (saved && saved.width && saved.height) {
          box.style.right = 'auto';
          box.style.left = Math.max(8, Math.min(window.innerWidth - 200, saved.left)) + 'px';
          box.style.top = Math.max(36, Math.min(window.innerHeight - 120, saved.top)) + 'px';
          box.style.width = Math.min(window.innerWidth - 24, saved.width) + 'px';
          box.style.height = Math.min(window.innerHeight - 56, saved.height) + 'px';
        }
      } catch {}

      const iframeEl = document.getElementById('gt-float-iframe');
      if (iframeEl) {
        iframeEl.addEventListener('load', () => {
          box.classList.remove('loading');
        });
      }

      const closeBtn = document.getElementById('gt-float-close');
      closeBtn.addEventListener('click', () => {
        box.classList.remove('open');
        const btn = document.getElementById('gt-topbar-term-btn');
        if (btn) btn.style.backgroundColor = '';
      });

      const maxBtn = document.getElementById('gt-float-max');
      let preMaxRect = null;
      maxBtn.addEventListener('click', () => {
        if (!preMaxRect) {
          const r = box.getBoundingClientRect();
          preMaxRect = { left: r.left, top: r.top, width: r.width, height: r.height };
          box.style.right = 'auto';
          box.style.left = '24px';
          box.style.top = '44px';
          box.style.width = (window.innerWidth - 48) + 'px';
          box.style.height = (window.innerHeight - 68) + 'px';
        } else {
          box.style.right = 'auto';
          box.style.left = preMaxRect.left + 'px';
          box.style.top = preMaxRect.top + 'px';
          box.style.width = preMaxRect.width + 'px';
          box.style.height = preMaxRect.height + 'px';
          preMaxRect = null;
          saveRect();
        }
      });

      const header = document.getElementById('gt-float-header');
      let drag = null;
      let resize = null;
      const resizeCursorMap = {
        w: 'ew-resize',
        e: 'ew-resize',
        s: 'ns-resize',
        sw: 'nesw-resize',
        se: 'nwse-resize',
      };

      function ensureDragShield() {
        let shield = document.getElementById('gt-float-drag-shield');
        if (!shield) {
          shield = document.createElement('div');
          shield.id = 'gt-float-drag-shield';
          document.body.appendChild(shield);
        }
        return shield;
      }

      function beginInteraction(cursor) {
        box.classList.add('dragging');
        document.body.classList.add('gt-float-interacting');
        const shield = ensureDragShield();
        shield.style.cursor = cursor || 'default';
        shield.classList.add('active');
      }

      function endInteraction() {
        if (drag || resize) {
          box.classList.remove('dragging');
          saveRect();
        }
        document.body.classList.remove('gt-float-interacting');
        document.getElementById('gt-float-drag-shield')?.classList.remove('active');
        drag = null;
        resize = null;
      }

      header.addEventListener('mousedown', (e) => {
        if (e.target.closest('.gt-float-hbtn')) return;
        const rect = box.getBoundingClientRect();
        drag = { sx: e.clientX, sy: e.clientY, left: rect.left, top: rect.top };
        preMaxRect = null;
        beginInteraction('move');
        box.style.right = 'auto';
        box.style.left = rect.left + 'px';
        box.style.top = rect.top + 'px';
        e.preventDefault();
      });

      box.querySelectorAll('.gt-resize-handle').forEach((handle) => {
        handle.addEventListener('mousedown', (e) => {
          const rect = box.getBoundingClientRect();
          const dir = handle.getAttribute('data-dir') || '';
          resize = {
            dir,
            sx: e.clientX,
            sy: e.clientY,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          };
          preMaxRect = null;
          beginInteraction(resizeCursorMap[dir] || 'default');
          box.style.right = 'auto';
          box.style.left = rect.left + 'px';
          box.style.top = rect.top + 'px';
          e.preventDefault();
          e.stopPropagation();
        });
      });

      const onMouseMove = (e) => {
        if (drag) {
          const nx = Math.max(8, Math.min(window.innerWidth - 120, drag.left + e.clientX - drag.sx));
          const ny = Math.max(36, Math.min(window.innerHeight - 80, drag.top + e.clientY - drag.sy));
          box.style.left = nx + 'px';
          box.style.top = ny + 'px';
        } else if (resize) {
          const dx = e.clientX - resize.sx;
          const dy = e.clientY - resize.sy;
          let left = resize.left;
          let width = resize.width;
          let height = resize.height;

          if (resize.dir.includes('w')) {
            const nextW = Math.max(380, Math.min(resize.left + resize.width - 8, resize.width - dx));
            left = resize.left + (resize.width - nextW);
            width = nextW;
          }
          if (resize.dir.includes('e')) {
            width = Math.max(380, Math.min(window.innerWidth - resize.left - 8, resize.width + dx));
          }
          if (resize.dir.includes('s')) {
            height = Math.max(240, Math.min(window.innerHeight - resize.top - 16, resize.height + dy));
          }

          box.style.left = left + 'px';
          box.style.width = width + 'px';
          box.style.height = height + 'px';
        }
      };
      const onMouseUp = () => endInteraction();
      const onWindowBlur = () => endInteraction();

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
      window.addEventListener('blur', onWindowBlur);
      box.__gtCleanupInteraction = () => {
        endInteraction();
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('blur', onWindowBlur);
        document.getElementById('gt-float-drag-shield')?.remove();
      };

      return box;
    }

    function closePopover() {
      const box = document.getElementById('gt-float-box');
      if (box) box.classList.remove('open');
      const btn = document.getElementById('gt-topbar-term-btn');
      if (btn) btn.style.backgroundColor = '';
    }

    function togglePopover() {
      const box = ensurePopover();
      const iframe = document.getElementById('gt-float-iframe');
      const btn = document.getElementById('gt-topbar-term-btn');
      const opening = !box.classList.contains('open');
      if (opening) {
        const nextUrl = resolvePluginUrl();
        if (nextUrl && iframe.getAttribute('src') !== nextUrl) {
          box.classList.add('loading');
          iframe.setAttribute('src', nextUrl);
        }
        box.classList.add('open');
        if (btn) btn.style.backgroundColor = 'color-mix(in srgb, currentColor 12%, transparent)';
        setTimeout(() => {
          try { iframe.contentWindow?.focus?.(); } catch {}
        }, 50);
      } else {
        box.classList.remove('open');
        if (btn) btn.style.backgroundColor = '';
      }
    }

    const FALLBACK_BTN_CLASS =
      'agy-button agy-button-sm inline-flex items-center font-medium transition-colors select-none outline-none cursor-pointer justify-center disabled:opacity-50 bg-transparent text-muted-foreground hover:text-foreground hover:bg-secondary focus-visible:text-foreground focus-visible:bg-secondary h-7 text-base rounded-md gap-1.5 px-2 whitespace-nowrap !text-compact !font-normal text-secondary-foreground';

    function isElVisible(el) {
      if (!el || !el.isConnected) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function pickVisible(list) {
      return list.find((el) => isElVisible(el)) || list[0] || null;
    }

    function findAnchor() {
      const openIdeCandidates = [
        ...document.querySelectorAll('button[data-testid="open-editor-single"]'),
        ...Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => {
          if (b.id === 'gt-topbar-term-btn') return false;
          const t = b.textContent || '';
          return t.includes('打开 IDE') || t.includes('Open IDE');
        }),
      ];
      const openIde = pickVisible(openIdeCandidates);
      if (openIde && openIde.parentElement) {
        return { parent: openIde.parentElement, className: openIde.className || FALLBACK_BTN_CLASS };
      }

      // 「打开 IDE」按钮未渲染时（如面板较窄、无工作区或页面切换过渡期），
      // 回退到同一对话顶栏工具组中的常驻按钮（更多操作 / 切换概览面板）
      const toolbarBtnCandidates = [
        ...document.querySelectorAll('button[data-testid="titlebar-more-actions"], button[data-testid="toggle-overview-panel"]'),
        ...Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => {
          if (b.id === 'gt-topbar-term-btn') return false;
          const a = (b.getAttribute && (b.getAttribute('aria-label') || b.getAttribute('title'))) || '';
          return (
            a.includes('更多操作') ||
            a.includes('More actions') ||
            a.includes('切换概览面板') ||
            a.includes('Toggle overview')
          );
        }),
      ];
      const toolbarBtn = pickVisible(toolbarBtnCandidates);
      if (toolbarBtn && toolbarBtn.parentElement) {
        return { parent: toolbarBtn.parentElement, className: FALLBACK_BTN_CLASS };
      }

      // 第三层兜底：直接定位顶栏工具区容器（兼容无工作区首页、窄窗、或未来按钮文案变更）
      const toolbarHost = pickVisible([
        ...document.querySelectorAll('[data-testid="pane-titlebar-toolbar"]'),
        ...document.querySelectorAll('[data-testid="title-menu-bar"]'),
      ]);
      if (toolbarHost) {
        const innerGroup = Array.from(toolbarHost.children).find(
          (c) => c.tagName === 'DIV' && isElVisible(c),
        );
        return { parent: innerGroup || toolbarHost, className: FALLBACK_BTN_CLASS };
      }
      return null;
    }

    function mountTopbarButton() {
      const anchor = findAnchor();
      if (!anchor) return false;
      const parent = anchor.parent;
      const existing = document.getElementById('gt-topbar-term-btn');
      if (existing) {
        if (existing.parentElement !== parent) {
          parent.insertBefore(existing, parent.firstChild);
        }
        return isElVisible(existing);
      }

      const btn = document.createElement('button');
      btn.id = 'gt-topbar-term-btn';
      btn.type = 'button';
      btn.title = '打开/收起悬浮终端';
      btn.setAttribute('data-no-drag', '');
      btn.className = anchor.className;
      btn.style.flexShrink = '0';
      btn.innerHTML = \`
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">
          <polyline points="4 17 10 11 4 5"></polyline>
          <line x1="12" y1="19" x2="20" y2="19"></line>
        </svg>
        <span>终端</span>
      \`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePopover();
      });
      parent.insertBefore(btn, parent.firstChild);
      return true;
    }

    if (window.__agyGhosttyTopbarVer === VER) {
      mountTopbarButton();
      const box = document.getElementById('gt-float-box');
      const iframe = document.getElementById('gt-float-iframe');
      if (box && iframe && box.classList.contains('open')) {
        const nextUrl = resolvePluginUrl();
        if (nextUrl && iframe.getAttribute('src') !== nextUrl) {
          box.classList.add('loading');
          iframe.setAttribute('src', nextUrl);
        }
      }
      return 'already-mounted';
    }
    if (typeof window.__agyGhosttyTopbarCleanup === 'function') {
      try { window.__agyGhosttyTopbarCleanup(); } catch {}
    }
    window.__agyGhosttyTopbarVer = VER;
    document.getElementById('gt-float-box')?.__gtCleanupInteraction?.();
    document.getElementById('gt-topbar-term-btn')?.remove();
    document.getElementById('gt-float-box')?.remove();
    document.getElementById('gt-float-drag-shield')?.remove();
    document.getElementById('gt-float-style')?.remove();
    document.body.classList.remove('gt-float-interacting');

    mountTopbarButton();
    let lastPath = location.pathname;
    const onRouteCheck = () => {
      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        closePopover();
      }
    };
    const ensureMounted = () => {
      const btn = document.getElementById('gt-topbar-term-btn');
      if (!btn || !btn.isConnected || !isElVisible(btn)) {
        mountTopbarButton();
      }
      onRouteCheck();
    };
    let rafId = 0;
    const scheduleCheck = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        ensureMounted();
      });
    };
    const obs = new MutationObserver(scheduleCheck);
    obs.observe(document.body, { childList: true, subtree: true });
    const guardTimer = setInterval(ensureMounted, 2500);
    window.addEventListener('popstate', scheduleCheck);
    window.addEventListener('resize', scheduleCheck);
    window.__agyGhosttyTopbarCleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      clearInterval(guardTimer);
      obs.disconnect();
      window.removeEventListener('popstate', scheduleCheck);
      window.removeEventListener('resize', scheduleCheck);
      document.getElementById('gt-float-box')?.__gtCleanupInteraction?.();
    };
    return 'installed';
  })()`;
}

function isExcludedTargetUrl(url) {
  const u = String(url || '').trim().toLowerCase();
  if (!u) return true;
  return (
    u.startsWith('devtools://') ||
    u.startsWith('data:') ||
    u.startsWith('about:') ||
    u.startsWith('chrome-extension://') ||
    u.startsWith('plugin://') ||
    u.startsWith('blob:')
  );
}

async function fetchActiveTargets() {
  const portFiles = resolvePortFiles();
  const seenPorts = new Set();
  for (const portFile of portFiles) {
    let cdpPort = '';
    try {
      cdpPort = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0].trim();
    } catch {
      continue;
    }
    if (!cdpPort || !/^\d+$/.test(cdpPort) || seenPorts.has(cdpPort)) continue;
    seenPorts.add(cdpPort);

    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) continue;
      const targets = await res.json();
      if (Array.isArray(targets)) return targets;
    } catch {
      // 当前文件可能是残留死端口，继续尝试下一个候选文件
    }
  }
  return [];
}

export function startTopbarInjector(port, token) {
  const expectedFallbackUrl = `plugin://ghostty-terminal--ghostty_terminal-${port}/?token=${encodeURIComponent(token || '')}`;
  let ticking = false;

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const targets = await fetchActiveTargets();
      if (!targets.length) return;

      const allPages = targets.filter(
        (t) => t.type === 'page' && t.webSocketDebuggerUrl && !isExcludedTargetUrl(t.url),
      );
      const localHttpPages = allPages.filter((t) =>
        /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])\b/i.test(t.url || ''),
      );
      const pages = localHttpPages.length ? localHttpPages : allPages;

      for (const page of pages) {
        let ws = null;
        try {
          ws = await connectWS(page.webSocketDebuggerUrl);
          const probe = await ws.call('Runtime.evaluate', {
            expression: `(() => {
              const btn = document.getElementById('gt-topbar-term-btn');
              if (!btn || !btn.isConnected) return false;
              const r = btn.getBoundingClientRect();
              return window.__agyGhosttyTopbarVer === ${JSON.stringify(INJECT_VERSION)}
                && window.__agyGhosttyFallbackUrl === ${JSON.stringify(expectedFallbackUrl)}
                && r.width > 0 && r.height > 0;
            })()`,
            returnByValue: true,
          });
          if (!probe?.result?.value) {
            await ws.call('Runtime.evaluate', {
              expression: buildInjectScript(port, token),
              returnByValue: true,
            });
          }
        } catch {
          // retry on next tick
        } finally {
          try { ws?.close(); } catch {}
        }
      }
    } finally {
      ticking = false;
    }
  }

  tick();
  setTimeout(tick, 1200);
  setTimeout(tick, 2800);
  setInterval(tick, 3000);
}
