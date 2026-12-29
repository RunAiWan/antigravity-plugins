import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fsPath, samePath, stripWinLongPrefix, uriToPath } from '../platform/runtime.js';
import { wtPathKey } from '../worktree/deps.js';

// Windows 低配机保护：限制并发 git.exe 进程数，避免后台轮询瞬间拉起 15~20 个进程把 CPU/Defender/磁盘打满
export const GIT_MAX_CONCURRENCY = process.platform === 'win32' ? 4 : 16;

export let gitActiveCount = 0;

export const gitWaitQueue = [];

export function acquireGitSlot() {
  if (gitActiveCount < GIT_MAX_CONCURRENCY) {
    gitActiveCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolveSlot) => {
    gitWaitQueue.push(resolveSlot);
  });
}

export function releaseGitSlot() {
  if (gitWaitQueue.length > 0) {
    const next = gitWaitQueue.shift();
    next();
  } else {
    gitActiveCount = Math.max(0, gitActiveCount - 1);
  }
}

export const NO_HOOKS_ARGS = ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`];

export async function runGitOnce(cwd, args, timeoutMs = 30000): Promise<{ stdout: string; stderr: string }> {
  await acquireGitSlot();
  try {
    return await new Promise<{ stdout: string; stderr: string }>((resolvePromise, rejectPromise) => {
      const gitEnv: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        GCM_INTERACTIVE: 'never',
        LANG: 'C.UTF-8',
      };
      if (process.platform !== 'win32') {
        gitEnv.LC_ALL = 'C.UTF-8';
      }
      const gitArgs = ['--no-optional-locks', '-c', 'core.quotepath=false'];
      if (process.platform === 'win32') {
        gitArgs.push('-c', 'core.longpaths=true', '-c', 'i18n.logOutputEncoding=utf-8');
      }
      execFile(
        'git',
        [...gitArgs, ...args],
        {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          env: gitEnv,
        },
        (err, stdout, stderr) => {
          if (err) {
            const msg = (stderr || stdout || err.message || 'git command failed').trim();
            rejectPromise(new Error(msg));
          } else {
            resolvePromise({ stdout: stdout || '', stderr: stderr || '' });
          }
        }
      );
    });
  } finally {
    releaseGitSlot();
  }
}

export const GIT_TRANSIENT_LOCK_RE = /(?:\.lock['"]?:\s*File exists|Unable to write (?:new )?index|Unable to create ['"][^'"]*\.lock['"]|cannot lock ref .*File exists)/i;

export const GIT_MUTATING_INDEX_CMDS = new Set([
  'merge', 'checkout', 'switch', 'rebase', 'cherry-pick', 'revert',
  'stash', 'reset', 'commit', 'add', 'rm', 'restore', 'apply', 'pull',
]);

export async function waitForGitIndexUnlocked(cwd, maxWaitMs = 1500) {
  const gitDir = readGitDirSyncFast(cwd);
  if (!gitDir) return;
  const lockPath = join(gitDir, 'index.lock');
  const deadline = Date.now() + maxWaitMs;
  while (existsSync(lockPath) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
  }
}

export async function runGit(cwd, args, timeoutMs = 30000): Promise<{ stdout: string; stderr: string }> {
  const subCmd = String(args?.[0] || '').toLowerCase();
  const mutatesIndex = GIT_MUTATING_INDEX_CMDS.has(subCmd);
  if (mutatesIndex) {
    await waitForGitIndexUnlocked(cwd, 1500);
  }
  const delays = [400, 900, 1600];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await runGitOnce(cwd, args, timeoutMs);
    } catch (err) {
      const msg = String(err?.message || '');
      const isLockErr = GIT_TRANSIENT_LOCK_RE.test(msg)
        && !/CONFLICT|Automatic merge failed|You have not concluded your merge/i.test(msg);
      if (isLockErr) {
        if (subCmd === 'merge') {
          const gitDir = readGitDirSyncFast(cwd);
          if (gitDir && existsSync(join(gitDir, 'MERGE_HEAD'))) {
            throw err;
          }
        }
        if (attempt < delays.length) {
          await new Promise((r) => setTimeout(r, delays[attempt]));
          await waitForGitIndexUnlocked(cwd, 1500);
          continue;
        }
        throw new Error(`${msg}\n（.git 索引正被其他进程占用，常见于 Sourcetree / VS Code 后台刷新，请稍后重试或关闭并发 Git 工具）`);
      }
      throw err;
    }
  }
}

export function inferMainRepoFromWorktreePath(p) {
  const clean = stripWinLongPrefix(uriToPath(String(p || ''))).replace(/[/\\]+$/, '');
  const m = clean.match(/^(.*)[/\\]([^/\\]+)-worktrees[/\\][^/\\]+$/);
  if (m && m[1] && m[2]) {
    // Windows 盘符根目录（如 D:\repo-worktrees\feat -> m[1] === "D:"），需补全反斜杠避免变成相对路径 D:repo
    const parentBase = /^[a-zA-Z]:$/.test(m[1]) ? `${m[1]}\\` : m[1];
    const candidate = join(parentBase, m[2]);
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

export const repoRootCache = new Map();

export async function resolveRepoRoot(workspaceInput) {
  let dir = uriToPath(workspaceInput);
  if (!dir || !existsSync(dir)) {
    const fallback = inferMainRepoFromWorktreePath(dir);
    if (fallback) {
      dir = fallback;
    } else {
      throw new Error('未检测到有效的工作区目录');
    }
  }
  const target = statSync(dir).isDirectory() ? dir : dirname(dir);
  const cacheKey = process.platform === 'win32' ? resolve(target).toLowerCase() : resolve(target);
  const cached = repoRootCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 30000 && existsSync(cached.root) && existsSync(join(cached.root, '.git'))) {
    return cached.root;
  }
  // 零进程快路径：目标目录本身即为有效仓库/工作树根目录时免启动 git rev-parse
  const fastGitDir = readGitDirSyncFast(target);
  if (fastGitDir && existsSync(fastGitDir)) {
    const fastRoot = resolve(target);
    repoRootCache.set(cacheKey, { root: fastRoot, ts: Date.now() });
    return fastRoot;
  }
  try {
    const { stdout } = await runGit(target, ['rev-parse', '--show-toplevel']);
    const root = stdout.trim();
    if (root) repoRootCache.set(cacheKey, { root, ts: Date.now() });
    return root;
  } catch (err) {
    // Windows 下删除工作树时若终端占用目录，.git 已被删除但空目录仍残留；自动回退到主仓库，防止面板卡死在「非 Git 仓库」
    const fallback = inferMainRepoFromWorktreePath(target);
    if (fallback && existsSync(join(fallback, '.git'))) {
      const { stdout } = await runGit(fallback, ['rev-parse', '--show-toplevel']);
      const root = stdout.trim();
      if (root) repoRootCache.set(cacheKey, { root, ts: Date.now() });
      return root;
    }
    // 兼容外层包装目录（例如目录内仅包含唯一一个 Git 子仓库目录）
    try {
      const childRepos: string[] = [];
      for (const name of readdirSync(target)) {
        if (name.startsWith('.')) continue;
        const sub = join(target, name);
        try {
          if (statSync(sub).isDirectory() && readGitDirSyncFast(sub)) {
            childRepos.push(resolve(sub));
            if (childRepos.length > 1) break;
          }
        } catch {}
      }
      if (childRepos.length === 1) {
        repoRootCache.set(cacheKey, { root: childRepos[0], ts: Date.now() });
        return childRepos[0];
      }
    } catch {}
    throw err;
  }
}

export function readGitDirSyncFast(repoPath) {
  try {
    const dotGit = join(repoPath, '.git');
    if (!existsSync(dotGit)) return '';
    const st = statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (st.isFile()) {
      const content = readFileSync(dotGit, 'utf-8');
      const m = content.match(/^gitdir:\s*(.+)$/im);
      if (m && m[1]) {
        const raw = m[1].trim();
        return isAbsolute(raw) ? raw : resolve(repoPath, raw);
      }
    }
  } catch {}
  return '';
}

export function readHeadHashSyncFast(gitDirAbs, headRaw) {
  if (!gitDirAbs || !headRaw) return '';
  if (/^[0-9a-f]{40,}$/i.test(headRaw)) return headRaw.slice(0, 7);
  if (!headRaw.startsWith('ref:')) return '';
  const refName = headRaw.slice(4).trim();
  if (!refName) return '';
  const searchDirs = [gitDirAbs];
  try {
    const commonFile = join(gitDirAbs, 'commondir');
    if (existsSync(commonFile)) {
      const relCommon = readFileSync(commonFile, 'utf-8').trim();
      if (relCommon) {
        const commonDir = isAbsolute(relCommon) ? relCommon : resolve(gitDirAbs, relCommon);
        if (commonDir && !samePath(commonDir, gitDirAbs)) searchDirs.push(commonDir);
      }
    }
  } catch {}
  for (const dir of searchDirs) {
    try {
      const loose = join(dir, refName);
      if (existsSync(loose)) {
        const sha = readFileSync(loose, 'utf-8').trim();
        if (/^[0-9a-f]{7,}$/i.test(sha)) return sha.slice(0, 7);
      }
    } catch {}
  }
  for (const dir of searchDirs) {
    try {
      const packed = join(dir, 'packed-refs');
      if (existsSync(packed)) {
        const lines = readFileSync(packed, 'utf-8').split(/\r?\n/);
        for (const line of lines) {
          if (!line || line.startsWith('#') || line.startsWith('^')) continue;
          const spaceIdx = line.indexOf(' ');
          if (spaceIdx > 6 && line.slice(spaceIdx + 1).trim() === refName) {
            const sha = line.slice(0, spaceIdx).trim();
            if (/^[0-9a-f]{7,}$/i.test(sha)) return sha.slice(0, 7);
          }
        }
      }
    } catch {}
  }
  return '';
}

export async function readHeadAndGitDir(cwd) {
  let gitDirAbs = readGitDirSyncFast(cwd);
  let currentBranch = null;
  let fastHeadHash = '';
  if (gitDirAbs) {
    try {
      const headRaw = readFileSync(join(gitDirAbs, 'HEAD'), 'utf-8').trim();
      if (headRaw.startsWith('ref: refs/heads/')) {
        currentBranch = headRaw.slice('ref: refs/heads/'.length).trim();
      } else if (/^[0-9a-f]{40,}$/i.test(headRaw)) {
        currentBranch = '';
      }
      fastHeadHash = readHeadHashSyncFast(gitDirAbs, headRaw);
    } catch {}
  }
  const [gitDirRes, headBranchRes, headHashRes] = await Promise.all([
    gitDirAbs ? Promise.resolve({ stdout: gitDirAbs }) : runGit(cwd, ['rev-parse', '--git-dir']).catch(() => ({ stdout: '.git' })),
    currentBranch !== null ? Promise.resolve({ stdout: currentBranch }) : runGit(cwd, ['branch', '--show-current']).catch(() => ({ stdout: '' })),
    fastHeadHash ? Promise.resolve({ stdout: fastHeadHash }) : runGit(cwd, ['rev-parse', '--short', 'HEAD']).catch(() => ({ stdout: '' })),
  ]);
  const gitDirRaw = gitDirRes.stdout.trim() || '.git';
  return {
    gitDirAbs: isAbsolute(gitDirRaw) ? gitDirRaw : resolve(cwd, gitDirRaw),
    headHash: headHashRes.stdout.trim(),
    currentBranch: headBranchRes.stdout.trim(),
  };
}

export async function readAllRefsOnce(cwd) {
  const { stdout } = await runGit(cwd, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)\t%(refname:short)\t%(objectname:short)\t%(committerdate:relative)\t%(upstream:short)\t%(upstream:track)\t%(HEAD)\t%(subject)',
    'refs/heads',
    'refs/remotes',
  ]).catch(() => ({ stdout: '' }));
  const localLines = [];
  const remoteLines = [];
  const remoteHashLines = [];
  const remoteShortSet = new Set();
  const baseCandidates = new Map();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line) continue;
    const tabIdx = line.indexOf('\t');
    if (tabIdx <= 0) continue;
    const fullRef = line.slice(0, tabIdx);
    const rest = line.slice(tabIdx + 1);
    if (fullRef.startsWith('refs/heads/')) {
      localLines.push(rest);
      const cols = rest.split('\t');
      if (cols[0] === 'master' || cols[0] === 'main') {
        baseCandidates.set(fullRef, { ref: cols[0], hash: cols[1] || '' });
      }
    } else if (fullRef.startsWith('refs/remotes/')) {
      const cols = rest.split('\t');
      const shortName = cols[0] || '';
      const hash = cols[1] || '';
      const relTime = cols[2] || '';
      const subj = cols.slice(6).join('\t');
      remoteLines.push(`${shortName}\t${hash}\t${relTime}\t${subj}`);
      if (shortName) {
        remoteShortSet.add(shortName);
        remoteHashLines.push(`${shortName}=${hash}`);
      }
      if (fullRef === 'refs/remotes/origin/master' || fullRef === 'refs/remotes/origin/main') {
        baseCandidates.set(fullRef, { ref: shortName, hash });
      }
    }
  }
  const mainBase =
    baseCandidates.get('refs/remotes/origin/master') ||
    baseCandidates.get('refs/remotes/origin/main') ||
    baseCandidates.get('refs/heads/master') ||
    baseCandidates.get('refs/heads/main') ||
    { ref: '', hash: '' };
  return {
    localStdout: localLines.join('\n'),
    remoteStdout: remoteLines.join('\n'),
    remoteHashSig: remoteHashLines.sort().join('\n'),
    remoteShortSet,
    mainBase,
  };
}

export function unquoteGitPath(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const oct = raw.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(parseInt(oct, 8));
        i += 3;
        continue;
      }
      const esc = { n: 10, t: 9, r: 13, b: 8, f: 12, '\\': 92, '"': 34 }[raw[i + 1]];
      if (esc !== undefined) {
        bytes.push(esc);
        i += 1;
        continue;
      }
    }
    bytes.push(...Buffer.from(raw[i], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

export function parsePorcelainLine(line) {
  const xy = line.slice(0, 2);
  let file = line.slice(3).trim();
  // Handle quoted paths or rename "old -> new"
  if (file.includes(' -> ')) {
    file = file.split(' -> ').pop().trim();
  }
  if (file.startsWith('"') && file.endsWith('"')) {
    file = unquoteGitPath(file.slice(1, -1));
  }
  const x = xy[0];
  const y = xy[1];
  const isConflict = xy === 'UU' || xy === 'AA' || xy === 'DD' || xy === 'AU' || xy === 'UA' || xy === 'DU' || xy === 'UD';
  const isUntracked = xy === '??';
  const isStaged = !isConflict && !isUntracked && x !== ' ';
  const isUnstaged = !isConflict && (isUntracked || y !== ' ');
  return {
    xy,
    x,
    y,
    file,
    name: basename(file),
    dir: dirname(file) === '.' ? '' : dirname(file),
    isConflict,
    isUntracked,
    isStaged,
    isUnstaged,
    stagedCode: isStaged ? x : '',
    unstagedCode: isUntracked ? 'U' : (y !== ' ' ? y : ''),
  };
}

export function parseGitStatusOutput(stdout) {
  const statusLines = String(stdout || '').split(/\r?\n/).filter(Boolean);
  let ahead = 0;
  let behind = 0;
  let upstream = '';
  const files = [];
  for (const line of statusLines) {
    if (line.startsWith('## ')) {
      const mUp = line.match(/\.\.\.([^\s\[]+)/);
      if (mUp) upstream = mUp[1];
      const mAhead = line.match(/ahead (\d+)/);
      const mBehind = line.match(/behind (\d+)/);
      if (mAhead) ahead = Number(mAhead[1]);
      if (mBehind) behind = Number(mBehind[1]);
      continue;
    }
    files.push(parsePorcelainLine(line));
  }
  const stagedFiles = files.filter((f) => f.isStaged);
  const unstagedFiles = files.filter((f) => f.isUnstaged);
  const conflictFiles = files.filter((f) => f.isConflict);
  return {
    ahead,
    behind,
    upstream,
    files,
    stagedFiles,
    unstagedFiles,
    conflictFiles,
  };
}

export function fileHasConflictMarkers(absPath) {
  // Windows 超长路径（>260）需 \\?\ 前缀，否则 existsSync/readFileSync 失败会误判「仍有冲突」卡死合并入口
  const fp = fsPath(absPath);
  try {
    if (!existsSync(fp)) return true;
    const st = statSync(fp);
    if (!st.isFile()) return true;
    if (st.size > 4 * 1024 * 1024) return false;
    const buf = readFileSync(fp);
    if (buf.includes(0)) return true; // binary conflict
    const text = buf.toString('utf-8');
    return /^<{7}(?:\s|$)|^>{7}(?:\s|$)/m.test(text);
  } catch {
    return true;
  }
}

export function refineConflictStatus(repoRoot, statusObj) {
  if (!statusObj || !Array.isArray(statusObj.conflictFiles) || !statusObj.conflictFiles.length) {
    return { ...statusObj, resolvedUnstagedCount: 0 };
  }
  const realConflicts = [];
  const resolvedUnstaged = [];
  for (const item of statusObj.conflictFiles) {
    const absPath = fsPath(join(repoRoot, item.file));
    const stillConflicted = item.xy === 'DD' || item.xy === 'AU' || item.xy === 'UA' || item.xy === 'DU' || item.xy === 'UD'
      ? (existsSync(absPath) ? fileHasConflictMarkers(absPath) : true)
      : fileHasConflictMarkers(absPath);
    if (stillConflicted) {
      realConflicts.push(item);
    } else {
      resolvedUnstaged.push({
        ...item,
        isConflict: false,
        isUnstaged: true,
        resolvedConflict: true,
        unstagedCode: item.unstagedCode || 'M',
      });
    }
  }
  if (!resolvedUnstaged.length) {
    return { ...statusObj, resolvedUnstagedCount: 0 };
  }
  const resolvedMap = new Map(resolvedUnstaged.map((r) => [r.file, r]));
  const nextFiles = statusObj.files.map((f) => resolvedMap.get(f.file) || f);
  const nextUnstaged = [...statusObj.unstagedFiles, ...resolvedUnstaged];
  return {
    ...statusObj,
    files: nextFiles,
    unstagedFiles: nextUnstaged,
    conflictFiles: realConflicts,
    resolvedUnstagedCount: resolvedUnstaged.length,
  };
}

export function parseRepoSnapshotParts({ currentBranch, headHash, statusObj, statusStdout, localStdout, remoteStdout, stashStdout, logStdout }: any) {
  const {
    ahead,
    behind,
    upstream,
    files,
    stagedFiles,
    unstagedFiles,
    conflictFiles,
    resolvedUnstagedCount = 0,
  } = statusObj || parseGitStatusOutput(statusStdout);

  const localBranches = String(localStdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, hash, relTime, up, track, head, ...subj] = line.split('\t');
      const trackStr = String(track || '');
      const aheadMatch = trackStr.match(/ahead\s+(\d+)/i);
      const behindMatch = trackStr.match(/behind\s+(\d+)/i);
      return {
        name,
        hash,
        relTime,
        upstream: up || '',
        ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
        behind: behindMatch ? Number(behindMatch[1]) : 0,
        gone: /\[gone\]/i.test(trackStr),
        isCurrent: head === '*' || name === currentBranch,
        subject: subj.join('\t'),
      };
    })
    .sort((a, b) => {
      const rank = (x) => (x.isCurrent ? 0 : x.name === 'master' ? 1 : x.name === 'main' ? 2 : 3);
      return rank(a) - rank(b);
    });

  const remoteBranches = String(remoteStdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, hash, relTime, ...subj] = line.split('\t');
      return { name, hash, relTime, subject: subj.join('\t') };
    })
    .filter((b) => !b.name.endsWith('/HEAD') && b.name.includes('/'))
    .sort((a, b) => {
      const rank = (x) => {
        if (x.name === 'origin/master') return 0;
        if (x.name.endsWith('/master')) return 1;
        if (x.name === 'origin/main') return 2;
        if (x.name.endsWith('/main')) return 3;
        return 4;
      };
      return rank(a) - rank(b);
    });

  const stashes = String(stashStdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [ref, relTime, ...msg] = line.split('\t');
      return { ref, relTime, message: msg.join('\t') };
    });

  const commits = String(logStdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, relTime, author, ...subj] = line.split('\t');
      return { hash, relTime, author, subject: subj.join('\t') };
    });

  return {
    currentBranch: currentBranch || (headHash ? `(detached @ ${headHash})` : 'HEAD'),
    detached: !currentBranch,
    headHash,
    upstream,
    ahead,
    behind,
    changes: {
      total: files.length,
      staged: stagedFiles.length,
      unstaged: unstagedFiles.length,
      conflicts: conflictFiles.length,
      resolvedUnstagedCount,
      stagedFiles: stagedFiles.slice(0, 100),
      unstagedFiles: unstagedFiles.slice(0, 100),
      conflictFiles: conflictFiles.slice(0, 50),
      files: files.slice(0, 100),
    },
    localBranches,
    remoteBranches,
    stashes,
    commits,
  };
}

export const submodulesStateCache = new Map();

export const worktreeOtherCache = new Map();

export const SILENT_POLL_CACHE_TTL_MS = process.platform === 'win32' ? 25000 : 4000;

export async function getSubmodulesState(repoRoot, { isSilentPoll = false } = {}) {
  const cacheKey = wtPathKey(repoRoot);
  if (isSilentPoll) {
    const cached = submodulesStateCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SILENT_POLL_CACHE_TTL_MS) {
      return cached.value;
    }
  }
  const subPaths = await getSubmodulePaths(repoRoot);
  if (!subPaths.length) {
    submodulesStateCache.set(cacheKey, { ts: Date.now(), value: [] });
    return [];
  }
  const results = await Promise.all(
    subPaths.map(async (relPath) => {
      const subAbs = join(repoRoot, relPath);
      if (!existsSync(join(subAbs, '.git'))) return null;
      const [headInfo, statusRes, refsInfo, stashRes, logRes] = await Promise.all([
        readHeadAndGitDir(subAbs),
        runGit(subAbs, ['status', '--porcelain=v1', '-b', '-unormal']).catch(() => ({ stdout: '' })),
        readAllRefsOnce(subAbs),
        runGit(subAbs, ['stash', 'list', '--format=%gd\t%cr\t%gs']).catch(() => ({ stdout: '' })),
        runGit(subAbs, ['log', '-n', '12', '--format=%h\t%cr\t%an\t%s']).catch(() => ({ stdout: '' })),
      ]);
      const { currentBranch, headHash } = headInfo;
      const parts = parseRepoSnapshotParts({
        currentBranch,
        headHash,
        statusStdout: statusRes.stdout,
        localStdout: refsInfo.localStdout,
        remoteStdout: refsInfo.remoteStdout,
        stashStdout: stashRes.stdout,
        logStdout: logRes.stdout,
      });
      return {
        name: basename(relPath),
        relPath,
        path: subAbs,
        rawStatus: `${currentBranch}\0${headHash}\0${statusRes.stdout}\0${refsInfo.localStdout}\0${stashRes.stdout}\0${logRes.stdout}`,
        ...parts,
      };
    }),
  );
  const filtered = results.filter(Boolean);
  submodulesStateCache.set(cacheKey, { ts: Date.now(), value: filtered });
  return filtered;
}

export function findMrScriptPath(repoRoot) {
  const defaultPath = join(repoRoot, 'scripts', 'create-mr-batch.js');
  if (existsSync(defaultPath)) return defaultPath;
  try {
    const pkgPath = join(repoRoot, 'package.json');
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
      const mrCmd = String(pkg?.scripts?.mr || '').trim();
      const m = mrCmd.match(/(?:^|\s)node\s+["']?([^\s"']+\.(?:js|mjs|cjs))["']?/i);
      if (m && m[1]) {
        const resolved = isAbsolute(m[1]) ? m[1] : resolve(repoRoot, m[1]);
        if (existsSync(resolved)) return resolved;
      }
    }
  } catch {}
  return '';
}

export function detectMrModsName(repoRoot, submodules = []) {
  // 1. 优先从传入的 Git 子模块列表中动态识别已存在的子包目录
  const fromSubmodule = submodules.find((s) => s?.path && existsSync(join(repoRoot, s.path)));
  if (fromSubmodule) return fromSubmodule.path;
  // 2. 从 .gitmodules 中动态识别第一个已存在的子模块目录
  const gitmodulesPath = join(repoRoot, '.gitmodules');
  if (existsSync(gitmodulesPath)) {
    try {
      const gm = readFileSync(gitmodulesPath, 'utf-8');
      for (const m of gm.matchAll(/^\s*path\s*=\s*(.+)$/gm)) {
        const subRel = m[1].trim();
        if (subRel && existsSync(join(repoRoot, subRel))) return subRel;
      }
    } catch {}
  }
  // 3. 兜底从项目 scripts/create-mr-batch.js 中解析子包目录名
  const scriptPath = join(repoRoot, 'scripts', 'create-mr-batch.js');
  if (existsSync(scriptPath)) {
    try {
      const text = readFileSync(scriptPath, 'utf-8');
      const m = text.match(/path\.join\(\s*ROOT_DIR\s*,\s*['"]([^'"]+)['"]\s*\)/);
      if (m && m[1] && existsSync(join(repoRoot, m[1]))) return m[1];
    } catch {}
  }
  return '';
}

export function parseWorktreePorcelain(stdout) {
  const blocks = String(stdout || '').trim().split(/\n\n+/).filter(Boolean);
  const items = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const lines = blocks[i].split(/\r?\n/);
    const item = {
      path: '',
      head: '',
      branch: '',
      detached: false,
      bare: false,
      locked: false,
      lockReason: '',
      prunable: false,
      isMain: i === 0,
    };
    for (const line of lines) {
      if (line.startsWith('worktree ')) item.path = line.slice(9).trim();
      else if (line.startsWith('HEAD ')) item.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) item.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      else if (line === 'detached') item.detached = true;
      else if (line === 'bare') item.bare = true;
      else if (line === 'locked') item.locked = true;
      else if (line.startsWith('locked ')) {
        item.locked = true;
        item.lockReason = line.slice(7).trim();
      } else if (line.startsWith('prunable')) item.prunable = true;
    }
    if (item.path && !item.bare) items.push(item);
  }
  return items;
}

export async function getWorktreesBasic(repoRoot) {
  const { stdout } = await runGit(repoRoot, ['worktree', 'list', '--porcelain']).catch(() => ({ stdout: '' }));
  return parseWorktreePorcelain(stdout);
}

export function collectRouterTitles(repoRoot, filePaths) {
  const routerDir = join(repoRoot, 'src', 'router');
  if (!existsSync(routerDir)) return [];

  // Extract candidate module/page tokens from changed src/views/... paths
  const tokens = new Set();
  for (const fp of filePaths) {
    const m = fp.match(/^src\/views\/(.+)$/);
    if (!m) continue;
    const parts = m[1].split('/').filter(Boolean);
    for (const seg of parts) {
      const clean = seg.replace(/\.(vue|js|ts|jsx|tsx)$/i, '');
      if (clean && !['index', 'components', 'hooks', 'utils', 'config', 'detail', 'orderDetail', 'enclosure'].includes(clean)) {
        tokens.add(clean);
      }
    }
  }
  if (!tokens.size) return [];

  const results = [];
  const seen = new Set();
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && /\.(js|ts)$/.test(ent.name)) {
        let content = '';
        try {
          content = readFileSync(full, 'utf-8');
        } catch {
          continue;
        }
        for (const tok of tokens as Set<string>) {
          if (!content.includes(tok)) continue;
          const idx = content.indexOf(tok);
          const snippet = content.slice(Math.max(0, idx - 240), Math.min(content.length, idx + 420));
          const titleMatch = snippet.match(/title\s*:\s*['"`]([^'"`]+)['"`]/);
          if (titleMatch) {
            const key = `${tok}=>${titleMatch[1]}`;
            if (!seen.has(key)) {
              seen.add(key);
              results.push(`${tok}: ${titleMatch[1]}`);
            }
          }
        }
      }
    }
  };
  walk(routerDir);
  return results.slice(0, 12);
}

export const gitUserCache = new Map();

export async function getGitCurrentUser(repoRoot) {
  const now = Date.now();
  const cached = gitUserCache.get(repoRoot);
  if (cached && now - cached.at < 60000) return cached.user;
  const [nameRes, emailRes] = await Promise.all([
    runGit(repoRoot, ['config', 'user.name']).catch(() => ({ stdout: '' })),
    runGit(repoRoot, ['config', 'user.email']).catch(() => ({ stdout: '' })),
  ]);
  const user = {
    name: String(nameRes.stdout || '').trim(),
    email: String(emailRes.stdout || '').trim().toLowerCase(),
  };
  gitUserCache.set(repoRoot, { at: now, user });
  return user;
}

export function isSameGitUser(author, email, currentUser) {
  if (!currentUser) return false;
  const cleanEmail = String(email || '').replace(/^<|>$/g, '').trim().toLowerCase();
  if (currentUser.email && cleanEmail && cleanEmail === currentUser.email) return true;
  if (currentUser.name && author && String(author).trim().toLowerCase() === currentUser.name.toLowerCase()) return true;
  return false;
}

export async function fetchRemoteBranch(repoRoot, branch) {
  if (!branch || !branch.includes('/')) return false;
  const slashIdx = branch.indexOf('/');
  const remoteName = branch.slice(0, slashIdx);
  const remoteRef = branch.slice(slashIdx + 1);
  if (!remoteName || !remoteRef) return false;
  try {
    await runGit(repoRoot, ['fetch', remoteName, `+refs/heads/${remoteRef}:refs/remotes/${remoteName}/${remoteRef}`], 60000);
  } catch {
    await runGit(repoRoot, ['fetch', remoteName, remoteRef], 60000);
  }
  return true;
}

export async function fastForwardLocalBranch(repoRoot, remoteBranch, localBranch) {
  if (!remoteBranch || !localBranch) return false;
  const curRes = await runGit(repoRoot, ['branch', '--show-current']).catch(() => ({ stdout: '' }));
  if (localBranch === curRes.stdout.trim()) return false;
  try {
    await runGit(repoRoot, ['merge-base', '--is-ancestor', localBranch, remoteBranch]);
    await runGit(repoRoot, ['branch', '-f', localBranch, remoteBranch]);
    return true;
  } catch {
    return false;
  }
}

export const submodulePathsCache = new Map();

export async function getSubmodulePaths(repoRoot) {
  const gmPath = join(repoRoot, '.gitmodules');
  if (!existsSync(gmPath)) return [];
  try {
    const mtimeMs = statSync(gmPath).mtimeMs;
    const key = wtPathKey(repoRoot);
    const cached = submodulePathsCache.get(key);
    if (cached && cached.mtimeMs === mtimeMs) return cached.paths;
    const { stdout } = await runGit(repoRoot, [
      'config',
      '--file',
      '.gitmodules',
      '--get-regexp',
      '^submodule\\..*\\.path$',
    ]);
    const paths = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.replace(/^submodule\..*?\.path\s+/, '').trim())
      .filter(Boolean);
    submodulePathsCache.set(key, { mtimeMs, paths });
    return paths;
  } catch {
    return [];
  }
}

export async function stageAllExcludingSubmodules(repoRoot) {
  const subPaths = await getSubmodulePaths(repoRoot);
  if (!subPaths.length) {
    await runGit(repoRoot, ['add', '-A']);
    return;
  }
  const excludes = subPaths.map((p) => `:(exclude)${p}`);
  await runGit(repoRoot, ['add', '-A', '--', '.', ...excludes]);
}
