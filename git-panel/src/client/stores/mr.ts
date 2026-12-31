import { reactive } from 'vue';
import type { BgJenkinsBuild, BgJenkinsState, ConflictFinishEvent } from '@shared/types';
import { apiGet, apiPost } from '@/api/client';
import { repoStore, loadState, openWorktreeSession } from '@/stores/repo';
import { showToast } from '@/stores/toast';
import { isWinPlatform, normalizeWsPath, samePath } from '@/utils/path';

export type MrStepStatus = 'pending' | 'active' | 'done' | 'error' | 'warn';

export interface JenkinsStepItem {
  env: string;
  jobId?: string;
  state: BgJenkinsState;
  detail: string;
  active: boolean;
  queueId?: string;
  buildNumber?: string;
  url?: string;
}

export interface ParsedMrStep {
  key: string;
  env?: string;
  text: string;
  status: MrStepStatus;
  url?: string;
  iid?: string;
  subText?: string;
  jenkinsItems?: JenkinsStepItem[];
}

export interface ParsedMrGroup {
  repoName: string;
  steps: ParsedMrStep[];
}

export interface MrLinkCapsule {
  env: string;
  rawEnv?: string;
  isSub?: boolean;
  showScope?: boolean;
  url: string;
  iid?: string;
  status: 'ok' | 'err' | 'warn' | 'default';
  jenkinsState?: BgJenkinsState;
  jenkinsDetail?: string;
  jenkinsQueueId?: string;
  jenkinsBuildNumber?: string;
  jenkinsJobId?: string;
  jenkinsUrl?: string;
}

export interface MrSummaryCard {
  type: 'ok' | 'err' | 'warn' | 'info';
  text: string;
  url?: string;
  isSub?: boolean;
  showScope?: boolean;
}

export const MR_ENV_OPTIONS = ['uat', 'test', 'demo', 'stage', 'pre_prod'] as const;

const MR_COPY_ICON_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"/></svg>';

export const mrStore = reactive({
  selectedTargets: ['uat'] as string[],
  autoMerge: true,
  toMaster: false,
  jenkins: false,
  pkg: 'root' as 'root' | 'mods' | 'all',
  title: '',

  running: false,
  activeJobId: '',
  sourceBranch: '',
  rawOutput: '',
  progressHint: '',
  links: [] as MrLinkCapsule[],
  groups: [] as ParsedMrGroup[],
  summaries: [] as MrSummaryCard[],
  conflictEnvs: [] as string[],
  subConflictEnvs: [] as string[],
  dismissedSubConflictEnvs: [] as string[],
  resolvedEnvs: [] as string[],
  conflictFinishing: {} as Record<string, ConflictFinishEvent>,
  mergedBanner: '',
  waitingPrompt: '',
  waitingConflictChoice: false,
  waitingJenkinsChoice: false,
  jenkinsChoices: [] as Array<{ index: string; env: string }>,
  selectedJenkinsIndexes: [] as string[],
  stoppingJenkinsEnvs: [] as string[],
  bgJenkinsBuilds: [] as BgJenkinsBuild[],
  lastMrJobId: '',
  promptInput: '',
  showRawLog: false,
  lastStatusCheckAt: 0,
});

let mrPollTimer: number | null = null;
let bgJenkinsPollTimer: number | null = null;
// 终止请求发出后 loading 最长保持时间：构建离开 active 后由 syncBgJenkinsBuilds 提前清除，超时兜底
const STOP_PENDING_TIMEOUT_MS = 20000;
let promptCurrentSig = '';
let promptSuppressedSig = '';
// 合并完成 toast 只弹一次（在合并终态出现时即时弹出，不等 Jenkins 监控结束）
let mergeDoneToastShown = false;
const notifiedBgBuildStates = new Map<string, string>();

function clearMrPoll(): void {
  if (mrPollTimer !== null) {
    window.clearInterval(mrPollTimer);
    mrPollTimer = null;
  }
}

function clearBgJenkinsPoll(): void {
  if (bgJenkinsPollTimer !== null) {
    window.clearInterval(bgJenkinsPollTimer);
    bgJenkinsPollTimer = null;
  }
}

export function resetMrResult(resetForm = false): void {
  clearMrPoll();
  promptCurrentSig = '';
  promptSuppressedSig = '';
  mergeDoneToastShown = false;
  mrStore.running = false;
  mrStore.activeJobId = '';
  mrStore.rawOutput = '';
  mrStore.progressHint = '';
  mrStore.links = [];
  mrStore.groups = [];
  mrStore.summaries = [];
  mrStore.conflictEnvs = [];
  mrStore.subConflictEnvs = [];
  mrStore.dismissedSubConflictEnvs = [];
  mrStore.resolvedEnvs = [];
  mrStore.mergedBanner = '';
  mrStore.waitingPrompt = '';
  mrStore.waitingConflictChoice = false;
  mrStore.waitingJenkinsChoice = false;
  mrStore.jenkinsChoices = [];
  mrStore.selectedJenkinsIndexes = [];
  mrStore.promptInput = '';
  mrStore.showRawLog = false;
  if (resetForm) {
    mrStore.selectedTargets = ['uat'];
    mrStore.autoMerge = true;
    mrStore.toMaster = false;
    mrStore.jenkins = false;
    mrStore.pkg = 'root';
    mrStore.title = '';
  }
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegExpStr(str: string): string {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeMrLogText(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

function normalizeMrUrl(raw: string): string {
  return normalizeMrLogText(raw)
    .trim()
    .replace(/[.,;:!?'"\)\]}。，；：！？、]+$/g, '')
    .replace(/\/+$/, '');
}

function extractMrIid(url: string): string {
  const m = String(url || '').match(/\/merge_requests\/(\d+)(?:[/?#]|$)/i);
  return m ? m[1] : '';
}

export function renderMrPillText(text: string): string {
  return escapeHtml(text).replace(/\[([^\]]+)\]/g, '<span class="mr-env-pill">$1</span>');
}

export function renderMrInlineTokens(text: string): string {
  const urlRe = /(https?:\/\/[^\s<>"'）)]+)/g;
  const parts = String(text || '').split(urlRe);
  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      const safeUrl = escapeHtml(part);
      return `<a class="mr-log-url" href="${safeUrl}" data-external-url="${safeUrl}" target="_blank" rel="noopener">${safeUrl}</a><button type="button" class="mr-copy-btn mr-copy-btn-inline" data-copy-url="${safeUrl}" data-copy-label="合并链接" data-tip="复制合并链接" title="一键复制合并链接" aria-label="复制合并链接">${MR_COPY_ICON_SVG}</button>`;
    }
    return escapeHtml(part)
      .replace(/\[([^\]]+)\]/g, '<span class="mr-env-pill">$1</span>')
      .replace(/(^|\s)(标题：|MR 地址：)/g, '$1<span class="mr-meta-label">$2</span>');
  }).join('');
}

export function formatMrLogHtml(raw: string): string {
  const lines = normalizeMrLogText(raw).split('\n');
  let skipNextMasterMergeResp = false;
  return lines.map((line) => {
    let trimmed = line.trim();
    if (!trimmed) return '';
    if (skipNextMasterMergeResp) {
      skipNextMasterMergeResp = false;
      if (/^GitLab 响应:/.test(trimmed)) return '';
    }
    if (/^[=\-─]{6,}$/.test(trimmed)) {
      return '<div class="mr-log-divider"></div>';
    }
    if (/\[master\]\s*MR 已成功创建，但未能自动合并/.test(trimmed)) {
      trimmed = '✅ [master] MR 已成功创建（受保护分支需审批合并）';
      skipNextMasterMergeResp = true;
    } else if (/\[master\]\s*MR 已存在（待审批\/手动合并）/.test(trimmed)) {
      trimmed = '✅ [master] MR 已存在（受保护分支需审批合并）';
    }
    const html = renderMrInlineTokens(trimmed);
    let cls = 'mr-line';
    if (/^👉|开始处理仓库|正在启动 MR 流程/.test(trimmed)) cls = 'mr-line mr-line-step';
    else if (/====|全仓库执行结果汇总/.test(trimmed)) cls = 'mr-line mr-line-head';
    else if (/✅|🎉|成功创建|已成功自动合并|已成功关闭/.test(trimmed)) cls = 'mr-line mr-line-ok';
    else if (/❌|存在合并冲突|存在代码冲突|失败/.test(trimmed)) cls = 'mr-line mr-line-err';
    else if (/\[重试\s*\d+\/\d+\]|等待 GitLab/.test(trimmed)) cls = 'mr-line mr-line-retry';
    else if (/⚠️|⏳|重试/.test(trimmed)) cls = 'mr-line mr-line-warn';
    else if (/^(🏷|🔗)?\s*(标题：|MR 地址：)/.test(trimmed)) cls = 'mr-line mr-line-meta';
    else if (/📌|🔗|📝|🚀/.test(trimmed)) cls = 'mr-line mr-line-info';
    return `<div class="${cls}">${html}</div>`;
  }).filter(Boolean).join('');
}

function extractClosedConflictEnvs(rawOutput: string): Set<string> {
  const text = normalizeMrLogText(rawOutput);
  const envs = new Set<string>();
  const re = /正在关闭\s+(?:\[([^\]]+)\]\s*)?\[([a-zA-Z0-9._-]+)\]\s*MR\s*\([^)]*\)[^\n]*已成功关闭/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const pkg = (m[1] || '').trim();
    const env = (m[2] || '').trim();
    if (env) {
      envs.add(env);
      if (pkg) envs.add(`${pkg}:${env}`);
    }
  }
  return envs;
}

interface JenkinsEnvState {
  state: BgJenkinsState;
  detail: string;
  queueId?: string;
  buildNumber?: string;
  url?: string;
  jobId?: string;
  active?: boolean;
}

function extractJenkinsEnvStates(rawOutput: string, serverBuilds: BgJenkinsBuild[] = []): Map<string, JenkinsEnvState> {
  const text = normalizeMrLogText(rawOutput);
  const states = new Map<string, JenkinsEnvState>();
  const triggerStartRe = /正在触发\s*\[([^\]]+)\](?:\s*\([^)]*\))?\s*构建\.\.\./g;
  let m: RegExpExecArray | null;
  while ((m = triggerStartRe.exec(text)) !== null) {
    const env = (m[1] || '').trim();
    if (env && !states.has(env)) {
      states.set(env, { state: 'queued', detail: '正在触发构建…' });
    }
  }
  const queuedRe = /正在触发\s*\[([^\]]+)\](?:\s*\([^)]*\))?\s*构建\.\.\.\s*✅\s*已进入构建队列(?:\s*\(#(\d+)\))?[^\n]*/g;
  while ((m = queuedRe.exec(text)) !== null) {
    const env = (m[1] || '').trim();
    const queueId = (m[2] || '').trim() || undefined;
    if (env) states.set(env, { state: 'queued', detail: queueId ? `已进入构建队列 (#${queueId})` : '已进入构建队列', queueId });
  }
  const triggerErrRe = /正在触发\s*\[([^\]]+)\](?:\s*\([^)]*\))?\s*构建\.\.\.\s*❌\s*触发失败([^\n]*)/g;
  while ((m = triggerErrRe.exec(text)) !== null) {
    const env = (m[1] || '').trim();
    if (env) states.set(env, { state: 'error', detail: `触发失败${(m[2] || '').trim()}` });
  }
  const statusRe = /\[([^\]\n:]+):\s*(排队中|正在构建|构建成功|构建失败|排队已取消|触发失败)([^\]\n]*)\]/g;
  while ((m = statusRe.exec(text)) !== null) {
    const env = (m[1] || '').trim();
    const kw = (m[2] || '').trim();
    const tail = (m[3] || '').trim();
    if (!env) continue;
    let state: JenkinsEnvState['state'] = 'building';
    let detail = `${kw}${tail ? ` ${tail}` : ''}`;
    if (kw === '排队中') {
      state = 'queued';
    } else if (kw === '正在构建') {
      state = 'building';
    } else if (kw === '构建成功') {
      state = 'success';
    } else if (kw === '排队已取消') {
      state = 'aborted';
      detail = '排队已取消';
    } else if (kw === '构建失败' && /\bABORTED\b/i.test(tail)) {
      state = 'aborted';
      const cleanTail = tail.replace(/ABORTED\s*,?\s*/i, '').trim();
      detail = `构建已终止${cleanTail ? ` ${cleanTail}` : ''}`;
    } else {
      state = 'error';
    }
    const prev = states.get(env);
    const numMatch = tail.match(/#(\d+)/);
    const buildNumber = numMatch ? numMatch[1] : prev?.buildNumber;
    states.set(env, {
      state,
      detail,
      queueId: prev?.queueId,
      buildNumber,
    });
  }
  // 服务端解析的结构化 Jenkins 状态优先级更高（自带 url、timeout、active 与 jobId）
  for (const b of serverBuilds) {
    if (!b?.env) continue;
    states.set(b.env, {
      state: b.state,
      detail: b.detail,
      queueId: b.queueId,
      buildNumber: b.buildNumber,
      url: b.url,
      jobId: b.jobId,
      active: b.active,
    });
  }
  return states;
}

function extractMrSummary(rawOutput: string, forceShowScope = false): MrSummaryCard[] {
  const text = normalizeMrLogText(rawOutput);
  const closedEnvs = [...extractClosedConflictEnvs(text)].filter((e) => !e.includes(':'));
  const closedSet = new Set(closedEnvs);
  const idx = text.search(/全仓库执行结果汇总|执行结果汇总/);
  const scope = idx >= 0 ? text.slice(idx) : '';
  const lines = scope.split('\n').map((l) => l.trim()).filter(Boolean);
  const items: MrSummaryCard[] = [];
  let curIsSub: boolean | undefined;
  let pkgHeaderCount = 0;
  for (const line of lines) {
    if (/^[=\-─]{6,}$/.test(line) || /全仓库执行结果汇总|执行结果汇总/.test(line)) continue;
    if (/^(📦|🎉|✅|❌|⚠️|⚡|🔗|👑)/.test(line)) {
      const pkgHdr = line.match(/^📦\s*【([^】]+)】/);
      if (pkgHdr) {
        pkgHeaderCount += 1;
        curIsSub = /子包|mods/i.test(pkgHdr[1]);
        continue;
      }
      if (closedSet.size && /^⚠️\s*检测到存在代码冲突的合并请求/.test(line)) {
        items.push({ type: 'warn', text: `⚠️ 合并已关闭：已关闭冲突 MR（${closedEnvs.join(', ')}）`, isSub: curIsSub });
        continue;
      }
      if (closedSet.size && /^❌\s*存在代码冲突需先解决/.test(line)) {
        continue;
      }
      // Jenkins 页面链接已在上方构建卡片里提供跳转，汇总区不再重复展示
      if (/^🔗\s*Jenkins\s*页面/.test(line)) {
        continue;
      }
      let type: MrSummaryCard['type'] = 'info';
      let displayText = line;
      if (/^👑/.test(line)) {
        if (/冲突|失败/.test(line)) type = 'err';
        else if (/阻断|跳过/.test(line)) type = 'warn';
        else {
          type = 'ok';
          displayText = displayText.replace(/MR 已创建\/已存在（待审批\/手动合并）/, 'MR 已成功创建（受保护分支需审批）');
        }
      } else if (/^(🎉|✅)/.test(line)) type = 'ok';
      else if (/^❌/.test(line)) type = 'err';
      else if (/^(⚠️|⚡)/.test(line)) type = 'warn';
      const pureLink = displayText.match(/^🔗\s*(https?:\/\/[^\s<>"'）)]+)$/);
      items.push({ type, text: displayText, url: pureLink ? pureLink[1] : undefined, isSub: curIsSub });
    }
  }
  const showScope = forceShowScope || pkgHeaderCount > 1;
  if (showScope) {
    for (const it of items) {
      if (typeof it.isSub === 'boolean') it.showScope = true;
    }
  }
  return items;
}

function parseMrOutputToView(raw: string, running: boolean, serverUrls: string[] = [], serverJenkinsBuilds: BgJenkinsBuild[] = []): void {
  const text = normalizeMrLogText(raw);
  const closedConflictEnvs = extractClosedConflictEnvs(text);
  const { autoMerge, toMaster, jenkins, selectedTargets } = mrStore;

  const summaryPos = text.search(/全仓库执行结果汇总|执行结果汇总/);
  const mainText = summaryPos >= 0 ? text.slice(0, summaryPos) : text;
  const repoRe = /开始处理仓库:\s*([^\n]+)/g;
  const repoMatches = [...mainText.matchAll(repoRe)];
  const sections = repoMatches.length
    ? repoMatches.map((m, idx) => {
        const start = m.index ?? 0;
        const end = idx + 1 < repoMatches.length ? (repoMatches[idx + 1].index ?? mainText.length) : mainText.length;
        return { repoName: m[1].trim(), body: mainText.slice(start, end) };
      })
    : [{ repoName: '', body: mainText }];

  const envList = [...selectedTargets];
  if ((toMaster || /正在核查终局联动:[^\n]*\[master\]|正在创建 MR:[^\n]*➔\s*\[master\]|\[pre_prod\]\s*➔\s*\[master\]/.test(mainText)) && !envList.includes('master')) {
    envList.push('master');
  }

  const groups: ParsedMrGroup[] = [];
  const urlMeta = new Map<string, { env: string; status: MrStepStatus; iid: string; isSub: boolean }>();
  const iidMeta = new Map<string, { env: string; status: MrStepStatus; iid: string; isSub: boolean; url: string }>();
  const mainConflictSet = new Set<string>();
  const subConflictSet = new Set<string>();

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx];
    const b = sec.body;
    const isSubSec = /子包|mods/i.test(sec.repoName) || (!sec.repoName && mrStore.pkg === 'mods');
    const steps: ParsedMrStep[] = [];

    const hasPushStarted = /正在同步远端并推送|正在推送/.test(b);
    const hasAfterPush = /开始向\s+\d+\s+个目标分支处理 MR|正在创建 MR:|已包含源分支全部代码|目标分支\s*\[/.test(b);
    const pushWarn = /推送分支失败/.test(b);
    let pushStatus: MrStepStatus = 'pending';
    let pushLabel = '同步并推送源分支到远端';
    if (pushWarn) {
      pushStatus = 'warn';
      pushLabel = '推送源分支存在警告（请查看日志）';
    } else if (hasAfterPush || (!running && hasPushStarted)) {
      pushStatus = 'done';
      pushLabel = '同步并推送源分支到远端';
    } else if (hasPushStarted || running) {
      pushStatus = 'active';
      pushLabel = '正在同步并推送源分支到远端';
    }
    steps.push({ key: `${sIdx}:push`, status: pushStatus, text: pushLabel });

    for (const env of envList) {
      const isMaster = env === 'master';
      const eEsc = escapeRegExpStr(env);
      let envChunk = '';
      if (isMaster) {
        const mTrigger = b.match(/(?:正在核查终局联动:[^\n]*\[master\]|已跳过\s*\[pre_prod\]\s*➔\s*\[master\]|已自动阻断\s*\[pre_prod\]\s*➔\s*\[master\]|\[master\]\s*主干已包含|正在创建 MR:[^\n]*\[master\])/);
        if (mTrigger && mTrigger.index !== undefined) {
          const rest = b.slice(mTrigger.index);
          const afterHeaderSep = rest.match(/^[^\n]*\n[=\-]{6,}[^\n]*\n/);
          const searchOffset = afterHeaderSep ? afterHeaderSep[0].length : 0;
          const nextSepRel = rest.slice(searchOffset).search(/\n={6,}/);
          envChunk = nextSepRel > 0 ? rest.slice(0, searchOffset + nextSepRel) : rest;
        }
      } else {
        const envStartRe = new RegExp(`(?:正在创建 MR:[^\\n]*\\[${eEsc}\\]|目标分支\\s*\\[${eEsc}\\]|跳过:\\s*目标分支\\s*\\[${eEsc}\\]|安全阻断:[\\s\\S]{0,120}\\[${eEsc}\\])`);
        const mStart = b.match(envStartRe);
        if (mStart && mStart.index !== undefined) {
          const rest = b.slice(mStart.index);
          const nextSep = rest.search(/\n-{6,}|\n={6,}/);
          envChunk = nextSep > 0 ? rest.slice(0, nextSep) : rest;
        }
      }

      const urlMatch = envChunk.match(/https?:\/\/[^\s<>"'）)]+\/merge_requests\/(\d+)/) || envChunk.match(/https?:\/\/[^\s<>"'）)]+/);
      const mrUrl = urlMatch ? urlMatch[0] : '';
      const mrIid = urlMatch && urlMatch[1] ? `MR !${urlMatch[1]}` : (mrUrl ? '查看 MR' : '');

      let status: MrStepStatus = 'pending';
      let label = `向 [${env}] 创建${autoMerge ? '并自动合并 ' : ''}MR`;
      let sub = '';

      const isClosedConflict = sec.repoName
        ? (closedConflictEnvs.has(`${sec.repoName}:${env}`) || closedConflictEnvs.has(env))
        : closedConflictEnvs.has(env);

      if (!envChunk) {
        if (!running && /❌|失败/.test(b)) {
          status = 'pending';
        }
      } else if (isMaster) {
        if (/主干已包含|已包含源分支全部代码/.test(envChunk)) {
          status = 'done';
          label = '[master] 主干已包含最新代码，自动跳过';
        } else if (/已跳过\s*\[pre_prod\]\s*➔\s*\[master\]/.test(envChunk)) {
          status = 'warn';
          label = '[master] 因 pre_prod 未完成，已跳过';
        } else if (/安全阻断|已自动阻断\s*\[pre_prod\]\s*➔\s*\[master\]/.test(envChunk)) {
          status = 'warn';
          label = '[master] 前置未就绪，已安全阻断';
        } else if (/存在合并冲突|存在代码冲突/.test(envChunk)) {
          if (isClosedConflict) {
            status = 'warn';
            label = '[master] 合并已关闭（冲突 MR 已关闭）';
          } else {
            status = 'error';
            label = '[master] 存在合并冲突，需先解决冲突';
          }
        } else if (/创建[^\n]*MR 失败|创建 MR 失败/.test(envChunk)) {
          status = 'error';
          label = '向 [master] 创建 MR 失败';
        } else if (/已成功自动合并/.test(envChunk)) {
          status = 'done';
          label = '已创建并自动合并到 [master]';
        } else if (/已存在未关闭的合并请求|MR 已存在/.test(envChunk)) {
          status = 'done';
          label = '[master] MR 已存在（待审批）';
        } else if (mrUrl || /成功创建\s*\[pre_prod\]\s*➔\s*\[master\]\s*的 MR|成功创建向\s*\[master\]\s*的 MR|\[master\]\s*MR 已成功创建/.test(envChunk)) {
          status = 'done';
          label = '[master] MR 已成功创建';
        } else if (running) {
          status = 'active';
          label = `正在向 [master] 创建${autoMerge ? '并合并 ' : ''}MR`;
        } else {
          status = 'warn';
          label = '[master] 流程未完成';
        }
      } else if (/已包含源分支全部代码|目标分支\s*\[[^\]]+\]\s*与源分支相同/.test(envChunk)) {
        status = 'done';
        label = `[${env}] 已包含最新代码，自动跳过`;
      } else if (/安全阻断/.test(envChunk)) {
        status = 'warn';
        label = `[${env}] 前置未就绪，已安全阻断`;
      } else if (/已成功自动合并/.test(envChunk)) {
        status = 'done';
        label = `已创建并自动合并到 [${env}]`;
      } else if (/存在合并冲突|存在代码冲突/.test(envChunk)) {
        if (isClosedConflict) {
          status = 'warn';
          label = `[${env}] 合并已关闭（冲突 MR 已关闭）`;
        } else {
          status = 'error';
          label = `[${env}] 存在合并冲突，需先解决冲突`;
          if (isSubSec) subConflictSet.add(env);
          else mainConflictSet.add(env);
        }
      } else if (/创建 MR 失败/.test(envChunk)) {
        status = 'error';
        label = `向 [${env}] 创建 MR 失败`;
      } else if (/未能自动合并/.test(envChunk)) {
        status = 'warn';
        label = `[${env}] 已创建 MR，未能自动合并`;
      } else if (/成功创建向\s*\[[^\]]+\]\s*的 MR|已存在未关闭的合并请求/.test(envChunk) && (!autoMerge || !running)) {
        status = autoMerge ? 'warn' : 'done';
        label = autoMerge ? `[${env}] 已创建 MR（未自动合并）` : `已创建向 [${env}] 的 MR`;
      } else if (running) {
        status = 'active';
        label = `正在向 [${env}] 创建${autoMerge ? '并合并 ' : ''}MR`;
        const retryMatches = [...envChunk.matchAll(/\[重试\s*(\d+\/\d+)\]/g)];
        if (retryMatches.length) {
          sub = `等待就绪 · 重试 ${retryMatches[retryMatches.length - 1][1]}`;
        } else if (/等待 GitLab|尝试直接自动合并/.test(envChunk)) {
          sub = '等待 GitLab 就绪…';
        }
      } else {
        status = 'warn';
        label = `[${env}] 流程未完成`;
      }

      if (mrUrl) {
        const normUrl = normalizeMrUrl(mrUrl);
        const metaEntry = { env, status, iid: mrIid, isSub: isSubSec };
        urlMeta.set(normUrl, metaEntry);
        const iidNum = extractMrIid(normUrl);
        if (iidNum) iidMeta.set(iidNum, { ...metaEntry, url: normUrl });
      }
      steps.push({
        key: `${sIdx}:env:${env}`,
        env,
        status,
        text: label,
        subText: sub || undefined,
        url: mrUrl || undefined,
        iid: mrIid || undefined,
      });
    }

    groups.push({ repoName: sec.repoName, steps });
  }

  const jenkinsStates = extractJenkinsEnvStates(text, serverJenkinsBuilds);
  if ((jenkins || /Jenkins/.test(text) || serverJenkinsBuilds.length > 0) && groups.length) {
    const jEntries = [...jenkinsStates.entries()];
    const jValues = jEntries.map(([, v]) => v);
    const hasActiveJenkins = jValues.some((s) => (typeof s.active === 'boolean' ? s.active : running) && (s.state === 'queued' || s.state === 'building'));
    const hasErrorJenkins = jValues.some((s) => s.state === 'error');
    const hasTimeoutJenkins = jValues.some((s) => s.state === 'timeout');
    const hasAbortedJenkins = jValues.some((s) => s.state === 'aborted');
    const allAbortedJenkins = jValues.length > 0 && jValues.every((s) => s.state === 'aborted');
    const allDoneJenkins = jValues.length > 0 && jValues.every((s) => s.state === 'success' || s.state === 'aborted' || s.state === 'error');
    const skippedJenkins = /已跳过终端实时监控|已跳过 Jenkins 构建|已跳过本次构建/.test(text);
    let jStatus: MrStepStatus = 'pending';
    let jLabel = '触发 Jenkins 构建';
    if (skippedJenkins && !hasActiveJenkins && !hasTimeoutJenkins) {
      jStatus = 'done';
      jLabel = /已跳过终端实时监控/.test(text) ? 'Jenkins 已跳过监控（后台继续构建）' : 'Jenkins 构建已跳过';
    } else if (hasActiveJenkins) {
      jStatus = 'active';
      jLabel = jValues.some((s) => s.state === 'building') ? 'Jenkins 后台构建中（可继续合并代码）' : 'Jenkins 构建排队中（可继续合并代码）';
    } else if (hasTimeoutJenkins) {
      jStatus = 'warn';
      jLabel = 'Jenkins 仍在后台构建，请前往页面查看进度';
    } else if (hasErrorJenkins) {
      jStatus = 'error';
      jLabel = 'Jenkins 构建失败';
    } else if (hasAbortedJenkins) {
      jStatus = 'warn';
      jLabel = allAbortedJenkins ? 'Jenkins 构建已终止' : 'Jenkins 构建已完成（部分已终止）';
    } else if (allDoneJenkins || /Jenkins[^\n]*(成功|完成|SUCCESS)/i.test(text)) {
      jStatus = 'done';
      jLabel = 'Jenkins 构建已完成';
    } else if (/Jenkins[^\n]*(失败|FAILURE)/i.test(text)) {
      jStatus = 'error';
      jLabel = 'Jenkins 构建失败';
    } else if (/Jenkins[^\n]*ABORTED/i.test(text)) {
      jStatus = 'warn';
      jLabel = 'Jenkins 构建已终止';
    } else if (/Jenkins 实时构建监控|请选择需要触发 Jenkins|请选择需要构建的环境|正在触发 Jenkins/.test(text) && running) {
      jStatus = 'active';
      jLabel = '正在执行 Jenkins 构建';
    }
    const jenkinsItems: JenkinsStepItem[] = jEntries.map(([env, info]) => ({
      env,
      jobId: info.jobId || mrStore.activeJobId || mrStore.lastMrJobId || undefined,
      state: info.state,
      detail: info.detail,
      active: Boolean((typeof info.active === 'boolean' ? info.active : running) && (info.state === 'queued' || info.state === 'building')),
      queueId: info.queueId,
      buildNumber: info.buildNumber,
      url: info.url,
    }));
    const jSub = jEntries.map(([env, info]) => `${env}: ${info.detail}`).join(' · ');
    groups[groups.length - 1].steps.push({
      key: 'jenkins',
      status: jStatus,
      text: jLabel,
      subText: jSub || undefined,
      jenkinsItems: jenkinsItems.length ? jenkinsItems : undefined,
    });
  }

  // 冲突环境列表（按主仓 vs 子包严格区分，互不干扰）
  let conflictEnvs: string[] = [...mainConflictSet].filter((env) => !closedConflictEnvs.has(env));
  const subConflictEnvs: string[] = [...subConflictSet].filter((env) => !closedConflictEnvs.has(env));
  if (!conflictEnvs.length && !subConflictEnvs.length && (/存在合并冲突|存在代码冲突|合并冲突|conflict/i.test(text) || mrStore.waitingConflictChoice)) {
    const found: string[] = [];
    for (const env of selectedTargets) {
      const eEsc = escapeRegExpStr(env);
      const re = new RegExp(`(${eEsc}[^\\n]*(冲突|conflict)|(冲突|conflict)[^\\n]*${eEsc})`, 'i');
      if (re.test(text)) found.push(env);
    }
    const list = (found.length ? found : [...selectedTargets]).filter((env) => !closedConflictEnvs.has(env));
    if (mrStore.pkg === 'mods') subConflictEnvs.push(...list);
    else conflictEnvs = list;
  }

  // 兜底：按分隔线切块，从 "正在创建 MR / 目标分支" 补齐未命中的 MR 环境映射（避免跨环境错配）
  for (const chunk of mainText.split(/\n[-=]{6,}/)) {
    const envMatch = chunk.match(/(?:正在创建 MR:[^\n]*➔\s*\[([a-zA-Z0-9._-]+)\]|目标分支\s*\[([a-zA-Z0-9._-]+)\])/);
    if (!envMatch || /已包含源分支全部代码|与源分支相同/.test(chunk)) continue;
    const fEnv = (envMatch[1] || envMatch[2] || '').trim();
    const fUrlMatch = chunk.match(/https?:\/\/[^\s"'<>）)]+\/merge_requests\/\d+/);
    if (!fEnv || !fUrlMatch) continue;
    const fUrl = normalizeMrUrl(fUrlMatch[0]);
    const fIid = extractMrIid(fUrl);
    if (!fIid || urlMeta.has(fUrl) || iidMeta.has(fIid)) continue;
    const entry = { env: fEnv, status: 'default' as MrStepStatus, iid: `MR !${fIid}`, isSub: mrStore.pkg === 'mods' };
    urlMeta.set(fUrl, entry);
    iidMeta.set(fIid, { ...entry, url: fUrl });
  }
  if (summaryPos >= 0) {
    const summaryText = text.slice(summaryPos);
    const sumRe = /^\s*[•\-*]\s*([a-zA-Z0-9._-]+)\s*[:：]\s*(https?:\/\/[^\s"'<>）)]+)/gm;
    let sm: RegExpExecArray | null;
    while ((sm = sumRe.exec(summaryText)) !== null) {
      const sEnv = (sm[1] || '').trim();
      const sUrl = normalizeMrUrl(sm[2] || '');
      const sIid = extractMrIid(sUrl);
      if (!sEnv || !sIid || urlMeta.has(sUrl) || iidMeta.has(sIid)) continue;
      const entry = { env: sEnv, status: 'default' as MrStepStatus, iid: `MR !${sIid}`, isSub: mrStore.pkg === 'mods' };
      urlMeta.set(sUrl, entry);
      iidMeta.set(sIid, { ...entry, url: sUrl });
    }
  }

  // 顶部 MR 链接胶囊：只保留真实 MR 链接，按 IID/归一化 URL 去重；过滤无环境归属的 Jenkins 链接（下方已有构建卡片）
  const showRepoTag = mrStore.pkg === 'all' || sections.length > 1;
  const seenLinkKeys = new Set<string>();
  const links: MrLinkCapsule[] = [];
  for (const rawUrl of serverUrls) {
    const u = normalizeMrUrl(rawUrl);
    if (!u) continue;
    const iidNum = extractMrIid(u);
    const meta = urlMeta.get(u) || (iidNum ? iidMeta.get(iidNum) : undefined);
    if (!meta && !iidNum) continue;
    const dedupKey = iidNum ? `iid:${iidNum}` : u;
    if (seenLinkKeys.has(dedupKey)) continue;
    seenLinkKeys.add(dedupKey);
    const targetUrl = (iidNum && iidMeta.get(iidNum)?.url) || u;
    const st: MrLinkCapsule['status'] = meta?.status === 'done'
      ? 'ok'
      : (meta?.status === 'error' ? 'err' : (meta?.status === 'warn' ? 'warn' : 'default'));
    const jInfo = meta?.env ? jenkinsStates.get(meta.env) : undefined;
    const isLiveJenkins = Boolean(jInfo && (jInfo.state === 'queued' || jInfo.state === 'building') && (typeof jInfo.active === 'boolean' ? jInfo.active : running));
    links.push({
      env: meta?.env || (iidNum ? `!${iidNum}` : 'MR'),
      rawEnv: meta?.env,
      isSub: meta?.isSub,
      showScope: Boolean(showRepoTag && meta?.env),
      url: targetUrl,
      iid: meta?.iid || (iidNum ? `MR !${iidNum}` : undefined),
      status: st,
      jenkinsState: jInfo && (isLiveJenkins || jInfo.state === 'success' || jInfo.state === 'aborted' || jInfo.state === 'error' || jInfo.state === 'timeout')
        ? jInfo.state
        : undefined,
      jenkinsDetail: jInfo?.detail,
      jenkinsQueueId: jInfo?.queueId,
      jenkinsBuildNumber: jInfo?.buildNumber,
      jenkinsJobId: jInfo?.jobId || mrStore.activeJobId || mrStore.lastMrJobId || undefined,
      jenkinsUrl: jInfo?.url,
    });
  }
  // 多仓库模式下按「主仓库全部在前 → 子包全部在后」排序，保留组内原有环境顺序
  if (showRepoTag) {
    links.sort((a, b) => Number(Boolean(a.isSub)) - Number(Boolean(b.isSub)));
  }

  // 进度提示：合并结果汇总一旦出现（终态已出），不再回退显示「开始向…」，避免 Jenkins 监控阶段卡在旧提示
  const batchMatch = text.match(/开始向\s+\d+\s+个目标分支处理 MR\.{0,3}/);
  const mergeSettled = /全仓库执行结果汇总|执行结果汇总|已包含全部变更无需重复合并|本次成功合并/.test(text);
  const progressHint = mergeSettled
    ? '✅ 代码合并已完成'
    : (batchMatch
      ? batchMatch[0]
      : (running ? `开始向 ${selectedTargets.length} 个目标分支处理 MR...` : ''));

  // 结果汇总
  let summaries = extractMrSummary(raw, showRepoTag);

  // 对已经本地解完冲突并合入的环境做响应式覆盖
  const resolvedSet = new Set(mrStore.resolvedEnvs);
  if (resolvedSet.size) {
    conflictEnvs = conflictEnvs.filter((env) => !resolvedSet.has(env));
    for (const cap of links) {
      if (!cap.isSub && resolvedSet.has(cap.rawEnv || cap.env)) cap.status = 'ok';
    }
    for (const g of groups) {
      for (const s of g.steps) {
        if (s.env && resolvedSet.has(s.env) && s.status !== 'done') {
          s.status = 'done';
          s.text = `[${s.env}] 冲突已解决并已合入 origin/${s.env}`;
        }
      }
    }
    if (!conflictEnvs.length) {
      summaries = summaries.filter((s) => s.type !== 'err' && (!mrStore.mergedBanner || s.text !== mrStore.mergedBanner));
    }
  }

  // 对正在解冲突工作树中合并/推送/销毁的环境叠加实时进行中状态，避免日志刷新覆盖回红色冲突态
  for (const g of groups) {
    for (const s of g.steps) {
      if (!s.env) continue;
      const fin = mrStore.conflictFinishing[s.env];
      if (fin && (fin.phase === 'committing' || fin.phase === 'pushing' || fin.phase === 'cleaning')) {
        s.status = 'active';
        s.text = `[${s.env}] ${fin.detail || '正在合并推送并销毁临时工作树…'}`;
      }
    }
  }

  mrStore.progressHint = progressHint;
  mrStore.links = links;
  mrStore.groups = groups;
  mrStore.conflictEnvs = conflictEnvs;
  const dismissedSet = new Set(mrStore.dismissedSubConflictEnvs);
  mrStore.subConflictEnvs = subConflictEnvs.filter((e) => !dismissedSet.has(e));
  mrStore.summaries = summaries;
}

export async function closeSubConflictMrs(targetEnv?: string): Promise<void> {
  const envs = targetEnv ? mrStore.subConflictEnvs.filter((e) => e === targetEnv) : [...mrStore.subConflictEnvs];
  if (!envs.length) return;
  const r = repoStore.repo;
  const modsTarget = (r?.modsName || '').trim();
  const modsSub = (modsTarget && r?.submodules?.find((s) => s.name === modsTarget || s.relPath === modsTarget)) || r?.submodules?.[0];
  const ws = modsSub?.path || r?.repoRoot;
  if (!ws) return;

  const envSet = new Set(envs);
  const targetLinks = mrStore.links.filter((lk) => (lk.isSub || mrStore.pkg === 'mods') && envSet.has(lk.rawEnv || lk.env));
  const urls = targetLinks.map((lk) => lk.url).filter(Boolean);
  if (!urls.length) {
    mrStore.dismissedSubConflictEnvs = Array.from(new Set([...mrStore.dismissedSubConflictEnvs, ...envs]));
    mrStore.subConflictEnvs = mrStore.subConflictEnvs.filter((e) => !envSet.has(e));
    showToast(`未找到可关闭的子包 MR 链接（${envs.join('、')}），已收起提示`, 'warn');
    return;
  }

  const res = await apiPost<any>('/api/mr/close-conflicts', { workspace: ws, urls });
  if (!res.ok) {
    showToast(res.error || '关闭子包冲突 MR 失败', 'err', 4500);
    return;
  }
  const closedSet = new Set<string>(Array.isArray(res.closed) ? res.closed : []);
  for (const lk of mrStore.links) {
    if (closedSet.has(lk.url)) lk.status = 'warn';
  }
  for (const g of mrStore.groups) {
    if (/子包|mods/i.test(g.repoName) || mrStore.pkg === 'mods') {
      for (const s of g.steps) {
        if (s.env && envSet.has(s.env) && s.status === 'error') {
          s.status = 'warn';
          s.text = `[${s.env}] 合并已关闭（冲突 MR 已关闭）`;
        }
      }
    }
  }
  mrStore.dismissedSubConflictEnvs = Array.from(new Set([...mrStore.dismissedSubConflictEnvs, ...envs]));
  mrStore.subConflictEnvs = mrStore.subConflictEnvs.filter((e) => !envSet.has(e));
  showToast(`已关闭子包冲突 MR（${envs.join('、')}）`, 'ok', 4000);
}

export async function stopJenkinsEnv(target: {
  id?: string;
  jobId?: string;
  jenkinsJobId?: string;
  env?: string;
  rawEnv?: string;
  jenkinsQueueId?: string;
  jenkinsBuildNumber?: string;
  queueId?: string;
  buildNumber?: string;
}): Promise<void> {
  const env = String(target.rawEnv || target.env || '').trim();
  const jobId = String(target.jobId || target.jenkinsJobId || mrStore.activeJobId || mrStore.lastMrJobId || '').trim();
  if (!env || !jobId) return;
  const key = target.id || `${jobId}:${env}`;
  if (mrStore.stoppingJenkinsEnvs.includes(key) || mrStore.stoppingJenkinsEnvs.includes(env)) return;
  mrStore.stoppingJenkinsEnvs = [...mrStore.stoppingJenkinsEnvs, key, env];
  try {
    const res = await apiPost<{ ok: boolean; error?: string; target?: string }>('/api/create-mr/stop-jenkins', {
      jobId,
      env,
      queueId: target.queueId || target.jenkinsQueueId || '',
      buildNumber: target.buildNumber || target.jenkinsBuildNumber || '',
    });
    if (res.ok) {
      showToast(`已请求终止 [${env}] 构建${res.target ? ` (${res.target})` : ''}`, 'ok');
      syncBgJenkinsBuilds().catch(() => {});
      // loading 保持到构建真正离开「构建中」状态（由 syncBgJenkinsBuilds 清除），超时兜底自动清除
      window.setTimeout(() => clearStopPending(key, env), STOP_PENDING_TIMEOUT_MS);
      return;
    }
    showToast(res.error || `终止 [${env}] 构建失败`, 'err', 4500);
  } catch (err: any) {
    showToast(err?.message || `终止 [${env}] 构建失败`, 'err', 4500);
  }
  clearStopPending(key, env);
}

function clearStopPending(key: string, env: string): void {
  mrStore.stoppingJenkinsEnvs = mrStore.stoppingJenkinsEnvs.filter((e) => e !== key && e !== env);
}

export async function dismissBgJenkinsBuild(jobId: string, env: string): Promise<void> {
  mrStore.bgJenkinsBuilds = mrStore.bgJenkinsBuilds.filter((b) => !(b.jobId === jobId && b.env === env));
  try {
    await apiPost('/api/create-mr/dismiss-jenkins', { jobId, env });
  } catch {}
}

function ensureBgJenkinsPoll(): void {
  if (bgJenkinsPollTimer !== null) return;
  bgJenkinsPollTimer = window.setInterval(() => {
    syncBgJenkinsBuilds().catch(() => {});
  }, 1500);
}

export async function syncBgJenkinsBuilds(): Promise<void> {
  const ws = repoStore.activeWorkspace || repoStore.repo?.repoRoot;
  if (!ws) return;
  try {
    const res = await apiGet<{ ok: boolean; builds?: BgJenkinsBuild[] }>(
      `/api/create-mr/jenkins-builds?workspace=${encodeURIComponent(ws)}`,
    );
    if (!res.ok) return;
    const builds = Array.isArray(res.builds) ? res.builds : [];
    mrStore.bgJenkinsBuilds = builds;

    // 终止请求已生效：构建离开 active 后清除对应按钮的 loading 态
    for (const b of builds) {
      if (b.active) continue;
      const stopKey = b.id || '';
      const stopEnv = b.env || '';
      if (mrStore.stoppingJenkinsEnvs.includes(stopKey) || mrStore.stoppingJenkinsEnvs.includes(stopEnv)) {
        clearStopPending(stopKey, stopEnv);
      }
    }

    // 终态通知（每个构建 ID 只提示一次）
    for (const b of builds) {
      if (b.active) continue;
      const prevNotified = notifiedBgBuildStates.get(b.id);
      if (prevNotified === b.state) continue;
      notifiedBgBuildStates.set(b.id, b.state);
      const fresh = !b.finishedAt || (Date.now() - b.finishedAt < 15000);
      if (!fresh) continue;
      if (b.state === 'success') {
        showToast(`[${b.env}] Jenkins 构建成功${b.buildNumber ? ` (#${b.buildNumber})` : ''}`, 'ok', 4500);
      } else if (b.state === 'error') {
        showToast(`[${b.env}] Jenkins 构建失败${b.buildNumber ? ` (#${b.buildNumber})` : ''}`, 'err', 5000);
      } else if (b.state === 'aborted') {
        showToast(`[${b.env}] Jenkins 构建已终止`, 'warn', 4000);
      } else if (b.state === 'timeout') {
        showToast(`[${b.env}] Jenkins 构建耗时较长，仍在后台运行，可点击前往 Jenkins 查看进度`, 'warn', 6000);
      }
    }

    // 同步回填当前展示的 MR 卡片里的 Jenkins 步骤（如果它关联的是 lastMrJobId）
    if (!mrStore.running && mrStore.lastMrJobId && mrStore.groups.length) {
      const matched = builds.filter((b) => b.jobId === mrStore.lastMrJobId);
      if (matched.length && mrStore.rawOutput) {
        parseMrOutputToView(mrStore.rawOutput, false, mrStore.links.map((l) => l.url), matched);
      }
    }

    if (builds.some((b) => b.active)) {
      ensureBgJenkinsPoll();
    } else {
      clearBgJenkinsPoll();
    }
  } catch {}
}

export async function startMrJob(): Promise<void> {
  if (mrStore.running) return;
  const ws = repoStore.activeWorkspace || repoStore.repo?.repoRoot;
  if (!ws) return;
  if (!mrStore.selectedTargets.length) {
    showToast('请至少选择一个目标分支', 'err');
    return;
  }

  resetMrResult(false);
  mrStore.running = true;
  mrStore.sourceBranch = repoStore.repo?.currentBranch || '';
  mrStore.rawOutput = `🚀 正在启动 MR 流程（目标：${mrStore.selectedTargets.join(', ')}）…`;
  parseMrOutputToView('', true, []);

  try {
    const res = await apiPost('/api/create-mr/start', {
      workspace: ws,
      pkg: mrStore.pkg,
      targets: [...mrStore.selectedTargets],
      autoMerge: mrStore.autoMerge,
      toMaster: mrStore.toMaster,
      jenkins: mrStore.jenkins,
      title: mrStore.title.trim(),
    });
    if (!res.ok || !res.jobId) {
      throw new Error(res.error || '启动 MR 脚本失败');
    }
    mrStore.activeJobId = String(res.jobId);
    mrStore.lastMrJobId = String(res.jobId);
    await pollMrStatus();
    if (mrStore.running && mrStore.activeJobId) {
      mrPollTimer = window.setInterval(() => { pollMrStatus().catch(() => {}); }, 450);
    }
  } catch (err: any) {
    clearMrPoll();
    mrStore.running = false;
    mrStore.activeJobId = '';
    const msg = err?.message || '启动建 MR 失败';
    mrStore.rawOutput = `❌ ${msg}`;
    mrStore.showRawLog = true;
    parseMrOutputToView(mrStore.rawOutput, false, []);
    showToast(msg, 'err');
  }
}

export async function pollMrStatus(): Promise<void> {
  if (!mrStore.activeJobId) {
    clearMrPoll();
    return;
  }
  try {
    const res = await apiGet<any>(`/api/create-mr/status?jobId=${encodeURIComponent(mrStore.activeJobId)}`);
    if (!res.ok) return;

    const jobRunning = Boolean(res.running);
    const mrPhaseDone = Boolean(res.mrPhaseDone);
    const jenkinsBuilds: BgJenkinsBuild[] = Array.isArray(res.jenkinsBuilds) ? res.jenkinsBuilds : [];
    const urls = Array.isArray(res.urls) ? res.urls : [];
    const output = typeof res.output === 'string' ? res.output : mrStore.rawOutput;
    mrStore.rawOutput = output;

    const rawPromptText = String(res.pendingPrompt || (res.waitingConflictChoice ? '⚠️ 检测到存在代码冲突的 MR，是否需要关闭这些冲突 MR？' : ''));
    const isJenkins = Boolean(res.waitingJenkinsChoice && Array.isArray(res.jenkinsChoices) && res.jenkinsChoices.length);
    const isConflict = Boolean(!isJenkins && (res.waitingConflictChoice || /是否需要关闭冲突 MR/.test(rawPromptText)));
    const hasPrompt = Boolean(jobRunning && (rawPromptText || res.waitingConflictChoice || res.waitingJenkinsChoice));
    const sig = hasPrompt ? `${isJenkins ? 'J' : (isConflict ? 'C' : 'P')}:${rawPromptText}` : '';
    promptCurrentSig = sig;
    if (!hasPrompt) promptSuppressedSig = '';

    const showPrompt = Boolean(hasPrompt && sig !== promptSuppressedSig);
    mrStore.waitingConflictChoice = showPrompt && isConflict;
    mrStore.waitingJenkinsChoice = showPrompt && isJenkins;
    mrStore.jenkinsChoices = showPrompt && isJenkins ? res.jenkinsChoices : [];
    mrStore.waitingPrompt = showPrompt
      ? (isJenkins ? '🚀 请选择需要触发 Jenkins 构建的分支：' : rawPromptText)
      : '';

    parseMrOutputToView(output, jobRunning && !mrPhaseDone, urls, jenkinsBuilds);

    // 合并终态一出（汇总已打印）立即提示完成，不等待 Jenkins 构建/监控结束
    if (!mergeDoneToastShown && /全仓库执行结果汇总|执行结果汇总|已包含全部变更无需重复合并|本次成功合并/.test(output)) {
      mergeDoneToastShown = true;
      showToast('代码合并已完成', 'ok');
    }

    // 进入 Jenkins 后台构建阶段后，立即解锁 MR 表单，并将构建监控交给独立的后台构建条
    if (mrPhaseDone && jobRunning) {
      clearMrPoll();
      mrStore.running = false;
      mrStore.activeJobId = '';
      mrStore.waitingPrompt = '';
      mrStore.waitingConflictChoice = false;
      mrStore.waitingJenkinsChoice = false;
      syncBgJenkinsBuilds().catch(() => {});
      await loadState(true);
      return;
    }

    if (!jobRunning) {
      clearMrPoll();
      mrStore.running = false;
      mrStore.activeJobId = '';
      mrStore.waitingPrompt = '';
      mrStore.waitingConflictChoice = false;
      mrStore.waitingJenkinsChoice = false;
      if (res.inJenkinsPhase) {
        syncBgJenkinsBuilds().catch(() => {});
      }
      await loadState(true);
      if (res.code !== 0) {
        showToast('MR 流程执行结束（存在未合并项，请查看上方流程日志）', 'err');
      } else if (!mergeDoneToastShown) {
        // 合并终态未命中过（异常输出形态）时才在流程结束时补弹，避免双 toast
        showToast('MR 流程执行完成', 'ok');
      }
    }
  } catch {
    // 忽略瞬时轮询错误
  }
}

export async function sendMrPromptInput(inputText: string): Promise<void> {
  if (!mrStore.activeJobId) return;
  promptSuppressedSig = promptCurrentSig;
  mrStore.promptInput = '';
  mrStore.waitingPrompt = '';
  mrStore.waitingConflictChoice = false;
  mrStore.waitingJenkinsChoice = false;
  try {
    const res = await apiPost('/api/create-mr/input', {
      jobId: mrStore.activeJobId,
      input: inputText,
    });
    if (!res.ok) {
      showToast(res.error || '发送交互指令失败', 'err');
      return;
    }
    await pollMrStatus();
  } catch (err: any) {
    showToast(err?.message || '发送失败', 'err');
  }
}

export async function cancelMrJob(silent = false): Promise<void> {
  const jobId = mrStore.activeJobId;
  clearMrPoll();
  mrStore.running = false;
  mrStore.activeJobId = '';
  mrStore.waitingPrompt = '';
  mrStore.waitingConflictChoice = false;
  mrStore.waitingJenkinsChoice = false;
  if (!jobId) return;
  try {
    await apiPost('/api/create-mr/cancel', { jobId });
    if (!silent) showToast('已中止建 MR 任务', 'info');
  } catch {}
}

export async function resolveConflictInWorktree(targetEnv: string): Promise<void> {
  if (mrStore.pkg === 'mods') {
    showToast('子包暂不支持工作树解冲突，请在底部子仓库面板或 GitLab 页面中处理', 'warn');
    return;
  }
  const ws = repoStore.activeWorkspace || repoStore.repo?.repoRoot;
  if (!ws || !targetEnv) return;
  showToast(`正在拉起 ${targetEnv} 解冲突隔离工作树...`, 'info');
  try {
    const res = await apiPost('/api/worktree/conflict-resolve', {
      workspace: ws,
      targetEnv,
      sourceBranch: mrStore.sourceBranch || repoStore.repo?.currentBranch || '',
    });
    if (!res.ok) {
      showToast(res.error || `创建 ${targetEnv} 解冲突工作树失败`, 'err');
      return;
    }
    showToast(res.message || `已就绪 ${targetEnv} 解冲突工作树`, 'ok');
    if (res.conversationId && window.sidecar?.ui?.toggleConversation) {
      window.sidecar.ui.toggleConversation(res.conversationId);
    } else if (res.worktreePath) {
      await openWorktreeSession(res.worktreePath, res.branch || targetEnv, false);
    }
    // 后台静默同步工作树列表，不阻塞解冲突按钮与会话切入
    loadState(false).catch(() => {});
  } catch (err: any) {
    showToast(err?.message || '拉起解冲突工作树失败', 'err');
  }
}

export async function checkMrConflictStatus(force = false, opts: { localOnly?: boolean } = {}): Promise<void> {
  const now = Date.now();
  const minGapMs = isWinPlatform(repoStore.repo?.platform) ? 20000 : 12000;
  if (!force && now - mrStore.lastStatusCheckAt < minGapMs) return;
  const envs = [...mrStore.conflictEnvs];
  const ws = repoStore.activeWorkspace || repoStore.repo?.repoRoot;
  if (!ws || !envs.length) return;
  mrStore.lastStatusCheckAt = now;

  // 若仍有解冲突工作树处于合并/冲突中，自动轮询仅走纯只读本地检测，避免 Windows 下并发 git fetch 争抢 .git 锁
  const hasConflictWt = (repoStore.repo?.worktrees || []).some((w) => Boolean(w.conflictTarget?.targetEnv));
  const localOnly = Boolean(opts.localOnly || (!force && hasConflictWt));

  try {
    const res = await apiPost('/api/mr/check-status', {
      workspace: ws,
      targets: envs,
      localOnly,
    });
    if (!res.ok || !res.envs) return;
    const mergedEnvs: string[] = [];
    const cleanEnvs: string[] = [];
    for (const [env, info] of Object.entries<any>(res.envs)) {
      if (info?.merged) mergedEnvs.push(env);
      else if (info && info.hasConflict === false) cleanEnvs.push(env);
    }
    const newlyResolved = [...mergedEnvs, ...cleanEnvs];
    if (newlyResolved.length) {
      markEnvsResolvedInMrPanel(newlyResolved);
      if (!force) {
        showToast(
          mergedEnvs.length
            ? `已合入 origin/${mergedEnvs.join(', ')}`
            : `origin/${cleanEnvs.join(', ')} 冲突已消除，可直接重新建 MR`,
          'ok',
        );
      }
    } else if (force) {
      showToast(`目标分支 (${envs.join(', ')}) 仍存在冲突或尚未合入`, 'ok');
    }
  } catch {}
}

function isBranchMatchedForMrPanel(sourceBranch?: string): boolean {
  const evBranch = String(sourceBranch || '').trim();
  if (!evBranch) return true;
  const curBranch = String(mrStore.sourceBranch || repoStore.repo?.currentBranch || '').trim();
  if (!curBranch) return true;
  return evBranch === curBranch;
}

/**
 * 响应式同步：当工作树解冲突并合并完成后，即时更新建 MR 面板状态并安全停止卡住的旧任务
 */
export function markEnvsResolvedInMrPanel(envs: string[], sourceBranch?: string): void {
  const valid = envs.map((e) => String(e || '').trim()).filter(Boolean);
  if (!valid.length) return;
  if (!isBranchMatchedForMrPanel(sourceBranch)) return;

  const hasRelevantMrContext = valid.some(
    (env) =>
      mrStore.conflictEnvs.includes(env)
      || Boolean(mrStore.conflictFinishing[env])
      || mrStore.links.some((cap) => !cap.isSub && (cap.rawEnv || cap.env) === env)
      || mrStore.groups.some((g) => g.steps.some((s) => s.env === env)),
  );

  for (const env of valid) {
    delete mrStore.conflictFinishing[env];
  }

  // 当前 MR 面板处于空白/新建勾选态且不包含该环境的 MR 上下文时，绝不凭空注入上一次解冲突横幅
  if (!hasRelevantMrContext) return;

  const merged = Array.from(new Set([...mrStore.resolvedEnvs, ...valid]));
  mrStore.resolvedEnvs = merged;
  mrStore.conflictEnvs = mrStore.conflictEnvs.filter((e) => !merged.includes(e));
  for (const cap of mrStore.links) {
    if (!cap.isSub && merged.includes(cap.rawEnv || cap.env)) cap.status = 'ok';
  }
  for (const g of mrStore.groups) {
    for (const s of g.steps) {
      if (s.env && merged.includes(s.env)) {
        s.status = 'done';
        s.text = `[${s.env}] 冲突已解决并已合入 origin/${s.env}`;
      }
    }
  }
  if (mrStore.conflictEnvs.length === 0) {
    mrStore.mergedBanner = `✅ 所有冲突已解决并合入 origin/${merged.join(', ')}`;
    // 顶部已有 mr-merged-banner，不再往 summaries 塞入同一文案，避免出现两条重复绿色提示
    mrStore.summaries = mrStore.summaries.filter((s) => s.type !== 'err' && s.text !== mrStore.mergedBanner);
    if (mrStore.waitingConflictChoice || (mrStore.activeJobId && !mrStore.waitingJenkinsChoice)) {
      cancelMrJob(true);
    }
  }
}

// ============ 跨会话解冲突推送进度与终态实时同步 ============
const CONFLICT_SYNC_CHANNEL = 'gb-conflict-sync';
const CONFLICT_SYNC_STORAGE_KEY = 'gb_conflict_sync_ping';
const CONFLICT_CONSUMED_STORAGE_KEY = 'gb_consumed_conflict_events';
const consumedFinishEventIds = new Set<string>();
let conflictSyncPollTimer: number | null = null;
let conflictSyncChannel: BroadcastChannel | null = null;

function readConsumedEventMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(CONFLICT_CONSUMED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const clean: Record<string, number> = {};
    for (const [k, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && now - ts < 180000) {
        clean[k] = ts;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function markConflictFinishEventConsumed(id?: string): void {
  const key = String(id || '').trim();
  if (!key) return;
  consumedFinishEventIds.add(key);
  try {
    const map = readConsumedEventMap();
    map[key] = Date.now();
    localStorage.setItem(CONFLICT_CONSUMED_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function isConflictFinishEventConsumed(id?: string): boolean {
  const key = String(id || '').trim();
  if (!key) return false;
  if (consumedFinishEventIds.has(key)) return true;
  const map = readConsumedEventMap();
  if (map[key]) {
    consumedFinishEventIds.add(key);
    return true;
  }
  return false;
}

function isActiveFinishPhase(phase?: string): boolean {
  return phase === 'committing' || phase === 'pushing' || phase === 'cleaning';
}

function getCurrentMainRepoForSync(): string {
  return repoStore.repo?.mainRepoRoot || repoStore.repo?.repoRoot || repoStore.activeWorkspace || '';
}

function stopConflictFinishPoll(): void {
  if (conflictSyncPollTimer !== null) {
    window.clearInterval(conflictSyncPollTimer);
    conflictSyncPollTimer = null;
  }
}

function ensureConflictFinishPoll(): void {
  if (conflictSyncPollTimer !== null) return;
  conflictSyncPollTimer = window.setInterval(() => {
    const hasActive = Object.values(mrStore.conflictFinishing).some((ev) => isActiveFinishPhase(ev?.phase));
    if (!hasActive) {
      stopConflictFinishPoll();
      return;
    }
    syncConflictFinishEvents().catch(() => {});
  }, 600);
}

function broadcastConflictSyncPing(payload: {
  repoKey: string;
  targetEnv: string;
  phase: ConflictFinishEvent['phase'];
  detail?: string;
}): void {
  const msg = { ...payload, ts: Date.now() };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(CONFLICT_SYNC_CHANNEL);
      ch.postMessage(msg);
      ch.close();
    }
  } catch {}
  try {
    localStorage.setItem(CONFLICT_SYNC_STORAGE_KEY, JSON.stringify(msg));
  } catch {}
}

export function notifyConflictFinishStart(targetEnv: string, detail = '正在暂存并完成合并提交…'): void {
  const env = String(targetEnv || '').trim();
  const repoKey = getCurrentMainRepoForSync();
  if (!env || !repoKey) return;
  broadcastConflictSyncPing({ repoKey, targetEnv: env, phase: 'committing', detail });
}

export function notifyConflictFinishDone(targetEnv: string): void {
  const env = String(targetEnv || '').trim();
  const repoKey = getCurrentMainRepoForSync();
  if (!env || !repoKey) return;
  broadcastConflictSyncPing({ repoKey, targetEnv: env, phase: 'done' });
}

export function applyConflictFinishEvents(events: ConflictFinishEvent[] | undefined): void {
  if (!Array.isArray(events) || !events.length) {
    // 服务端已无进行中事件时清理陈旧乐观态（超过 3s 且服务端未返回该 env）
    const now = Date.now();
    for (const [env, ev] of Object.entries(mrStore.conflictFinishing)) {
      if (isActiveFinishPhase(ev.phase) && now - ev.updatedAt > 3000) {
        delete mrStore.conflictFinishing[env];
      }
    }
    if (!Object.keys(mrStore.conflictFinishing).length) {
      stopConflictFinishPoll();
    }
    return;
  }

  let hasActive = false;
  let shouldRefreshState = false;
  for (const ev of events) {
    if (!ev || !ev.targetEnv) continue;
    const env = ev.targetEnv;
    const branchMatched = isBranchMatchedForMrPanel(ev.sourceBranch);
    if (isActiveFinishPhase(ev.phase)) {
      hasActive = true;
      if (branchMatched) {
        mrStore.conflictFinishing[env] = { ...ev };
        for (const g of mrStore.groups) {
          for (const s of g.steps) {
            if (s.env === env && s.status !== 'done') {
              s.status = 'active';
              s.text = `[${env}] ${ev.detail || '正在合并推送并销毁临时工作树…'}`;
            }
          }
        }
      }
      continue;
    }

    // 终态：移除进行中状态
    const hadActiveFinishing = Boolean(mrStore.conflictFinishing[env]);
    if (hadActiveFinishing) {
      delete mrStore.conflictFinishing[env];
    }

    // 按持久化 eventId 去重：已消费且无进行中乐观态的陈旧终态事件不再反复注入 MR 面板或触发重刷
    const alreadyConsumed = isConflictFinishEventConsumed(ev.id);
    const isFresh = Date.now() - Number(ev.updatedAt || 0) <= 60000;
    if (alreadyConsumed && !hadActiveFinishing) {
      continue;
    }
    if (!alreadyConsumed) {
      markConflictFinishEventConsumed(ev.id);
    }

    const isInsideFinishedConflictWt = Boolean(
      repoStore.repo?.worktrees?.some((w) => w.isActive && w.conflictTarget?.targetEnv === env),
    );

    if (ev.phase === 'done') {
      if (branchMatched) {
        markEnvsResolvedInMrPanel([env], ev.sourceBranch);
      }
      if (!alreadyConsumed && !isInsideFinishedConflictWt) {
        shouldRefreshState = true;
      }
      if (!alreadyConsumed && isFresh) {
        showToast(ev.detail || `已合入 origin/${env} 并销毁临时工作树`, 'ok', 4500);
      }
    } else if (ev.phase === 'mr_fallback') {
      if (!alreadyConsumed && !isInsideFinishedConflictWt) {
        shouldRefreshState = true;
      }
      if (!alreadyConsumed && isFresh) {
        repoStore.mrFallbackBanner = {
          text: ev.mrCreated
            ? `⚡ ${env} 为受保护分支，已创建 MR（${ev.tempBranch} → ${env}），请点击合并`
            : `${ev.detail || '受保护分支无法自动合并'}${ev.error ? `（原因：${ev.error}）` : ''}`,
          mrUrl: ev.mrUrl || '',
          mrCreated: Boolean(ev.mrCreated),
        };
        showToast(ev.detail || `${env} 为受保护分支，已创建 MR 请点击合并`, 'warn', 5000);
      }
    } else if (ev.phase === 'aborted') {
      if (!alreadyConsumed && !isInsideFinishedConflictWt) {
        shouldRefreshState = true;
      }
      if (!alreadyConsumed && isFresh) {
        showToast(ev.detail || `已中止 ${env} 解冲突并销毁临时工作树`, 'info', 4000);
      }
    } else if (ev.phase === 'error') {
      if (branchMatched && mrStore.rawOutput) {
        parseMrOutputToView(mrStore.rawOutput, mrStore.running, mrStore.links.map((l) => l.url));
      }
      if (!alreadyConsumed && isFresh) {
        showToast(ev.error || ev.detail || `推至 ${env} 失败`, 'err', 5000);
      }
    }
  }

  if (hasActive) {
    ensureConflictFinishPoll();
  } else {
    stopConflictFinishPoll();
  }
  if (shouldRefreshState) {
    loadState(true);
  }
}

export async function syncConflictFinishEvents(): Promise<void> {
  const ws = getCurrentMainRepoForSync();
  if (!ws) return;
  try {
    const q = new URLSearchParams({ mainRepoRoot: ws });
    const res = await apiGet<{ ok: boolean; events?: ConflictFinishEvent[] }>(`/api/mr/conflict-events?${q.toString()}`);
    if (res.ok) {
      applyConflictFinishEvents(res.events || []);
    }
  } catch {}
}

export function initConflictSyncListener(): () => void {
  const handlePing = (raw: any) => {
    if (!raw || !raw.targetEnv || !raw.repoKey) return;
    const curRepo = getCurrentMainRepoForSync();
    if (curRepo && !samePath(raw.repoKey, curRepo) && normalizeWsPath(raw.repoKey, true) !== normalizeWsPath(curRepo, true)) {
      return;
    }
    if (isActiveFinishPhase(raw.phase)) {
      const env = String(raw.targetEnv);
      if (!mrStore.conflictFinishing[env]) {
        mrStore.conflictFinishing[env] = {
          id: `local_${Date.now()}`,
          targetEnv: env,
          phase: raw.phase,
          detail: raw.detail || `正在合并推至 ${env} 并销毁临时工作树…`,
          startedAt: Date.now(),
          updatedAt: Date.now(),
        };
      }
      ensureConflictFinishPoll();
    }
    syncConflictFinishEvents().catch(() => {});
  };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      conflictSyncChannel = new BroadcastChannel(CONFLICT_SYNC_CHANNEL);
      conflictSyncChannel.onmessage = (e) => handlePing(e.data);
    }
  } catch {}

  const onStorage = (e: StorageEvent) => {
    if (e.key !== CONFLICT_SYNC_STORAGE_KEY || !e.newValue) return;
    try {
      handlePing(JSON.parse(e.newValue));
    } catch {}
  };
  window.addEventListener('storage', onStorage);

  return () => {
    stopConflictFinishPoll();
    window.removeEventListener('storage', onStorage);
    try {
      conflictSyncChannel?.close();
    } catch {}
    conflictSyncChannel = null;
  };
}
