import { reactive } from 'vue';
import type { AiModelItem } from '@shared/types';
import { apiGet, apiPost } from '@/api/client';
import { repoStore, loadState } from '@/stores/repo';
import { showToast } from '@/stores/toast';
import { normalizeWsPath } from '@/utils/path';

export interface AiModelHealth {
  testing?: boolean;
  ok?: boolean;
  latencyMs?: number;
  error?: string;
}

export interface AiResolveBlockDetail {
  id: number;
  startLine: number;
  endLine: number;
  rawBlock: string;
  resolved: string;
}

export interface AiResolveFileDetail {
  file: string;
  summary?: string;
  resolvedBlocks?: number;
  blocks?: AiResolveBlockDetail[];
  error?: string;
}

export interface AiResolveReport {
  resolvedFiles: AiResolveFileDetail[];
  model?: string;
  shortName?: string;
  at?: number;
}

export const aiStore = reactive({
  mode: 'claude-code' as 'claude-code' | 'custom',
  selectedModel: '',
  selectedShortName: '',
  models: [] as AiModelItem[],
  healthByModel: {} as Record<string, AiModelHealth>,
  custom: {
    protocol: 'anthropic' as 'anthropic' | 'openai',
    baseUrl: '',
    hasApiKey: false,
    apiKeyMasked: '',
    authField: 'ANTHROPIC_AUTH_TOKEN',
    models: [] as string[],
    selectedModel: '',
  },
  generatingMsg: false,
  resolvingByWs: {} as Record<string, { running: boolean; starting?: boolean; startedAt: number; total: number; done: number; currentFile: string; shortName?: string }>,
  reportByWs: {} as Record<string, AiResolveReport>,
});

let aiResolvePollTimer: number | null = null;
let aiPollInFlight = false;

function stopAiPollTimerIfIdle(): void {
  if (!Object.keys(aiStore.resolvingByWs).length && aiResolvePollTimer !== null) {
    window.clearInterval(aiResolvePollTimer);
    aiResolvePollTimer = null;
  }
}

export function getShortModelName(modelId = aiStore.selectedModel): string {
  const found = aiStore.models.find((m) => m.id === modelId);
  if (found) return found.shortLabel || found.label || modelId;
  return String(modelId || '').replace(/^[^/\s]+--/, '').replace(/\[1m\]$/, '').trim() || '未配置';
}

export async function loadAiModels(autoTest = true): Promise<void> {
  try {
    const res = await apiGet<any>('/api/ai/models');
    if (!res.ok) return;
    aiStore.mode = res.mode === 'custom' ? 'custom' : 'claude-code';
    aiStore.selectedModel = res.selectedModel || res.models?.[0]?.id || '';
    aiStore.selectedShortName = res.selectedShortName || getShortModelName(aiStore.selectedModel);
    aiStore.models = Array.isArray(res.models) ? res.models : [];
    if (autoTest && aiStore.selectedModel && !aiStore.healthByModel[aiStore.selectedModel]) {
      testSelectedAiModel(true);
    }
  } catch {}
}

export async function loadAiConfig(): Promise<void> {
  try {
    const res = await apiGet<any>('/api/ai/config');
    if (!res.ok) return;
    aiStore.mode = res.mode === 'custom' ? 'custom' : 'claude-code';
    if (res.custom) {
      aiStore.custom = {
        protocol: res.custom.protocol === 'openai' ? 'openai' : 'anthropic',
        baseUrl: res.custom.baseUrl || '',
        hasApiKey: Boolean(res.custom.hasApiKey),
        apiKeyMasked: res.custom.apiKeyMasked || '',
        authField: res.custom.authField || 'ANTHROPIC_AUTH_TOKEN',
        models: Array.isArray(res.custom.models) ? res.custom.models : [],
        selectedModel: res.custom.selectedModel || '',
      };
    }
  } catch {}
}

export async function selectAiModel(model: string): Promise<void> {
  const next = String(model || '').trim();
  if (!next) return;
  aiStore.selectedModel = next;
  aiStore.selectedShortName = getShortModelName(next);
  try {
    const res = await apiPost('/api/ai/model', { model: next });
    if (res.ok) {
      aiStore.selectedModel = res.selectedModel || next;
      aiStore.selectedShortName = res.selectedShortName || getShortModelName(aiStore.selectedModel);
      if (Array.isArray(res.models)) aiStore.models = res.models;
      showToast(`已切换 AI 模型：${aiStore.selectedShortName}`, 'ok');
    } else {
      showToast(res.error || '切换模型失败', 'err');
    }
  } catch (err: any) {
    showToast(err?.message || '切换模型失败', 'err');
  }
}

export async function testSelectedAiModel(silent = false): Promise<void> {
  const model = aiStore.selectedModel;
  if (!model) {
    if (!silent) showToast('未检测到可用模型配置', 'err');
    return;
  }
  aiStore.healthByModel[model] = { testing: true };
  try {
    const res = await apiPost('/api/ai/test', {
      workspace: repoStore.repo?.repoRoot || repoStore.activeWorkspace,
      model,
    });
    aiStore.healthByModel[model] = {
      testing: false,
      ok: Boolean(res.ok),
      latencyMs: Number(res.latencyMs || 0),
      error: res.error || '',
    };
    if (!silent) {
      if (res.ok) {
        showToast(`模型 ${getShortModelName(model)} 可用（耗时 ${res.latencyMs || 0}ms）`, 'ok');
      } else {
        showToast(`模型 ${getShortModelName(model)} 不可用：${res.error || '无响应'}`, 'err', 4000);
      }
    }
  } catch (err: any) {
    aiStore.healthByModel[model] = { testing: false, ok: false, error: err?.message || '测试失败' };
    if (!silent) showToast(err?.message || '测试模型失败', 'err');
  }
}

export async function startAiResolveConflicts(files?: string[]): Promise<void> {
  const ws = repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  if (!ws) return;
  const key = normalizeWsPath(ws);
  // 防重复点击
  if (aiStore.resolvingByWs[key]?.running) return;

  const knownConflicts = repoStore.repo?.changes?.conflictFiles || [];
  const optimisticTotal = files?.length || knownConflicts.length || 1;
  const optimisticFirst = files?.[0] || knownConflicts[0]?.file || '';
  const optimisticStart = Date.now();
  // 0ms 乐观进入运行态：点击瞬间即给清晰视觉反馈，避免等待网络往返带来卡顿感
  aiStore.resolvingByWs[key] = {
    running: true,
    starting: true,
    startedAt: optimisticStart,
    total: optimisticTotal,
    done: 0,
    currentFile: optimisticFirst,
    shortName: getShortModelName(),
  };

  try {
    const payload: Record<string, any> = {
      workspace: ws,
      model: aiStore.selectedModel || undefined,
    };
    if (files?.length === 1) {
      payload.file = files[0];
    } else if (files && files.length > 1) {
      payload.files = files;
    }
    const res = await apiPost('/api/ai-resolve-conflicts', payload);
    // 若用户已在启动期间点击「停止等待」，直接尊重取消意图
    if (!aiStore.resolvingByWs[key]?.running) {
      if (res.ok && !res.alreadyRunning) {
        apiPost('/api/ai-resolve-cancel', { workspace: ws }).catch(() => {});
      }
      return;
    }
    if (!res.ok) {
      delete aiStore.resolvingByWs[key];
      stopAiPollTimerIfIdle();
      if (res.noCli && window.sidecar?.agent?.sendMessage) {
        const list = (repoStore.repo?.changes?.conflictFiles || []).map((f) => `- ${f.file}`).join('\n');
        window.sidecar.agent.sendMessage(`请帮我解决当前仓库（${ws}）中的 Git 合并冲突：\n${list}`, { workspace: ws });
        showToast('未检测到可用 AI CLI，已将冲突文件发送至对话助手', 'info');
        return;
      }
      showToast(res.error || '启动 AI 解冲突失败', 'err', 4500);
      return;
    }
    const job = res.job;
    aiStore.resolvingByWs[key] = {
      running: true,
      starting: false,
      startedAt: Number(job?.startedAt || optimisticStart),
      total: Number(job?.totalFiles || optimisticTotal),
      done: Number(job?.doneFiles || 0),
      currentFile: String(job?.currentFile || optimisticFirst),
      shortName: job?.shortName || getShortModelName(),
    };
    if (res.alreadyRunning) {
      showToast('AI 解冲突任务已在运行中，正在跟踪进度…', 'info');
    }
    if (aiResolvePollTimer === null) {
      aiResolvePollTimer = window.setInterval(pollAiResolveStatus, 900);
    }
  } catch (err: any) {
    delete aiStore.resolvingByWs[key];
    stopAiPollTimerIfIdle();
    showToast(err?.message || 'AI 解冲突启动失败', 'err');
  }
}

export async function pollAiResolveStatus(): Promise<void> {
  if (aiPollInFlight) return;
  const ws = repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  if (!ws) return;
  const key = normalizeWsPath(ws);
  if (aiStore.resolvingByWs[key]?.starting) return;
  aiPollInFlight = true;
  try {
    const res = await apiGet<any>(`/api/ai-resolve-status?workspace=${encodeURIComponent(ws)}`);
    if (!res.ok || !res.job) {
      delete aiStore.resolvingByWs[key];
      stopAiPollTimerIfIdle();
      return;
    }
    const job = res.job;
    if (job && job.status === 'running') {
      const startedAt = aiStore.resolvingByWs[key]?.startedAt || Number(job.startedAt || Date.now());
      if (Date.now() - startedAt > 5 * 60 * 1000) {
        delete aiStore.resolvingByWs[key];
        stopAiPollTimerIfIdle();
        showToast('AI 解冲突轮询超时（超过 5 分钟）', 'warn', 4500);
        return;
      }
      aiStore.resolvingByWs[key] = {
        running: true,
        starting: false,
        startedAt,
        total: job.totalFiles || 0,
        done: job.doneFiles || 0,
        currentFile: job.currentFile || '',
        shortName: job.shortName || getShortModelName(job.model),
      };
      return;
    }
    // job 为 done / error / cancelled / null：收尾
    const prev = aiStore.resolvingByWs[key];
    delete aiStore.resolvingByWs[key];
    stopAiPollTimerIfIdle();
    if (!prev) return;
    if (job && job.status === 'error') {
      if (job.model) {
        aiStore.healthByModel[job.model] = { testing: false, ok: false, error: job.error || '解决失败' };
      }
      showToast(`模型 ${job.shortName || ''} 解决失败：${job.error || '未知错误'}（可切换模型重试）`, 'err', 4500);
    } else if (job && job.status === 'done') {
      if (Array.isArray(job.details) && job.details.length) {
        aiStore.reportByWs[key] = {
          resolvedFiles: job.details,
          model: job.model || aiStore.selectedModel,
          shortName: job.shortName || getShortModelName(job.model || aiStore.selectedModel),
          at: Number(job.finishedAt || Date.now()),
        };
      }
      if (job.model) {
        aiStore.healthByModel[job.model] = {
          testing: false,
          ok: true,
          latencyMs: Math.max(1, Number(job.finishedAt || Date.now()) - Number(job.startedAt || Date.now())),
        };
      }
      showToast(`AI 解冲突完成（成功 ${Array.isArray(job.resolvedFiles) ? job.resolvedFiles.length : job.doneFiles || 0} 个文件）`, 'ok');
    }
    await loadState(false, true);
  } catch {
  } finally {
    aiPollInFlight = false;
  }
}

export async function cancelAiResolve(): Promise<void> {
  const ws = repoStore.repo?.repoRoot || repoStore.activeWorkspace;
  if (!ws) return;
  delete aiStore.resolvingByWs[normalizeWsPath(ws)];
  stopAiPollTimerIfIdle();
  showToast('已停止 AI 解决冲突，可切换模型后重试', 'info');
  await apiPost('/api/ai-resolve-cancel', { workspace: ws }).catch(() => {});
}
