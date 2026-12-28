import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { readJsonSafe, runWithConcurrency, stripWinLongPrefix, uriToPath, writeJsonFileSafe } from '../platform/runtime.js';
import { runGit } from '../git/core.js';

// ==================== DevCollab Task Binding Integration ====================
export const ZENTAO_BINDINGS_FILE = join(homedir(), '.gemini', 'git-branches-zentao.json');

export const TASK_SOURCE_FILE = join(homedir(), '.gemini', 'git-branches-task-source.json');

export const ANTIGRAVITY_MCP_CONFIG_FILE = join(homedir(), '.gemini', 'config', 'mcp_config.json');

export const DEVCOLLAB_MCP_SERVER_KEY = 'devcollab';

export function normalizeDevCollabMcpUrl(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  return clean.endsWith('/mcp') ? clean : `${clean}/mcp`;
}

function readMcpConfigObjectSafe() {
  if (!existsSync(ANTIGRAVITY_MCP_CONFIG_FILE)) {
    return { ok: true, exists: false, data: { mcpServers: {} } };
  }
  try {
    const raw = readFileSync(ANTIGRAVITY_MCP_CONFIG_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, exists: true, error: 'mcp_config.json 根节点不是 JSON 对象' };
    }
    const mcpServers = parsed.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)
      ? parsed.mcpServers
      : {};
    return { ok: true, exists: true, data: { ...parsed, mcpServers } };
  } catch (err) {
    return { ok: false, exists: true, error: err?.message || '解析 mcp_config.json 失败' };
  }
}

export function getDevCollabMcpStatus(baseUrl = '') {
  const expectedUrl = normalizeDevCollabMcpUrl(baseUrl);
  const loaded = readMcpConfigObjectSafe();
  if (!loaded.ok) {
    return {
      configured: false,
      matchesUrl: false,
      url: '',
      expectedUrl,
      hasAuthHeader: false,
      path: ANTIGRAVITY_MCP_CONFIG_FILE,
      error: loaded.error,
    };
  }
  const entry = loaded.data.mcpServers[DEVCOLLAB_MCP_SERVER_KEY];
  const url = entry && typeof entry === 'object' ? String(entry.url || entry.serverUrl || '').trim() : '';
  const hasAuthHeader = Boolean(
    entry && typeof entry === 'object' && entry.headers && typeof entry.headers === 'object'
    && Object.keys(entry.headers).some((k) => k.toLowerCase() === 'authorization' && String(entry.headers[k] || '').trim()),
  );
  const configured = Boolean(entry && typeof entry === 'object' && url);
  const matchesUrl = Boolean(configured && expectedUrl && url.replace(/\/+$/, '') === expectedUrl);
  return {
    configured,
    matchesUrl,
    url,
    expectedUrl,
    hasAuthHeader,
    path: ANTIGRAVITY_MCP_CONFIG_FILE,
  };
}

export function syncDevCollabMcpConfig({ baseUrl, token, remove = false }) {
  const loaded = readMcpConfigObjectSafe();
  if (!loaded.ok) {
    return { ok: false, error: loaded.error || '无法读取 mcp_config.json' };
  }
  const nextServers = { ...loaded.data.mcpServers };
  if (remove) {
    delete nextServers[DEVCOLLAB_MCP_SERVER_KEY];
  } else {
    const mcpUrl = normalizeDevCollabMcpUrl(baseUrl);
    const cleanToken = String(token || '').trim();
    if (!mcpUrl) return { ok: false, error: '缺少研发协作平台地址，无法写入 MCP 配置' };
    if (!cleanToken) return { ok: false, error: '缺少访问令牌（PAT），无法写入 MCP 配置' };
    nextServers[DEVCOLLAB_MCP_SERVER_KEY] = {
      url: mcpUrl,
      headers: {
        Authorization: `Bearer ${cleanToken}`,
      },
    };
  }
  const nextConfig = { ...loaded.data, mcpServers: nextServers };
  const ok = writeJsonFileSafe(ANTIGRAVITY_MCP_CONFIG_FILE, nextConfig);
  if (!ok) return { ok: false, error: '写入 mcp_config.json 失败' };
  return { ok: true, mcp: getDevCollabMcpStatus(baseUrl) };
}

function parseMcpJsonResponse(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try { return JSON.parse(trimmed); } catch { return null; }
  }
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try { return JSON.parse(dataLines[i]); } catch {}
  }
  return null;
}

export async function testDevCollabMcpConnection({ baseUrl, token, timeoutMs = 6000 }) {
  const mcpUrl = normalizeDevCollabMcpUrl(baseUrl);
  const cleanToken = String(token || '').trim();
  if (!mcpUrl || !cleanToken) {
    return { ok: false, url: mcpUrl, toolCount: 0, error: '缺少平台地址或访问令牌' };
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${cleanToken}`,
  };
  try {
    const initRes = await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'git-panel', version: '2.0.0' },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const initJson = parseMcpJsonResponse(await initRes.text().catch(() => ''));
    if (!initRes.ok || initJson?.error) {
      return {
        ok: false,
        url: mcpUrl,
        toolCount: 0,
        error: initJson?.error?.message || `MCP HTTP ${initRes.status}`,
      };
    }
    const sid = initRes.headers.get('mcp-session-id');
    const listHeaders = sid ? { ...headers, 'Mcp-Session-Id': sid } : headers;
    const listRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: listHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const listJson = parseMcpJsonResponse(await listRes.text().catch(() => ''));
    const tools = Array.isArray(listJson?.result?.tools) ? listJson.result.tools : [];
    return {
      ok: true,
      url: mcpUrl,
      serverName: String(initJson?.result?.serverInfo?.name || 'devcollab-mcp'),
      toolCount: tools.length,
    };
  } catch (err) {
    return {
      ok: false,
      url: mcpUrl,
      toolCount: 0,
      error: err?.message || '连接 MCP 失败',
    };
  }
}

export const ZT_TASK_STATUS_LABELS = {
  wait: '未开始',
  doing: '进行中',
  done: '已完成',
  pause: '已暂停',
  cancel: '已取消',
  closed: '已关闭',
};

export const ZT_BUG_STATUS_LABELS = {
  active: '激活',
  resolved: '已解决',
  closed: '已关闭',
};

export const DC_TASK_STATE_MAP = {
  pending: { status: 'wait', label: '未开始' },
  in_progress: { status: 'doing', label: '进行中' },
  blocked: { status: 'pause', label: '已阻塞' },
  testing: { status: 'done', label: '开发完成' },
  in_test: { status: 'done', label: '测试中' },
  completed: { status: 'done', label: '已完成' },
  released: { status: 'done', label: '已发布' },
  cancelled: { status: 'cancel', label: '已取消' },
};

export const DC_DEFECT_STATE_MAP = {
  triage: { status: 'active', label: '待处理' },
  in_progress: { status: 'active', label: '修复中' },
  retest: { status: 'resolved', label: '已解决' },
  closed: { status: 'closed', label: '已关闭' },
};

export let devCollabLiveCache = {
  at: 0,
  cacheKey: '',
  items: [],
  projects: [],
  people: [],
  warning: '',
};

const DEVCOLLAB_REQ_BUGS_TTL_MS = 60000;
const devCollabReqBugsCache = new Map<string, { at: number; bugs: any[] }>();
const devCollabReqBugsInflight = new Map<string, Promise<void>>();
const DEVCOLLAB_BOUND_SYNC_TTL_MS = 30000;
const devCollabBoundItemCache = new Map<string, { at: number; item: any }>();
const devCollabBoundItemInflight = new Map<string, Promise<any>>();

function reqBugsCacheKey(baseUrl: string, assigneeId: string, projectId: string, requirementId: string): string {
  return `${String(baseUrl || '').trim().replace(/\/+$/, '')}|${String(assigneeId || '').trim()}|${String(projectId || '').trim()}|${String(requirementId || '').trim()}`;
}

export function invalidateDevCollabReqBugsCache(projectId = '', requirementId = ''): void {
  if (!projectId && !requirementId) {
    devCollabReqBugsCache.clear();
    devCollabBoundItemCache.clear();
    return;
  }
  const suffix = `|${String(projectId || '').trim()}|${String(requirementId || '').trim()}`;
  for (const key of devCollabReqBugsCache.keys()) {
    if (requirementId && key.endsWith(`|${String(requirementId).trim()}`)) {
      devCollabReqBugsCache.delete(key);
    } else if (projectId && requirementId && key.endsWith(suffix)) {
      devCollabReqBugsCache.delete(key);
    }
  }
  for (const [k, entry] of devCollabBoundItemCache.entries()) {
    const it = entry?.item;
    if (!it) {
      devCollabBoundItemCache.delete(k);
      continue;
    }
    if ((requirementId && String(it.story || '').trim() === String(requirementId).trim())
      || (projectId && String(it.projectId || '').trim() === String(projectId).trim())) {
      devCollabBoundItemCache.delete(k);
    }
  }
}

export function maskSecretToken(token) {
  const s = String(token || '').trim();
  if (!s) return '';
  if (s.length <= 12) return `${s.slice(0, 4)}****`;
  return `${s.slice(0, 8)}****${s.slice(-4)}`;
}

export function normalizeTaskSourceConfig(raw) {
  const srcObj = raw && typeof raw === 'object' ? raw : {};
  const provider = ['devcollab', 'zentao'].includes(srcObj.provider) ? srcObj.provider : 'none';
  const dc = srcObj.devcollab && typeof srcObj.devcollab === 'object' ? srcObj.devcollab : {};
  const zt = srcObj.zentao && typeof srcObj.zentao === 'object' ? srcObj.zentao : {};
  const projectIds = Array.isArray(dc.projectIds)
    ? [...new Set(dc.projectIds.map((x) => String(x || '').trim()).filter(Boolean))]
    : [];
  return {
    version: 1,
    provider,
    devcollab: {
      baseUrl: String(dc.baseUrl || '').trim().replace(/\/+$/, ''),
      token: String(dc.token || '').trim(),
      assigneeId: String(dc.assigneeId || '').trim(),
      assigneeName: String(dc.assigneeName || '').trim(),
      projectIds,
    },
    zentao: {
      baseUrl: String(zt.baseUrl || '').trim().replace(/\/+$/, ''),
      account: String(zt.account || '').trim(),
      password: String(zt.password || ''),
      token: String(zt.token || '').trim(),
      realname: String(zt.realname || '').trim(),
    },
  };
}

export function readTaskSourceConfig(opts = {}) {
  const data = readJsonSafe(TASK_SOURCE_FILE, opts);
  return normalizeTaskSourceConfig(data);
}

export function writeTaskSourceConfig(nextCfg) {
  const normalized = normalizeTaskSourceConfig(nextCfg);
  const ok = writeJsonFileSafe(TASK_SOURCE_FILE, normalized);
  devCollabLiveCache = { at: 0, cacheKey: '', items: [], projects: [], people: [], warning: '' };
  devCollabReqBugsCache.clear();
  devCollabBoundItemCache.clear();
  zentaoLiveCache = { at: 0, cacheKey: '', items: [], warning: '' };
  zentaoTokenCache.clear();
  return { ok, config: normalized };
}

export function getTaskSourceSummary(opts = {}) {
  const cfg = readTaskSourceConfig(opts);
  const devcollabConfigured = Boolean(cfg.devcollab.baseUrl && cfg.devcollab.token && cfg.devcollab.assigneeId);
  const zentaoConfigured = Boolean(cfg.zentao.baseUrl && cfg.zentao.account && (cfg.zentao.password || cfg.zentao.token));
  const activeProvider = cfg.provider === 'devcollab' && devcollabConfigured
    ? 'devcollab'
    : (cfg.provider === 'zentao' && zentaoConfigured ? 'zentao' : '');
  const label = activeProvider === 'devcollab' ? '研发协作平台' : (activeProvider === 'zentao' ? '禅道' : '未启用');
  return {
    available: Boolean(activeProvider),
    provider: cfg.provider,
    activeProvider,
    label,
    devcollabConfigured,
    devcollabBaseUrl: cfg.devcollab.baseUrl,
    zentaoConfigured,
    zentaoBaseUrl: cfg.zentao.baseUrl,
    zentaoAccount: cfg.zentao.account,
    zentaoRealname: cfg.zentao.realname,
    assigneeId: cfg.devcollab.assigneeId,
    assigneeName: cfg.devcollab.assigneeName,
    projectIds: cfg.devcollab.projectIds,
  };
}

// filePath -> { checkedAt, mtimeMs, size, data }

function normZtRepoKey(p) {
  if (!p) return '';
  const raw = stripWinLongPrefix(uriToPath(String(p)));
  const cleaned = resolve(raw).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

export function ztBindingKey(mainRepoRoot, branchName) {
  return `${normZtRepoKey(mainRepoRoot)}::${String(branchName || '').trim()}`;
}

export function readLocalZentaoBindingsStore(opts = {}) {
  const data = readJsonSafe(ZENTAO_BINDINGS_FILE, opts);
  return {
    version: 1,
    bindings: data?.bindings && typeof data.bindings === 'object' ? data.bindings : {},
    unbound: data?.unbound && typeof data.unbound === 'object' ? data.unbound : {},
  };
}

export function writeLocalZentaoBindingsStore(store) {
  writeJsonFileSafe(ZENTAO_BINDINGS_FILE, store);
}

export function extractBindingItems(rec: any): any[] {
  if (!rec || typeof rec !== 'object') return [];
  if (Array.isArray(rec.items) && rec.items.length) {
    return rec.items.filter((it) => it && typeof it === 'object' && (it.id || it.key));
  }
  if (rec.id || rec.key) {
    const { items: _ignored, ...rest } = rec;
    return [rest];
  }
  return [];
}

export function buildStoredBindingRecord(items: any[], branchName: string, worktreePath = ''): any | null {
  const deduped: any[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || typeof raw !== 'object') continue;
    const { items: _nested, relatedBugs: _bugs, source: _src, ...clean } = raw;
    const key = String(clean.key || `${clean.provider === 'zentao' ? '' : 'dc:'}${clean.type || 'task'}:${clean.id || ''}`).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push({ ...clean, key });
  }
  if (!deduped.length) return null;
  return {
    ...deduped[0],
    items: deduped,
    branchName,
    worktreePath,
    boundAt: new Date().toISOString(),
  };
}

const DC_UUID_RE = /^[0-9a-f-]{36}$/i;

export function buildDevCollabItemUrl({
  baseUrl = '',
  type = 'task',
  projectId = '',
  id = '',
  requirementId = '',
}: {
  baseUrl?: string;
  type?: string;
  projectId?: string;
  id?: string;
  requirementId?: string;
}): string {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) return '';
  const pid = String(projectId || '').trim();
  const itemId = String(id || '').trim();
  if (!DC_UUID_RE.test(pid) || !DC_UUID_RE.test(itemId)) {
    return `${cleanBase}/`;
  }
  const kind = ['bug', 'defect'].includes(String(type || '').toLowerCase()) ? 'defect' : 'task';
  const reqId = String(requirementId || '').trim();
  const dVal = DC_UUID_RE.test(reqId)
    ? `${kind}:${pid}:${itemId}::${reqId}`
    : `${kind}:${pid}:${itemId}`;
  const params = new URLSearchParams();
  params.set('area', 'mywork');
  params.set('d', dVal);
  return `${cleanBase}/?${params.toString()}`;
}

export function normalizeZtItem(raw, fallbackType = 'task', baseUrl = '') {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.itemType || raw.type || fallbackType).toLowerCase() === 'bug' ? 'bug' : 'task';
  const strId = String(raw.id || '').trim();
  if (!strId) return null;
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const code = String(raw.code || '').trim();
  const displayId = String(raw.displayId || code || (strId.length > 10 ? `#${strId.slice(0, 8)}` : `#${strId}`)).trim();
  const status = String(raw.status || '').trim();
  const statusMap = type === 'bug' ? ZT_BUG_STATUS_LABELS : ZT_TASK_STATUS_LABELS;
  const statusLabel = String(raw.statusLabel || statusMap[status] || status || '').trim();
  const title = String(raw.title || raw.name || `${type === 'bug' ? '缺陷' : '任务'} ${displayId}`).trim();
  const story = String(raw.story || raw.requirementId || '').trim();
  const projectId = String(raw.projectId || '').trim();
  const itemProvider = raw.provider === 'zentao' ? 'zentao' : 'devcollab';
  const defaultPrefix = itemProvider === 'zentao' ? 'zt' : 'dc';
  let url = String(raw.url || (cleanBase ? `${cleanBase}/` : '')).trim();
  if (itemProvider === 'devcollab') {
    const derivedBase = cleanBase || (url ? url.replace(/[?#].*$/, '').replace(/\/+$/, '') : '');
    const deepUrl = buildDevCollabItemUrl({
      baseUrl: derivedBase,
      type,
      projectId,
      id: strId,
      requirementId: story,
    });
    if (deepUrl) url = deepUrl;
  }
  return {
    provider: itemProvider,
    key: String(raw.key || (itemProvider === 'zentao' ? `${type}:${strId}` : `${defaultPrefix}:${type}:${strId}`)),
    type,
    id: strId,
    code,
    displayId,
    title,
    status,
    statusLabel,
    rawState: String(raw.rawState || '').trim(),
    story,
    storyCode: String(raw.storyCode || '').trim(),
    storyTitle: String(raw.storyTitle || '').trim(),
    projectId,
    projectName: String(raw.projectName || '').trim(),
    assigneeId: String(raw.assigneeId || '').trim(),
    assigneeName: String(raw.assigneeName || '').trim(),
    backendName: String(raw.backendName || '').trim(),
    url,
    scopeTag: String(raw.scopeTag || '').trim(),
  };
}

function getCachedRelatedBugsForBinding(binding: any, dcBase: string, selfAssigneeId = ''): any[] {
  if (!binding || binding.provider !== 'devcollab') return [];
  const projectId = String(binding.projectId || '').trim();
  const story = String(binding.story || '').trim();
  const aid = String(selfAssigneeId || '').trim();
  const cached = (aid && projectId && story)
    ? (devCollabReqBugsCache.get(reqBugsCacheKey(dcBase, aid, projectId, story))?.bugs || [])
    : [];

  if (binding.type === 'bug') {
    const list: any[] = [];
    const seen = new Set<string>();
    const rawState = String(binding.rawState || '').trim().toLowerCase();
    const isSelfActive = binding.status === 'active' || ['triage', 'in_progress'].includes(rawState);
    const bindingAid = String(binding.assigneeId || '').trim();
    const isMine = !aid || !bindingAid || bindingAid === aid;
    if (isSelfActive && isMine && binding.id) {
      const selfId = String(binding.id);
      seen.add(selfId);
      list.push({
        id: selfId,
        code: String(binding.code || '').trim(),
        displayId: String(binding.displayId || binding.code || `#${selfId.slice(0, 8)}`).trim(),
        title: String(binding.title || binding.displayId || `缺陷 ${selfId.slice(0, 8)}`).trim(),
        status: 'active',
        statusLabel: String(binding.statusLabel || DC_DEFECT_STATE_MAP[rawState]?.label || '待处理').trim(),
        rawState: rawState || 'in_progress',
        assigneeId: String(binding.assigneeId || '').trim(),
        assigneeName: String(binding.assigneeName || '').trim(),
        story,
        projectId,
        url: buildDevCollabItemUrl({ baseUrl: dcBase, type: 'bug', projectId, id: selfId, requirementId: story }) || String(binding.url || '').trim(),
      });
    }
    for (const b of cached) {
      if (b?.id && !seen.has(String(b.id))) {
        seen.add(String(b.id));
        list.push(b);
      }
    }
    return list;
  }

  return cached;
}

async function fetchSingleDevCollabBoundItem(
  dcCfg: any,
  rawItem: any,
  {
    baseUrl = '',
    peopleMap = null,
    reqMap = null,
    reqBackendMap = null,
    forceRefresh = false,
  }: {
    baseUrl?: string;
    peopleMap?: Map<string, any> | null;
    reqMap?: Map<string, any> | null;
    reqBackendMap?: Map<string, string> | null;
    forceRefresh?: boolean;
  } = {},
): Promise<any | null> {
  const id = String(rawItem?.id || '').trim();
  if (!id) return null;
  const type = rawItem?.type === 'bug' ? 'bug' : 'task';
  const recKey = String(rawItem?.key || `dc:${type}:${id}`).trim();
  const cleanBase = String(baseUrl || dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const now = Date.now();
  const cached = devCollabBoundItemCache.get(recKey);
  if (!forceRefresh && cached && now - cached.at < DEVCOLLAB_BOUND_SYNC_TTL_MS) {
    return cached.item;
  }
  const inflight = devCollabBoundItemInflight.get(recKey);
  if (inflight) {
    return inflight;
  }

  const p = (async () => {
    try {
      if (type === 'bug') {
        const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(id)}`, { timeoutMs: 6000 });
        if (!dRes.ok || !dRes.data?.id) return null;
        const d = dRes.data;
        const rawState = String(d.state || 'triage').trim().toLowerCase();
        const st = DC_DEFECT_STATE_MAP[rawState] || { status: 'active', label: rawState || '待处理' };
        const defAssigneeId = String(d.assigneeId || '').trim();
        const assigneeName = String(d.assigneeName || peopleMap?.get(defAssigneeId)?.name || '').trim();
        const story = String(d.requirementId || rawItem?.story || '').trim();
        const req = story && reqMap ? reqMap.get(story) : null;
        const reqTitle = req?.currentContent?.content?.title || req?.currentContent?.fullContent?.title || rawItem?.storyTitle || '';
        const projectId = String(d.projectId || rawItem?.projectId || '').trim();
        const backendName = (story && reqBackendMap?.get(story)) || rawItem?.backendName || '';
        const item = normalizeZtItem(
          {
            provider: 'devcollab',
            itemType: 'bug',
            id: String(d.id),
            code: String(d.code || rawItem?.code || '').trim(),
            title: String(d.title || d.code || rawItem?.title || `缺陷 ${String(d.id).slice(0, 8)}`).trim(),
            status: st.status,
            statusLabel: st.label,
            rawState,
            story,
            storyCode: String(d.requirementCode || req?.code || rawItem?.storyCode || '').trim(),
            storyTitle: String(reqTitle || '').trim(),
            projectId,
            projectName: String(rawItem?.projectName || '').trim(),
            assigneeId: defAssigneeId,
            assigneeName,
            backendName: String(backendName || '').trim(),
            url: cleanBase ? `${cleanBase}/` : String(rawItem?.url || ''),
            scopeTag: 'bound',
          },
          'bug',
          cleanBase,
        );
        if (item) devCollabBoundItemCache.set(recKey, { at: Date.now(), item });
        return item;
      }

      const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(id)}`, { timeoutMs: 6000 });
      const task = tRes.data?.task || (tRes.data?.id ? tRes.data : null);
      if (!tRes.ok || !task?.id) return null;
      const content = task.content && typeof task.content === 'object' ? task.content : {};
      const rawState = String(task.state || 'pending').trim().toLowerCase();
      const st = DC_TASK_STATE_MAP[rawState] || { status: 'doing', label: rawState || '进行中' };
      const taskAssigneeId = String(content.assigneeId || task.assigneeId || '').trim();
      const assigneeName = String(peopleMap?.get(taskAssigneeId)?.name || rawItem?.assigneeName || '').trim();
      const story = String(task.requirementId || rawItem?.story || '').trim();
      const req = story && reqMap ? reqMap.get(story) : null;
      const reqTitle = req?.currentContent?.content?.title || req?.currentContent?.fullContent?.title || rawItem?.storyTitle || '';
      const projectId = String(task.projectId || rawItem?.projectId || '').trim();
      const backendName = (story && reqBackendMap?.get(story)) || rawItem?.backendName || '';
      const item = normalizeZtItem(
        {
          provider: 'devcollab',
          itemType: 'task',
          id: String(task.id),
          code: String(task.code || rawItem?.code || '').trim(),
          title: String(content.title || task.code || rawItem?.title || `任务 ${String(task.id).slice(0, 8)}`).trim(),
          status: st.status,
          statusLabel: st.label,
          rawState,
          story,
          storyCode: String(req?.code || rawItem?.storyCode || '').trim(),
          storyTitle: String(reqTitle || '').trim(),
          projectId,
          projectName: String(rawItem?.projectName || '').trim(),
          assigneeId: taskAssigneeId,
          assigneeName,
          backendName: String(backendName || '').trim(),
          url: cleanBase ? `${cleanBase}/` : String(rawItem?.url || ''),
          scopeTag: 'bound',
        },
        'task',
        cleanBase,
      );
      if (item) devCollabBoundItemCache.set(recKey, { at: Date.now(), item });
      return item;
    } catch {
      return null;
    }
  })();

  devCollabBoundItemInflight.set(recKey, p);
  try {
    return await p;
  } finally {
    if (devCollabBoundItemInflight.get(recKey) === p) {
      devCollabBoundItemInflight.delete(recKey);
    }
  }
}

async function syncDevCollabBoundStoreItems(
  dcCfg: any,
  seedByKey: Map<string, any> = new Map(),
  {
    forceRefresh = false,
    peopleMap = null,
    reqMap = null,
    reqBackendMap = null,
    onlyKeys = null,
  }: {
    forceRefresh?: boolean;
    peopleMap?: Map<string, any> | null;
    reqMap?: Map<string, any> | null;
    reqBackendMap?: Map<string, string> | null;
    onlyKeys?: Set<string> | null;
  } = {},
): Promise<{ changed: boolean; byKey: Map<string, any> }> {
  const baseUrl = String(dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const byKey = new Map<string, any>(seedByKey);
  if (!baseUrl || !dcCfg?.token) return { changed: false, byKey };

  const store = readLocalZentaoBindingsStore({ bypassCache: true });
  const missingByKey = new Map<string, any>();
  for (const rec of Object.values(store.bindings || {}) as any[]) {
    if (!rec) continue;
    for (const it of extractBindingItems(rec)) {
      if (!it || (it.provider !== 'devcollab' && !String(it.key || '').startsWith('dc:'))) continue;
      const recKey = String(it.key || `dc:${it.type || 'task'}:${it.id}`).trim();
      if (!recKey || !it.id) continue;
      if (onlyKeys && onlyKeys.size > 0 && !onlyKeys.has(recKey)) continue;
      if (!byKey.has(recKey) && !missingByKey.has(recKey)) {
        missingByKey.set(recKey, { ...it, key: recKey });
      }
    }
  }

  if (missingByKey.size > 0) {
    const missingList = Array.from(missingByKey.values());
    await runWithConcurrency(missingList, 4, async (rawItem) => {
      const fresh = await fetchSingleDevCollabBoundItem(dcCfg, rawItem, {
        baseUrl,
        peopleMap,
        reqMap,
        reqBackendMap,
        forceRefresh,
      });
      if (fresh?.key) {
        byKey.set(fresh.key, fresh);
      }
    });
  }

  if (!byKey.size) return { changed: false, byKey };

  // 重新读取一次最新绑定文件，避免并发绑定操作被旧快照覆盖
  const latestStore = readLocalZentaoBindingsStore({ bypassCache: true });
  const selfId = String(dcCfg?.assigneeId || '').trim();
  let changed = false;
  for (const [k, rec] of Object.entries(latestStore.bindings || {}) as [string, any][]) {
    if (!rec) continue;
    const items = extractBindingItems(rec);
    if (!items.length) continue;
    let recChanged = false;
    const nextItems: any[] = [];
    for (const it of items) {
      const recKey = String(it.key || `dc:${it.type || 'task'}:${it.id}`).trim();
      const hit = byKey.get(recKey);
      if (!hit) {
        nextItems.push(it);
        continue;
      }
      const nextBackend = hit.backendName || it.backendName || '';
      const nextAssigneeId = hit.assigneeId !== undefined ? String(hit.assigneeId || '') : String(it.assigneeId || '');
      const nextAssigneeName = hit.assigneeName !== undefined ? String(hit.assigneeName || '') : String(it.assigneeName || '');
      const nextStatus = String(hit.status || it.status || '').trim().toLowerCase();
      // 若仍是未解决的活跃缺陷但已改派给其他人（非提交复测给测试），自动从当前用户的分支绑定中移出
      const isReassignedActiveBug = (it.type === 'bug' || hit.type === 'bug')
        && nextStatus === 'active'
        && Boolean(selfId && nextAssigneeId && nextAssigneeId !== selfId);
      if (isReassignedActiveBug) {
        recChanged = true;
        continue;
      }
      if (
        nextBackend !== (it.backendName || '')
        || (hit.title || '') !== (it.title || '')
        || (hit.status || '') !== (it.status || '')
        || (hit.statusLabel || '') !== (it.statusLabel || '')
        || (hit.rawState || '') !== (it.rawState || '')
        || nextAssigneeId !== (it.assigneeId || '')
        || nextAssigneeName !== (it.assigneeName || '')
      ) {
        recChanged = true;
        nextItems.push({
          ...it,
          title: hit.title || it.title,
          code: hit.code || it.code,
          displayId: hit.displayId || it.displayId,
          status: hit.status || it.status,
          statusLabel: hit.statusLabel || it.statusLabel,
          rawState: hit.rawState || it.rawState,
          assigneeId: nextAssigneeId,
          assigneeName: nextAssigneeName,
          backendName: nextBackend,
          story: hit.story || it.story,
          storyCode: hit.storyCode || it.storyCode,
          storyTitle: hit.storyTitle || it.storyTitle,
          projectId: hit.projectId || it.projectId,
          url: hit.url || it.url,
        });
      } else {
        nextItems.push(it);
      }
    }
    if (recChanged) {
      if (nextItems.length > 0) {
        latestStore.bindings[k] = {
          ...rec,
          ...nextItems[0],
          items: nextItems,
        };
      } else {
        delete latestStore.bindings[k];
      }
      changed = true;
    }
  }
  if (changed) writeLocalZentaoBindingsStore(latestStore);
  return { changed, byKey };
}

export async function refreshDevCollabRelatedBugs(
  bindings: Record<string, any>,
  activeBranches?: Set<string> | null,
  { forceRefresh = false } = {},
): Promise<boolean> {
  const cfg = readTaskSourceConfig();
  const dcCfg = cfg.devcollab;
  if (cfg.provider !== 'devcollab' || !dcCfg.baseUrl || !dcCfg.token) return false;
  const baseUrl = String(dcCfg.baseUrl).trim().replace(/\/+$/, '');
  const selfAssigneeId = String(dcCfg.assigneeId || '').trim();
  if (!selfAssigneeId) return false;

  const targets = new Map<string, { projectId: string; story: string }>();
  const boundKeys = new Set<string>();
  for (const [branch, b] of Object.entries(bindings || {})) {
    if (!b) continue;
    if (activeBranches && activeBranches.size > 0 && !activeBranches.has(branch)) continue;
    for (const item of extractBindingItems(b)) {
      if (!item || item.provider !== 'devcollab') continue;
      const recKey = String(item.key || `dc:${item.type || 'task'}:${item.id || ''}`).trim();
      if (recKey && item.id) boundKeys.add(recKey);
      const projectId = String(item.projectId || '').trim();
      const story = String(item.story || '').trim();
      if (!projectId || !story) continue;
      const k = reqBugsCacheKey(baseUrl, selfAssigneeId, projectId, story);
      if (!targets.has(k)) targets.set(k, { projectId, story });
    }
  }
  if (!targets.size && !boundKeys.size) return false;

  const now = Date.now();
  const toFetch: Array<{ key: string; projectId: string; story: string }> = [];
  const waitPromises: Promise<void>[] = [];

  for (const [key, info] of targets.entries()) {
    const existing = devCollabReqBugsCache.get(key);
    const isFresh = !forceRefresh && existing && now - existing.at < DEVCOLLAB_REQ_BUGS_TTL_MS;
    if (isFresh) continue;
    const inflight = devCollabReqBugsInflight.get(key);
    if (inflight) {
      waitPromises.push(inflight);
      continue;
    }
    toFetch.push({ key, ...info });
  }

  let updated = false;
  const boundSyncPromise = boundKeys.size > 0
    ? syncDevCollabBoundStoreItems(dcCfg, new Map(), { forceRefresh, onlyKeys: boundKeys })
      .then((res) => { if (res.changed) updated = true; })
      .catch(() => {})
    : Promise.resolve();

  if (toFetch.length) {
    const runOne = async ({ key, projectId, story }: { key: string; projectId: string; story: string }) => {
      const p = (async () => {
        try {
          const pid = encodeURIComponent(projectId);
          const rid = encodeURIComponent(story);
          const aid = encodeURIComponent(selfAssigneeId);
          const dRes = await fetchDevCollabPaged(
            dcCfg,
            `/open/v1/projects/${pid}/defects?limit=50&requirementId=${rid}&assigneeId=${aid}`,
            { maxPages: 3, timeoutMs: 6000 },
          );
          if (!dRes.ok) return;
          const bugs = dRes.items
            .filter((d) => {
              if (!d?.id) return false;
              if (d.voidedAt || d.archived) return false;
              if (String(d.assigneeId || '').trim() !== selfAssigneeId) return false;
              const rawState = String(d.state || '').trim().toLowerCase();
              return rawState === 'triage' || rawState === 'in_progress';
            })
            .map((d) => {
              const rawState = String(d.state || 'triage').trim().toLowerCase();
              const st = DC_DEFECT_STATE_MAP[rawState] || { status: 'active', label: rawState || '待处理' };
              const id = String(d.id);
              const code = String(d.code || '').trim();
              return {
                id,
                code,
                displayId: code || `#${id.slice(0, 8)}`,
                title: String(d.title || code || `缺陷 ${id.slice(0, 8)}`).trim(),
                status: st.status,
                statusLabel: st.label,
                rawState,
                assigneeId: String(d.assigneeId || '').trim(),
                assigneeName: String(d.assigneeName || '').trim(),
                story: String(d.requirementId || story),
                projectId: String(d.projectId || projectId),
                url: buildDevCollabItemUrl({
                  baseUrl,
                  type: 'bug',
                  projectId: String(d.projectId || projectId),
                  id,
                  requirementId: String(d.requirementId || story),
                }),
              };
            })
            .sort((a, b) => {
              const aMine = selfAssigneeId && a.assigneeId === selfAssigneeId ? 0 : 1;
              const bMine = selfAssigneeId && b.assigneeId === selfAssigneeId ? 0 : 1;
              if (aMine !== bMine) return aMine - bMine;
              const aProg = a.rawState === 'in_progress' ? 0 : 1;
              const bProg = b.rawState === 'in_progress' ? 0 : 1;
              if (aProg !== bProg) return aProg - bProg;
              return String(a.displayId).localeCompare(String(b.displayId), 'zh-CN', { numeric: true });
            });
          devCollabReqBugsCache.set(key, { at: Date.now(), bugs });
          updated = true;
        } catch {
          // 忽略单需求查询失败，保留旧缓存
        }
      })();
      devCollabReqBugsInflight.set(key, p);
      try {
        await p;
      } finally {
        if (devCollabReqBugsInflight.get(key) === p) {
          devCollabReqBugsInflight.delete(key);
        }
      }
    };
    await runWithConcurrency(toFetch, 4, runOne);
  }

  await boundSyncPromise;
  if (waitPromises.length) {
    await Promise.allSettled(waitPromises);
  }
  return updated;
}

export function scheduleDevCollabRelatedBugsRefresh(
  bindings: Record<string, any>,
  activeBranches?: Set<string> | null,
  opts: { forceRefresh?: boolean } = {},
): void {
  refreshDevCollabRelatedBugs(bindings, activeBranches, opts).catch(() => {});
}

function detectDefectFixSkillName(worktreePath = ''): string {
  const dirs: string[] = [];
  const cleanWs = String(worktreePath || '').trim();
  if (cleanWs) {
    dirs.push(
      join(cleanWs, 'ai', 'skills'),
      join(cleanWs, '.agents', 'skills'),
      join(cleanWs, '.claude', 'skills'),
    );
  }
  dirs.push(join(homedir(), '.gemini', 'config', 'skills'));
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const name = entry.name;
        if (!name || seen.has(name)) continue;
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          seen.add(name);
          if (/devcollab.*fix|defect.*fix/i.test(name)) {
            return name;
          }
          if (/devcollab|defect/i.test(name)) {
            candidates.push(name);
          }
        }
      }
    } catch {}
  }
  return candidates[0] || '';
}

export function buildDevCollabFixBugPrompt({
  bugs,
  branch = '',
  worktreePath = '',
  taskBinding = null,
}: {
  bugs: any[];
  branch?: string;
  worktreePath?: string;
  taskBinding?: any;
}) {
  const cleanBugs = (Array.isArray(bugs) ? bugs : []).filter((b) => b && (b.code || b.displayId || b.id));
  const codes = cleanBugs.map((b) => String(b.code || b.displayId || b.id).trim()).filter(Boolean);
  const codeText = codes.join('、');
  const skillName = detectDefectFixSkillName(worktreePath);
  const skillLead = skillName ? `使用 ${skillName} 技能` : '';

  const lines: string[] = [];
  if (cleanBugs.length === 1) {
    const bug = cleanBugs[0];
    const bid = String(bug.code || bug.displayId || bug.id).trim();
    lines.push(`请${skillLead}排查并修复研发协作平台缺陷 ${bid}${bug.title ? `（${bug.title}）` : ''}。`);
    lines.push('');
    lines.push('缺陷信息：');
    lines.push(`- 缺陷编号：${bid}`);
    if (bug.id) lines.push(`- 缺陷 UUID：${bug.id}`);
    if (bug.statusLabel || bug.rawState) lines.push(`- 当前状态：${bug.statusLabel || bug.rawState}`);
    if (bug.assigneeName) lines.push(`- 指派人：${bug.assigneeName}`);
  } else {
    lines.push(`请${skillLead}依次排查并修复以下 ${cleanBugs.length} 个研发协作平台缺陷：${codeText}。`);
    lines.push('');
    lines.push('缺陷清单：');
    cleanBugs.forEach((bug, idx) => {
      const bid = String(bug.code || bug.displayId || bug.id).trim();
      const meta = [bug.statusLabel || bug.rawState, bug.assigneeName ? `指派：${bug.assigneeName}` : ''].filter(Boolean).join(' / ');
      lines.push(`${idx + 1}. ${bid} ${bug.title || ''}${meta ? ` [${meta}]` : ''}${bug.id ? ` (UUID: ${bug.id})` : ''}`);
    });
  }

  if (taskBinding && (taskBinding.displayId || taskBinding.code || taskBinding.title)) {
    const tid = String(taskBinding.displayId || taskBinding.code || '').trim();
    lines.push(`- 关联任务：${[tid, taskBinding.title].filter(Boolean).join(' ')}`);
  }
  if (branch) lines.push(`- 当前分支：${branch}`);
  if (worktreePath) lines.push(`- 工作区目录：${worktreePath}`);

  lines.push('');
  lines.push(
    skillName
      ? `请严格按 ${skillName} 技能的标准流程执行：先查询缺陷详情与复现步骤并定位修复，本地验证通过后按流程同步操作日志、确认合并测试与提交复测。`
      : '请先通过研发协作平台查询缺陷详情与复现步骤并定位修复，本地验证通过后按项目规范同步操作日志、确认合并测试与提交复测。',
  );

  const first = cleanBugs[0];
  const rawTitle = cleanBugs.length === 1
    ? `🐞 ${codes[0]} ${first?.title || '修复缺陷'}`
    : `🐞 修复 ${cleanBugs.length} 个缺陷（${codes.slice(0, 2).join('、')}${codes.length > 2 ? '…' : ''}）`;
  const title = rawTitle.length > 42 ? `${rawTitle.slice(0, 42)}…` : rawTitle;

  return {
    title,
    prompt: lines.join('\n'),
    codes,
    skillName,
  };
}

export function computeZentaoBindingsForRepo(mainRepoRoot) {
  const result = {};
  if (!mainRepoRoot) return result;
  const repoKeyPrefix = `${normZtRepoKey(mainRepoRoot)}::`;
  const localStore = readLocalZentaoBindingsStore();
  const dcCfg = readTaskSourceConfig().devcollab;
  const dcBase = dcCfg.baseUrl;
  const dcAssigneeId = dcCfg.assigneeId;
  const liveMap = new Map();
  for (const it of Array.isArray(devCollabLiveCache.items) ? devCollabLiveCache.items : []) {
    if (it?.key) liveMap.set(it.key, it);
  }

  for (const [fullKey, rec] of Object.entries(localStore.bindings) as [string, any][]) {
    if (!fullKey.startsWith(repoKeyPrefix) || !rec) continue;
    const branch = fullKey.slice(repoKeyPrefix.length);
    if (!branch) continue;
    const rawItems = extractBindingItems(rec);
    const normalizedItems: any[] = [];
    const seenKeys = new Set<string>();
    const combinedBugs: any[] = [];
    const seenBugIds = new Set<string>();

    for (const raw of rawItems) {
      // 仅保留研发协作平台绑定记录
      if (raw.provider !== 'devcollab' && !String(raw.key || '').startsWith('dc:')) continue;
      const recKey = raw.key || `dc:${raw.type || 'task'}:${raw.id}`;
      const cached = liveMap.get(recKey) || devCollabBoundItemCache.get(recKey)?.item;
      const effectiveRawState = String((cached ? cached.rawState : '') || raw.rawState || '').trim().toLowerCase();
      const canonicalDefect = raw.type === 'bug' && effectiveRawState ? DC_DEFECT_STATE_MAP[effectiveRawState] : null;
      const merged = normalizeZtItem(
        {
          ...raw,
          ...(cached ? {
            title: cached.title || raw.title,
            status: cached.status || raw.status,
            statusLabel: cached.statusLabel || raw.statusLabel,
            rawState: cached.rawState || raw.rawState,
            assigneeId: cached.assigneeId !== undefined ? cached.assigneeId : raw.assigneeId,
            assigneeName: cached.assigneeName !== undefined ? cached.assigneeName : raw.assigneeName,
            story: cached.story || raw.story,
            storyCode: cached.storyCode || raw.storyCode,
            storyTitle: cached.storyTitle || raw.storyTitle,
            projectId: cached.projectId || raw.projectId,
            code: cached.code || raw.code,
            displayId: cached.displayId || raw.displayId,
            backendName: cached.backendName || raw.backendName,
            url: cached.url || raw.url,
          } : {}),
          ...(canonicalDefect ? { status: canonicalDefect.status, statusLabel: canonicalDefect.label } : {}),
        },
        raw.type || 'task',
        dcBase,
      );
      if (!merged || seenKeys.has(merged.key)) continue;
      seenKeys.add(merged.key);
      const itemBugs = getCachedRelatedBugsForBinding(merged, dcBase, dcAssigneeId);
      for (const bug of itemBugs) {
        if (bug?.id && !seenBugIds.has(String(bug.id))) {
          seenBugIds.add(String(bug.id));
          combinedBugs.push(bug);
        }
      }
      normalizedItems.push({ ...merged, relatedBugs: itemBugs, source: 'local' });
    }

    if (normalizedItems.length) {
      result[branch] = {
        ...normalizedItems[0],
        items: normalizedItems,
        relatedBugs: combinedBugs,
        source: 'local',
      };
    }
  }
  return result;
}

export function stripHtmlForPrompt(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractUrlsFromText(text) {
  const seen = new Set();
  const out = [];
  const matches = String(text || '').match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
  for (const raw of matches) {
    const clean = raw.replace(/[.,;，。；]+$/, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push({ url: clean, title: '相关链接', label: '文档链接' });
  }
  return out;
}

export function isZentaoItemInProgress(item) {
  if (!item) return false;
  const type = String(item.itemType || item.type || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
  const status = String(item.status || '').trim().toLowerCase();
  return type === 'bug' ? status === 'active' : (status === 'doing' || status === 'wait');
}

const DEVCOLLAB_ATTACHMENT_CACHE_TTL_MS = 10 * 60 * 1000;
const DEVCOLLAB_ATTACHMENT_CACHE_MAX = 30;
const DEVCOLLAB_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
const devCollabAttachmentCache = new Map<string, { at: number; dataUrl: string; mimeType: string; size: number }>();

function detectImageMimeFromBuffer(buf: Buffer): string {
  if (!buf || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (
    buf.length >= 12
    && buf.toString('ascii', 0, 4) === 'RIFF'
    && buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return '';
}

export async function fetchDevCollabAttachmentImage(dcCfg: any, attachmentId: string): Promise<any> {
  const cleanId = String(attachmentId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    return { ok: false, error: '无效的附件 ID' };
  }
  const baseUrl = String(dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const token = String(dcCfg?.token || '').trim();
  if (!baseUrl || !token) {
    return { ok: false, error: '尚未配置研发协作平台访问令牌' };
  }
  const cacheKey = `${baseUrl}|${cleanId}`;
  const cached = devCollabAttachmentCache.get(cacheKey);
  if (cached && Date.now() - cached.at < DEVCOLLAB_ATTACHMENT_CACHE_TTL_MS) {
    return { ok: true, dataUrl: cached.dataUrl, mimeType: cached.mimeType, size: cached.size };
  }
  try {
    const res = await fetch(`${baseUrl}/open/v1/attachments/${encodeURIComponent(cleanId)}/content`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `拉取附件图片失败 (HTTP ${res.status})` };
    }
    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > DEVCOLLAB_ATTACHMENT_MAX_BYTES) {
      return { ok: false, error: '图片体积超过 10MB，暂不支持预览' };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      return { ok: false, error: '附件内容为空' };
    }
    if (buf.length > DEVCOLLAB_ATTACHMENT_MAX_BYTES) {
      return { ok: false, error: '图片体积超过 10MB，暂不支持预览' };
    }
    const headerMime = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const mimeType = headerMime.startsWith('image/') ? headerMime : detectImageMimeFromBuffer(buf);
    if (!mimeType) {
      return { ok: false, error: '该附件不是可预览的图片格式' };
    }
    const dataUrl = `data:${mimeType};base64,${buf.toString('base64')}`;
    if (devCollabAttachmentCache.size >= DEVCOLLAB_ATTACHMENT_CACHE_MAX) {
      const oldestKey = devCollabAttachmentCache.keys().next().value;
      if (oldestKey) devCollabAttachmentCache.delete(oldestKey);
    }
    devCollabAttachmentCache.set(cacheKey, { at: Date.now(), dataUrl, mimeType, size: buf.length });
    return { ok: true, dataUrl, mimeType, size: buf.length };
  } catch (err: any) {
    return { ok: false, error: err?.message || '拉取附件图片超时或网络异常' };
  }
}

export async function devCollabApiRequest(dcCfg, apiPath, { method = 'GET', body = undefined, timeoutMs = 8000 }: any = {}): Promise<any> {
  const baseUrl = String(dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const token = String(dcCfg?.token || '').trim();
  if (!baseUrl || !token) {
    return { ok: false, status: 0, code: 'NOT_CONFIGURED', error: '请先在「任务源配置」中填写平台地址和访问令牌' };
  }
  const cleanPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  };
  const init: RequestInit = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = randomUUID();
    if (body !== undefined) init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(`${baseUrl}${cleanPath}`, init);
    const json: any = await res.json().catch(() => null);
    if (res.ok) {
      return { ok: true, status: res.status, data: json };
    }
    const errCode = String(json?.code || '').trim();
    let msg = String(json?.message || `HTTP ${res.status}`).trim();
    if (Array.isArray(json?.fields) && json.fields.length) {
      const firstFieldMsg = String(json.fields[0]?.message || '').trim();
      if (firstFieldMsg && !msg.includes(firstFieldMsg)) {
        msg = `${msg}（${firstFieldMsg}）`;
      }
    }
    if (res.status === 401 || errCode === 'UNAUTHENTICATED') {
      msg = '访问令牌无效、已吊销或已过期，请在平台「访问令牌」中重新生成';
    } else if (errCode === 'TOKEN_SCOPE_INSUFFICIENT') {
      msg = '访问令牌权限不足：当前令牌仅支持只读，请在平台「访问令牌」生成 read_write 权限令牌并在「任务源」中更新';
    }
    return { ok: false, status: res.status, code: errCode, error: msg };
  } catch (err) {
    return { ok: false, status: 0, code: 'NETWORK_ERROR', error: err?.message || '连接研发协作平台失败' };
  }
}

export function extractDevCollabPerson(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.userId || raw.id || raw.accountId || '').trim();
  const name = String(raw.displayName || raw.name || raw.realname || raw.nickname || raw.username || '').trim();
  const username = String(raw.username || raw.account || raw.email || '').trim();
  if (!id && !name) return null;
  return { id: id || name, name: name || username || id, username };
}

export async function fetchDevCollabPaged(dcCfg, basePath, { maxPages = 5, timeoutMs = 8000 } = {}) {
  const all = [];
  let cursor = '';
  for (let page = 0; page < maxPages; page++) {
    const sep = basePath.includes('?') ? '&' : '?';
    const urlPath = cursor ? `${basePath}${sep}cursor=${encodeURIComponent(cursor)}` : basePath;
    const res = await devCollabApiRequest(dcCfg, urlPath, { timeoutMs });
    if (!res.ok) {
      if (page === 0) return { ok: false, items: [], error: res.error, code: res.code };
      break;
    }
    const items = Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : []);
    all.push(...items);
    const nextCursor = String(res.data?.nextCursor || '').trim();
    if (!nextCursor || !items.length) break;
    cursor = nextCursor;
  }
  return { ok: true, items: all };
}

export async function detectLocalUserHints() {
  const hints = [];
  try {
    const gitName = await runGit(homedir(), ['config', '--global', 'user.name'], 1500).catch(() => null);
    if (gitName?.ok && gitName.stdout.trim()) hints.push(gitName.stdout.trim());
  } catch {}
  return [...new Set(hints.map((x) => x.trim()).filter((x) => x.length >= 2))];
}

export function guessCurrentPersonFromPeople(people, hints) {
  if (!Array.isArray(people) || !people.length || !Array.isArray(hints) || !hints.length) return null;
  for (const rawHint of hints) {
    const h = rawHint.toLowerCase();
    const exact = people.filter((p) => {
      const name = String(p.name || '').toLowerCase();
      const uname = String(p.username || '').toLowerCase();
      return name === h || uname === h || name.includes(`（${h}）`) || name.includes(`(${h})`);
    });
    if (exact.length === 1) return exact[0];
  }
  for (const rawHint of hints) {
    const h = rawHint.toLowerCase();
    const partial = people.filter((p) => String(p.name || '').toLowerCase().includes(h));
    if (partial.length === 1) return partial[0];
  }
  return null;
}

export async function testDevCollabConnection({ baseUrl, token, projectIds = [] }) {
  const dcCfg = { baseUrl: String(baseUrl || '').trim().replace(/\/+$/, ''), token: String(token || '').trim() };
  const projRes = await fetchDevCollabPaged(dcCfg, '/open/v1/projects?limit=50', { maxPages: 3, timeoutMs: 10000 });
  if (!projRes.ok) {
    return { ok: false, error: projRes.error || '连接失败', code: projRes.code || '' };
  }
  const projects = projRes.items
    .map((p) => ({
      id: String(p.id || '').trim(),
      name: String(p.name || p.id || '').trim(),
      active: p.active !== false,
      kind: String(p.kind || ''),
    }))
    .filter((p) => p.id);

  // 优先拉取已勾选项目 + 活跃项目的成员列表供用户选定本人身份
  const selectedSet = new Set(Array.isArray(projectIds) ? projectIds.map((x) => String(x || '').trim()).filter(Boolean) : []);
  const prioritized = [
    ...projects.filter((p) => selectedSet.has(p.id)),
    ...projects.filter((p) => p.active && !selectedSet.has(p.id)),
  ].slice(0, 8);
  const peopleMap = new Map();
  await runWithConcurrency(prioritized, 4, async (proj) => {
    const res = await fetchDevCollabPaged(dcCfg, `/open/v1/projects/${encodeURIComponent(proj.id)}/people`, { maxPages: 4, timeoutMs: 6000 });
    if (!res.ok) return;
    for (const raw of res.items) {
      const person = extractDevCollabPerson(raw);
      if (person && !peopleMap.has(person.id)) peopleMap.set(person.id, person);
    }
  });
  const people = Array.from(peopleMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const hints = await detectLocalUserHints();
  const suggestedPerson = guessCurrentPersonFromPeople(people, hints);
  const activeCount = projects.filter((p) => p.active).length;
  const mcp = await testDevCollabMcpConnection({ baseUrl: dcCfg.baseUrl, token: dcCfg.token });
  return {
    ok: true,
    projects,
    people,
    suggestedAssigneeId: suggestedPerson?.id || '',
    suggestedAssigneeName: suggestedPerson?.name || '',
    mcp,
    message: `连接成功：共检测到 ${projects.length} 个可见项目（${activeCount} 个活跃）`,
  };
}

export function isBackendTaskTitle(title) {
  const s = String(title || '').trim();
  if (!s) return false;
  return /后端|服务端/i.test(s);
}

export function mapDevCollabTaskToItem(task, { req, project, peopleMap, baseUrl, assigneeId, backendName = '' }) {
  if (!task || !task.id) return null;
  const content = task.content && typeof task.content === 'object' ? task.content : {};
  const rawState = String(task.state || 'pending').trim().toLowerCase();
  const st = DC_TASK_STATE_MAP[rawState] || { status: 'doing', label: rawState || '进行中' };
  const taskAssigneeId = String(content.assigneeId || '').trim();
  // 严格只保留指派给本人的任务
  if (assigneeId && taskAssigneeId !== assigneeId) return null;
  const assigneeName = peopleMap.get(taskAssigneeId)?.name || '';
  const isActiveState = ['doing', 'wait', 'pause'].includes(st.status);
  const isFinishedState = ['done', 'cancel', 'closed'].includes(st.status);
  const scopeTag = isActiveState ? 'assigned' : (isFinishedState ? 'finished' : 'all');
  const reqTitle = req?.currentContent?.content?.title || req?.currentContent?.fullContent?.title || '';
  return normalizeZtItem(
    {
      provider: 'devcollab',
      itemType: 'task',
      id: String(task.id),
      code: String(task.code || '').trim(),
      title: String(content.title || task.code || `任务 ${String(task.id).slice(0, 8)}`).trim(),
      status: st.status,
      statusLabel: st.label,
      rawState,
      story: String(task.requirementId || req?.id || ''),
      storyCode: String(req?.code || '').trim(),
      storyTitle: String(reqTitle || '').trim(),
      projectId: String(task.projectId || project?.id || ''),
      projectName: String(project?.name || '').trim(),
      assigneeId: taskAssigneeId,
      assigneeName,
      backendName: String(backendName || '').trim(),
      url: baseUrl ? `${baseUrl}/` : '',
      scopeTag,
    },
    'task',
    baseUrl,
  );
}

export function mapDevCollabDefectToItem(
  defect,
  { reqMap, project, peopleMap, baseUrl, assigneeId, backendName = '', allowOtherAssignee = false },
) {
  if (!defect || !defect.id) return null;
  const rawState = String(defect.state || 'triage').trim().toLowerCase();
  const st = DC_DEFECT_STATE_MAP[rawState] || { status: 'active', label: rawState || '激活' };
  const defAssigneeId = String(defect.assigneeId || '').trim();
  // 列表拉取严格只保留指派给本人的缺陷；按单条 ID 精确回查已绑定项时允许其他指派人（如提交复测后已转交测试）
  if (!allowOtherAssignee && assigneeId && defAssigneeId !== assigneeId) return null;
  const assigneeName = String(defect.assigneeName || peopleMap.get(defAssigneeId)?.name || '').trim();
  const isActiveState = st.status === 'active';
  const isFinishedState = st.status === 'resolved' || st.status === 'closed';
  const scopeTag = isActiveState ? 'assigned' : (isFinishedState ? 'finished' : 'all');
  const req = defect.requirementId ? reqMap.get(String(defect.requirementId)) : null;
  const reqTitle = req?.currentContent?.content?.title || req?.currentContent?.fullContent?.title || '';
  return normalizeZtItem(
    {
      provider: 'devcollab',
      itemType: 'bug',
      id: String(defect.id),
      code: String(defect.code || '').trim(),
      title: String(defect.title || defect.code || `缺陷 ${String(defect.id).slice(0, 8)}`).trim(),
      status: st.status,
      statusLabel: st.label,
      rawState,
      story: String(defect.requirementId || ''),
      storyCode: String(req?.code || '').trim(),
      storyTitle: String(reqTitle || '').trim(),
      projectId: String(defect.projectId || project?.id || ''),
      projectName: String(project?.name || '').trim(),
      assigneeId: defAssigneeId,
      assigneeName,
      backendName: String(backendName || '').trim(),
      url: baseUrl ? `${baseUrl}/` : '',
      scopeTag,
    },
    'bug',
    baseUrl,
  );
}

export async function fetchDevCollabItems(dcCfg, { forceRefresh = false } = {}) {
  const baseUrl = String(dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const token = String(dcCfg?.token || '').trim();
  const assigneeId = String(dcCfg?.assigneeId || '').trim();
  const selectedIds = Array.isArray(dcCfg?.projectIds) ? dcCfg.projectIds : [];
  if (!baseUrl || !token) {
    return {
      items: [],
      projects: [],
      people: [],
      warning: '尚未配置研发协作平台，请点顶部「任务源」填写平台地址与访问令牌',
    };
  }
  if (!assigneeId) {
    return {
      items: [],
      projects: [],
      people: [],
      warning: '请先点顶部「任务源」选择你的身份（姓名），以只获取指派给你的任务',
    };
  }
  const cacheKey = `${baseUrl}|${token.slice(0, 12)}|${assigneeId}|${selectedIds.join(',')}`;
  const now = Date.now();
  if (!forceRefresh && devCollabLiveCache.cacheKey === cacheKey && devCollabLiveCache.items.length > 0 && now - devCollabLiveCache.at < 90000) {
    // 命中短期缓存时直接秒返列表，已绑定项状态补查转为后台静默执行
    void syncDevCollabBoundStoreItems(
      dcCfg,
      new Map(devCollabLiveCache.items.map((it) => [it.key, it])),
      { forceRefresh: false },
    ).catch(() => {});
    return {
      items: devCollabLiveCache.items,
      projects: devCollabLiveCache.projects,
      people: devCollabLiveCache.people,
      warning: devCollabLiveCache.warning,
    };
  }

  const [projRes, myWorkRes] = await Promise.all([
    fetchDevCollabPaged(dcCfg, '/open/v1/projects?limit=50', { maxPages: 3, timeoutMs: 10000 }),
    fetchDevCollabPaged(dcCfg, '/open/v1/my-work?limit=50', { maxPages: 2, timeoutMs: 6000 }).catch(() => ({ ok: false, items: [] })),
  ]);
  if (!projRes.ok) {
    return {
      items: devCollabLiveCache.cacheKey === cacheKey ? devCollabLiveCache.items : [],
      projects: devCollabLiveCache.projects,
      people: devCollabLiveCache.people,
      warning: projRes.error || '拉取研发协作平台项目失败',
    };
  }
  const allProjects = projRes.items.filter((p) => p?.id);
  const projById = new Map(allProjects.map((p) => [String(p.id), p]));
  const selectedSet = new Set(selectedIds);
  const targetProjects = selectedSet.size > 0
    ? allProjects.filter((p) => selectedSet.has(String(p.id)))
    : allProjects.filter((p) => p.active !== false).slice(0, 12);

  const peopleMap = new Map();
  const reqList = [];
  const reqMap = new Map();
  const defectPairs = [];

  await runWithConcurrency(targetProjects, 6, async (proj) => {
    const pid = encodeURIComponent(String(proj.id));
    const [rRes, dRes, pRes] = await Promise.all([
      fetchDevCollabPaged(dcCfg, `/open/v1/projects/${pid}/requirements?limit=50`, { maxPages: 4, timeoutMs: 8000 }),
      fetchDevCollabPaged(dcCfg, `/open/v1/projects/${pid}/defects?limit=50&assigneeId=${encodeURIComponent(assigneeId)}`, { maxPages: 3, timeoutMs: 8000 }),
      fetchDevCollabPaged(dcCfg, `/open/v1/projects/${pid}/people`, { maxPages: 4, timeoutMs: 6000 }),
    ]);
    if (pRes.ok) {
      for (const raw of pRes.items) {
        const person = extractDevCollabPerson(raw);
        if (person && !peopleMap.has(person.id)) peopleMap.set(person.id, person);
      }
    }
    if (rRes.ok) {
      for (const r of rRes.items) {
        if (!r?.id) continue;
        reqMap.set(String(r.id), r);
        reqList.push({ req: r, project: proj });
      }
    }
    if (dRes.ok) {
      for (const d of dRes.items) {
        if (d?.id) defectPairs.push({ defect: d, project: proj });
      }
    }
  });

  // 从 /open/v1/my-work 补齐指派给本人的活跃任务与缺陷（即使所属项目未被手动勾选也不漏检）
  const myWorkActiveReqIds = new Set<string>();
  const seenDefectIds = new Set(defectPairs.map((p) => String(p.defect?.id || '')));
  const extraMyWorkDefects: Array<{ id: string; project: any }> = [];
  if (myWorkRes?.ok && Array.isArray(myWorkRes.items)) {
    for (const mw of myWorkRes.items) {
      if (!mw?.id) continue;
      const mwAid = String(mw.assignee_id || mw.assigneeId || '').trim();
      if (assigneeId && mwAid && mwAid !== assigneeId) continue;
      const mwPid = String(mw.project_id || mw.projectId || '').trim();
      const mwProj = projById.get(mwPid) || { id: mwPid, name: String(mw.project_name || mw.projectName || mwPid) };
      if (mw.kind === 'defect') {
        const did = String(mw.id);
        if (!seenDefectIds.has(did)) {
          seenDefectIds.add(did);
          extraMyWorkDefects.push({ id: did, project: mwProj });
        }
      } else if (mw.kind === 'task') {
        const rid = String(mw.requirement_id || mw.requirementId || '').trim();
        if (rid) {
          myWorkActiveReqIds.add(rid);
          if (!reqMap.has(rid)) {
            const stubReq = { id: rid, code: '', status: 'developing', updatedAt: mw.updated_at || '' };
            reqMap.set(rid, stubReq);
            reqList.push({ req: stubReq, project: mwProj });
          }
        }
      }
    }
  }

  // 优先拉取命中 my-work 活跃任务的需求，其次拉取活跃/近期更新需求，并发度提升至 12 缩短轮次耗时
  const sortedReqs = reqList
    .sort((a, b) => {
      const aMine = myWorkActiveReqIds.has(String(a.req.id)) ? 0 : 1;
      const bMine = myWorkActiveReqIds.has(String(b.req.id)) ? 0 : 1;
      if (aMine !== bMine) return aMine - bMine;
      const aDone = ['online', 'cancelled'].includes(a.req.status) || a.req.holdState === 'cancelled' ? 1 : 0;
      const bDone = ['online', 'cancelled'].includes(b.req.status) || b.req.holdState === 'cancelled' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      return String(b.req.updatedAt || '').localeCompare(String(a.req.updatedAt || ''));
    })
    .slice(0, 60);

  const collected = [];
  const reqBackendMap = new Map();
  await Promise.all([
    runWithConcurrency(sortedReqs, 12, async ({ req, project }) => {
      const tRes = await fetchDevCollabPaged(dcCfg, `/open/v1/requirements/${encodeURIComponent(String(req.id))}/local-tasks?limit=100`, { maxPages: 3, timeoutMs: 8000 });
      if (!tRes.ok) return;
      // 从同需求全量任务中直接提取对应后端负责人（零额外请求）
      const backendPeople = [];
      const seenBackend = new Set();
      for (const t of tRes.items) {
        if (!isBackendTaskTitle(t?.content?.title)) continue;
        const aid = String(t?.content?.assigneeId || '').trim();
        const aname = peopleMap.get(aid)?.name || '';
        const dedupKey = aid || aname;
        if (aname && !seenBackend.has(dedupKey)) {
          seenBackend.add(dedupKey);
          backendPeople.push({ id: aid, name: aname });
        }
      }
      const reqBackendFull = backendPeople.map((p) => p.name).join('、');
      if (reqBackendFull) reqBackendMap.set(String(req.id), reqBackendFull);

      for (const t of tRes.items) {
        const taskAid = String(t?.content?.assigneeId || '').trim();
        const selfIsBackend = isBackendTaskTitle(t?.content?.title);
        const taskBackendName = selfIsBackend
          ? backendPeople.filter((p) => p.id !== taskAid).map((p) => p.name).join('、')
          : reqBackendFull;
        const it = mapDevCollabTaskToItem(t, { req, project, peopleMap, baseUrl, assigneeId, backendName: taskBackendName });
        if (it) collected.push(it);
      }
    }),
    extraMyWorkDefects.length
      ? runWithConcurrency(extraMyWorkDefects, 6, async ({ id, project }) => {
          const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(id)}`, { timeoutMs: 6000 });
          if (dRes.ok && dRes.data?.id) {
            defectPairs.push({ defect: dRes.data, project });
          }
        })
      : Promise.resolve(),
  ]);

  for (const { defect, project } of defectPairs) {
    const defectBackendName = defect.requirementId ? (reqBackendMap.get(String(defect.requirementId)) || '') : '';
    const it = mapDevCollabDefectToItem(defect, { reqMap, project, peopleMap, baseUrl, assigneeId, backendName: defectBackendName });
    if (it) collected.push(it);
  }

  // 若本地已绑定记录缺失或变更了 backendName / 状态 / 指派人（包括提交复测后已改派给测试的缺陷），统一单条补查并回写
  const byKey = new Map(collected.map((it) => [it.key, it]));
  await syncDevCollabBoundStoreItems(dcCfg, byKey, {
    forceRefresh,
    peopleMap,
    reqMap,
    reqBackendMap,
  });

  const warning = '';
  const projectsSummary = allProjects.map((p) => ({ id: String(p.id), name: String(p.name || p.id), active: p.active !== false }));
  const peopleSummary = Array.from(peopleMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  devCollabLiveCache = {
    at: Date.now(),
    cacheKey,
    items: collected,
    projects: projectsSummary,
    people: peopleSummary,
    warning,
  };
  return {
    items: collected,
    projects: projectsSummary,
    people: peopleSummary,
    warning,
  };
}

export async function lookupDevCollabItem(dcCfg, rawIdOrCode, type = 'task') {
  const query = String(rawIdOrCode || '').trim();
  if (!query) throw new Error('请输入有效的任务/缺陷 ID 或编号');
  const cleanType = type === 'bug' ? 'bug' : 'task';
  const baseUrl = String(dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const assigneeId = String(dcCfg?.assigneeId || '').trim();

  // 1. 先尝试从缓存按编号/ID 匹配
  const qLower = query.toLowerCase();
  const cachedHit = devCollabLiveCache.items.find((it) => (
    String(it.id).toLowerCase() === qLower
    || String(it.code || '').toLowerCase() === qLower
    || String(it.displayId || '').toLowerCase() === qLower
  ));
  if (cachedHit) return cachedHit;

  // 2. 直连 OpenAPI 按 ID 精确查询
  if (cleanType === 'bug') {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(query)}`, { timeoutMs: 8000 });
    if (dRes.ok && dRes.data?.id) {
      return mapDevCollabDefectToItem(dRes.data, {
        reqMap: new Map(),
        project: null,
        peopleMap: new Map(),
        baseUrl,
        assigneeId,
        allowOtherAssignee: true,
      });
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(query)}`, { timeoutMs: 8000 });
    if (tRes.ok && tRes.data?.task?.id) {
      let req = null;
      if (tRes.data.task.requirementId) {
        const rRes = await devCollabApiRequest(dcCfg, `/open/v1/requirements/${encodeURIComponent(String(tRes.data.task.requirementId))}`, { timeoutMs: 6000 });
        if (rRes.ok && rRes.data?.id) req = rRes.data;
      }
      return mapDevCollabTaskToItem(tRes.data.task, { req, project: null, peopleMap: new Map(), baseUrl, assigneeId });
    }
  }

  // 3. 若用户按编号搜索（如 TASK-12），强制刷新列表再找一次
  const live = await fetchDevCollabItems(dcCfg, { forceRefresh: true });
  const freshHit = live.items.find((it) => (
    String(it.id).toLowerCase() === qLower
    || String(it.code || '').toLowerCase() === qLower
    || String(it.displayId || '').toLowerCase() === qLower
  ));
  if (freshHit) return freshHit;

  throw new Error(`未在研发协作平台中找到 ${cleanType === 'bug' ? '缺陷' : '任务'}「${query}」`);
}

export async function fetchDevCollabDetailForNewSession(binding) {
  const cfg = readTaskSourceConfig();
  const dcCfg = cfg.devcollab;
  if (!dcCfg.baseUrl || !dcCfg.token || !binding?.id) return null;
  const isBug = binding.type === 'bug';
  const itemId = String(binding.id).trim();
  let taskDetail = null;
  let defectDetail = null;
  let reqDetail = null;
  let poolDetail = null;
  let reqId = String(binding.story || '').trim();
  let poolId = '';

  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (dRes.ok && dRes.data?.id) {
      defectDetail = dRes.data;
      if (defectDetail.requirementId) reqId = String(defectDetail.requirementId);
      if (defectDetail.poolRequestId) poolId = String(defectDetail.poolRequestId);
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (tRes.ok && tRes.data?.task?.id) {
      taskDetail = tRes.data;
      if (taskDetail.task.requirementId) reqId = String(taskDetail.task.requirementId);
    }
  }

  if (reqId) {
    const rRes = await devCollabApiRequest(dcCfg, `/open/v1/requirements/${encodeURIComponent(reqId)}`, { timeoutMs: 8000 });
    if (rRes.ok && rRes.data?.id) {
      reqDetail = rRes.data;
      if (!poolId && reqDetail.poolRequestId) poolId = String(reqDetail.poolRequestId);
      if (!reqDetail.currentContent && reqDetail.currentVersion) {
        const vRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/requirements/${encodeURIComponent(reqId)}/versions/${encodeURIComponent(String(reqDetail.currentVersion))}`,
          { timeoutMs: 6000 },
        );
        if (vRes.ok && vRes.data) reqDetail.currentContent = vRes.data;
      }
    }
  }

  if (poolId) {
    const pRes = await devCollabApiRequest(dcCfg, `/open/v1/pool/${encodeURIComponent(poolId)}`, { timeoutMs: 6000 });
    if (pRes.ok && pRes.data?.id) {
      poolDetail = pRes.data;
    }
  }

  const rawState = isBug
    ? String(defectDetail?.state || binding.rawState || '').toLowerCase()
    : String(taskDetail?.task?.state || binding.rawState || '').toLowerCase();
  const mappedState = isBug
    ? (DC_DEFECT_STATE_MAP[rawState] || { status: binding.status || 'active', label: binding.statusLabel || '修复中' })
    : (DC_TASK_STATE_MAP[rawState] || { status: binding.status || 'doing', label: binding.statusLabel || '进行中' });

  return {
    provider: 'devcollab',
    isBug,
    binding,
    taskDetail,
    defectDetail,
    reqDetail,
    poolDetail,
    status: mappedState.status,
    statusLabel: mappedState.label,
    baseUrl: dcCfg.baseUrl,
  };
}

export function buildDevCollabDetailView({ isBug, binding, taskDetail, defectDetail, reqDetail, poolDetail, status, statusLabel, baseUrl }) {
  const typeLabel = isBug ? '缺陷' : '需求任务';
  const task = taskDetail?.task || null;
  const tc = task?.content && typeof task.content === 'object' ? task.content : {};
  const code = String(isBug ? (defectDetail?.code || binding.code || '') : (task?.code || binding.code || '')).trim();
  const displayId = code || binding.displayId || String(binding.id).slice(0, 8);
  const title = String(isBug ? (defectDetail?.title || binding.title) : (tc.title || binding.title) || `${typeLabel} ${displayId}`).trim();
  const priority = isBug
    ? (defectDetail?.priority ? `P${defectDetail.priority}` : '')
    : (tc.priority ? `P${tc.priority}` : '');
  const severity = isBug ? String(defectDetail?.severity || '').trim() : '';
  const environment = isBug ? String(defectDetail?.environment || '').trim() : '';
  const resolution = isBug ? String(defectDetail?.resolution || '').trim() : '';
  const blockingReason = String(
    isBug ? (defectDetail?.blockedReason || '') : (taskDetail?.blockingReason || '')
  ).trim();
  const startDate = !isBug ? String(tc.startDate || '').trim() : '';
  const endDate = !isBug ? String(tc.endDate || '').trim() : '';
  const estimateHours = !isBug && tc.estimateHours != null && tc.estimateHours !== '' ? Number(tc.estimateHours) : null;
  const baseBranch = !isBug ? String(tc.baseBranch || '').trim() : '';
  const assigneeName = String(
    (isBug ? defectDetail?.assigneeName : '') || binding.assigneeName || ''
  ).trim();
  const createdByName = String(isBug ? (defectDetail?.createdByName || '') : '').trim();

  // Parent task
  const rawParent = !isBug ? taskDetail?.parent : null;
  const parent = rawParent && (rawParent.id || rawParent.code)
    ? {
      id: String(rawParent.id || ''),
      code: String(rawParent.code || '').trim(),
      title: String(rawParent.content?.title || rawParent.code || '').trim(),
      stateLabel: DC_TASK_STATE_MAP[String(rawParent.state || '').toLowerCase()]?.label || String(rawParent.state || ''),
      description: stripHtmlForPrompt(rawParent.content?.description || ''),
      acceptance: stripHtmlForPrompt(rawParent.content?.acceptance || ''),
    }
    : null;

  // Children tasks
  const children = !isBug && Array.isArray(taskDetail?.children)
    ? taskDetail.children.slice(0, 30).map((ch) => ({
      id: String(ch?.id || ''),
      code: String(ch?.code || '').trim(),
      title: String(ch?.content?.title || ch?.code || ch?.id || '').trim(),
      stateLabel: DC_TASK_STATE_MAP[String(ch?.state || '').toLowerCase()]?.label || String(ch?.state || ''),
    }))
    : [];

  const description = stripHtmlForPrompt(isBug ? (defectDetail?.description || '') : (tc.description || ''));
  const acceptance = !isBug ? stripHtmlForPrompt(tc.acceptance || '') : '';
  const actualResult = isBug ? stripHtmlForPrompt(defectDetail?.actualResult || '') : '';
  const expectedResult = isBug ? stripHtmlForPrompt(defectDetail?.expectedResult || '') : '';

  // Requirement sections (prefer fullContent, fallback to cardContent)
  const reqCode = String(reqDetail?.code || defectDetail?.requirementCode || binding.storyCode || '').trim();
  const cardContent = reqDetail?.currentContent?.content && typeof reqDetail.currentContent.content === 'object'
    ? reqDetail.currentContent.content
    : {};
  const fullContent = reqDetail?.currentContent?.fullContent && typeof reqDetail.currentContent.fullContent === 'object'
    ? reqDetail.currentContent.fullContent
    : {};
  const reqTitle = String(cardContent.title || fullContent.title || binding.storyTitle || '').trim();
  const reqSections = [];
  const pushReqSec = (heading, val) => {
    const clean = stripHtmlForPrompt(val || '');
    if (clean) reqSections.push({ heading, body: clean });
  };
  pushReqSec('背景与目标', fullContent.backgroundGoals || cardContent.purpose);
  pushReqSec('变更说明 / 需求范围', fullContent.scope || cardContent.changeSpec);
  pushReqSec('涉及角色与场景', fullContent.actorsScenarios);
  pushReqSec('业务流程', fullContent.businessFlow);
  pushReqSec('业务规则', fullContent.businessRules);
  pushReqSec('影响范围 / 数据权限', fullContent.dataPermissions || cardContent.impactScope);
  pushReqSec('异常与边界条件', fullContent.exceptionBoundaries);
  pushReqSec('需求验收标准', fullContent.acceptance || cardContent.acceptance);

  const requirement = (reqDetail || reqCode || reqTitle || reqSections.length)
    ? {
      id: String(reqDetail?.id || binding.story || ''),
      code: reqCode,
      title: reqTitle,
      status: String(reqDetail?.status || reqDetail?.state || ''),
      productScheduleOn: String(reqDetail?.productScheduleOn || '').trim(),
      sections: reqSections,
      prdUrl: String(reqDetail?.prdUrl || '').trim(),
      prototypeUrl: String(reqDetail?.prototypeUrl || '').trim(),
      aiToolUrl: String(reqDetail?.aiToolUrl || '').trim(),
    }
    : null;

  // Pool request details & external analyses
  const poolAnalyses = Array.isArray(poolDetail?.externalAnalyses)
    ? poolDetail.externalAnalyses
      .map((a) => ({
        summary: stripHtmlForPrompt(a?.summary || ''),
        prdMarkdown: stripHtmlForPrompt(a?.prdMarkdown || ''),
        prdUrl: String(a?.prdUrl || '').trim(),
        prototypeUrl: String(a?.prototypeUrl || '').trim(),
      }))
      .filter((a) => a.summary || a.prdMarkdown || a.prdUrl || a.prototypeUrl)
    : [];
  const pool = poolDetail
    ? {
      id: String(poolDetail.id || ''),
      title: String(poolDetail.title || '').trim(),
      description: stripHtmlForPrompt(poolDetail.description || ''),
      acceptance: stripHtmlForPrompt(poolDetail.acceptance || ''),
      prdUrl: String(poolDetail.prdUrl || '').trim(),
      prototypeUrl: String(poolDetail.prototypeUrl || '').trim(),
      analyses: poolAnalyses,
    }
    : null;

  // Aggregate URLs across ALL structured & text fields
  const seenUrls = new Set();
  const links = [];
  const pushLink = (url, label) => {
    const u = String(url || '').trim();
    if (!u || !/^https?:\/\//i.test(u) || seenUrls.has(u)) return;
    seenUrls.add(u);
    let finalLabel = label || '相关链接';
    if (finalLabel === '文档链接' || finalLabel === '相关链接') {
      if (/feishu\.cn|larksuite\.com/i.test(u)) finalLabel = '飞书文档';
      else if (/apifox\.cn/i.test(u)) finalLabel = '接口文档';
      else if (/lanhuapp\.com|codesign|figma\.com|modao|mastergo/i.test(u)) finalLabel = '原型/设计稿';
      else if (/prd/i.test(u)) finalLabel = 'PRD 文档';
    }
    links.push({ url: u, label: finalLabel });
  };
  pushLink(reqDetail?.prdUrl, 'PRD 文档');
  pushLink(reqDetail?.prototypeUrl, '原型链接');
  pushLink(reqDetail?.aiToolUrl, 'AI 辅助资料');
  pushLink(poolDetail?.prdUrl, '需求池 PRD');
  pushLink(poolDetail?.prototypeUrl, '需求池原型');
  for (const an of poolAnalyses) {
    pushLink(an.prdUrl, '分析 PRD');
    pushLink(an.prototypeUrl, '分析原型');
  }
  const allTextBlobs = [
    tc.description,
    tc.acceptance,
    rawParent?.content?.description,
    rawParent?.content?.acceptance,
    defectDetail?.description,
    defectDetail?.actualResult,
    defectDetail?.expectedResult,
    ...Object.values(cardContent || {}).filter((v) => typeof v === 'string'),
    ...Object.values(fullContent || {}).filter((v) => typeof v === 'string'),
    poolDetail?.description,
    poolDetail?.acceptance,
    ...poolAnalyses.flatMap((a) => [a.summary, a.prdMarkdown]),
  ].filter(Boolean).join('\n');
  for (const lk of extractUrlsFromText(allTextBlobs)) {
    pushLink(lk.url, lk.label || '相关链接');
  }

  // Copy-friendly markdown representation
  const md = [
    `# [${displayId}] ${title}`,
    `- 类型：${typeLabel} · 状态：${statusLabel}${priority ? ` · ${priority}` : ''}${severity ? ` · 严重程度：${severity}` : ''}`,
    ...(reqCode || reqTitle ? [`- 关联需求：${reqCode}${reqTitle ? ` ${reqTitle}` : ''}`] : []),
    ...(startDate || endDate ? [`- 计划排期：${startDate || '?'} ~ ${endDate || '?'}`] : []),
    ...(estimateHours ? [`- 预估工时：${estimateHours}h`] : []),
    ...(baseBranch ? [`- 建议基线分支：${baseBranch}`] : []),
    ...(environment ? [`- 环境：${environment}`] : []),
    ...(blockingReason ? [`- 阻塞原因：${blockingReason}`] : []),
  ];
  if (parent) {
    md.push('', `## 父任务：${parent.code ? `${parent.code} ` : ''}${parent.title}${parent.stateLabel ? `（${parent.stateLabel}）` : ''}`);
    if (parent.description) md.push(parent.description);
  }
  if (description) md.push('', isBug ? '## 缺陷详情与复现' : '## 任务描述', description);
  if (actualResult) md.push('', '## 实际结果', actualResult);
  if (expectedResult) md.push('', '## 预期结果', expectedResult);
  if (acceptance) md.push('', '## 任务验收标准', acceptance);
  if (children.length) {
    md.push('', '## 子任务清单');
    children.forEach((ch, idx) => md.push(`${idx + 1}. ${ch.code ? `[${ch.code}] ` : ''}${ch.title}${ch.stateLabel ? `（${ch.stateLabel}）` : ''}`));
  }
  if (reqSections.length) {
    md.push('', `## 关联需求正文${reqCode ? `（${reqCode}）` : ''}`);
    reqSections.forEach((sec) => md.push('', `### ${sec.heading}`, sec.body));
  }
  if (pool && (pool.description || pool.acceptance || pool.analyses.length)) {
    md.push('', `## 需求池补充${pool.title ? `（${pool.title}）` : ''}`);
    if (pool.description) md.push(pool.description);
    if (pool.acceptance) md.push('', `**验收标准**：\n${pool.acceptance}`);
    pool.analyses.forEach((an, idx) => {
      if (an.summary) md.push('', `### 分析摘要 ${pool.analyses.length > 1 ? idx + 1 : ''}`.trim(), an.summary);
      if (an.prdMarkdown) md.push('', '### 需求分析文档', an.prdMarkdown);
    });
  }
  if (links.length) {
    md.push('', '## 相关文档链接');
    links.forEach((lk, i) => md.push(`${i + 1}. [${lk.label}] ${lk.url}`));
  }

  return {
    id: String(binding.id || ''),
    code,
    displayId,
    type: isBug ? 'bug' : 'task',
    typeLabel,
    title,
    status,
    statusLabel,
    priority,
    severity,
    environment,
    resolution,
    blockingReason,
    startDate,
    endDate,
    estimateHours,
    baseBranch,
    assigneeName,
    createdByName,
    parent,
    description,
    acceptance,
    actualResult,
    expectedResult,
    children,
    requirement,
    pool,
    links,
    baseUrl: baseUrl || '',
    url: buildDevCollabItemUrl({
      baseUrl: baseUrl || '',
      type: isBug ? 'bug' : 'task',
      projectId: String((isBug ? defectDetail?.projectId : task?.projectId) || binding.projectId || '').trim(),
      id: String((isBug ? defectDetail?.id : task?.id) || binding.id || '').trim(),
      requirementId: String((isBug ? defectDetail?.requirementId : task?.requirementId) || reqDetail?.id || binding.story || '').trim(),
    }) || binding.url || baseUrl || '',
    markdown: md.join('\n'),
  };
}

export function classifyDocUrlLabel(url: string): string {
  const s = String(url || '').toLowerCase();
  if (/feishu\.cn|larkoffice\.com/.test(s)) return '飞书文档';
  if (/apifox\.(cn|com)/.test(s)) return 'Apifox 接口';
  if (/lanhuapp\.com/.test(s)) return '蓝湖设计图';
  if (/codesign\.qq\.com/.test(s)) return 'CodeDesign 原型';
  if (/docs\.qq\.com|doc\.weixin\.qq\.com/.test(s)) return '腾讯/企微文档';
  if (/figma\.com/.test(s)) return 'Figma 设计图';
  if (/modao\.cc|mastergo\.com|js\.design/.test(s)) return '原型/设计图';
  if (/notion\.(so|site)/.test(s)) return 'Notion 文档';
  if (/yuque\.com/.test(s)) return '语雀文档';
  if (/zentao/.test(s)) return '禅道需求';
  return '补充文档链接';
}

function formatExtraPlanContextLines(extraContext = '', extraDocs: any[] = []): string[] {
  const clean = String(extraContext || '').trim().slice(0, 12000);
  const docs = (Array.isArray(extraDocs) ? extraDocs : [])
    .filter((d) => d && typeof d === 'object' && (d.content || d.path))
    .slice(0, 8);
  if (!clean && !docs.length) return [];
  const out: string[] = [
    '',
    '### 补充需求文档与说明（创建工作树时手动补充）',
  ];
  if (clean) {
    out.push(clean);
  }
  const extraLinks = clean ? extractUrlsFromText(clean) : [];
  if (extraLinks.length) {
    out.push('', '#### 补充文档链接（请优先阅读）');
    extraLinks.forEach((lk, i) => {
      out.push(`${i + 1}. **[${classifyDocUrlLabel(lk.url)}]** ${lk.url}`);
    });
  }
  if (docs.length) {
    let remainingBudget = 48000;
    out.push('', '#### 补充文档附件（请优先阅读）');
    docs.forEach((doc, idx) => {
      const name = String(doc.name || `附件${idx + 1}`).trim();
      const rawContent = String(doc.content || '');
      const localPath = String(doc.path || '').trim();
      if (rawContent && remainingBudget > 0) {
        const take = Math.min(24000, remainingBudget);
        const body = rawContent.slice(0, take);
        const isCut = rawContent.length > take || Boolean(doc.truncated);
        remainingBudget -= body.length;
        out.push(
          '',
          `##### ${idx + 1}. ${name}${localPath ? `（\`${localPath}\`）` : ''}`,
          body + (isCut ? '\n\n...（附件内容较长已截断）' : ''),
        );
      } else if (localPath) {
        out.push(`${idx + 1}. **${name}**：本地路径 \`${localPath}\`（请使用文件读取工具查看内容）`);
      }
    });
  }
  return out;
}

export function buildDevCollabSessionIntroPrompt(fetched) {
  const { branch, worktreePath, extraContext = '', extraDocs = [] } = fetched;
  const view = buildDevCollabDetailView(fetched);
  const isBug = view.type === 'bug';
  const typeLabel = isBug ? '缺陷' : '任务';
  const priText = view.priority || view.severity || '';

  const lines = [
    `当前分支 \`${branch}\` 已关联研发协作平台${typeLabel} **${view.displayId}**：${view.title}`,
    '',
    '以下是自动拉取的任务及关联需求内容。请你先帮我**梳理需求并结合当前仓库相关代码整理一份清晰的开发计划方案（暂不要修改任何代码）**，完成后向我确认**是否按此方案开始开发**：',
    '',
    '### 任务概览',
    `- **编号**：${view.displayId}（${typeLabel} · ${view.statusLabel}${priText ? ` · ${priText}` : ''}）`,
    `- **标题**：${view.title}`,
    ...(view.requirement?.code || view.requirement?.title
      ? [`- **关联需求**：${view.requirement.code}${view.requirement.title ? ` ${view.requirement.title}` : ''}`]
      : []),
    ...(view.startDate || view.endDate ? [`- **计划排期**：${view.startDate || '?'} ~ ${view.endDate || '?'}`] : []),
    ...(view.estimateHours ? [`- **预估工时**：${view.estimateHours}h`] : []),
    ...(view.baseBranch ? [`- **建议基线分支**：\`${view.baseBranch}\``] : []),
    ...(view.blockingReason ? [`- **阻塞原因**：${view.blockingReason}`] : []),
    ...(view.baseUrl ? [`- **平台地址**：${view.baseUrl}`] : []),
    `- **分支 / 工作区**：\`${branch}\`${worktreePath ? `（\`${worktreePath}\`）` : ''}`,
  ];

  if (view.parent) {
    const pParts = [`- **父任务**：${view.parent.code ? `${view.parent.code} ` : ''}${view.parent.title}${view.parent.stateLabel ? `（${view.parent.stateLabel}）` : ''}`];
    if (view.parent.description && view.parent.description !== view.description) {
      pParts.push(view.parent.description.slice(0, 1500));
    }
    lines.push('', '### 父任务上下文', pParts.join('\n'));
  }

  if (isBug) {
    const bugParts = [];
    if (view.environment) bugParts.push(`- **环境**：${view.environment}`);
    if (view.severity) bugParts.push(`- **严重程度**：${view.severity}`);
    if (view.description) bugParts.push('', view.description);
    if (view.actualResult) bugParts.push('', `**实际结果**：\n${view.actualResult}`);
    if (view.expectedResult) bugParts.push('', `**预期结果**：\n${view.expectedResult}`);
    if (bugParts.length) lines.push('', '### 缺陷详情与复现', bugParts.join('\n').slice(0, 4000));
  } else {
    if (view.description) lines.push('', '### 任务描述', view.description.slice(0, 4000));
    if (view.acceptance) lines.push('', '### 任务验收标准', view.acceptance.slice(0, 2000));
    if (view.children.length) {
      lines.push('', '### 子任务清单');
      view.children.slice(0, 20).forEach((ch, idx) => {
        lines.push(`${idx + 1}. ${ch.code ? `[${ch.code}] ` : ''}${ch.title}${ch.stateLabel ? `（${ch.stateLabel}）` : ''}`);
      });
    }
  }

  if (view.requirement?.sections?.length) {
    const reqMd = view.requirement.sections
      .map((s) => `#### ${s.heading}\n${s.body.slice(0, 2500)}`)
      .join('\n\n')
      .slice(0, 7000);
    lines.push('', `### 关联需求正文${view.requirement.code ? `（${view.requirement.code}）` : ''}`, reqMd);
  }

  if (view.pool && (view.pool.description || view.pool.acceptance || view.pool.analyses.length)) {
    const poolParts = [];
    if (view.pool.description) poolParts.push(view.pool.description.slice(0, 2000));
    if (view.pool.acceptance) poolParts.push(`**验收标准**：\n${view.pool.acceptance.slice(0, 1200)}`);
    view.pool.analyses.slice(0, 3).forEach((an) => {
      if (an.summary) poolParts.push(`**外部分析摘要**：\n${an.summary.slice(0, 1500)}`);
      if (an.prdMarkdown) poolParts.push(`**需求分析正文**：\n${an.prdMarkdown.slice(0, 3000)}`);
    });
    if (poolParts.length) {
      lines.push('', `### 需求池补充资料${view.pool.title ? `（${view.pool.title}）` : ''}`, poolParts.join('\n\n').slice(0, 5000));
    }
  }

  if (view.links.length) {
    lines.push('', '### 相关文档链接');
    view.links.forEach((lk, i) => lines.push(`${i + 1}. **[${lk.label}]** ${lk.url}`));
  }

  const extraLines = formatExtraPlanContextLines(extraContext, extraDocs);
  if (extraLines.length) {
    lines.push(...extraLines);
  }

  if (getDevCollabMcpStatus(view.baseUrl).configured) {
    lines.push(
      '',
      '> 提示：当前已接入 `devcollab` MCP；如需核对最新任务/需求/缺陷详情、操作日志或同步状态，可直接调用 `devcollab` MCP 工具（如 `get_task`、`get_defect`、`get_requirement`、`list_operations`、`log_operation` 等）。',
    );
  }

  lines.push(
    '',
    '---',
    '**请按以下要求回复（仅输出需求整理与任务计划方案，暂勿修改任何代码）：**',
    '1. 如果上面附带了 PRD / 飞书文档 / 原型 / 接口文档链接，请先按项目规范读取其中关键内容，再结合任务正文与当前仓库相关代码一并分析。',
    '2. 输出简洁、可落地的 **需求与任务计划方案**：',
    '   - **需求背景与目标**：概括本次要解决的问题与预期结果',
    '   - **核心改动点与实现计划**：定位涉及的页面/组件/接口/模块，列出清晰的改动思路与实施步骤',
    '   - **边界条件与验收要点**：提炼关键限制、异常场景与自测检查点',
    '   - **待确认疑问**：如有需求模糊或接口待定项请集中列出',
    '3. 最后明确询问我：**「以上任务计划方案是否准确？是否需要现在开始开发？」**，等我确认后再动手写代码。',
  );

  const shortTitle = view.title.length > 34 ? `${view.title.slice(0, 34)}…` : view.title;
  return {
    title: `${view.displayId} ${shortTitle}`,
    prompt: lines.join('\n'),
    item: {
      id: view.id,
      displayId: view.displayId,
      provider: 'devcollab',
      type: view.type,
      title: view.title,
      status: view.status,
      statusLabel: view.statusLabel,
    },
  };
}

export async function resolveZentaoPromptForBranch(
  mainRepoRoot,
  branchName,
  worktreePath,
  taskKey = '',
  extraContext = '',
  extraDocs: any[] = [],
) {
  if (!mainRepoRoot || !branchName) return null;
  if (!getTaskSourceSummary().available) return null;
  const bindings = computeZentaoBindingsForRepo(mainRepoRoot);
  const binding = bindings[branchName];
  if (!binding) return null;
  const allItems = extractBindingItems(binding);
  const cleanTaskKey = String(taskKey || '').trim();
  const scopedItems = cleanTaskKey
    ? allItems.filter((it) => String(it.key || '') === cleanTaskKey || String(it.id || '') === cleanTaskKey)
    : allItems;
  const eligible = scopedItems.filter((it) => isZentaoItemInProgress(it) || it.status === 'pause');
  if (!eligible.length) return null;

  const fetchedList = (await Promise.all(
    eligible.slice(0, 6).map(async (it) => {
      const fetched = await fetchDevCollabDetailForNewSession(it).catch(() => null);
      if (!fetched) return null;
      if (!['doing', 'wait', 'pause', 'active'].includes(fetched.status)) {
        syncDevCollabItemStateLocally(String(it.id), it.type === 'bug', {
          status: fetched.status || it.status,
          statusLabel: fetched.statusLabel || it.statusLabel,
        });
        return null;
      }
      return fetched;
    }),
  )).filter(Boolean);

  if (!fetchedList.length) return null;
  if (fetchedList.length === 1) {
    return buildDevCollabSessionIntroPrompt({ ...fetchedList[0], branch: branchName, worktreePath, extraContext, extraDocs });
  }

  const builtParts = fetchedList.map((f) => buildDevCollabSessionIntroPrompt({ ...f, branch: branchName, worktreePath }));
  const codes = builtParts.map((p) => p.item?.displayId || '').filter(Boolean);
  const combinedLines: string[] = [
    `当前分支 \`${branchName}\` 共关联了 ${builtParts.length} 个待推进的研发协作任务（${codes.join('、')}），请综合梳理并统筹制定开发实现计划：`,
    '',
  ];
  builtParts.forEach((part, idx) => {
    combinedLines.push(`================ 任务 ${idx + 1}/${builtParts.length}：${part.title} ================`);
    combinedLines.push(part.prompt);
    combinedLines.push('');
  });
  const extraLines = formatExtraPlanContextLines(extraContext, extraDocs);
  if (extraLines.length) {
    combinedLines.push(...extraLines);
  }
  const firstCode = codes[0] || builtParts[0].title;
  return {
    title: `${firstCode} 等 ${builtParts.length} 个任务`,
    prompt: combinedLines.join('\n'),
    item: builtParts[0].item,
  };
}

export async function saveBranchZentaoBindings({
  mainRepoRoot,
  branch,
  worktreePath = '',
  items = [],
}: {
  mainRepoRoot: string;
  branch: string;
  worktreePath?: string;
  items: any[];
}) {
  const cleanBranch = String(branch || '').trim();
  const rawList = Array.isArray(items) ? items.filter((x) => x && typeof x === 'object') : [];
  if (!mainRepoRoot || !cleanBranch || !rawList.length) return [];
  const cfg = readTaskSourceConfig();
  const baseUrl = cfg.provider === 'zentao' ? cfg.zentao.baseUrl : cfg.devcollab.baseUrl;
  const normalizedList = rawList
    .map((it) => normalizeZtItem({ ...it, provider: it.provider || cfg.provider }, it.type || 'task', baseUrl))
    .filter(Boolean);
  if (!normalizedList.length) return [];
  const store = readLocalZentaoBindingsStore();
  const bKey = ztBindingKey(mainRepoRoot, cleanBranch);
  const stored = buildStoredBindingRecord(normalizedList, cleanBranch, worktreePath);
  if (stored) {
    store.bindings[bKey] = stored;
    delete store.unbound[bKey];
    writeLocalZentaoBindingsStore(store);
  }
  return normalizedList;
}

export async function saveBranchZentaoBinding({ mainRepoRoot, branch, worktreePath = '', item, mode = 'replace' }: { mainRepoRoot: string; branch: string; worktreePath?: string; item: any; mode?: 'replace' | 'add' }) {
  const cleanBranch = String(branch || '').trim();
  if (!mainRepoRoot || !cleanBranch || !item) return null;
  const baseUrl = readTaskSourceConfig().devcollab.baseUrl;
  const normalized = normalizeZtItem(item, item.type || 'task', baseUrl);
  if (!normalized) return null;
  const store = readLocalZentaoBindingsStore();
  const bKey = ztBindingKey(mainRepoRoot, cleanBranch);
  const existing = mode === 'add' ? extractBindingItems(store.bindings[bKey]) : [];
  const nextItems = mode === 'add'
    ? [...existing.filter((x) => x.key !== normalized.key), normalized]
    : [normalized];
  const stored = buildStoredBindingRecord(nextItems, cleanBranch, worktreePath);
  if (stored) {
    store.bindings[bKey] = stored;
    delete store.unbound[bKey];
    writeLocalZentaoBindingsStore(store);
  }
  return normalized;
}

export function removeReassignedBugLocally(itemId: string): void {
  const targetId = String(itemId || '').trim();
  if (!targetId) return;
  devCollabBoundItemCache.delete(`dc:bug:${targetId}`);
  invalidateDevCollabReqBugsCache();
  if (Array.isArray(devCollabLiveCache.items) && devCollabLiveCache.items.length) {
    devCollabLiveCache.items = devCollabLiveCache.items.filter(
      (it) => !(String(it.id) === targetId && it.type === 'bug'),
    );
  }
  const store = readLocalZentaoBindingsStore({ bypassCache: true });
  let storeChanged = false;
  for (const [k, rec] of Object.entries(store.bindings || {}) as [string, any][]) {
    if (!rec) continue;
    const items = extractBindingItems(rec);
    if (!items.length) continue;
    const nextItems = items.filter((it) => !(String(it.id) === targetId && it.type === 'bug'));
    if (nextItems.length !== items.length) {
      if (nextItems.length > 0) {
        store.bindings[k] = {
          ...rec,
          ...nextItems[0],
          items: nextItems,
        };
      } else {
        delete store.bindings[k];
      }
      storeChanged = true;
    }
  }
  if (storeChanged) {
    writeLocalZentaoBindingsStore(store);
  }
}

export function syncDevCollabItemStateLocally(itemId, isBug, patchedFields) {
  const targetId = String(itemId || '').trim();
  devCollabBoundItemCache.delete(`dc:${isBug ? 'bug' : 'task'}:${targetId}`);
  if (isBug) {
    const nextStatus = String(patchedFields?.status || '').trim().toLowerCase();
    const nextRawState = String(patchedFields?.rawState || '').trim().toLowerCase();
    const stillActive = nextStatus === 'active' || ['triage', 'in_progress'].includes(nextRawState);
    if (stillActive) {
      // 仍在处理中（如 待处理 -> 修复中）：原地更新关联缺陷缓存，避免刷新瞬间关联缺陷列表短暂闪烁为空
      for (const entry of devCollabReqBugsCache.values()) {
        if (!entry || !Array.isArray(entry.bugs)) continue;
        entry.bugs = entry.bugs.map((b) => (
          String(b?.id || '') === targetId ? { ...b, ...patchedFields } : b
        ));
      }
    } else {
      invalidateDevCollabReqBugsCache();
    }
  }
  if (Array.isArray(devCollabLiveCache.items) && devCollabLiveCache.items.length) {
    devCollabLiveCache.items = devCollabLiveCache.items.map((it) => (
      String(it.id) === targetId && (it.type === 'bug') === isBug
        ? { ...it, ...patchedFields }
        : it
    ));
  }
  const store = readLocalZentaoBindingsStore({ bypassCache: true });
  let storeChanged = false;
  for (const [k, rec] of Object.entries(store.bindings || {}) as [string, any][]) {
    if (!rec) continue;
    const items = extractBindingItems(rec);
    if (!items.length) continue;
    let recChanged = false;
    const nextItems = items.map((it) => {
      if (String(it.id) === targetId && (it.type === 'bug') === isBug) {
        recChanged = true;
        return { ...it, ...patchedFields };
      }
      return it;
    });
    if (recChanged) {
      store.bindings[k] = {
        ...rec,
        ...nextItems[0],
        items: nextItems,
      };
      storeChanged = true;
    }
  }
  if (storeChanged) {
    writeLocalZentaoBindingsStore(store);
  }
}

async function collectGitContextForOperationLog(workspace = '', branch = ''): Promise<{ branch: string; commits: string[]; files: string[] }> {
  const cleanWs = String(workspace || '').trim();
  let cleanBranch = String(branch || '').trim();
  const commits: string[] = [];
  const files: string[] = [];
  if (!cleanWs || !existsSync(cleanWs)) {
    return { branch: cleanBranch, commits, files };
  }
  try {
    if (!cleanBranch) {
      const bRes = await runGit(cleanWs, ['rev-parse', '--abbrev-ref', 'HEAD'], 3000).catch(() => ({ stdout: '' }));
      const b = String(bRes.stdout || '').trim();
      if (b && b !== 'HEAD') cleanBranch = b;
    }
    const baseCandidates = ['origin/master', 'origin/main', 'master', 'main'];
    let baseRef = '';
    for (const ref of baseCandidates) {
      const ok = await runGit(cleanWs, ['rev-parse', '--verify', '--quiet', ref], 2000).then(() => true).catch(() => false);
      if (ok) {
        baseRef = ref;
        break;
      }
    }
    const logArgs = baseRef
      ? ['log', '--no-merges', '-n', '8', '--format=%h %s', `${baseRef}..HEAD`]
      : ['log', '--no-merges', '-n', '5', '--format=%h %s'];
    let logOut = await runGit(cleanWs, logArgs, 3000).then((r) => r.stdout).catch(() => '');
    if (!String(logOut || '').trim() && baseRef) {
      logOut = await runGit(cleanWs, ['log', '--no-merges', '-n', '5', '--format=%h %s'], 3000).then((r) => r.stdout).catch(() => '');
    }
    for (const line of String(logOut || '').split(/\r?\n/)) {
      const s = line.trim();
      if (s) commits.push(s);
    }
    if (baseRef) {
      const diffOut = await runGit(cleanWs, ['diff', '--name-only', `${baseRef}...HEAD`], 3000).then((r) => r.stdout).catch(() => '');
      for (const line of String(diffOut || '').split(/\r?\n/)) {
        const f = line.trim();
        if (f && files.length < 30) files.push(f);
      }
    }
  } catch {
    // 采集 Git 上下文失败不影响主流程
  }
  return { branch: cleanBranch, commits, files };
}

export async function writeDevCollabOperationLog(
  dcCfg,
  {
    kind = 'note',
    summary = '',
    taskId = '',
    defectId = '',
    requirementId = '',
    detail = {},
  }: {
    kind?: 'clarify_answer' | 'clarify_correction' | 'implementation' | 'note';
    summary: string;
    taskId?: string;
    defectId?: string;
    requirementId?: string;
    detail?: Record<string, any>;
  },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const cleanSummary = String(summary || '').trim().slice(0, 4000);
  if (!cleanSummary) return { ok: false, error: '操作日志摘要为空' };
  const body: Record<string, any> = {
    kind,
    summary: cleanSummary,
    detail: detail && typeof detail === 'object' && !Array.isArray(detail) ? detail : { source: 'git-panel' },
  };
  if (taskId) body.taskId = String(taskId).trim();
  if (defectId) body.defectId = String(defectId).trim();
  if (requirementId) body.requirementId = String(requirementId).trim();
  if (!body.taskId && !body.defectId && !body.requirementId) {
    return { ok: false, error: '缺少关联对象 ID' };
  }
  const res = await devCollabApiRequest(dcCfg, '/open/v1/operations', {
    method: 'POST',
    body,
    timeoutMs: 6000,
  });
  if (!res.ok) {
    return { ok: false, error: res.error || '写入操作日志失败' };
  }
  return { ok: true, id: String(res.data?.id || '') };
}

export async function startDevCollabItem(
  dcCfg,
  rawItem,
  rawReason = '',
  ctx: { workspace?: string; branch?: string } = {},
) {
  const itemId = String(rawItem?.id || '').trim();
  if (!itemId) {
    return { ok: false, error: '缺少任务/缺陷 ID' };
  }
  const isBug = rawItem?.type === 'bug' || rawItem?.itemType === 'bug';
  const customReason = String(rawReason || '').trim().slice(0, 4000);
  let finalRawState = 'in_progress';
  let previousState = '';
  let requirementId = String(rawItem?.story || rawItem?.requirementId || '').trim();
  let alreadyStarted = false;

  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (!dRes.ok || !dRes.data?.id) {
      return { ok: false, code: dRes.code, error: dRes.error || '读取缺陷最新状态失败' };
    }
    const defect = dRes.data;
    const curState = String(defect.state || '').trim().toLowerCase();
    previousState = curState;
    if (defect.requirementId) requirementId = String(defect.requirementId).trim();
    let lockVersion = Number(defect.lockVersion || 1);
    if (curState === 'retest' || curState === 'closed') {
      const mappedDone = DC_DEFECT_STATE_MAP[curState] || { status: 'resolved', label: '已解决' };
      syncDevCollabItemStateLocally(itemId, true, { status: mappedDone.status, statusLabel: mappedDone.label, rawState: curState, scopeTag: 'finished' });
      return { ok: false, error: `该缺陷在平台已是「${mappedDone.label}」，无法重新开始` };
    }
    if (curState === 'in_progress' && !defect.blocked) {
      alreadyStarted = true;
      finalRawState = 'in_progress';
    } else {
      if (curState === 'triage') {
        const startRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: 'POST',
            body: { expectedLockVersion: lockVersion, action: 'start', reason: customReason || '开始修复缺陷' },
            timeoutMs: 10000,
          },
        );
        if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || '开始修复缺陷失败' };
        lockVersion = Number(startRes.data?.lockVersion || lockVersion + 1);
        finalRawState = String(startRes.data?.state || 'in_progress').trim().toLowerCase();
      }
      if (defect.blocked) {
        const unblockRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: 'POST',
            body: { expectedLockVersion: lockVersion, action: 'unblock', reason: customReason || '解除阻塞，继续修复' },
            timeoutMs: 10000,
          },
        );
        if (!unblockRes.ok) return { ok: false, code: unblockRes.code, error: unblockRes.error || '解除阻塞失败' };
        finalRawState = String(unblockRes.data?.state || 'in_progress').trim().toLowerCase();
      }
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (!tRes.ok || !tRes.data?.task?.id) {
      return { ok: false, code: tRes.code, error: tRes.error || '读取任务最新状态失败' };
    }
    const task = tRes.data.task;
    const curState = String(task.state || '').trim().toLowerCase();
    previousState = curState;
    if (task.requirementId) requirementId = String(task.requirementId).trim();
    const lockVersion = Number(task.lockVersion || 1);
    const adoptionId = String(tRes.data?.technicalGate?.adoptionId || task.technicalAdoptionId || '').trim();
    if (curState === 'in_progress') {
      alreadyStarted = true;
      finalRawState = 'in_progress';
    } else if (['testing', 'in_test', 'completed', 'released', 'cancelled'].includes(curState)) {
      const mappedDone = DC_TASK_STATE_MAP[curState] || { status: 'done', label: '已完成' };
      syncDevCollabItemStateLocally(itemId, false, { status: mappedDone.status, statusLabel: mappedDone.label, rawState: curState, scopeTag: 'finished' });
      return { ok: false, error: `该任务在平台已是「${mappedDone.label}」，无法重新开始` };
    } else {
      const startBody: any = {
        expectedLockVersion: lockVersion,
        state: 'in_progress',
        reason: customReason || (curState === 'blocked' ? '解除阻塞，继续开发' : '开始开发任务'),
      };
      if (adoptionId) startBody.expectedAdoptionId = adoptionId;
      const startRes = await devCollabApiRequest(
        dcCfg,
        `/open/v1/local-tasks/${encodeURIComponent(itemId)}/transitions`,
        { method: 'POST', body: startBody, timeoutMs: 10000 },
      );
      if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || '开始任务失败' };
      finalRawState = String(startRes.data?.state || 'in_progress').trim().toLowerCase();
    }
  }

  const mapped = isBug
    ? (DC_DEFECT_STATE_MAP[finalRawState] || { status: 'active', label: '修复中' })
    : (DC_TASK_STATE_MAP[finalRawState] || { status: 'doing', label: '进行中' });
  const patchedFields = {
    status: mapped.status,
    statusLabel: mapped.label,
    rawState: finalRawState,
    scopeTag: 'assigned',
  };
  syncDevCollabItemStateLocally(itemId, isBug, patchedFields);

  const displayId = rawItem?.displayId || rawItem?.code || `#${itemId.slice(0, 8)}`;
  let opLogged = false;
  let opLogError = '';
  if (!alreadyStarted) {
    const startSummary = customReason || (isBug ? '开始修复缺陷' : (previousState === 'blocked' ? '解除阻塞，继续开发' : '开始开发任务'));
    const logRes = await writeDevCollabOperationLog(dcCfg, {
      kind: 'note',
      summary: startSummary,
      ...(isBug ? { defectId: itemId } : { taskId: itemId }),
      ...(requirementId ? { requirementId } : {}),
      detail: {
        source: 'git-panel',
        action: 'start',
        itemType: isBug ? 'bug' : 'task',
        code: displayId,
        ...(ctx.branch ? { branch: String(ctx.branch).trim() } : {}),
        ...(previousState ? { previousState } : {}),
        nextState: finalRawState,
      },
    }).catch((e) => ({ ok: false, error: e?.message || '写入操作日志失败' }));
    opLogged = Boolean(logRes.ok);
    if (!logRes.ok) opLogError = logRes.error || '';
  }

  const logSuffix = !alreadyStarted
    ? (opLogged ? '，已写入操作日志' : (opLogError ? `（操作日志写入失败：${opLogError}）` : ''))
    : '';
  const msg = alreadyStarted
    ? `${displayId} 在研发协作平台已是「${mapped.label}」，已同步最新状态`
    : (isBug
      ? `已开始修复缺陷 ${displayId} 并同步至研发协作平台（${mapped.label}）${logSuffix}`
      : `已开始任务 ${displayId} 并同步至研发协作平台（${mapped.label}）${logSuffix}`);

  return {
    ok: true,
    alreadyStarted,
    operationLogged: opLogged,
    message: msg,
    patchedFields,
  };
}

export const DC_DEFECT_RESOLUTIONS = [
  { value: 'fixed', label: '已修复' },
  { value: 'by_design', label: '设计如此' },
  { value: 'duplicate', label: '重复' },
  { value: 'not_reproducible', label: '无法复现' },
  { value: 'wont_fix', label: '不修复' },
  { value: 'to_requirement', label: '转为需求' },
  { value: 'external_cause', label: '外部原因' },
] as const;

const DC_DEFECT_RESOLUTION_SET = new Set<string>(DC_DEFECT_RESOLUTIONS.map((r) => r.value));

function formatDefectEventActionLabel(ev: any): string {
  const act = String(ev?.action || '').trim().toLowerCase();
  const before = String(ev?.snapshot?.before?.state || '').trim().toLowerCase();
  const after = String(ev?.snapshot?.after?.state || '').trim().toLowerCase();
  if (act === 'defect.created') return '提出缺陷';
  if (before === 'triage' && after === 'in_progress') return '开始修复';
  if (after === 'retest' && before !== 'retest') return '提交复测';
  if (before === 'retest' && after === 'closed') return '复测通过并关闭';
  if (before === 'retest' && after === 'in_progress') return '复测不通过，退回修复';
  if (before === 'closed' && (after === 'triage' || after === 'in_progress')) return '重开缺陷';
  if (after === 'closed') return '关闭缺陷';
  if (ev?.snapshot?.before?.blocked === false && ev?.snapshot?.after?.blocked === true) return '标记阻塞';
  if (ev?.snapshot?.before?.blocked === true && ev?.snapshot?.after?.blocked === false) return '取消阻塞';
  if (ev?.snapshot?.before?.assigneeId !== ev?.snapshot?.after?.assigneeId && ev?.snapshot?.after?.assigneeId) return '改派';
  return '更新缺陷';
}

export async function fetchDevCollabDefectRetestMeta(dcCfg: any, rawItem: any): Promise<any> {
  const defectId = String(rawItem?.id || rawItem?.code || '').trim();
  if (!defectId) return { ok: false, error: '缺少缺陷 ID' };
  const [dRes, evRes] = await Promise.all([
    devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(defectId)}`, { timeoutMs: 8000 }),
    fetchDevCollabPaged(dcCfg, `/open/v1/defects/${encodeURIComponent(defectId)}/events?limit=50`, { maxPages: 2, timeoutMs: 8000 })
      .catch(() => ({ ok: false, items: [] })),
  ]);
  if (!dRes.ok || !dRes.data?.id) {
    return { ok: false, error: dRes.error || '读取缺陷信息失败' };
  }
  const defect = dRes.data;
  const projectId = String(defect.projectId || rawItem?.projectId || '').trim();
  const peopleRes = projectId
    ? await fetchDevCollabPaged(dcCfg, `/open/v1/projects/${encodeURIComponent(projectId)}/people`, { maxPages: 4, timeoutMs: 6000 })
        .catch(() => ({ ok: false, items: [] }))
    : { ok: false, items: [] };

  const allPeople: Array<{ id: string; name: string; roles: string[]; active: boolean }> = [];
  const peopleNameById = new Map<string, string>();
  const testers: Array<{ id: string; name: string; roles: string[] }> = [];
  if (peopleRes.ok && Array.isArray(peopleRes.items)) {
    const seen = new Set<string>();
    for (const raw of peopleRes.items) {
      const id = String(raw?.userId || raw?.id || '').trim();
      const name = String(raw?.displayName || raw?.name || raw?.username || '').trim();
      if (!id || !name) continue;
      if (!peopleNameById.has(id)) peopleNameById.set(id, name);
      if (seen.has(id)) continue;
      if (raw?.active === false || raw?.agent === true) continue;
      seen.add(id);
      const roles = Array.isArray(raw?.roles) ? raw.roles.map((r: any) => String(r || '').trim().toLowerCase()) : [];
      allPeople.push({ id, name, roles, active: true });
      if (roles.some((r) => r === 'tester' || r === 'test_lead' || r === 'qa')) {
        testers.push({ id, name, roles });
      }
    }
  }
  // 若创建人未在 tester 角色里但确有记录，仍尽量在候选中保留；若本项目无 tester 角色，回退展示全部有效成员
  const candidates = testers.length > 0
    ? testers
    : allPeople.map(({ id, name, roles }) => ({ id, name, roles }));

  const createdById = String(defect.createdBy || '').trim();
  let defaultAssigneeId = '';
  if (createdById && candidates.some((c) => c.id === createdById)) {
    defaultAssigneeId = createdById;
  } else if (candidates.length > 0) {
    defaultAssigneeId = candidates[0].id;
  }

  const stateLabelOf = (st: string) => {
    const key = String(st || '').trim().toLowerCase();
    if (!key) return '';
    return DC_DEFECT_STATE_MAP[key]?.label || key;
  };

  const rawEvents = evRes.ok && Array.isArray(evRes.items) ? evRes.items : [];
  const history = rawEvents
    .map((ev: any, idx: number) => {
      const beforeState = String(ev?.snapshot?.before?.state || '').trim().toLowerCase();
      const afterState = String(ev?.snapshot?.after?.state || '').trim().toLowerCase();
      const beforeAid = String(ev?.snapshot?.before?.assigneeId || '').trim();
      const afterAid = String(ev?.snapshot?.after?.assigneeId || '').trim();
      const beforeAssigneeName = String(ev?.snapshot?.before?.assigneeName || peopleNameById.get(beforeAid) || '').trim();
      const afterAssigneeName = String(ev?.snapshot?.after?.assigneeName || peopleNameById.get(afterAid) || '').trim();
      const assigneeChange = (beforeAid && afterAid && beforeAid !== afterAid && (beforeAssigneeName || afterAssigneeName))
        ? `${beforeAssigneeName || beforeAid.slice(0, 8)} → ${afterAssigneeName || afterAid.slice(0, 8)}`
        : '';
      return {
        id: String(ev?.id || idx),
        createdAt: String(ev?.createdAt || ''),
        actorName: String(ev?.actorName || '').trim() || '系统',
        actionLabel: formatDefectEventActionLabel(ev),
        beforeState,
        afterState,
        beforeStateLabel: beforeState && beforeState !== afterState ? stateLabelOf(beforeState) : '',
        afterStateLabel: beforeState && beforeState !== afterState ? stateLabelOf(afterState) : '',
        assigneeChange,
        reason: String(ev?.reason || '').trim(),
      };
    })
    .sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const sortedMembers = allPeople
    .map(({ id, name, roles }) => ({ id, name, roles }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  return {
    ok: true,
    defect: {
      id: String(defect.id),
      code: String(defect.code || rawItem?.code || '').trim(),
      title: String(defect.title || rawItem?.title || '').trim(),
      projectId,
      state: String(defect.state || '').trim().toLowerCase(),
      assigneeId: String(defect.assigneeId || '').trim(),
      assigneeName: String(defect.assigneeName || peopleNameById.get(String(defect.assigneeId || '').trim()) || '').trim(),
      createdBy: createdById,
      createdByName: String(defect.createdByName || '').trim(),
      resolution: String(defect.resolution || '').trim(),
      duplicateOf: String(defect.duplicateOf || defect.duplicateOfCode || '').trim(),
    },
    resolutions: DC_DEFECT_RESOLUTIONS,
    testers: candidates,
    members: sortedMembers,
    defaultAssigneeId,
    history,
  };
}

export async function reassignDevCollabDefect(
  dcCfg: any,
  rawItem: any,
  { assigneeId, assigneeName = '', reason = '' }: { assigneeId: string; assigneeName?: string; reason?: string },
  ctx: { workspace?: string; branch?: string } = {},
): Promise<any> {
  const itemId = String(rawItem?.id || '').trim();
  const nextAssigneeId = String(assigneeId || '').trim();
  if (!itemId) return { ok: false, error: '缺少缺陷 ID' };
  if (!nextAssigneeId) return { ok: false, error: '请选择新的指派人' };

  const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
  if (!dRes.ok || !dRes.data?.id) {
    return { ok: false, code: dRes.code, error: dRes.error || '读取缺陷最新状态失败' };
  }
  const defect = dRes.data;
  const curState = String(defect.state || '').trim().toLowerCase();
  const lockVersion = Number(defect.lockVersion || 1);
  const requirementId = String(defect.requirementId || rawItem?.story || '').trim();
  const prevAssigneeId = String(defect.assigneeId || '').trim();
  const prevAssigneeName = String(defect.assigneeName || rawItem?.assigneeName || '').trim();
  const cleanReason = String(reason || '').trim().slice(0, 4000);

  const actionBody: Record<string, any> = {
    expectedLockVersion: lockVersion,
    action: 'reassign',
    assigneeId: nextAssigneeId,
  };
  if (cleanReason) actionBody.reason = cleanReason;

  const res = await devCollabApiRequest(
    dcCfg,
    `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
    {
      method: 'POST',
      body: actionBody,
      timeoutMs: 10000,
    },
  );
  if (!res.ok) {
    return { ok: false, code: res.code, error: res.error || '改派缺陷失败' };
  }

  const finalRawState = String(res.data?.state || curState || 'triage').trim().toLowerCase();
  const mapped = DC_DEFECT_STATE_MAP[finalRawState] || { status: 'active', label: '待处理' };
  const finalAssigneeName = String(res.data?.assigneeName || assigneeName || '').trim();
  const patchedFields = {
    status: mapped.status,
    statusLabel: mapped.label,
    rawState: finalRawState,
    assigneeId: nextAssigneeId,
    ...(finalAssigneeName ? { assigneeName: finalAssigneeName } : {}),
  };
  const selfId = String(dcCfg?.assigneeId || '').trim();
  if (selfId && nextAssigneeId !== selfId) {
    // 已改派给他人：立即从当前用户的本地分支绑定与列表中移出，不再占位
    removeReassignedBugLocally(itemId);
  } else {
    syncDevCollabItemStateLocally(itemId, true, patchedFields);
  }
  // 改派后清空列表缓存，下次刷新立刻拉取最新数据
  devCollabLiveCache.at = 0;
  devCollabReqBugsCache.clear();

  const displayId = rawItem?.displayId || rawItem?.code || defect.code || `#${itemId.slice(0, 8)}`;
  const targetLabel = finalAssigneeName || nextAssigneeId.slice(0, 8);
  const summary = cleanReason || `将缺陷 ${displayId} 改派给 ${targetLabel}`;
  const logRes = await writeDevCollabOperationLog(dcCfg, {
    kind: 'note',
    summary,
    defectId: itemId,
    ...(requirementId ? { requirementId } : {}),
    detail: {
      source: 'git-panel',
      action: 'reassign',
      itemType: 'bug',
      code: displayId,
      ...(ctx.branch ? { branch: String(ctx.branch).trim() } : {}),
      ...(prevAssigneeId ? { previousAssigneeId: prevAssigneeId } : {}),
      ...(prevAssigneeName ? { previousAssigneeName: prevAssigneeName } : {}),
      nextAssigneeId,
      ...(finalAssigneeName ? { nextAssigneeName: finalAssigneeName } : {}),
      state: finalRawState,
    },
  }).catch((e) => ({ ok: false, error: e?.message || '写入操作日志失败' }));

  const logSuffix = logRes.ok ? '，已写入操作日志' : '';
  return {
    ok: true,
    message: `已将缺陷 ${displayId} 改派给 ${targetLabel}${logSuffix}`,
    patchedFields,
  };
}

const DEVCOLLAB_UPLOAD_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export async function uploadDevCollabProjectImage(
  dcCfg: any,
  { projectId, filename, contentBase64 }: { projectId: string; filename?: string; contentBase64: string },
): Promise<any> {
  const pid = String(projectId || '').trim();
  if (!pid) return { ok: false, error: '缺少项目 ID，无法上传图片' };
  const baseUrl = String(dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const token = String(dcCfg?.token || '').trim();
  if (!baseUrl || !token) return { ok: false, error: '尚未配置研发协作平台访问令牌' };

  const rawB64 = String(contentBase64 || '').trim();
  if (!rawB64) return { ok: false, error: '图片内容为空' };
  const dataUriMatch = rawB64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i);
  const b64Payload = dataUriMatch ? dataUriMatch[2] : rawB64;
  const declaredMime = dataUriMatch ? dataUriMatch[1].toLowerCase() : '';
  const buf = Buffer.from(b64Payload, 'base64');
  if (!buf.length) return { ok: false, error: '图片解码失败' };
  if (buf.length > DEVCOLLAB_UPLOAD_IMAGE_MAX_BYTES) {
    return { ok: false, error: '单张图片不能超过 2MB，请压缩后再上传' };
  }
  const detectedMime = detectImageMimeFromBuffer(buf) || declaredMime;
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(detectedMime)) {
    return { ok: false, error: '仅支持 PNG / JPG / GIF / WebP 格式图片' };
  }
  const extMap: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
  };
  const safeName = String(filename || '').trim().replace(/[\\/:*?"<>|\r\n]+/g, '_') || `截图_${Date.now()}${extMap[detectedMime] || '.png'}`;

  try {
    const form = new FormData();
    form.append('file', new Blob([buf], { type: detectedMime }), safeName);
    const res = await fetch(`${baseUrl}/open/v1/projects/${encodeURIComponent(pid)}/images`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      body: form,
      signal: AbortSignal.timeout(15000),
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok) {
      return { ok: false, status: res.status, error: String(json?.message || `上传图片失败 (HTTP ${res.status})`) };
    }
    const id = String(json?.id || json?.attachmentId || '').trim();
    const altName = safeName.replace(/\.[^.]+$/, '') || '截图';
    const markdown = String(json?.markdown || (id ? `![${altName}](attachment:${id})` : '')).trim();
    if (!markdown) {
      return { ok: false, error: '上传成功但未返回图片引用' };
    }
    const dataUrl = `data:${detectedMime};base64,${buf.toString('base64')}`;
    if (id) {
      if (devCollabAttachmentCache.size >= DEVCOLLAB_ATTACHMENT_CACHE_MAX) {
        const oldestKey = devCollabAttachmentCache.keys().next().value;
        if (oldestKey) devCollabAttachmentCache.delete(oldestKey);
      }
      devCollabAttachmentCache.set(`${baseUrl}|${id}`, { at: Date.now(), dataUrl, mimeType: detectedMime, size: buf.length });
    }
    return { ok: true, id, filename: safeName, markdown, dataUrl };
  } catch (err: any) {
    return { ok: false, error: err?.message || '上传图片超时或网络异常' };
  }
}

export async function completeDevCollabItem(
  dcCfg,
  rawItem,
  rawReason = '',
  ctx: { workspace?: string; branch?: string; resolution?: string; assigneeId?: string; duplicateOf?: string } = {},
) {
  const itemId = String(rawItem?.id || '').trim();
  if (!itemId) {
    return { ok: false, error: '缺少任务/缺陷 ID' };
  }
  const isBug = rawItem?.type === 'bug' || rawItem?.itemType === 'bug';
  const defaultReason = isBug ? '已修复，提交复测' : '已完成开发';
  const cleanReason = (String(rawReason || '').trim() || defaultReason).slice(0, 4000);

  let finalRawState = isBug ? 'retest' : 'testing';
  let previousState = '';
  let requirementId = String(rawItem?.story || rawItem?.requirementId || '').trim();
  let alreadyDone = false;

  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (!dRes.ok || !dRes.data?.id) {
      return { ok: false, code: dRes.code, error: dRes.error || '读取缺陷最新状态失败' };
    }
    const defect = dRes.data;
    const curState = String(defect.state || '').trim().toLowerCase();
    previousState = curState;
    if (defect.requirementId) requirementId = String(defect.requirementId).trim();
    let lockVersion = Number(defect.lockVersion || 1);
    if (curState === 'retest' || curState === 'closed') {
      finalRawState = curState;
      alreadyDone = true;
    } else {
      if (curState === 'triage') {
        const startRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: 'POST',
            body: { expectedLockVersion: lockVersion, action: 'start', reason: '开始修复缺陷' },
            timeoutMs: 10000,
          },
        );
        if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || '开始修复缺陷失败' };
        lockVersion = Number(startRes.data?.lockVersion || lockVersion + 1);
      }
      if (defect.blocked) {
        const unblockRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: 'POST',
            body: { expectedLockVersion: lockVersion, action: 'unblock', reason: '解除阻塞并提交复测' },
            timeoutMs: 10000,
          },
        );
        if (!unblockRes.ok) return { ok: false, code: unblockRes.code, error: unblockRes.error || '解除缺陷阻塞失败' };
        lockVersion = Number(unblockRes.data?.lockVersion || lockVersion + 1);
      }
      const resolution = DC_DEFECT_RESOLUTION_SET.has(String(ctx.resolution || '').trim())
        ? String(ctx.resolution).trim()
        : 'fixed';
      const retestAssigneeId = String(ctx.assigneeId || '').trim();
      const duplicateOf = String(ctx.duplicateOf || '').trim();
      if (resolution === 'duplicate' && !duplicateOf) {
        return { ok: false, error: '解决结论为「重复缺陷」时必须填写重复于目标缺陷编号' };
      }
      const retestBody: Record<string, any> = {
        expectedLockVersion: lockVersion,
        action: 'submit_retest',
        resolution,
        reason: cleanReason,
      };
      if (retestAssigneeId) retestBody.assigneeId = retestAssigneeId;
      if (resolution === 'duplicate' && duplicateOf) retestBody.duplicateOf = duplicateOf;
      const retestRes = await devCollabApiRequest(
        dcCfg,
        `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
        {
          method: 'POST',
          body: retestBody,
          timeoutMs: 10000,
        },
      );
      if (!retestRes.ok) return { ok: false, code: retestRes.code, error: retestRes.error || '提交缺陷复测失败' };
      finalRawState = String(retestRes.data?.state || 'retest').trim().toLowerCase();
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (!tRes.ok || !tRes.data?.task?.id) {
      return { ok: false, code: tRes.code, error: tRes.error || '读取任务最新状态失败' };
    }
    const task = tRes.data.task;
    const curState = String(task.state || '').trim().toLowerCase();
    previousState = curState;
    if (task.requirementId) requirementId = String(task.requirementId).trim();
    let lockVersion = Number(task.lockVersion || 1);
    let adoptionId = String(tRes.data?.technicalGate?.adoptionId || task.technicalAdoptionId || '').trim();
    if (curState === 'testing' || curState === 'in_test' || curState === 'completed' || curState === 'released') {
      finalRawState = curState;
      alreadyDone = true;
    } else if (curState === 'cancelled') {
      return { ok: false, error: '该任务已在平台取消，无法标记完成' };
    } else {
      if (curState === 'pending' || curState === 'blocked') {
        const startBody: any = {
          expectedLockVersion: lockVersion,
          state: 'in_progress',
          reason: curState === 'blocked' ? '解除阻塞并完成任务' : '开始并完成任务',
        };
        if (adoptionId) startBody.expectedAdoptionId = adoptionId;
        const startRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/local-tasks/${encodeURIComponent(itemId)}/transitions`,
          { method: 'POST', body: startBody, timeoutMs: 10000 },
        );
        if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || '推进任务至进行中失败' };
        lockVersion = Number(startRes.data?.lockVersion || lockVersion + 1);
        if (startRes.data?.technicalAdoptionId) adoptionId = String(startRes.data.technicalAdoptionId).trim();
      }
      const doneBody: any = {
        expectedLockVersion: lockVersion,
        state: 'testing',
        reason: cleanReason,
      };
      if (adoptionId) doneBody.expectedAdoptionId = adoptionId;
      const doneRes = await devCollabApiRequest(
        dcCfg,
        `/open/v1/local-tasks/${encodeURIComponent(itemId)}/transitions`,
        { method: 'POST', body: doneBody, timeoutMs: 10000 },
      );
      if (!doneRes.ok) return { ok: false, code: doneRes.code, error: doneRes.error || '同步完成任务失败' };
      finalRawState = String(doneRes.data?.state || 'testing').trim().toLowerCase();
    }
  }

  const mapped = isBug
    ? (DC_DEFECT_STATE_MAP[finalRawState] || { status: 'resolved', label: '已解决' })
    : (DC_TASK_STATE_MAP[finalRawState] || { status: 'done', label: '已完成' });
  const patchedFields = {
    status: mapped.status,
    statusLabel: mapped.label,
    rawState: finalRawState,
    scopeTag: 'finished',
  };
  syncDevCollabItemStateLocally(itemId, isBug, patchedFields);

  const displayId = rawItem?.displayId || rawItem?.code || `#${itemId.slice(0, 8)}`;
  let opLogged = false;
  let opLogError = '';
  if (!alreadyDone) {
    const gitCtx = await collectGitContextForOperationLog(ctx.workspace, ctx.branch);
    const logRes = await writeDevCollabOperationLog(dcCfg, {
      kind: 'implementation',
      summary: cleanReason,
      ...(isBug ? { defectId: itemId } : { taskId: itemId }),
      ...(requirementId ? { requirementId } : {}),
      detail: {
        source: 'git-panel',
        action: 'complete',
        itemType: isBug ? 'bug' : 'task',
        code: displayId,
        ...(gitCtx.branch ? { branch: gitCtx.branch } : {}),
        ...(previousState ? { previousState } : {}),
        nextState: finalRawState,
        ...(gitCtx.commits.length ? { commits: gitCtx.commits } : {}),
        ...(gitCtx.files.length ? { files: gitCtx.files } : {}),
      },
    }).catch((e) => ({ ok: false, error: e?.message || '写入操作日志失败' }));
    opLogged = Boolean(logRes.ok);
    if (!logRes.ok) opLogError = logRes.error || '';
  }

  const logSuffix = !alreadyDone
    ? (opLogged ? '，已写入操作日志' : (opLogError ? `（操作日志写入失败：${opLogError}）` : ''))
    : '';
  const msg = alreadyDone
    ? `${displayId} 在研发协作平台已是「${mapped.label}」，已同步最新状态`
    : (isBug
      ? `已将缺陷 ${displayId} 标记已修复并提交复测（${mapped.label}）${logSuffix}`
      : `已完成任务 ${displayId} 并同步至研发协作平台（${mapped.label}）${logSuffix}`);

  return {
    ok: true,
    alreadyDone,
    operationLogged: opLogged,
    message: msg,
    patchedFields,
  };
}

// ==================== ZenTao REST API v1 Integration ====================
const zentaoTokenCache = new Map<string, string>();
let zentaoLiveCache: { at: number; cacheKey: string; items: any[]; warning: string } = {
  at: 0,
  cacheKey: '',
  items: [],
  warning: '',
};

function getZentaoAccountStr(val: any): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') return String(val.account || val.username || val.name || '').trim();
  return '';
}

function getZentaoNameStr(val: any): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') return String(val.realname || val.name || val.account || '').trim();
  return '';
}

async function fetchZentaoToken(ztCfg: any, forceRefresh = false): Promise<{ ok: boolean; token?: string; error?: string }> {
  const baseUrl = String(ztCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const account = String(ztCfg?.account || '').trim();
  const password = String(ztCfg?.password || '');
  const cacheKey = `${baseUrl}::${account}`;
  if (!baseUrl) return { ok: false, error: '请填写禅道地址' };
  if (!forceRefresh) {
    const cached = zentaoTokenCache.get(cacheKey);
    if (cached) return { ok: true, token: cached };
    if (!password && ztCfg?.token) return { ok: true, token: String(ztCfg.token).trim() };
  }
  if (!account || !password) {
    if (ztCfg?.token && !forceRefresh) return { ok: true, token: String(ztCfg.token).trim() };
    return { ok: false, error: '请填写禅道登录账号与密码' };
  }
  try {
    const resp = await fetch(`${baseUrl}/api.php/v1/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ account, password }),
      signal: AbortSignal.timeout(10000),
    });
    const text = await resp.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch {}
    if (!resp.ok || !json?.token) {
      return { ok: false, error: json?.error || json?.message || `禅道登录失败 (HTTP ${resp.status})` };
    }
    const tk = String(json.token).trim();
    zentaoTokenCache.set(cacheKey, tk);
    return { ok: true, token: tk };
  } catch (err: any) {
    return { ok: false, error: err?.message || '连接禅道服务器失败' };
  }
}

async function zentaoApiRequest(
  ztCfg: any,
  apiPath: string,
  opts: { method?: string; body?: any; timeoutMs?: number } = {},
): Promise<{ ok: boolean; status?: number; data?: any; error?: string }> {
  const baseUrl = String(ztCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const account = String(ztCfg?.account || '').trim();
  const cacheKey = `${baseUrl}::${account}`;
  const method = opts.method || 'GET';
  const timeoutMs = opts.timeoutMs || 12000;

  for (let attempt = 0; attempt < 2; attempt++) {
    const tkRes = await fetchZentaoToken(ztCfg, attempt > 0);
    if (!tkRes.ok || !tkRes.token) return { ok: false, error: tkRes.error || '禅道未登录' };
    try {
      const headers: Record<string, string> = {
        Token: tkRes.token,
        Accept: 'application/json',
      };
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      const resp = await fetch(`${baseUrl}${apiPath}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.status === 401 && attempt === 0 && ztCfg?.password) {
        zentaoTokenCache.delete(cacheKey);
        continue;
      }
      const text = await resp.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch {}
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          data,
          error: data?.error || data?.message || `禅道接口返回 HTTP ${resp.status}`,
        };
      }
      return { ok: true, status: resp.status, data };
    } catch (err: any) {
      return { ok: false, error: err?.message || '请求禅道接口失败' };
    }
  }
  return { ok: false, error: '禅道认证已失效，请检查账号密码' };
}

export async function testZentaoConnection(ztCfg: any): Promise<any> {
  const tkRes = await fetchZentaoToken(ztCfg, true);
  if (!tkRes.ok || !tkRes.token) return { ok: false, error: tkRes.error || '禅道登录失败' };

  const userRes = await zentaoApiRequest({ ...ztCfg, token: tkRes.token }, '/api.php/v1/user', { timeoutMs: 8000 });
  if (userRes.ok && userRes.data) {
    const profile = userRes.data.profile || userRes.data;
    const realname = String(profile?.realname || profile?.name || '').trim();
    const acc = String(profile?.account || ztCfg.account || '').trim();
    const display = realname && acc ? `${realname} (${acc})` : (realname || acc);
    return {
      ok: true,
      message: display ? `连接成功：${display}` : '连接成功',
      user: { account: acc, realname },
      token: tkRes.token,
    };
  }
  // 部分禅道版本无 /user，尝试请求 /tasks?limit=1 验证 Token
  const fallbackRes = await zentaoApiRequest({ ...ztCfg, token: tkRes.token }, '/api.php/v1/tasks?limit=1', { timeoutMs: 8000 });
  if (!fallbackRes.ok) {
    return { ok: false, error: userRes.error || fallbackRes.error || '连接测试失败' };
  }
  return {
    ok: true,
    message: `连接成功：${ztCfg.account || '已认证'}`,
    user: { account: String(ztCfg.account || '').trim(), realname: '' },
    token: tkRes.token,
  };
}

function normalizeZentaoApiItem(raw: any, type: 'task' | 'bug', baseUrl: string, account: string, forcedScopeTag = ''): any {
  const id = String(raw?.id || '').trim();
  if (!id) return null;
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const status = String(raw?.status || '').trim().toLowerCase();
  const statusMap = type === 'bug' ? ZT_BUG_STATUS_LABELS : ZT_TASK_STATUS_LABELS;
  const statusLabel = String(statusMap[status] || status || '').trim();
  const assignedAcc = getZentaoAccountStr(raw?.assignedTo).toLowerCase();
  const finishedAcc = getZentaoAccountStr(raw?.finishedBy || raw?.resolvedBy).toLowerCase();
  const curAcc = String(account || '').trim().toLowerCase();
  let scopeTag = forcedScopeTag || 'other';
  if (!forcedScopeTag) {
    if (curAcc && assignedAcc === curAcc) {
      scopeTag = ['done', 'closed', 'cancel', 'resolved'].includes(status) ? 'finished' : 'assigned';
    } else if (curAcc && finishedAcc === curAcc) {
      scopeTag = 'finished';
    } else if (['done', 'closed', 'cancel', 'resolved'].includes(status)) {
      scopeTag = 'finished';
    }
  }

  return {
    provider: 'zentao',
    key: `${type}:${id}`,
    type,
    id,
    code: `#${id}`,
    displayId: `#${id}`,
    title: String(raw?.name || raw?.title || `${type === 'bug' ? 'Bug' : '任务'} #${id}`).trim(),
    status,
    statusLabel,
    rawState: status,
    story: raw?.story && String(raw.story) !== '0' ? String(raw.story) : '',
    storyTitle: String(raw?.storyTitle || '').trim(),
    projectName: String(raw?.executionName || raw?.projectName || raw?.productName || '').trim(),
    assigneeName: getZentaoNameStr(raw?.assignedTo) || getZentaoNameStr(raw?.finishedBy),
    priority: Number(raw?.pri || 0),
    scopeTag,
    url: cleanBase ? `${cleanBase}/${type}-view-${id}.html` : '',
  };
}

function parseZentaoWorkJson(res: any, field: 'tasks' | 'bugs'): any[] {
  if (!res?.ok || !res?.data) return [];
  const rawData = res.data?.data !== undefined ? res.data.data : res.data;
  let inner: any = rawData;
  if (typeof rawData === 'string') {
    try { inner = JSON.parse(rawData); } catch { return []; }
  }
  const list = inner?.[field];
  if (Array.isArray(list)) return list;
  if (list && typeof list === 'object') return Object.values(list);
  return [];
}

export async function fetchZentaoItems(ztCfg: any, { forceRefresh = false } = {}): Promise<{ items: any[]; warning: string }> {
  const baseUrl = String(ztCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const account = String(ztCfg?.account || '').trim();
  const cacheKey = `${baseUrl}::${account}`;
  const now = Date.now();
  if (!forceRefresh && zentaoLiveCache.cacheKey === cacheKey && now - zentaoLiveCache.at < 30000) {
    return { items: zentaoLiveCache.items, warning: zentaoLiveCache.warning };
  }

  const [assignedTasksRes, assignedBugsRes, finishedTasksRes, resolvedBugsRes] = await Promise.all([
    zentaoApiRequest(ztCfg, '/my-work-task-assignedTo.json', { timeoutMs: 12000 }),
    zentaoApiRequest(ztCfg, '/my-work-bug-assignedTo.json', { timeoutMs: 12000 }),
    zentaoApiRequest(ztCfg, '/my-work-task-finishedBy.json', { timeoutMs: 12000 }),
    zentaoApiRequest(ztCfg, '/my-work-bug-resolvedBy.json', { timeoutMs: 12000 }),
  ]);

  const warnings: string[] = [];
  if (!assignedTasksRes.ok && !finishedTasksRes.ok) {
    warnings.push(`任务拉取失败: ${assignedTasksRes.error || finishedTasksRes.error || '未知错误'}`);
  }
  if (!assignedBugsRes.ok && !resolvedBugsRes.ok) {
    warnings.push(`Bug 拉取失败: ${assignedBugsRes.error || resolvedBugsRes.error || '未知错误'}`);
  }

  const byKey = new Map<string, any>();
  const addList = (list: any[], type: 'task' | 'bug', forcedScopeTag: string) => {
    for (const raw of list) {
      const norm = normalizeZentaoApiItem(raw, type, baseUrl, account, forcedScopeTag);
      if (norm && !byKey.has(norm.key)) {
        byKey.set(norm.key, norm);
      }
    }
  };

  addList(parseZentaoWorkJson(assignedTasksRes, 'tasks'), 'task', 'assigned');
  addList(parseZentaoWorkJson(assignedBugsRes, 'bugs'), 'bug', 'assigned');
  addList(parseZentaoWorkJson(finishedTasksRes, 'tasks'), 'task', 'finished');
  addList(parseZentaoWorkJson(resolvedBugsRes, 'bugs'), 'bug', 'finished');

  const items = Array.from(byKey.values());
  const warning = warnings.join('；');
  if (assignedTasksRes.ok || assignedBugsRes.ok || finishedTasksRes.ok || resolvedBugsRes.ok) {
    zentaoLiveCache = { at: now, cacheKey, items, warning };
  }
  return { items, warning };
}

export async function lookupZentaoItem(ztCfg: any, idInput: any, type: 'task' | 'bug' = 'task'): Promise<any> {
  const m = String(idInput || '').trim().match(/(\d+)/);
  if (!m) throw new Error('请输入有效的禅道数字编号（如 12345）');
  const numId = m[1];
  const ep = type === 'bug' ? `/api.php/v1/bugs/${numId}` : `/api.php/v1/tasks/${numId}`;
  const res = await zentaoApiRequest(ztCfg, ep, { timeoutMs: 10000 });
  if (!res.ok || !res.data?.id) {
    throw new Error(res.error || `未找到禅道${type === 'bug' ? 'Bug' : '任务'} #${numId}`);
  }
  return normalizeZentaoApiItem(res.data, type, ztCfg.baseUrl, ztCfg.account);
}

export async function fetchZentaoDetailForNewSession(ztCfg: any, binding: any): Promise<any> {
  const isBug = binding?.type === 'bug';
  const numId = String(binding?.id || '').replace(/\D+/g, '');
  if (!numId) return null;
  const ep = isBug ? `/api.php/v1/bugs/${numId}` : `/api.php/v1/tasks/${numId}`;
  const res = await zentaoApiRequest(ztCfg, ep, { timeoutMs: 10000 });
  if (!res.ok || !res.data) return null;
  const detail = res.data;
  const storyId = String(detail.story || binding.story || '').replace(/\D+/g, '');
  let storyDetail: any = null;
  if (storyId && storyId !== '0') {
    const sRes = await zentaoApiRequest(ztCfg, `/api.php/v1/stories/${storyId}`, { timeoutMs: 8000 }).catch(() => ({ ok: false, data: null }));
    if (sRes.ok && sRes.data) storyDetail = sRes.data;
  }
  return {
    isBug,
    binding,
    detail,
    storyDetail,
    baseUrl: ztCfg.baseUrl,
  };
}

export function buildZentaoDetailView({ isBug, binding, detail, storyDetail, baseUrl }: any) {
  const numId = String(detail?.id || binding?.id || '').trim();
  const status = String(detail?.status || binding?.status || '').trim().toLowerCase();
  const statusMap = isBug ? ZT_BUG_STATUS_LABELS : ZT_TASK_STATUS_LABELS;
  const statusLabel = statusMap[status] || status;
  const reqSections: Array<{ heading: string; body: string }> = [];
  if (storyDetail) {
    const spec = stripHtmlForPrompt(storyDetail.spec || '');
    const verify = stripHtmlForPrompt(storyDetail.verify || '');
    if (spec) reqSections.push({ heading: '需求描述', body: spec });
    if (verify) reqSections.push({ heading: '验收标准', body: verify });
  }
  return {
    typeLabel: isBug ? '禅道 Bug' : '禅道任务',
    code: `#${numId}`,
    displayId: `#${numId}`,
    title: String(detail?.name || detail?.title || binding?.title || `#${numId}`).trim(),
    status,
    statusLabel,
    priority: detail?.pri ? `P${detail.pri}` : '',
    severity: isBug && detail?.severity ? `S${detail.severity}` : '',
    environment: isBug ? String(detail?.os || detail?.browser || '').trim() : '',
    resolution: isBug ? String(detail?.resolution || '').trim() : '',
    blockingReason: '',
    startDate: String(detail?.estStarted || detail?.realStarted || '').trim(),
    endDate: String(detail?.deadline || '').trim(),
    estimateHours: detail?.estimate != null ? Number(detail.estimate) : null,
    baseBranch: '',
    assigneeName: getZentaoNameStr(detail?.assignedTo) || binding?.assigneeName || '',
    createdByName: getZentaoNameStr(detail?.openedBy),
    parent: null,
    children: [],
    description: stripHtmlForPrompt(isBug ? (detail?.steps || '') : (detail?.desc || '')),
    acceptance: '',
    actualResult: '',
    expectedResult: '',
    requirement: storyDetail
      ? {
          code: `#${storyDetail.id}`,
          title: String(storyDetail.title || '').trim(),
          sections: reqSections,
        }
      : null,
    url: String(binding?.url || (baseUrl ? `${baseUrl}/${isBug ? 'bug' : 'task'}-view-${numId}.html` : '')).trim(),
  };
}

export async function startZentaoItem(ztCfg: any, rawItem: any): Promise<any> {
  const isBug = rawItem?.type === 'bug';
  const numId = String(rawItem?.id || '').replace(/\D+/g, '');
  if (!numId) return { ok: false, error: '无效的禅道编号' };
  if (isBug) {
    return { ok: false, error: '禅道 Bug 无需执行「开始」，请直接操作「完成/解决」' };
  }
  const curRes = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}`, { timeoutMs: 8000 });
  const curStatus = String(curRes.data?.status || rawItem?.status || '').toLowerCase();
  if (curStatus === 'doing') {
    const patchedFields = { status: 'doing', statusLabel: '进行中', rawState: 'doing', scopeTag: 'assigned' };
    syncDevCollabItemStateLocally(numId, false, patchedFields);
    return { ok: true, alreadyStarted: true, message: `#${numId} 在禅道已是「进行中」`, patchedFields };
  }
  const startRes = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}/start`, {
    method: 'POST',
    body: { consumed: Number(curRes.data?.consumed || 0), left: Number(curRes.data?.left || 1) },
    timeoutMs: 10000,
  });
  if (!startRes.ok) return { ok: false, error: startRes.error || '开始禅道任务失败' };
  const patchedFields = { status: 'doing', statusLabel: '进行中', rawState: 'doing', scopeTag: 'assigned' };
  syncDevCollabItemStateLocally(numId, false, patchedFields);
  return { ok: true, alreadyStarted: false, message: `已开始禅道任务 #${numId}（进行中）`, patchedFields };
}

export async function completeZentaoItem(ztCfg: any, rawItem: any, reason = ''): Promise<any> {
  const isBug = rawItem?.type === 'bug';
  const numId = String(rawItem?.id || '').replace(/\D+/g, '');
  if (!numId) return { ok: false, error: '无效的禅道编号' };
  const comment = String(reason || '').trim();
  if (isBug) {
    const res = await zentaoApiRequest(ztCfg, `/api.php/v1/bugs/${numId}/resolve`, {
      method: 'POST',
      body: { resolution: 'fixed', comment },
      timeoutMs: 10000,
    });
    if (!res.ok) return { ok: false, error: res.error || '解决禅道 Bug 失败' };
    const patchedFields = { status: 'resolved', statusLabel: '已解决', rawState: 'resolved', scopeTag: 'finished' };
    syncDevCollabItemStateLocally(numId, true, patchedFields);
    return { ok: true, alreadyDone: false, message: `已将禅道 Bug #${numId} 标记为已解决`, patchedFields };
  }
  const curRes = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}`, { timeoutMs: 8000 });
  const totalConsumed = Number(curRes.data?.consumed || 0);
  const res = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}/finish`, {
    method: 'POST',
    body: { currentConsumed: 0, consumed: totalConsumed, left: 0, comment },
    timeoutMs: 10000,
  });
  if (!res.ok) return { ok: false, error: res.error || '完成禅道任务失败' };
  const patchedFields = { status: 'done', statusLabel: '已完成', rawState: 'done', scopeTag: 'finished' };
  syncDevCollabItemStateLocally(numId, false, patchedFields);
  return { ok: true, alreadyDone: false, message: `已完成禅道任务 #${numId}`, patchedFields };
}
