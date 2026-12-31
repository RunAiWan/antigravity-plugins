/**
 * SevMind plugin-frame bridge for git-panel.
 *
 * Installed synchronously before the Vue app mounts when running inside a SevMind panel
 * (`window.sevmind` is injected by SevMind's frame shell). It provides the small `window.sidecar`
 * surface the existing client already speaks:
 *   - `sidecar.fetch(path, init)` → forwarded to the plugin worker via `sevmind.plugin.request('api')`
 *   - `sidecar.workspaceUris` / `onWorkspaceChange` → focused SevMind workspace path (+ same-project siblings)
 *   - `sidecar.ui.toggleAuxPane` → opens files in SevMind's own editor (`editor.open`)
 *   - `sidecar.agent.sendMessage` → launches the agent in SevMind for that workspace
 *
 * Under Antigravity `window.sevmind` is absent, so this module does nothing and the host's
 * original `window.sidecar` stays in charge.
 */

interface SevMindFrameApi {
  plugin?: {
    request(name: string, input?: any, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<any>;
  };
  host?: { has(method: string): boolean };
  on?(event: string, handler: (payload: any) => void): { dispose(): void };
  locale?: string;
  shell?: { openExternal(url: string): Promise<{ opened: boolean }> };
}

interface SevMindContext {
  path?: string;
  workspacePath?: string;
  workspacePaths?: string[];
  branch?: string;
  displayName?: string;
  error?: string;
}

const REQUEST_TIMEOUT_MS = 120_000;
const CHUNK_TIMEOUT_MS = 30_000;

function getSevMind(): SevMindFrameApi | undefined {
  return (window as any).sevmind as SevMindFrameApi | undefined;
}

export function isSevMindFrame(): boolean {
  const sevmind = getSevMind();
  return Boolean(sevmind?.plugin?.request);
}

export function installSevMindBridge(): void {
  if (!isSevMindFrame()) return;
  // Never replace an actual host bridge (e.g. Antigravity sidecar).
  if (window.sidecar && typeof (window.sidecar as any).fetch === 'function') return;

  const sevmind = getSevMind()!;
  const workspaceUris: string[] = [];
  const workspaceListeners = new Set<(uris: string[]) => void>();
  let contextLoaded = false;
  let refreshing = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryCount = 0;

  const request = async (name: string, input?: any, timeoutMs = REQUEST_TIMEOUT_MS): Promise<any> => {
    const plugin = sevmind.plugin;
    if (!plugin?.request) throw new Error('SevMind plugin bridge unavailable');
    return await plugin.request(name, input, { timeoutMs });
  };

  const notify = (): void => {
    const snapshot = [...workspaceUris];
    for (const listener of Array.from(workspaceListeners)) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error('[git-panel] workspace listener failed', err);
      }
    }
  };

  const scheduleRetry = (): void => {
    if (retryTimer || contextLoaded) return;
    if (retryCount++ > 25) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void refreshContext();
    }, 1200);
  };

  const refreshContext = async (): Promise<void> => {
    if (refreshing) return;
    refreshing = true;
    try {
      const ctx = (await request('context', undefined, 15_000)) as SevMindContext | null;
      if (ctx && typeof ctx === 'object' && ctx.error) {
        // Real bridge/worker failure: keep the last known workspace and retry.
        scheduleRetry();
        return;
      }
      // `null` is a valid answer: no SevMind workspace is focused (e.g. all projects were removed).
      const next: string[] = [];
      if (ctx) {
        const primary = String(ctx.path || ctx.workspacePath || '').trim();
        if (primary) next.push(primary);
        if (Array.isArray(ctx.workspacePaths)) {
          for (const raw of ctx.workspacePaths) {
            const p = String(raw || '').trim();
            if (p && !next.includes(p)) next.push(p);
          }
        }
      }
      const changed =
        next.length !== workspaceUris.length || next.some((p, idx) => workspaceUris[idx] !== p);
      workspaceUris.splice(0, workspaceUris.length, ...next);
      contextLoaded = true;
      retryCount = 0;
      if (changed || next.length === 0) notify();
    } catch {
      scheduleRetry();
    } finally {
      refreshing = false;
    }
  };

  const fetchThroughWorker = async (path: string, init?: RequestInit): Promise<any> => {
    const method = String(init?.method || 'GET').toUpperCase();
    const url = new URL(path, 'http://sevmind.local');
    const data: Record<string, any> = {};
    url.searchParams.forEach((value, key) => {
      data[key] = value;
    });
    if (init?.body != null && method !== 'GET' && method !== 'HEAD') {
      try {
        const raw = typeof init.body === 'string' ? init.body : String(init.body);
        const parsed = raw ? JSON.parse(raw) : {};
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          Object.assign(data, parsed);
        }
      } catch {
        // Ignore malformed bodies; handlers will report missing fields.
      }
    }
    let result = await request('api', { path: url.pathname, method, data }, REQUEST_TIMEOUT_MS);
    if (result && typeof result === 'object' && typeof result.__sevmindChunked === 'string') {
      const id = String(result.__sevmindChunked);
      const parts = Number(result.parts) || 0;
      let joined = '';
      for (let i = 0; i < parts; i += 1) {
        const part = await request('api.chunk', { id, index: i }, CHUNK_TIMEOUT_MS);
        if (typeof part !== 'string') throw new Error('后台响应分片读取失败');
        joined += part;
      }
      result = JSON.parse(joined);
    }
    return result;
  };

  const makeResponse = (value: any): Response => {
    const body = typeof value === 'string' ? value : JSON.stringify(value === undefined ? null : value);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => (typeof value === 'string' ? JSON.parse(value) : value),
      text: async () => body,
      clone() {
        return makeResponse(value);
      },
    } as unknown as Response;
  };

  const bridge = {
    isSevMind: true,
    conversationId: undefined as string | undefined,
    get workspaceUris(): string[] {
      return workspaceUris;
    },
    onWorkspaceChange(cb: (uris: string[]) => void): void {
      if (typeof cb !== 'function') return;
      workspaceListeners.add(cb);
      if (contextLoaded) {
        const snapshot = [...workspaceUris];
        queueMicrotask(() => {
          try {
            cb(snapshot);
          } catch {}
        });
      }
    },
    async fetch(path: string, init?: RequestInit): Promise<Response> {
      try {
        const result = await fetchThroughWorker(path, init);
        return makeResponse(result);
      } catch (err: any) {
        return makeResponse({ ok: false, error: err?.message || String(err) });
      }
    },
    ui: {
      async toggleAuxPane(opts: { tabType: string; uri: string; workspace?: string; file?: string }): Promise<any> {
        if (!opts?.workspace || !opts?.file) return false;
        try {
          const res = await request('host.openFile', { workspace: opts.workspace, file: opts.file }, 15_000);
          return Boolean(res?.ok);
        } catch {
          return false;
        }
      },
    },
    agent: {
      async sendMessage(text: string, opts?: { workspace?: string }): Promise<any> {
        const res = await request(
          'host.agentSend',
          { text: String(text || ''), workspace: opts?.workspace || undefined },
          30_000,
        );
        if (!res?.ok) {
          throw new Error(res?.error || '发送到 SevMind 智能体失败');
        }
        return res;
      },
    },
  };

  (window as any).sidecar = bridge;

  // Follow SevMind's focused workspace and keep the panel's workspace list in sync.
  try {
    sevmind.on?.('workspace.changed', () => {
      void refreshContext();
    });
  } catch {}
  // Switching light/dark swaps the CSS tokens in place; briefly disable element transitions so
  // surfaces don't animate from the old palette (which flashes unreadable text/contrast).
  try {
    let themeSettleTimer: ReturnType<typeof setTimeout> | null = null;
    sevmind.on?.('theme', () => {
      const root = document.documentElement;
      root.classList.add('gb-no-trans');
      if (themeSettleTimer) clearTimeout(themeSettleTimer);
      themeSettleTimer = setTimeout(() => {
        root.classList.remove('gb-no-trans');
        themeSettleTimer = null;
      }, 80);
    });
  } catch {}
  // Events can be missed while the panel is hidden; a light heartbeat guarantees a removed
  // project never leaves stale branches on screen.
  setInterval(() => {
    void refreshContext();
  }, 4000);
  void refreshContext();
}
