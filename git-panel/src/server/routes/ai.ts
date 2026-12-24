import { join } from 'node:path';
import { homedir } from 'node:os';
import type { SidecarApp } from 'sidecar_sdk';
import { aiResolveJobs, buildCustomEndpointUrl, fetchCustomProviderModels, formatShortModelName, getSelectedAiModel, get_aiPrefState, get_lastWorkingModel, loadCandidateModelItems, maskApiKey, normalizeAiCustomConfig, normalizeWsJobKey, parseCustomModelList, resolveSingleFileWithAi, runAiPrompt, serializeAiJob, set_aiPrefState, set_lastWorkingModel, writeAiPrefModel, writeAiPrefState } from '../ai/index.js';
import { fileHasConflictMarkers, resolveRepoRoot, runGit } from '../git/core.js';
import { killChildTree } from '../platform/runtime.js';

export function registerAiRoutes(app: SidecarApp): void {
app.api('/api/ai/models', async () => {
  const models = loadCandidateModelItems();
  const selected = getSelectedAiModel();
  return {
    ok: true,
    mode: get_aiPrefState().mode,
    selectedModel: selected,
    selectedShortName: formatShortModelName(selected),
    lastWorkingModel: get_lastWorkingModel(),
    models,
  };
}, 'GET');

app.api('/api/ai/config', async () => {
  const c = get_aiPrefState().custom;
  return {
    ok: true,
    mode: get_aiPrefState().mode,
    custom: {
      protocol: c.protocol,
      baseUrl: c.baseUrl,
      hasApiKey: Boolean(c.apiKey),
      apiKeyMasked: maskApiKey(c.apiKey),
      authField: c.authField,
      models: c.models,
      selectedModel: c.selectedModel,
    },
  };
}, 'GET');

app.api('/api/ai/config', async (data) => {
  try {
    const nextMode = data?.mode === 'custom' ? 'custom' : 'claude-code';
  const prevCustom = get_aiPrefState().custom;
  const incoming = data?.custom && typeof data.custom === 'object' ? data.custom : {};
  const clearApiKey = Boolean(incoming.clearApiKey);
  const rawKey = typeof incoming.apiKey === 'string' ? incoming.apiKey.trim() : '';
  const finalApiKey = clearApiKey ? '' : (rawKey || prevCustom.apiKey);

  const nextCustom = normalizeAiCustomConfig({
    protocol: incoming.protocol ?? prevCustom.protocol,
    baseUrl: incoming.baseUrl ?? prevCustom.baseUrl,
    apiKey: finalApiKey,
    authField: incoming.authField ?? prevCustom.authField,
    models: incoming.models ?? prevCustom.models,
    selectedModel: incoming.selectedModel ?? prevCustom.selectedModel,
  });

  if (nextMode === 'custom') {
    buildCustomEndpointUrl(nextCustom.baseUrl, nextCustom.protocol);
    const list = parseCustomModelList(nextCustom.models);
    if (!list.length) throw new Error('请至少填写一个模型名称');
    if (!nextCustom.selectedModel || !list.includes(nextCustom.selectedModel)) {
      nextCustom.selectedModel = list[0];
    }
  }

  set_aiPrefState({
    ...get_aiPrefState(),
    mode: nextMode,
    custom: nextCustom,
  });
  writeAiPrefState(get_aiPrefState());
  set_lastWorkingModel('');

  const models = loadCandidateModelItems();
  const selected = getSelectedAiModel();
  return {
    ok: true,
    mode: get_aiPrefState().mode,
    selectedModel: selected,
    selectedShortName: formatShortModelName(selected),
    models,
    custom: {
      protocol: nextCustom.protocol,
      baseUrl: nextCustom.baseUrl,
      hasApiKey: Boolean(nextCustom.apiKey),
      apiKeyMasked: maskApiKey(nextCustom.apiKey),
      authField: nextCustom.authField,
      models: nextCustom.models,
      selectedModel: nextCustom.selectedModel,
    },
  };
  } catch (err: any) {
    return { ok: false, error: err?.message || '保存 AI 配置失败' };
  }
}, 'POST');

app.api('/api/ai/model', async (data) => {
  const model = String(data?.model || '').trim();
  if (!model) return { ok: false, error: '请选择有效的模型' };
  writeAiPrefModel(model);
  return {
    ok: true,
    mode: get_aiPrefState().mode,
    selectedModel: getSelectedAiModel(),
    selectedShortName: formatShortModelName(getSelectedAiModel()),
    models: loadCandidateModelItems(),
  };
}, 'POST');

app.api('/api/ai/test', async (data) => {
  const started = Date.now();
  const useMode = data?.mode ? (data.mode === 'custom' ? 'custom' : 'claude-code') : get_aiPrefState().mode;
  let overrideConfig = null;
  let targetModel = String(data?.model || '').trim();

  if (useMode === 'custom') {
    const incoming = data?.custom && typeof data.custom === 'object' ? data.custom : {};
    const prevCustom = get_aiPrefState().custom;
    const rawKey = typeof incoming.apiKey === 'string' ? incoming.apiKey.trim() : '';
    const mergedCustom = normalizeAiCustomConfig({
      protocol: incoming.protocol ?? prevCustom.protocol,
      baseUrl: incoming.baseUrl ?? prevCustom.baseUrl,
      apiKey: incoming.clearApiKey ? '' : (rawKey || prevCustom.apiKey),
      authField: incoming.authField ?? prevCustom.authField,
      models: incoming.models ?? prevCustom.models,
      selectedModel: incoming.selectedModel ?? prevCustom.selectedModel,
    });
    overrideConfig = { mode: 'custom', custom: mergedCustom };
    if (!targetModel) {
      targetModel = mergedCustom.selectedModel || parseCustomModelList(mergedCustom.models)[0] || '';
    }
    if (!targetModel) {
      return { ok: false, error: '请先在自定义配置中填写模型名称' };
    }
  } else {
    overrideConfig = { mode: 'claude-code' };
    const ccItems = loadCandidateModelItems('claude-code');
    if (!targetModel || (ccItems.length > 0 && !ccItems.some((m) => m.id === targetModel))) {
      targetModel = getSelectedAiModel('claude-code') || '';
    }
    if (!targetModel) {
      return { ok: false, error: '未检测到可用 AI 模型配置（~/.claude/settings.json）' };
    }
  }

  let cwd = homedir();
  try {
    if (data?.workspace) cwd = await resolveRepoRoot(data.workspace);
  } catch {}
  try {
    const reply = await runAiPrompt('请只回复 OK，不要输出其他任何内容。', cwd, 15000, targetModel, null, overrideConfig);
    const latencyMs = Date.now() - started;
    if (useMode === get_aiPrefState().mode) set_lastWorkingModel(targetModel);
    return {
      ok: true,
      model: targetModel,
      shortName: formatShortModelName(targetModel),
      latencyMs,
      reply: String(reply || '').trim().slice(0, 60),
    };
  } catch (err) {
    return {
      ok: false,
      model: targetModel,
      shortName: formatShortModelName(targetModel),
      latencyMs: Date.now() - started,
      error: err?.message || '模型测试失败',
    };
  }
}, 'POST');

app.api('/api/ai/fetch-models', async (data) => {
  try {
    const incoming = data?.custom && typeof data.custom === 'object' ? data.custom : {};
    const prevCustom = get_aiPrefState().custom;
    const rawKey = typeof incoming.apiKey === 'string' ? incoming.apiKey.trim() : '';
    const mergedCustom = normalizeAiCustomConfig({
      protocol: incoming.protocol ?? prevCustom.protocol,
      baseUrl: incoming.baseUrl ?? prevCustom.baseUrl,
      apiKey: incoming.clearApiKey ? '' : (rawKey || prevCustom.apiKey),
      authField: incoming.authField ?? prevCustom.authField,
      models: incoming.models ?? prevCustom.models,
      selectedModel: incoming.selectedModel ?? prevCustom.selectedModel,
    });
    const models = await fetchCustomProviderModels(mergedCustom);
    return { ok: true, models };
  } catch (err: any) {
    return { ok: false, error: err?.message || '获取模型列表失败' };
  }
}, 'POST');

app.api('/api/ai-resolve-conflicts', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const key = normalizeWsJobKey(repoRoot);
    const existing = aiResolveJobs.get(key);
    if (existing && existing.status === 'running') {
      return { ok: true, alreadyRunning: true, job: serializeAiJob(existing) };
    }

    // 轻量检测冲突文件：避免调用全量 getRepoState（会重扫全部分支/子模块/所有工作树导致点击卡顿数秒）
    const requestedSingle = String(data?.file || '').trim();
    const requestedList = Array.isArray(data?.files)
      ? data.files.map((f) => String(f || '').trim()).filter(Boolean)
      : (requestedSingle ? [requestedSingle] : []);
    let files: string[] = [];
    if (requestedList.length) {
      files = requestedList.filter((f) => fileHasConflictMarkers(join(repoRoot, f)));
    } else {
      const { stdout } = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }));
      const rawFiles = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      files = rawFiles.filter((f) => fileHasConflictMarkers(join(repoRoot, f)));
    }
    if (!files.length) {
      return { ok: false, error: requestedList.length ? '所选文件已无冲突标记' : '当前未检测到冲突文件' };
    }

    const model = String(data?.model || getSelectedAiModel() || '').trim();
    if (!model) {
      return { ok: false, noCli: true, error: '未检测到本地 Claude 模型配置' };
    }

    const job = {
      status: 'running',
      model,
      shortName: formatShortModelName(model),
      totalFiles: files.length,
      doneFiles: 0,
      currentFile: files[0],
      resolvedFiles: [],
      details: [],
      startedAt: Date.now(),
      finishedAt: 0,
      error: '',
      cancelled: false,
      child: null,
    };
    aiResolveJobs.set(key, job);

    (async () => {
      try {
        for (const f of files) {
          if (job.cancelled) {
            job.status = 'cancelled';
            job.finishedAt = Date.now();
            return;
          }
          job.currentFile = f;
          const fileRes = await resolveSingleFileWithAi(repoRoot, f, model, (child) => {
            job.child = child;
          });
          job.child = null;
          job.doneFiles += 1;
          job.resolvedFiles.push(f);
          if (fileRes && !fileRes.skipped) {
            job.details.push({
              file: f,
              summary: fileRes.summary || '',
              resolvedBlocks: fileRes.resolvedBlocks || 0,
              blocks: fileRes.blocks || [],
            });
          }
        }
        set_lastWorkingModel(model);
        job.status = 'done';
        job.currentFile = '';
        job.finishedAt = Date.now();
      } catch (err) {
        job.child = null;
        if (job.cancelled) {
          job.status = 'cancelled';
        } else {
          job.status = 'error';
          job.error = err?.message || 'AI 解决冲突失败';
        }
        job.finishedAt = Date.now();
      }
    })();

    return { ok: true, job: serializeAiJob(job) };
  } catch (err) {
    return { ok: false, error: err?.message || '启动 AI 解决冲突失败' };
  }
}, 'POST');

app.api('/api/ai-resolve-status', async (data) => {
  try {
    // 轮询期间纯内存 O(1) 查询，严禁每次轮询触发 getRepoState 全仓扫描拖垮 CPU/IO
    const rawWs = String(data?.workspace || '').trim();
    let job = rawWs ? (aiResolveJobs.get(normalizeWsJobKey(rawWs)) || null) : null;
    if (!job && rawWs) {
      const repoRoot = await resolveRepoRoot(rawWs);
      job = aiResolveJobs.get(normalizeWsJobKey(repoRoot)) || null;
    }
    return { ok: true, job: serializeAiJob(job) };
  } catch (err) {
    return { ok: false, error: err?.message || '查询进度失败' };
  }
}, 'GET');

app.api('/api/ai-resolve-cancel', async (data) => {
  try {
    const rawWs = String(data?.workspace || '').trim();
    let job = rawWs ? (aiResolveJobs.get(normalizeWsJobKey(rawWs)) || null) : null;
    if (!job && rawWs) {
      const repoRoot = await resolveRepoRoot(rawWs);
      job = aiResolveJobs.get(normalizeWsJobKey(repoRoot)) || null;
    }
    if (job && job.status === 'running') {
      job.cancelled = true;
      job.status = 'cancelled';
      job.finishedAt = Date.now();
      try { if (job.child) killChildTree(job.child); } catch {}
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message };
  }
}, 'POST');
}
