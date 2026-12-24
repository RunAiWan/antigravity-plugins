import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { wtPathKey } from './deps.js';
import { samePath, uriToPath } from '../platform/runtime.js';
import { inferMainRepoFromWorktreePath } from '../git/core.js';

export const PROJECTS_CACHE_TTL_MS = 120000;

export const WORKSPACE_SESSION_CACHE_TTL_MS = 10 * 60 * 1000;

export const WORKSPACE_SESSION_VERIFY_AGE_MS = 45000;

export const PREWARM_COOLDOWN_MS = 90000;

export let projectsCache = { ts: 0, projects: [] };

export const projectRecordCache = new Map();

// projectId -> projectObj（增量缓存，避免每次 ReadProjects 全量读取历史项目）
export const workspaceSessionCache = new Map();

// wtKey -> { ts, projectId, conversationId }
export const workspaceSessionInflight = new Map();

// wtKey -> Promise
export const prewarmAttemptedAt = new Map();

// wtKey -> ts
export let listProjectsInflight = null;

export let prewarmTimer = null;

export let prewarmRunning = false;

export const lsHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 6,
  scheduling: 'lifo',
});

export let lsPreferredHost = null;

// 缓存已验证直连主机，消除 Windows 下 localhost -> ::1 回环 SYN 退避

function invalidateProjectsCache() {
  projectsCache = { ts: 0, projects: [] };
}

export function invalidateWorkspaceSessionCache(wtPath = '') {
  if (!wtPath) {
    workspaceSessionCache.clear();
    prewarmAttemptedAt.clear();
    return;
  }
  const k = wtPathKey(wtPath);
  workspaceSessionCache.delete(k);
  prewarmAttemptedAt.delete(k);
}

export function parseLsEndpoint(lsAddr) {
  const raw = String(lsAddr || '').trim();
  const hasProto = /^https?:\/\//i.test(raw);
  const u = new URL(hasProto ? raw : `http://${raw}`);
  return {
    protocol: u.protocol,
    hostname: u.hostname.replace(/^\[|\]$/g, ''),
    port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80),
    hostHeader: u.host,
  };
}

export function postLsHttpJson(hostname, port, hostHeader, reqPath, csrf, bodyStr, timeoutMs = 15000): Promise<{ status: number; ok: boolean; text: string }> {
  return new Promise<{ status: number; ok: boolean; text: string }>((resolvePromise, rejectPromise) => {
    const bodyBuf = Buffer.from(bodyStr, 'utf-8');
    const req = http.request(
      {
        hostname,
        port,
        path: reqPath,
        method: 'POST',
        agent: lsHttpAgent,
        family: hostname === '127.0.0.1' ? 4 : undefined,
        timeout: timeoutMs,
        headers: {
          Host: hostHeader,
          'Content-Type': 'application/json',
          'Content-Length': bodyBuf.length,
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode || 0;
          resolvePromise({
            status,
            ok: status >= 200 && status < 300,
            text: Buffer.concat(chunks).toString('utf-8'),
          });
        });
        res.on('error', rejectPromise);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Antigravity 接口超时 (${timeoutMs}ms)`));
    });
    req.on('error', rejectPromise);
    req.end(bodyBuf);
  });
}

export async function listProjectsCached(force = false) {
  const now = Date.now();
  if (!force && projectsCache.projects.length && now - projectsCache.ts < PROJECTS_CACHE_TTL_MS) {
    return projectsCache.projects;
  }
  if (!force && listProjectsInflight) {
    return listProjectsInflight;
  }
  const run = (async () => {
    const { projectIds = [] } = await callAntigravityLs('exa.language_server_pb.LanguageServerService/ListProjects', {});
    const validIds = projectIds.filter((id) => id && id !== 'default-cli-project' && id !== 'outside-of-project');
    const validSet = new Set(validIds);
    for (const id of projectRecordCache.keys()) {
      if (!validSet.has(id)) projectRecordCache.delete(id);
    }
    const missingIds = force ? validIds : validIds.filter((id) => !projectRecordCache.has(id));
    if (missingIds.length) {
      const res = await callAntigravityLs('exa.language_server_pb.LanguageServerService/ReadProjects', { ids: missingIds });
      const fetched = Array.isArray(res?.projects) ? res.projects : [];
      for (const p of fetched) {
        if (p?.id) projectRecordCache.set(p.id, p);
      }
    }
    const projects = validIds.map((id) => projectRecordCache.get(id)).filter(Boolean);
    projectsCache = { ts: Date.now(), projects };
    return projects;
  })();
  listProjectsInflight = run;
  try {
    return await run;
  } finally {
    if (listProjectsInflight === run) listProjectsInflight = null;
  }
}

export async function callAntigravityLs(methodPath, payload: any = {}): Promise<any> {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) {
    throw new Error('未检测到 Antigravity 服务环境');
  }
  const cleanMethod = methodPath.replace(/^\/+/, '');
  const bodyStr = JSON.stringify(payload);
  const endpoint = parseLsEndpoint(lsAddr);

  let resp;
  if (endpoint.protocol === 'https:') {
    const url = `${endpoint.protocol}//${endpoint.hostHeader}/${cleanMethod}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrf,
      },
      body: bodyStr,
    });
    resp = { status: res.status, ok: res.ok, text: await res.text() };
  } else {
    const reqPath = `/${cleanMethod}`;
    const isLocalhost = endpoint.hostname.toLowerCase() === 'localhost';
    const targetHost = lsPreferredHost || (isLocalhost ? '127.0.0.1' : endpoint.hostname);
    try {
      resp = await postLsHttpJson(targetHost, endpoint.port, endpoint.hostHeader, reqPath, csrf, bodyStr);
      if (!lsPreferredHost) lsPreferredHost = targetHost;
    } catch (err) {
      if (err?.code === 'ECONNRESET' || err?.code === 'EPIPE') {
        // Keep-Alive 复用连接被服务端关闭，自动重试一次
        resp = await postLsHttpJson(targetHost, endpoint.port, endpoint.hostHeader, reqPath, csrf, bodyStr);
      } else if (!lsPreferredHost && isLocalhost && targetHost === '127.0.0.1' && ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL'].includes(err?.code)) {
        // 极少数纯 IPv6 监听环境回退原始 localhost
        resp = await postLsHttpJson(endpoint.hostname, endpoint.port, endpoint.hostHeader, reqPath, csrf, bodyStr);
        lsPreferredHost = endpoint.hostname;
      } else {
        throw err;
      }
    }
  }

  let json = null;
  try {
    json = JSON.parse(resp.text);
  } catch {
    throw new Error(`Antigravity 接口返回异常 (${resp.status})`);
  }
  if (!resp.ok) {
    throw new Error(json?.message || `Antigravity 接口报错 (${resp.status})`);
  }

  // 增量维护本地项目缓存，避免 UpdateProject/CreateProject 反复清空全量项目缓存
  if (/CreateProject$/.test(cleanMethod)) {
    const createdProj = json?.project || payload?.project;
    if (createdProj?.id) {
      projectRecordCache.set(createdProj.id, createdProj);
      if (projectsCache.ts > 0) {
        const nextList = projectsCache.projects.filter((p) => p?.id !== createdProj.id);
        nextList.push(createdProj);
        projectsCache = { ts: projectsCache.ts, projects: nextList };
      }
    } else {
      invalidateProjectsCache();
    }
  } else if (/UpdateProject$/.test(cleanMethod)) {
    const updatedProj = json?.project || payload?.project;
    if (updatedProj?.id) {
      const prev = projectRecordCache.get(updatedProj.id) || {};
      const merged = { ...prev, ...updatedProj };
      projectRecordCache.set(updatedProj.id, merged);
      if (projectsCache.projects.length) {
        projectsCache = {
          ts: projectsCache.ts,
          projects: projectsCache.projects.map((p) => (p?.id === merged.id ? merged : p)),
        };
      }
    }
  } else if (/DeleteProject$/.test(cleanMethod)) {
    const delId = payload?.id || payload?.projectId || '';
    if (delId) {
      projectRecordCache.delete(delId);
      if (projectsCache.projects.length) {
        projectsCache = {
          ts: projectsCache.ts,
          projects: projectsCache.projects.filter((p) => p?.id !== delId),
        };
      }
    } else {
      invalidateProjectsCache();
    }
  }
  return json;
}

export function isWorktreePathPattern(p) {
  return /[/\\][^/\\]+-worktrees[/\\][^/\\]+[/\\]?$/.test(String(p || ''));
}

export const subWorktreeNameGuardTimers = new Map();

export function scheduleSubWorktreeProjectNameGuard(projectId, expectedProjName) {
  if (!projectId || !expectedProjName) return;
  const prevTimers = subWorktreeNameGuardTimers.get(projectId);
  if (Array.isArray(prevTimers)) {
    prevTimers.forEach((t) => clearTimeout(t));
  }
  const timers = [3000, 8000].map((delayMs) => {
    const timer = setTimeout(async () => {
      try {
        const { projects = [] } = await callAntigravityLs('exa.language_server_pb.LanguageServerService/ReadProjects', { ids: [projectId] });
        const proj = projects.find((p) => p?.id === projectId);
        if (!proj) return;
        projectRecordCache.set(projectId, proj);
        const curName = String(proj.name || '').trim();
        if (!/^(?:🌿|⚡)/.test(curName)) {
          await callAntigravityLs('exa.language_server_pb.LanguageServerService/UpdateProject', {
            project: {
              id: proj.id,
              name: expectedProjName,
              projectResources: proj.projectResources,
            },
          }).catch(() => {});
        }
      } catch {}
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
  });
  subWorktreeNameGuardTimers.set(projectId, timers);
}

export function findMatchingProjectForPath(projects, targetAbs) {
  for (const proj of projects) {
    const resources = proj?.projectResources?.resources || [];
    for (const r of resources) {
      const uri = r?.gitFolder?.folderUri || r?.folder?.folderUri || r?.folderUri || r?.uri || '';
      if (!uri) continue;
      try {
        if (samePath(uriToPath(uri), targetAbs)) {
          return proj;
        }
      } catch {}
    }
  }
  return null;
}

export function verifyCachedSessionInBackground(sessKey, cachedSess) {
  if (!cachedSess?.projectId || !cachedSess?.conversationId) return;
  callAntigravityLs('product.v1.ConversationService/ListConversations', {
    projectId: cachedSess.projectId,
    pageSize: 5,
    includeArchived: false,
  })
    .then((listRes) => {
      const existing = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
      const cur = workspaceSessionCache.get(sessKey);
      if (!cur || cur.projectId !== cachedSess.projectId) return;
      if (existing.some((c) => c?.id === cur.conversationId)) {
        workspaceSessionCache.set(sessKey, { ...cur, ts: Date.now() });
      } else if (existing[0]?.id) {
        workspaceSessionCache.set(sessKey, { ts: Date.now(), projectId: cur.projectId, conversationId: existing[0].id });
      } else {
        workspaceSessionCache.delete(sessKey);
      }
    })
    .catch(() => {});
}

// 低优先级后台静默预热工作树会话映射（纯只读：绝不新建项目或会话），使点击「切入」0 RPC 毫秒级跳转
export function schedulePrewarmWorktreeSessions(worktrees) {
  if (!Array.isArray(worktrees) || worktrees.length < 2) return;
  if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) return;
  const targets = worktrees
    .filter((w) => w?.exists && w?.path)
    .sort((a, b) => Number(Boolean(a.isActive)) - Number(Boolean(b.isActive)))
    .map((w) => resolve(w.path));
  if (!targets.length) return;

  const now = Date.now();
  const needPrewarm = targets.filter((absPath) => {
    const key = wtPathKey(absPath);
    const cached = workspaceSessionCache.get(key);
    if (cached && now - cached.ts < WORKSPACE_SESSION_CACHE_TTL_MS && cached.conversationId) return false;
    const lastTry = prewarmAttemptedAt.get(key) || 0;
    return now - lastTry >= PREWARM_COOLDOWN_MS;
  });
  if (!needPrewarm.length) return;

  if (prewarmTimer) clearTimeout(prewarmTimer);
  prewarmTimer = setTimeout(async () => {
    prewarmTimer = null;
    if (prewarmRunning) return;
    prewarmRunning = true;
    try {
      const projects = await listProjectsCached(false);
      if (!projects.length) return;
      const tsNow = Date.now();
      for (const absPath of needPrewarm) {
        const key = wtPathKey(absPath);
        prewarmAttemptedAt.set(key, tsNow);
        const existingCache = workspaceSessionCache.get(key);
        if (existingCache && tsNow - existingCache.ts < WORKSPACE_SESSION_CACHE_TTL_MS && existingCache.conversationId) {
          continue;
        }
        const matchedProj = findMatchingProjectForPath(projects, absPath);
        if (!matchedProj?.id) continue;
        const listRes = await callAntigravityLs('product.v1.ConversationService/ListConversations', {
          projectId: matchedProj.id,
          pageSize: 1,
          includeArchived: false,
        }).catch(() => ({ conversations: [] }));
        const convId = listRes?.conversations?.[0]?.id;
        if (convId) {
          workspaceSessionCache.set(key, { ts: Date.now(), projectId: matchedProj.id, conversationId: convId });
        }
      }
    } catch {
      // 后台预热静默容错，不影响主流程
    } finally {
      prewarmRunning = false;
    }
  }, 350);
  if (typeof prewarmTimer.unref === 'function') prewarmTimer.unref();
}

export async function ensureConversationForWorkspace(wtPath, titleHint = '', forceNew = false, options: any = {}) {
  const targetAbs = resolve(wtPath);
  const sessKey = wtPathKey(targetAbs);
  const bypassCache = Boolean(options.bypassCache);
  if (!forceNew && !bypassCache) {
    const cachedSess = workspaceSessionCache.get(sessKey);
    if (cachedSess && Date.now() - cachedSess.ts < WORKSPACE_SESSION_CACHE_TTL_MS && cachedSess.conversationId) {
      if (Date.now() - cachedSess.ts > WORKSPACE_SESSION_VERIFY_AGE_MS) {
        verifyCachedSessionInBackground(sessKey, cachedSess);
      }
      return { projectId: cachedSess.projectId, conversationId: cachedSess.conversationId, created: false, cached: true };
    }
    const inflight = workspaceSessionInflight.get(sessKey);
    if (inflight) return inflight;
  }

  const runLookup = async () => {
    const folderName = basename(targetAbs);
    const parentName = basename(dirname(targetAbs));
    const cleanHint = String(titleHint || '').trim();
    const inferredMain = inferMainRepoFromWorktreePath(targetAbs);
    const isSubWt = options.isMain === false || Boolean(inferredMain) || isWorktreePathPattern(targetAbs);
    const repoTag = String(options.mainRepoName || (inferredMain ? basename(inferredMain) : '')).trim();
    let expectedProjName = '';
    if (isSubWt) {
      const prefix = options.isConflict ? '⚡' : '🌿';
      const coreName = (cleanHint && cleanHint !== folderName)
        ? `${folderName} (${cleanHint})`
        : (cleanHint || folderName);
      expectedProjName = (repoTag && !coreName.includes(repoTag))
        ? `${prefix} ${coreName} · ${repoTag}`
        : `${prefix} ${coreName}`;
    } else {
      expectedProjName = `${parentName}/${folderName}`;
    }

    const projects = await listProjectsCached(bypassCache);
    let projectId = '';
    let justCreatedProject = false;

    const matchedProj = projects.length ? findMatchingProjectForPath(projects, targetAbs) : null;
    if (matchedProj?.id) {
      projectId = matchedProj.id;
      const curName = String(matchedProj.name || '').trim();
      const dupMatch = curName.match(/^(.+?)\s*\(\1\)$/);
      const missingWtBadge = isSubWt && !/^(?:🌿|⚡)/.test(curName);
      if (missingWtBadge || dupMatch) {
        const nextName = missingWtBadge ? expectedProjName : dupMatch[1].trim();
        // 异步补全徽标/去重，不阻塞「切入」响应
        callAntigravityLs('exa.language_server_pb.LanguageServerService/UpdateProject', {
          project: {
            id: matchedProj.id,
            name: nextName,
            projectResources: matchedProj.projectResources,
          },
        }).catch(() => {});
      }
    }

    if (!projectId) {
      projectId = randomUUID();
      justCreatedProject = true;
      await callAntigravityLs('exa.language_server_pb.LanguageServerService/CreateProject', {
        project: {
          id: projectId,
          name: expectedProjName,
          projectResources: {
            resources: [
              {
                gitFolder: {
                  folderUri: pathToFileURL(targetAbs).href,
                },
              },
            ],
          },
        },
      });
    }

    if (isSubWt) {
      scheduleSubWorktreeProjectNameGuard(projectId, expectedProjName);
    }

    let existing = [];
    if (!justCreatedProject) {
      const listRes = await callAntigravityLs('product.v1.ConversationService/ListConversations', {
        projectId,
        pageSize: forceNew ? 50 : 1,
        includeArchived: false,
      }).catch(() => ({ conversations: [] }));
      existing = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
    }

    if (!forceNew && existing.length > 0 && existing[0]?.id) {
      workspaceSessionCache.set(sessKey, { ts: Date.now(), projectId, conversationId: existing[0].id });
      return { projectId, conversationId: existing[0].id, created: false, cached: false };
    }

    const createPayload: any = { projectId };
    if (options.isConflict) {
      const rawTitle = String(titleHint || '').trim() || basename(targetAbs);
      const baseTitle = !/^(?:🌿|⚡)/.test(rawTitle) ? `⚡ ${rawTitle}` : rawTitle;
      const existingTitles = new Set(existing.map((c) => String(c?.annotations?.title || '').trim()).filter(Boolean));
      let finalTitle = baseTitle;
      if (existingTitles.has(finalTitle)) {
        let seq = 2;
        while (existingTitles.has(`${baseTitle} #${seq}`)) seq += 1;
        finalTitle = `${baseTitle} #${seq}`;
      }
      createPayload.title = finalTitle;
    }

    let zentaoPrompted = false;
    let zentaoItem = null;
    if (!options.isConflict && typeof options.resolveInitialPrompt === 'function') {
      const promptMeta = await options.resolveInitialPrompt().catch(() => null);
      if (promptMeta?.prompt) {
        createPayload.prompt = [{ text: promptMeta.prompt }];
        createPayload.model = 'pro';
        createPayload.tags = ['zentao'];
        if (!createPayload.title && promptMeta.title) {
          createPayload.title = promptMeta.title;
        }
        zentaoPrompted = true;
        zentaoItem = promptMeta.item || null;
      }
    }

    const createRes = await callAntigravityLs('product.v1.ConversationService/CreateConversation', createPayload);
    const conversationId = createRes?.conversation?.id;
    if (!conversationId) {
      throw new Error('创建 Antigravity 会话失败');
    }
    workspaceSessionCache.set(sessKey, { ts: Date.now(), projectId, conversationId });
    return { projectId, conversationId, created: true, cached: false, zentaoPrompted, zentaoItem };
  };

  if (!forceNew && !bypassCache) {
    const promise = runLookup();
    workspaceSessionInflight.set(sessKey, promise);
    try {
      return await promise;
    } finally {
      if (workspaceSessionInflight.get(sessKey) === promise) {
        workspaceSessionInflight.delete(sessKey);
      }
    }
  }
  return runLookup();
}

export async function pruneOrphanWorktreeProjects() {
  const { projectIds = [] } = await callAntigravityLs('exa.language_server_pb.LanguageServerService/ListProjects', {});
  const validIds = projectIds.filter((id) => id && id !== 'default-cli-project' && id !== 'outside-of-project');
  if (!validIds.length) return { removedProjects: 0, removedConversations: 0 };

  const { projects = [] } = await callAntigravityLs('exa.language_server_pb.LanguageServerService/ReadProjects', { ids: validIds });
  let removedProjects = 0;
  let removedConversations = 0;

  for (const proj of projects) {
    const resources = proj?.projectResources?.resources || [];
    if (!resources.length) continue;
    const paths = resources
      .map((r) => r?.gitFolder?.folderUri || r?.folder?.folderUri || r?.folderUri || r?.uri || '')
      .filter(Boolean)
      .map((u) => {
        try { return resolve(uriToPath(u)); } catch { return ''; }
      })
      .filter(Boolean);
    if (!paths.length) continue;
    // 严格只清理：所有资源路径均属于 *-worktrees/* 且磁盘目录已全部不存在的残留项目
    const allOrphanWorktrees = paths.every((p) => isWorktreePathPattern(p) && !existsSync(p));
    if (!allOrphanWorktrees || !proj?.id) continue;

    try {
      const listRes = await callAntigravityLs('product.v1.ConversationService/ListConversations', {
        projectId: proj.id,
        pageSize: 100,
        includeArchived: true,
      });
      const convs = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
      for (const c of convs) {
        if (!c?.id) continue;
        await callAntigravityLs('product.v1.ConversationService/DeleteConversation', { conversationId: c.id }).catch(() => {});
        removedConversations += 1;
      }
    } catch {}
    try {
      await callAntigravityLs('exa.language_server_pb.LanguageServerService/DeleteProject', { id: proj.id });
      removedProjects += 1;
    } catch {
      try {
        await callAntigravityLs('exa.language_server_pb.LanguageServerService/DeleteProject', { projectId: proj.id });
        removedProjects += 1;
      } catch {}
    }
  }
  return { removedProjects, removedConversations };
}

export async function deleteWorkspaceProjectAndConversations(wtPath, mainRepoRoot) {
  const targetAbs = resolve(wtPath);
  const mainAbs = resolve(mainRepoRoot || '');
  if (!targetAbs || samePath(targetAbs, mainAbs)) return { deletedProjectIds: [], deletedConversationIds: [] };

  const { projectIds = [] } = await callAntigravityLs('exa.language_server_pb.LanguageServerService/ListProjects', {});
  const validIds = projectIds.filter((id) => id && id !== 'default-cli-project' && id !== 'outside-of-project');
  if (!validIds.length) return { deletedProjectIds: [], deletedConversationIds: [] };

  const { projects = [] } = await callAntigravityLs('exa.language_server_pb.LanguageServerService/ReadProjects', { ids: validIds });
  const matchedIds = [];
  for (const proj of projects) {
    const resources = proj?.projectResources?.resources || [];
    const hit = resources.some((r) => {
      const uri = r?.gitFolder?.folderUri || r?.folder?.folderUri || r?.folderUri || r?.uri || '';
      if (!uri) return false;
      try {
        return samePath(uriToPath(uri), targetAbs);
      } catch {
        return false;
      }
    });
    if (hit && proj?.id) matchedIds.push(proj.id);
  }

  const deletedConversationIds = [];
  const deletedProjectIds = [];
  for (const projectId of matchedIds) {
    try {
      const listRes = await callAntigravityLs('product.v1.ConversationService/ListConversations', {
        projectId,
        pageSize: 100,
        includeArchived: true,
      });
      const convs = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
      for (const c of convs) {
        if (!c?.id) continue;
        await callAntigravityLs('product.v1.ConversationService/DeleteConversation', { conversationId: c.id }).catch(() => {});
        deletedConversationIds.push(c.id);
      }
    } catch {}
    try {
      await callAntigravityLs('exa.language_server_pb.LanguageServerService/DeleteProject', { id: projectId });
      deletedProjectIds.push(projectId);
    } catch {
      try {
        await callAntigravityLs('exa.language_server_pb.LanguageServerService/DeleteProject', { projectId });
        deletedProjectIds.push(projectId);
      } catch {}
    }
  }
  invalidateWorkspaceSessionCache(targetAbs);
  return { deletedProjectIds, deletedConversationIds };
}
