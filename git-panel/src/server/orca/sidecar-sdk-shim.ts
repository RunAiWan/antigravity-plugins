/**
 * Minimal in-process replacement for Antigravity's `sidecar_sdk`, used when bundling the
 * server as a SevMind plugin worker (`trusted-worker`). Routes register handlers through the
 * same `app.api(path, handler, method)` API; the worker dispatches panel requests to them.
 */

export interface ResponseOptions {
  status?: number;
  contentType?: string;
  headers?: Record<string, string>;
}

export class Response {
  body: string | Buffer | Uint8Array;
  options: ResponseOptions;

  constructor(body: string | Buffer | Uint8Array, options: ResponseOptions = {}) {
    this.body = body;
    this.options = options;
  }
}

type ApiHandler = (data: Record<string, any>) => any | Promise<any>;
type PageHandler = (data?: Record<string, any>) => Response | Promise<Response>;

interface RegisteredRoute {
  method: string;
  handler: ApiHandler;
}

export class SidecarApp {
  private routes = new Map<string, RegisteredRoute[]>();

  page(_path: string, _handler: PageHandler): void {
    // Panels are served by SevMind's plugin frame from the static HTML entry.
  }

  api(path: string, handler: ApiHandler, method = 'GET'): void {
    const normalized = String(path || '').trim();
    const upper = String(method || 'GET').toUpperCase();
    const list = this.routes.get(normalized) ?? [];
    const idx = list.findIndex((r) => r.method === upper);
    if (idx >= 0) list[idx] = { method: upper, handler };
    else list.push({ method: upper, handler });
    this.routes.set(normalized, list);
  }

  run(): void {
    // No HTTP listener under SevMind: requests arrive through `orca.panels.handle('api', ...)` (legacy bridge name).
  }

  hasRoute(method: string, path: string): boolean {
    return Boolean(this.match(method, path));
  }

  async dispatch(method: string, path: string, data: Record<string, any> = {}): Promise<any> {
    const route = this.match(method, path);
    if (!route) {
      return { ok: false, error: `未找到接口: ${String(method).toUpperCase()} ${path}` };
    }
    return await route.handler(data ?? {});
  }

  private match(method: string, path: string): RegisteredRoute | undefined {
    const routes = this.routes.get(String(path || '').trim());
    if (!routes || !routes.length) return undefined;
    const upper = String(method || 'GET').toUpperCase();
    return routes.find((r) => r.method === upper) ?? routes[0];
  }
}
