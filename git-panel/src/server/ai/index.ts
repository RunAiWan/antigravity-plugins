import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { buildExtraPath, decodeCliBuffer, findClaudeBin, fsPath, killChildTree, stripWinLongPrefix, uriToPath } from '../platform/runtime.js';
import { collectRouterTitles, runGit } from '../git/core.js';

export let lastWorkingModel = '';

export const AI_PREF_FILE = join(homedir(), '.gemini', 'git-branches-ai.json');

export function formatShortModelName(model) {
  return String(model || '')
    .replace(/^[^/\s]+--/, '')
    .replace(/\[1m\]$/, '')
    .trim();
}

export function normalizeAiCustomConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const protocol = src.protocol === 'openai' ? 'openai' : 'anthropic';
  const authField = src.authField === 'ANTHROPIC_API_KEY' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN';
  return {
    protocol,
    baseUrl: String(src.baseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(src.apiKey || '').trim(),
    authField,
    models: String(src.models || '').trim(),
    selectedModel: String(src.selectedModel || '').trim(),
  };
}

export function readAiPrefState() {
  const def = {
    mode: 'claude-code',
    selectedModel: '',
    custom: normalizeAiCustomConfig({}),
  };
  try {
    if (existsSync(AI_PREF_FILE)) {
      const data = JSON.parse(readFileSync(AI_PREF_FILE, 'utf-8'));
      return {
        mode: data?.mode === 'custom' ? 'custom' : 'claude-code',
        selectedModel: String(data?.selectedModel || '').trim(),
        custom: normalizeAiCustomConfig(data?.custom),
      };
    }
  } catch {}
  return def;
}

export function writeAiPrefState(next) {
  try {
    mkdirSync(dirname(AI_PREF_FILE), { recursive: true });
    writeFileSync(AI_PREF_FILE, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  } catch {}
}

export let aiPrefState = readAiPrefState();

export let selectedAiModel = aiPrefState.selectedModel;

export function writeAiPrefModel(model) {
  const nextModel = String(model || '').trim();
  if (aiPrefState.mode === 'custom') {
    aiPrefState.custom.selectedModel = nextModel;
  } else {
    aiPrefState.selectedModel = nextModel;
    selectedAiModel = nextModel;
  }
  writeAiPrefState(aiPrefState);
}

export function maskApiKey(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (k.length <= 8) return `${k.slice(0, 2)}***`;
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}

export function parseCustomModelList(modelsStr) {
  return String(modelsStr || '')
    .split(/[\r\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadCandidateModelItems(modeOverride = '') {
  const effectiveMode = modeOverride || aiPrefState.mode;
  const items = [];
  const seen = new Set();
  const push = (model, label = '') => {
    const id = String(model || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const shortName = formatShortModelName(id);
    items.push({
      id,
      shortName,
      label: label ? String(label).replace(/（Claude）$/, '').trim() : shortName,
    });
  };
  if (effectiveMode === 'custom') {
    for (const m of parseCustomModelList(aiPrefState.custom.models)) {
      push(m, m);
    }
    if (aiPrefState.custom.selectedModel && !seen.has(aiPrefState.custom.selectedModel)) {
      push(aiPrefState.custom.selectedModel, aiPrefState.custom.selectedModel);
    }
    return items;
  }
  try {
    const settingsPath = join(homedir(), '.claude', 'settings.json');
    if (existsSync(settingsPath)) {
      const cfg = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      const opts = Array.isArray(cfg?.modelPicker?.options) ? cfg.modelPicker.options : [];
      const optMap = new Map<string, string>(opts.map((o: any) => [String(o?.model || '').trim(), String(o?.label || '')]));
      const pushEnv = (m) => push(m, optMap.get(String(m || '').trim()));
      if (cfg?.model) pushEnv(cfg.model);
      pushEnv(cfg?.env?.ANTHROPIC_MODEL);
      pushEnv(cfg?.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL);
      pushEnv(cfg?.env?.ANTHROPIC_DEFAULT_SONNET_MODEL);
      pushEnv(cfg?.env?.ANTHROPIC_DEFAULT_OPUS_MODEL);
      const sorted = [...opts].sort((a, b) => {
        const score = (s) => (/flash|mini|plus/i.test(s) ? 0 : (/pro|5\.3|k2/i.test(s) ? 1 : 2));
        return score(a?.model || '') - score(b?.model || '');
      });
      for (const o of sorted) push(o?.model, o?.label);
    }
  } catch {}
  if (items.length === 0 && selectedAiModel && !seen.has(selectedAiModel)) {
    push(selectedAiModel);
  }
  return items;
}

export function getSelectedAiModel(modeOverride = '') {
  const effectiveMode = modeOverride || aiPrefState.mode;
  const items = loadCandidateModelItems(effectiveMode);
  if (effectiveMode === 'custom') {
    const cur = aiPrefState.custom.selectedModel;
    if (cur && items.some((m) => m.id === cur)) return cur;
    return items[0]?.id || cur || '';
  }
  if (selectedAiModel && items.some((m) => m.id === selectedAiModel)) return selectedAiModel;
  if (lastWorkingModel && items.some((m) => m.id === lastWorkingModel)) return lastWorkingModel;
  return items[0]?.id || selectedAiModel || '';
}

export function loadCandidateModels() {
  const items = loadCandidateModelItems();
  const list = [];
  const push = (m) => {
    const v = String(m || '').trim();
    if (v && !list.includes(v)) list.push(v);
  };
  push(getSelectedAiModel());
  if (lastWorkingModel && items.some((m) => m.id === lastWorkingModel)) push(lastWorkingModel);
  for (const item of items) push(item.id);
  return list.slice(0, 8);
}

export function buildCustomEndpointUrl(baseUrl, protocol) {
  const raw = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('请先填写自定义 API Base URL');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Base URL 格式无效，请填写完整的 http(s):// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Base URL 仅支持 http:// 或 https:// 协议');
  }
  if (protocol === 'openai') {
    if (/\/chat\/completions$/i.test(raw)) return raw;
    if (/\/v\d+(?:alpha|beta)?$/i.test(raw)) return `${raw}/chat/completions`;
    return `${raw}/v1/chat/completions`;
  }
  if (/\/v\d+\/messages$/i.test(raw)) return raw;
  if (/\/v\d+$/i.test(raw)) return `${raw}/messages`;
  return `${raw}/v1/messages`;
}

export async function runCustomApiPrompt(prompt, timeoutMs = 20000, model = '', customCfg = null, onSpawn = null) {
  const cfg = normalizeAiCustomConfig(customCfg || aiPrefState.custom);
  const useModel = String(model || cfg.selectedModel || parseCustomModelList(cfg.models)[0] || '').trim();
  if (!useModel) throw new Error('请先在自定义配置中填写模型名称');
  const url = buildCustomEndpointUrl(cfg.baseUrl, cfg.protocol);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('AI 请求超时（模型未及时响应）')), timeoutMs);
  if (typeof onSpawn === 'function') {
    try {
      onSpawn({
        kill: () => controller.abort(new Error('已中止 AI 请求')),
      });
    } catch {}
  }

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    let body;
    if (cfg.protocol === 'openai') {
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
      body = {
        model: useModel,
        messages: [{ role: 'user', content: String(prompt || '') }],
      };
    } else {
      headers['anthropic-version'] = '2023-06-01';
      if (cfg.apiKey) {
        if (cfg.authField === 'ANTHROPIC_API_KEY') {
          headers['x-api-key'] = cfg.apiKey;
        } else {
          headers.Authorization = `Bearer ${cfg.apiKey}`;
        }
      }
      body = {
        model: useModel,
        max_tokens: 4096,
        messages: [{ role: 'user', content: String(prompt || '') }],
      };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) {
      const msg = json?.error?.message || json?.message || text.slice(0, 160) || `HTTP ${res.status}`;
      throw new Error(`API ${res.status}: ${msg}`);
    }
    if (cfg.protocol === 'openai') {
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        return content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
      }
      throw new Error('OpenAI 兼容接口未返回有效文本内容');
    }
    const blocks = Array.isArray(json?.content) ? json.content : [];
    const out = blocks
      .filter((b) => b?.type === 'text' && typeof b?.text === 'string')
      .map((b) => b.text)
      .join('');
    if (out) return out;
    if (typeof json?.completion === 'string') return json.completion;
    throw new Error('Anthropic 接口未返回有效文本内容');
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(controller.signal.reason?.message || 'AI 请求已超时或中止');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function runAiPrompt(prompt, cwd, timeoutMs = 20000, model = '', onSpawn = null, overrideConfig = null) {
  const activeMode = overrideConfig?.mode || aiPrefState.mode;
  if (activeMode === 'custom') {
    return runCustomApiPrompt(prompt, timeoutMs, model, overrideConfig?.custom || aiPrefState.custom, onSpawn);
  }
  return runClaudePrompt(prompt, cwd, timeoutMs, model, onSpawn);
}

export function runClaudePrompt(prompt, cwd, timeoutMs = 20000, model = '', onSpawn = null) {
  return new Promise((resolve, reject) => {
    const bin = findClaudeBin();
    const args = ['-p', '--no-session-persistence', '--tools', '', '--effort', 'low'];
    if (model) args.push('--model', model);
    const spawnEnv = {
      ...process.env,
      PATH: buildExtraPath(),
    };
    let child;
    if (process.platform === 'win32' && !/\.exe$/i.test(bin)) {
      const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
      const cmdLine = [quoteWinArg(bin), ...args.map(quoteWinArg)].join(' ');
      child = spawn('cmd.exe', ['/d', '/s', '/c', `"chcp 65001 >nul && ${cmdLine}"`], {
        cwd,
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: spawnEnv,
      });
    } else {
      child = spawn(bin, args, {
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: spawnEnv,
      });
    }
    if (typeof onSpawn === 'function') {
      try { onSpawn(child); } catch {}
    }
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdout = '';
    let settled = false;
    const failFast = (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killChildTree(child);
      reject(new Error(msg));
    };
    const timer = setTimeout(() => failFast('AI 请求超时（模型未及时响应）'), timeoutMs);

    const checkChannelErr = (chunkText) => {
      const m = chunkText.match(/(?:API Error:\s*\d+[^\n]*|Credit balance is too low[^\n]*|rate_limit[^\n]*|invalid[_ ]x-api-key[^\n]*)/i);
      if (m && !/<commit>/i.test(stdout) && !/<resolved\b/i.test(stdout)) {
        failFast(m[0].slice(0, 140));
      }
    };

    child.stdout.on('data', (d) => {
      stdoutChunks.push(d);
      const s = decodeCliBuffer(d);
      stdout += s;
      checkChannelErr(s);
    });
    child.stderr.on('data', (d) => {
      stderrChunks.push(d);
      checkChannelErr(decodeCliBuffer(d));
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const fullOut = decodeCliBuffer(Buffer.concat(stdoutChunks));
      const fullErr = decodeCliBuffer(Buffer.concat(stderrChunks)).trim();
      if (code !== 0 && !fullOut.trim()) {
        if (/不是内部或外部命令|is not recognized as an internal or external command/i.test(fullErr)) {
          reject(new Error('未检测到 claude CLI，请先安装 Claude Code 并加入 PATH'));
        } else {
          reject(new Error(fullErr || `claude exited with code ${code}`));
        }
      } else {
        resolve(fullOut);
      }
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

export function sanitizeCommitMessage(raw) {
  let text = String(raw || '').trim();
  // Strip leaked <tool_call>...</tool_call> blocks if any
  text = text.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim();

  // 1. Prefer explicit <commit>...</commit> wrapper
  const tagMatch = text.match(/<commit>\s*([\s\S]*?)\s*<\/commit>/i);
  if (tagMatch) {
    text = tagMatch[1].trim();
  }

  // 2. If wrapped in markdown code fence(s), extract the first fence containing a valid commit header
  const headerRe = /^(feat|fix|refactor|perf|style|docs|chore)(\([^)]+\))?:\s+\S+/;
  const fences = [...text.matchAll(/```(?:[a-zA-Z0-9_-]*)\s*\n([\s\S]*?)\n```/g)];
  for (const m of fences) {
    const inner = m[1].trim();
    if (inner.split(/\r?\n/).some((l) => headerRe.test(l.trim()))) {
      text = inner;
      break;
    }
  }

  // 3. Slice from first valid header and drop trailing prose/explanations
  const lines = text.split(/\r?\n/);
  const firstIdx = lines.findIndex((l) => headerRe.test(l.trim()));
  if (firstIdx === -1) return '';
  const kept = [];
  for (let i = firstIdx; i < lines.length; i++) {
    const t = lines[i].trim();
    if (i > firstIdx && (/^(>|---|###|说明[:：]|注[:：]|注意[:：]|如需|以上)/.test(t) || t.startsWith('```'))) {
      break;
    }
    kept.push(lines[i]);
  }
  return kept.join('\n').trim();
}

export function inferLeafScope(files) {
  const viewScopes = [];
  const otherScopes = [];
  for (const f of files) {
    const parts = f.file.split('/').filter(Boolean);
    if (parts[0] === 'src' && parts[1] === 'views' && parts.length >= 4) {
      // Drill down to business page dir (skip generic 'components'/'hooks'/'utils')
      const idx = parts.findIndex((p, i) => i >= 2 && ['components', 'hooks', 'utils'].includes(p));
      const scopeIdx = idx > 2 ? idx - 1 : Math.min(parts.length - 2, 3);
      viewScopes.push(parts[scopeIdx]);
    } else if (parts[0] === 'src' && parts[1] === 'hooks' && parts[2]) {
      otherScopes.push(parts[2].replace(/\.(js|ts)$/, ''));
    } else if (parts[0] === 'src' && parts[1] === 'components' && parts[2]) {
      otherScopes.push(parts[2] === 'hj' && parts[3] ? `hj-${parts[3]}` : parts[2]);
    } else if (parts[0] === 'src' && parts[1]) {
      otherScopes.push(parts[1]);
    } else if (parts[0]) {
      otherScopes.push(parts[0]);
    }
  }
  const primary = viewScopes.length ? viewScopes : otherScopes;
  const unique = [...new Set(primary)];
  return unique.length === 1 ? unique[0] : (unique[0] || '');
}

export function parseDiffSummaries(diffText) {
  const byFile = new Map();
  if (!diffText) return byFile;

  const analyzeBlock = (filePath, blockText, isNewFile = false) => {
    const lines = blockText.split(/\r?\n/);
    const added = [];
    const removed = [];
    const hunkContexts = [];
    for (const line of lines) {
      if (line.startsWith('@@')) {
        const m = line.match(/^@@[^@]*@@\s*(.+)$/);
        if (m && m[1].trim()) hunkContexts.push(m[1].trim());
      } else if (line.startsWith('+') && !line.startsWith('+++')) {
        added.push(line.slice(1));
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removed.push(line.slice(1));
      } else if (isNewFile && line.trim()) {
        added.push(line);
      }
    }

    const joinedAdded = added.join('\n');
    const joinedAll = [...added, ...removed].join('\n');
    const highlights = [];
    const pushUnique = (val) => {
      const clean = String(val || '').trim();
      if (clean && !highlights.includes(clean)) highlights.push(clean);
    };

    // 1. Hooks & Services (e.g. useTableMaxHeight, HttpInboundBill)
    for (const m of joinedAdded.matchAll(/\b(use[A-Z][A-Za-z0-9_]*|Http[A-Z][A-Za-z0-9_]*)\b/g)) {
      pushUnique(m[1]);
    }
    // 2. New functions / variables
    for (const m of joinedAdded.matchAll(/\b(?:const|let|function)\s+([a-zA-Z_$][A-Za-z0-9_$]{2,})\s*=/g)) {
      if (!['res', 'err', 'val', 'item', 'data', 'list', 'flag', 'msg'].includes(m[1])) {
        pushUnique(m[1]);
      }
    }
    // 3. Validation / Rules / Chinese messages
    const hasValidation = /\b(rules|validator|validate)\b/.test(joinedAdded);
    for (const m of joinedAdded.matchAll(/['"`]([\u4e00-\u9fa5][^'"`\n]{1,18})['"`]/g)) {
      pushUnique(m[1]);
    }
    // 4. Template attributes / props changed
    for (const m of joinedAdded.matchAll(/(?::|@)([a-zA-Z][\w-]{2,})=/g)) {
      if (!['key', 'class', 'style', 'data', 'loading', 'columns'].includes(m[1])) {
        pushUnique(m[1]);
      }
    }

    let actionDesc = '';
    if (hasValidation) actionDesc = '补充校验规则与拦截逻辑';
    else if (/\buseTableMaxHeight\b|max-height|maxHeight/.test(joinedAll)) actionDesc = '调整表格自适应高度配置';
    else if (added.length > 0 && removed.length === 0) actionDesc = '新增逻辑处理';
    else if (removed.length > 0 && added.length === 0) actionDesc = '移除冗余逻辑';
    else if (hunkContexts.length) {
      const fnMatch = hunkContexts[0].match(/\b([a-zA-Z_$][\w$]*)\s*[=(]/);
      actionDesc = fnMatch ? `调整 ${fnMatch[1]} 相关逻辑` : '调整业务实现与配置';
    } else {
      actionDesc = '调整业务实现与配置';
    }

    byFile.set(filePath, {
      addedCount: added.length,
      removedCount: removed.length,
      highlights: highlights.slice(0, 4),
      actionDesc,
      hasValidation,
    });
  };

  const gitParts = diffText.split(/^diff --git /m);
  for (const part of gitParts) {
    if (!part.trim()) continue;
    const firstLine = part.split(/\r?\n/)[0];
    const m = firstLine.match(/^a\/(.+?)\s+b\/(.+)$/);
    if (m) analyzeBlock(m[2].trim(), part);
  }

  for (const m of diffText.matchAll(/【新增文件\s+([^\】]+)】\n([\s\S]*?)(?=\n【|$)/g)) {
    analyzeBlock(m[1].trim(), m[2], true);
  }

  return byFile;
}

export function generateSmartCommitMessage(files, routeHints = [], diffText = '') {
  if (!files.length) return '';
  const hasAdded = files.some((f) => f.isUntracked || f.x === 'A');
  const allDocs = files.every((f) => /\.(md|txt|doc)$/i.test(f.file));
  const allStyles = files.every((f) => /\.(css|scss|less)$/i.test(f.file));
  const type = allDocs ? 'docs' : (allStyles ? 'style' : (hasAdded ? 'feat' : 'fix'));

  const diffMap = parseDiffSummaries(diffText);
  const scope = inferLeafScope(files);
  const scopeStr = scope ? `(${scope})` : '';
  const titleHint = routeHints.find((h) => scope && h.startsWith(`${scope}:`))?.split(': ')[1] || '';
  const verb = type === 'feat' ? '新增' : (type === 'style' ? '调整' : (type === 'docs' ? '更新' : '优化'));
  const targetLabel = titleHint || scope || files[0].name;

  const summaryTags = [];
  for (const info of diffMap.values()) {
    if (info.hasValidation && !summaryTags.includes('表单校验')) summaryTags.push('表单校验');
    if (info.actionDesc.includes('自适应高度') && !summaryTags.includes('表格高度自适应')) summaryTags.push('表格高度自适应');
  }
  const suffix = summaryTags.length ? `（${summaryTags.join('、')}）` : '相关逻辑';
  const title = `${type}${scopeStr}: ${verb}${targetLabel}${suffix}`;

  const bullets = [];
  for (const f of files.slice(0, 8)) {
    const tag = f.isUntracked || f.x === 'A' ? '新增' : (f.x === 'D' || f.y === 'D' ? '移除' : '更新');
    const cleanName = f.name.replace(/\.(vue|js|ts|scss|css)$/, '');
    const info = diffMap.get(f.file);
    if (info) {
      const detail = info.highlights.length ? `${info.highlights.join('、')}，+${info.addedCount}/-${info.removedCount}` : `+${info.addedCount}/-${info.removedCount}`;
      bullets.push(`- ${tag} ${cleanName}: ${info.actionDesc}（${detail}）`);
    } else {
      bullets.push(`- ${tag} ${cleanName} 模块实现`);
    }
  }
  return `${title}\n\n${bullets.join('\n')}`;
}

export async function buildCommitDiffContext(repoRoot, isStaged, targetFiles) {
  const chunks = [];
  if (isStaged) {
    const { stdout: stat } = await runGit(repoRoot, ['diff', '--cached', '--stat']).catch(() => ({ stdout: '' }));
    const { stdout: diff } = await runGit(repoRoot, ['diff', '--cached', '--unified=2']).catch(() => ({ stdout: '' }));
    if (stat.trim()) chunks.push(`【变更统计】\n${stat.trim()}`);
    if (diff.trim()) chunks.push(`【代码差异】\n${diff}`);
  } else {
    const { stdout: stat } = await runGit(repoRoot, ['diff', '--stat']).catch(() => ({ stdout: '' }));
    const { stdout: diff } = await runGit(repoRoot, ['diff', '--unified=2']).catch(() => ({ stdout: '' }));
    if (stat.trim()) chunks.push(`【已跟踪变更统计】\n${stat.trim()}`);
    if (diff.trim()) chunks.push(`【已跟踪代码差异】\n${diff}`);

    // Also include untracked new files content preview
    const untracked = targetFiles.filter((f) => f.isUntracked);
    for (const uf of untracked.slice(0, 6)) {
      const fullPath = join(repoRoot, uf.file);
      try {
        if (existsSync(fullPath) && statSync(fullPath).isFile()) {
          const content = readFileSync(fullPath, 'utf-8').slice(0, 2200);
          chunks.push(`【新增文件 ${uf.file}】\n${content}`);
        }
      } catch {}
    }
  }
  const combined = chunks.join('\n\n');
  return combined.length > 14000 ? `${combined.slice(0, 14000)}\n...(其余差异已截断)` : combined;
}

export async function generateAiCommitMessage(repoRoot, isStaged, targetFiles) {
  const filePaths = targetFiles.map((f) => f.file);
  const routeHints = collectRouterTitles(repoRoot, filePaths);
  const diffText = await buildCommitDiffContext(repoRoot, isStaged, targetFiles);

  if (!diffText.trim()) {
    return { message: generateSmartCommitMessage(targetFiles, routeHints, diffText), engine: 'rule' };
  }

  const prompt = `你是资深前端工程助手。当前无工具可用，请根据以下 Git 差异生成规范的中文 Commit Message，并将最终纯文本严格包裹在 <commit> 和 </commit> 标签之间，不要输出任何额外说明或代码块。

规范要求：
1. 标题格式：<type>(<scope>): <动词开头的精炼中文总结>
   空一行后，用 Markdown 列表（- 开头）罗列 2~5 条清晰、具体的技术实现细节（提及关键组件名、函数名、接口名或业务规则）。
2. type 仅限：feat / fix / refactor / perf / style / docs / chore。
3. scope 精准下探到具体业务目录/模块名（如 orderList、userManage、useTable、data-table）；配套的 service 接口或 router 配置归入主业务模块作为细节条目，不要割裂拆标题；若涉及多个独立业务页面可按模块空行拆多标题块或合并为主模块。
4. 页面中文名称必须以提供的路由 meta.title 为准，严禁自行英文直译。
5. 严禁机械罗列文件路径清单。

${routeHints.length ? `【路由 meta.title 参考】\n${routeHints.join('\n')}\n` : ''}
【变更来源】${isStaged ? '暂存区 (staged)' : '工作区 (unstaged + untracked)'}
${diffText}`;

  const candidates = loadCandidateModels();
  const tryModels = candidates.length ? candidates : [''];
  let aiError = '';
  for (const model of tryModels) {
    try {
      const raw = await runAiPrompt(prompt, repoRoot, 20000, model);
      const cleaned = sanitizeCommitMessage(raw);
      if (cleaned) {
        lastWorkingModel = model;
        const shortModel = formatShortModelName(model);
        return { message: cleaned, engine: 'ai', model: shortModel };
      }
      aiError = 'AI 返回格式未匹配';
    } catch (err) {
      aiError = err?.message || 'AI 调用失败';
    }
  }

  return { message: generateSmartCommitMessage(targetFiles, routeHints, diffText), engine: 'rule', aiError };
}

export const aiResolveJobs = new Map();

export function normalizeWsJobKey(p) {
  const norm = resolve(stripWinLongPrefix(uriToPath(String(p || '')))).normalize('NFC').replace(/[/\\]+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

export function parseConflictBlocks(content) {
  const lines = String(content || '').split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (/^<{7}(?:\s|$)/.test(lines[i])) {
      const start = i;
      let mid = -1;
      let end = -1;
      let j = i + 1;
      while (j < lines.length) {
        if (mid === -1 && /^={7}$/.test(lines[j])) {
          mid = j;
        } else if (mid !== -1 && /^>{7}(?:\s|$)/.test(lines[j])) {
          end = j;
          break;
        }
        j += 1;
      }
      if (mid !== -1 && end !== -1) {
        const beforeStart = Math.max(0, start - 12);
        const afterEnd = Math.min(lines.length, end + 13);
        blocks.push({
          id: blocks.length + 1,
          startLine: start,
          endLine: end,
          beforeContext: lines.slice(beforeStart, start).join('\n'),
          afterContext: lines.slice(end + 1, afterEnd).join('\n'),
          rawBlock: lines.slice(start, end + 1).join('\n'),
        });
        i = end + 1;
        continue;
      }
    }
    i += 1;
  }
  return { lines, blocks };
}

export function stripOuterCodeFence(text) {
  const t = String(text || '');
  const m = t.match(/^\s*```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```\s*$/);
  return m ? m[1] : t;
}

export function extractResolvedBlocks(rawOutput, expectedCount) {
  let cleaned = String(rawOutput || '').replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim();
  const map = new Map();
  const re = /<resolved\s+id=["']?(\d+)["']?\s*>\r?\n?([\s\S]*?)\r?\n?<\/resolved>/gi;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    const id = parseInt(m[1], 10);
    const body = stripOuterCodeFence(m[2]);
    map.set(id, body);
  }
  if (map.size !== expectedCount) {
    throw new Error(`AI 返回冲突块数量不匹配（期望 ${expectedCount}，实际 ${map.size}）`);
  }
  return map;
}

export function applyConflictResolutions(lines, blocks, resolvedMap, eol = '\n') {
  const result = [];
  let cursor = 0;
  for (const b of blocks) {
    for (let k = cursor; k < b.startLine; k += 1) {
      result.push(lines[k]);
    }
    const replacement = resolvedMap.get(b.id);
    if (typeof replacement !== 'string') {
      throw new Error(`缺少冲突块 #${b.id} 的解决结果`);
    }
    if (/^<{7}(?:\s|$)|^={7}\r?$|^>{7}(?:\s|$)/m.test(replacement)) {
      throw new Error(`冲突块 #${b.id} 解决结果仍包含冲突标记`);
    }
    if (replacement.length > 0) {
      result.push(...replacement.split(/\r?\n/));
    }
    cursor = b.endLine + 1;
  }
  for (let k = cursor; k < lines.length; k += 1) {
    result.push(lines[k]);
  }
  return result.join(eol);
}

export async function resolveSingleFileWithAi(repoRoot, relFile, model, onSpawn) {
  // Windows 超长路径统一过 fsPath，避免误报「文件不存在」
  const absFile = fsPath(join(repoRoot, relFile));
  if (!existsSync(absFile)) {
    throw new Error(`冲突文件不存在：${relFile}`);
  }
  const rawContent = readFileSync(absFile, 'utf-8');
  const eol = rawContent.includes('\r\n') ? '\r\n' : '\n';
  const { lines, blocks } = parseConflictBlocks(rawContent);
  if (!blocks.length) {
    return { skipped: true };
  }

  const normRelFile = String(relFile || '').replace(/\\/g, '/');
  const isMemoryDoc = normRelFile.startsWith('ai/memory/') && normRelFile.endsWith('.md');
  const conflictDesc = blocks.map((b) => [
    `[CONFLICT ${b.id}]`,
    b.beforeContext ? `--- 上文参考 ---\n${b.beforeContext}` : '',
    `--- 冲突块 ---\n${b.rawBlock}`,
    b.afterContext ? `--- 下文参考 ---\n${b.afterContext}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');

  const prompt = `你是资深软件工程师。当前无工具可用，请解决文件 \`${relFile}\` 中的 Git 合并冲突。
${isMemoryDoc ? '注意：这是团队记忆索引/文档，请做内容级并集保留两边新增条目，不要丢失任何一方条目。\n' : ''}请仔细对比每个冲突块（<<<<<<< 到 >>>>>>>）上下两边代码的语义与上下文，合并出正确的代码。
严格按以下格式输出（先用一句简短中文在 <summary> 中说明解决策略，再输出每一个冲突块的最终替换代码，不要改动非冲突上下文）：
<summary>一句话说明怎么合并/取舍的</summary>
<resolved id="1">
解决后的代码内容
</resolved>

${conflictDesc}`;

  const rawOut = await runAiPrompt(prompt, repoRoot, 45000, model, onSpawn);
  const resolvedMap = extractResolvedBlocks(rawOut, blocks.length);
  const summaryMatch = String(rawOut || '').match(/<summary>\s*([\s\S]*?)\s*<\/summary>/i);
  const summary = summaryMatch ? summaryMatch[1].trim().slice(0, 200) : `已合并 ${blocks.length} 处冲突`;
  const finalContent = applyConflictResolutions(lines, blocks, resolvedMap, eol);
  writeFileSync(absFile, finalContent, 'utf-8');
  const clip = (s) => (s && s.length > 4000 ? `${s.slice(0, 4000)}\n...(已截断)` : String(s || ''));
  const blockDetails = blocks.map((b) => ({
    id: b.id,
    startLine: b.startLine + 1,
    endLine: b.endLine + 1,
    rawBlock: clip(b.rawBlock),
    resolved: clip(resolvedMap.get(b.id) ?? ''),
  }));
  return { skipped: false, resolvedBlocks: blocks.length, summary, blocks: blockDetails };
}

export function serializeAiJob(job) {
  if (!job) return null;
  return {
    status: job.status,
    model: job.model,
    shortName: job.shortName,
    totalFiles: job.totalFiles,
    doneFiles: job.doneFiles,
    currentFile: job.currentFile,
    resolvedFiles: job.resolvedFiles,
    details: job.details || [],
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error || '',
  };
}

export function buildCustomModelsUrl(baseUrl) {
  const raw = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('请先填写自定义 API Base URL');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Base URL 格式无效，请填写完整的 http(s):// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Base URL 仅支持 http:// 或 https:// 协议');
  }
  const stripped = raw
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/messages$/i, '')
    .replace(/\/models$/i, '');
  if (/\/v\d+(?:alpha|beta)?$/i.test(stripped)) return `${stripped}/models`;
  return `${stripped}/v1/models`;
}

export async function fetchCustomProviderModels(customCfg) {
  const cfg = normalizeAiCustomConfig(customCfg);
  const url = buildCustomModelsUrl(cfg.baseUrl);
  const doReq = async (useXApiKey) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('获取模型列表超时')), 12000);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (cfg.protocol === 'anthropic') {
        headers['anthropic-version'] = '2023-06-01';
      }
      if (cfg.apiKey) {
        if (useXApiKey) headers['x-api-key'] = cfg.apiKey;
        else headers.Authorization = `Bearer ${cfg.apiKey}`;
      }
      const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { res, text, json };
    } finally {
      clearTimeout(timer);
    }
  };

  const primaryXApiKey = cfg.protocol === 'anthropic' && cfg.authField === 'ANTHROPIC_API_KEY';
  let { res, text, json } = await doReq(primaryXApiKey);
  if ((res.status === 401 || res.status === 403) && cfg.apiKey) {
    const fallback = await doReq(!primaryXApiKey);
    if (fallback.res.ok) ({ res, text, json } = fallback);
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || text.slice(0, 140) || `HTTP ${res.status}`;
    throw new Error(`获取模型失败 (${res.status}): ${msg}`);
  }
  const rawList = Array.isArray(json?.data)
    ? json.data
    : (Array.isArray(json?.models) ? json.models : (Array.isArray(json) ? json : []));
  const seen = new Set();
  const models = [];
  for (const item of rawList) {
    const id = String(typeof item === 'string' ? item : (item?.id || item?.name || '')).trim().replace(/^models\//, '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName = String(item?.display_name || item?.displayName || '').trim();
    const meta = String(item?.owned_by || item?.type || '').trim();
    models.push({ id, displayName, meta });
  }
  return models;
}

export function get_selectedAiModel(): any { return selectedAiModel; }
export function set_selectedAiModel(v: any): void { selectedAiModel = v; }

export function get_aiPrefState(): any { return aiPrefState; }
export function set_aiPrefState(v: any): void { aiPrefState = v; }

export function get_lastWorkingModel(): any { return lastWorkingModel; }
export function set_lastWorkingModel(v: any): void { lastWorkingModel = v; }
