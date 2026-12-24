declare module 'sidecar_sdk' {
  export interface ResponseOptions {
    status?: number;
    contentType?: string;
    headers?: Record<string, string>;
  }

  export class Response {
    constructor(body: string | Buffer | Uint8Array, options?: ResponseOptions);
  }

  export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  export type ApiHandler = (data: Record<string, any>) => any | Promise<any>;
  export type PageHandler = (data?: Record<string, any>) => Response | Promise<Response>;

  export class SidecarApp {
    constructor();
    page(path: string, handler: PageHandler): void;
    api(path: string, handler: ApiHandler, method?: ApiMethod): void;
    run(): void;
  }
}
