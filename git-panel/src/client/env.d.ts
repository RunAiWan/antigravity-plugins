/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, any>;
  export default component;
}

export interface SidecarUiApi {
  toggleConversation?: (conversationId: string) => void;
  toggleAuxPane?: (opts: { tabType: string; uri: string }) => Promise<any>;
}

export interface SidecarAgentApi {
  sendMessage?: (text: string) => Promise<any>;
}

export interface SidecarBridge {
  fetch: (path: string, init?: RequestInit) => Promise<globalThis.Response>;
  conversationId?: string;
  workspaceUris?: string[];
  onWorkspaceChange: (cb: (uris: string[]) => void) => void;
  ui?: SidecarUiApi;
  agent?: SidecarAgentApi;
}

declare global {
  interface Window {
    sidecar?: SidecarBridge;
  }
}
