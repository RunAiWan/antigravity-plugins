/**
 * SevMind `trusted-worker` entry for git-panel.
 * Bundled to `main.mjs` by `scripts/build-sevmind.mjs`; SevMind calls the default export `activate(orca)` (legacy bridge parameter name)
 * when the first panel request starts the worker.
 */
import { createSidecarApp } from './app.js';
import {
  getOrcaFocusedContext,
  orcaOpenFileInEditor,
  orcaOpenWorkspace,
  orcaSendToAgent,
  setOrcaWorker,
  type OrcaWorkerLike,
} from './orca/host.js';

const CHUNK_SIZE = 380_000;
const CHUNK_TTL_MS = 60_000;

interface ChunkEntry {
  parts: string[];
  at: number;
}

const chunkStore = new Map<string, ChunkEntry>();
let chunkSeq = 0;

function pruneChunks(): void {
  const now = Date.now();
  for (const [id, entry] of chunkStore) {
    if (now - entry.at > CHUNK_TTL_MS) chunkStore.delete(id);
  }
}

/** SevMind caps one panel response at 1 MiB; split larger JSON payloads into fetchable chunks. */
function packResult(result: any): any {
  let serialized: string;
  try {
    serialized = JSON.stringify(result === undefined ? null : result);
  } catch {
    return { ok: false, error: '后台返回了无法序列化的数据' };
  }
  if (typeof serialized !== 'string') serialized = 'null';
  // Replace lone surrogates so the string survives IPC without changing length.
  const safe = serialized.length > CHUNK_SIZE ? serialized : serialized;
  if (serialized.length <= CHUNK_SIZE) {
    try {
      return JSON.parse(serialized);
    } catch {
      return result;
    }
  }
  pruneChunks();
  const id = `c${++chunkSeq}`;
  const parts: string[] = [];
  for (let i = 0; i < safe.length; i += CHUNK_SIZE) {
    parts.push(safe.slice(i, i + CHUNK_SIZE));
  }
  chunkStore.set(id, { parts, at: Date.now() });
  return { __orcaChunked: id, parts: parts.length };
}

const PATH_WITHOUT_DEFAULT_WORKSPACE = [
  '/api/ai',
  '/api/plugin',
  '/api/zentao',
  '/api/task-source',
  '/api/ides',
  '/api/open-url',
  '/api/clipboard',
];

interface DispatchableApp {
  dispatch(method: string, path: string, data: Record<string, any>): Promise<any>;
}

export default async function activate(orca: OrcaWorkerLike): Promise<void> {
  setOrcaWorker(orca);
  const app = createSidecarApp() as unknown as DispatchableApp;

  orca.panels.handle('api', async (input: any) => {
    try {
      const path = String(input?.path || '').trim();
      const method = String(input?.method || 'GET').toUpperCase();
      const data: Record<string, any> = input?.data && typeof input.data === 'object' && !Array.isArray(input.data)
        ? { ...input.data }
        : {};
      if (
        !data.workspace &&
        !data.cwd &&
        !PATH_WITHOUT_DEFAULT_WORKSPACE.some((prefix) => path.startsWith(prefix))
      ) {
        try {
          const focused = await getOrcaFocusedContext();
          if (focused?.path) data.workspace = focused.path;
        } catch {}
      }
      const result = await app.dispatch(method, path, data);
      return packResult(result);
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  orca.panels.handle('api.chunk', async (input: any) => {
    const entry = chunkStore.get(String(input?.id || ''));
    if (!entry) return null;
    const index = Number(input?.index);
    if (!Number.isInteger(index) || index < 0 || index >= entry.parts.length) return null;
    entry.at = Date.now();
    return entry.parts[index];
  });

  orca.panels.handle('context', async () => {
    try {
      return await getOrcaFocusedContext();
    } catch (err: any) {
      return { error: err?.message || String(err) };
    }
  });

  orca.panels.handle('host.openFile', async (input: any) => {
    return await orcaOpenFileInEditor(String(input?.workspace || ''), String(input?.file || ''));
  });

  orca.panels.handle('host.openWorkspace', async (input: any) => {
    return await orcaOpenWorkspace(String(input?.path || ''));
  });

  orca.panels.handle('host.agentSend', async (input: any) => {
    return await orcaSendToAgent(String(input?.text || ''), input?.workspace ? String(input.workspace) : undefined);
  });

  orca.log?.('[git-panel] SevMind worker activated');
}

export function deactivate(): void {
  chunkStore.clear();
  setOrcaWorker(null);
}
