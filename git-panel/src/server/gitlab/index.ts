import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { NO_HOOKS_ARGS, fetchRemoteBranch, getWorktreesBasic, inferMainRepoFromWorktreePath, runGit } from '../git/core.js';
import { buildExtraPath, findGlabBin, killChildTree, WIN_HIDE_PRELOAD_PATH } from '../platform/runtime.js';
import { readWorktreeConflictMeta, wtPathKey } from '../worktree/deps.js';

export const PROTECTED_REMOTE_BRANCHES = new Set(['master', 'main', 'uat', 'test', 'demo', 'stage', 'pre_prod']);
const PROTECTED_BRANCH_CACHE_TTL_MS = 30 * 60 * 1000;
const protectedBranchCache = new Map<string, number>();

function getProtectedBranchCacheKey(wtPath: string, targetEnv: string): string {
  const mainRoot = inferMainRepoFromWorktreePath(wtPath) || wtPath;
  return `${wtPathKey(mainRoot)}|${String(targetEnv || '').trim()}`;
}

function isKnownProtectedBranch(wtPath: string, targetEnv: string): boolean {
  const key = getProtectedBranchCacheKey(wtPath, targetEnv);
  const at = protectedBranchCache.get(key);
  if (!at) return false;
  if (Date.now() - at > PROTECTED_BRANCH_CACHE_TTL_MS) {
    protectedBranchCache.delete(key);
    return false;
  }
  return true;
}

function rememberProtectedBranch(wtPath: string, targetEnv: string): void {
  protectedBranchCache.set(getProtectedBranchCacheKey(wtPath, targetEnv), Date.now());
}

export function formatPushError(errMsg, targetBranch = '') {
  const raw = String(errMsg || '');
  if (/not allowed to push code to protected branches/i.test(raw)) {
    const label = targetBranch ? `「${targetBranch}」` : '';
    return `受保护分支${label}不允许当前账号直接推送，请推送到临时分支后在 GitLab 提 MR 合入`;
  }
  if (/fetch first|non-fast-forward|Updates were rejected/i.test(raw)) {
    return '远端分支已有新提交（non-fast-forward），请先 Fetch / Pull 或基于最新远端重新合并后再推送';
  }
  return raw;
}

export function parseGitRemoteWebUrl(remoteUrl) {
  const raw = String(remoteUrl || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\.git$/i, '').replace(/\/+$/, '');
  }
  const sshMatch = raw.match(/^git@([^:]+):(.+?)(?:\.git)?$/i);
  if (sshMatch) {
    return `https://${sshMatch[1]}/${sshMatch[2].replace(/\/+$/, '')}`;
  }
  const sshProtoMatch = raw.match(/^ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?$/i);
  if (sshProtoMatch) {
    return `https://${sshProtoMatch[1]}/${sshProtoMatch[2].replace(/\/+$/, '')}`;
  }
  return '';
}

export async function buildGitLabMrNewUrl(repoRoot, sourceBranch, targetBranch) {
  try {
    const { stdout } = await runGit(repoRoot, ['remote', 'get-url', 'origin']);
    const webBase = parseGitRemoteWebUrl(stdout);
    if (!webBase) return '';
    const params = new URLSearchParams();
    params.set('merge_request[source_branch]', sourceBranch);
    if (targetBranch) params.set('merge_request[target_branch]', targetBranch);
    return `${webBase}/-/merge_requests/new?${params.toString()}`;
  } catch {
    return '';
  }
}

export function parseGitLabRemoteInfo(remoteUrl) {
  const raw = String(remoteUrl || '').trim();
  if (!raw) return null;
  let protocol = 'https';
  let host = '';
  let projectPath = '';
  const httpM = raw.match(/^(https?):\/\/(?:[^@/\s]+@)?([^/\s]+)\/(.+?)(?:\.git)?\/?$/i);
  if (httpM) {
    protocol = httpM[1].toLowerCase();
    host = httpM[2];
    projectPath = httpM[3].replace(/\/+$/, '');
  } else {
    const sshM = raw.match(/^git@([^:]+):(.+?)(?:\.git)?\/?$/i);
    if (sshM) {
      host = sshM[1];
      projectPath = sshM[2].replace(/\/+$/, '');
    } else {
      const sshProtoM = raw.match(/^ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?\/?$/i);
      if (sshProtoM) {
        host = sshProtoM[1].replace(/:\d+$/, '');
        projectPath = sshProtoM[2].replace(/\/+$/, '');
      }
    }
  }
  if (!host || !projectPath) return null;
  return { protocol, host, projectPath };
}

let cachedWinRegToken = { ts: 0, value: '' };

function readWindowsRegistryGitLabToken(): string {
  if (process.platform !== 'win32') return '';
  const now = Date.now();
  if (cachedWinRegToken.ts && now - cachedWinRegToken.ts < 300000) {
    return cachedWinRegToken.value;
  }
  const keys = [
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',
  ];
  const varNames = ['GITLAB_TOKEN', 'GL_TOKEN', 'GITLAB_PRIVATE_TOKEN'];
  let found = '';
  for (const key of keys) {
    try {
      // 单次查询整个 Environment 键（最多 2 次而非 6 次），避免未配置时同步阻塞卡顿
      const out = execFileSync('reg.exe', ['query', key], {
        encoding: 'utf-8',
        timeout: 1500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const varName of varNames) {
        const m = String(out || '').match(new RegExp(`^\\s*${varName}\\s+REG_(?:EXPAND_)?SZ\\s+([^\\r\\n]+)$`, 'im'));
        if (m && m[1]?.trim()) {
          found = m[1].trim();
          break;
        }
      }
    } catch {}
    if (found) break;
  }
  cachedWinRegToken = { ts: now, value: found };
  return found;
}

function isUsableConfigToken(val: string): boolean {
  const s = String(val || '').trim();
  if (!s) return false;
  if (/^(keyring|empty|none|null|\*+)$/i.test(s) || /^keyring:/i.test(s)) return false;
  return true;
}

export interface GlabTokenCandidate {
  token: string;
  isOauth2?: boolean;
  fromEnv?: boolean;
}

export function readGlabHostAuth(targetHost) {
  const procEnvToken = String(process.env.GITLAB_TOKEN || process.env.GL_TOKEN || process.env.GITLAB_PRIVATE_TOKEN || '').trim();
  const winRegToken = !procEnvToken ? readWindowsRegistryGitLabToken() : '';
  const envToken = procEnvToken || winRegToken;
  const home = homedir();
  const cfgCandidates = [
    process.env.GLAB_CONFIG_DIR ? join(process.env.GLAB_CONFIG_DIR, 'config.yml') : '',
    process.env.APPDATA ? join(process.env.APPDATA, 'glab-cli', 'config.yml') : '',
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'glab-cli', 'config.yml') : '',
    process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'glab-cli', 'config.yml') : '',
    join(home, '.config', 'glab-cli', 'config.yml'),
  ].filter(Boolean);

  const normHost = String(targetHost || '').toLowerCase();
  const hostNoPort = normHost.replace(/:\d+$/, '');
  for (const cfgPath of cfgCandidates) {
    try {
      if (!existsSync(cfgPath)) continue;
      const raw = readFileSync(cfgPath, 'utf-8');
      const lines = raw.split(/\r?\n/);
      let inHosts = false;
      let hostIndent = -1;
      let curHost = '';
      let matched: any = null;
      let firstEntry: any = null;
      const entries: Record<string, any> = {};
      for (const line of lines) {
        if (/^hosts:\s*(?:#.*)?$/.test(line)) { inHosts = true; hostIndent = -1; continue; }
        if (!inHosts) continue;
        if (!line.trim() || /^\s*#/.test(line)) continue;
        const indentMatch = line.match(/^([ \t]+)/);
        if (!indentMatch) { inHosts = false; curHost = ''; continue; }
        const indentLen = indentMatch[1].replace(/\t/g, '  ').length;
        if (hostIndent < 0) hostIndent = indentLen;
        if (indentLen <= hostIndent) {
          const hm = line.trim().match(/^([^:\s][^]*?):\s*(?:#.*)?$/);
          if (hm) {
            curHost = hm[1].trim().replace(/^['"]|['"]$/g, '');
            entries[curHost] = entries[curHost] || {
              host: curHost,
              token: '',
              apiProtocol: '',
              apiHost: '',
              isOauth2: false,
              useKeyring: false,
            };
            if (!firstEntry) firstEntry = entries[curHost];
          }
          continue;
        }
        if (!curHost) continue;
        const kv = line.trim().match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
        if (!kv) continue;
        const k = kv[1];
        const v = kv[2].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
        if (k === 'token' && isUsableConfigToken(v)) entries[curHost].token = v;
        else if (k === 'api_protocol' && v) entries[curHost].apiProtocol = v;
        else if (k === 'api_host' && v) entries[curHost].apiHost = v;
        else if (k === 'is_oauth2' && /^true$/i.test(v)) entries[curHost].isOauth2 = true;
        else if (k === 'oauth2_refresh_token' && v) entries[curHost].isOauth2 = true;
        else if (k === 'use_keyring' && /^true$/i.test(v)) entries[curHost].useKeyring = true;
      }
      for (const [h, info] of Object.entries(entries)) {
        const lh = h.toLowerCase();
        if (lh === normHost || lh === hostNoPort || lh.replace(/:\d+$/, '') === hostNoPort) {
          matched = info;
          break;
        }
      }
      const nonEmptyEntries = Object.values(entries).filter((e: any) => e.token) as any[];
      const picked = (matched && (matched.token || envToken))
        ? matched
        : (nonEmptyEntries.length === 1 ? nonEmptyEntries[0] : (Object.keys(entries).length === 1 ? firstEntry : null));
      if (picked && (picked.token || envToken)) {
        const candidates: GlabTokenCandidate[] = [];
        if (envToken) {
          candidates.push({ token: envToken, isOauth2: false, fromEnv: true });
        }
        if (picked.token && picked.token !== envToken) {
          candidates.push({ token: picked.token, isOauth2: Boolean(picked.isOauth2), fromEnv: false });
        }
        return {
          token: envToken || picked.token,
          isOauth2: envToken ? false : Boolean(picked.isOauth2),
          useKeyring: Boolean(picked.useKeyring),
          candidates,
          winRegToken,
          apiProtocol: picked.apiProtocol || '',
          apiHost: picked.apiHost || picked.host || '',
        };
      }
    } catch {}
  }
  if (envToken) {
    return {
      token: envToken,
      isOauth2: false,
      useKeyring: false,
      candidates: [{ token: envToken, isOauth2: false, fromEnv: true }],
      winRegToken,
      apiProtocol: '',
      apiHost: '',
    };
  }
  return null;
}

export async function closeGitLabMrsByUrls(
  repoPath: string,
  urls: string[],
): Promise<{ ok: boolean; closed: string[]; failed: Array<{ url: string; error: string }> }> {
  const list = [...new Set((urls || []).map((u) => String(u || '').trim()).filter(Boolean))];
  const closed: string[] = [];
  const failed: Array<{ url: string; error: string }> = [];
  if (!list.length) return { ok: true, closed, failed };

  let remote: any = null;
  let auth: any = null;
  try {
    const { stdout } = await runGit(repoPath, ['remote', 'get-url', 'origin']);
    remote = parseGitLabRemoteInfo(stdout);
    if (remote?.host) auth = readGlabHostAuth(remote.host);
  } catch {}

  for (const url of list) {
    const m = url.match(/\/([^/\s]+\/[^/\s]+?)\/-\/merge_requests\/(\d+)/) || url.match(/\/merge_requests\/(\d+)/);
    const iid = m ? (m[2] || m[1]) : '';
    const projectPath = (m && m[2]) ? m[1] : (remote?.projectPath || '');
    if (!iid) {
      failed.push({ url, error: '无法解析 MR 编号' });
      continue;
    }

    let done = false;
    let errMsg = '';
    if (auth?.token && projectPath) {
      try {
        const uObj = new URL(url);
        const proto = auth.apiProtocol || uObj.protocol.replace(':', '') || remote?.protocol || 'https';
        const host = auth.apiHost || uObj.host || remote?.host;
        const apiUrl = `${proto}://${host}/api/v4/projects/${encodeURIComponent(projectPath)}/merge_requests/${iid}`;
        const buildHeaders = (useBearer: boolean): Record<string, string> => ({
          ...(useBearer ? { Authorization: `Bearer ${auth.token}` } : { 'PRIVATE-TOKEN': auth.token }),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        });
        let resp = await fetch(apiUrl, {
          method: 'PUT',
          headers: buildHeaders(Boolean(auth.isOauth2)),
          body: JSON.stringify({ state_event: 'close' }),
        });
        if (resp.status === 401) {
          resp = await fetch(apiUrl, {
            method: 'PUT',
            headers: buildHeaders(!auth.isOauth2),
            body: JSON.stringify({ state_event: 'close' }),
          });
        }
        if (resp.ok) {
          done = true;
        } else {
          errMsg = `HTTP ${resp.status}`;
        }
      } catch (e: any) {
        errMsg = e?.message || 'API 请求失败';
      }
    }

    if (!done && existsSync(repoPath)) {
      const cliRes = await runGlab(repoPath, ['mr', 'close', String(iid)], 15000);
      if (cliRes.ok) {
        done = true;
      } else if (!errMsg) {
        errMsg = cliRes.output || 'glab mr close 失败';
      }
    }

    if (done) closed.push(url);
    else failed.push({ url, error: errMsg || '关闭失败' });
  }

  return { ok: closed.length > 0 || failed.length === 0, closed, failed };
}

export async function tryAutoCreateAndMergeGitLabApi(wtPath, tempBranch, targetEnv, title): Promise<any> {
  try {
    const { stdout: remoteOut } = await runGit(wtPath, ['remote', 'get-url', 'origin']);
    const remote = parseGitLabRemoteInfo(remoteOut);
    if (!remote) return { created: false, merged: false, mrUrl: '', mrIid: '', error: '', noToken: true };
    const auth = readGlabHostAuth(remote.host);
    const candidates: GlabTokenCandidate[] = auth?.candidates?.length
      ? auth.candidates
      : (auth?.token ? [{ token: auth.token, isOauth2: Boolean(auth.isOauth2) }] : []);
    if (!candidates.length) return { created: false, merged: false, mrUrl: '', mrIid: '', error: '', noToken: true };

    const apiProto = auth.apiProtocol || remote.protocol || 'https';
    const apiHost = auth.apiHost || remote.host;
    const apiBase = `${apiProto}://${apiHost}/api/v4/projects/${encodeURIComponent(remote.projectPath)}`;

    // 展开所有候选鉴权头（优先按 isOauth2 选择 Bearer / PRIVATE-TOKEN，401/invalid_token 时自动切换并尝试下一候选）
    const headerAttempts: Array<{ headers: Record<string, string>; fromEnv?: boolean }> = [];
    for (const c of candidates) {
      const primaryBearer = Boolean(c.isOauth2);
      headerAttempts.push({
        fromEnv: c.fromEnv,
        headers: {
          ...(primaryBearer ? { Authorization: `Bearer ${c.token}` } : { 'PRIVATE-TOKEN': c.token }),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      });
      headerAttempts.push({
        fromEnv: c.fromEnv,
        headers: {
          ...(!primaryBearer ? { Authorization: `Bearer ${c.token}` } : { 'PRIVATE-TOKEN': c.token }),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      });
    }

    let activeHeaders = headerAttempts[0].headers;
    const reqJsonWithHeaders = async (url, reqHeaders: Record<string, string>, init: any = {}) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      try {
        const resp = await fetch(url, { ...init, headers: reqHeaders, signal: ctrl.signal });
        const text = await resp.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch {}
        return { ok: resp.ok, status: resp.status, json, text };
      } finally {
        clearTimeout(timer);
      }
    };
    const reqJson = (url, init: any = {}) => reqJsonWithHeaders(url, activeHeaders, init);

    let mrIid = '';
    let mrUrl = '';
    let createRes: any = null;
    let createErrStr = '';
    let envTokenInvalid = false;

    for (const attemptItem of headerAttempts) {
      activeHeaders = attemptItem.headers;
      createRes = await reqJson(`${apiBase}/merge_requests`, {
        method: 'POST',
        body: JSON.stringify({
          source_branch: tempBranch,
          target_branch: targetEnv,
          title,
          remove_source_branch: true,
        }),
      });
      createErrStr = Array.isArray(createRes.json?.message)
        ? createRes.json.message.join('; ')
        : String(createRes.json?.message || createRes.json?.error || '');

      const isTokenErr = createRes.status === 401 || /invalid_token|token is expired|401 unauthorized/i.test(createErrStr);
      if (isTokenErr) {
        if (attemptItem.fromEnv) envTokenInvalid = true;
        continue;
      }
      break;
    }

    if (createRes?.ok && createRes.json?.iid) {
      mrIid = String(createRes.json.iid);
      mrUrl = String(createRes.json.web_url || '');
    } else if (createRes?.status === 409 || /already exists/i.test(createErrStr)) {
      const listRes = await reqJson(
        `${apiBase}/merge_requests?state=opened&source_branch=${encodeURIComponent(tempBranch)}&target_branch=${encodeURIComponent(targetEnv)}`
      );
      if (listRes.ok && Array.isArray(listRes.json) && listRes.json[0]?.iid) {
        mrIid = String(listRes.json[0].iid);
        mrUrl = String(listRes.json[0].web_url || '');
      }
    }

    if (!mrIid) {
      const isUnauthorized = createRes?.status === 401 || /invalid_token|token is expired|unauthorized/i.test(createErrStr);
      const isForbidden = createRes?.status === 403 && !isUnauthorized;
      return {
        created: false,
        merged: false,
        mrUrl: '',
        mrIid: '',
        isUnauthorized,
        envTokenInvalid,
        winRegToken: auth?.winRegToken || '',
        isForbidden,
        error: createErrStr || `HTTP ${createRes?.status || 'ERR'}`,
      };
    }

    // 对齐 create-mr-batch.js：先等待 1.5s 给 GitLab 异步算 Diff，再最多 7 轮指数退避 + 真理源核验
    const initialDelayMs = 1500;
    const maxRetries = 7;
    let lastMergeErr = '';
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const delay = attempt === 0
        ? initialDelayMs
        : Math.min(Math.round(initialDelayMs * Math.pow(1.6, attempt)), 8000);
      await new Promise((r) => setTimeout(r, delay));

      if (attempt > 0) {
        const detailRes = await reqJson(`${apiBase}/merge_requests/${mrIid}`);
        if (detailRes.ok && detailRes.json) {
          const info = detailRes.json;
          if (!mrUrl && info.web_url) mrUrl = String(info.web_url);
          if (info.state === 'merged') {
            return { created: true, merged: true, mrUrl, mrIid, error: '' };
          }
          if (info.has_conflicts === true || info.merge_status === 'cannot_be_merged' || info.detailed_merge_status === 'conflict') {
            return { created: true, merged: false, mrUrl, mrIid, isConflict: true, error: 'GitLab 检测到分支存在新冲突' };
          }
        }
      }

      const mergeRes = await reqJson(`${apiBase}/merge_requests/${mrIid}/merge`, {
        method: 'PUT',
        body: JSON.stringify({ should_remove_source_branch: true }),
      });
      if (mergeRes.ok || mergeRes.json?.state === 'merged') {
        return { created: true, merged: true, mrUrl: mergeRes.json?.web_url || mrUrl, mrIid, error: '' };
      }
      lastMergeErr = String(mergeRes.json?.message || mergeRes.json?.error || `HTTP ${mergeRes.status}`);
      if (mergeRes.status === 401 || /invalid_token|token is expired/i.test(lastMergeErr)) {
        return { created: true, merged: false, mrUrl, mrIid, isUnauthorized: true, envTokenInvalid, error: lastMergeErr };
      }
      if (mergeRes.status === 403) {
        return { created: true, merged: false, mrUrl, mrIid, isForbidden: true, error: `无权合并受保护分支（${lastMergeErr}）` };
      }
      const isChecking = [405, 406, 409, 422].includes(mergeRes.status)
        || /cannot be merged|checking|unchecked|preparing|not mergeable/i.test(lastMergeErr);
      if (!isChecking) break;
    }

    // 终局核验一次 MR 状态（防超时边缘实际已合入）
    const finalRes = await reqJson(`${apiBase}/merge_requests/${mrIid}`);
    if (finalRes.ok && finalRes.json?.state === 'merged') {
      return { created: true, merged: true, mrUrl: finalRes.json.web_url || mrUrl, mrIid, error: '' };
    }
    return { created: true, merged: false, mrUrl, mrIid, error: lastMergeErr };
  } catch (err) {
    return { created: false, merged: false, mrUrl: '', mrIid: '', error: String(err?.message || '') };
  }
}

export interface GlabRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  output: string;
  code?: string | number;
}

export function formatGlabError(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const msgMatch = s.match(/\{message:\s*\[?([^\]}]+)\]?\}/i);
  if (msgMatch && msgMatch[1]) {
    return msgMatch[1].replace(/['"]/g, '').trim();
  }
  const lines = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l
      && !l.startsWith('Creating merge request')
      && !l.startsWith('Failed to create merge request')
      && !l.startsWith('Run the command again')
      && l !== 'ERROR');
  return lines.join(' ') || s;
}

function isGlabUnavailableResult(res: GlabRunResult): boolean {
  if (res.code === 'ENOENT') return true;
  return /ENOENT|not recognized as an internal or external command|command not found|cannot find the file/i.test(res.output || '');
}

function isGlabTokenErrorText(text: string): boolean {
  return /\b401\b|invalid_token|token is expired|401 unauthorized|not logged in|glab auth login|no token provided|oauth2/i.test(text || '');
}

function isGlabForbiddenErrorText(text: string): boolean {
  if (isGlabTokenErrorText(text)) return false;
  return /\b403\b|403 forbidden|you are not allowed to|insufficient_scope/i.test(text || '');
}

function isGlabConflictErrorText(text: string): boolean {
  return /conflict|Merge conflicts exist|cannot be merged due to conflict|resolve the conflict/i.test(text || '');
}

export async function runGlab(
  cwd,
  args,
  timeoutMs = 30000,
  opts: { stripEnvToken?: boolean; injectToken?: string } = {},
): Promise<GlabRunResult> {
  const bin = findGlabBin();
  const env: Record<string, string | undefined> = { ...process.env, PATH: buildExtraPath() };
  if (opts.stripEnvToken) {
    delete env.GITLAB_TOKEN;
    delete env.GL_TOKEN;
    delete env.GITLAB_PRIVATE_TOKEN;
  } else if (opts.injectToken && !env.GITLAB_TOKEN && !env.GL_TOKEN) {
    env.GITLAB_TOKEN = opts.injectToken;
  }
  return new Promise<GlabRunResult>((resolve) => {
    const onDone = (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        output: `${stdout || ''}\n${stderr || ''}`.trim() || (err ? String(err.message || '') : ''),
        code: err?.code,
      });
    };
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
      // .cmd/.bat 必须经过 cmd.exe，先 chcp 65001 防中文标题/报错乱码，再逐个加引号防止带空格参数被拆散
      const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
      const cmdLine = [quoteWinArg(bin), ...args.map(quoteWinArg)].join(' ');
      execFile(
        'cmd.exe',
        ['/d', '/s', '/c', `"chcp 65001 >nul && ${cmdLine}"`],
        { cwd, timeout: timeoutMs, windowsVerbatimArguments: true, windowsHide: true, env },
        onDone
      );
      return;
    }
    // 直接执行 glab.exe / glab，不经过 shell，避免 Windows 拆散带空格参数和闪黑框
    execFile(bin, args, { cwd, timeout: timeoutMs, windowsHide: true, env }, onDone);
  });
}

export interface ConflictAutoMergeDeps {
  runGlabFn: (cwd: string, args: string[], timeoutMs?: number, opts?: { stripEnvToken?: boolean; injectToken?: string }) => Promise<GlabRunResult>;
  runApiFn: (wtPath: string, tempBranch: string, targetEnv: string, title: string) => Promise<any>;
  resolveGlabCwdFn: (wtPath: string) => Promise<string>;
  hasEnvTokenFn: () => boolean;
  sleepFn?: (ms: number) => Promise<void>;
  initialDelayMs?: number;
  maxRetries?: number;
}

/**
 * 解冲突临时分支自动创建并合并 MR 核心编排（对齐 create-mr-batch.js）：
 * 1. 优先直接走 glab CLI（原生支持 Windows Keyring、OAuth2 自动刷新、注册表 Path），
 *    若进程环境变量里的过期 GITLAB_TOKEN 覆盖了 glab 自身凭据导致 401，自动剥离环境变量重试一次；
 * 2. 仅在 glab 不可用（未安装/找不到）或 glab 未登录/鉴权失败时，降级到纯 Node REST API v4；
 * 3. 若两端都失败，优先透传 glab 的真实报错，避免被 REST API 的 bare invalid_token 掩盖。
 */
export async function resolveConflictAutoMergeFlow(
  wtPath: string,
  tempBranch: string,
  targetEnv: string,
  title: string,
  deps: ConflictAutoMergeDeps,
): Promise<any> {
  const sleep = deps.sleepFn || ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const initialDelayMs = deps.initialDelayMs ?? 700;
  const maxRetries = deps.maxRetries ?? 8;
  const glabCwd = await deps.resolveGlabCwdFn(wtPath);

  let glabOpts: { stripEnvToken?: boolean } = {};
  let glabUnavailable = false;
  let glabAuthFailed = false;
  let glabCreated = false;
  let mrUrl = '';
  let mrIid = '';
  let glabError = '';

  const runGlabWithEnvRetry = async (args: string[], timeoutMs: number): Promise<GlabRunResult> => {
    let res = await deps.runGlabFn(glabCwd, args, timeoutMs, glabOpts);
    if (!res.ok && !glabOpts.stripEnvToken && deps.hasEnvTokenFn() && isGlabTokenErrorText(res.output)) {
      glabOpts = { stripEnvToken: true };
      res = await deps.runGlabFn(glabCwd, args, timeoutMs, glabOpts);
    }
    return res;
  };

  // 1. 优先直接走 glab CLI 创建 MR（与 create-mr-batch.js 保持完全一致）
  const createArgs = [
    'mr', 'create',
    '--source-branch', tempBranch,
    '--target-branch', targetEnv,
    '--title', title,
    '--yes',
  ];
  const createRes = await runGlabWithEnvRetry(createArgs, 30000);
  if (createRes.ok) {
    glabCreated = true;
    const urlMatch = createRes.output.match(/https?:\/\/[^\s]+/);
    const iidMatch = createRes.output.match(/\/merge_requests\/(\d+)/) || createRes.output.match(/!(\d+)/);
    mrUrl = urlMatch ? urlMatch[0] : '';
    mrIid = iidMatch ? iidMatch[1] : '';
  } else if (/(?:Another open[\s\S]*merge request already exists|already exists for this source branch|已存在)/i.test(createRes.output)) {
    glabCreated = true;
    const iidMatch = createRes.output.match(/!(\d+)/) || createRes.output.match(/\/merge_requests\/(\d+)/);
    mrIid = iidMatch ? iidMatch[1] : '';
    const urlMatch = createRes.output.match(/https?:\/\/[^\s]+/);
    mrUrl = urlMatch ? urlMatch[0] : '';
  } else if (isGlabUnavailableResult(createRes)) {
    glabUnavailable = true;
    glabError = formatGlabError(createRes.output) || '未检测到 glab CLI';
  } else if (isGlabTokenErrorText(createRes.output)) {
    glabAuthFailed = true;
    glabError = formatGlabError(createRes.output);
  } else {
    glabError = formatGlabError(createRes.output) || 'glab 创建 MR 失败';
    return {
      created: false,
      merged: false,
      mrUrl,
      mrIid,
      isForbidden: isGlabForbiddenErrorText(createRes.output),
      error: glabError,
    };
  }

  if (!glabUnavailable && !glabAuthFailed) {
    if (!mrIid) {
      const qUrl = `projects/:id/merge_requests?state=opened&source_branch=${encodeURIComponent(tempBranch)}&target_branch=${encodeURIComponent(targetEnv)}`;
      const listRes = await runGlabWithEnvRetry(['api', qUrl], 15000);
      if (listRes.ok) {
        try {
          const arr = JSON.parse(listRes.stdout);
          if (Array.isArray(arr) && arr[0]?.iid) {
            mrIid = String(arr[0].iid);
            if (!mrUrl && arr[0].web_url) mrUrl = String(arr[0].web_url);
          }
        } catch {}
      }
    }

    const mergeTarget = mrIid || tempBranch;
    let lastMergeOut = '';
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const delay = attempt === 0
        ? initialDelayMs
        : Math.min(Math.round(initialDelayMs * Math.pow(1.6, attempt)), 8000);
      await sleep(delay);

      if (attempt > 0 && mrIid) {
        const detailRes = await runGlabWithEnvRetry(['api', `projects/:id/merge_requests/${mrIid}`], 15000);
        if (detailRes.ok) {
          try {
            const info = JSON.parse(detailRes.stdout);
            if (!mrUrl && info.web_url) mrUrl = String(info.web_url);
            if (info.state === 'merged') {
              return { created: true, merged: true, mrUrl, mrIid, error: '' };
            }
            if (info.has_conflicts === true || info.merge_status === 'cannot_be_merged' || info.detailed_merge_status === 'conflict') {
              return { created: true, merged: false, mrUrl, mrIid, isConflict: true, error: 'GitLab 检测到分支存在新冲突' };
            }
          } catch {}
        }
      }

      let mergeRes = await runGlabWithEnvRetry(['mr', 'merge', mergeTarget, '--yes', '--auto-merge=false'], 30000);
      if (!mergeRes.ok && /unknown flag|bad flag/i.test(mergeRes.output)) {
        mergeRes = await runGlabWithEnvRetry(['mr', 'merge', mergeTarget, '--yes'], 30000);
      }
      if (mergeRes.ok) {
        return { created: true, merged: true, mrUrl, mrIid, error: '' };
      }
      lastMergeOut = mergeRes.output || '';
      if (isGlabConflictErrorText(lastMergeOut)) {
        return { created: true, merged: false, mrUrl, mrIid, isConflict: true, error: 'GitLab 检测到分支存在新冲突' };
      }
      const isAsyncChecking = /\b(422|405|406|409)\b|cannot be merged|checking|unchecked|preparing|not mergeable yet/i.test(lastMergeOut);
      if (!isAsyncChecking) {
        if (isGlabTokenErrorText(lastMergeOut)) {
          glabAuthFailed = true;
          glabError = formatGlabError(lastMergeOut);
        }
        break;
      }
    }

    if (mrIid) {
      const finalRes = await runGlabWithEnvRetry(['api', `projects/:id/merge_requests/${mrIid}`], 15000);
      if (finalRes.ok) {
        try {
          const info = JSON.parse(finalRes.stdout);
          if (info.state === 'merged') {
            return { created: true, merged: true, mrUrl: info.web_url || mrUrl, mrIid, error: '' };
          }
        } catch {}
      }
    }

    if (!glabAuthFailed) {
      return {
        created: glabCreated,
        merged: false,
        mrUrl,
        mrIid,
        isForbidden: isGlabForbiddenErrorText(lastMergeOut),
        error: formatGlabError(lastMergeOut) || 'glab 自动合并未成功',
      };
    }
  }

  // 2. 仅当 glab 不可用（未安装/找不到）或 glab 鉴权失败时，降级尝试纯 Node REST API v4
  const apiRes = await deps.runApiFn(wtPath, tempBranch, targetEnv, title).catch((e) => ({
    created: false,
    merged: false,
    mrUrl: '',
    mrIid: '',
    error: String(e?.message || ''),
  }));
  if (apiRes.merged || apiRes.isConflict) {
    return apiRes;
  }
  return {
    created: Boolean(glabCreated || apiRes.created),
    merged: false,
    mrUrl: mrUrl || apiRes.mrUrl || '',
    mrIid: mrIid || apiRes.mrIid || '',
    isForbidden: Boolean(apiRes.isForbidden && !apiRes.isUnauthorized),
    // 优先透传 glab 真实报错，避免被 REST API 的 bare invalid_token 掩盖
    error: (!glabUnavailable && glabError) ? glabError : (apiRes.error || glabError || '自动创建/合并 MR 失败'),
  };
}

export async function tryAutoCreateAndMergeGlabMr(wtPath, tempBranch, targetEnv, title) {
  return resolveConflictAutoMergeFlow(wtPath, tempBranch, targetEnv, title, {
    runGlabFn: runGlab,
    runApiFn: tryAutoCreateAndMergeGitLabApi,
    resolveGlabCwdFn: async (p) => {
      const inferred = inferMainRepoFromWorktreePath(p);
      if (inferred && existsSync(inferred)) return inferred;
      const worktrees = await getWorktreesBasic(p).catch(() => []);
      return (worktrees[0]?.path && existsSync(worktrees[0].path))
        ? worktrees[0].path
        : p;
    },
    hasEnvTokenFn: () => Boolean(
      String(process.env.GITLAB_TOKEN || process.env.GL_TOKEN || process.env.GITLAB_PRIVATE_TOKEN || '').trim(),
    ),
  });
}

export async function syncConflictWorktreeWithRemote(wtPath, targetEnv) {
  await fetchRemoteBranch(wtPath, `origin/${targetEnv}`).catch(() =>
    runGit(wtPath, ['fetch', 'origin', targetEnv], 30000),
  );
  const alreadyMerged = await runGit(wtPath, ['merge-base', '--is-ancestor', 'HEAD', `origin/${targetEnv}`])
    .then(() => true)
    .catch(() => false);
  if (alreadyMerged) return { alreadyMerged: true, mergedRemote: false };

  const remoteIncluded = await runGit(wtPath, ['merge-base', '--is-ancestor', `origin/${targetEnv}`, 'HEAD'])
    .then(() => true)
    .catch(() => false);
  if (remoteIncluded) return { alreadyMerged: false, mergedRemote: false };

  const stRes = await runGit(wtPath, ['status', '--porcelain=v1']).catch(() => ({ stdout: 'dirty' }));
  const gdRes = await runGit(wtPath, ['rev-parse', '--git-dir']).catch(() => ({ stdout: '' }));
  const gdRaw = gdRes.stdout.trim();
  const gdAbs = gdRaw ? (isAbsolute(gdRaw) ? gdRaw : join(wtPath, gdRaw)) : '';
  const isMergingNow = Boolean(gdAbs && existsSync(join(gdAbs, 'MERGE_HEAD')));
  if (String(stRes.stdout || '').trim() || isMergingNow) {
    return { alreadyMerged: false, mergedRemote: false, dirty: true };
  }

  try {
    await runGit(
      wtPath,
      [
        ...NO_HOOKS_ARGS,
        'merge',
        '--no-edit',
        '-m',
        `Merge remote-tracking branch 'origin/${targetEnv}' into ${targetEnv}`,
        `origin/${targetEnv}`,
      ],
      60000,
    );
    return { alreadyMerged: false, mergedRemote: true };
  } catch (mergeErr) {
    const mergingAfter = Boolean(gdAbs && existsSync(join(gdAbs, 'MERGE_HEAD')));
    if (mergingAfter) {
      const err: any = new Error(
        `远端 origin/${targetEnv} 在解冲突期间有新提交，自动拉取合并时产生新冲突，请点击「AI 解决冲突」后再推送`,
      );
      err.isNewConflict = true;
      throw err;
    }
    throw mergeErr;
  }
}

export interface ConflictPushResult {
  ok: boolean;
  alreadyMerged?: boolean;
  usedMrFallback: boolean;
  mrCreated?: boolean;
  mrMerged: boolean;
  mrIid?: string;
  mrUrl?: string;
  mrError?: string;
  tempBranch?: string;
  syncedRemote: boolean;
  targetEnv: string;
  needsBackgroundFetchPrune?: boolean;
}

export async function pushConflictWorktreeWithMrFallback(wtPath, targetEnv): Promise<ConflictPushResult> {
  const MAX_SYNC_RETRIES = 2;
  let syncedRemote = false;

  const runProtectedMrFallback = async (): Promise<ConflictPushResult> => {
    // 受保护分支走临时分支建 MR 前，先检查远端目标分支是否前进并自动合入，避免推上去的 MR 因新提交冲突失败
    const preSync = await syncConflictWorktreeWithRemote(wtPath, targetEnv).catch((syncErr) => {
      if (syncErr?.isNewConflict) throw syncErr;
      return { alreadyMerged: false, mergedRemote: false };
    });
    if (preSync.alreadyMerged) {
      return { ok: true, alreadyMerged: true, usedMrFallback: false, mrMerged: false, syncedRemote, targetEnv };
    }
    if (preSync.mergedRemote) syncedRemote = true;

    const tempBranch = basename(wtPath) || `resolve-${targetEnv}-${Date.now()}`;
    const canForceTemp = tempBranch !== targetEnv && !PROTECTED_REMOTE_BRANCHES.has(tempBranch);
    const pushTempArgs = canForceTemp
      ? ['push', '--force', 'origin', `HEAD:refs/heads/${tempBranch}`]
      : ['push', 'origin', `HEAD:refs/heads/${tempBranch}`];
    await runGit(wtPath, pushTempArgs, 60000);
    const meta = await readWorktreeConflictMeta(wtPath).catch(() => null);
    const mrTitle = meta?.sourceBranch
      ? `Merge branch '${meta.sourceBranch}' into ${targetEnv}`
      : `Merge ${tempBranch} into ${targetEnv}`;

    const glabRes = await tryAutoCreateAndMergeGlabMr(wtPath, tempBranch, targetEnv, mrTitle).catch((e) => ({
      created: false,
      merged: false,
      mrUrl: '',
      mrIid: '',
      error: String(e?.message || ''),
    }));

    if (glabRes.merged) {
      // 不在即将销毁的临时工作树里同步阻塞执行全仓 fetch --prune（避免 2~4s 卡顿与 Windows 目录句柄锁冲突），
      // 交由主仓后台异步任务错峰刷新远端引用
      return {
        ok: true,
        usedMrFallback: true,
        mrCreated: true,
        mrMerged: true,
        mrIid: glabRes.mrIid,
        mrUrl: glabRes.mrUrl,
        tempBranch,
        syncedRemote,
        targetEnv,
        needsBackgroundFetchPrune: true,
      };
    }

    const mrUrl = glabRes.mrUrl || await buildGitLabMrNewUrl(wtPath, tempBranch, targetEnv);
    // 不再后台强行拉起浏览器（避免打断工作流与 Windows 闪窗），前端横幅已提供「打开 GitLab 建/合并 MR」按钮
    return {
      ok: true,
      usedMrFallback: true,
      mrCreated: glabRes.created,
      mrMerged: false,
      mrIid: glabRes.mrIid,
      mrError: String(glabRes.error || '').split(/\r?\n/)[0].slice(0, 140),
      tempBranch,
      syncedRemote,
      targetEnv,
      mrUrl,
    };
  };

  // 若近期已确认该环境分支受保护，跳过必然被拒的直推往返，直接走受保护分支 MR 合入链路
  if (isKnownProtectedBranch(wtPath, targetEnv)) {
    return await runProtectedMrFallback();
  }

  for (let attempt = 0; attempt <= MAX_SYNC_RETRIES; attempt += 1) {
    try {
      await runGit(wtPath, ['push', 'origin', `HEAD:refs/heads/${targetEnv}`], 60000);
      return { ok: true, usedMrFallback: false, mrMerged: false, syncedRemote, targetEnv };
    } catch (pushErr) {
      const rawMsg = String(pushErr?.message || '');

      // 远端目标分支在解冲突期间有新提交（non-fast-forward）：在 detached HEAD 解冲突工作树里自动拉取并合入最新远端后重试推送
      if (/fetch first|non-fast-forward|Updates were rejected/i.test(rawMsg)) {
        const syncRes = await syncConflictWorktreeWithRemote(wtPath, targetEnv);
        if (syncRes.alreadyMerged) {
          return { ok: true, alreadyMerged: true, usedMrFallback: false, mrMerged: false, syncedRemote, targetEnv };
        }
        if (syncRes.mergedRemote && attempt < MAX_SYNC_RETRIES) {
          syncedRemote = true;
          continue;
        }
        throw pushErr;
      }

      if (!/not allowed to push code to protected branches/i.test(rawMsg)) {
        throw pushErr;
      }

      rememberProtectedBranch(wtPath, targetEnv);
      return await runProtectedMrFallback();
    }
  }
  throw new Error(`推送到 origin/${targetEnv} 失败：远端分支持续有新提交，请稍后重试`);
}

export function resolvePushArgs(curState) {
  const up = String(curState.upstream || '');
  const upBranch = up.includes('/') ? up.split('/').slice(1).join('/') : up;
  const curInfo = (curState.localBranches || []).find((b) => b.name === curState.currentBranch);
  const isGone = Boolean(curInfo?.gone);
  const needsPublish = !up || isGone || upBranch !== curState.currentBranch;
  return {
    needsPublish,
    args: needsPublish ? ['push', '-u', 'origin', curState.currentBranch] : ['push'],
  };
}

export function stripAnsi(s) {
  return String(s || '')
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    .replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

function appendOutputWithCarriageReturn(prev: string, rawChunk: string): string {
  const normalized = stripAnsi(rawChunk).replace(/\r\n/g, '\n');
  if (!normalized.includes('\r')) {
    return prev + normalized;
  }
  let out = prev;
  const parts = normalized.split('\r');
  out += parts[0];
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i];
    if (seg === '' && i === parts.length - 1) continue;
    const lastNl = out.lastIndexOf('\n');
    const prefix = lastNl >= 0 ? out.slice(0, lastNl + 1) : '';
    out = prefix + seg;
  }
  return out;
}

interface ResolvedJenkinsMeta {
  host: string;
  username: string;
  token: string;
  jobName: string;
  viewName: string;
  webUrl: string;
}

function resolveJenkinsMeta(
  repoRoot: string,
  scriptPath: string | undefined,
  env: string,
): { ok: boolean; meta?: ResolvedJenkinsMeta; error?: string; partial?: Partial<ResolvedJenkinsMeta> } {
  const cleanEnv = String(env || '').trim();
  const scriptRoot = scriptPath ? resolve(dirname(scriptPath), '..') : '';
  const mainRepoRoot = repoRoot ? inferMainRepoFromWorktreePath(repoRoot) : '';
  const homeDir = homedir();
  const cfgCandidates = [...new Set([
    scriptRoot ? join(scriptRoot, '.jenkins.local.json') : '',
    repoRoot ? join(repoRoot, '.jenkins.local.json') : '',
    mainRepoRoot ? join(mainRepoRoot, '.jenkins.local.json') : '',
    homeDir ? join(homeDir, '.jenkins.local.json') : '',
  ].filter(Boolean))];

  let cfg: { host?: string; username?: string; token?: string; apiToken?: string; jobMap?: Record<string, string> } | null = null;
  for (const p of cfgCandidates) {
    if (!existsSync(p)) continue;
    try {
      const raw = readFileSync(p, 'utf-8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.token || parsed.apiToken)) {
        cfg = parsed;
        break;
      }
    } catch {}
  }

  let scriptContent = '';
  if (scriptPath && existsSync(scriptPath)) {
    try { scriptContent = readFileSync(scriptPath, 'utf-8').replace(/^\uFEFF/, ''); } catch {}
  }

  let host = String(cfg?.host || '').trim().replace(/\/+$/, '');
  if (!host && scriptContent) {
    const hm = scriptContent.match(/JENKINS_DEFAULT_HOST\s*=\s*['"]([^'"]+)['"]/);
    if (hm) host = hm[1].trim().replace(/\/+$/, '');
  }

  const escEnv = cleanEnv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let jobName = '';
  let viewName = '';
  let webUrl = '';
  const customJob = cfg?.jobMap?.[cleanEnv];
  if (customJob) {
    const jm = String(customJob).match(/\/job\/([^/]+)/);
    jobName = jm ? jm[1] : String(customJob).replace(/^\/+|\/+$/g, '');
  }
  if (scriptContent && cleanEnv) {
    const specMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bname\\s*:\\s*['"]([^'"]+)['"]`));
    if (!jobName && specMatch) jobName = specMatch[1].trim();
    const viewMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bview\\s*:\\s*['"]([^'"]+)['"]`));
    if (viewMatch) viewName = viewMatch[1].trim();
    const webMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bwebUrl\\s*:\\s*['"]([^'"]+)['"]`));
    if (webMatch) webUrl = webMatch[1].trim();
  }
  if (!webUrl && host && jobName) {
    webUrl = viewName
      ? `${host}/view/${encodeURIComponent(viewName)}/job/${encodeURIComponent(jobName)}/`
      : `${host}/job/${encodeURIComponent(jobName)}/`;
  }

  if (!cfg) {
    return { ok: false, error: '未找到本地 Jenkins 凭据 (.jenkins.local.json)', partial: { host, jobName, viewName, webUrl } };
  }
  if (!host) {
    return { ok: false, error: '未配置 Jenkins 服务地址 (host)', partial: { host, jobName, viewName, webUrl } };
  }
  const username = String(cfg.username || '').replace(/[\r\n]+/g, '').trim();
  const token = String(cfg.token || cfg.apiToken || '').replace(/[\r\n]+/g, '').trim();
  if (!username || !token) {
    return { ok: false, error: 'Jenkins 凭据缺少 username 或 token', partial: { host, jobName, viewName, webUrl } };
  }
  return { ok: true, meta: { host, username, token, jobName, viewName, webUrl } };
}

export function resolveJenkinsWebUrl(
  repoRoot: string,
  scriptPath: string | undefined,
  env: string,
  buildNumber?: string,
): string {
  const res = resolveJenkinsMeta(repoRoot, scriptPath, env);
  const info = res.ok ? res.meta : res.partial;
  if (!info) return '';
  const num = String(buildNumber || '').trim();
  if (num && info.webUrl) {
    return `${info.webUrl.replace(/\/+$/, '')}/${encodeURIComponent(num)}/`;
  }
  if (num && info.host && info.jobName) {
    return info.viewName
      ? `${info.host}/view/${encodeURIComponent(info.viewName)}/job/${encodeURIComponent(info.jobName)}/${encodeURIComponent(num)}/`
      : `${info.host}/job/${encodeURIComponent(info.jobName)}/${encodeURIComponent(num)}/`;
  }
  return info.webUrl || '';
}

export function parseJenkinsBuildsFromJob(job: any) {
  const text = String(job?.output || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const states = new Map<string, {
    state: 'queued' | 'building' | 'success' | 'aborted' | 'error' | 'timeout';
    detail: string;
    queueId?: string;
    buildNumber?: string;
    url?: string;
  }>();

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
    if (env) {
      states.set(env, {
        state: 'queued',
        detail: queueId ? `已进入构建队列 (#${queueId})` : '已进入构建队列',
        queueId,
      });
    }
  }
  const triggerErrRe = /正在触发\s*\[([^\]]+)\](?:\s*\([^)]*\))?\s*构建\.\.\.\s*❌\s*触发失败([^\n]*)/g;
  while ((m = triggerErrRe.exec(text)) !== null) {
    const env = (m[1] || '').trim();
    if (env) {
      states.set(env, { state: 'error', detail: `触发失败${(m[2] || '').trim()}` });
    }
  }
  const statusRe = /\[([^\]\n:]+):\s*(排队中|正在构建|构建成功|构建失败|排队已取消|触发失败)([^\]\n]*)\]/g;
  while ((m = statusRe.exec(text)) !== null) {
    const env = (m[1] || '').trim();
    const kw = (m[2] || '').trim();
    const tail = (m[3] || '').trim();
    if (!env) continue;
    let state: 'queued' | 'building' | 'success' | 'aborted' | 'error' | 'timeout' = 'building';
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

  const dismissed: Set<string> = job?.dismissedJenkinsEnvs instanceof Set ? job.dismissedJenkinsEnvs : new Set();
  const list = [];
  for (const [env, info] of states.entries()) {
    if (dismissed.has(env)) continue;
    let finalState = info.state;
    let finalDetail = info.detail;
    const isOngoing = info.state === 'queued' || info.state === 'building';
    if (isOngoing && !job.running) {
      if (job.jenkinsTimedOut) {
        finalState = 'timeout';
        finalDetail = info.buildNumber
          ? `监控超时 (#${info.buildNumber})，请前往 Jenkins 查看进度`
          : '监控超时，请前往 Jenkins 查看进度';
      } else if (/已跳过终端实时监控/.test(text)) {
        finalState = 'timeout';
        finalDetail = info.buildNumber
          ? `已转后台 (#${info.buildNumber})，请前往 Jenkins 查看进度`
          : '已转后台，请前往 Jenkins 查看进度';
      }
    }
    const url = resolveJenkinsWebUrl(job.repoRoot, job.scriptPath, env, info.buildNumber);
    list.push({
      id: `${job.id}:${env}`,
      jobId: job.id,
      repoRoot: job.repoRoot,
      env,
      state: finalState,
      detail: finalDetail,
      queueId: info.queueId,
      buildNumber: info.buildNumber,
      url: url || undefined,
      startedAt: Number(job.jenkinsStartedAt || job.startedAt || Date.now()),
      finishedAt: job.running ? undefined : Number(job.finishedAt || Date.now()),
      active: Boolean(job.running && (finalState === 'queued' || finalState === 'building')),
    });
  }
  return list;
}

export function getJenkinsBuildsForRepo(repoRoot: string) {
  const norm = resolve(String(repoRoot || '')).toLowerCase();
  const mainNorm = resolve(inferMainRepoFromWorktreePath(repoRoot) || repoRoot).toLowerCase();
  const result = [];
  for (const job of mrJobs.values()) {
    if (!job.inJenkinsPhase) continue;
    const jNorm = resolve(String(job.repoRoot || '')).toLowerCase();
    const jMain = resolve(inferMainRepoFromWorktreePath(job.repoRoot) || job.repoRoot).toLowerCase();
    if (jNorm !== norm && jMain !== mainNorm) continue;
    result.push(...parseJenkinsBuildsFromJob(job));
  }
  // 最新的排在前面
  result.sort((a, b) => Number(b.active) - Number(a.active) || b.startedAt - a.startedAt);
  return result;
}

export function dismissJenkinsBuild(jobId: string, env: string): boolean {
  const job = mrJobs.get(String(jobId || ''));
  if (!job) return false;
  if (!(job.dismissedJenkinsEnvs instanceof Set)) {
    job.dismissedJenkinsEnvs = new Set();
  }
  if (env) {
    job.dismissedJenkinsEnvs.add(String(env).trim());
    return true;
  }
  return false;
}

export const mrJobs = new Map();

export let nextMrJobId = 1;

const MR_PHASE_TIMEOUT_MS = 180000;
const JENKINS_WATCH_TIMEOUT_MS = 300000; // 5 分钟，超时后提示前往 Jenkins 页面查看进度，不报错

export function spawnMrJob({
  repoRoot,
  scriptPath,
  pkg,
  sourceBranch,
  targets,
  autoMerge,
  toMaster,
  jenkins,
  title,
  onFinish,
}: {
  repoRoot: string;
  scriptPath: string;
  pkg: string;
  sourceBranch: string;
  targets: string[];
  autoMerge?: boolean;
  toMaster?: boolean;
  jenkins?: boolean;
  title?: string;
  onFinish?: (jobId: string) => void;
}) {
  const scriptArgs = [
    scriptPath,
    '--pkg', pkg,
    '--targets', targets.join(','),
    autoMerge !== false ? '--auto-merge' : '--no-merge',
    toMaster ? '--to-master' : '--no-master',
  ];
  if (sourceBranch) scriptArgs.push('--source', sourceBranch);
  if (!jenkins) scriptArgs.push('--no-jenkins');
  if (title) scriptArgs.push('--title', title);

  // Windows 下 windowsHide 不会自动继承到脚本内部再派生的子进程（powershell/cmd/git/glab），
  // 通过 -r 注入轻量 preload 给 child_process 统一默认补上 windowsHide: true，彻底消除建 MR 闪黑框
  const args = (process.platform === 'win32' && existsSync(WIN_HIDE_PRELOAD_PATH))
    ? ['-r', WIN_HIDE_PRELOAD_PATH, ...scriptArgs]
    : scriptArgs;

  const jobId = `mr_${Date.now()}_${nextMrJobId++}`;
  const job = {
    id: jobId,
    repoRoot,
    scriptPath,
    running: true,
    code: null as number | null,
    output: '',
    waitingConflictChoice: false,
    waitingJenkinsChoice: false,
    jenkinsChoices: [] as Array<{ index: string; env: string }>,
    pendingPrompt: '',
    promptTimer: null as any,
    child: null as any,
    timer: null as any,
    inJenkinsPhase: false,
    mrPhaseDone: false,
    jenkinsTimedOut: false,
    startedAt: Date.now(),
    jenkinsStartedAt: 0,
    finishedAt: 0,
    dismissedJenkinsEnvs: new Set<string>(),
  };

  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PATH: buildExtraPath(),
      FORCE_COLOR: '0',
      NO_COLOR: '1',
    },
  });
  job.child = child;

  const answeredPrompts = new Set();
  let finishNotified = false;
  const notifyFinish = () => {
    if (finishNotified) return;
    finishNotified = true;
    try {
      onFinish?.(jobId);
    } catch {}
  };
  const clearPromptState = () => {
    clearTimeout(job.promptTimer);
    job.promptTimer = null;
    job.pendingPrompt = '';
    job.waitingConflictChoice = false;
    job.waitingJenkinsChoice = false;
    job.jenkinsChoices = [];
  };

  const enterJenkinsPhaseIfNeeded = () => {
    if (job.inJenkinsPhase) return;
    if (/正在触发\s*\[[^\]]+\](?:\s*\([^)]*\))?\s*构建\.\.\.|Jenkins 实时构建监控/.test(job.output)) {
      job.inJenkinsPhase = true;
      job.mrPhaseDone = true;
      job.jenkinsStartedAt = Date.now();
      clearTimeout(job.timer);
      job.timer = setTimeout(() => {
        if (!job.running) return;
        job.jenkinsTimedOut = true;
        const builds = parseJenkinsBuildsFromJob(job);
        const ongoing = builds.filter((b) => b.state === 'queued' || b.state === 'building' || b.state === 'timeout');
        const linkLines = ongoing
          .filter((b) => b.url)
          .map((b) => `   • ${b.env}${b.buildNumber ? ` #${b.buildNumber}` : ''}: ${b.url}`);
        job.output += `\n⏳ Jenkins 构建监控已超过 ${Math.round(JENKINS_WATCH_TIMEOUT_MS / 60000)} 分钟，Jenkins 仍在服务器后台继续构建，请前往 Jenkins 页面查看进度${linkLines.length ? `：\n${linkLines.join('\n')}` : ''}\n`;
        killChildTree(child);
        job.running = false;
        job.code = 0;
        job.finishedAt = Date.now();
        clearPromptState();
        notifyFinish();
      }, JENKINS_WATCH_TIMEOUT_MS);
    }
  };

  const append = (chunk) => {
    job.output = appendOutputWithCarriageReturn(job.output, chunk.toString('utf-8'));
    if (job.output.length > 200000) {
      job.output = job.output.slice(-180000);
    }
    clearPromptState();
    enterJenkinsPhaseIfNeeded();
    const tail = job.output.slice(-300);
    if (!answeredPrompts.has('title') && /请输入 MR 标题[^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add('title');
      try { child.stdin.write(`${title || ''}\n`); } catch {}
      return;
    }
    if (!answeredPrompts.has('desc') && /请输入 MR 描述[^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add('desc');
      try { child.stdin.write('\n'); } catch {}
      return;
    }
    const lastNewline = job.output.lastIndexOf('\n');
    const lastLine = (lastNewline >= 0 ? job.output.slice(lastNewline + 1) : job.output).trim();
    if (jenkins && !answeredPrompts.has('jenkins') && /请选择需要构建的环境[^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add('jenkins');
      const secIdx = job.output.lastIndexOf('已就绪构建环境:');
      const section = secIdx >= 0 ? job.output.slice(secIdx) : job.output.slice(-1500);
      const choices = [];
      for (const m of section.matchAll(/^\s*\[(\d+)\]\s+([a-zA-Z0-9_-]+)/gm)) {
        choices.push({ index: m[1], env: m[2] });
      }
      job.waitingJenkinsChoice = true;
      job.jenkinsChoices = choices;
      job.pendingPrompt = lastLine || '请选择需要构建的环境 [勾选分支/跳过构建]:';
      return;
    }
    if (!answeredPrompts.has('conflict') && /是否需要关闭冲突 MR[？?][^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add('conflict');
      job.waitingConflictChoice = true;
      job.pendingPrompt = lastLine || '是否需要关闭冲突 MR？[输入序号/直接回车跳过关闭]:';
      return;
    }
    if (lastLine && /[:：?？]$/.test(lastLine) && /(输入|选择|回车|是否|Token|用户名|密码|序号)/i.test(lastLine)) {
      job.promptTimer = setTimeout(() => {
        if (!job.running) return;
        job.pendingPrompt = lastLine;
      }, 150);
    }
  };

  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('error', (err) => {
    job.output += `\n❌ 启动失败: ${err.message}\n`;
    job.running = false;
    job.code = -1;
    job.finishedAt = Date.now();
    clearPromptState();
    clearTimeout(job.timer);
    notifyFinish();
  });
  child.on('close', (code) => {
    if (!job.jenkinsTimedOut) {
      job.running = false;
      job.code = code ?? 0;
      job.finishedAt = Date.now();
    }
    clearPromptState();
    clearTimeout(job.timer);
    notifyFinish();
  });

  job.timer = setTimeout(() => {
    if (!job.running) return;
    job.output += '\n[超时] 脚本运行超过 180 秒已终止\n';
    killChildTree(child);
    job.running = false;
    job.code = -1;
    job.finishedAt = Date.now();
    notifyFinish();
  }, MR_PHASE_TIMEOUT_MS);

  mrJobs.set(jobId, job);
  // Keep at most last 20 jobs in memory, never evicting active jobs
  if (mrJobs.size > 20) {
    for (const [k, v] of mrJobs.entries()) {
      if (!v.running) {
        mrJobs.delete(k);
        if (mrJobs.size <= 20) break;
      }
    }
  }
  return job;
}

export async function stopJenkinsBuild({
  repoRoot,
  scriptPath,
  env,
  queueId,
  buildNumber,
}: {
  repoRoot: string;
  scriptPath?: string;
  env: string;
  queueId?: string;
  buildNumber?: string;
}): Promise<{ ok: boolean; mode?: 'build' | 'queue'; target?: string; error?: string }> {
  const cleanEnv = String(env || '').trim();
  if (!cleanEnv) return { ok: false, error: '未指定环境名称' };

  const metaRes = resolveJenkinsMeta(repoRoot, scriptPath, cleanEnv);
  if (!metaRes.ok || !metaRes.meta) {
    return { ok: false, error: metaRes.error || '未能解析 Jenkins 配置' };
  }
  const { host, username, token, jobName, viewName } = metaRes.meta;

  const authHeader = `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`;
  const baseHeaders: Record<string, string> = { Authorization: authHeader };
  try {
    const crumbRes = await fetch(`${host}/crumbIssuer/api/json`, {
      method: 'GET',
      headers: { Authorization: authHeader },
      signal: AbortSignal.timeout(6000),
    });
    if (crumbRes.ok) {
      const crumbData = await crumbRes.json().catch(() => null) as { crumbRequestField?: string; crumb?: string } | null;
      if (crumbData?.crumbRequestField && crumbData?.crumb) {
        baseHeaders[crumbData.crumbRequestField] = crumbData.crumb;
      }
    }
  } catch {}

  const postStopBuild = async (num: string): Promise<{ ok: boolean; status: number; error?: string }> => {
    if (!jobName) return { ok: false, status: 0, error: `未能解析环境 [${cleanEnv}] 对应的 Jenkins 任务名` };
    const paths = [
      ...(viewName ? [`/view/${encodeURIComponent(viewName)}/job/${encodeURIComponent(jobName)}/${encodeURIComponent(num)}/stop`] : []),
      `/job/${encodeURIComponent(jobName)}/${encodeURIComponent(num)}/stop`,
    ];
    let lastStatus = 0;
    let lastErr = '';
    for (const p of paths) {
      try {
        const res = await fetch(`${host}${p}`, {
          method: 'POST',
          headers: baseHeaders,
          redirect: 'manual',
          signal: AbortSignal.timeout(8000),
        });
        lastStatus = res.status;
        if (res.status === 200 || res.status === 201 || res.status === 204 || res.status === 302) {
          return { ok: true, status: res.status };
        }
        if (res.status !== 404) {
          lastErr = `HTTP ${res.status}`;
          break;
        }
      } catch (e: any) {
        lastErr = e?.message || '网络请求失败';
      }
    }
    return { ok: false, status: lastStatus, error: lastErr || `HTTP ${lastStatus || 'ERR'}` };
  };

  const bNum = String(buildNumber || '').trim();
  const qId = String(queueId || '').trim();

  if (bNum) {
    const r = await postStopBuild(bNum);
    return r.ok
      ? { ok: true, mode: 'build', target: `#${bNum}` }
      : { ok: false, error: `终止构建 #${bNum} 失败：${r.error}` };
  }

  if (qId) {
    try {
      const qRes = await fetch(`${host}/queue/cancelItem?id=${encodeURIComponent(qId)}`, {
        method: 'POST',
        headers: baseHeaders,
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      });
      if (qRes.status === 200 || qRes.status === 204 || qRes.status === 302) {
        return { ok: true, mode: 'queue', target: `队列 #${qId}` };
      }
      // 可能已离开队列开始构建，回查 executable.number 再 stop
      const infoRes = await fetch(`${host}/queue/item/${encodeURIComponent(qId)}/api/json`, {
        method: 'GET',
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(6000),
      });
      if (infoRes.ok) {
        const info = await infoRes.json().catch(() => null) as { cancelled?: boolean; executable?: { number?: number } } | null;
        if (info?.cancelled) {
          return { ok: true, mode: 'queue', target: `队列 #${qId}` };
        }
        if (info?.executable?.number) {
          const num = String(info.executable.number);
          const r = await postStopBuild(num);
          return r.ok
            ? { ok: true, mode: 'build', target: `#${num}` }
            : { ok: false, error: `终止构建 #${num} 失败：${r.error}` };
        }
      }
      return { ok: false, error: `取消队列 #${qId} 失败：HTTP ${qRes.status}` };
    } catch (e: any) {
      return { ok: false, error: `取消队列 #${qId} 失败：${e?.message || '网络异常'}` };
    }
  }

  return { ok: false, error: `尚未获取到 [${cleanEnv}] 的队列号或构建编号，请稍后再试` };
}

export const mrCheckFetchInFlight = new Map();

export const mrCheckFetchQueue = new Map();

export function runSerializedRepoFetch(commonDirKey, fn) {
  const prev = mrCheckFetchQueue.get(commonDirKey) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.finally(() => {
    if (mrCheckFetchQueue.get(commonDirKey) === tail) {
      mrCheckFetchQueue.delete(commonDirKey);
    }
  });
  mrCheckFetchQueue.set(commonDirKey, tail);
  return next;
}

export function get_nextMrJobId(): any { return nextMrJobId; }
export function set_nextMrJobId(v: any): void { nextMrJobId = v; }
export function inc_nextMrJobId(): number { return nextMrJobId++; }
