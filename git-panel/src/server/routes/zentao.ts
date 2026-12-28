import type { SidecarApp } from 'sidecar_sdk';
import {
  buildDevCollabDetailView,
  buildStoredBindingRecord,
  buildZentaoDetailView,
  completeDevCollabItem,
  completeZentaoItem,
  computeZentaoBindingsForRepo,
  extractBindingItems,
  fetchDevCollabAttachmentImage,
  fetchDevCollabDefectRetestMeta,
  fetchDevCollabDetailForNewSession,
  fetchDevCollabItems,
  fetchZentaoDetailForNewSession,
  fetchZentaoItems,
  getDevCollabMcpStatus,
  getTaskSourceSummary,
  lookupDevCollabItem,
  lookupZentaoItem,
  maskSecretToken,
  normalizeZtItem,
  readLocalZentaoBindingsStore,
  readTaskSourceConfig,
  reassignDevCollabDefect,
  startDevCollabItem,
  startZentaoItem,
  syncDevCollabMcpConfig,
  testDevCollabConnection,
  testZentaoConnection,
  uploadDevCollabProjectImage,
  writeLocalZentaoBindingsStore,
  writeTaskSourceConfig,
  ztBindingKey,
} from '../zentao/index.js';
import { inferMainRepoFromWorktreePath, resolveRepoRoot } from '../git/core.js';
import { getRepoState } from '../git/state.js';

export function registerZentaoRoutes(app: SidecarApp): void {
app.api('/api/task-source/config', async () => {
  try {
    const cfg = readTaskSourceConfig({ bypassCache: true });
    const summary = getTaskSourceSummary({ bypassCache: true });
    return {
      ok: true,
      provider: cfg.provider,
      activeProvider: summary.activeProvider,
      label: summary.label,
      devcollab: {
        baseUrl: cfg.devcollab.baseUrl,
        hasToken: Boolean(cfg.devcollab.token),
        tokenMasked: maskSecretToken(cfg.devcollab.token),
        assigneeId: cfg.devcollab.assigneeId,
        assigneeName: cfg.devcollab.assigneeName,
        projectIds: cfg.devcollab.projectIds,
        mcp: getDevCollabMcpStatus(cfg.devcollab.baseUrl),
      },
      zentao: {
        baseUrl: cfg.zentao.baseUrl,
        account: cfg.zentao.account,
        hasPassword: Boolean(cfg.zentao.password || cfg.zentao.token),
        realname: cfg.zentao.realname,
      },
    };
  } catch (err) {
    return { ok: false, error: err?.message || '读取任务源配置失败' };
  }
}, 'GET');

app.api('/api/task-source/test', async (data) => {
  try {
    const saved = readTaskSourceConfig({ bypassCache: true });
    if (data?.provider === 'zentao') {
      const baseUrl = String(data?.baseUrl ?? saved.zentao.baseUrl ?? '').trim().replace(/\/+$/, '');
      const account = String(data?.account ?? saved.zentao.account ?? '').trim();
      const password = String(data?.password ?? '') || saved.zentao.password;
      const token = !password ? saved.zentao.token : '';
      if (!baseUrl) return { ok: false, error: '请填写禅道地址（如 https://zentao.example.com）' };
      if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: '禅道地址必须以 http:// 或 https:// 开头' };
      if (!account) return { ok: false, error: '请填写禅道登录账号' };
      if (!password && !token) return { ok: false, error: '请填写禅道登录密码' };
      return await testZentaoConnection({ baseUrl, account, password, token });
    }
    const baseUrl = String(data?.baseUrl ?? saved.devcollab.baseUrl ?? '').trim().replace(/\/+$/, '');
    const token = String(data?.token || '').trim() || saved.devcollab.token;
    const projectIds = Array.isArray(data?.projectIds) ? data.projectIds : saved.devcollab.projectIds;
    if (!baseUrl) return { ok: false, error: '请填写研发协作平台地址（如 https://...）' };
    if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: '平台地址必须以 http:// 或 https:// 开头' };
    if (!token) return { ok: false, error: '请填写个人访问令牌（dcp_...）' };
    return await testDevCollabConnection({ baseUrl, token, projectIds });
  } catch (err) {
    return { ok: false, error: err?.message || '测试连接失败' };
  }
}, 'POST');

app.api('/api/task-source/config', async (data) => {
  try {
    const saved = readTaskSourceConfig({ bypassCache: true });
    const provider = ['none', 'devcollab', 'zentao'].includes(data?.provider) ? data.provider : saved.provider;
    const dcIn = data?.devcollab && typeof data.devcollab === 'object' ? data.devcollab : {};
    const ztIn = data?.zentao && typeof data.zentao === 'object' ? data.zentao : {};
    const nextBaseUrl = dcIn.baseUrl !== undefined
      ? String(dcIn.baseUrl || '').trim().replace(/\/+$/, '')
      : saved.devcollab.baseUrl;
    if (nextBaseUrl && !/^https?:\/\//i.test(nextBaseUrl)) {
      return { ok: false, error: '平台地址必须以 http:// 或 https:// 开头' };
    }
    const nextZtBaseUrl = ztIn.baseUrl !== undefined
      ? String(ztIn.baseUrl || '').trim().replace(/\/+$/, '')
      : saved.zentao.baseUrl;
    if (nextZtBaseUrl && !/^https?:\/\//i.test(nextZtBaseUrl)) {
      return { ok: false, error: '禅道地址必须以 http:// 或 https:// 开头' };
    }
    const nextToken = dcIn.clearToken
      ? ''
      : (String(dcIn.token || '').trim() || saved.devcollab.token);
    const nextZtPassword = ztIn.clearPassword
      ? ''
      : (ztIn.password !== undefined && String(ztIn.password) !== '' ? String(ztIn.password) : saved.zentao.password);
    const nextZtToken = ztIn.clearPassword
      ? ''
      : (String(ztIn.token || '').trim() || saved.zentao.token);
    const nextProjectIds = Array.isArray(dcIn.projectIds)
      ? [...new Set(dcIn.projectIds.map((x) => String(x || '').trim()).filter(Boolean))]
      : saved.devcollab.projectIds;
    const nextCfg = {
      version: 1,
      provider,
      devcollab: {
        baseUrl: nextBaseUrl,
        token: nextToken,
        assigneeId: dcIn.assigneeId !== undefined ? String(dcIn.assigneeId || '').trim() : saved.devcollab.assigneeId,
        assigneeName: dcIn.assigneeName !== undefined ? String(dcIn.assigneeName || '').trim() : saved.devcollab.assigneeName,
        projectIds: nextProjectIds,
      },
      zentao: {
        baseUrl: nextZtBaseUrl,
        account: ztIn.account !== undefined ? String(ztIn.account || '').trim() : saved.zentao.account,
        password: nextZtPassword,
        token: nextZtToken,
        realname: ztIn.realname !== undefined ? String(ztIn.realname || '').trim() : saved.zentao.realname,
      },
    };
    const { ok } = writeTaskSourceConfig(nextCfg);
    if (!ok) return { ok: false, error: '保存任务源配置文件失败' };
    let mcpSyncWarning = '';
    if (dcIn.removeMcp === true) {
      const rmRes = syncDevCollabMcpConfig({ baseUrl: nextBaseUrl, token: nextToken, remove: true });
      if (!rmRes.ok) mcpSyncWarning = rmRes.error || '移除 MCP 配置失败';
    } else if (dcIn.syncMcp === true && nextBaseUrl && nextToken) {
      const syncRes = syncDevCollabMcpConfig({ baseUrl: nextBaseUrl, token: nextToken });
      if (!syncRes.ok) mcpSyncWarning = syncRes.error || '同步 MCP 配置失败';
    }
    const mcp = getDevCollabMcpStatus(nextBaseUrl);
    const summary = getTaskSourceSummary({ bypassCache: true });
    const repoRoot = data?.workspace ? await resolveRepoRoot(data.workspace).catch(() => '') : '';
    const nextState = repoRoot ? await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null) : null;
    const baseMsg = summary.available ? `已保存任务源配置（当前启用：${summary.label}）` : '已保存任务源配置（当前未启用任务关联）';
    return {
      ok: true,
      message: mcpSyncWarning ? `${baseMsg}，但 MCP 同步失败：${mcpSyncWarning}` : baseMsg,
      mcp,
      mcpSyncWarning,
      taskSource: summary,
      state: nextState,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '保存任务源配置失败' };
  }
}, 'POST');

app.api('/api/zentao/tasks', async (data) => {
  try {
    const repoRoot = data?.workspace ? await resolveRepoRoot(data.workspace).catch(() => '') : '';
    let mainRepoRoot = data?.mainRepoRoot || repoRoot;
    if (repoRoot) {
      const inferred = inferMainRepoFromWorktreePath(repoRoot);
      if (inferred) mainRepoRoot = inferred;
    }
    const forceRefresh = Boolean(data?.refresh);
    const tsSummary = getTaskSourceSummary({ bypassCache: forceRefresh });
    const cfg = readTaskSourceConfig({ bypassCache: forceRefresh });
    const bindings: Record<string, any> = mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : {};
    if (!['devcollab', 'zentao'].includes(cfg.provider)) {
      return {
        ok: false,
        error: '未启用任务源，请先在顶部「任务源」开启并保存配置',
        provider: 'none',
        providerLabel: '',
        available: false,
        loggedIn: false,
        baseUrl: '',
        warning: '',
        finishedMeta: { loadedPages: 1, pageTotal: 1, total: 0, hasMore: false },
        items: [],
        bindings,
      };
    }
    const isZentao = cfg.provider === 'zentao';
    const live = isZentao
      ? await fetchZentaoItems(cfg.zentao, { forceRefresh })
      : await fetchDevCollabItems(cfg.devcollab, { forceRefresh });
    // 拉取完成后重新计算绑定视图，确保刚回写的最新状态（含已转交复测的缺陷）立刻反映到响应中
    const freshBindings: Record<string, any> = mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : {};
    const boundBranchByTaskKey = new Map();
    for (const [bName, bItem] of Object.entries(freshBindings)) {
      for (const sub of extractBindingItems(bItem)) {
        if (sub?.key && !boundBranchByTaskKey.has(sub.key)) {
          boundBranchByTaskKey.set(sub.key, bName);
        }
      }
    }
    const byKey = new Map();
    for (const it of live.items) {
      if (it?.key) byKey.set(it.key, it);
    }
    const selfDcAssigneeId = !isZentao ? String(cfg.devcollab?.assigneeId || '').trim() : '';
    for (const bItem of Object.values(freshBindings)) {
      for (const sub of extractBindingItems(bItem)) {
        if (!sub?.key || byKey.has(sub.key)) continue;
        // 已改派给他人的未解决缺陷不再合并回当前用户的列表
        if (
          !isZentao
          && sub.type === 'bug'
          && String(sub.status || '').trim().toLowerCase() === 'active'
          && selfDcAssigneeId
          && sub.assigneeId
          && String(sub.assigneeId) !== selfDcAssigneeId
        ) {
          continue;
        }
        byKey.set(sub.key, { ...sub, scopeTag: 'bound' });
      }
    }
    const items = Array.from(byKey.values())
      .map((it) => ({
        ...it,
        boundBranch: boundBranchByTaskKey.get(it.key) || '',
      }))
      .sort((a, b) => {
        const aActive = a.scopeTag === 'assigned' ? 1 : 0;
        const bActive = b.scopeTag === 'assigned' ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        const aOpen = ['doing', 'wait', 'pause', 'active'].includes(a.status) ? 1 : 0;
        const bOpen = ['doing', 'wait', 'pause', 'active'].includes(b.status) ? 1 : 0;
        if (aOpen !== bOpen) return bOpen - aOpen;
        return String(b.code || b.id).localeCompare(String(a.code || a.id), undefined, { numeric: true });
      });
    return {
      ok: true,
      provider: cfg.provider,
      providerLabel: isZentao ? '禅道' : '研发协作平台',
      available: tsSummary.available || items.length > 0,
      loggedIn: isZentao ? tsSummary.zentaoConfigured : tsSummary.devcollabConfigured,
      baseUrl: isZentao ? cfg.zentao.baseUrl : cfg.devcollab.baseUrl,
      warning: live.warning || '',
      finishedMeta: { loadedPages: 1, pageTotal: 1, total: 0, hasMore: false },
      items,
      bindings: freshBindings,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '获取任务列表失败' };
  }
}, 'POST');

app.api('/api/zentao/lookup', async (data) => {
  try {
    const type = data?.type === 'bug' ? 'bug' : 'task';
    const cfg = readTaskSourceConfig();
    if (!['devcollab', 'zentao'].includes(cfg.provider)) {
      return { ok: false, error: '未启用任务源，请先在顶部「任务源」开启并保存配置' };
    }
    const item = cfg.provider === 'zentao'
      ? await lookupZentaoItem(cfg.zentao, data?.id, type)
      : await lookupDevCollabItem(cfg.devcollab, data?.id, type);
    return { ok: true, item };
  } catch (err) {
    return { ok: false, error: err?.message || '查询任务失败' };
  }
}, 'POST');

app.api('/api/zentao/detail', async (data) => {
  try {
    const raw = (data?.item && typeof data.item === 'object') ? data.item : data;
    const id = String(raw?.id || '').trim();
    if (!id) return { ok: false, error: '缺少任务 ID' };
    const cfg = readTaskSourceConfig();
    const itemProvider = raw?.provider === 'zentao' || (cfg.provider === 'zentao' && raw?.provider !== 'devcollab')
      ? 'zentao'
      : 'devcollab';
    if (!['devcollab', 'zentao'].includes(cfg.provider)) {
      return { ok: false, error: '未启用任务源，请先在顶部「任务源」开启并保存配置' };
    }
    const binding = {
      id,
      type: raw?.type === 'bug' ? 'bug' : 'task',
      code: String(raw?.code || '').trim(),
      displayId: String(raw?.displayId || raw?.code || '').trim(),
      title: String(raw?.title || '').trim(),
      story: String(raw?.story || '').trim(),
      storyCode: String(raw?.storyCode || '').trim(),
      storyTitle: String(raw?.storyTitle || '').trim(),
      status: String(raw?.status || '').trim(),
      statusLabel: String(raw?.statusLabel || '').trim(),
      rawState: String(raw?.rawState || '').trim(),
      assigneeName: String(raw?.assigneeName || '').trim(),
      url: String(raw?.url || '').trim(),
    };
    if (itemProvider === 'zentao') {
      const ztFetched = await fetchZentaoDetailForNewSession(cfg.zentao, binding);
      if (!ztFetched) {
        return { ok: false, error: '未能拉取到该禅道任务明细，请检查禅道配置与编号' };
      }
      return { ok: true, detail: buildZentaoDetailView(ztFetched) };
    }
    const fetched = await fetchDevCollabDetailForNewSession(binding);
    if (!fetched) {
      return { ok: false, error: '未配置研发协作平台任务源，请先在右上角「任务源」中配置' };
    }
    if (!fetched.taskDetail && !fetched.defectDetail) {
      return { ok: false, error: '未能拉取到该任务明细，可能已被删除或无权访问' };
    }
    return {
      ok: true,
      detail: buildDevCollabDetailView(fetched),
    };
  } catch (err) {
    return { ok: false, error: err?.message || '获取任务明细失败' };
  }
}, 'POST');

app.api('/api/zentao/attachment', async (data) => {
  try {
    const attachmentId = String(data?.attachmentId || '').trim();
    if (!attachmentId) return { ok: false, error: '缺少附件 ID' };
    const cfg = readTaskSourceConfig();
    if (cfg.provider !== 'devcollab' && !cfg.devcollab?.token) {
      return { ok: false, error: '未配置研发协作平台任务源' };
    }
    return await fetchDevCollabAttachmentImage(cfg.devcollab, attachmentId);
  } catch (err: any) {
    return { ok: false, error: err?.message || '拉取附件图片失败' };
  }
}, 'POST');

app.api('/api/zentao/defect-retest-meta', async (data) => {
  try {
    const cfg = readTaskSourceConfig();
    if (cfg.provider !== 'devcollab' && !cfg.devcollab?.token) {
      return { ok: false, error: '未配置研发协作平台任务源' };
    }
    const rawItem = data?.item || { id: data?.id, code: data?.code, projectId: data?.projectId };
    return await fetchDevCollabDefectRetestMeta(cfg.devcollab, rawItem);
  } catch (err: any) {
    return { ok: false, error: err?.message || '获取复测表单数据失败' };
  }
}, 'POST');

app.api('/api/zentao/upload-image', async (data) => {
  try {
    const cfg = readTaskSourceConfig();
    if (cfg.provider !== 'devcollab' && !cfg.devcollab?.token) {
      return { ok: false, error: '未配置研发协作平台任务源' };
    }
    return await uploadDevCollabProjectImage(cfg.devcollab, {
      projectId: String(data?.projectId || '').trim(),
      filename: String(data?.filename || '').trim(),
      contentBase64: String(data?.contentBase64 || ''),
    });
  } catch (err: any) {
    return { ok: false, error: err?.message || '上传图片失败' };
  }
}, 'POST');

app.api('/api/zentao/bind', async (data) => {
  try {
    const workspace = String(data?.workspace || '').trim();
    const repoRoot = workspace ? await resolveRepoRoot(workspace) : '';
    let mainRepoRoot = String(data?.mainRepoRoot || '').trim();
    if (!mainRepoRoot && repoRoot) {
      mainRepoRoot = inferMainRepoFromWorktreePath(repoRoot) || repoRoot;
    }
    const branch = String(data?.branch || '').trim();
    const worktreePath = String(data?.worktreePath || '').trim();
    if (!mainRepoRoot || !branch) {
      return { ok: false, error: '缺少仓库路径或分支名称' };
    }

    const cfg = readTaskSourceConfig();
    const dcCfg = cfg.devcollab;
    const store = readLocalZentaoBindingsStore();
    const bKey = ztBindingKey(mainRepoRoot, branch);
    const rawItem = data?.item;
    const action = String(data?.action || (rawItem ? 'replace' : 'clear')).trim().toLowerCase();

    if (!rawItem || action === 'clear') {
      const existing = computeZentaoBindingsForRepo(mainRepoRoot)[branch];
      delete store.bindings[bKey];
      if (existing?.key) {
        store.unbound[bKey] = { key: existing.key, unboundAt: new Date().toISOString() };
      }
      writeLocalZentaoBindingsStore(store);
      const nextState = repoRoot ? await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null) : null;
      return {
        ok: true,
        toggled: 'cleared',
        message: `已解除分支 ${branch} 的全部任务绑定`,
        bindings: computeZentaoBindingsForRepo(mainRepoRoot),
        state: nextState,
      };
    }

    if (!['devcollab', 'zentao'].includes(cfg.provider)) {
      return { ok: false, error: '未启用任务源，请先在顶部「任务源」开启并保存配置' };
    }
    const activeBaseUrl = cfg.provider === 'zentao' ? cfg.zentao.baseUrl : dcCfg.baseUrl;
    const normalized = normalizeZtItem(
      { ...rawItem, provider: rawItem.provider || cfg.provider },
      rawItem.type || 'task',
      activeBaseUrl,
    );
    if (!normalized) {
      return { ok: false, error: '无效的任务信息' };
    }

    const existingItems = extractBindingItems(store.bindings[bKey]);
    const alreadyExists = existingItems.some((x) => x.key === normalized.key);
    let nextItems: any[] = [];
    let toggled: 'added' | 'removed' | 'replaced' = 'replaced';

    if (action === 'toggle') {
      if (alreadyExists) {
        nextItems = existingItems.filter((x) => x.key !== normalized.key);
        toggled = 'removed';
      } else {
        nextItems = [...existingItems, normalized];
        toggled = 'added';
      }
    } else if (action === 'remove') {
      nextItems = existingItems.filter((x) => x.key !== normalized.key);
      toggled = 'removed';
    } else if (action === 'add') {
      nextItems = alreadyExists
        ? existingItems.map((x) => (x.key === normalized.key ? normalized : x))
        : [...existingItems, normalized];
      toggled = 'added';
    } else {
      nextItems = [normalized];
      toggled = 'replaced';
    }

    const stored = buildStoredBindingRecord(nextItems, branch, worktreePath);
    if (stored) {
      store.bindings[bKey] = stored;
      delete store.unbound[bKey];
    } else {
      delete store.bindings[bKey];
      store.unbound[bKey] = { key: normalized.key, unboundAt: new Date().toISOString() };
    }
    writeLocalZentaoBindingsStore(store);

    const nextBindings = computeZentaoBindingsForRepo(mainRepoRoot);
    const nextState = repoRoot ? await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null) : null;
    const displayLabel = normalized.displayId || normalized.code || normalized.id;
    const message = toggled === 'removed'
      ? `已取消关联 ${displayLabel}`
      : `已关联 ${displayLabel}（当前共 ${nextItems.length} 项）`;
    return {
      ok: true,
      toggled,
      message,
      binding: nextBindings[branch] || null,
      item: normalized,
      bindings: nextBindings,
      state: nextState,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '绑定任务失败' };
  }
}, 'POST');

app.api('/api/zentao/start', async (data) => {
  try {
    const cfg = readTaskSourceConfig();
    if (!['devcollab', 'zentao'].includes(cfg.provider)) {
      return { ok: false, error: '请先在顶部「任务源」配置任务数据源' };
    }
    const workspace = String(data?.workspace || '').trim();
    let mainRepoRoot = String(data?.mainRepoRoot || '').trim();
    if (!mainRepoRoot && workspace) {
      mainRepoRoot = inferMainRepoFromWorktreePath(workspace) || await resolveRepoRoot(workspace).catch(() => '');
    }
    const rawItem = data?.item;
    if (!rawItem?.id) {
      return { ok: false, error: '缺少需要开始的任务信息' };
    }
    const branch = String(data?.branch || '').trim();
    const useZentao = rawItem?.provider === 'zentao' || (cfg.provider === 'zentao' && rawItem?.provider !== 'devcollab');
    const res = useZentao
      ? await startZentaoItem(cfg.zentao, rawItem)
      : await startDevCollabItem(cfg.devcollab, rawItem, data?.reason || '', { workspace, branch });
    if (!res.ok) return res;

    const updatedItem = { ...rawItem, ...res.patchedFields };
    // 任务状态变更不涉及 Git 仓库改动，直接返回纯内存计算的最新 bindings，避免 Windows 下额外拉起 6+ 个 git.exe 进程造成卡顿
    return {
      ok: true,
      alreadyStarted: Boolean(res.alreadyStarted),
      message: res.message,
      item: updatedItem,
      bindings: mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : undefined,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '同步开始任务失败' };
  }
}, 'POST');

app.api('/api/zentao/reassign', async (data) => {
  try {
    const cfg = readTaskSourceConfig();
    if (cfg.provider !== 'devcollab' && !cfg.devcollab?.token) {
      return { ok: false, error: '请先在顶部「任务源」配置研发协作平台' };
    }
    const workspace = String(data?.workspace || '').trim();
    let mainRepoRoot = String(data?.mainRepoRoot || '').trim();
    if (!mainRepoRoot && workspace) {
      mainRepoRoot = inferMainRepoFromWorktreePath(workspace) || await resolveRepoRoot(workspace).catch(() => '');
    }
    const rawItem = data?.item;
    if (!rawItem?.id) {
      return { ok: false, error: '缺少需要改派的缺陷信息' };
    }
    const branch = String(data?.branch || '').trim();
    const res = await reassignDevCollabDefect(
      cfg.devcollab,
      rawItem,
      {
        assigneeId: String(data?.assigneeId || '').trim(),
        assigneeName: String(data?.assigneeName || '').trim(),
        reason: String(data?.reason || ''),
      },
      { workspace, branch },
    );
    if (!res.ok) return res;
    const updatedItem = { ...rawItem, ...res.patchedFields };
    return {
      ok: true,
      message: res.message,
      item: updatedItem,
      bindings: mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : undefined,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || '改派缺陷失败' };
  }
}, 'POST');

app.api('/api/zentao/complete', async (data) => {
  try {
    const cfg = readTaskSourceConfig();
    if (!['devcollab', 'zentao'].includes(cfg.provider)) {
      return { ok: false, error: '请先在顶部「任务源」配置任务数据源' };
    }
    const workspace = String(data?.workspace || '').trim();
    let mainRepoRoot = String(data?.mainRepoRoot || '').trim();
    if (!mainRepoRoot && workspace) {
      mainRepoRoot = inferMainRepoFromWorktreePath(workspace) || await resolveRepoRoot(workspace).catch(() => '');
    }
    const rawItem = data?.item;
    if (!rawItem?.id) {
      return { ok: false, error: '缺少需要完成的任务信息' };
    }
    const branch = String(data?.branch || '').trim();
    const useZentao = rawItem?.provider === 'zentao' || (cfg.provider === 'zentao' && rawItem?.provider !== 'devcollab');
    const res = useZentao
      ? await completeZentaoItem(cfg.zentao, rawItem, data?.reason || '')
      : await completeDevCollabItem(cfg.devcollab, rawItem, data?.reason || '', {
          workspace,
          branch,
          resolution: data?.resolution,
          assigneeId: data?.assigneeId,
          duplicateOf: data?.duplicateOf,
        });
    if (!res.ok) return res;

    const updatedItem = { ...rawItem, ...res.patchedFields };
    // 任务状态变更不涉及 Git 仓库改动，直接返回纯内存计算的最新 bindings，避免 Windows 下额外拉起 6+ 个 git.exe 进程造成卡顿
    return {
      ok: true,
      alreadyDone: Boolean(res.alreadyDone),
      message: res.message,
      item: updatedItem,
      bindings: mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : undefined,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '同步完成任务失败' };
  }
}, 'POST');
}
