import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { constants as fsConstants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, promises as fsp, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, toNamespacedPath } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEBPACK_PRELOAD_PATH = join(__dirname, 'webpack_worktree_preload.cjs');

function buildWinWorktreeTerminalEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  if (process.platform === 'win32' && existsSync(WEBPACK_PRELOAD_PATH)) {
    const posixPreload = WEBPACK_PRELOAD_PATH.replace(/\\/g, '/');
    const existing = String(env.NODE_OPTIONS || '').trim();
    if (!existing.includes('webpack_worktree_preload.cjs')) {
      env.NODE_OPTIONS = existing ? `${existing} --require "${posixPreload}"` : `--require "${posixPreload}"`;
    }
    env.GB_WORKTREE_WEBPACK_FIX = '1';
  }
  return env;
}

function uriToPath(input) {
  if (!input || typeof input !== 'string') return '';
  let p = input.trim();
  if (p.startsWith('file://')) {
    try {
      p = fileURLToPath(p);
    } catch {
      p = decodeURIComponent(p.replace(/^file:\/\//, ''));
      if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(p)) {
        p = p.slice(1);
      }
    }
  }
  return p;
}

function samePath(a, b) {
  if (!a || !b) return false;
  const na = resolve(stripWinLongPrefix(uriToPath(String(a)))).normalize('NFC');
  const nb = resolve(stripWinLongPrefix(uriToPath(String(b)))).normalize('NFC');
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

// Windows 低配机保护：限制并发 git.exe 进程数，避免后台轮询瞬间拉起 15~20 个进程把 CPU/Defender/磁盘打满
const GIT_MAX_CONCURRENCY = process.platform === 'win32' ? 4 : 16;
let gitActiveCount = 0;
const gitWaitQueue = [];

function acquireGitSlot() {
  if (gitActiveCount < GIT_MAX_CONCURRENCY) {
    gitActiveCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolveSlot) => {
    gitWaitQueue.push(resolveSlot);
  });
}

function releaseGitSlot() {
  if (gitWaitQueue.length > 0) {
    const next = gitWaitQueue.shift();
    next();
  } else {
    gitActiveCount = Math.max(0, gitActiveCount - 1);
  }
}

const NO_HOOKS_ARGS = ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`];

async function runGitOnce(cwd, args, timeoutMs = 30000) {
  await acquireGitSlot();
  try {
    return await new Promise((resolvePromise, rejectPromise) => {
      const gitEnv = {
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
        gitArgs.push('-c', 'core.longpaths=true');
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

const GIT_TRANSIENT_LOCK_RE = /(?:\.lock['"]?:\s*File exists|Unable to write (?:new )?index|Unable to create ['"][^'"]*\.lock['"]|cannot lock ref .*File exists)/i;
const GIT_MUTATING_INDEX_CMDS = new Set([
  'merge', 'checkout', 'switch', 'rebase', 'cherry-pick', 'revert',
  'stash', 'reset', 'commit', 'add', 'rm', 'restore', 'apply', 'pull',
]);

async function waitForGitIndexUnlocked(cwd, maxWaitMs = 1500) {
  const gitDir = readGitDirSyncFast(cwd);
  if (!gitDir) return;
  const lockPath = join(gitDir, 'index.lock');
  const deadline = Date.now() + maxWaitMs;
  while (existsSync(lockPath) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
  }
}

async function runGit(cwd, args, timeoutMs = 30000) {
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

function inferMainRepoFromWorktreePath(p) {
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

const repoRootCache = new Map();

async function resolveRepoRoot(workspaceInput) {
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
    throw err;
  }
}

function readGitDirSyncFast(repoPath) {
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

function readHeadHashSyncFast(gitDirAbs, headRaw) {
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

async function readHeadAndGitDir(cwd) {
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

async function readAllRefsOnce(cwd) {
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

function unquoteGitPath(raw) {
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

function parsePorcelainLine(line) {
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

function parseGitStatusOutput(stdout) {
  const statusLines = String(stdout || '').split('\n').filter(Boolean);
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

function fileHasConflictMarkers(absPath) {
  try {
    if (!existsSync(absPath)) return true;
    const st = statSync(absPath);
    if (!st.isFile()) return true;
    if (st.size > 4 * 1024 * 1024) return false;
    const buf = readFileSync(absPath);
    if (buf.includes(0)) return true; // binary conflict
    const text = buf.toString('utf-8');
    return /^<{7}(?:\s|$)|^>{7}(?:\s|$)/m.test(text);
  } catch {
    return true;
  }
}

function refineConflictStatus(repoRoot, statusObj) {
  if (!statusObj || !Array.isArray(statusObj.conflictFiles) || !statusObj.conflictFiles.length) {
    return { ...statusObj, resolvedUnstagedCount: 0 };
  }
  const realConflicts = [];
  const resolvedUnstaged = [];
  for (const item of statusObj.conflictFiles) {
    const absPath = join(repoRoot, item.file);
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

function parseRepoSnapshotParts({ currentBranch, headHash, statusObj, statusStdout, localStdout, remoteStdout, stashStdout, logStdout }) {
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
    .split('\n')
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
    .split('\n')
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
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, relTime, ...msg] = line.split('\t');
      return { ref, relTime, message: msg.join('\t') };
    });

  const commits = String(logStdout || '')
    .split('\n')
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

const submodulesStateCache = new Map();
const worktreeOtherCache = new Map();
const SILENT_POLL_CACHE_TTL_MS = process.platform === 'win32' ? 25000 : 4000;

async function getSubmodulesState(repoRoot, { isSilentPoll = false } = {}) {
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

function pathEntryExists(targetPath) {
  try {
    lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function sanitizeSlug(input) {
  const clean = String(input || '')
    .trim()
    .replace(/^origin\//, '')
    .replace(/[\\/:*?"<>|\s\x00-\x1f]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return (clean || 'wt').slice(0, 48);
}

function resolveAutoWorktreePath(mainRepoRoot, rawSlug) {
  const baseDir = join(dirname(mainRepoRoot), `${basename(mainRepoRoot)}-worktrees`);
  const slug = sanitizeSlug(rawSlug);
  let candidate = join(baseDir, slug);
  let idx = 2;
  while (pathEntryExists(candidate)) {
    candidate = join(baseDir, `${slug}-${idx}`);
    idx += 1;
  }
  return candidate;
}

// 将 node_modules 及本地同步项（无尾部斜杠）写入主仓库 .git/info/exclude，避免 symlink/本地文件被 Git 识别为未跟踪文件
function ensureExcludeNodeModules(mainRepoRoot, modsName = '', extraEntries = []) {
  try {
    const excludeFile = join(mainRepoRoot, '.git', 'info', 'exclude');
    mkdirSync(dirname(excludeFile), { recursive: true });
    const existing = existsSync(excludeFile) ? readFileSync(excludeFile, 'utf-8') : '';
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    const entries = ['node_modules', ...extraEntries];
    if (modsName) entries.push(`${modsName}/node_modules`);
    const missing = [...new Set(entries)].filter((e) => e && !lines.includes(e));
    if (!missing.length) return;
    const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
    writeFileSync(excludeFile, `${existing}${prefix}${missing.join('\n')}\n`, 'utf-8');
  } catch {}
}

const LOCAL_SYMLINK_DIRS = ['.agents', '.claude', '.gemini'];
const LOCAL_COPY_FILES = ['.env.local', '.env.development.local', '.mcp.json'];

function syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath) {
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const synced = [];
  for (const dirName of LOCAL_SYMLINK_DIRS) {
    const src = join(mainRepoRoot, dirName);
    const dst = join(wtPath, dirName);
    if (existsSync(src) && !pathEntryExists(dst)) {
      try {
        symlinkSync(src, dst, linkType);
        synced.push(dirName);
      } catch {}
    }
  }
  for (const fileName of LOCAL_COPY_FILES) {
    const src = join(mainRepoRoot, fileName);
    const dst = join(wtPath, fileName);
    if (existsSync(src) && !pathEntryExists(dst)) {
      try {
        copyFileSync(src, dst);
        synced.push(fileName);
      } catch {}
    }
  }
  if (synced.length) {
    ensureExcludeNodeModules(mainRepoRoot, '', synced);
  }
  return synced;
}

function fsPath(p) {
  return process.platform === 'win32' ? toNamespacedPath(p) : p;
}

function stripWinLongPrefix(p) {
  if (process.platform !== 'win32' || !p) return p;
  if (p.startsWith('\\\\?\\UNC\\')) return '\\\\' + p.slice(8);
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

async function renameWithRetry(src, dst, retries = 4) {
  let lastErr;
  for (let i = 0; i < retries; i += 1) {
    try {
      await fsp.rename(fsPath(src), fsPath(dst));
      return;
    } catch (err) {
      lastErr = err;
      if (process.platform !== 'win32' || (err?.code !== 'EPERM' && err?.code !== 'EBUSY' && err?.code !== 'EACCES')) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }
  throw lastErr;
}

function removeSymlinkSync(target) {
  const p = fsPath(target);
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p);
  }
}

async function removeDirFast(target) {
  if (!target) return;
  try {
    const st = lstatSync(fsPath(target));
    if (st.isSymbolicLink()) {
      removeSymlinkSync(target);
      return;
    }
  } catch {
    return;
  }
  if (process.platform !== 'win32') {
    const rmOk = await new Promise((resolveDone) => {
      execFile('rm', ['-rf', target], { timeout: 120000, windowsHide: true }, (err) => resolveDone(!err));
    });
    if (rmOk) return;
  }
  await fsp.rm(fsPath(target), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
}

// macOS APFS 零拷贝克隆：优先调用内核 clonefile(2) 目录级克隆（秒级完成、0 额外磁盘占用），不可用时回退 cp -cR
async function cloneDirDarwinCow(src, dst) {
  const safePyPaths = [
    '/Library/Developer/CommandLineTools/usr/bin/python3',
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
  ];
  const pyBin = safePyPaths.find((p) => existsSync(p));
  if (pyBin) {
    const pyScript = [
      'import ctypes, sys',
      'libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib")',
      'rc = libc.clonefile(sys.argv[1].encode(), sys.argv[2].encode(), 0)',
      'sys.exit(0 if rc == 0 else 1)',
    ].join('\n');
    const ok = await new Promise((resolveDone) => {
      execFile(pyBin, ['-c', pyScript, src, dst], { timeout: 60000, windowsHide: true }, (err) => resolveDone(!err));
    });
    if (ok) return true;
    await removeDirFast(dst);
  }
  return new Promise((resolveDone) => {
    execFile('/bin/cp', ['-cR', src, dst], { timeout: 180000, windowsHide: true }, (err) => resolveDone(!err));
  });
}

// Linux Btrfs/XFS 零拷贝 reflink 克隆
function cloneDirLinuxCow(src, dst) {
  return new Promise((resolveDone) => {
    execFile('cp', ['-a', '--reflink=always', src, dst], { timeout: 180000, windowsHide: true }, (err) => resolveDone(!err));
  });
}

function remapSymlinkTarget(rawTarget, srcRoot, dstRoot) {
  const cleanTarget = stripWinLongPrefix(rawTarget);
  if (!cleanTarget || !isAbsolute(cleanTarget)) return cleanTarget;
  const normSrc = resolve(stripWinLongPrefix(srcRoot));
  const normTarget = resolve(cleanTarget);
  const cmpSrc = process.platform === 'win32' ? normSrc.toLowerCase() : normSrc;
  const cmpTarget = process.platform === 'win32' ? normTarget.toLowerCase() : normTarget;
  const sep = process.platform === 'win32' ? '\\' : '/';
  if (cmpTarget === cmpSrc) return resolve(dstRoot);
  if (cmpTarget.startsWith(cmpSrc + sep)) {
    return join(resolve(dstRoot), normTarget.slice(normSrc.length + 1));
  }
  return cleanTarget;
}

// 跨平台零拷贝目录树克隆（Windows ReFS Dev Drive 自动走 CoW，NTFS 走免管理员硬链接，Linux 非 reflink 分区走硬链接）
// 全程使用真实目录结构，彻底规避 Webpack resolve.symlinks=false 导致的双模块实例与 HMR/懒编译卡死
async function cloneDirZeroCopyTree(srcRoot, dstRoot, finalDstRoot = dstRoot) {
  const CONCURRENCY = process.platform === 'win32' ? 24 : 48;
  const effectiveDstRoot = finalDstRoot || dstRoot;
  let fileMode = ''; // 'cow' | 'hardlink'
  let probePromise = null;
  let fatalErr = null;

  await fsp.mkdir(fsPath(dstRoot), { recursive: true });

  async function cloneSingleFile(srcFile, dstFile) {
    const nsSrc = fsPath(srcFile);
    const nsDst = fsPath(dstFile);
    if (!fileMode) {
      if (!probePromise) {
        probePromise = (async () => {
          try {
            await fsp.copyFile(nsSrc, nsDst, fsConstants.COPYFILE_FICLONE_FORCE);
            fileMode = 'cow';
            return true;
          } catch {
            await fsp.unlink(nsDst).catch(() => {});
            fileMode = 'hardlink';
            return false;
          }
        })();
        const handledFirst = await probePromise;
        if (handledFirst) return;
      } else {
        await probePromise;
      }
    }
    if (fileMode === 'cow') {
      try {
        await fsp.copyFile(nsSrc, nsDst, fsConstants.COPYFILE_FICLONE_FORCE);
        return;
      } catch {
        // 单个文件 CoW 异常时回退硬链或复制
      }
    }
    try {
      await fsp.link(nsSrc, nsDst);
    } catch (err) {
      if (err && (err.code === 'EXDEV' || err.code === 'ENOTSUP' || err.code === 'ENOSYS')) {
        const fatal = new Error(`clone unsupported: ${err.code}`);
        fatal.cloneUnsupported = true;
        throw fatal;
      }
      await fsp.copyFile(nsSrc, nsDst);
    }
  }

  async function cloneSingleSymlink(srcEntry, dstEntry) {
    try {
      const rawTarget = await fsp.readlink(fsPath(srcEntry));
      const remapped = remapSymlinkTarget(rawTarget, srcRoot, effectiveDstRoot);
      if (process.platform === 'win32') {
        const isDir = await fsp.stat(fsPath(srcEntry)).then((s) => s.isDirectory()).catch(() => false);
        if (isDir) {
          const finalEntryDir = join(effectiveDstRoot, relative(dstRoot, dirname(dstEntry)));
          const junctionTarget = isAbsolute(remapped) ? remapped : resolve(finalEntryDir, remapped);
          await fsp.symlink(junctionTarget, fsPath(dstEntry), 'junction');
          return;
        }
        try {
          await fsp.symlink(remapped, fsPath(dstEntry), 'file');
          return;
        } catch {
          const realSrc = isAbsolute(rawTarget) ? stripWinLongPrefix(rawTarget) : resolve(dirname(srcEntry), rawTarget);
          try {
            await fsp.link(fsPath(realSrc), fsPath(dstEntry));
          } catch {
            await fsp.copyFile(fsPath(realSrc), fsPath(dstEntry)).catch(() => {});
          }
          return;
        }
      }
      await fsp.symlink(remapped, dstEntry);
    } catch {}
  }

  const queue = [{ type: 'dir', src: srcRoot, dst: dstRoot, depth: 0 }];
  let inFlight = 0;

  await new Promise((resolveAll, rejectAll) => {
    const pump = () => {
      if (fatalErr) {
        if (inFlight === 0) rejectAll(fatalErr);
        return;
      }
      while (inFlight < CONCURRENCY && queue.length > 0 && !fatalErr) {
        const task = queue.shift();
        inFlight += 1;
        (async () => {
          if (task.type === 'dir') {
            if (task.depth > 0) {
              await fsp.mkdir(fsPath(task.dst), { recursive: true });
            }
            const entries = await fsp.readdir(fsPath(task.src), { withFileTypes: true });
            for (const entry of entries) {
              // 跳过顶层 .cache（避免污染新工作树的构建缓存并加速克隆）
              if (task.depth === 0 && entry.name === '.cache') continue;
              const s = join(task.src, entry.name);
              const d = join(task.dst, entry.name);
              if (entry.isDirectory()) {
                queue.push({ type: 'dir', src: s, dst: d, depth: task.depth + 1 });
              } else if (entry.isSymbolicLink()) {
                queue.push({ type: 'symlink', src: s, dst: d });
              } else if (entry.isFile()) {
                queue.push({ type: 'file', src: s, dst: d });
              }
            }
          } else if (task.type === 'file') {
            await cloneSingleFile(task.src, task.dst);
          } else if (task.type === 'symlink') {
            await cloneSingleSymlink(task.src, task.dst);
          }
        })()
          .catch((err) => {
            if (err?.cloneUnsupported && !fatalErr) {
              fatalErr = err;
            }
          })
          .finally(() => {
            inFlight -= 1;
            if (fatalErr) {
              if (inFlight === 0) rejectAll(fatalErr);
            } else if (queue.length === 0 && inFlight === 0) {
              resolveAll();
            } else {
              pump();
            }
          });
      }
      if (queue.length === 0 && inFlight === 0) {
        if (fatalErr) rejectAll(fatalErr);
        else resolveAll();
      }
    };
    pump();
  });

  return { mode: fileMode || 'hardlink' };
}

const activeDepsClones = new Map();

function wtPathKey(p) {
  const norm = resolve(String(p || '')).normalize('NFC');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function cancelActiveDepsClone(wtPath) {
  const key = wtPathKey(wtPath);
  const job = activeDepsClones.get(key);
  if (job) {
    job.cancelled = true;
    activeDepsClones.delete(key);
  }
}

async function evictDirInBackground(target, trashParentDir = '') {
  if (!target) return;
  try {
    const st = lstatSync(fsPath(target));
    if (st.isSymbolicLink()) {
      removeSymlinkSync(target);
      return;
    }
  } catch {
    return;
  }
  const baseParent = trashParentDir || dirname(target);
  const trashPath = join(baseParent, `.gb-trash-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    await renameWithRetry(target, trashPath);
    // 后台异步彻底清理，不阻塞创建/移除工作树
    removeDirFast(trashPath).catch(() => {});
    return;
  } catch {
    await removeDirFast(target);
  }
}

async function stageCloneNodeModules(src, stagingParentDir, finalDstRoot = '') {
  if (!existsSync(src)) return { ok: false, tmpDst: '', mode: '' };
  mkdirSync(stagingParentDir, { recursive: true });
  const tmpDst = join(stagingParentDir, `.gb-nm-clone-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  let clonedMode = '';
  try {
    if (process.platform === 'darwin') {
      const ok = await cloneDirDarwinCow(src, tmpDst);
      if (ok) {
        clonedMode = 'cow';
        await evictDirInBackground(join(tmpDst, '.cache'), stagingParentDir);
      }
    } else if (process.platform === 'linux') {
      const ok = await cloneDirLinuxCow(src, tmpDst);
      if (ok) {
        clonedMode = 'cow';
        await evictDirInBackground(join(tmpDst, '.cache'), stagingParentDir);
      }
    }

    if (!clonedMode) {
      await removeDirFast(tmpDst);
      const res = await cloneDirZeroCopyTree(src, tmpDst, finalDstRoot || tmpDst);
      clonedMode = res.mode;
    }

    try {
      writeFileSync(
        fsPath(join(tmpDst, '.gb-deps-meta.json')),
        JSON.stringify({ mode: clonedMode, source: src, createdAt: new Date().toISOString() }),
        'utf-8'
      );
    } catch {}

    return { ok: true, tmpDst, mode: clonedMode };
  } catch {
    await evictDirInBackground(tmpDst, stagingParentDir);
    return { ok: false, tmpDst: '', mode: '' };
  }
}

async function cloneSingleNodeModules(src, dst, { preferSymlink = false, upgradeSymlink = false } = {}) {
  if (!existsSync(src)) return { ok: false, mode: '', upgraded: false, error: '主仓库 node_modules 不存在' };
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  let existingIsSymlink = false;
  if (pathEntryExists(dst)) {
    try {
      existingIsSymlink = lstatSync(fsPath(dst)).isSymbolicLink();
    } catch {}
    if (!upgradeSymlink || !existingIsSymlink) {
      return { ok: false, mode: '', upgraded: false };
    }
  }

  if (preferSymlink) {
    if (existingIsSymlink) return { ok: false, mode: '', upgraded: false };
    try {
      symlinkSync(src, dst, linkType);
      return { ok: true, mode: 'symlink', upgraded: false };
    } catch {
      return { ok: false, mode: '', upgraded: false };
    }
  }

  const stagingParent = dirname(dst);
  const staged = await stageCloneNodeModules(src, stagingParent, dst);
  if (staged.ok && staged.tmpDst) {
    try {
      if (existingIsSymlink) {
        removeSymlinkSync(dst);
      }
      await renameWithRetry(staged.tmpDst, dst);
      return { ok: true, mode: staged.mode, upgraded: existingIsSymlink };
    } catch (err) {
      await evictDirInBackground(staged.tmpDst, stagingParent);
      if (upgradeSymlink && existingIsSymlink) {
        return {
          ok: false,
          mode: '',
          upgraded: false,
          error: `升级克隆失败（${err?.code || '目录被占用'}），请先停止该工作树的 dev 服务或终端占用后再试`,
        };
      }
    }
  } else if (upgradeSymlink && existingIsSymlink) {
    return {
      ok: false,
      mode: '',
      upgraded: false,
      error: '零拷贝/硬链克隆失败（可能跨磁盘分区或权限受限）',
    };
  }

  if (!pathEntryExists(dst) && !upgradeSymlink) {
    try {
      symlinkSync(src, dst, linkType);
      return { ok: true, mode: 'symlink', upgraded: false };
    } catch {}
  }
  return { ok: false, mode: '', upgraded: false };
}

async function linkSharedNodeModules(mainRepoRoot, wtPath, modsName = '', options = {}) {
  let count = 0;
  let mode = '';
  let upgraded = false;
  let error = '';
  const mainModules = join(mainRepoRoot, 'node_modules');
  const wtModules = join(wtPath, 'node_modules');
  const rootRes = await cloneSingleNodeModules(mainModules, wtModules, options);
  if (rootRes.ok) {
    count += 1;
    mode = rootRes.mode;
    if (rootRes.upgraded) upgraded = true;
  } else if (rootRes.error) {
    error = rootRes.error;
  }
  if (modsName) {
    const mainSubModules = join(mainRepoRoot, modsName, 'node_modules');
    const wtSubDir = join(wtPath, modsName);
    const wtSubModules = join(wtSubDir, 'node_modules');
    if (existsSync(mainSubModules) && existsSync(wtSubDir)) {
      const subRes = await cloneSingleNodeModules(mainSubModules, wtSubModules, options);
      if (subRes.ok) {
        count += 1;
        if (!mode) mode = subRes.mode;
        if (subRes.upgraded) upgraded = true;
      } else if (!error && subRes.error) {
        error = subRes.error;
      }
    }
    // 将旧软链升级为实体克隆目录时，顺带清理子包下可能残留的旧构建缓存
    if (upgraded && existsSync(join(wtSubDir, '.cache'))) {
      await removeDirFast(join(wtSubDir, '.cache'));
    }
  }
  if (count > 0 || pathEntryExists(wtModules)) {
    ensureExcludeNodeModules(mainRepoRoot, modsName);
  }
  return { count, mode, upgraded, error };
}

function unlinkOnlySymlinksInWorktree(wtPath, modsName = '') {
  const candidates = [
    join(wtPath, 'node_modules'),
    ...LOCAL_SYMLINK_DIRS.map((d) => join(wtPath, d)),
  ];
  if (modsName) candidates.push(join(wtPath, modsName, 'node_modules'));
  for (const target of candidates) {
    try {
      const st = lstatSync(fsPath(target));
      if (st.isSymbolicLink()) {
        removeSymlinkSync(target);
      }
    } catch {}
  }
}

async function removeWorktreeFast(mainRepoRoot, wtPath, modsName = '', subPaths = [], force = false) {
  if (!wtPath || !mainRepoRoot || samePath(wtPath, mainRepoRoot)) return { partialDirLocked: false };
  cancelActiveDepsClone(wtPath);
  const wtKey = process.platform === 'win32' ? resolve(wtPath).toLowerCase() : resolve(wtPath);
  repoRootCache.delete(wtKey);
  if (!existsSync(wtPath)) {
    await runGit(mainRepoRoot, ['worktree', 'prune'], 30000).catch(() => {});
    return { partialDirLocked: false };
  }
  // 1. 先摘掉所有指向主仓库的软链/Junction（双保险，防后台删除触碰主仓库）
  unlinkOnlySymlinksInWorktree(wtPath, modsName);
  // 2. 极速路径：rename 移出目录（~1ms）+ git worktree prune（~50ms）+ 后台静默清理（15s -> 0.15s，兼容 macOS/Windows/Linux）
  const trashPath = join(dirname(wtPath), `.gb-trash-wt-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    await renameWithRetry(wtPath, trashPath);
    await runGit(mainRepoRoot, ['worktree', 'prune'], 30000);
    removeDirFast(trashPath).catch(() => {});
    return { partialDirLocked: false };
  } catch {
    // 目录被占用（如 Windows 终端/进程正锁住该目录）时回退常规移除流程
  }
  await cleanupWorktreeDepsAndLinks(wtPath, mainRepoRoot, modsName);
  if (subPaths.length) {
    await runGit(wtPath, ['submodule', 'deinit', '--all', '-f'], 30000).catch(() => {});
  }
  const args = ['worktree', 'remove'];
  if (force || subPaths.length) args.push('--force', '--force');
  args.push(wtPath);
  try {
    await runGit(mainRepoRoot, args, 60000);
    return { partialDirLocked: false };
  } catch (rmErr) {
    // Windows 下若 PowerShell/进程以该工作树为当前目录，git worktree remove 会删除 .git 后因无法 rmdir 而报错；
    // 此时手动清理工作树元数据 + prune，并延迟尝试清理残留目录，不阻断删分支与切回主区
    if (process.platform === 'win32') {
      try {
        const dotGit = join(wtPath, '.git');
        if (existsSync(dotGit)) {
          try { unlinkSync(fsPath(dotGit)); } catch {}
        }
        await runGit(mainRepoRoot, ['worktree', 'prune'], 30000).catch(() => {});
        const stillListed = await getWorktreesBasic(mainRepoRoot)
          .then((list) => list.some((w) => samePath(w.path, wtPath)))
          .catch(() => false);
        if (!stillListed || !existsSync(dotGit)) {
          for (const delay of [1000, 4000]) {
            const t = setTimeout(() => { removeDirFast(wtPath).catch(() => {}); }, delay);
            if (typeof t.unref === 'function') t.unref();
          }
          return { partialDirLocked: true };
        }
      } catch {}
    }
    throw rmErr;
  }
}

async function cleanupWorktreeDepsAndLinks(wtPath, mainRepoRoot, modsName = '') {
  if (!wtPath || !mainRepoRoot || samePath(wtPath, mainRepoRoot)) return;
  cancelActiveDepsClone(wtPath);
  const trashParent = dirname(wtPath);
  const nmTargets = [join(wtPath, 'node_modules')];
  if (modsName) nmTargets.push(join(wtPath, modsName, 'node_modules'));
  for (const target of nmTargets) {
    await evictDirInBackground(target, trashParent);
  }
  for (const d of LOCAL_SYMLINK_DIRS) {
    const target = join(wtPath, d);
    try {
      const st = lstatSync(fsPath(target));
      if (st.isSymbolicLink()) {
        removeSymlinkSync(target);
      }
    } catch {}
  }
  // 清理自动复制的本地配置文件（仅在移除工作树时）
  for (const f of LOCAL_COPY_FILES) {
    const p = join(wtPath, f);
    try {
      if (existsSync(p) && statSync(p).isFile()) {
        unlinkSync(p);
      }
    } catch {}
  }
}

async function resolveWorktreeGitDir(wtPath) {
  const fast = readGitDirSyncFast(wtPath);
  if (fast) return fast;
  const { stdout } = await runGit(wtPath, ['rev-parse', '--git-dir']).catch(() => ({ stdout: '' }));
  const raw = stdout.trim();
  if (!raw) return '';
  return isAbsolute(raw) ? raw : join(wtPath, raw);
}

async function readWorktreeConflictMeta(wtPath, knownGitDir = '') {
  try {
    const gd = knownGitDir || await resolveWorktreeGitDir(wtPath);
    if (!gd) return null;
    const f = join(gd, 'gb-conflict-target.json');
    if (!existsSync(f)) return null;
    return JSON.parse(readFileSync(f, 'utf-8'));
  } catch {
    return null;
  }
}

async function writeWorktreeConflictMeta(wtPath, meta) {
  try {
    const gd = await resolveWorktreeGitDir(wtPath);
    if (!gd) return;
    writeFileSync(join(gd, 'gb-conflict-target.json'), JSON.stringify(meta), 'utf-8');
  } catch {}
}

async function detectMainBaseRef(mainRoot) {
  for (const ref of ['refs/remotes/origin/master', 'refs/remotes/origin/main', 'refs/heads/master', 'refs/heads/main']) {
    const ok = await runGit(mainRoot, ['show-ref', '--verify', '--quiet', ref]).then(() => true).catch(() => false);
    if (ok) {
      const shortName = ref.replace(/^refs\/(remotes|heads)\//, '');
      const { stdout } = await runGit(mainRoot, ['rev-parse', ref]).catch(() => ({ stdout: '' }));
      return { ref: shortName, hash: stdout.trim() };
    }
  }
  return { ref: '', hash: '' };
}

const PROJECTS_CACHE_TTL_MS = 120000;
const WORKSPACE_SESSION_CACHE_TTL_MS = 10 * 60 * 1000;
const WORKSPACE_SESSION_VERIFY_AGE_MS = 45000;
const PREWARM_COOLDOWN_MS = 90000;

let projectsCache = { ts: 0, projects: [] };
const projectRecordCache = new Map(); // projectId -> projectObj（增量缓存，避免每次 ReadProjects 全量读取历史项目）
const workspaceSessionCache = new Map(); // wtKey -> { ts, projectId, conversationId }
const workspaceSessionInflight = new Map(); // wtKey -> Promise
const prewarmAttemptedAt = new Map(); // wtKey -> ts
let listProjectsInflight = null;
let prewarmTimer = null;
let prewarmRunning = false;

const lsHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 6,
  scheduling: 'lifo',
});
let lsPreferredHost = null; // 缓存已验证直连主机，消除 Windows 下 localhost -> ::1 回环 SYN 退避

function invalidateProjectsCache() {
  projectsCache = { ts: 0, projects: [] };
}
function invalidateWorkspaceSessionCache(wtPath = '') {
  if (!wtPath) {
    workspaceSessionCache.clear();
    prewarmAttemptedAt.clear();
    return;
  }
  const k = wtPathKey(wtPath);
  workspaceSessionCache.delete(k);
  prewarmAttemptedAt.delete(k);
}

function parseLsEndpoint(lsAddr) {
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

function postLsHttpJson(hostname, port, hostHeader, reqPath, csrf, bodyStr, timeoutMs = 15000) {
  return new Promise((resolvePromise, rejectPromise) => {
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

async function listProjectsCached(force = false) {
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

async function callAntigravityLs(methodPath, payload = {}) {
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

function isWorktreePathPattern(p) {
  return /[/\\][^/\\]+-worktrees[/\\][^/\\]+[/\\]?$/.test(String(p || ''));
}

const subWorktreeNameGuardTimers = new Map();

function scheduleSubWorktreeProjectNameGuard(projectId, expectedProjName) {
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

function findMatchingProjectForPath(projects, targetAbs) {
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

function verifyCachedSessionInBackground(sessKey, cachedSess) {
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
function schedulePrewarmWorktreeSessions(worktrees) {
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

async function ensureConversationForWorkspace(wtPath, titleHint = '', forceNew = false, options = {}) {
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

    const createPayload = { projectId };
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

async function pruneOrphanWorktreeProjects() {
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

async function deleteWorkspaceProjectAndConversations(wtPath, mainRepoRoot) {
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

async function getSubmoduleEntries(repoRoot) {
  if (!existsSync(join(repoRoot, '.gitmodules'))) return [];
  try {
    const { stdout } = await runGit(repoRoot, [
      'config',
      '--file',
      '.gitmodules',
      '--get-regexp',
      '^submodule\\..*\\.path$',
    ]);
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^submodule\.(.+?)\.path\s+(.+)$/);
        return m ? { name: m[1].trim(), path: m[2].trim() } : null;
      })
      .filter((item) => item && item.path);
  } catch {
    return [];
  }
}

function isDirNonEmpty(dirPath) {
  try {
    return existsSync(dirPath) && readdirSync(dirPath).some((n) => n !== '.git');
  } catch {
    return false;
  }
}

async function repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath) {
  const mainSub = join(mainRepoRoot, subPath);
  const wtSub = join(wtPath, subPath);
  if (!existsSync(join(mainSub, '.git')) || !existsSync(join(wtSub, '.git'))) return;
  try {
    const wtUrlRes = await runGit(wtSub, ['remote', 'get-url', 'origin']).catch(() => ({ stdout: '' }));
    const wtUrl = wtUrlRes.stdout.trim();
    if (wtUrl && !/^file:\/\//i.test(wtUrl)) return;
    const origUrlRes = await runGit(mainSub, ['remote', 'get-url', 'origin']).catch(() => ({ stdout: '' }));
    const origUrl = origUrlRes.stdout.trim();
    if (origUrl && !/^file:\/\//i.test(origUrl)) {
      await runGit(wtSub, ['remote', 'set-url', 'origin', origUrl]).catch(() => {});
    }
  } catch {}
}

async function initWorktreeSubmodules(mainRepoRoot, wtPath) {
  const entries = await getSubmoduleEntries(mainRepoRoot);
  if (!entries.length) return;
  for (const { name: subName, path: subPath } of entries) {
    const mainSub = join(mainRepoRoot, subPath);
    const wtSub = join(wtPath, subPath);
    const hasMainSubGit = existsSync(join(mainSub, '.git'));
    if (hasMainSubGit) {
      const mainSubFileUrl = pathToFileURL(resolve(mainSub)).href;
      const tryOfflineClone = async () => {
        let targetSha = '';
        const lsRes = await runGit(wtPath, ['ls-tree', 'HEAD', '--', subPath]).catch(() => ({ stdout: '' }));
        const mSha = String(lsRes.stdout || '').match(/^\d+\s+commit\s+([0-9a-f]{40})\b/m);
        if (mSha && mSha[1]) targetSha = mSha[1];

        if (existsSync(wtSub) && !isDirNonEmpty(wtSub)) {
          await removeDirFast(wtSub);
        }
        if (!existsSync(wtSub)) {
          await runGit(wtPath, [...NO_HOOKS_ARGS, '-c', 'protocol.file.allow=always', '-c', 'checkout.workers=0', 'clone', '--no-hardlinks', '--no-checkout', mainSub, wtSub], 60000);
          if (targetSha) {
            await runGit(wtSub, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', 'checkout', '--detach', targetSha], 60000).catch(async () => {
              await runGit(wtSub, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', 'checkout', '--detach', 'HEAD'], 60000);
            });
          } else {
            await runGit(wtSub, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', 'checkout', '--detach', 'HEAD'], 60000);
          }
          const origUrlRes = await runGit(mainSub, ['remote', 'get-url', 'origin']).catch(() => ({ stdout: '' }));
          const origUrl = origUrlRes.stdout.trim();
          if (origUrl) {
            await runGit(wtSub, ['remote', 'set-url', 'origin', origUrl]).catch(() => {});
          }
        }
        return isDirNonEmpty(wtSub);
      };

      // Windows 优先走离线直克隆：彻底跳过 git submodule 内部拉起 sh.exe/conhost 闪黑框，同时绕过协议限制
      if (process.platform === 'win32') {
        try {
          if (await tryOfflineClone()) {
            await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
            continue;
          }
        } catch {}
      }

      // 1. 尝试标准 git submodule update（使用标准 file:/// URL + protocol.file.allow=always，禁用 hooks）
      try {
        await runGit(wtPath, [...NO_HOOKS_ARGS, '-c', 'protocol.file.allow=always', '-c', 'checkout.workers=0', '-c', `submodule.${subName}.url=${mainSubFileUrl}`, 'submodule', 'update', '--init', '--', subPath], 60000);
        if (isDirNonEmpty(wtSub)) {
          await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
          continue;
        }
      } catch {}

      // 2. 非 Windows 离线直克隆兜底
      if (process.platform !== 'win32') {
        try {
          if (await tryOfflineClone()) {
            await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
            continue;
          }
        } catch {}
      }

      try {
        await runGit(wtPath, [...NO_HOOKS_ARGS, '-c', 'protocol.file.allow=always', '-c', 'checkout.workers=0', 'submodule', 'update', '--init', '--reference', mainSubFileUrl, '--', subPath], 60000);
        if (isDirNonEmpty(wtSub)) {
          await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
          continue;
        }
      } catch {}
    }

    await runGit(wtPath, [...NO_HOOKS_ARGS, '-c', 'protocol.file.allow=always', '-c', 'checkout.workers=0', 'submodule', 'update', '--init', '--', subPath], 60000).catch(() => {});

    // 3. 最终兜底：若上述所有 git 命令仍导致子模块为空目录而主仓库子模块有效，直接过滤复制源码文件，确保项目可正常启动
    if (!isDirNonEmpty(wtSub) && isDirNonEmpty(mainSub)) {
      try {
        mkdirSync(wtSub, { recursive: true });
        cpSync(fsPath(mainSub), fsPath(wtSub), {
          recursive: true,
          filter: (src) => {
            const rel = relative(mainSub, src);
            if (!rel) return true;
            const firstSeg = rel.split(/[\\/]/)[0];
            return firstSeg !== 'node_modules' && firstSeg !== '.cache';
          },
        });
      } catch {}
    }
  }
}

function findExecutableInPath(names = []) {
  const pathDirs = String(process.env.PATH || '').split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of pathDirs) {
    for (const name of names) {
      for (const ext of exts) {
        const full = join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
        if (existsSync(full)) return full;
      }
    }
  }
  return '';
}

function detectInstalledIdes() {
  if (process.platform === 'darwin') {
    const appRoots = ['/Applications', join(homedir(), 'Applications')];
    const candidates = [
      { id: 'antigravity-ide', name: 'Antigravity IDE', apps: ['Antigravity IDE.app'], cli: 'Contents/Resources/app/bin/antigravity-ide' },
      { id: 'antigravity-code', name: 'Antigravity Code', apps: ['Antigravity Code.app'], cli: 'Contents/Resources/app/bin/antigravity-ide' },
      { id: 'antigravity', name: 'Antigravity', apps: ['Antigravity.app'], cli: 'Contents/Resources/app/bin/antigravity', requireCli: true },
      { id: 'cursor', name: 'Cursor', apps: ['Cursor.app'], cli: 'Contents/Resources/app/bin/cursor' },
      { id: 'vscode', name: 'VS Code', apps: ['Visual Studio Code.app'], cli: 'Contents/Resources/app/bin/code' },
      { id: 'vscode-insiders', name: 'VS Code Insiders', apps: ['Visual Studio Code - Insiders.app'], cli: 'Contents/Resources/app/bin/code-insiders' },
      { id: 'trae', name: 'Trae', apps: ['Trae.app'], cli: 'Contents/Resources/app/bin/trae' },
      { id: 'windsurf', name: 'Windsurf', apps: ['Windsurf.app'], cli: 'Contents/Resources/app/bin/windsurf' },
      { id: 'kiro', name: 'Kiro', apps: ['Kiro.app'], cli: 'Contents/Resources/app/bin/kiro' },
      { id: 'zed', name: 'Zed', apps: ['Zed.app'] },
      { id: 'webstorm', name: 'WebStorm', apps: ['WebStorm.app'] },
      { id: 'idea', name: 'IntelliJ IDEA', apps: ['IntelliJ IDEA.app', 'IntelliJ IDEA CE.app'] },
      { id: 'pycharm', name: 'PyCharm', apps: ['PyCharm.app', 'PyCharm CE.app'] },
      { id: 'goland', name: 'GoLand', apps: ['GoLand.app'] },
      { id: 'fleet', name: 'Fleet', apps: ['Fleet.app'] },
      { id: 'sublime', name: 'Sublime Text', apps: ['Sublime Text.app'], cli: 'Contents/SharedSupport/bin/subl' },
      { id: 'xcode', name: 'Xcode', apps: ['Xcode.app'] },
    ];
    const found = [];
    for (const item of candidates) {
      let matchedPath = '';
      for (const root of appRoots) {
        for (const appName of item.apps) {
          const full = join(root, appName);
          if (existsSync(full)) {
            matchedPath = full;
            break;
          }
        }
        if (matchedPath) break;
      }
      if (!matchedPath) continue;
      const cliPath = item.cli && existsSync(join(matchedPath, item.cli)) ? join(matchedPath, item.cli) : '';
      if (item.requireCli && !cliPath) continue;
      found.push({ id: item.id, name: item.name, path: matchedPath, cliPath });
    }
    return found;
  }

  const localPrograms = process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs') : '';
  const candidates = [
    { id: 'antigravity', name: 'Antigravity', bins: ['antigravity', 'agy'], winPaths: ['Antigravity/Antigravity.exe'] },
    { id: 'cursor', name: 'Cursor', bins: ['cursor'], winPaths: ['cursor/Cursor.exe'] },
    { id: 'vscode', name: 'VS Code', bins: ['code'], winPaths: ['Microsoft VS Code/Code.exe'] },
    { id: 'vscode-insiders', name: 'VS Code Insiders', bins: ['code-insiders'], winPaths: ['Microsoft VS Code Insiders/Code - Insiders.exe'] },
    { id: 'trae', name: 'Trae', bins: ['trae'], winPaths: ['Trae/Trae.exe'] },
    { id: 'windsurf', name: 'Windsurf', bins: ['windsurf'], winPaths: ['Windsurf/Windsurf.exe'] },
    { id: 'kiro', name: 'Kiro', bins: ['kiro'], winPaths: ['Kiro/Kiro.exe'] },
    { id: 'zed', name: 'Zed', bins: ['zed'], winPaths: [] },
    { id: 'webstorm', name: 'WebStorm', bins: ['webstorm', 'webstorm64'], winPaths: [] },
    { id: 'idea', name: 'IntelliJ IDEA', bins: ['idea', 'idea64'], winPaths: [] },
    { id: 'fleet', name: 'Fleet', bins: ['fleet'], winPaths: ['Fleet/Fleet.exe'] },
    { id: 'sublime', name: 'Sublime Text', bins: ['subl'], winPaths: [] },
  ];
  const found = [];
  for (const item of candidates) {
    let binPath = findExecutableInPath(item.bins);
    if (!binPath && localPrograms && Array.isArray(item.winPaths)) {
      for (const rel of item.winPaths) {
        const full = join(localPrograms, rel);
        if (existsSync(full)) {
          binPath = full;
          break;
        }
      }
    }
    if (binPath) found.push({ id: item.id, name: item.name, path: binPath });
  }
  return found;
}

function openFileInIde(workspacePath, relFile, line = 0, ideId = '') {
  return new Promise((resolveOpen, rejectOpen) => {
    if (!workspacePath || !existsSync(workspacePath)) {
      return rejectOpen(new Error('工作区目录不存在'));
    }
    const cleanRel = String(relFile || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel) return rejectOpen(new Error('未指定文件'));
    const rootAbs = resolve(workspacePath);
    const absFile = resolve(rootAbs, cleanRel);
    const relCheck = relative(rootAbs, absFile);
    if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
      return rejectOpen(new Error('非法文件路径'));
    }
    if (!existsSync(absFile)) {
      return rejectOpen(new Error('文件不存在或已被删除'));
    }
    const ides = detectInstalledIdes();
    if (!ides.length) {
      const err = new Error('未检测到已安装的 IDE');
      err.code = 'NO_IDE';
      return rejectOpen(err);
    }
    const chosen = (ideId && ides.find((i) => i.id === ideId)) || ides[0];
    const targetLine = Number(line) > 0 ? Math.floor(Number(line)) : 0;
    const isVscodeFamily = ['antigravity-ide', 'antigravity-code', 'antigravity', 'cursor', 'vscode', 'vscode-insiders', 'trae', 'windsurf', 'kiro'].includes(chosen.id);
    const isJetbrains = ['webstorm', 'idea', 'pycharm', 'goland'].includes(chosen.id);
    const isColonLine = chosen.id === 'sublime' || chosen.id === 'zed';
    const fileWithLine = targetLine > 0 ? `${absFile}:${targetLine}` : absFile;
    const okPayload = {
      ideId: chosen.id,
      ideName: chosen.name,
      message: `已在 ${chosen.name} 中打开`,
    };

    if (process.platform === 'darwin') {
      const cleanEnv = {
        HOME: homedir(),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
        USER: process.env.USER || '',
        LOGNAME: process.env.LOGNAME || process.env.USER || '',
        TMPDIR: process.env.TMPDIR || '/tmp',
      };
      if (chosen.cliPath && isVscodeFamily) {
        const cliArgs = targetLine > 0 ? [rootAbs, '-g', fileWithLine] : [rootAbs, absFile];
        execFile(chosen.cliPath, cliArgs, { env: cleanEnv, timeout: 15000 }, (err) => {
          if (err) {
            execFile('/usr/bin/open', ['-a', chosen.path, rootAbs, absFile], { env: cleanEnv }, (openErr) =>
              (openErr ? rejectOpen(openErr) : resolveOpen(okPayload)));
          } else {
            resolveOpen(okPayload);
          }
        });
        return;
      }
      if (chosen.cliPath && isColonLine) {
        execFile(chosen.cliPath, [rootAbs, fileWithLine], { env: cleanEnv, timeout: 15000 }, (err) => (err ? rejectOpen(err) : resolveOpen(okPayload)));
        return;
      }
      if (isJetbrains) {
        const jbArgs = targetLine > 0
          ? ['-a', chosen.path, '--args', rootAbs, '--line', String(targetLine), absFile]
          : ['-a', chosen.path, '--args', rootAbs, absFile];
        execFile('/usr/bin/open', jbArgs, { env: cleanEnv }, (err) =>
          (err ? rejectOpen(err) : resolveOpen(okPayload)));
        return;
      }
      execFile('/usr/bin/open', ['-a', chosen.path, rootAbs, absFile], { env: cleanEnv }, (err) => (err ? rejectOpen(err) : resolveOpen(okPayload)));
      return;
    }

    const cliArgs = isVscodeFamily
      ? (targetLine > 0 ? [rootAbs, '-g', fileWithLine] : [rootAbs, absFile])
      : isJetbrains
        ? (targetLine > 0 ? [rootAbs, '--line', String(targetLine), absFile] : [rootAbs, absFile])
        : isColonLine
          ? [rootAbs, fileWithLine]
          : [rootAbs, absFile];

    if (process.platform === 'win32') {
      let settled = false;
      const done = (payload) => {
        if (!settled) {
          settled = true;
          resolveOpen(payload);
        }
      };
      const quoted = cliArgs.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ');
      const child = /\.(cmd|bat)$/i.test(chosen.path)
        ? spawn('cmd.exe', ['/d', '/s', '/c', `"${chosen.path}" ${quoted}`], { detached: true, stdio: 'ignore', windowsHide: true })
        : spawn(chosen.path, cliArgs, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          rejectOpen(err);
        }
      });
      child.unref();
      setTimeout(() => done(okPayload), 180);
      return;
    }

    const child = spawn(chosen.path, cliArgs, { detached: true, stdio: 'ignore' });
    child.on('error', (err) => rejectOpen(err));
    child.unref();
    setTimeout(() => resolveOpen(okPayload), 180);
  });
}

function openWorktreeTarget(worktreePath, target = 'finder', ideId = '') {
  return new Promise((resolveOpen, rejectOpen) => {
    if (!worktreePath || !existsSync(worktreePath)) {
      return rejectOpen(new Error('工作树目录不存在'));
    }
    const absPath = resolve(worktreePath);
    if (target === 'ide') {
      const ides = detectInstalledIdes();
      if (!ides.length) {
        return rejectOpen(new Error('未检测到已安装的 IDE'));
      }
      const chosen = (ideId && ides.find((i) => i.id === ideId)) || ides[0];
      if (process.platform === 'darwin') {
        const openArgs = chosen.cliPath
          ? ['-n', '-a', chosen.path, '--args', '-n', absPath]
          : ['-a', chosen.path, absPath];
        const cleanEnv = {
          HOME: homedir(),
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin',
          USER: process.env.USER || '',
          LOGNAME: process.env.LOGNAME || process.env.USER || '',
          TMPDIR: process.env.TMPDIR || '/tmp',
        };
        execFile('/usr/bin/open', openArgs, { env: cleanEnv }, (err) => (err ? rejectOpen(err) : resolveOpen(`已在 ${chosen.name} 中打开`)));
      } else if (process.platform === 'win32') {
        let settled = false;
        const done = (msg) => {
          if (!settled) {
            settled = true;
            resolveOpen(msg);
          }
        };
        const child = /\.(cmd|bat)$/i.test(chosen.path)
          ? spawn('cmd.exe', ['/d', '/s', '/c', `"${chosen.path}" "${absPath}"`], { detached: true, stdio: 'ignore', windowsHide: true })
          : spawn(chosen.path, [absPath], { detached: true, stdio: 'ignore', windowsHide: true });
        child.on('error', (err) => {
          if (!settled) {
            settled = true;
            rejectOpen(err);
          }
        });
        child.unref();
        setTimeout(() => done(`已在 ${chosen.name} 中打开`), 180);
      } else {
        const child = spawn(chosen.path, [absPath], { detached: true, stdio: 'ignore' });
        child.on('error', (err) => rejectOpen(err));
        child.unref();
        setTimeout(() => resolveOpen(`已在 ${chosen.name} 中打开`), 180);
      }
      return;
    }
    if (target === 'terminal') {
      if (process.platform === 'darwin') {
        const app = existsSync('/Applications/Ghostty.app') ? 'Ghostty' : 'Terminal';
        execFile('open', ['-a', app, absPath], (err) => (err ? rejectOpen(err) : resolveOpen(`已在 ${app} 中打开`)));
      } else if (process.platform === 'win32') {
        // 优先使用 Windows Terminal (wt.exe)，未安装时自动回退到 PowerShell / CMD
        let settled = false;
        const done = (msg) => {
          if (!settled) {
            settled = true;
            resolveOpen(msg);
          }
        };
        const termEnv = buildWinWorktreeTerminalEnv(process.env);
        const wtChild = spawn('wt.exe', ['-d', absPath], { detached: true, stdio: 'ignore', windowsHide: true, env: termEnv });
        wtChild.on('error', () => {
          try {
            const ps = spawn('cmd.exe', ['/c', 'start', '""', '/D', absPath, 'powershell.exe'], {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
              env: termEnv,
            });
            ps.on('error', (err) => {
              if (!settled) {
                settled = true;
                rejectOpen(err);
              }
            });
            ps.unref();
            done('已在 PowerShell 中打开');
          } catch (err) {
            if (!settled) {
              settled = true;
              rejectOpen(err);
            }
          }
        });
        wtChild.unref();
        setTimeout(() => done('已在终端中打开'), 180);
      } else {
        const term = spawn('x-terminal-emulator', ['--working-directory', absPath], { detached: true, stdio: 'ignore' });
        term.on('error', () => rejectOpen(new Error('未找到可用的系统终端')));
        term.unref();
        setTimeout(() => resolveOpen('已在终端中打开'), 180);
      }
      return;
    }
    if (process.platform === 'darwin') {
      execFile('open', [absPath], (err) => (err ? rejectOpen(err) : resolveOpen('已在访达中打开')));
    } else if (process.platform === 'win32') {
      spawn('explorer.exe', [absPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      resolveOpen('已在资源管理器中打开');
    } else {
      spawn('xdg-open', [absPath], { detached: true, stdio: 'ignore' }).unref();
      resolveOpen('已在文件管理器中打开');
    }
  });
}

function findMrScriptPath(repoRoot) {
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

function detectMrModsName(repoRoot, submodules = []) {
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

function parseWorktreePorcelain(stdout) {
  const blocks = String(stdout || '').trim().split(/\n\n+/).filter(Boolean);
  const items = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const lines = blocks[i].split('\n');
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

async function getWorktreesBasic(repoRoot) {
  const { stdout } = await runGit(repoRoot, ['worktree', 'list', '--porcelain']).catch(() => ({ stdout: '' }));
  return parseWorktreePorcelain(stdout);
}

async function getWorktreesState(repoRoot, opts = {}) {
  const { stdout } = await runGit(repoRoot, ['worktree', 'list', '--porcelain']).catch(() => ({ stdout: '' }));
  const rawList = parseWorktreePorcelain(stdout);
  if (!rawList.length) return [];

  const mainRoot = rawList[0].path;
  const hasSubWtNodeModules = rawList.some((wt, idx) => {
    if (idx === 0 || !existsSync(wt.path)) return false;
    return pathEntryExists(join(wt.path, 'node_modules'));
  });
  if (hasSubWtNodeModules) {
    ensureExcludeNodeModules(mainRoot);
  }

  const mainBase = opts.mainBase?.ref ? opts.mainBase : await detectMainBaseRef(mainRoot);
  const remoteShortSet = opts.remoteShortSet instanceof Set ? opts.remoteShortSet : null;
  const isSilentPoll = Boolean(opts.isSilentPoll);
  const activeNorm = resolve(repoRoot);
  const results = await Promise.all(
    rawList.map(async (wt) => {
      const exists = existsSync(wt.path);
      const isActive = samePath(wt.path, activeNorm);
      const wtKey = wtPathKey(wt.path);
      let statusInfo = { ahead: 0, behind: 0, upstream: '', changesCount: 0, conflictsCount: 0 };
      let shortHash = wt.head ? wt.head.slice(0, 7) : '';
      let relTime = '';
      let subject = '';
      let unpushedCount = 0;
      let isMergedToMain = false;
      let isMerging = false;
      let hasRemote = false;
      let conflictTarget = null;
      let remoteTempBranch = '';
      if (exists) {
        const cachedOther = !isActive && isSilentPoll ? worktreeOtherCache.get(wtKey) : null;
        if (cachedOther && Date.now() - cachedOther.ts < SILENT_POLL_CACHE_TTL_MS && cachedOther.head === wt.head && cachedOther.branch === wt.branch) {
          statusInfo = cachedOther.statusInfo;
          shortHash = cachedOther.shortHash;
          relTime = cachedOther.relTime;
          subject = cachedOther.subject;
          unpushedCount = cachedOther.unpushedCount;
          isMergedToMain = cachedOther.isMergedToMain;
          isMerging = cachedOther.isMerging;
          hasRemote = cachedOther.hasRemote;
          conflictTarget = cachedOther.conflictTarget;
          remoteTempBranch = cachedOther.remoteTempBranch;
        } else {
          const gitDirAbs = (isActive && opts.activeGitDirAbs) ? opts.activeGitDirAbs : await resolveWorktreeGitDir(wt.path);
          const [st, logInfo, cMeta] = await Promise.all([
            (isActive && opts.activeStatusObj)
              ? Promise.resolve(opts.activeStatusObj)
              : runGit(wt.path, ['status', '--porcelain=v1', '-b', '-unormal'])
                  .then((r) => refineConflictStatus(wt.path, parseGitStatusOutput(r.stdout)))
                  .catch(() => ({ ahead: 0, behind: 0, upstream: '', files: [], conflictFiles: [] })),
            (isActive && opts.activeFirstCommit)
              ? Promise.resolve(opts.activeFirstCommit)
              : runGit(wt.path, ['log', '-1', '--format=%h\t%cr\t%s'])
                  .then((r) => {
                    const [h, rt, ...subj] = (r.stdout || '').trim().split('\t');
                    return { h: h || '', rt: rt || '', subj: subj.join('\t') || '' };
                  })
                  .catch(() => ({ h: '', rt: '', subj: '' })),
            wt.isMain ? Promise.resolve(null) : readWorktreeConflictMeta(wt.path, gitDirAbs),
          ]);
          statusInfo = {
            ahead: st.ahead,
            behind: st.behind,
            upstream: st.upstream,
            changesCount: st.files.length,
            conflictsCount: st.conflictFiles.length,
          };
          if (logInfo.h) shortHash = logInfo.h;
          relTime = logInfo.rt || '';
          subject = logInfo.subj || '';
          isMerging = Boolean(gitDirAbs && existsSync(join(gitDirAbs, 'MERGE_HEAD')));
          conflictTarget = cMeta;

          if (!wt.isMain && wt.detached && cMeta?.targetEnv) {
            const tempName = basename(wt.path);
            const hasTempRemote = remoteShortSet
              ? remoteShortSet.has(`origin/${tempName}`)
              : await runGit(mainRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${tempName}`]).then(() => true).catch(() => false);
            if (hasTempRemote) remoteTempBranch = tempName;
          }

          if (!wt.isMain && !wt.detached && wt.branch) {
            hasRemote = Boolean(st.upstream) || (remoteShortSet
              ? remoteShortSet.has(`origin/${wt.branch}`)
              : await runGit(mainRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${wt.branch}`]).then(() => true).catch(() => false));
            const extraTasks = [];
            if (st.upstream) {
              unpushedCount = st.ahead;
            } else if (mainBase.ref) {
              extraTasks.push(
                runGit(wt.path, ['rev-list', '--count', `${mainBase.ref}..HEAD`])
                  .then((cntRes) => { unpushedCount = Number(cntRes.stdout.trim()) || 0; })
                  .catch(() => {})
              );
            }
            if (mainBase.ref && mainBase.hash && wt.head && wt.head.slice(0, mainBase.hash.length) !== mainBase.hash && !PROTECTED_REMOTE_BRANCHES.has(wt.branch)) {
              extraTasks.push(
                runGit(wt.path, ['merge-base', '--is-ancestor', 'HEAD', mainBase.ref])
                  .then(() => { isMergedToMain = true; })
                  .catch(() => {})
              );
            }
            if (extraTasks.length) await Promise.all(extraTasks);
          }

          // 同时缓存激活工作区（含主工作区），切入子工作树时主工作区可直接命中缓存免重扫
          worktreeOtherCache.set(wtKey, {
            ts: Date.now(),
            head: wt.head,
            branch: wt.branch,
            statusInfo,
            shortHash,
            relTime,
            subject,
            unpushedCount,
            isMergedToMain,
            isMerging,
            hasRemote,
            conflictTarget,
            remoteTempBranch,
          });
        }
      }
      const nmPath = join(wt.path, 'node_modules');
      let hasNodeModules = false;
      let isNodeModulesSymlink = false;
      let nodeModulesMode = '';
      try {
        const st = lstatSync(fsPath(nmPath));
        isNodeModulesSymlink = st.isSymbolicLink();
        hasNodeModules = existsSync(nmPath);
        if (isNodeModulesSymlink) {
          nodeModulesMode = 'symlink';
        } else if (hasNodeModules) {
          const metaPath = join(nmPath, '.gb-deps-meta.json');
          if (existsSync(metaPath)) {
            try {
              const meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
              nodeModulesMode = meta?.mode === 'cow' || meta?.mode === 'hardlink' ? meta.mode : 'cloned';
            } catch {
              nodeModulesMode = 'cloned';
            }
          } else {
            nodeModulesMode = 'independent';
          }
        }
      } catch {}
      return {
        ...wt,
        name: basename(wt.path),
        exists,
        isActive,
        shortHash,
        relTime,
        subject,
        hasNodeModules,
        isNodeModulesSymlink,
        nodeModulesMode,
        depsCloning: activeDepsClones.has(wtKey),
        unpushedCount,
        isMergedToMain,
        isMerging,
        hasRemote,
        conflictTarget,
        remoteTempBranch,
        ...statusInfo,
      };
    })
  );
  return results;
}

async function getRepoState(workspaceInput, prevEtag = '', opts = {}) {
  const repoRoot = await resolveRepoRoot(workspaceInput);
  const repoName = basename(repoRoot);
  const isSilentPoll = Boolean(prevEtag);
  const useOtherCache = Boolean(isSilentPoll || opts.reuseOtherCache);

  const [
    headInfo,
    statusRes,
    refsInfo,
    stashRes,
    logRes,
    submodulesRaw,
  ] = await Promise.all([
    readHeadAndGitDir(repoRoot),
    runGit(repoRoot, ['status', '--porcelain=v1', '-b', '-uall']).catch(() => ({ stdout: '' })),
    readAllRefsOnce(repoRoot),
    runGit(repoRoot, [
      'stash',
      'list',
      '--format=%gd\t%cr\t%gs',
    ]).catch(() => ({ stdout: '' })),
    runGit(repoRoot, [
      'log',
      '-n',
      '12',
      '--format=%h\t%cr\t%an\t%s',
    ]).catch(() => ({ stdout: '' })),
    getSubmodulesState(repoRoot, { isSilentPoll: useOtherCache }),
  ]);

  const { gitDirAbs, headHash, currentBranch } = headInfo;
  const isMerging = existsSync(join(gitDirAbs, 'MERGE_HEAD'));
  let mergeMessage = '';
  if (isMerging && existsSync(join(gitDirAbs, 'MERGE_MSG'))) {
    try {
      mergeMessage = readFileSync(join(gitDirAbs, 'MERGE_MSG'), 'utf-8').trim();
    } catch {}
  }

  const statusObj = refineConflictStatus(repoRoot, parseGitStatusOutput(statusRes.stdout));
  const firstLogLine = String(logRes.stdout || '').split('\n')[0] || '';
  const [fh, frt, _fau, ...fsubj] = firstLogLine.split('\t');
  const activeFirstCommit = fh ? { h: fh, rt: frt || '', subj: fsubj.join('\t') || '' } : null;

  const worktrees = await getWorktreesState(repoRoot, {
    activeStatusObj: statusObj,
    activeGitDirAbs: gitDirAbs,
    activeFirstCommit,
    remoteShortSet: refsInfo.remoteShortSet,
    mainBase: refsInfo.mainBase,
    isSilentPoll: useOtherCache,
  });
  if (worktrees.length > 1) {
    schedulePrewarmWorktreeSessions(worktrees);
  }

  const hash = createHash('sha1')
    .update(repoRoot)
    .update('\0')
    .update(currentBranch)
    .update('\0')
    .update(headHash)
    .update('\0')
    .update(statusRes.stdout)
    .update('\0')
    .update(refsInfo.localStdout)
    .update('\0')
    .update(refsInfo.remoteHashSig || String(refsInfo.remoteStdout.length))
    .update('\0')
    .update(stashRes.stdout)
    .update('\0')
    .update(isMerging ? '1' : '0')
    .update('\0')
    .update(`${statusObj.conflictFiles.length}|${statusObj.resolvedUnstagedCount}`);
  for (const sub of submodulesRaw) {
    hash.update('\0').update(sub.rawStatus);
  }
  for (const wt of worktrees) {
    hash.update('\0').update(`${wt.path}|${wt.branch}|${wt.shortHash}|${wt.changesCount}|${wt.conflictsCount}|${wt.unpushedCount}|${wt.isMergedToMain ? 1 : 0}|${wt.isMerging ? 1 : 0}|${wt.hasNodeModules ? 1 : 0}|${wt.nodeModulesMode || ''}|${wt.depsCloning ? 1 : 0}|${wt.prunable ? 1 : 0}|${wt.conflictTarget?.targetEnv || ''}`);
  }
  const mainRepoRoot = worktrees[0]?.path || repoRoot;
  const taskSource = getTaskSourceSummary();
  const ztBindings = computeZentaoBindingsForRepo(mainRepoRoot);
  const ztSig = Object.keys(ztBindings).sort().map((k) => `${k}=${ztBindings[k].key}:${ztBindings[k].status || ''}:${ztBindings[k].title || ''}:${ztBindings[k].backendName || ''}`).join('|');
  hash.update('\0').update(`${taskSource.activeProvider}|${taskSource.devcollabConfigured ? 1 : 0}|${taskSource.assigneeId || ''}|${ztSig}`);
  const etag = hash.digest('hex').slice(0, 16);

  if (prevEtag && prevEtag === etag) {
    return { ok: true, unchanged: true, etag };
  }

  const parts = parseRepoSnapshotParts({
    currentBranch,
    headHash,
    statusObj,
    statusStdout: statusRes.stdout,
    localStdout: refsInfo.localStdout,
    remoteStdout: refsInfo.remoteStdout,
    stashStdout: stashRes.stdout,
    logStdout: logRes.stdout,
  });

  const mrScriptPath = findMrScriptPath(repoRoot);
  const modsName = detectMrModsName(repoRoot, submodulesRaw);
  const mainRepoName = basename(mainRepoRoot);
  const repoNorm = resolve(repoRoot);
  const branchWtMap = new Map();
  for (const wt of worktrees) {
    if (wt.branch && !samePath(wt.path, repoNorm)) {
      branchWtMap.set(wt.branch, wt.path);
    }
  }
  parts.localBranches = parts.localBranches.map((b) => ({
    ...b,
    worktreePath: branchWtMap.get(b.name) || '',
  }));
  const zentaoAvailable = Boolean(taskSource.available);

  return {
    ok: true,
    platform: process.platform,
    etag,
    repoRoot,
    repoName,
    mainRepoRoot,
    mainRepoName,
    worktrees,
    isMerging,
    mergeMessage,
    hasMrScript: Boolean(mrScriptPath),
    hasMods: Boolean(modsName),
    modsName,
    zentaoAvailable,
    taskSource,
    zentaoBindings: ztBindings,
    submodules: submodulesRaw.map(({ rawStatus, ...rest }) => rest),
    ...parts,
  };
}

function collectRouterTitles(repoRoot, filePaths) {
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
        for (const tok of tokens) {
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

function buildExtraPath() {
  const home = homedir();
  const entries = process.platform === 'win32'
    ? [
        join(home, '.local', 'bin'),
        join(home, 'scoop', 'shims'),
        process.env.APPDATA ? join(process.env.APPDATA, 'npm') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'claude') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'glab') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links') : '',
        process.env.ProgramFiles ? join(process.env.ProgramFiles, 'glab') : '',
        process.env.ProgramFiles ? join(process.env.ProgramFiles, 'GitLab CLI') : '',
        process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'glab') : '',
        process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'GitLab CLI') : '',
        process.env.ProgramData ? join(process.env.ProgramData, 'chocolatey', 'bin') : '',
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')];
  return [...entries, process.env.PATH || ''].filter(Boolean).join(delimiter);
}

function findGlabBin() {
  if (process.platform !== 'win32') {
    for (const c of ['/opt/homebrew/bin/glab', '/usr/local/bin/glab', join(homedir(), '.local', 'bin', 'glab')]) {
      if (existsSync(c)) return c;
    }
    return 'glab';
  }
  const extraDirs = buildExtraPath().split(delimiter).map((s) => s.trim()).filter(Boolean);
  const seen = new Set();
  for (const dir of extraDirs) {
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const exe of ['glab.exe', 'glab.cmd', 'glab.bat']) {
      const full = join(dir, exe);
      try {
        if (existsSync(full)) return full;
      } catch {}
    }
  }
  return 'glab.exe';
}

function findClaudeBin() {
  const home = homedir();
  const candidates = process.platform === 'win32'
    ? [
        process.env.APPDATA ? join(process.env.APPDATA, 'npm', 'claude.cmd') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'claude', 'claude.exe') : '',
        join(home, '.local', 'bin', 'claude.exe'),
      ]
    : [
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
        join(home, '.local', 'bin', 'claude'),
      ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return 'claude';
}

// ==================== DevCollab Task Binding Integration ====================
const ZENTAO_BINDINGS_FILE = join(homedir(), '.gemini', 'git-branches-zentao.json');
const TASK_SOURCE_FILE = join(homedir(), '.gemini', 'git-branches-task-source.json');
const ZT_TASK_STATUS_LABELS = {
  wait: '未开始',
  doing: '进行中',
  done: '已完成',
  pause: '已暂停',
  cancel: '已取消',
  closed: '已关闭',
};
const ZT_BUG_STATUS_LABELS = {
  active: '激活',
  resolved: '已解决',
  closed: '已关闭',
};
const DC_TASK_STATE_MAP = {
  pending: { status: 'wait', label: '未开始' },
  in_progress: { status: 'doing', label: '进行中' },
  blocked: { status: 'pause', label: '已阻塞' },
  testing: { status: 'done', label: '开发完成' },
  in_test: { status: 'done', label: '测试中' },
  completed: { status: 'done', label: '已完成' },
  released: { status: 'done', label: '已发布' },
  cancelled: { status: 'cancel', label: '已取消' },
};
const DC_DEFECT_STATE_MAP = {
  triage: { status: 'active', label: '待分派' },
  in_progress: { status: 'active', label: '修复中' },
  retest: { status: 'resolved', label: '待回归' },
  closed: { status: 'closed', label: '已关闭' },
};

let devCollabLiveCache = {
  at: 0,
  cacheKey: '',
  items: [],
  projects: [],
  people: [],
  warning: '',
};

function maskSecretToken(token) {
  const s = String(token || '').trim();
  if (!s) return '';
  if (s.length <= 12) return `${s.slice(0, 4)}****`;
  return `${s.slice(0, 8)}****${s.slice(-4)}`;
}

function normalizeTaskSourceConfig(raw) {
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

function readTaskSourceConfig(opts = {}) {
  const data = readJsonSafe(TASK_SOURCE_FILE, opts);
  return normalizeTaskSourceConfig(data);
}

function writeTaskSourceConfig(nextCfg) {
  const normalized = normalizeTaskSourceConfig(nextCfg);
  const ok = writeJsonFileSafe(TASK_SOURCE_FILE, normalized);
  devCollabLiveCache = { at: 0, cacheKey: '', items: [], projects: [], people: [], warning: '' };
  zentaoLiveCache = { at: 0, cacheKey: '', items: [], warning: '' };
  zentaoTokenCache.clear();
  return { ok, config: normalized };
}

function getTaskSourceSummary(opts = {}) {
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

const ztJsonFileCache = new Map(); // filePath -> { checkedAt, mtimeMs, size, data }

function normZtRepoKey(p) {
  if (!p) return '';
  const raw = stripWinLongPrefix(uriToPath(String(p)));
  const cleaned = resolve(raw).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

function ztBindingKey(mainRepoRoot, branchName) {
  return `${normZtRepoKey(mainRepoRoot)}::${String(branchName || '').trim()}`;
}

function readJsonSafe(filePath, { bypassCache = false } = {}) {
  if (!filePath) return null;
  const now = Date.now();
  const cached = ztJsonFileCache.get(filePath);
  // Windows NTFS + Defender 下避免高频轮询重复 stat/read 100KB+ JSON
  const statCooldownMs = process.platform === 'win32' ? 1500 : 300;
  if (!bypassCache && cached && now - cached.checkedAt < statCooldownMs) {
    return cached.data;
  }
  try {
    const st = statSync(filePath);
    if (!bypassCache && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      cached.checkedAt = now;
      return cached.data;
    }
    const data = JSON.parse(readFileSync(filePath, 'utf-8'));
    ztJsonFileCache.set(filePath, { checkedAt: now, mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  } catch {
    ztJsonFileCache.delete(filePath);
    return null;
  }
}

function writeJsonFileSafe(filePath, payload) {
  const jsonText = JSON.stringify(payload, null, 2);
  const writeOpts = process.platform === 'win32' ? { encoding: 'utf-8' } : { encoding: 'utf-8', mode: 0o600 };
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, jsonText, writeOpts);
    // Windows 下防杀毒软件/并发读取短暂占锁导致 EPERM/EBUSY，做小步重试原子替换
    let renamed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) {
          break;
        }
        // 短暂自旋等待句柄释放（<= 25ms）
        const until = Date.now() + 15 * (attempt + 1);
        while (Date.now() < until) {}
      }
    }
    if (!renamed) {
      try { unlinkSync(tmpPath); } catch {}
      writeFileSync(filePath, jsonText, writeOpts);
    }
    ztJsonFileCache.delete(filePath);
    return true;
  } catch {
    try { unlinkSync(tmpPath); } catch {}
    try {
      writeFileSync(filePath, jsonText, writeOpts);
      ztJsonFileCache.delete(filePath);
      return true;
    } catch {
      return false;
    }
  }
}

function readLocalZentaoBindingsStore(opts = {}) {
  const data = readJsonSafe(ZENTAO_BINDINGS_FILE, opts);
  return {
    version: 1,
    bindings: data?.bindings && typeof data.bindings === 'object' ? data.bindings : {},
    unbound: data?.unbound && typeof data.unbound === 'object' ? data.unbound : {},
  };
}

function writeLocalZentaoBindingsStore(store) {
  writeJsonFileSafe(ZENTAO_BINDINGS_FILE, store);
}

function normalizeZtItem(raw, fallbackType = 'task', baseUrl = '') {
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
  const url = String(raw.url || (cleanBase ? `${cleanBase}/` : '')).trim();
  const itemProvider = raw.provider === 'zentao' ? 'zentao' : 'devcollab';
  const defaultPrefix = itemProvider === 'zentao' ? 'zt' : 'dc';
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
    story: String(raw.story || raw.requirementId || '').trim(),
    storyCode: String(raw.storyCode || '').trim(),
    storyTitle: String(raw.storyTitle || '').trim(),
    projectId: String(raw.projectId || '').trim(),
    projectName: String(raw.projectName || '').trim(),
    assigneeId: String(raw.assigneeId || '').trim(),
    assigneeName: String(raw.assigneeName || '').trim(),
    backendName: String(raw.backendName || '').trim(),
    url,
    scopeTag: String(raw.scopeTag || '').trim(),
  };
}

function computeZentaoBindingsForRepo(mainRepoRoot) {
  const result = {};
  if (!mainRepoRoot) return result;
  const repoKeyPrefix = `${normZtRepoKey(mainRepoRoot)}::`;
  const localStore = readLocalZentaoBindingsStore();
  const dcBase = readTaskSourceConfig().devcollab.baseUrl;
  const liveMap = new Map();
  for (const it of Array.isArray(devCollabLiveCache.items) ? devCollabLiveCache.items : []) {
    if (it?.key) liveMap.set(it.key, it);
  }

  for (const [fullKey, rec] of Object.entries(localStore.bindings)) {
    if (!fullKey.startsWith(repoKeyPrefix) || !rec) continue;
    // 仅保留研发协作平台绑定记录
    if (rec.provider !== 'devcollab' && !String(rec.key || '').startsWith('dc:')) continue;
    const branch = fullKey.slice(repoKeyPrefix.length);
    if (!branch) continue;
    const recKey = rec.key || `dc:${rec.type || 'task'}:${rec.id}`;
    const cached = liveMap.get(recKey);
    const merged = normalizeZtItem(
      {
        ...rec,
        ...(cached ? {
          title: cached.title || rec.title,
          status: cached.status || rec.status,
          statusLabel: cached.statusLabel || rec.statusLabel,
          story: cached.story || rec.story,
          storyCode: cached.storyCode || rec.storyCode,
          storyTitle: cached.storyTitle || rec.storyTitle,
          code: cached.code || rec.code,
          displayId: cached.displayId || rec.displayId,
          backendName: cached.backendName || rec.backendName,
          url: cached.url || rec.url,
        } : {}),
      },
      rec.type || 'task',
      dcBase,
    );
    if (merged) {
      result[branch] = { ...merged, source: 'local' };
    }
  }
  return result;
}

function stripHtmlForPrompt(html) {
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

function extractUrlsFromText(text) {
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

function isZentaoItemInProgress(item) {
  if (!item) return false;
  const type = String(item.itemType || item.type || 'task').toLowerCase() === 'bug' ? 'bug' : 'task';
  const status = String(item.status || '').trim().toLowerCase();
  return type === 'bug' ? status === 'active' : (status === 'doing' || status === 'wait');
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runOne = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch {
        results[idx] = null;
      }
    }
  };
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, runOne);
  await Promise.all(workers);
  return results;
}

async function devCollabApiRequest(dcCfg, apiPath, { method = 'GET', body, timeoutMs = 8000 } = {}) {
  const baseUrl = String(dcCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const token = String(dcCfg?.token || '').trim();
  if (!baseUrl || !token) {
    return { ok: false, status: 0, code: 'NOT_CONFIGURED', error: '请先在「任务源配置」中填写平台地址和访问令牌' };
  }
  const cleanPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  };
  const init = {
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
    const json = await res.json().catch(() => null);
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

function extractDevCollabPerson(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.userId || raw.id || raw.accountId || '').trim();
  const name = String(raw.displayName || raw.name || raw.realname || raw.nickname || raw.username || '').trim();
  const username = String(raw.username || raw.account || raw.email || '').trim();
  if (!id && !name) return null;
  return { id: id || name, name: name || username || id, username };
}

async function fetchDevCollabPaged(dcCfg, basePath, { maxPages = 5, timeoutMs = 8000 } = {}) {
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

async function detectLocalUserHints() {
  const hints = [];
  try {
    const gitName = await runGit(homedir(), ['config', '--global', 'user.name'], 1500).catch(() => null);
    if (gitName?.ok && gitName.stdout.trim()) hints.push(gitName.stdout.trim());
  } catch {}
  return [...new Set(hints.map((x) => x.trim()).filter((x) => x.length >= 2))];
}

function guessCurrentPersonFromPeople(people, hints) {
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

async function testDevCollabConnection({ baseUrl, token, projectIds = [] }) {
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
  return {
    ok: true,
    projects,
    people,
    suggestedAssigneeId: suggestedPerson?.id || '',
    suggestedAssigneeName: suggestedPerson?.name || '',
    message: `连接成功：共检测到 ${projects.length} 个可见项目（${activeCount} 个活跃）`,
  };
}

function isBackendTaskTitle(title) {
  const s = String(title || '').trim();
  if (!s) return false;
  return /后端|服务端/i.test(s);
}

function mapDevCollabTaskToItem(task, { req, project, peopleMap, baseUrl, assigneeId, backendName = '' }) {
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

function mapDevCollabDefectToItem(defect, { reqMap, project, peopleMap, baseUrl, assigneeId, backendName = '' }) {
  if (!defect || !defect.id) return null;
  const rawState = String(defect.state || 'triage').trim().toLowerCase();
  const st = DC_DEFECT_STATE_MAP[rawState] || { status: 'active', label: rawState || '激活' };
  const defAssigneeId = String(defect.assigneeId || '').trim();
  // 严格只保留指派给本人的缺陷
  if (assigneeId && defAssigneeId !== assigneeId) return null;
  const assigneeName = peopleMap.get(defAssigneeId)?.name || '';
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

async function fetchDevCollabItems(dcCfg, { forceRefresh = false } = {}) {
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
  if (!forceRefresh && devCollabLiveCache.cacheKey === cacheKey && devCollabLiveCache.items.length > 0 && now - devCollabLiveCache.at < 60000) {
    return {
      items: devCollabLiveCache.items,
      projects: devCollabLiveCache.projects,
      people: devCollabLiveCache.people,
      warning: devCollabLiveCache.warning,
    };
  }

  const projRes = await fetchDevCollabPaged(dcCfg, '/open/v1/projects?limit=50', { maxPages: 3, timeoutMs: 10000 });
  if (!projRes.ok) {
    return {
      items: devCollabLiveCache.cacheKey === cacheKey ? devCollabLiveCache.items : [],
      projects: devCollabLiveCache.projects,
      people: devCollabLiveCache.people,
      warning: projRes.error || '拉取研发协作平台项目失败',
    };
  }
  const allProjects = projRes.items.filter((p) => p?.id);
  const selectedSet = new Set(selectedIds);
  const targetProjects = selectedSet.size > 0
    ? allProjects.filter((p) => selectedSet.has(String(p.id)))
    : allProjects.filter((p) => p.active !== false).slice(0, 12);

  const peopleMap = new Map();
  const reqList = [];
  const reqMap = new Map();
  const defectPairs = [];

  await runWithConcurrency(targetProjects, 5, async (proj) => {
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

  // 优先拉取活跃/近期更新的需求下属任务，并严格仅保留指派给本人的任务
  const sortedReqs = reqList
    .sort((a, b) => {
      const aDone = ['online', 'cancelled'].includes(a.req.status) || a.req.holdState === 'cancelled' ? 1 : 0;
      const bDone = ['online', 'cancelled'].includes(b.req.status) || b.req.holdState === 'cancelled' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      return String(b.req.updatedAt || '').localeCompare(String(a.req.updatedAt || ''));
    })
    .slice(0, 60);

  const collected = [];
  const reqBackendMap = new Map();
  await runWithConcurrency(sortedReqs, 6, async ({ req, project }) => {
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
  });

  for (const { defect, project } of defectPairs) {
    const defectBackendName = defect.requirementId ? (reqBackendMap.get(String(defect.requirementId)) || '') : '';
    const it = mapDevCollabDefectToItem(defect, { reqMap, project, peopleMap, baseUrl, assigneeId, backendName: defectBackendName });
    if (it) collected.push(it);
  }

  // 若本地已绑定记录缺失或变更了 backendName / 状态，按需回写一次以便下次冷启动即刻展示
  if (collected.length) {
    const byKey = new Map(collected.map((it) => [it.key, it]));
    const store = readLocalZentaoBindingsStore();
    let changed = false;
    for (const [k, rec] of Object.entries(store.bindings || {})) {
      if (!rec) continue;
      const hit = byKey.get(rec.key || `dc:${rec.type || 'task'}:${rec.id}`);
      if (!hit) continue;
      if (
        (hit.backendName || '') !== (rec.backendName || '')
        || (hit.status || '') !== (rec.status || '')
        || (hit.statusLabel || '') !== (rec.statusLabel || '')
      ) {
        store.bindings[k] = {
          ...rec,
          status: hit.status || rec.status,
          statusLabel: hit.statusLabel || rec.statusLabel,
          rawState: hit.rawState || rec.rawState,
          backendName: hit.backendName || '',
        };
        changed = true;
      }
    }
    if (changed) writeLocalZentaoBindingsStore(store);
  }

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

async function lookupDevCollabItem(dcCfg, rawIdOrCode, type = 'task') {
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
      return mapDevCollabDefectToItem(dRes.data, { reqMap: new Map(), project: null, peopleMap: new Map(), baseUrl, assigneeId });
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

async function fetchDevCollabDetailForNewSession(binding) {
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

function buildDevCollabDetailView({ isBug, binding, taskDetail, defectDetail, reqDetail, poolDetail, status, statusLabel, baseUrl }) {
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
    url: binding.url || baseUrl || '',
    markdown: md.join('\n'),
  };
}

function buildDevCollabSessionIntroPrompt(fetched) {
  const { branch, worktreePath } = fetched;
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

async function resolveZentaoPromptForBranch(mainRepoRoot, branchName, worktreePath) {
  if (!mainRepoRoot || !branchName) return null;
  const bindings = computeZentaoBindingsForRepo(mainRepoRoot);
  const binding = bindings[branchName];
  if (!binding) return null;
  if (!isZentaoItemInProgress(binding) && binding.status !== 'pause') return null;

  const fetched = await fetchDevCollabDetailForNewSession(binding);
  if (!fetched) return null;
  if (!['doing', 'wait', 'pause', 'active'].includes(fetched.status)) {
    try {
      const store = readLocalZentaoBindingsStore();
      const bKey = ztBindingKey(mainRepoRoot, branchName);
      if (store.bindings[bKey]) {
        store.bindings[bKey] = {
          ...store.bindings[bKey],
          status: fetched.status || store.bindings[bKey].status,
          statusLabel: fetched.statusLabel || store.bindings[bKey].statusLabel,
        };
        writeLocalZentaoBindingsStore(store);
      }
    } catch {}
    return null;
  }
  return buildDevCollabSessionIntroPrompt({ ...fetched, branch: branchName, worktreePath });
}

async function saveBranchZentaoBinding({ mainRepoRoot, branch, worktreePath = '', item }) {
  const cleanBranch = String(branch || '').trim();
  if (!mainRepoRoot || !cleanBranch || !item) return null;
  const baseUrl = readTaskSourceConfig().devcollab.baseUrl;
  const normalized = normalizeZtItem(item, item.type || 'task', baseUrl);
  if (!normalized) return null;
  const store = readLocalZentaoBindingsStore();
  const bKey = ztBindingKey(mainRepoRoot, cleanBranch);
  store.bindings[bKey] = {
    ...normalized,
    branchName: cleanBranch,
    worktreePath,
    boundAt: new Date().toISOString(),
  };
  delete store.unbound[bKey];
  writeLocalZentaoBindingsStore(store);
  return normalized;
}

let lastWorkingModel = '';
const AI_PREF_FILE = join(homedir(), '.gemini', 'git-branches-ai.json');

function formatShortModelName(model) {
  return String(model || '')
    .replace(/^[^/\s]+--/, '')
    .replace(/\[1m\]$/, '')
    .trim();
}

function normalizeAiCustomConfig(raw) {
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

function readAiPrefState() {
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

function writeAiPrefState(next) {
  try {
    mkdirSync(dirname(AI_PREF_FILE), { recursive: true });
    writeFileSync(AI_PREF_FILE, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  } catch {}
}

let aiPrefState = readAiPrefState();
let selectedAiModel = aiPrefState.selectedModel;

function writeAiPrefModel(model) {
  const nextModel = String(model || '').trim();
  if (aiPrefState.mode === 'custom') {
    aiPrefState.custom.selectedModel = nextModel;
  } else {
    aiPrefState.selectedModel = nextModel;
    selectedAiModel = nextModel;
  }
  writeAiPrefState(aiPrefState);
}

function maskApiKey(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (k.length <= 8) return `${k.slice(0, 2)}***`;
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}

function parseCustomModelList(modelsStr) {
  return String(modelsStr || '')
    .split(/[\r\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function loadCandidateModelItems(modeOverride = '') {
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
      const optMap = new Map(opts.map((o) => [String(o?.model || '').trim(), o?.label || '']));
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

function getSelectedAiModel(modeOverride = '') {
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

function loadCandidateModels() {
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

function killChildTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {}
  }
  try { child.kill('SIGKILL'); } catch {}
}

function decodeCliBuffer(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf || '');
  const utf8 = buf.toString('utf8');
  if (process.platform === 'win32' && utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {}
  }
  return utf8;
}

function buildCustomEndpointUrl(baseUrl, protocol) {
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

async function runCustomApiPrompt(prompt, timeoutMs = 20000, model = '', customCfg = null, onSpawn = null) {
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
    const headers = { 'Content-Type': 'application/json' };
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

async function runAiPrompt(prompt, cwd, timeoutMs = 20000, model = '', onSpawn = null, overrideConfig = null) {
  const activeMode = overrideConfig?.mode || aiPrefState.mode;
  if (activeMode === 'custom') {
    return runCustomApiPrompt(prompt, timeoutMs, model, overrideConfig?.custom || aiPrefState.custom, onSpawn);
  }
  return runClaudePrompt(prompt, cwd, timeoutMs, model, onSpawn);
}

function runClaudePrompt(prompt, cwd, timeoutMs = 20000, model = '', onSpawn = null) {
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

function sanitizeCommitMessage(raw) {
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
    if (inner.split('\n').some((l) => headerRe.test(l.trim()))) {
      text = inner;
      break;
    }
  }

  // 3. Slice from first valid header and drop trailing prose/explanations
  const lines = text.split('\n');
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

function inferLeafScope(files) {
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

function parseDiffSummaries(diffText) {
  const byFile = new Map();
  if (!diffText) return byFile;

  const analyzeBlock = (filePath, blockText, isNewFile = false) => {
    const lines = blockText.split('\n');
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
    const firstLine = part.split('\n')[0];
    const m = firstLine.match(/^a\/(.+?)\s+b\/(.+)$/);
    if (m) analyzeBlock(m[2].trim(), part);
  }

  for (const m of diffText.matchAll(/【新增文件\s+([^\】]+)】\n([\s\S]*?)(?=\n【|$)/g)) {
    analyzeBlock(m[1].trim(), m[2], true);
  }

  return byFile;
}

function generateSmartCommitMessage(files, routeHints = [], diffText = '') {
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

async function buildCommitDiffContext(repoRoot, isStaged, targetFiles) {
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

async function generateAiCommitMessage(repoRoot, isStaged, targetFiles) {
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

const app = new SidecarApp();

app.page('/', () => new Response(readFileSync(join(__dirname, 'index.html'), 'utf-8'), {
  contentType: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}));

app.api('/api/state', async (data) => {
  try {
    const fast = data.fast === '1' || data.fast === 'true';
    return await getRepoState(data.workspace, data.etag || '', fast ? { reuseOtherCache: true } : {});
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/diff', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const staged = data.staged === '1' || data.staged === 'true';
    const untracked = data.untracked === '1' || data.untracked === 'true';
    if (!file) return { ok: false, error: '未指定文件' };

    if (untracked) {
      const fullPath = join(repoRoot, file);
      if (!existsSync(fullPath)) return { ok: false, error: '文件不存在' };
      const st = statSync(fullPath);
      if (st.size > 200 * 1024) {
        return { ok: true, diff: `@@ 新文件（${Math.round(st.size / 1024)} KB，体积较大仅展示前 200 行） @@\n` + readFileSync(fullPath, 'utf-8').split('\n').slice(0, 200).map((l) => '+' + l).join('\n') };
      }
      const text = readFileSync(fullPath, 'utf-8');
      const lines = text.split('\n').slice(0, 300).map((l) => '+' + l).join('\n');
      return { ok: true, diff: `@@ 新建未跟踪文件: ${file} @@\n${lines}` };
    }

    const args = staged ? ['diff', '--cached', '--', file] : ['diff', '--', file];
    const { stdout } = await runGit(repoRoot, args);
    const diff = stdout.length > 150000 ? stdout.slice(0, 150000) + '\n... (diff 过长已截断)' : stdout;
    return { ok: true, diff: diff || '（无文本差异，可能为二进制文件或仅权限变更）' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

function parseFirstChangedLineFromDiff(diffText) {
  const m = String(diffText || '').match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/m);
  if (!m) return 1;
  const line = Number.parseInt(m[1], 10);
  return Number.isFinite(line) && line > 0 ? line : 1;
}

function findFirstConflictMarkerLine(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('<<<<<<<')) return i + 1;
  }
  return 1;
}

async function readGitBlobSafe(repoRoot, spec) {
  try {
    const { stdout } = await runGit(repoRoot, ['show', spec]);
    return { ok: true, text: stdout };
  } catch {
    return { ok: false, text: '' };
  }
}

function readWorktreeFileSafe(repoRoot, relFile, maxBytes = 256 * 1024) {
  const abs = resolve(repoRoot, relFile);
  const rootPrefix = resolve(repoRoot);
  if (abs !== rootPrefix && !abs.startsWith(rootPrefix + sep)) {
    throw new Error('非法文件路径');
  }
  if (!existsSync(abs)) return { exists: false, isBinary: false, truncated: false, text: '' };
  const st = statSync(abs);
  if (st.isDirectory()) return { exists: false, isBinary: false, truncated: false, text: '' };
  const buf = readFileSync(abs);
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  const isBinary = sample.includes(0);
  if (isBinary) return { exists: true, isBinary: true, truncated: false, text: '' };
  const truncated = buf.length > maxBytes;
  const slice = truncated ? buf.subarray(0, maxBytes) : buf;
  return { exists: true, isBinary: false, truncated, text: slice.toString('utf-8') };
}

app.api('/api/file-change-line', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const staged = data.staged === '1' || data.staged === 'true';
    const untracked = data.untracked === '1' || data.untracked === 'true';
    const conflict = data.conflict === '1' || data.conflict === 'true';
    if (!file) return { ok: false, line: 1 };
    if (untracked) return { ok: true, line: 1 };
    if (conflict) {
      const wt = readWorktreeFileSafe(repoRoot, file);
      return { ok: true, line: findFirstConflictMarkerLine(wt.text) };
    }
    const args = staged ? ['diff', '--cached', '-U0', '--', file] : ['diff', '-U0', '--', file];
    const { stdout } = await runGit(repoRoot, args);
    return { ok: true, line: parseFirstChangedLineFromDiff(stdout) };
  } catch {
    return { ok: true, line: 1 };
  }
}, 'GET');

let ideEditorSettingsCache = null;
let ideEditorSettingsCacheAt = 0;
function readIdeEditorSettings() {
  const now = Date.now();
  if (ideEditorSettingsCache && now - ideEditorSettingsCacheAt < 15000) {
    return ideEditorSettingsCache;
  }
  const res = { tabSize: 2, wordWrap: 'on', fontSize: 12 };
  for (const p of getIdeUserSettingsPaths()) {
    try {
      if (!existsSync(p)) continue;
      const raw = readFileSync(p, 'utf-8');
      const tabM = raw.match(/"editor\.tabSize"\s*:\s*(\d+)/);
      if (tabM) {
        const n = Number.parseInt(tabM[1], 10);
        if (n >= 1 && n <= 8) res.tabSize = n;
      }
      const wrapM = raw.match(/"editor\.wordWrap"\s*:\s*"([^"]+)"/);
      if (wrapM) res.wordWrap = wrapM[1];
      const fsM = raw.match(/"editor\.fontSize"\s*:\s*(\d+)/);
      if (fsM) {
        const n = Number.parseInt(fsM[1], 10);
        if (n >= 10 && n <= 24) res.fontSize = n;
      }
      break;
    } catch {}
  }
  ideEditorSettingsCache = res;
  ideEditorSettingsCacheAt = now;
  return res;
}

const gitUserCache = new Map();
async function getGitCurrentUser(repoRoot) {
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

function isSameGitUser(author, email, currentUser) {
  if (!currentUser) return false;
  const cleanEmail = String(email || '').replace(/^<|>$/g, '').trim().toLowerCase();
  if (currentUser.email && cleanEmail && cleanEmail === currentUser.email) return true;
  if (currentUser.name && author && String(author).trim().toLowerCase() === currentUser.name.toLowerCase()) return true;
  return false;
}

function isSafeGitRef(ref) {
  const s = String(ref || '').trim();
  if (!s || s.length > 200) return false;
  if (s.startsWith('-')) return false;
  if (/[\s\x00-\x1f\x7f~:?*[\]\\]/.test(s.replace(/[~^]/g, ''))) return false;
  if (s.includes('..') || s.includes('@{')) return false;
  return true;
}

function formatRefShortLabel(ref) {
  if (ref === 'WORKTREE') return '工作区 (Worktree)';
  if (ref === 'INDEX') return '暂存区 (Index)';
  if (ref === 'EMPTY') return '空文件';
  if (/^[0-9a-f]{12,40}(\^\d*|~\d+)?$/i.test(ref)) {
    const suffix = ref.slice(ref.search(/[\^~]|$/));
    return ref.slice(0, 7) + suffix;
  }
  return ref;
}

async function readCompareSide(repoRoot, ref, gitFile, rawFile, maxBytes) {
  if (ref === 'EMPTY') {
    return { ok: true, exists: false, isBinary: false, truncated: false, text: '', label: '空文件' };
  }
  if (ref === 'WORKTREE') {
    const wt = readWorktreeFileSafe(repoRoot, rawFile, maxBytes);
    return { ...wt, ok: wt.exists, label: wt.exists ? '工作区 (Worktree)' : '已删除 (工作区)' };
  }
  if (ref === 'INDEX') {
    const blob = await readGitBlobSafe(repoRoot, `:0:${gitFile}`);
    return {
      ok: blob.ok,
      exists: blob.ok,
      isBinary: blob.text.includes('\x00'),
      truncated: false,
      text: blob.text || '',
      label: blob.ok ? '暂存区 (Index)' : '暂存区 (无)',
    };
  }
  const blob = await readGitBlobSafe(repoRoot, `${ref}:${gitFile}`);
  const short = formatRefShortLabel(ref);
  return {
    ok: blob.ok,
    exists: blob.ok,
    isBinary: blob.text.includes('\x00'),
    truncated: false,
    text: blob.text || '',
    label: blob.ok ? short : `${short} (不存在)`,
  };
}

function parsePorcelainBlame(stdout, currentUser) {
  const linesArr = String(stdout || '').split(/\r?\n/);
  const commits = {};
  const lines = [];
  let curHash = '';
  let curOrigLine = 0;
  let curFinalLine = 0;
  let meta = null;
  for (let i = 0; i < linesArr.length; i += 1) {
    const line = linesArr[i];
    if (!line) continue;
    if (line.startsWith('\t')) {
      if (curHash && curFinalLine > 0) {
        if (!commits[curHash] && meta) {
          const isUncommitted = /^0+$/.test(curHash);
          const author = isUncommitted ? (currentUser?.name || 'Unknown') : (meta.author || 'Unknown');
          const authorMail = isUncommitted ? (currentUser?.email || '') : (meta.authorMail || '');
          commits[curHash] = {
            hash: curHash,
            shortHash: isUncommitted ? '未提交' : curHash.slice(0, 7),
            uncommitted: isUncommitted,
            author,
            authorMail,
            authorTime: Number(meta.authorTime) || 0,
            summary: isUncommitted ? '未提交的更改' : (meta.summary || ''),
            isSelf: isUncommitted || isSameGitUser(author, authorMail, currentUser),
            filename: meta.filename || '',
          };
        }
        lines[curFinalLine - 1] = [curHash, curOrigLine];
      }
      curHash = '';
      meta = null;
      continue;
    }
    const headerM = line.match(/^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/);
    if (headerM) {
      curHash = headerM[1];
      curOrigLine = Number.parseInt(headerM[2], 10);
      curFinalLine = Number.parseInt(headerM[3], 10);
      meta = commits[curHash] ? null : { author: '', authorMail: '', authorTime: 0, summary: '', filename: '' };
      continue;
    }
    if (!meta) continue;
    if (line.startsWith('author ')) meta.author = line.slice(7).trim();
    else if (line.startsWith('author-mail ')) meta.authorMail = line.slice(12).replace(/^<|>$/g, '').trim();
    else if (line.startsWith('author-time ')) meta.authorTime = Number.parseInt(line.slice(12).trim(), 10) || 0;
    else if (line.startsWith('summary ')) meta.summary = line.slice(8).trim();
    else if (line.startsWith('filename ')) meta.filename = line.slice(9).trim();
  }
  return { commits, lines };
}

function extractLineSnippetFromDiff(diffText, targetLine) {
  const all = String(diffText || '').split(/\r?\n/);
  const hunks = [];
  let cur = null;
  let oldLn = 0;
  let newLn = 0;
  for (const line of all) {
    const hm = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (hm) {
      if (cur) hunks.push(cur);
      oldLn = Number.parseInt(hm[1], 10);
      newLn = Number.parseInt(hm[3], 10);
      cur = { header: line, newStart: newLn, newEnd: newLn + Math.max(0, Number.parseInt(hm[4] ?? '1', 10) - 1), rows: [] };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      cur.rows.push({ type: 'add', line: newLn, text: line.slice(1) });
      newLn += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cur.rows.push({ type: 'del', line: oldLn, text: line.slice(1) });
      oldLn += 1;
    } else if (line.startsWith(' ')) {
      cur.rows.push({ type: 'ctx', line: newLn, text: line.slice(1) });
      oldLn += 1;
      newLn += 1;
    }
  }
  if (cur) hunks.push(cur);
  if (!hunks.length) return [];

  let chosen = null;
  if (targetLine > 0) {
    chosen = hunks.find((h) => h.rows.some((r) => r.type === 'add' && r.line === targetLine))
      || hunks.find((h) => targetLine >= h.newStart && targetLine <= h.newEnd);
  }
  if (!chosen) chosen = hunks[0];
  let centerIdx = chosen.rows.findIndex((r) => r.type === 'add' && r.line === targetLine);
  if (centerIdx < 0) centerIdx = chosen.rows.findIndex((r) => r.type !== 'ctx');
  if (centerIdx < 0) centerIdx = 0;
  const start = Math.max(0, centerIdx - 2);
  const end = Math.min(chosen.rows.length, start + 5);
  return chosen.rows.slice(start, end).map((r, idx) => ({
    ...r,
    isTarget: start + idx === centerIdx && targetLine > 0,
  }));
}

function parseNumstatNewPath(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s.includes('=>')) return s;
  const braceM = s.match(/^(.*)\{([^{}]*?)\s*=>\s*([^{}]*?)\}(.*)$/);
  if (braceM) {
    return `${braceM[1]}${braceM[3]}${braceM[4]}`.replace(/\/+/g, '/').replace(/^\//, '');
  }
  const arrowIdx = s.lastIndexOf('=>');
  return arrowIdx >= 0 ? s.slice(arrowIdx + 2).trim() : s;
}

app.api('/api/file-compare', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const staged = data.staged === '1' || data.staged === 'true';
    const untracked = data.untracked === '1' || data.untracked === 'true';
    const conflict = data.conflict === '1' || data.conflict === 'true';
    const conflictView = data.conflictView === 'ours-theirs' ? 'ours-theirs' : 'ours-working';
    const ignoreWs = data.ignoreWs === '1' || data.ignoreWs === 'true';
    const customLeftRef = String(data.leftRef || '').trim();
    const customRightRef = String(data.rightRef || '').trim();
    const customLeftFile = String(data.leftFile || '').trim();
    const customRightFile = String(data.rightFile || '').trim();
    if (!file) return { ok: false, error: '未指定文件' };

    const gitFile = file.replace(/\\/g, '/');
    const leftGitFile = (customLeftFile || file).replace(/\\/g, '/');
    const rightGitFile = (customRightFile || file).replace(/\\/g, '/');
    const maxBytes = 256 * 1024;
    const diffWsFlag = ignoreWs ? ['-w'] : [];
    const currentUserPromise = getGitCurrentUser(repoRoot).catch(() => ({ name: '', email: '' }));

    let leftTitle = '原始文件 (HEAD)';
    let rightTitle = '修改后 (工作区)';
    let leftText = '';
    let rightText = '';
    let leftRef = 'INDEX';
    let rightRef = 'WORKTREE';
    let diff = '';
    let isBinary = false;
    let truncated = false;
    let firstLine = 1;

    if (customLeftRef || customRightRef) {
      const lRef = customLeftRef || 'HEAD';
      const rRef = customRightRef || 'WORKTREE';
      if (!['WORKTREE', 'INDEX', 'EMPTY'].includes(lRef) && !isSafeGitRef(lRef)) {
        return { ok: false, error: `无效的左侧对比基线：${lRef}` };
      }
      if (!['WORKTREE', 'INDEX', 'EMPTY'].includes(rRef) && !isSafeGitRef(rRef)) {
        return { ok: false, error: `无效的右侧对比基线：${rRef}` };
      }
      leftRef = lRef;
      rightRef = rRef;

      const buildCustomDiffPromise = () => {
        if (lRef === 'EMPTY' || rRef === 'EMPTY') return Promise.resolve({ stdout: '' });
        if (lRef === 'INDEX' && rRef === 'WORKTREE') {
          return runGit(repoRoot, ['diff', ...diffWsFlag, '--', file]).catch(() => ({ stdout: '' }));
        }
        if (lRef === 'HEAD' && rRef === 'INDEX') {
          return runGit(repoRoot, ['diff', '--cached', ...diffWsFlag, '--', file]).catch(() => ({ stdout: '' }));
        }
        if (rRef === 'WORKTREE' && lRef !== 'WORKTREE') {
          return runGit(repoRoot, ['diff', ...diffWsFlag, lRef, '--', file]).catch(() => ({ stdout: '' }));
        }
        if (lRef !== 'WORKTREE' && lRef !== 'INDEX' && rRef !== 'WORKTREE' && rRef !== 'INDEX') {
          const specL = `${lRef}:${leftGitFile}`;
          const specR = `${rRef}:${rightGitFile}`;
          return runGit(repoRoot, ['diff', ...diffWsFlag, specL, specR]).catch(() =>
            runGit(repoRoot, ['diff', ...diffWsFlag, lRef, rRef, '--', rightGitFile]).catch(() => ({ stdout: '' }))
          );
        }
        return Promise.resolve({ stdout: '' });
      };

      const [leftSide, rightSide, diffRes] = await Promise.all([
        readCompareSide(repoRoot, lRef, leftGitFile, customLeftFile || file, maxBytes),
        readCompareSide(repoRoot, rRef, rightGitFile, customRightFile || file, maxBytes),
        buildCustomDiffPromise(),
      ]);
      leftTitle = leftSide.label;
      rightTitle = rightSide.label;
      leftText = leftSide.text || '';
      rightText = rightSide.text || '';
      isBinary = Boolean(leftSide.isBinary || rightSide.isBinary);
      truncated = Boolean(leftSide.truncated || rightSide.truncated);
      diff = diffRes.stdout || '';
      if (!diff && !isBinary && (lRef === 'EMPTY' || rRef === 'EMPTY')) {
        const prefix = lRef === 'EMPTY' ? '+' : '-';
        const src = lRef === 'EMPTY' ? rightText : leftText;
        diff = `@@ ${leftTitle} -> ${rightTitle} @@\n` + src.split(/\r?\n/).slice(0, 400).map((l) => prefix + l).join('\n');
      }
      firstLine = parseFirstChangedLineFromDiff(diff);
    } else if (conflict) {
      leftRef = 'HEAD';
      rightRef = conflictView === 'ours-theirs' ? 'THEIRS' : 'WORKTREE';
      const [ours, diffRes, theirs] = await Promise.all([
        readGitBlobSafe(repoRoot, `:2:${gitFile}`),
        runGit(repoRoot, ['diff', ...diffWsFlag, '--', file]),
        conflictView === 'ours-theirs' ? readGitBlobSafe(repoRoot, `:3:${gitFile}`) : Promise.resolve(null),
      ]);
      const headFallback = ours.ok ? ours : await readGitBlobSafe(repoRoot, `HEAD:${gitFile}`);
      leftTitle = '当前分支 (HEAD / Ours)';
      leftText = headFallback.text || '';
      if (conflictView === 'ours-theirs') {
        rightTitle = '传入分支 (Theirs)';
        rightText = theirs?.text || '';
      } else {
        const wt = readWorktreeFileSafe(repoRoot, file, maxBytes);
        isBinary = wt.isBinary;
        truncated = wt.truncated;
        rightTitle = '工作区文件 (含冲突标记)';
        rightText = wt.text || '';
        firstLine = findFirstConflictMarkerLine(rightText);
      }
      diff = diffRes.stdout;
      if (conflictView === 'ours-theirs') firstLine = parseFirstChangedLineFromDiff(diff);
    } else if (untracked) {
      leftRef = 'EMPTY';
      rightRef = 'WORKTREE';
      const wt = readWorktreeFileSafe(repoRoot, file, maxBytes);
      isBinary = wt.isBinary;
      truncated = wt.truncated;
      leftTitle = '原始文件 (无 / 新建文件)';
      rightTitle = '新建文件 (工作区)';
      leftText = '';
      rightText = wt.text || '';
      const lines = rightText.split(/\r?\n/).slice(0, 400).map((l) => '+' + l).join('\n');
      diff = `@@ 新建未跟踪文件: ${file} @@\n${lines}`;
      firstLine = 1;
    } else if (staged) {
      leftRef = 'HEAD';
      rightRef = 'INDEX';
      const [headBlob, indexBlob, diffRes] = await Promise.all([
        readGitBlobSafe(repoRoot, `HEAD:${gitFile}`),
        readGitBlobSafe(repoRoot, `:0:${gitFile}`),
        runGit(repoRoot, ['diff', '--cached', ...diffWsFlag, '--', file]),
      ]);
      leftTitle = headBlob.ok ? '原始文件 (HEAD)' : '原始文件 (新建)';
      rightTitle = indexBlob.ok ? '已暂存 (Staged)' : '已删除';
      leftText = headBlob.text || '';
      rightText = indexBlob.text || '';
      diff = diffRes.stdout;
      firstLine = parseFirstChangedLineFromDiff(diff);
    } else {
      leftRef = 'INDEX';
      rightRef = 'WORKTREE';
      const [indexBlob, diffRes] = await Promise.all([
        readGitBlobSafe(repoRoot, `:0:${gitFile}`),
        runGit(repoRoot, ['diff', ...diffWsFlag, '--', file]),
      ]);
      const headBlob = indexBlob.ok ? indexBlob : await readGitBlobSafe(repoRoot, `HEAD:${gitFile}`);
      if (!indexBlob.ok) leftRef = 'HEAD';
      const wt = readWorktreeFileSafe(repoRoot, file, maxBytes);
      isBinary = wt.isBinary;
      truncated = wt.truncated;
      leftTitle = indexBlob.ok ? '对比基线 (暂存区 / HEAD)' : '原始文件 (HEAD)';
      rightTitle = wt.exists ? '修改后 (工作区)' : '已删除 (工作区)';
      leftText = headBlob.text || '';
      rightText = wt.text || '';
      diff = diffRes.stdout;
      firstLine = parseFirstChangedLineFromDiff(diff);
    }

    if (!isBinary && (leftText.includes('\x00') || rightText.includes('\x00'))) {
      isBinary = true;
    }
    const clipSide = (s) => {
      if (!s) return '';
      if (s.length <= maxBytes) return s;
      truncated = true;
      return s.slice(0, maxBytes);
    };
    leftText = isBinary ? '' : clipSide(leftText);
    rightText = isBinary ? '' : clipSide(rightText);
    const currentUser = await currentUserPromise;
    const canRevertHunk = Boolean(!isBinary && !truncated && !conflict && !untracked && rightRef === 'WORKTREE' && leftRef !== 'WORKTREE' && leftRef !== 'EMPTY');

    return {
      ok: true,
      file,
      conflict,
      conflictView,
      ignoreWs,
      leftRef,
      rightRef,
      leftTitle,
      rightTitle,
      leftText,
      rightText,
      diff: diff.length > 150000 ? diff.slice(0, 150000) + '\n... (diff 过长已截断)' : diff,
      firstLine,
      isBinary,
      truncated,
      canRevertHunk,
      currentUser,
      editorSettings: readIdeEditorSettings(),
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/file-blame', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const ref = String(data.ref || 'WORKTREE').trim();
    if (!file) return { ok: false, error: '未指定文件' };
    const gitFile = file.replace(/\\/g, '/');
    const currentUser = await getGitCurrentUser(repoRoot).catch(() => ({ name: '', email: '' }));

    if (ref === 'EMPTY') {
      return { ok: true, ref, commits: {}, lines: [] };
    }
    let args;
    if (ref === 'WORKTREE') {
      args = ['blame', '--porcelain', '--', gitFile];
    } else if (ref === 'INDEX') {
      args = ['blame', '--porcelain', 'HEAD', '--', gitFile];
    } else {
      if (!isSafeGitRef(ref)) return { ok: false, error: `无效的 ref：${ref}` };
      args = ['blame', '--porcelain', ref, '--', gitFile];
    }
    try {
      const { stdout } = await runGit(repoRoot, args, 20000);
      const parsed = parsePorcelainBlame(stdout, currentUser);
      return { ok: true, ref, commits: parsed.commits, lines: parsed.lines };
    } catch (err) {
      const msg = String(err?.message || '');
      if (/no such path|fatal: cannot stat|exists on disk, but not in|does not exist/i.test(msg)) {
        return { ok: true, ref, untracked: true, commits: {}, lines: [] };
      }
      throw err;
    }
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/blame-commit', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const hash = String(data.hash || '').trim();
    const file = String(data.file || '').trim();
    const targetLine = Number.parseInt(String(data.line || '0'), 10) || 0;
    if (!/^[0-9a-f]{4,40}$/i.test(hash)) return { ok: false, error: '无效的提交哈希' };
    const gitFile = file.replace(/\\/g, '/');
    const currentUser = await getGitCurrentUser(repoRoot).catch(() => ({ name: '', email: '' }));

    const [metaRes, numstatRes, fileDiffRes] = await Promise.all([
      runGit(repoRoot, ['show', '-s', '--format=%H%x00%an%x00%ae%x00%at%x00%P%x00%s%x00%b', hash]),
      runGit(repoRoot, ['show', '--numstat', '--format=', hash]).catch(() => ({ stdout: '' })),
      gitFile
        ? runGit(repoRoot, ['show', '-U1', '--format=', hash, '--', gitFile]).catch(() => ({ stdout: '' }))
        : Promise.resolve({ stdout: '' }),
    ]);

    const parts = metaRes.stdout.split('\x00');
    const fullHash = (parts[0] || hash).trim();
    const author = (parts[1] || '').trim();
    const authorMail = (parts[2] || '').trim();
    const authorTime = Number.parseInt(parts[3] || '0', 10) || 0;
    const parents = (parts[4] || '').trim().split(/\s+/).filter(Boolean);
    const subject = (parts[5] || '').trim();
    const body = (parts[6] || '').trim();

    const files = numstatRes.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((row) => {
        const cols = row.split('\t');
        const additions = cols[0] === '-' ? 0 : (Number.parseInt(cols[0], 10) || 0);
        const deletions = cols[1] === '-' ? 0 : (Number.parseInt(cols[1], 10) || 0);
        const rawPath = cols.slice(2).join('\t').trim();
        const resolvedPath = parseNumstatNewPath(rawPath);
        return { file: resolvedPath, rawPath, additions, deletions };
      })
      .filter((f) => f.file);

    let snippetDiff = fileDiffRes.stdout || '';
    let fileInCommit = gitFile;
    if (!snippetDiff && gitFile && files.length) {
      const base = basename(gitFile);
      const matched = files.find((f) => f.file === gitFile || f.rawPath.includes(gitFile) || basename(f.file) === base);
      if (matched) {
        fileInCommit = matched.file;
        const retry = await runGit(repoRoot, ['show', '-U1', '--format=', hash, '--', matched.file]).catch(() => ({ stdout: '' }));
        snippetDiff = retry.stdout || '';
      }
    }
    const lineSnippet = snippetDiff ? extractLineSnippetFromDiff(snippetDiff, targetLine) : [];

    return {
      ok: true,
      hash: fullHash,
      shortHash: fullHash.slice(0, 7),
      author,
      authorMail,
      authorTime,
      isSelf: isSameGitUser(author, authorMail, currentUser),
      parentHash: parents[0] || '',
      subject,
      body,
      changedFilesCount: files.length,
      files: files.slice(0, 60),
      fileInCommit,
      lineSnippet,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/file-history', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const limit = Math.min(100, Math.max(5, Number.parseInt(String(data.limit || '40'), 10) || 40));
    const skip = Math.max(0, Number.parseInt(String(data.skip || '0'), 10) || 0);
    const query = String(data.query || '').trim().toLowerCase();
    if (!file) return { ok: false, error: '未指定文件' };
    const gitFile = file.replace(/\\/g, '/');
    const currentUser = await getGitCurrentUser(repoRoot).catch(() => ({ name: '', email: '' }));

    const fetchCount = query ? 200 : limit + 1;
    const args = [
      'log',
      '--follow',
      '--numstat',
      '--format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s',
      `-n`,
      String(fetchCount),
    ];
    if (!query && skip > 0) args.push(`--skip=${skip}`);
    args.push('--', gitFile);

    const { stdout } = await runGit(repoRoot, args, 20000).catch(() => ({ stdout: '' }));
    const records = stdout.split('\x1e').filter((s) => s.trim());
    const parsed = [];
    for (const rec of records) {
      const recLines = rec.split(/\r?\n/);
      const header = recLines[0] || '';
      const cols = header.split('\x1f');
      if (cols.length < 7) continue;
      const hash = cols[0].trim();
      if (!/^[0-9a-f]{7,40}$/i.test(hash)) continue;
      const shortHash = cols[1].trim() || hash.slice(0, 7);
      const parents = (cols[2] || '').trim().split(/\s+/).filter(Boolean);
      const author = (cols[3] || '').trim();
      const authorMail = (cols[4] || '').trim();
      const authorTime = Number.parseInt(cols[5] || '0', 10) || 0;
      const subject = cols.slice(6).join('\x1f').trim();

      let additions = 0;
      let deletions = 0;
      let fileAtCommit = gitFile;
      for (let i = 1; i < recLines.length; i += 1) {
        const nl = recLines[i].trim();
        if (!nl) continue;
        const nc = nl.split('\t');
        if (nc.length >= 3) {
          additions += nc[0] === '-' ? 0 : (Number.parseInt(nc[0], 10) || 0);
          deletions += nc[1] === '-' ? 0 : (Number.parseInt(nc[1], 10) || 0);
          fileAtCommit = parseNumstatNewPath(nc.slice(2).join('\t'));
          break;
        }
      }

      const item = {
        hash,
        shortHash,
        parentHash: parents[0] || '',
        author,
        authorMail,
        authorTime,
        isSelf: isSameGitUser(author, authorMail, currentUser),
        subject,
        additions,
        deletions,
        fileAtCommit,
      };
      if (query) {
        const hay = `${item.subject}\n${item.author}\n${item.shortHash}\n${item.hash}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      parsed.push(item);
    }

    const hasMore = !query && parsed.length > limit;
    const items = query ? parsed.slice(0, 100) : parsed.slice(0, limit);
    return { ok: true, items, hasMore };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/file-refs', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const gitFile = file.replace(/\\/g, '/');

    const [refsRes, commitsRes, headRes] = await Promise.all([
      runGit(repoRoot, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)%09%(refname)', 'refs/heads', 'refs/remotes']).catch(() => ({ stdout: '' })),
      gitFile
        ? runGit(repoRoot, ['log', '--follow', '-n', '15', '--format=%H%x09%h%x09%at%x09%s', '--', gitFile]).catch(() => ({ stdout: '' }))
        : Promise.resolve({ stdout: '' }),
      runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ({ stdout: '' })),
    ]);

    const currentBranch = headRes.stdout.trim();
    const localBranches = [];
    const remoteBranches = [];
    for (const line of refsRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [shortName, fullName] = line.split('\t');
      if (!shortName || !fullName || shortName.endsWith('/HEAD')) continue;
      if (fullName.startsWith('refs/heads/')) {
        if (localBranches.length < 30) localBranches.push(shortName);
      } else if (fullName.startsWith('refs/remotes/')) {
        if (remoteBranches.length < 25) remoteBranches.push(shortName);
      }
    }

    const recentCommits = commitsRes.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const cols = line.split('\t');
        return {
          hash: cols[0] || '',
          shortHash: cols[1] || '',
          authorTime: Number.parseInt(cols[2] || '0', 10) || 0,
          subject: cols.slice(3).join('\t').trim(),
        };
      })
      .filter((c) => c.hash);

    return { ok: true, currentBranch, localBranches, remoteBranches, recentCommits };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/revert-hunk', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const hunk = data.hunk;
    if (!file || !hunk || typeof hunk !== 'object') {
      return { ok: false, error: '参数不完整' };
    }
    const abs = resolve(repoRoot, file);
    const rootPrefix = resolve(repoRoot);
    if (abs !== rootPrefix && !abs.startsWith(rootPrefix + sep)) {
      return { ok: false, error: '非法文件路径' };
    }
    if (!existsSync(abs)) {
      return { ok: false, error: '工作区文件不存在，无法按块撤销' };
    }
    const rawBuf = readFileSync(abs);
    if (rawBuf.subarray(0, Math.min(rawBuf.length, 4096)).includes(0)) {
      return { ok: false, error: '二进制文件不支持按块撤销' };
    }
    const rawText = rawBuf.toString('utf-8');
    const eol = rawText.includes('\r\n') ? '\r\n' : '\n';
    const hasTrailingNewline = rawText.endsWith('\n');
    const lines = rawText.split(/\r?\n/);
    if (hasTrailingNewline && lines.length && lines[lines.length - 1] === '') {
      lines.pop();
    }

    const startLine = Number.parseInt(String(hunk.rightStartLine ?? 1), 10);
    const deleteCount = Math.max(0, Number.parseInt(String(hunk.rightDeleteCount ?? 0), 10));
    const expectedRight = Array.isArray(hunk.expectedRightLines) ? hunk.expectedRightLines.map(String) : null;
    const leftLines = Array.isArray(hunk.leftLines) ? hunk.leftLines.map(String) : [];

    const startIdx = Math.max(0, Math.min(lines.length, startLine - 1));
    if (expectedRight) {
      if (expectedRight.length !== deleteCount) {
        return { ok: false, error: '改动块校验参数不一致，请刷新后重试' };
      }
      for (let i = 0; i < deleteCount; i += 1) {
        if (lines[startIdx + i] !== expectedRight[i]) {
          return { ok: false, error: '文件内容已在外部发生变化，请刷新对比后重试' };
        }
      }
    }

    lines.splice(startIdx, deleteCount, ...leftLines);
    const nextText = lines.length ? lines.join(eol) + (hasTrailingNewline ? eol : '') : '';
    writeFileSync(abs, nextText, 'utf-8');
    return { ok: true, message: '已撤销该改动块' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/gen-msg', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const state = await getRepoState(repoRoot);
    const isStaged = state.changes.stagedFiles.length > 0;
    const targetFiles = isStaged
      ? state.changes.stagedFiles
      : state.changes.files;
    if (!targetFiles.length) {
      return { ok: false, error: '当前没有改动文件，无法生成提交说明' };
    }
    const { message, engine, model, aiError } = await generateAiCommitMessage(repoRoot, isStaged, targetFiles);
    return { ok: true, message, engine, model, aiError, source: isStaged ? 'staged' : 'unstaged' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/discard', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const untracked = Boolean(data.untracked);
    if (!file) return { ok: false, error: '未指定文件' };

    let msg = `已撤销 ${basename(file)} 的更改`;
    if (untracked) {
      await runGit(repoRoot, ['clean', '-fd', '--', file]);
    } else {
      const { stdout: unmergedOut } = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }));
      const unmergedSet = new Set(unmergedOut.split(/\r?\n/).map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean));
      const normFile = file.replace(/\\/g, '/');
      if (unmergedSet.has(normFile)) {
        await runGit(repoRoot, ['checkout', '-m', '--', file]);
        msg = `已将 ${basename(file)} 恢复至合并冲突状态，可重新解决`;
      } else {
        await runGit(repoRoot, ['checkout', '--', file]);
      }
    }
    const state = await getRepoState(repoRoot);
    return { ok: true, message: msg, state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/create', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const name = String(data.name || '').trim();
  const base = String(data.base || '').trim();
  const checkout = data.checkout !== false;

  if (!name) return { ok: false, error: '请输入分支名称' };
  try {
    await runGit(repoRoot, ['check-ref-format', '--branch', name]);
  } catch {
    return { ok: false, error: `分支名不合法：${name}` };
  }

  let fetchedRemote = false;
  if (base) {
    const isRemoteBase = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/${base}`])
      .then(() => true)
      .catch(() => false);
    if (isRemoteBase) {
      try {
        await fetchRemoteBranch(repoRoot, base);
        fetchedRemote = true;
      } catch (fetchErr) {
        return { ok: false, error: `拉取最新 ${base} 失败：${fetchErr.message}` };
      }
    }
  }

  const args = checkout
    ? ['checkout', '--no-track', '-b', name]
    : ['branch', '--no-track', name];
  if (base) args.push(base);

  try {
    await runGit(repoRoot, args);
    const state = await getRepoState(repoRoot);
    const prefix = fetchedRemote ? `已拉取最新 ${base} 并` : '已';
    const message = checkout ? `${prefix}新建并切换到 ${name}` : `${prefix}新建分支 ${name}`;
    return { ok: true, message, state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/checkout', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const branch = String(data.branch || '').trim();
  const isRemote = Boolean(data.isRemote);
  if (!branch) return { ok: false, error: '未指定目标分支' };

  try {
    if (isRemote) {
      const slashIdx = branch.indexOf('/');
      const localName = slashIdx > -1 ? branch.slice(slashIdx + 1) : branch;
      const exists = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${localName}`])
        .then(() => true)
        .catch(() => false);
      if (exists) {
        await runGit(repoRoot, ['-c', 'checkout.workers=0', 'checkout', localName]);
      } else {
        await runGit(repoRoot, ['-c', 'checkout.workers=0', 'checkout', '-b', localName, '--track', branch]);
      }
      const state = await getRepoState(repoRoot, '', { reuseOtherCache: true });
      return { ok: true, message: `已切换到 ${localName}`, state };
    }
    await runGit(repoRoot, ['-c', 'checkout.workers=0', 'checkout', branch]);
    const state = await getRepoState(repoRoot, '', { reuseOtherCache: true });
    return { ok: true, message: `已切换到 ${branch}`, state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

const PROTECTED_REMOTE_BRANCHES = new Set(['master', 'main', 'uat', 'test', 'demo', 'stage', 'pre_prod']);

function copyTextToOsClipboard(text) {
  return new Promise((resolve, reject) => {
    const str = String(text ?? '');
    let cmds;
    if (process.platform === 'darwin') {
      cmds = [['pbcopy', []]];
    } else if (process.platform === 'win32') {
      const psCmd = ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::InputEncoding=[System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())']];
      const clipCmd = ['clip.exe', []];
      cmds = /^[\x20-\x7e\t\r\n]+$/.test(str) ? [clipCmd, psCmd] : [psCmd, clipCmd];
    } else {
      cmds = [
        ['wl-copy', []],
        ['xclip', ['-selection', 'clipboard']],
        ['xsel', ['--clipboard', '--input']],
      ];
    }
    const tryNext = (idx) => {
      if (idx >= cmds.length) return reject(new Error('当前系统剪贴板命令不可用'));
      const [bin, args] = cmds[idx];
      let settled = false;
      let timer = null;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) tryNext(idx + 1);
        else resolve(true);
      };
      try {
        const child = spawn(bin, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
        timer = setTimeout(() => {
          killChildTree(child);
          done(new Error('clipboard timeout'));
        }, 5000);
        child.on('error', () => done(new Error('spawn error')));
        child.on('close', (code) => done(code === 0 ? null : new Error(`exit ${code}`)));
        child.stdin.on('error', () => {});
        child.stdin.end(str, 'utf8');
      } catch (e) {
        done(e);
      }
    };
    tryNext(0);
  });
}

app.api('/api/clipboard', async (data) => {
  const text = String(data?.text ?? '');
  if (!text) return { ok: false, error: '复制内容为空' };
  try {
    await copyTextToOsClipboard(text);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || '写入系统剪贴板失败' };
  }
}, 'POST');

app.api('/api/delete', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const branch = String(data.branch || '').trim();
  const force = Boolean(data.force);
  const deleteRemote = Boolean(data.deleteRemote);
  if (!branch) return { ok: false, error: '未指定要删除的分支' };
  if (deleteRemote && PROTECTED_REMOTE_BRANCHES.has(branch)) {
    return { ok: false, error: `受保护分支 ${branch} 不允许删除远端分支` };
  }

  try {
    await runGit(repoRoot, ['branch', force ? '-D' : '-d', branch]);
    let message = `已删除本地分支 ${branch}`;
    if (deleteRemote) {
      try {
        await runGit(repoRoot, ['push', 'origin', '--delete', branch], 30000);
        message = `已删除本地及远端分支 ${branch}`;
      } catch (remoteErr) {
        if (/remote ref does not exist/i.test(remoteErr.message || '')) {
          message = `已删除本地分支 ${branch}（远端无同名分支）`;
        } else {
          const state = await getRepoState(repoRoot).catch(() => null);
          return {
            ok: false,
            error: `本地分支 ${branch} 已删除，但删除远端分支失败：${remoteErr.message}`,
            state,
          };
        }
      }
    }
    const state = await getRepoState(repoRoot);
    return { ok: true, message, state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/delete-remote', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const rawBranch = String(data.branch || '').trim();
  if (!rawBranch) return { ok: false, error: '未指定要删除的远程分支' };
  const slashIdx = rawBranch.indexOf('/');
  const remote = slashIdx > 0 ? rawBranch.slice(0, slashIdx) : 'origin';
  const shortBranch = slashIdx > 0 ? rawBranch.slice(slashIdx + 1) : rawBranch;
  if (!shortBranch || PROTECTED_REMOTE_BRANCHES.has(shortBranch)) {
    return { ok: false, error: `受保护分支 ${shortBranch || rawBranch} 不允许删除` };
  }
  try {
    await runGit(repoRoot, ['push', remote, '--delete', shortBranch], 30000);
    const state = await getRepoState(repoRoot);
    return { ok: true, message: `已删除远程分支 ${remote}/${shortBranch}`, state };
  } catch (err) {
    if (/remote ref does not exist/i.test(err.message || '')) {
      await runGit(repoRoot, ['fetch', remote, '--prune'], 30000).catch(() => {});
      const state = await getRepoState(repoRoot);
      return { ok: true, message: `远程分支 ${remote}/${shortBranch} 已不存在，已清理本地引用`, state };
    }
    return { ok: false, error: err.message };
  }
}, 'POST');

async function fetchRemoteBranch(repoRoot, branch) {
  if (!branch || !branch.includes('/')) return false;
  const slashIdx = branch.indexOf('/');
  const remoteName = branch.slice(0, slashIdx);
  const remoteRef = branch.slice(slashIdx + 1);
  if (!remoteName || !remoteRef) return false;
  await runGit(repoRoot, ['fetch', remoteName, remoteRef], 60000);
  return true;
}

async function fastForwardLocalBranch(repoRoot, remoteBranch, localBranch) {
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

app.api('/api/fetch', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const branch = String(data.branch || '').trim();
  const localBranch = String(data.localBranch || '').trim();
  try {
    if (branch) {
      const ok = await fetchRemoteBranch(repoRoot, branch);
      if (!ok) return { ok: false, error: `无效的远程分支名: ${branch}` };
      let message = `已拉取最新 ${branch}`;
      if (localBranch) {
        const ff = await fastForwardLocalBranch(repoRoot, branch, localBranch);
        if (ff) {
          message = `已更新本地分支 ${localBranch} 至最新 ${branch}`;
        } else {
          const curRes = await runGit(repoRoot, ['branch', '--show-current']).catch(() => ({ stdout: '' }));
          if (localBranch !== curRes.stdout.trim()) {
            message = `已拉取最新 ${branch}（本地 ${localBranch} 有未推送提交，未快进）`;
          }
        }
      }
      const state = await getRepoState(repoRoot);
      return { ok: true, message, state };
    }
    await runGit(repoRoot, ['fetch', '--prune'], 60000);
    const state = await getRepoState(repoRoot);
    return { ok: true, message: '已完成 git fetch --prune', state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/pull', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  try {
    const { stdout } = await runGit(repoRoot, ['pull', '--ff-only'], 60000);
    const state = await getRepoState(repoRoot);
    return { ok: true, message: stdout.trim().split('\n')[0] || '拉取成功', state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

function formatPushError(errMsg, targetBranch = '') {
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

function parseGitRemoteWebUrl(remoteUrl) {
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

async function buildGitLabMrNewUrl(repoRoot, sourceBranch, targetBranch) {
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

function openUrlInBrowser(url) {
  if (!url) return;
  try {
    if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'win32') {
      // 使用 rundll32 直接调用系统协议处理器，避免 cmd.exe 闪黑框以及 & 符号被截断
      const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => {
        try {
          const escaped = String(url).replace(/%/g, '%%').replace(/&/g, '^&');
          spawn('cmd.exe', ['/d', '/c', 'start', '""', escaped], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }).unref();
        } catch {}
      });
      child.unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

function parseGitLabRemoteInfo(remoteUrl) {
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

function readGlabHostAuth(targetHost) {
  const envToken = String(process.env.GITLAB_TOKEN || process.env.GL_TOKEN || process.env.GITLAB_PRIVATE_TOKEN || '').trim();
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
      let matched = null;
      let firstEntry = null;
      const entries = {};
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
            entries[curHost] = entries[curHost] || { host: curHost, token: '', apiProtocol: '', apiHost: '' };
            if (!firstEntry) firstEntry = entries[curHost];
          }
          continue;
        }
        if (!curHost) continue;
        const kv = line.trim().match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
        if (!kv) continue;
        const k = kv[1];
        const v = kv[2].replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
        if (k === 'token' && v) entries[curHost].token = v;
        else if (k === 'api_protocol' && v) entries[curHost].apiProtocol = v;
        else if (k === 'api_host' && v) entries[curHost].apiHost = v;
      }
      for (const [h, info] of Object.entries(entries)) {
        const lh = h.toLowerCase();
        if (lh === normHost || lh === hostNoPort || lh.replace(/:\d+$/, '') === hostNoPort) {
          matched = info;
          break;
        }
      }
      const nonEmptyEntries = Object.values(entries).filter((e) => e.token);
      const picked = (matched && (matched.token || envToken))
        ? matched
        : (nonEmptyEntries.length === 1 ? nonEmptyEntries[0] : (Object.keys(entries).length === 1 ? firstEntry : null));
      if (picked && (picked.token || envToken)) {
        return {
          token: envToken || picked.token,
          apiProtocol: picked.apiProtocol || '',
          apiHost: picked.apiHost || picked.host || '',
        };
      }
    } catch {}
  }
  if (envToken) return { token: envToken, apiProtocol: '', apiHost: '' };
  return null;
}

async function closeGitLabMrsByUrls(repoPath, urls) {
  const list = [...new Set((urls || []).map((u) => String(u || '').trim()).filter(Boolean))];
  const closed = [];
  const failed = [];
  if (!list.length) return { ok: true, closed, failed };

  let remote = null;
  let auth = null;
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
        const resp = await fetch(apiUrl, {
          method: 'PUT',
          headers: {
            'PRIVATE-TOKEN': auth.token,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ state_event: 'close' }),
        });
        if (resp.ok) {
          done = true;
        } else {
          errMsg = `HTTP ${resp.status}`;
        }
      } catch (e) {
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

async function tryAutoCreateAndMergeGitLabApi(wtPath, tempBranch, targetEnv, title) {
  try {
    const { stdout: remoteOut } = await runGit(wtPath, ['remote', 'get-url', 'origin']);
    const remote = parseGitLabRemoteInfo(remoteOut);
    if (!remote) return { created: false, merged: false, mrUrl: '', mrIid: '', error: '', noToken: true };
    const auth = readGlabHostAuth(remote.host);
    if (!auth?.token) return { created: false, merged: false, mrUrl: '', mrIid: '', error: '', noToken: true };

    const apiProto = auth.apiProtocol || remote.protocol || 'https';
    const apiHost = auth.apiHost || remote.host;
    const apiBase = `${apiProto}://${apiHost}/api/v4/projects/${encodeURIComponent(remote.projectPath)}`;
    const headers = {
      'PRIVATE-TOKEN': auth.token,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    const reqJson = async (url, init = {}) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      try {
        const resp = await fetch(url, { ...init, headers, signal: ctrl.signal });
        const text = await resp.text();
        let json = null;
        try { json = JSON.parse(text); } catch {}
        return { ok: resp.ok, status: resp.status, json, text };
      } finally {
        clearTimeout(timer);
      }
    };

    let mrIid = '';
    let mrUrl = '';
    const createRes = await reqJson(`${apiBase}/merge_requests`, {
      method: 'POST',
      body: JSON.stringify({
        source_branch: tempBranch,
        target_branch: targetEnv,
        title,
        remove_source_branch: true,
      }),
    });

    const createErrStr = Array.isArray(createRes.json?.message)
      ? createRes.json.message.join('; ')
      : String(createRes.json?.message || createRes.json?.error || '');

    if (createRes.ok && createRes.json?.iid) {
      mrIid = String(createRes.json.iid);
      mrUrl = String(createRes.json.web_url || '');
    } else if (createRes.status === 409 || /already exists/i.test(createErrStr)) {
      const listRes = await reqJson(
        `${apiBase}/merge_requests?state=opened&source_branch=${encodeURIComponent(tempBranch)}&target_branch=${encodeURIComponent(targetEnv)}`
      );
      if (listRes.ok && Array.isArray(listRes.json) && listRes.json[0]?.iid) {
        mrIid = String(listRes.json[0].iid);
        mrUrl = String(listRes.json[0].web_url || '');
      }
    }

    if (!mrIid) {
      const isForbidden = createRes.status === 401 || createRes.status === 403;
      return {
        created: false,
        merged: false,
        mrUrl: '',
        mrIid: '',
        isForbidden,
        error: createErrStr || `HTTP ${createRes.status}`,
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
      if (mergeRes.status === 401 || mergeRes.status === 403) {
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

async function runGlab(cwd, args, timeoutMs = 30000) {
  const bin = findGlabBin();
  const env = { ...process.env, PATH: buildExtraPath() };
  return new Promise((resolve) => {
    const onDone = (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        output: `${stdout || ''}\n${stderr || ''}`.trim() || (err ? String(err.message || '') : ''),
      });
    };
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
      // .cmd/.bat 必须经过 cmd.exe，且显式逐个加引号防止带空格参数（如 --title）被拆散
      const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
      const cmdLine = [quoteWinArg(bin), ...args.map(quoteWinArg)].join(' ');
      execFile(
        'cmd.exe',
        ['/d', '/s', '/c', `"${cmdLine}"`],
        { cwd, timeout: timeoutMs, windowsVerbatimArguments: true, windowsHide: true, env },
        onDone
      );
      return;
    }
    // 直接执行 glab.exe / glab，不经过 shell，避免 Windows 拆散带空格参数和闪黑框
    execFile(bin, args, { cwd, timeout: timeoutMs, windowsHide: true, env }, onDone);
  });
}

async function tryAutoCreateAndMergeGlabMr(wtPath, tempBranch, targetEnv, title) {
  // 1. 优先走纯 Node GitLab REST API v4：零子进程、零黑框、不受 detached HEAD 与 Windows 参数拆散影响
  const apiRes = await tryAutoCreateAndMergeGitLabApi(wtPath, tempBranch, targetEnv, title).catch((e) => ({
    created: false,
    merged: false,
    mrUrl: '',
    mrIid: '',
    error: String(e?.message || ''),
  }));
  if (apiRes.merged || apiRes.isConflict || apiRes.isForbidden) {
    return apiRes;
  }

  // 2. 无明文 token（如系统 keyring）或 API 不可达时，降级到 glab CLI（在主仓库目录执行，避开 detached HEAD 怪癖）
  const worktrees = await getWorktreesState(wtPath).catch(() => []);
  const glabCwd = (worktrees[0]?.path && existsSync(worktrees[0].path))
    ? worktrees[0].path
    : (inferMainRepoFromWorktreePath(wtPath) || wtPath);

  let mrUrl = apiRes.mrUrl || '';
  let mrIid = apiRes.mrIid || '';
  if (!mrIid) {
    const createArgs = [
      'mr', 'create',
      '--source-branch', tempBranch,
      '--target-branch', targetEnv,
      '--title', title,
      '--yes',
    ];
    const createRes = await runGlab(glabCwd, createArgs, 30000);
    if (createRes.ok) {
      const urlMatch = createRes.output.match(/https?:\/\/[^\s]+/);
      const iidMatch = createRes.output.match(/\/merge_requests\/(\d+)/) || createRes.output.match(/!(\d+)/);
      mrUrl = urlMatch ? urlMatch[0] : mrUrl;
      mrIid = iidMatch ? iidMatch[1] : mrIid;
    } else if (/(?:Another open[\s\S]*merge request already exists|already exists for this source branch|已存在)/i.test(createRes.output)) {
      const iidMatch = createRes.output.match(/!(\d+)/) || createRes.output.match(/\/merge_requests\/(\d+)/);
      mrIid = iidMatch ? iidMatch[1] : mrIid;
      const urlMatch = createRes.output.match(/https?:\/\/[^\s]+/);
      mrUrl = urlMatch ? urlMatch[0] : mrUrl;
    } else {
      return {
        created: Boolean(apiRes.created),
        merged: false,
        mrUrl,
        mrIid,
        error: apiRes.error || createRes.output || 'glab 执行失败',
      };
    }
  }

  if (!mrIid) {
    const qUrl = `projects/:id/merge_requests?state=opened&source_branch=${encodeURIComponent(tempBranch)}&target_branch=${encodeURIComponent(targetEnv)}`;
    const listRes = await runGlab(glabCwd, ['api', qUrl], 15000);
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
  const initialDelayMs = 1500;
  const maxRetries = 7;
  let lastErr = '';
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const delay = attempt === 0
      ? initialDelayMs
      : Math.min(Math.round(initialDelayMs * Math.pow(1.6, attempt)), 8000);
    await new Promise((r) => setTimeout(r, delay));

    if (attempt > 0 && mrIid) {
      const detailRes = await runGlab(glabCwd, ['api', `projects/:id/merge_requests/${mrIid}`], 15000);
      if (detailRes.ok) {
        try {
          const info = JSON.parse(detailRes.stdout);
          if (!mrUrl && info.web_url) mrUrl = info.web_url;
          if (info.state === 'merged') {
            return { created: true, merged: true, mrUrl, mrIid, error: '' };
          }
          if (info.has_conflicts === true || info.merge_status === 'cannot_be_merged' || info.detailed_merge_status === 'conflict') {
            return { created: true, merged: false, mrUrl, mrIid, isConflict: true, error: 'GitLab 检测到分支存在新冲突' };
          }
        } catch {}
      }
    }

    let mergeRes = await runGlab(glabCwd, ['mr', 'merge', mergeTarget, '--yes', '--auto-merge=false'], 30000);
    if (!mergeRes.ok && /unknown flag|bad flag/i.test(mergeRes.output)) {
      mergeRes = await runGlab(glabCwd, ['mr', 'merge', mergeTarget, '--yes'], 30000);
    }
    if (mergeRes.ok) {
      return { created: true, merged: true, mrUrl, mrIid, error: '' };
    }
    lastErr = mergeRes.output || '';
    const isAsyncChecking = /\b(422|405|406|409)\b|cannot be merged|checking|unchecked|preparing|not mergeable yet/i.test(mergeRes.output);
    if (!isAsyncChecking) {
      break;
    }
  }
  if (mrIid) {
    const finalRes = await runGlab(glabCwd, ['api', `projects/:id/merge_requests/${mrIid}`], 15000);
    if (finalRes.ok) {
      try {
        const info = JSON.parse(finalRes.stdout);
        if (info.state === 'merged') {
          return { created: true, merged: true, mrUrl: info.web_url || mrUrl, mrIid, error: '' };
        }
      } catch {}
    }
  }
  return { created: true, merged: false, mrUrl, mrIid, error: lastErr || apiRes.error };
}

async function pushConflictWorktreeWithMrFallback(wtPath, targetEnv) {
  try {
    await runGit(wtPath, ['push', 'origin', `HEAD:refs/heads/${targetEnv}`], 60000);
    return { ok: true, usedMrFallback: false, mrMerged: false, targetEnv };
  } catch (pushErr) {
    const rawMsg = String(pushErr?.message || '');
    if (!/not allowed to push code to protected branches/i.test(rawMsg)) {
      throw pushErr;
    }
    const tempBranch = basename(wtPath) || `resolve-${targetEnv}-${Date.now()}`;
    await runGit(wtPath, ['push', 'origin', `HEAD:refs/heads/${tempBranch}`], 60000);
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
      await runGit(wtPath, ['fetch', 'origin', '--prune'], 30000).catch(() => {});
      return {
        ok: true,
        usedMrFallback: true,
        mrCreated: true,
        mrMerged: true,
        mrIid: glabRes.mrIid,
        mrUrl: glabRes.mrUrl,
        tempBranch,
        targetEnv,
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
      targetEnv,
      mrUrl,
    };
  }
}

function resolvePushArgs(curState) {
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

app.api('/api/push', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const targetBranch = String(data.branch || '').trim();
  try {
    const curState = await getRepoState(repoRoot);
    if (targetBranch) {
      if (PROTECTED_REMOTE_BRANCHES.has(targetBranch)) {
        return { ok: false, error: `受保护分支 ${targetBranch} 不允许直接推送` };
      }
      const branchInfo = (curState.localBranches || []).find((b) => b.name === targetBranch);
      if (!branchInfo) {
        return { ok: false, error: `未找到本地分支 ${targetBranch}` };
      }
      const needsPublish = !branchInfo.upstream || branchInfo.gone;
      let args;
      if (needsPublish) {
        args = ['push', '-u', 'origin', targetBranch];
      } else {
        const up = branchInfo.upstream;
        const slashIdx = up.indexOf('/');
        const remote = slashIdx > 0 ? up.slice(0, slashIdx) : 'origin';
        const remoteBranch = slashIdx > 0 ? up.slice(slashIdx + 1) : targetBranch;
        args = ['push', remote, `${targetBranch}:${remoteBranch}`];
      }
      await runGit(repoRoot, args, 60000);
      const state = await getRepoState(repoRoot);
      const message = needsPublish
        ? `已发布分支并推送到远端 (origin/${targetBranch})`
        : `已推送 ${targetBranch} 到远端`;
      return { ok: true, message, state };
    }

    if (curState.detached) {
      const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
      if (conflictMeta?.targetEnv) {
        const targetEnv = conflictMeta.targetEnv;
        const isCleanForCleanup = !curState.isMerging && (curState.changes?.total || 0) === 0;
        try {
          const pushRes = await pushConflictWorktreeWithMrFallback(repoRoot, targetEnv);
          if (pushRes.usedMrFallback && !pushRes.mrMerged) {
            const state = await getRepoState(repoRoot);
            return {
              ok: true,
              usedMrFallback: true,
              mrCreated: Boolean(pushRes.mrCreated),
              mrMerged: false,
              mrUrl: pushRes.mrUrl || '',
              mrError: pushRes.mrError || '',
              tempBranch: pushRes.tempBranch,
              targetEnv,
              message: `${targetEnv} 为受保护分支，已推送至临时分支 ${pushRes.tempBranch}，请点击上方按钮在 GitLab 完成 MR（目标分支 ${targetEnv}）`,
              state,
            };
          }
          const cleaned = isCleanForCleanup
            ? await cleanupConflictWorktreeAfterMerge(repoRoot, { tempBranch: pushRes.tempBranch || '', deleteRemoteTemp: true })
            : null;
          const state = cleaned ? cleaned.state : await getRepoState(repoRoot);
          const cleanTip = cleaned ? '并销毁工作树及临时分支' : (isCleanForCleanup ? '' : '（工作区存在未提交改动，已保留工作树）');
          const msg = pushRes.usedMrFallback
            ? `${targetEnv} 为受保护分支，已通过临时分支 ${pushRes.tempBranch} 自动建 MR 合入 ${targetEnv}${cleanTip}`
            : `已推送到 origin/${targetEnv}${cleanTip}`;
          return {
            ok: true,
            usedMrFallback: Boolean(pushRes.usedMrFallback),
            mrCreated: Boolean(pushRes.mrCreated),
            mrMerged: Boolean(pushRes.mrMerged),
            mrUrl: pushRes.mrUrl || '',
            tempBranch: pushRes.tempBranch || '',
            targetEnv,
            message: msg,
            ...(cleaned ? {
              switchedTo: cleaned.switchedTo,
              mainRepoRoot: cleaned.mainRepoRoot,
              deletedConversationIds: cleaned.deletedConversationIds,
            } : {}),
            state,
          };
        } catch (pushErr) {
          const rawErr = String(pushErr?.message || '');
          if (/non-fast-forward|fetch first|rejected/i.test(rawErr)) {
            await runGit(repoRoot, ['fetch', 'origin', targetEnv], 30000).catch(() => {});
            const alreadyMerged = await runGit(repoRoot, ['merge-base', '--is-ancestor', 'HEAD', `origin/${targetEnv}`])
              .then(() => true)
              .catch(() => false);
            if (alreadyMerged && isCleanForCleanup) {
              const cleaned = await cleanupConflictWorktreeAfterMerge(repoRoot, { deleteRemoteTemp: true });
              if (cleaned) {
                return {
                  ok: true,
                  targetEnv,
                  alreadyMerged: true,
                  message: `检测到当前提交已合入 origin/${targetEnv}，已自动销毁临时解冲突工作树及临时分支`,
                  switchedTo: cleaned.switchedTo,
                  mainRepoRoot: cleaned.mainRepoRoot,
                  deletedConversationIds: cleaned.deletedConversationIds,
                  state: cleaned.state,
                };
              }
            }
          }
          return { ok: false, error: formatPushError(pushErr.message, targetEnv) };
        }
      }
      return { ok: false, error: '当前处于 detached HEAD，无法直接推送，请先新建或切换到分支' };
    }
    const { needsPublish, args } = resolvePushArgs(curState);
    await runGit(repoRoot, args, 60000);
    const state = await getRepoState(repoRoot);
    const message = needsPublish
      ? `已发布分支并推送到远端 (origin/${curState.currentBranch})`
      : `已推送到远端 (${curState.currentBranch})`;
    return { ok: true, message, state };
  } catch (err) {
    return { ok: false, error: formatPushError(err.message, targetBranch) };
  }
}, 'POST');

const submodulePathsCache = new Map();

async function getSubmodulePaths(repoRoot) {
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

async function stageAllExcludingSubmodules(repoRoot) {
  const subPaths = await getSubmodulePaths(repoRoot);
  if (!subPaths.length) {
    await runGit(repoRoot, ['add', '-A']);
    return;
  }
  const excludes = subPaths.map((p) => `:(exclude)${p}`);
  await runGit(repoRoot, ['add', '-A', '--', '.', ...excludes]);
}

app.api('/api/stage', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const file = typeof data.file === 'string' ? data.file : '';
  const action = data.action || 'stage';
  try {
    if (action === 'stage-all') {
      await stageAllExcludingSubmodules(repoRoot);
    } else if (action === 'unstage-all') {
      await runGit(repoRoot, ['reset', 'HEAD']);
    } else if (action === 'unstage' && file) {
      await runGit(repoRoot, ['reset', 'HEAD', '--', file]);
    } else if (file) {
      await runGit(repoRoot, ['add', '--', file]);
    }
    const state = await getRepoState(repoRoot);
    return { ok: true, state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/commit', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const message = String(data.message || '').trim();
  const stageAll = Boolean(data.stageAll);
  const andPush = Boolean(data.push);

  const gitDirRes = await runGit(repoRoot, ['rev-parse', '--git-dir']).catch(() => ({ stdout: '.git' }));
  const gitDirRaw = gitDirRes.stdout.trim() || '.git';
  const gitDirAbs = isAbsolute(gitDirRaw) ? gitDirRaw : join(repoRoot, gitDirRaw);
  const isMerging = existsSync(join(gitDirAbs, 'MERGE_HEAD'));

  if (!message && !isMerging) {
    return { ok: false, error: '请输入提交说明（Commit Message）' };
  }

  try {
    if (isMerging) {
      const { stdout: unmergedOut } = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }));
      const unmergedList = unmergedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const stillConflicted = unmergedList.filter((rel) => fileHasConflictMarkers(join(repoRoot, rel)));
      if (stillConflicted.length) {
        return {
          ok: false,
          error: `仍有 ${stillConflicted.length} 个文件存在未解决的冲突标记（${stillConflicted[0]}），请先解决后再完成合并`,
        };
      }
      if (stageAll) {
        await stageAllExcludingSubmodules(repoRoot);
      } else {
        if (unmergedList.length) {
          await runGit(repoRoot, ['add', '--', ...unmergedList]);
        }
        const subPaths = await getSubmodulePaths(repoRoot);
        const excludes = subPaths.map((p) => `:(exclude)${p}`);
        await runGit(repoRoot, ['add', '-u', '--', '.', ...excludes]).catch(() => {});
      }
    } else if (stageAll) {
      await stageAllExcludingSubmodules(repoRoot);
    }
    if (!isMerging) {
      const stagedCheck = await runGit(repoRoot, ['diff', '--cached', '--name-only']);
      if (!stagedCheck.stdout.trim()) {
        return { ok: false, error: '暂存区为空，请先暂存文件或勾选「全部暂存」' };
      }
    }
    const commitArgs = message ? ['commit', '-m', message] : ['commit', '--no-edit'];
    await runGit(repoRoot, commitArgs, 60000);

    let msg = isMerging ? '合并提交成功' : '提交成功';
    let extraResult = {};
    if (andPush) {
      const curState = await getRepoState(repoRoot);
      if (curState.detached) {
        const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
        if (conflictMeta?.targetEnv) {
          const targetEnv = conflictMeta.targetEnv;
          try {
            const pushRes = await pushConflictWorktreeWithMrFallback(repoRoot, targetEnv);
            if (pushRes.usedMrFallback && !pushRes.mrMerged) {
              msg = `${targetEnv} 为受保护分支，已完成提交并推送至临时分支 ${pushRes.tempBranch}，请点击上方按钮在 GitLab 完成 MR（目标分支 ${targetEnv}）`;
              extraResult = {
                usedMrFallback: true,
                mrCreated: Boolean(pushRes.mrCreated),
                mrMerged: false,
                mrUrl: pushRes.mrUrl || '',
                mrError: pushRes.mrError || '',
                tempBranch: pushRes.tempBranch,
                targetEnv,
              };
            } else {
              const cleaned = await cleanupConflictWorktreeAfterMerge(repoRoot, {
                tempBranch: pushRes.tempBranch || '',
                deleteRemoteTemp: true,
              });
              msg = pushRes.usedMrFallback
                ? `${targetEnv} 为受保护分支，已完成提交并通过临时分支 ${pushRes.tempBranch} 自动建 MR 合入 ${targetEnv}${cleaned ? '并销毁工作树及临时分支' : ''}`
                : `${isMerging ? '合并提交' : '提交'}成功并推送到 origin/${targetEnv}${cleaned ? '（已销毁临时解冲突工作树及分支）' : ''}`;
              extraResult = {
                usedMrFallback: Boolean(pushRes.usedMrFallback),
                mrCreated: Boolean(pushRes.mrCreated),
                mrMerged: Boolean(pushRes.mrMerged),
                mrUrl: pushRes.mrUrl || '',
                tempBranch: pushRes.tempBranch || '',
                targetEnv,
                ...(cleaned ? {
                  switchedTo: cleaned.switchedTo,
                  mainRepoRoot: cleaned.mainRepoRoot,
                  deletedConversationIds: cleaned.deletedConversationIds,
                  _cleanedState: cleaned.state,
                } : {}),
              };
            }
          } catch (pushErr) {
            const state = await getRepoState(repoRoot).catch(() => null);
            return {
              ok: false,
              error: `${isMerging ? '合并提交' : '提交'}已完成，但推送失败：${formatPushError(pushErr.message, targetEnv)}`,
              state,
            };
          }
        } else {
          const state = await getRepoState(repoRoot).catch(() => null);
          return {
            ok: false,
            error: `${isMerging ? '合并提交' : '提交'}已完成，但当前处于 detached HEAD，无法直接推送，请先新建或切换到分支`,
            state,
          };
        }
      } else {
        const { needsPublish, args } = resolvePushArgs(curState);
        await runGit(repoRoot, args, 60000);
        msg = needsPublish
          ? `已提交并发布分支到远端 (origin/${curState.currentBranch})`
          : `已提交并推送到远端 (${curState.currentBranch})`;
      }
    }
    const finalState = extraResult._cleanedState || await getRepoState(repoRoot);
    delete extraResult._cleanedState;
    return { ok: true, message: msg, ...extraResult, state: finalState };
  } catch (err) {
    const state = await getRepoState(repoRoot).catch(() => null);
    return { ok: false, error: formatPushError(err.message), state };
  }
}, 'POST');

app.api('/api/stash', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const action = data.action || 'push';
  const ref = String(data.ref || '').trim();
  const message = String(data.message || '').trim();

  try {
    if (action === 'push') {
      const args = ['stash', 'push', '-u'];
      if (message) args.push('-m', message);
      const { stdout } = await runGit(repoRoot, args);
      const state = await getRepoState(repoRoot);
      const tip = stdout.includes('No local changes') ? '当前工作区无改动可贮藏' : '已一键 Stash 贮藏当前改动';
      return { ok: true, message: tip, state };
    }
    if (!ref || !/^stash@\{\d+\}$/.test(ref)) {
      return { ok: false, error: '无效的 Stash 标识' };
    }
    if (action === 'pop') {
      await runGit(repoRoot, ['stash', 'pop', ref]);
      const state = await getRepoState(repoRoot);
      return { ok: true, message: `已弹出并恢复 ${ref}`, state };
    }
    if (action === 'apply') {
      await runGit(repoRoot, ['stash', 'apply', ref]);
      const state = await getRepoState(repoRoot);
      return { ok: true, message: `已应用 ${ref}（保留记录）`, state };
    }
    if (action === 'drop') {
      await runGit(repoRoot, ['stash', 'drop', ref]);
      const state = await getRepoState(repoRoot);
      return { ok: true, message: `已删除 ${ref}`, state };
    }
    return { ok: false, error: `未知操作：${action}` };
  } catch (err) {
    const state = await getRepoState(repoRoot).catch(() => null);
    return { ok: false, error: err.message, state };
  }
}, 'POST');

app.api('/api/merge', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const action = data.action || 'merge';
  const branch = String(data.branch || '').trim();
  const fetchFirst = Boolean(data.fetchFirst);
  const autoPush = data.autoPush !== undefined ? Boolean(data.autoPush) : fetchFirst;

  try {
    if (action === 'abort') {
      await runGit(repoRoot, ['merge', '--abort']);
      const state = await getRepoState(repoRoot);
      return { ok: true, message: '已中止合并并恢复工作区', state };
    }
    if (!branch) return { ok: false, error: '未指定要合并的分支' };

    const curBefore = (await runGit(repoRoot, ['branch', '--show-current']).catch(() => ({ stdout: '' }))).stdout.trim();
    let localNote = '';
    if (fetchFirst) {
      await fetchRemoteBranch(repoRoot, branch);
      const localBranch = String(data.localBranch || '').trim();
      if (localBranch && localBranch !== curBefore) {
        const ff = await fastForwardLocalBranch(repoRoot, branch, localBranch);
        localNote = ff
          ? `；本地 ${localBranch} 已同步至 ${branch}`
          : `；本地 ${localBranch} 有未推送提交，未同步`;
      }
    }

    const pullPrefix = fetchFirst ? `已拉取 ${branch}，` : '';
    let mergeRes;
    try {
      mergeRes = await runGit(repoRoot, ['merge', '--no-edit', branch], 60000);
    } catch (mergeErr) {
      const midState = await getRepoState(repoRoot).catch(() => null);
      const curName = midState?.currentBranch || curBefore || '当前分支';
      if (midState?.isMerging) {
        return { ok: false, error: `${pullPrefix}合并 ${branch} 到 ${curName} 存在冲突，请解决后提交${localNote}`, state: midState };
      }
      return { ok: false, error: String(mergeErr?.message || `合并 ${branch} 失败`) + localNote, state: midState };
    }
    let state = await getRepoState(repoRoot);
    const cur = state.currentBranch || curBefore || '当前分支';
    const noChange = /Already up-to-date|Already up to date/i.test(mergeRes.stdout || '');
    let isMergeCommit = false;
    if (!noChange && !state.isMerging) {
      isMergeCommit = await runGit(repoRoot, ['rev-parse', '--verify', '-q', 'HEAD^2']).then(() => true).catch(() => false);
    }
    const mergeDesc = isMergeCommit ? '合并' : '快进合并';
    let head;
    if (noChange) {
      head = fetchFirst ? `已拉取 ${branch}，${cur} 已是最新` : `${cur} 已是最新（${branch} 无新增提交）`;
    } else {
      head = fetchFirst ? `已拉取 ${branch}，${mergeDesc}到 ${cur}` : `已${mergeDesc} ${branch} 到 ${cur}`;
    }

    if (autoPush && !state.isMerging && !state.detached) {
      const { needsPublish, args } = resolvePushArgs(state);
      if (needsPublish || state.ahead > 0) {
        try {
          await runGit(repoRoot, args, 60000);
          state = await getRepoState(repoRoot);
          const pushedMsg = needsPublish ? `，并发布新远端分支 origin/${cur}` : `，已推送 origin/${cur}`;
          return { ok: true, message: head + pushedMsg + localNote, state };
        } catch (pushErr) {
          return { ok: false, error: `${head}，但自动推送失败：${pushErr.message}${localNote}`, state };
        }
      }
    }

    const skipPush = autoPush && !noChange && !state.isMerging && !state.detached && state.ahead === 0;
    return { ok: true, message: head + (skipPush ? '；与上游一致，未推送' : '') + localNote, state };
  } catch (err) {
    const state = await getRepoState(repoRoot).catch(() => null);
    return { ok: false, error: err.message, state };
  }
}, 'POST');

function stripAnsi(s) {
  return String(s || '').replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

const mrJobs = new Map();
let nextMrJobId = 1;

function spawnMrJob({ repoRoot, scriptPath, pkg, sourceBranch, targets, autoMerge, toMaster, jenkins, title }) {
  const args = [
    scriptPath,
    '--pkg', pkg,
    '--targets', targets.join(','),
    autoMerge !== false ? '--auto-merge' : '--no-merge',
    toMaster ? '--to-master' : '--no-master',
  ];
  if (sourceBranch) args.push('--source', sourceBranch);
  if (!jenkins) args.push('--no-jenkins');
  if (title) args.push('--title', title);

  const jobId = `mr_${Date.now()}_${nextMrJobId++}`;
  const job = {
    id: jobId,
    repoRoot,
    scriptPath,
    running: true,
    code: null,
    output: '',
    waitingConflictChoice: false,
    waitingJenkinsChoice: false,
    jenkinsChoices: [],
    pendingPrompt: '',
    promptTimer: null,
    child: null,
    timer: null,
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
  const clearPromptState = () => {
    clearTimeout(job.promptTimer);
    job.promptTimer = null;
    job.pendingPrompt = '';
    job.waitingConflictChoice = false;
    job.waitingJenkinsChoice = false;
    job.jenkinsChoices = [];
  };
  const append = (chunk) => {
    const clean = stripAnsi(chunk.toString('utf-8')).replace(/\r/g, '');
    job.output += clean;
    if (job.output.length > 200000) {
      job.output = job.output.slice(-180000);
    }
    clearPromptState();
    const tail = job.output.slice(-300);
    const lastNewline = job.output.lastIndexOf('\n');
    const lastLine = (lastNewline >= 0 ? job.output.slice(lastNewline + 1) : job.output).trim();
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
    clearPromptState();
    clearTimeout(job.timer);
  });
  child.on('close', (code) => {
    job.running = false;
    job.code = code ?? 0;
    clearPromptState();
    clearTimeout(job.timer);
  });

  job.timer = setTimeout(() => {
    if (!job.running) return;
    job.output += '\n[超时] 脚本运行超过 180 秒已终止\n';
    killChildTree(child);
    job.running = false;
    job.code = -1;
  }, 180000);

  mrJobs.set(jobId, job);
  // Keep at most last 10 jobs in memory
  if (mrJobs.size > 10) {
    const firstKey = mrJobs.keys().next().value;
    mrJobs.delete(firstKey);
  }
  return job;
}

app.api('/api/create-mr/start', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const scriptPath = findMrScriptPath(repoRoot);
    if (!scriptPath) {
      return { ok: false, error: '当前仓库未找到 MR 批量脚本' };
    }
    const curState = await getRepoState(repoRoot);
    const pkg = ['root', 'mods', 'all'].includes(data.pkg) ? data.pkg : 'root';
    const modsTarget = String(curState.modsName || '').trim();
    const subs = Array.isArray(curState.submodules) ? curState.submodules : [];
    const modsSub = (modsTarget && subs.find((s) => s.name === modsTarget || s.relPath === modsTarget)) || subs[0] || null;

    if (pkg !== 'root' && modsSub && curState.mainRepoRoot) {
      await repairSubmoduleOrigin(curState.mainRepoRoot, repoRoot, modsSub.relPath || modsSub.name).catch(() => {});
    }

    let sourceBranch = '';
    if (pkg === 'root') {
      if (curState.detached || !curState.currentBranch) {
        return { ok: false, error: '当前处于 detached HEAD，无法创建 MR' };
      }
      sourceBranch = curState.currentBranch;
    } else if (pkg === 'mods') {
      if (!modsSub || modsSub.detached || !modsSub.currentBranch) {
        return { ok: false, error: '子包当前处于 detached HEAD 或未就绪，无法创建 MR' };
      }
      sourceBranch = modsSub.currentBranch;
    } else {
      if (curState.detached || !curState.currentBranch) {
        return { ok: false, error: '主仓库处于 detached HEAD，无法创建 MR' };
      }
      if (modsSub && (modsSub.detached || !modsSub.currentBranch)) {
        return { ok: false, error: '子包处于 detached HEAD，无法创建 MR' };
      }
      sourceBranch = modsSub && modsSub.currentBranch === curState.currentBranch ? curState.currentBranch : '';
    }

    const targets = Array.isArray(data.targets)
      ? data.targets.map((t) => String(t).trim()).filter(Boolean)
      : [];
    if (!targets.length) {
      return { ok: false, error: '请至少选择一个目标分支（如 uat / test）' };
    }

    const job = spawnMrJob({
      repoRoot,
      scriptPath,
      pkg,
      sourceBranch,
      targets,
      autoMerge: data.autoMerge !== false,
      toMaster: Boolean(data.toMaster),
      jenkins: Boolean(data.jenkins),
      title: String(data.title || '').trim(),
    });
    return { ok: true, jobId: job.id };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/create-mr/status', async (data) => {
  const job = mrJobs.get(String(data.jobId || ''));
  if (!job) return { ok: false, error: '未找到 MR 执行任务' };
  const rawUrls = [...new Set((job.output.match(/https?:\/\/[^\s"'<>）)]+/g) || []))];
  const urlMatches = rawUrls.filter((u) => !/\.git(?:$|[?#])/i.test(u) && !/\/merge_requests\/new(?:$|[?#])/i.test(u));
  const state = job.running ? null : await getRepoState(job.repoRoot).catch(() => null);
  return {
    ok: true,
    running: job.running,
    code: job.code,
    output: job.output,
    urls: urlMatches,
    waitingConflictChoice: job.waitingConflictChoice,
    waitingJenkinsChoice: job.waitingJenkinsChoice,
    jenkinsChoices: job.jenkinsChoices,
    pendingPrompt: job.pendingPrompt,
    state,
  };
}, 'GET');

app.api('/api/create-mr/input', async (data) => {
  const job = mrJobs.get(String(data.jobId || ''));
  if (!job || !job.running || !job.child?.stdin?.writable) {
    return { ok: false, error: '当前任务未处于等待输入状态' };
  }
  const input = String(data.input ?? '');
  clearTimeout(job.promptTimer);
  job.promptTimer = null;
  job.pendingPrompt = '';
  job.waitingConflictChoice = false;
  job.waitingJenkinsChoice = false;
  job.jenkinsChoices = [];
  job.output += `${input || '(回车跳过)'}\n`;
  job.child.stdin.write(`${input}\n`);
  return { ok: true };
}, 'POST');

app.api('/api/create-mr/cancel', async (data) => {
  const job = mrJobs.get(String(data.jobId || ''));
  if (!job) return { ok: false, error: '未找到 MR 执行任务' };
  if (job.running && job.child) {
    try { job.child.kill('SIGTERM'); } catch {}
    job.output += '\n[已手动中止 MR 脚本]\n';
    job.running = false;
    job.code = -1;
    clearTimeout(job.promptTimer);
    job.pendingPrompt = '';
    job.waitingConflictChoice = false;
    job.waitingJenkinsChoice = false;
    job.jenkinsChoices = [];
    clearTimeout(job.timer);
  }
  return { ok: true };
}, 'POST');

async function stopJenkinsBuild({ repoRoot, scriptPath, env, queueId, buildNumber }) {
  const cleanEnv = String(env || '').trim();
  if (!cleanEnv) return { ok: false, error: '未指定环境名称' };

  const scriptRoot = scriptPath ? resolve(dirname(scriptPath), '..') : '';
  const mainRepoRoot = repoRoot ? inferMainRepoFromWorktreePath(repoRoot) : '';
  const cfgCandidates = [...new Set([
    scriptRoot ? join(scriptRoot, '.jenkins.local.json') : '',
    repoRoot ? join(repoRoot, '.jenkins.local.json') : '',
    mainRepoRoot ? join(mainRepoRoot, '.jenkins.local.json') : '',
  ].filter(Boolean))];

  let cfg = null;
  for (const p of cfgCandidates) {
    if (!existsSync(p)) continue;
    try {
      // 兼容 Windows PowerShell / 记事本保存的 UTF-8 BOM 文件
      const raw = readFileSync(p, 'utf-8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.token || parsed.apiToken)) {
        cfg = parsed;
        break;
      }
    } catch {}
  }
  if (!cfg) {
    return { ok: false, error: '未找到本地 Jenkins 凭据 (.jenkins.local.json)' };
  }

  let scriptContent = '';
  if (scriptPath && existsSync(scriptPath)) {
    try { scriptContent = readFileSync(scriptPath, 'utf-8').replace(/^\uFEFF/, ''); } catch {}
  }

  let host = String(cfg.host || '').trim().replace(/\/+$/, '');
  if (!host && scriptContent) {
    const hm = scriptContent.match(/JENKINS_DEFAULT_HOST\s*=\s*['"]([^'"]+)['"]/);
    if (hm) host = hm[1].trim().replace(/\/+$/, '');
  }
  if (!host) {
    return { ok: false, error: '未配置 Jenkins 服务地址 (host)' };
  }

  const username = String(cfg.username || '').replace(/[\r\n]+/g, '').trim();
  const token = String(cfg.token || cfg.apiToken || '').replace(/[\r\n]+/g, '').trim();
  if (!username || !token) {
    return { ok: false, error: 'Jenkins 凭据缺少 username 或 token' };
  }

  const escEnv = cleanEnv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let jobName = '';
  let viewName = '';
  const customJob = cfg.jobMap?.[cleanEnv];
  if (customJob) {
    const jm = String(customJob).match(/\/job\/([^/]+)/);
    jobName = jm ? jm[1] : String(customJob).replace(/^\/+|\/+$/g, '');
  }
  if (scriptContent) {
    const specMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bname\\s*:\\s*['"]([^'"]+)['"]`));
    if (!jobName && specMatch) jobName = specMatch[1].trim();
    const viewMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bview\\s*:\\s*['"]([^'"]+)['"]`));
    if (viewMatch) viewName = viewMatch[1].trim();
  }

  const authHeader = `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`;
  const baseHeaders = { Authorization: authHeader };
  try {
    const crumbRes = await fetch(`${host}/crumbIssuer/api/json`, {
      method: 'GET',
      headers: { Authorization: authHeader },
      signal: AbortSignal.timeout(6000),
    });
    if (crumbRes.ok) {
      const crumbData = await crumbRes.json().catch(() => null);
      if (crumbData?.crumbRequestField && crumbData?.crumb) {
        baseHeaders[crumbData.crumbRequestField] = crumbData.crumb;
      }
    }
  } catch {}

  const postStopBuild = async (num) => {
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
      } catch (e) {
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
      const infoRes = await fetch(`${host}/queue/item/${encodeURIComponent(qId)}/api/json`, {
        method: 'GET',
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(6000),
      });
      if (infoRes.ok) {
        const info = await infoRes.json().catch(() => null);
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
    } catch (e) {
      return { ok: false, error: `取消队列 #${qId} 失败：${e?.message || '网络异常'}` };
    }
  }

  return { ok: false, error: `尚未获取到 [${cleanEnv}] 的队列号或构建编号，请稍后再试` };
}

app.api('/api/create-mr/stop-jenkins', async (data) => {
  const job = mrJobs.get(String(data.jobId || ''));
  if (!job) return { ok: false, error: '未找到 MR 执行任务' };
  const env = String(data.env || '').trim();
  const res = await stopJenkinsBuild({
    repoRoot: job.repoRoot,
    scriptPath: job.scriptPath,
    env,
    queueId: String(data.queueId || '').trim(),
    buildNumber: String(data.buildNumber || '').trim(),
  });
  if (res.ok) {
    job.output += `\n🛑 已请求终止 [${env}] Jenkins 构建${res.target ? ` (${res.target})` : ''}\n`;
  }
  return res;
}, 'POST');

app.api('/api/mr/close-conflicts', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const urls = Array.isArray(data.urls) ? data.urls : [];
    if (!urls.length) {
      return { ok: false, error: '未提供需要关闭的 MR 链接' };
    }
    const res = await closeGitLabMrsByUrls(repoRoot, urls);
    if (!res.closed.length && res.failed.length) {
      return { ok: false, error: res.failed[0].error || '关闭 MR 失败', ...res };
    }
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/commit-detail', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const hash = String(data.hash || '').trim();
    const file = String(data.file || '').trim();
    if (!/^[0-9a-f]{4,40}$/i.test(hash)) {
      return { ok: false, error: '无效的提交哈希' };
    }

    if (file) {
      const { stdout } = await runGit(repoRoot, ['show', '--format=', hash, '--', file]);
      const diff = stdout.length > 150000 ? stdout.slice(0, 150000) + '\n... (diff 过长已截断)' : stdout;
      return { ok: true, diff: diff || '（无文本差异）' };
    }

    const [metaRes, filesRes] = await Promise.all([
      runGit(repoRoot, ['show', '-s', '--format=%H\t%an\t%ai\t%B', hash]),
      runGit(repoRoot, ['show', '--name-status', '--format=', hash]),
    ]);
    const parts = metaRes.stdout.split('\t');
    const fullHash = (parts[0] || hash).trim();
    const author = (parts[1] || '').trim();
    const date = (parts[2] || '').trim().slice(0, 19);
    const body = parts.slice(3).join('\t').trim();

    const files = filesRes.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const cols = line.split('\t');
        const status = (cols[0] || 'M').trim()[0];
        const filePath = (cols[2] || cols[1] || '').trim();
        return { status, file: filePath, name: basename(filePath), dir: dirname(filePath) === '.' ? '' : dirname(filePath) };
      })
      .filter((f) => f.file);

    return { ok: true, hash: fullHash, author, date, body, files: files.slice(0, 80) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/reset-last', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    // Capture last commit message before soft-resetting so user can re-edit it
    const { stdout: lastMsg } = await runGit(repoRoot, ['log', '-1', '--format=%B']).catch(() => ({ stdout: '' }));
    await runGit(repoRoot, ['reset', '--soft', 'HEAD~1']);
    const state = await getRepoState(repoRoot);
    return {
      ok: true,
      message: '已撤回上次提交（改动已保留在暂存区）',
      lastMessage: lastMsg.trim(),
      state,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/conflicts', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const { stdout } = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }));
    const rawFiles = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const files = rawFiles.filter((rel) => fileHasConflictMarkers(join(repoRoot, rel)));

    const gitDirRes = await runGit(repoRoot, ['rev-parse', '--git-dir']).catch(() => ({ stdout: '.git' }));
    const gitDirRaw = gitDirRes.stdout.trim() || '.git';
    const gitDirAbs = isAbsolute(gitDirRaw) ? gitDirRaw : join(repoRoot, gitDirRaw);
    let mergeSummary = '';
    const mergeMsgPath = join(gitDirAbs, 'MERGE_MSG');
    if (existsSync(mergeMsgPath)) {
      mergeSummary = readFileSync(mergeMsgPath, 'utf-8').split('\n')[0].trim();
    }

    const details = files.slice(0, 50).map((relPath) => {
      const absPath = join(repoRoot, relPath);
      const hunks = [];
      let truncated = false;
      if (existsSync(absPath)) {
        try {
          const text = readFileSync(absPath, 'utf-8');
          const lines = text.split('\n');
          let i = 0;
          while (i < lines.length) {
            if (lines[i].startsWith('<<<<<<<')) {
              const startLine = i + 1;
              const oursLabel = lines[i].slice(7).trim() || 'HEAD';
              const ours = [];
              const theirs = [];
              let theirsLabel = '';
              let mode = 'ours';
              i++;
              while (i < lines.length && !lines[i].startsWith('>>>>>>>')) {
                if (lines[i].startsWith('=======')) {
                  mode = 'theirs';
                } else if (mode === 'ours') {
                  ours.push(lines[i]);
                } else {
                  theirs.push(lines[i]);
                }
                i++;
              }
              if (i < lines.length && lines[i].startsWith('>>>>>>>')) {
                theirsLabel = lines[i].slice(7).trim() || 'incoming';
              }
              if (hunks.length < 15) {
                hunks.push({
                  startLine,
                  endLine: i + 1,
                  oursLabel,
                  theirsLabel,
                  ours: ours.slice(0, 40).join('\n'),
                  theirs: theirs.slice(0, 40).join('\n'),
                  oursMore: Math.max(0, ours.length - 40),
                  theirsMore: Math.max(0, theirs.length - 40),
                });
              } else {
                truncated = true;
              }
            }
            i++;
          }
        } catch {}
      }
      return { file: relPath, hunks, hunkCount: hunks.length, truncated };
    });

    return { ok: true, repoRoot, mergeSummary, files: details };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'GET');

app.api('/api/resolve-conflict', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const file = String(data.file || '').trim();
  const side = data.side === 'theirs' ? 'theirs' : data.side === 'ours' ? 'ours' : '';
  if (!file || !side) {
    return { ok: false, error: '参数无效，需指定冲突文件与解决版本（ours / theirs）' };
  }
  try {
    await runGit(repoRoot, ['checkout', `--${side}`, '--', file]);
    await runGit(repoRoot, ['add', '--', file]);
    const state = await getRepoState(repoRoot);
    const label = side === 'ours' ? '“我的”版本' : '“他们的”版本';
    return { ok: true, message: `已使用${label}解决冲突：${file}`, state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/worktree/create', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const worktrees = await getWorktreesBasic(repoRoot);
    const mainRepoRoot = worktrees[0]?.path || repoRoot;
    const mode = ['new-branch', 'existing', 'detach'].includes(data.mode) ? data.mode : 'new-branch';
    const base = String(data.base || '').trim();
    const newBranch = String(data.newBranch || '').trim();
    const customDir = String(data.dirName || '').trim();
    const fetchFirst = data.fetchFirst !== false;
    const linkDeps = data.linkDeps !== false;
    const carryChanges = Boolean(data.carryChanges);

    if (mode === 'new-branch') {
      if (!newBranch) return { ok: false, error: '请输入新分支名称' };
      try {
        await runGit(repoRoot, ['check-ref-format', '--branch', newBranch]);
      } catch {
        return { ok: false, error: `分支名不合法：${newBranch}` };
      }
      const existsLocal = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${newBranch}`])
        .then(() => true)
        .catch(() => false);
      if (existsLocal) {
        return { ok: false, error: `本地分支 ${newBranch} 已存在，请换个名称或切换到「检出已有分支」模式` };
      }
    } else if (mode === 'existing' && !base) {
      return { ok: false, error: '请选择要检出的分支' };
    }

    const slugSource = customDir || (mode === 'new-branch' ? newBranch : (base || 'detach'));
    const wtPath = resolveAutoWorktreePath(mainRepoRoot, slugSource);
    const wtParentDir = dirname(wtPath);
    mkdirSync(wtParentDir, { recursive: true });

    // macOS/Linux 提前并行启动 CoW 零拷贝克隆；Windows NTFS 硬链并发 I/O 会严重拖慢 git checkout/submodule，延后到 git 操作完成后再启动
    const mainModules = join(mainRepoRoot, 'node_modules');
    const targetWtModules = join(wtPath, 'node_modules');
    let parallelCloneJob = null;
    if (linkDeps && process.platform !== 'win32' && existsSync(mainModules)) {
      parallelCloneJob = {
        cancelled: false,
        promise: stageCloneNodeModules(mainModules, wtParentDir, targetWtModules),
      };
    }
    const abortParallelClone = () => {
      if (!parallelCloneJob) return;
      parallelCloneJob.cancelled = true;
      parallelCloneJob.promise
        .then((r) => { if (r?.tmpDst) evictDirInBackground(r.tmpDst, wtParentDir); })
        .catch(() => {});
      parallelCloneJob = null;
    };

    if (fetchFirst && base) {
      const isRemoteBase = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/${base}`])
        .then(() => true)
        .catch(() => false);
      if (isRemoteBase) {
        try {
          await fetchRemoteBranch(repoRoot, base);
        } catch (fetchErr) {
          abortParallelClone();
          return { ok: false, error: `拉取最新 ${base} 失败：${fetchErr.message}` };
        }
      }
    }

    let args = [];
    let label = '';
    let autoDetachedTip = '';
    if (mode === 'new-branch') {
      args = ['worktree', 'add', '--no-track', '-b', newBranch, wtPath];
      if (base) args.push(base);
      label = newBranch;
    } else if (mode === 'detach') {
      args = ['worktree', 'add', '--detach', wtPath, base || 'HEAD'];
      label = `detached @ ${base || 'HEAD'}`;
    } else {
      const isRemote = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/${base}`])
        .then(() => true)
        .catch(() => false);
      if (isRemote) {
        const slashIdx = base.indexOf('/');
        const localName = slashIdx > -1 ? base.slice(slashIdx + 1) : base;
        if (PROTECTED_REMOTE_BRANCHES.has(localName)) {
          // 环境/受保护远程分支直接用 --detach 检出最新远端，防止本地陈旧环境分支污染
          args = ['worktree', 'add', '--detach', wtPath, base];
          label = `detached @ ${base}`;
          autoDetachedTip = '（受保护分支已自动游离检出最新远端）';
        } else {
          const existsLocal = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${localName}`])
            .then(() => true)
            .catch(() => false);
          if (existsLocal) {
            const occupied = worktrees.find((w) => w.branch === localName);
            if (occupied) {
              abortParallelClone();
              return { ok: false, error: `分支 ${localName} 已在工作树「${occupied.name}」中检出，请直接切入或使用游离/新建分支模式` };
            }
            // 尝试将本地同名分支快进至最新远端
            await fastForwardLocalBranch(mainRepoRoot, base, localName).catch(() => false);
            args = ['worktree', 'add', wtPath, localName];
          } else {
            args = ['worktree', 'add', '-b', localName, '--track', wtPath, base];
          }
          label = localName;
        }
      } else {
        const occupied = worktrees.find((w) => w.branch === base);
        if (occupied) {
          abortParallelClone();
          return { ok: false, error: `分支 ${base} 已在工作树「${occupied.name}」中检出，请直接切入或使用游离/新建分支模式` };
        }
        args = ['worktree', 'add', wtPath, base];
        label = base;
      }
    }

    let stashedCarry = false;
    if (carryChanges) {
      const curSt = await runGit(repoRoot, ['status', '--porcelain=v1']).catch(() => ({ stdout: '' }));
      if (curSt.stdout.trim()) {
        const stashRes = await runGit(repoRoot, ['stash', 'push', '-u', '-m', `git-branches: carry to ${basename(wtPath)}`]);
        stashedCarry = !String(stashRes.stdout || '').includes('No local changes');
      }
    }

    try {
      await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', ...args], 60000);
    } catch (createErr) {
      abortParallelClone();
      if (stashedCarry) {
        await runGit(repoRoot, ['stash', 'pop']).catch(() => {});
      }
      throw createErr;
    }

    await initWorktreeSubmodules(mainRepoRoot, wtPath).catch(() => {});

    let depsRes = { count: 0, mode: '', cloningInBackground: false };
    if (linkDeps) {
      const modsName = detectMrModsName(mainRepoRoot, []);
      ensureExcludeNodeModules(mainRepoRoot, modsName);
      const wtModules = join(wtPath, 'node_modules');
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';

      const applyStagedRoot = async (staged) => {
        if (!staged || parallelCloneJob?.cancelled || !existsSync(wtPath)) {
          if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
          return { ok: false, mode: '' };
        }
        if (staged.ok && staged.tmpDst && !pathEntryExists(wtModules)) {
          try {
            await renameWithRetry(staged.tmpDst, wtModules);
            return { ok: true, mode: staged.mode };
          } catch {
            evictDirInBackground(staged.tmpDst, wtParentDir);
          }
        }
        if (!pathEntryExists(wtModules) && existsSync(mainModules)) {
          try {
            symlinkSync(mainModules, wtModules, linkType);
            return { ok: true, mode: 'symlink' };
          } catch {}
        }
        return { ok: false, mode: '' };
      };

      if (process.platform === 'win32') {
        // Windows 融合优化：1ms Junction 秒建共享依赖（零磁盘 I/O 与 Defender 扫盘），配合终端自动注入 Webpack 5 快照与缓存隔离补丁
        const winRes = await linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { preferSymlink: true });
        depsRes.count = winRes.count;
        depsRes.mode = winRes.mode;
      } else {
        if (!parallelCloneJob && existsSync(mainModules)) {
          parallelCloneJob = {
            cancelled: false,
            promise: stageCloneNodeModules(mainModules, wtParentDir, targetWtModules),
          };
        }
        if (parallelCloneJob) {
          const raceRes = await Promise.race([
            parallelCloneJob.promise.then((staged) => ({ done: true, staged })),
            new Promise((r) => setTimeout(() => r({ done: false }), 1500)),
          ]);
          if (raceRes.done) {
            const applied = await applyStagedRoot(raceRes.staged);
            if (applied.ok) {
              depsRes.count += 1;
              depsRes.mode = applied.mode;
            }
          } else {
            const jobRef = parallelCloneJob;
            const key = wtPathKey(wtPath);
            activeDepsClones.set(key, jobRef);
            depsRes.cloningInBackground = true;
            jobRef.promise
              .then(async (staged) => {
                await applyStagedRoot(staged);
                if (modsName && !jobRef.cancelled && existsSync(join(mainRepoRoot, modsName, 'node_modules'))) {
                  await cloneSingleNodeModules(join(mainRepoRoot, modsName, 'node_modules'), join(wtPath, modsName, 'node_modules'));
                }
              })
              .catch(() => {})
              .finally(() => {
                if (activeDepsClones.get(key) === jobRef) activeDepsClones.delete(key);
              });
          }
        }
        if (!depsRes.cloningInBackground && modsName && existsSync(join(mainRepoRoot, modsName, 'node_modules')) && existsSync(join(wtPath, modsName))) {
          const subRes = await cloneSingleNodeModules(join(mainRepoRoot, modsName, 'node_modules'), join(wtPath, modsName, 'node_modules'));
          if (subRes.ok) {
            depsRes.count += 1;
            if (!depsRes.mode) depsRes.mode = subRes.mode;
          }
        }
      }
    }
    syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath);

    let carryTip = '';
    if (stashedCarry) {
      try {
        await runGit(wtPath, ['stash', 'pop']);
        carryTip = '，已带入原工作区未提交改动';
      } catch {
        carryTip = '（改动在 Stash 中恢复有冲突，请在新工作树检查）';
      }
    }

    const createdBranch = (mode !== 'detach' && !autoDetachedTip && label && !label.startsWith('detached @')) ? label : '';
    let ztBoundTip = '';
    if (createdBranch && data.zentaoItem && typeof data.zentaoItem === 'object') {
      const boundItem = await saveBranchZentaoBinding({
        mainRepoRoot,
        branch: createdBranch,
        worktreePath: wtPath,
        item: data.zentaoItem,
      }).catch(() => null);
      if (boundItem) {
        ztBoundTip = `，已绑定 ${boundItem.displayId || `#${boundItem.id}`}`;
      }
    }

    let sessionInfo = null;
    const triggerTaskPlan = Boolean(data.triggerTaskPlan);
    if (data.openSession !== false) {
      sessionInfo = await ensureConversationForWorkspace(wtPath, label, false, {
        mainRepoName: basename(mainRepoRoot),
        isMain: false,
        isConflict: false,
        resolveInitialPrompt: (triggerTaskPlan && createdBranch)
          ? () => resolveZentaoPromptForBranch(mainRepoRoot, createdBranch, wtPath)
          : undefined,
      }).catch(() => null);
    }

    const state = await getRepoState(repoRoot, '', { reuseOtherCache: true });
    const depsTip = depsRes.cloningInBackground
      ? '（正在后台零拷贝/硬链克隆 node_modules）'
      : depsRes.count > 0
        ? (depsRes.mode === 'cow'
          ? '（已零拷贝克隆 node_modules）'
          : depsRes.mode === 'hardlink'
            ? '（已硬链克隆 node_modules）'
            : '（已软链共享 node_modules）')
        : '';
    const ztPromptTip = sessionInfo?.zentaoPrompted ? '，已触发任务计划整理…' : '';
    return {
      ok: true,
      message: `已创建工作树 ${basename(wtPath)} [${label}]${ztBoundTip}${depsTip}${autoDetachedTip}${carryTip}${ztPromptTip}`,
      worktreePath: wtPath,
      projectId: sessionInfo?.projectId || '',
      conversationId: sessionInfo?.conversationId || '',
      state,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/worktree/remove', async (data) => {
  try {
    const wtPath = String(data.worktreePath || '').trim();
    const repoRoot = await resolveRepoRoot(data.workspace || wtPath);
    const worktrees = await getWorktreesState(repoRoot);
    const mainRepoRoot = worktrees[0]?.path || repoRoot;
    const force = Boolean(data.force);
    const deleteBranch = Boolean(data.deleteBranch);
    const deleteRemote = Boolean(data.deleteRemote);
    const branch = String(data.branch || '').trim();

    if (!wtPath) return { ok: false, error: '未指定要移除的工作树路径' };
    if (samePath(wtPath, mainRepoRoot)) {
      return { ok: false, error: '不允许移除主工作区' };
    }

    const targetWtInfo = worktrees.find((w) => samePath(w.path, wtPath));
    const effectiveBranch = branch || targetWtInfo?.branch || '';

    if (deleteRemote && effectiveBranch && PROTECTED_REMOTE_BRANCHES.has(effectiveBranch)) {
      return { ok: false, error: `受保护分支 ${effectiveBranch} 不允许删除远端分支` };
    }

    // 判断待删本地分支是否已安全合入主干或当前 HEAD（避免主工作区停在旧分支时 git branch -d 误拦）
    let isMergedToMainOrHead = Boolean(targetWtInfo?.isMergedToMain);
    if ((deleteBranch || deleteRemote) && effectiveBranch && !PROTECTED_REMOTE_BRANCHES.has(effectiveBranch)) {
      if (!isMergedToMainOrHead) {
        const mainBase = await detectMainBaseRef(mainRepoRoot).catch(() => ({ ref: '' }));
        if (mainBase.ref) {
          isMergedToMainOrHead = await runGit(mainRepoRoot, ['merge-base', '--is-ancestor', effectiveBranch, mainBase.ref])
            .then(() => true)
            .catch(() => false);
        }
        if (!isMergedToMainOrHead) {
          isMergedToMainOrHead = await runGit(mainRepoRoot, ['merge-base', '--is-ancestor', effectiveBranch, 'HEAD'])
            .then(() => true)
            .catch(() => false);
        }
      }
      if (!force) {
        const unpushed = targetWtInfo?.unpushedCount || 0;
        if (unpushed > 0) {
          return {
            ok: false,
            needForce: true,
            reason: 'unpushed',
            error: `分支 ${effectiveBranch} 仍有 ${unpushed} 个未推送提交，为防止丢代码已拦截，请先推送或点击「强制移除」`,
          };
        }
        if (!isMergedToMainOrHead) {
          return {
            ok: false,
            needForce: true,
            reason: 'unmerged',
            error: `分支 ${effectiveBranch} 尚未合入主干，直接删除可能丢失提交，请确认后点击「强移+强删本地」`,
          };
        }
      }
    }

    let lockedTip = '';
    const modsName = detectMrModsName(mainRepoRoot, []);
    if (existsSync(wtPath)) {
      if (pathEntryExists(join(wtPath, 'node_modules'))) {
        ensureExcludeNodeModules(mainRepoRoot, modsName);
      }
      const subPaths = await getSubmodulePaths(mainRepoRoot);
      if (!force) {
        const wtStatus = await runGit(wtPath, ['status', '--porcelain=v1']).catch(() => ({ stdout: '' }));
        const subDirty = await Promise.all(
          subPaths.map(async (sp) => {
            const p = join(wtPath, sp);
            if (!existsSync(join(p, '.git'))) return false;
            const s = await runGit(p, ['status', '--porcelain=v1']).catch(() => ({ stdout: '' }));
            return Boolean(s.stdout.trim());
          })
        );
        if (wtStatus.stdout.trim() || subDirty.some(Boolean)) {
          return {
            ok: false,
            needForce: true,
            reason: 'dirty',
            error: 'working tree contains modified or untracked files, use --force to delete it',
          };
        }
      }
      // 仅在确认允许移除后再极速移出目录 + prune + 后台清理（避免被 dirty 拦截时误删）
      const rmRes = await removeWorktreeFast(mainRepoRoot, wtPath, modsName, subPaths, force);
      if (rmRes?.partialDirLocked) {
        lockedTip = '（目录正被终端/进程占用，关闭占用终端后可清理空目录）';
      }
    } else {
      await runGit(mainRepoRoot, ['worktree', 'prune']);
    }
    worktreeOtherCache.delete(wtPathKey(wtPath));

    let branchMsg = '';
    if ((deleteBranch || deleteRemote) && effectiveBranch && !PROTECTED_REMOTE_BRANCHES.has(effectiveBranch)) {
      const hasLocalBranch = await runGit(mainRepoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${effectiveBranch}`])
        .then(() => true)
        .catch(() => false);
      if (hasLocalBranch) {
        try {
          await runGit(mainRepoRoot, ['branch', (force || isMergedToMainOrHead) ? '-D' : '-d', effectiveBranch]);
          branchMsg = `并删除本地分支 ${effectiveBranch}`;
        } catch (bErr) {
          if (!force && /not fully merged/i.test(bErr.message || '')) {
            branchMsg = `（注意：本地分支 ${effectiveBranch} 尚未合入主干，已安全保留）`;
          } else {
            branchMsg = `（删除本地分支 ${effectiveBranch} 失败：${bErr.message || '未知错误'}）`;
          }
        }
      }
      if (deleteRemote) {
        try {
          await runGit(mainRepoRoot, ['push', 'origin', '--delete', effectiveBranch], 30000);
          branchMsg = branchMsg.includes('并删除本地分支')
            ? `并删除本地及远端分支 ${effectiveBranch}`
            : `${branchMsg}，并已删除远端分支 origin/${effectiveBranch}`;
        } catch (remoteErr) {
          if (/remote ref does not exist/i.test(remoteErr.message || '')) {
            branchMsg = `${branchMsg}（远端无同名分支）`;
          } else {
            branchMsg = `${branchMsg}（删除远端分支失败：${remoteErr.message}）`;
          }
        }
      }
    }

    const sessionCleanup = await deleteWorkspaceProjectAndConversations(wtPath, mainRepoRoot).catch((err) => {
      console.error('[git-branches] cleanup project failed:', err?.message || err);
      return {
        deletedProjectIds: [],
        deletedConversationIds: [],
      };
    });
    invalidateWorkspaceSessionCache(wtPath);

    const nextWs = samePath(wtPath, repoRoot) ? mainRepoRoot : repoRoot;
    const state = await getRepoState(nextWs, '', { reuseOtherCache: true });
    return {
      ok: true,
      message: `已移除工作树 ${basename(wtPath)}${branchMsg}${lockedTip}`,
      switchedTo: nextWs,
      mainRepoRoot,
      deletedConversationIds: sessionCleanup.deletedConversationIds,
      state,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/worktree/prune', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    await runGit(repoRoot, ['worktree', 'prune']);
    const orphanRes = await pruneOrphanWorktreeProjects().catch(() => ({ removedProjects: 0, removedConversations: 0 }));
    const state = await getRepoState(repoRoot);
    const orphanTip = orphanRes.removedProjects > 0
      ? `，并清除了 ${orphanRes.removedProjects} 个失效的残留项目`
      : '';
    return { ok: true, message: `已清理失效的工作树记录${orphanTip}`, state };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/worktree/clean-merged', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const worktrees = await getWorktreesState(repoRoot);
    const mainRepoRoot = worktrees[0]?.path || repoRoot;
    const modsName = detectMrModsName(mainRepoRoot, []);
    const subPaths = await getSubmodulePaths(mainRepoRoot);

    const candidates = worktrees.filter((w) => (
      !w.isMain
      && !w.detached
      && !w.conflictTarget
      && w.isMergedToMain
      && w.changesCount === 0
      && w.conflictsCount === 0
      && !w.isMerging
      && !(w.unpushedCount > 0)
    ));

    if (!candidates.length) {
      const state = await getRepoState(repoRoot);
      return { ok: true, message: '当前没有可安全清理的已合入工作树', cleanedCount: 0, deletedConversationIds: [], state };
    }

    let cleanedCount = 0;
    const deletedConversationIds = [];
    for (const wt of candidates) {
      if (existsSync(wt.path)) {
        // 移除前二次核验工作区及子模块干净
        const stRes = await runGit(wt.path, ['status', '--porcelain=v1']).catch(() => ({ stdout: 'dirty' }));
        if (stRes.stdout.trim()) continue;
        const subDirty = await Promise.all(
          subPaths.map(async (sp) => {
            const p = join(wt.path, sp);
            if (!existsSync(join(p, '.git'))) return false;
            const s = await runGit(p, ['status', '--porcelain=v1']).catch(() => ({ stdout: 'dirty' }));
            return Boolean(s.stdout.trim());
          })
        );
        if (subDirty.some(Boolean)) continue;

        try {
          await removeWorktreeFast(mainRepoRoot, wt.path, modsName, subPaths, true);
        } catch {
          continue;
        }
      } else {
        await runGit(mainRepoRoot, ['worktree', 'prune']).catch(() => {});
      }

      if (wt.branch && !PROTECTED_REMOTE_BRANCHES.has(wt.branch)) {
        await runGit(mainRepoRoot, ['branch', '-d', wt.branch]).catch(() => {});
      }
      const cleanup = await deleteWorkspaceProjectAndConversations(wt.path, mainRepoRoot).catch(() => ({
        deletedProjectIds: [],
        deletedConversationIds: [],
      }));
      deletedConversationIds.push(...cleanup.deletedConversationIds);
      cleanedCount += 1;
    }

    const nextWs = candidates.some((w) => samePath(w.path, repoRoot)) ? mainRepoRoot : repoRoot;
    const state = await getRepoState(nextWs);
    return {
      ok: true,
      cleanedCount,
      switchedTo: nextWs,
      mainRepoRoot,
      deletedConversationIds,
      message: cleanedCount > 0 ? `已安全清理 ${cleanedCount} 个已合入主干的工作树` : '未清理任何工作树（存在未提交改动）',
      state,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/worktree/link-deps', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const worktrees = await getWorktreesBasic(repoRoot);
    const mainRepoRoot = worktrees[0]?.path || repoRoot;
    const wtPath = String(data.worktreePath || '').trim();
    if (!wtPath || !existsSync(wtPath)) return { ok: false, error: '工作树目录不存在' };
    const modsName = detectMrModsName(mainRepoRoot, []);
    const wtKey = wtPathKey(wtPath);
    if (activeDepsClones.has(wtKey)) {
      return { ok: true, cloningInBackground: true, message: '该工作树正在后台克隆依赖，请稍候' };
    }

    const jobRef = { cancelled: false };
    const workPromise = linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { upgradeSymlink: true });
    const raceRes = await Promise.race([
      workPromise.then((depsRes) => ({ done: true, depsRes })),
      new Promise((r) => setTimeout(() => r({ done: false }), 1500)),
    ]);

    if (!raceRes.done) {
      activeDepsClones.set(wtKey, jobRef);
      workPromise
        .catch(() => {})
        .finally(() => {
          if (activeDepsClones.get(wtKey) === jobRef) activeDepsClones.delete(wtKey);
        });
      const state = await getRepoState(repoRoot);
      return {
        ok: true,
        cloningInBackground: true,
        message: '正在后台零拷贝/硬链克隆 node_modules，完成后自动更新状态',
        state,
      };
    }

    const depsRes = raceRes.depsRes;
    if (depsRes.count === 0 && depsRes.error) {
      return { ok: false, error: depsRes.error };
    }
    const state = await getRepoState(repoRoot);
    let msg = '未执行克隆（主仓库无依赖或目标已是实体目录）';
    if (depsRes.count > 0) {
      if (depsRes.mode === 'cow') {
        msg = depsRes.upgraded
          ? '已将软链升级为零拷贝克隆（0 额外空间，已清理旧缓存）'
          : '已零拷贝克隆主仓库 node_modules（0 额外空间，兼容 Webpack/Vite HMR）';
      } else if (depsRes.mode === 'hardlink') {
        msg = depsRes.upgraded
          ? '已将软链升级为硬链克隆（0 额外空间，已清理旧缓存）'
          : '已硬链克隆主仓库 node_modules（0 额外空间，兼容 Webpack/Vite HMR）';
      } else {
        msg = '已软链共享主仓库 node_modules 依赖';
      }
    }
    return {
      ok: true,
      mode: depsRes.mode,
      upgraded: depsRes.upgraded,
      message: msg,
      state,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/ides', async () => {
  return { ok: true, ides: detectInstalledIdes() };
}, 'GET');

app.api('/api/worktree/open', async (data) => {
  try {
    const wtPath = String(data.worktreePath || '').trim();
    const target = String(data.target || 'editor').trim();
    const ideId = String(data.ideId || '').trim();
    const message = await openWorktreeTarget(wtPath, target, ideId);
    return { ok: true, message };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/open-file-ide', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const line = Number(data.line) || 0;
    const ideId = String(data.ideId || '').trim();
    const res = await openFileInIde(repoRoot, file, line, ideId);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, noIde: err?.code === 'NO_IDE', error: err.message };
  }
}, 'POST');

app.api('/api/worktree/session', async (data) => {
  const startedAt = Date.now();
  try {
    const wtPath = String(data.worktreePath || data.workspace || '').trim();
    if (!wtPath || !existsSync(wtPath)) {
      return { ok: false, error: '工作树目录不存在' };
    }
    const branch = String(data.branch || '').trim();
    const forceNew = Boolean(data.forceNew);
    const bypassCache = Boolean(data.bypassCache);
    const triggerTaskPlan = Boolean(data.triggerTaskPlan);
    const hintedMain = String(data.mainRepoRoot || '').trim();
    let mainRepoRoot = hintedMain && existsSync(hintedMain) ? hintedMain : inferMainRepoFromWorktreePath(wtPath);
    if (!mainRepoRoot) {
      const worktrees = await getWorktreesBasic(wtPath).catch(() => []);
      mainRepoRoot = worktrees[0]?.path || wtPath;
    }
    const isMain = typeof data.isMain === 'boolean' ? data.isMain : samePath(wtPath, mainRepoRoot);
    const cMeta = isMain ? null : await readWorktreeConflictMeta(wtPath).catch(() => null);
    let effectiveBranch = branch;
    if (!effectiveBranch) {
      const head = await readHeadAndGitDir(wtPath).catch(() => null);
      if (head?.currentBranch && head.currentBranch !== 'HEAD') {
        effectiveBranch = head.currentBranch;
      }
    }
    const info = await ensureConversationForWorkspace(wtPath, effectiveBranch, forceNew, {
      mainRepoName: basename(mainRepoRoot),
      isMain,
      isConflict: Boolean(cMeta),
      bypassCache,
      resolveInitialPrompt: (triggerTaskPlan && !cMeta && effectiveBranch)
        ? () => resolveZentaoPromptForBranch(mainRepoRoot, effectiveBranch, wtPath)
        : undefined,
    });
    const sessionMsg = info.zentaoPrompted && info.zentaoItem
      ? `已创建新会话并触发 ${info.zentaoItem.displayId || `#${info.zentaoItem.id}`} 任务计划…`
      : (info.created ? '已为该工作树创建新会话窗口' : '已切换到该工作树的会话窗口');
    return {
      ok: true,
      ...info,
      timingMs: Date.now() - startedAt,
      message: sessionMsg,
    };
  } catch (err) {
    return { ok: false, error: err.message, timingMs: Date.now() - startedAt };
  }
}, 'POST');

app.api('/api/worktree/conflict-resolve', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const worktrees = await getWorktreesState(repoRoot);
    const mainRepoRoot = worktrees[0]?.path || repoRoot;
    const targetEnv = String(data.targetEnv || 'uat').trim();
    if (!targetEnv || !/^[a-zA-Z0-9._/-]+$/.test(targetEnv)) {
      return { ok: false, error: '无效的目标环境分支名' };
    }
    const curState = await getRepoState(repoRoot);
    const sourceBranch = String(data.sourceBranch || curState.currentBranch || '').trim();
    if (!sourceBranch || curState.detached) {
      return { ok: false, error: '当前处于 detached HEAD，无法确定要合并的源分支' };
    }
    if (sourceBranch === targetEnv) {
      return { ok: false, error: `源分支与目标环境分支相同（${targetEnv}）` };
    }

    await fetchRemoteBranch(mainRepoRoot, `origin/${targetEnv}`);

    const slug = `resolve-${sanitizeSlug(targetEnv)}-${sanitizeSlug(sourceBranch).slice(0, 24)}`;
    const wtPath = resolveAutoWorktreePath(mainRepoRoot, slug);
    const existingWt = worktrees.find((w) => samePath(w.path, wtPath));
    if (existingWt && existsSync(wtPath)) {
      const title = `解冲突 ${sourceBranch} → ${targetEnv}`;
      const sessionInfo = data.openSession !== false
        ? await ensureConversationForWorkspace(wtPath, title, false, {
            mainRepoName: basename(mainRepoRoot),
            isMain: false,
            isConflict: true,
          }).catch(() => null)
        : null;
      const state = await getRepoState(repoRoot);
      return {
        ok: true,
        reused: true,
        hasConflicts: Boolean(existingWt.conflictsCount > 0 || existingWt.isMerging),
        worktreePath: wtPath,
        projectId: sessionInfo?.projectId || '',
        conversationId: sessionInfo?.conversationId || '',
        message: `检测到已有进行中的解冲突工作树 ${basename(wtPath)}，已直接切入复用`,
        state,
      };
    }
    const wtParentDir = dirname(wtPath);
    mkdirSync(wtParentDir, { recursive: true });

    const mainModules = join(mainRepoRoot, 'node_modules');
    const targetWtModules = join(wtPath, 'node_modules');
    let parallelCloneJob = null;
    if (process.platform !== 'win32' && existsSync(mainModules)) {
      parallelCloneJob = {
        cancelled: false,
        promise: stageCloneNodeModules(mainModules, wtParentDir, targetWtModules),
      };
    }
    const abortParallelClone = () => {
      if (!parallelCloneJob) return;
      parallelCloneJob.cancelled = true;
      parallelCloneJob.promise
        .then((staged) => {
          if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
        })
        .catch(() => {});
    };

    try {
      await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', 'worktree', 'add', '--detach', wtPath, `origin/${targetEnv}`], 60000);
    } catch (addErr) {
      abortParallelClone();
      throw addErr;
    }
    await initWorktreeSubmodules(mainRepoRoot, wtPath).catch(() => {});
    const modsName = detectMrModsName(mainRepoRoot, []);
    ensureExcludeNodeModules(mainRepoRoot, modsName);
    if (process.platform === 'win32') {
      await linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { preferSymlink: true });
    } else {
      const applyStagedRoot = async (staged) => {
        if (!staged || parallelCloneJob?.cancelled || !existsSync(wtPath)) {
          if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
          return { ok: false, mode: '' };
        }
        if (staged.ok && staged.tmpDst && !pathEntryExists(targetWtModules)) {
          try {
            await renameWithRetry(staged.tmpDst, targetWtModules);
            return { ok: true, mode: staged.mode };
          } catch {
            evictDirInBackground(staged.tmpDst, wtParentDir);
          }
        }
        if (!pathEntryExists(targetWtModules) && existsSync(mainModules)) {
          try {
            symlinkSync(mainModules, targetWtModules, 'dir');
            return { ok: true, mode: 'symlink' };
          } catch {}
        }
        return { ok: false, mode: '' };
      };

      let cloningInBackground = false;
      if (parallelCloneJob) {
        const raceRes = await Promise.race([
          parallelCloneJob.promise.then((staged) => ({ done: true, staged })),
          new Promise((r) => setTimeout(() => r({ done: false }), 1500)),
        ]);
        if (raceRes.done) {
          await applyStagedRoot(raceRes.staged);
        } else {
          const jobRef = parallelCloneJob;
          const key = wtPathKey(wtPath);
          activeDepsClones.set(key, jobRef);
          cloningInBackground = true;
          jobRef.promise
            .then(async (staged) => {
              await applyStagedRoot(staged);
              if (modsName && !jobRef.cancelled && existsSync(join(mainRepoRoot, modsName, 'node_modules'))) {
                await cloneSingleNodeModules(join(mainRepoRoot, modsName, 'node_modules'), join(wtPath, modsName, 'node_modules'));
              }
            })
            .catch(() => {})
            .finally(() => {
              if (activeDepsClones.get(key) === jobRef) activeDepsClones.delete(key);
            });
        }
      }
      if (!cloningInBackground && modsName && existsSync(join(mainRepoRoot, modsName, 'node_modules')) && existsSync(join(wtPath, modsName))) {
        await cloneSingleNodeModules(join(mainRepoRoot, modsName, 'node_modules'), join(wtPath, modsName, 'node_modules'));
      }
    }
    syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath);

    await writeWorktreeConflictMeta(wtPath, {
      targetEnv,
      sourceBranch,
      sourceWorkspace: repoRoot,
      createdAt: new Date().toISOString(),
    });

    let hasConflicts = false;
    try {
      await runGit(wtPath, [...NO_HOOKS_ARGS, 'merge', '--no-edit', '-m', `Merge branch '${sourceBranch}' into ${targetEnv}`, sourceBranch], 60000);
    } catch {
      const gd = await resolveWorktreeGitDir(wtPath);
      if (gd && existsSync(join(gd, 'MERGE_HEAD'))) {
        hasConflicts = true;
        try {
          const msgPath = join(gd, 'MERGE_MSG');
          if (existsSync(msgPath)) {
            const rawMsg = readFileSync(msgPath, 'utf-8');
            const updatedMsg = rawMsg.replace(/^Merge branch .+$/m, `Merge branch '${sourceBranch}' into ${targetEnv}`);
            writeFileSync(msgPath, updatedMsg, 'utf-8');
          }
        } catch {}
      }
    }

    const title = `解冲突 ${sourceBranch} → ${targetEnv}`;
    const sessionInfo = data.openSession !== false
      ? await ensureConversationForWorkspace(wtPath, title, false, {
          mainRepoName: basename(mainRepoRoot),
          isMain: false,
          isConflict: true,
        }).catch(() => null)
      : null;

    const state = await getRepoState(repoRoot);
    return {
      ok: true,
      hasConflicts,
      worktreePath: wtPath,
      projectId: sessionInfo?.projectId || '',
      conversationId: sessionInfo?.conversationId || '',
      message: hasConflicts
        ? `已拉起解冲突工作树（检测到冲突，请在新会话点「AI 解决冲突」后推送至 ${targetEnv}）`
        : `合并 ${sourceBranch} 到最新 origin/${targetEnv} 无冲突，可直接点击「推送至 ${targetEnv} 并销毁」`,
      state,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

async function cleanupConflictWorktreeAfterMerge(wtPath, options = {}) {
  const worktrees = await getWorktreesState(wtPath);
  const mainRepoRoot = worktrees[0]?.path || inferMainRepoFromWorktreePath(wtPath);
  if (!mainRepoRoot || samePath(wtPath, mainRepoRoot)) return null;
  const meta = await readWorktreeConflictMeta(wtPath).catch(() => null);
  const sourceWs = meta?.sourceWorkspace && existsSync(meta.sourceWorkspace) ? meta.sourceWorkspace : '';
  const returnWs = (sourceWs && !samePath(sourceWs, wtPath)) ? sourceWs : mainRepoRoot;
  const wtBase = basename(wtPath);
  const wtInfo = worktrees.find((w) => samePath(w.path, wtPath));
  const candidateTempBranches = Array.from(new Set([
    String(options.tempBranch || '').trim(),
    String(wtInfo?.branch || '').trim(),
    /^resolve-/.test(wtBase) ? wtBase : '',
  ].filter((br) => br
    && !PROTECTED_REMOTE_BRANCHES.has(br)
    && br !== meta?.sourceBranch
    && br !== meta?.targetEnv)));

  const modsName = detectMrModsName(mainRepoRoot, []);
  const subPaths = await getSubmodulePaths(mainRepoRoot);
  await removeWorktreeFast(mainRepoRoot, wtPath, modsName, subPaths, true).catch(() => {});
  await runGit(mainRepoRoot, ['worktree', 'prune'], 15000).catch(() => {});

  // 清理所有关联的本地及远端临时解冲突分支（严禁触碰受保护环境/主干分支及原业务分支）
  let deletedAnyRemote = false;
  for (const tempBranch of candidateTempBranches) {
    const hasLocalTemp = await runGit(mainRepoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${tempBranch}`])
      .then(() => true)
      .catch(() => false);
    if (hasLocalTemp) {
      await runGit(mainRepoRoot, ['branch', '-D', tempBranch]).catch(() => {});
    }
    if (options.deleteRemoteTemp) {
      const remoteExists = await runGit(mainRepoRoot, ['ls-remote', '--heads', 'origin', tempBranch], 15000)
        .then((r) => Boolean(String(r?.stdout || '').trim()))
        .catch(() => true);
      if (remoteExists) {
        let delOk = await runGit(mainRepoRoot, ['push', 'origin', '--delete', tempBranch], 30000)
          .then(() => true)
          .catch(() => false);
        if (!delOk) {
          await new Promise((r) => setTimeout(r, 700));
          await runGit(mainRepoRoot, ['push', 'origin', '--delete', tempBranch], 30000).catch(() => {});
        }
      }
      await runGit(mainRepoRoot, ['update-ref', '-d', `refs/remotes/origin/${tempBranch}`]).catch(() => {});
      deletedAnyRemote = true;
    }
  }
  if (deletedAnyRemote) {
    await runGit(mainRepoRoot, ['fetch', 'origin', '--prune'], 30000).catch(() => {});
  }

  const cleanup = await deleteWorkspaceProjectAndConversations(wtPath, returnWs).catch(() => ({
    deletedProjectIds: [],
    deletedConversationIds: [],
  }));
  const state = await getRepoState(returnWs);
  return {
    switchedTo: returnWs,
    mainRepoRoot,
    deletedConversationIds: cleanup.deletedConversationIds,
    state,
  };
}

app.api('/api/worktree/conflict-finish', async (data) => {
  try {
    const wtPath = String(data.worktreePath || data.workspace || '').trim();
    if (!wtPath || !existsSync(wtPath)) {
      return { ok: false, error: '解冲突工作树目录不存在' };
    }
    const meta = await readWorktreeConflictMeta(wtPath);
    const targetEnv = String(data.targetEnv || meta?.targetEnv || '').trim();
    if (!targetEnv) {
      return { ok: false, error: '未识别到目标环境分支' };
    }

    const gd = await resolveWorktreeGitDir(wtPath);
    if (gd && existsSync(join(gd, 'MERGE_HEAD'))) {
      return { ok: false, error: '当前仍在合并中，请先解决冲突并完成合并提交后再推送' };
    }
    const stRes = await runGit(wtPath, ['status', '--porcelain=v1']).catch(() => ({ stdout: '' }));
    if (stRes.stdout.trim()) {
      return { ok: false, error: '工作树存在未提交更改，请先提交或清理后再推送' };
    }

    const pushRes = await pushConflictWorktreeWithMrFallback(wtPath, targetEnv);
    const cleaned = await cleanupConflictWorktreeAfterMerge(wtPath, {
      tempBranch: pushRes.tempBranch || '',
      deleteRemoteTemp: Boolean(!pushRes.usedMrFallback || pushRes.mrMerged),
    });
    if (cleaned) {
      return {
        ok: true,
        usedMrFallback: pushRes.usedMrFallback,
        mrCreated: Boolean(pushRes.mrCreated),
        mrMerged: Boolean(pushRes.mrMerged),
        mrUrl: pushRes.mrUrl || '',
        mrError: pushRes.mrError || '',
        tempBranch: pushRes.tempBranch || '',
        targetEnv,
        message: pushRes.usedMrFallback
          ? (pushRes.mrMerged
              ? `${targetEnv} 为受保护分支，已通过临时分支 ${pushRes.tempBranch} 自动建 MR 合入 ${targetEnv} 并销毁工作树`
              : `${targetEnv} 为受保护分支，已推送至临时分支 ${pushRes.tempBranch} 并销毁工作树，请点击上方按钮在 GitLab 完成 MR（目标分支 ${targetEnv}）`)
          : `已推送至 origin/${targetEnv} 并销毁临时解冲突工作树`,
        switchedTo: cleaned.switchedTo,
        mainRepoRoot: cleaned.mainRepoRoot,
        deletedConversationIds: cleaned.deletedConversationIds,
        state: cleaned.state,
      };
    }

    return {
      ok: true,
      usedMrFallback: pushRes.usedMrFallback,
      mrCreated: Boolean(pushRes.mrCreated),
      mrMerged: Boolean(pushRes.mrMerged),
      mrUrl: pushRes.mrUrl || '',
      tempBranch: pushRes.tempBranch || '',
      targetEnv,
      message: pushRes.usedMrFallback
        ? (pushRes.mrMerged
            ? `${targetEnv} 为受保护分支，已通过临时分支 ${pushRes.tempBranch} 自动建 MR 并合入 ${targetEnv}`
            : `${targetEnv} 为受保护分支，已推送至临时分支 ${pushRes.tempBranch} 并打开 MR（目标分支 ${targetEnv}）`)
        : `已推送至 origin/${targetEnv}`,
    };
  } catch (err) {
    return { ok: false, error: formatPushError(err.message) };
  }
}, 'POST');

const aiResolveJobs = new Map();

function normalizeWsJobKey(p) {
  return resolve(String(p || '')).normalize('NFC').replace(/[/\\]+$/, '');
}

function parseConflictBlocks(content) {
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

function stripOuterCodeFence(text) {
  const t = String(text || '');
  const m = t.match(/^\s*```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```\s*$/);
  return m ? m[1] : t;
}

function extractResolvedBlocks(rawOutput, expectedCount) {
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

function applyConflictResolutions(lines, blocks, resolvedMap, eol = '\n') {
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

async function resolveSingleFileWithAi(repoRoot, relFile, model, onSpawn) {
  const absFile = join(repoRoot, relFile);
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

function serializeAiJob(job) {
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

app.api('/api/ai/models', async () => {
  const models = loadCandidateModelItems();
  const selected = getSelectedAiModel();
  return {
    ok: true,
    mode: aiPrefState.mode,
    selectedModel: selected,
    selectedShortName: formatShortModelName(selected),
    lastWorkingModel,
    models,
  };
}, 'GET');

app.api('/api/ai/config', async () => {
  const c = aiPrefState.custom;
  return {
    ok: true,
    mode: aiPrefState.mode,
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
  const nextMode = data?.mode === 'custom' ? 'custom' : 'claude-code';
  const prevCustom = aiPrefState.custom;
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

  aiPrefState = {
    ...aiPrefState,
    mode: nextMode,
    custom: nextCustom,
  };
  writeAiPrefState(aiPrefState);
  lastWorkingModel = '';

  const models = loadCandidateModelItems();
  const selected = getSelectedAiModel();
  return {
    ok: true,
    mode: aiPrefState.mode,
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
}, 'POST');

app.api('/api/ai/model', async (data) => {
  const model = String(data?.model || '').trim();
  if (!model) return { ok: false, error: '请选择有效的模型' };
  writeAiPrefModel(model);
  return {
    ok: true,
    mode: aiPrefState.mode,
    selectedModel: getSelectedAiModel(),
    selectedShortName: formatShortModelName(getSelectedAiModel()),
    models: loadCandidateModelItems(),
  };
}, 'POST');

app.api('/api/ai/test', async (data) => {
  const started = Date.now();
  const useMode = data?.mode ? (data.mode === 'custom' ? 'custom' : 'claude-code') : aiPrefState.mode;
  let overrideConfig = null;
  let targetModel = String(data?.model || '').trim();

  if (useMode === 'custom') {
    const incoming = data?.custom && typeof data.custom === 'object' ? data.custom : {};
    const prevCustom = aiPrefState.custom;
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
    if (useMode === aiPrefState.mode) lastWorkingModel = targetModel;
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

function buildCustomModelsUrl(baseUrl) {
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

async function fetchCustomProviderModels(customCfg) {
  const cfg = normalizeAiCustomConfig(customCfg);
  const url = buildCustomModelsUrl(cfg.baseUrl);
  const doReq = async (useXApiKey) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('获取模型列表超时')), 12000);
    try {
      const headers = { Accept: 'application/json' };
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

app.api('/api/ai/fetch-models', async (data) => {
  const incoming = data?.custom && typeof data.custom === 'object' ? data.custom : {};
  const prevCustom = aiPrefState.custom;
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
}, 'POST');

app.api('/api/ai-resolve-conflicts', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const key = normalizeWsJobKey(repoRoot);
    const existing = aiResolveJobs.get(key);
    if (existing && existing.status === 'running') {
      return { ok: true, alreadyRunning: true, job: serializeAiJob(existing) };
    }

    const st = await getRepoState(repoRoot);
    const rawFiles = Array.isArray(st?.changes?.conflictFiles) ? st.changes.conflictFiles : [];
    const allConflictFiles = rawFiles
      .map((f) => (typeof f === 'string' ? f : String(f?.file || f?.path || '').trim()))
      .filter(Boolean);
    const requestedSingle = String(data?.file || '').trim();
    const requestedList = Array.isArray(data?.files)
      ? data.files.map((f) => String(f || '').trim()).filter(Boolean)
      : (requestedSingle ? [requestedSingle] : []);
    const files = requestedList.length
      ? requestedList.filter((f) => allConflictFiles.includes(f) || fileHasConflictMarkers(join(repoRoot, f)))
      : allConflictFiles;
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
        lastWorkingModel = model;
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
    const repoRoot = await resolveRepoRoot(data.workspace);
    const key = normalizeWsJobKey(repoRoot);
    const job = aiResolveJobs.get(key) || null;
    const state = await getRepoState(repoRoot);
    return { ok: true, job: serializeAiJob(job), state };
  } catch (err) {
    return { ok: false, error: err?.message || '查询进度失败' };
  }
}, 'GET');

app.api('/api/ai-resolve-cancel', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const key = normalizeWsJobKey(repoRoot);
    const job = aiResolveJobs.get(key);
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

const mrCheckFetchInFlight = new Map();
const mrCheckFetchQueue = new Map();

function runSerializedRepoFetch(commonDirKey, fn) {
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

app.api('/api/mr/check-status', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const targets = Array.isArray(data.targets)
      ? data.targets.map((t) => String(t || '').trim()).filter(Boolean)
      : [];
    if (!targets.length) return { ok: true, envs: {} };

    const localOnly = Boolean(data.localOnly);
    const envs = {};
    const needFetchTargets = [];
    // 1) 先走本地 ref 快速判定（纯只读、无 .git/*.lock 锁争用；HEAD 已是 origin/<env> 祖先则必然已合入）
    for (const env of targets) {
      const remoteRef = `origin/${env}`;
      const mergedLocal = await runGit(repoRoot, ['merge-base', '--is-ancestor', 'HEAD', remoteRef])
        .then(() => true)
        .catch(() => false);
      if (mergedLocal) {
        envs[env] = { merged: true, hasConflict: false };
      } else {
        needFetchTargets.push(env);
      }
    }
    if (needFetchTargets.length) {
      if (localOnly) {
        // 仅本地只读检测时，未命中的分支不基于可能过期的本地 origin/<env> 做 merge-tree，避免误报「冲突已消除」
        for (const env of needFetchTargets) {
          envs[env] = { merged: false, hasConflict: true };
        }
        return { ok: true, envs };
      }
      // 2) 按共享 .git 目录串行化 + 同目标复用 in-flight fetch，避免 Windows 下多工作树并发写 FETCH_HEAD.lock
      const commonDirRaw = await runGit(repoRoot, ['rev-parse', '--git-common-dir'])
        .then((r) => String(r.stdout || '').trim())
        .catch(() => '');
      const commonDirKey = normalizeWsJobKey(commonDirRaw ? resolve(repoRoot, commonDirRaw) : repoRoot);
      const fetchKey = `${commonDirKey}::${[...needFetchTargets].sort().join(',')}`;
      let fetchPromise = mrCheckFetchInFlight.get(fetchKey);
      if (!fetchPromise) {
        fetchPromise = runSerializedRepoFetch(
          commonDirKey,
          () => runGit(repoRoot, ['fetch', 'origin', ...needFetchTargets], 30000).catch(() => {})
        ).finally(() => {
          if (mrCheckFetchInFlight.get(fetchKey) === fetchPromise) {
            mrCheckFetchInFlight.delete(fetchKey);
          }
        });
        mrCheckFetchInFlight.set(fetchKey, fetchPromise);
      }
      await fetchPromise;

      for (const env of needFetchTargets) {
        const remoteRef = `origin/${env}`;
        const merged = await runGit(repoRoot, ['merge-base', '--is-ancestor', 'HEAD', remoteRef])
          .then(() => true)
          .catch(() => false);
        let hasConflict = !merged;
        if (!merged) {
          hasConflict = await runGit(repoRoot, ['merge-tree', '--write-tree', 'HEAD', remoteRef])
            .then(() => false)
            .catch(() => true);
        }
        envs[env] = { merged, hasConflict };
      }
    }
    return { ok: true, envs };
  } catch (err) {
    return { ok: false, error: err?.message || '检测 MR 状态失败' };
  }
}, 'POST');

app.api('/api/restore-conflicts', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const requested = Array.isArray(data?.files)
      ? data.files.map((f) => String(f || '').trim()).filter(Boolean)
      : (data?.file ? [String(data.file).trim()] : []);
    let targets = requested;
    if (!targets.length) {
      const { stdout } = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }));
      targets = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
    if (!targets.length) {
      return { ok: false, error: '未找到可恢复冲突的文件' };
    }
    let restored = 0;
    for (const rel of targets) {
      try {
        await runGit(repoRoot, ['checkout', '-m', '--', rel]);
        restored += 1;
      } catch {}
    }
    if (!restored) {
      return { ok: false, error: '恢复冲突标记失败（文件可能不在合并冲突上下文中）' };
    }
    const key = normalizeWsJobKey(repoRoot);
    aiResolveJobs.delete(key);
    const state = await getRepoState(repoRoot);
    return {
      ok: true,
      restored,
      message: `已恢复 ${restored} 个文件的原始冲突标记，可切换模型重解或手动选择`,
      state,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '恢复冲突失败' };
  }
}, 'POST');

const UPDATE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let updateCheckMemCache = null;

function parseSemverTuple(raw) {
  const m = String(raw || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function compareSemver(a, b) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function readLocalPluginVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'plugin.json'), 'utf8'));
    return String(pkg?.version || '1.0.0').trim();
  } catch {
    return '1.0.0';
  }
}

async function fetchRemoteReleaseInfo(pluginDir) {
  const headers = { 'User-Agent': 'antigravity-plugins', Accept: 'application/vnd.github+json' };
  try {
    const res = await fetch('https://api.github.com/repos/RunAiWan/antigravity-plugins/releases/latest', {
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = await res.json();
      const ver = String(json?.tag_name || '').replace(/^v/i, '').trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: json?.html_url || 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: String(json?.body || '').slice(0, 600),
        };
      }
    }
  } catch {}
  try {
    const rawRes = await fetch(`https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/${pluginDir}/plugin.json`, {
      headers: { 'User-Agent': 'antigravity-plugins' },
      signal: AbortSignal.timeout(5000),
    });
    if (rawRes.ok) {
      const json = await rawRes.json();
      const ver = String(json?.version || '').trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: '',
        };
      }
    }
  } catch {}
  return null;
}

app.api('/api/plugin/check-update', async (data) => {
  const localVersion = readLocalPluginVersion();
  const force = Boolean(data?.force);
  const now = Date.now();
  if (!force && updateCheckMemCache && now - updateCheckMemCache.at < UPDATE_CACHE_TTL_MS) {
    return { ...updateCheckMemCache.data, localVersion, hasUpdate: compareSemver(updateCheckMemCache.data.remoteVersion, localVersion) > 0 };
  }
  const cachePath = join(homedir(), '.gemini', 'antigravity', 'cache', 'antigravity-plugins-update.json');
  if (!force && existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (cached && now - Number(cached.at || 0) < UPDATE_CACHE_TTL_MS && cached.remoteVersion) {
        const out = {
          ok: true,
          localVersion,
          remoteVersion: cached.remoteVersion,
          hasUpdate: compareSemver(cached.remoteVersion, localVersion) > 0,
          releaseUrl: cached.releaseUrl || 'https://github.com/RunAiWan/antigravity-plugins/releases',
          notes: cached.notes || '',
        };
        updateCheckMemCache = { at: Number(cached.at), data: out };
        return out;
      }
    } catch {}
  }
  const remote = await fetchRemoteReleaseInfo('git-branches');
  if (!remote) return { ok: false, localVersion, hasUpdate: false };
  const out = {
    ok: true,
    localVersion,
    remoteVersion: remote.remoteVersion,
    hasUpdate: compareSemver(remote.remoteVersion, localVersion) > 0,
    releaseUrl: remote.releaseUrl,
    notes: remote.notes,
  };
  updateCheckMemCache = { at: now, data: out };
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ at: now, ...remote }), 'utf8');
  } catch {}
  return out;
});

app.api('/api/plugin/apply-update', async () => {
  const repoDir = join(homedir(), '.antigravity-plugins');
  const winCmd = '$d="$HOME\\.antigravity-plugins"; if(Test-Path "$d\\.git"){git -C $d pull}else{git clone https://github.com/RunAiWan/antigravity-plugins.git $d}; node "$d\\install.mjs"';
  const unixCmd = 'd="$HOME/.antigravity-plugins"; if [ -d "$d/.git" ]; then git -C "$d" pull; else rm -rf "$d" && git clone https://github.com/RunAiWan/antigravity-plugins.git "$d"; fi && node "$d/install.mjs"';
  const fallbackCmd = process.platform === 'win32' ? winCmd : unixCmd;
  try {
    await new Promise((resolvePromise, rejectPromise) => {
      if (existsSync(join(repoDir, '.git'))) {
        execFile('git', ['-C', repoDir, 'pull', '--ff-only'], { timeout: 30000, windowsHide: true }, (err) => {
          if (err) rejectPromise(err);
          else resolvePromise();
        });
      } else {
        if (existsSync(repoDir)) {
          try { rmSync(repoDir, { recursive: true, force: true }); } catch {}
        }
        execFile('git', ['clone', '--depth', '1', 'https://github.com/RunAiWan/antigravity-plugins.git', repoDir], { timeout: 45000, windowsHide: true }, (err) => {
          if (err) rejectPromise(err);
          else resolvePromise();
        });
      }
    });
    const destRoot = join(homedir(), '.gemini', 'config', 'plugins');
    for (const dirName of ['git-branches', 'ghostty-terminal']) {
      const src = join(repoDir, dirName);
      const dest = join(destRoot, dirName);
      if (existsSync(src) && existsSync(dest)) {
        cpSync(src, dest, { recursive: true, force: true });
      }
    }
    updateCheckMemCache = null;
    const newVer = readLocalPluginVersion();
    return { ok: true, updated: true, version: newVer, message: `已更新至 v${newVer}，请重启 Antigravity 客户端生效` };
  } catch (err) {
    return { ok: false, needExternalCmd: true, command: fallbackCmd, error: err?.message || '自动更新失败，已复制更新命令到剪贴板，请在外部终端执行' };
  }
}, 'POST');

let ideWorktreeSettingEnsured = false;

function getIdeUserSettingsPaths() {
  const home = homedir();
  const appNames = ['Antigravity', 'Code', 'Code - Insiders', 'Cursor'];
  if (process.platform === 'darwin') {
    const base = join(home, 'Library', 'Application Support');
    return appNames.map((n) => join(base, n, 'User', 'settings.json'));
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming');
    return appNames.map((n) => join(appData, n, 'User', 'settings.json'));
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(home, '.config');
  return appNames.map((n) => join(xdg, n, 'User', 'settings.json'));
}

// JSONC 安全写入 "git.detectWorktrees": false（保留注释与行尾风格，尊重用户已有显式配置）
function patchJsoncDisableDetectWorktrees(raw) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  if (!raw.trim()) {
    return `{${eol}  "git.detectWorktrees": false${eol}}${eol}`;
  }
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  let stripped = '';
  let lastCloseBrace = -1;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        stripped += '\n';
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      stripped += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === '}') {
      lastCloseBrace = i;
    }
    stripped += ch;
  }

  if (/"git\.detectWorktrees"\s*:/.test(stripped)) return null;
  if (lastCloseBrace < 0) return null;

  inString = false;
  escaped = false;
  inLineComment = false;
  inBlockComment = false;
  let lastSigIdx = -1;
  let lastSigChar = '';
  for (let i = 0; i < lastCloseBrace; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      lastSigIdx = i;
      lastSigChar = ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      lastSigIdx = i;
      lastSigChar = ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (!/\s/.test(ch)) {
      lastSigIdx = i;
      lastSigChar = ch;
    }
  }

  if (lastSigChar === '{') {
    const before = raw.slice(0, lastCloseBrace).replace(/[ \t]*$/, '');
    const prefix = before.endsWith('\n') ? before : `${before}${eol}`;
    return `${prefix}  "git.detectWorktrees": false${eol}${raw.slice(lastCloseBrace)}`;
  }

  let head = raw.slice(0, lastCloseBrace);
  if (lastSigIdx >= 0 && lastSigChar !== ',') {
    head = `${head.slice(0, lastSigIdx + 1)},${head.slice(lastSigIdx + 1)}`;
  }
  const headTrimRight = head.replace(/[ \t]*$/, '');
  const prefix = headTrimRight.endsWith('\n') ? headTrimRight : `${headTrimRight}${eol}`;
  return `${prefix}  "git.detectWorktrees": false${eol}${raw.slice(lastCloseBrace)}`;
}

function ensureIdeWorktreeDetectionDisabled() {
  if (ideWorktreeSettingEnsured) return;
  ideWorktreeSettingEnsured = true;
  for (const settingsPath of getIdeUserSettingsPaths()) {
    try {
      const userDir = dirname(settingsPath);
      if (!existsSync(userDir)) continue;
      const raw = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf-8') : '';
      const next = patchJsoncDisableDetectWorktrees(raw);
      if (next !== null && next !== raw) {
        writeFileSync(settingsPath, next, 'utf-8');
      }
    } catch {}
  }
}

ensureIdeWorktreeDetectionDisabled();

function resolveAntigravityPortFile() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    const roamingPath = join(appData, 'Antigravity', 'DevToolsActivePort');
    if (existsSync(roamingPath)) return roamingPath;
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const localPath = join(localAppData, 'Antigravity', 'DevToolsActivePort');
    if (existsSync(localPath)) return localPath;
    return roamingPath;
  }
  if (process.platform === 'linux') {
    const cfg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
    return join(cfg, 'Antigravity', 'DevToolsActivePort');
  }
  return join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
}

function connectCdpWs(wsUrl, timeoutMs = 1800) {
  const u = new URL(wsUrl);
  return new Promise((resolvePromise, rejectPromise) => {
    const sock = net.createConnection(Number(u.port), u.hostname);
    const key = randomUUID().replace(/-/g, '').slice(0, 16);
    const wsKey = Buffer.from(key).toString('base64');
    let upgraded = false;
    let buf = Buffer.alloc(0);
    let nextId = 1;
    const pending = new Map();

    const timer = setTimeout(() => {
      sock.destroy();
      rejectPromise(new Error('CDP connect timeout'));
    }, timeoutMs);

    sock.on('connect', () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        upgraded = true;
        clearTimeout(timer);
        buf = buf.subarray(idx + 4);
        resolvePromise({
          call(method, params = {}) {
            const id = nextId++;
            const payload = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
            const mask = Buffer.from([
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
            ]);
            let hdr;
            if (payload.length < 126) {
              hdr = Buffer.from([0x81, 0x80 | payload.length]);
            } else if (payload.length < 65536) {
              hdr = Buffer.from([0x81, 0x80 | 126, (payload.length >> 8) & 255, payload.length & 255]);
            } else {
              hdr = Buffer.alloc(10);
              hdr[0] = 0x81;
              hdr[1] = 0x80 | 127;
              hdr.writeBigUInt64BE(BigInt(payload.length), 2);
            }
            const masked = Buffer.alloc(payload.length);
            for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i] ^ mask[i & 3];
            sock.write(Buffer.concat([hdr, mask, masked]));
            return new Promise((res, rej) => {
              const t = setTimeout(() => {
                pending.delete(id);
                rej(new Error('CDP call timeout'));
              }, timeoutMs);
              pending.set(id, { res, rej, t });
            });
          },
          close() {
            try { sock.end(); } catch {}
          },
        });
      }

      while (buf.length >= 2) {
        const b1 = buf[1] & 127;
        let offset = 2;
        let len = b1;
        if (b1 === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (b1 === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (buf.length < offset + len) break;
        const frame = buf.subarray(offset, offset + len);
        const opcode = buf[0] & 0x0f;
        buf = buf.subarray(offset + len);
        if (opcode === 8) {
          sock.end();
          break;
        }
        if (opcode === 1) {
          try {
            const msg = JSON.parse(frame.toString('utf8'));
            if (msg.id && pending.has(msg.id)) {
              const { res, t } = pending.get(msg.id);
              clearTimeout(t);
              pending.delete(msg.id);
              res(msg);
            }
          } catch {}
        }
      }
    });

    sock.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
  });
}

function buildHostCompareScript(compareUrl, compareParams = null) {
  return `(() => {
    const URL_STR = ${JSON.stringify(compareUrl)};
    const PARAMS = ${JSON.stringify(compareParams)};
    const VERSION = 3;

    const parseUrlObj = (u) => {
      try { return new URL(u); } catch { return null; }
    };
    const isLightBg = (bg) => {
      if (!bg) return false;
      const m = String(bg).match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/i);
      if (m) return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 > 140;
      if (/^#([0-9a-f]{6})$/i.test(bg)) {
        const h = bg.slice(1);
        return (parseInt(h.slice(0, 2), 16) * 299 + parseInt(h.slice(2, 4), 16) * 587 + parseInt(h.slice(4, 6), 16) * 114) / 1000 > 140;
      }
      return false;
    };

    const parsed = parseUrlObj(URL_STR);
    const sp = parsed?.searchParams;
    const bgParam = PARAMS?.bg || sp?.get('bg') || '';
    const lightMode = isLightBg(bgParam);
    const boxBg = lightMode ? '#F8F8F8' : '#181818';
    const colorScheme = lightMode ? 'light' : 'dark';
    const targetOriginPath = parsed ? (parsed.origin + parsed.pathname) : '';
    const resolvedParams = PARAMS || {
      workspace: sp?.get('workspace') || '',
      file: sp?.get('file') || '',
      staged: sp?.get('staged') === '1',
      untracked: sp?.get('untracked') === '1',
      conflict: sp?.get('conflict') === '1',
      conflictView: sp?.get('conflictView') || 'ours-working',
      bg: bgParam,
      fg: sp?.get('fg') || '',
    };

    let st = document.getElementById('gb-host-compare-style');
    if (!st) {
      st = document.createElement('style');
      st.id = 'gb-host-compare-style';
      document.head.appendChild(st);
    }
    st.textContent = \`
        #gb-host-compare-mask {
          position: fixed;
          inset: 0;
          z-index: 99998;
          background: rgba(0, 0, 0, 0.58);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 12px;
          opacity: 0;
          visibility: hidden;
          pointer-events: none;
          will-change: opacity;
          transition: opacity 0.12s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0.12s;
        }
        #gb-host-compare-mask.open {
          opacity: 1;
          visibility: visible;
          pointer-events: auto;
          transition: opacity 0.14s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0s;
        }
        #gb-host-compare-box {
          width: min(1560px, 96vw);
          height: min(93vh, 980px);
          border-radius: 10px;
          border: 1px solid rgba(128, 128, 128, 0.28);
          box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52);
          overflow: hidden;
          background: \${boxBg};
          color-scheme: \${colorScheme};
          transform: translate3d(0, 6px, 0);
          opacity: 0;
          will-change: transform, opacity;
          backface-visibility: hidden;
          transition: transform 0.14s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.12s cubic-bezier(0.22, 1, 0.36, 1);
        }
        #gb-host-compare-mask.open #gb-host-compare-box {
          transform: translate3d(0, 0, 0);
          opacity: 1;
        }
        #gb-host-compare-frame {
          width: 100%;
          height: 100%;
          border: none;
          display: block;
          background: \${boxBg};
          color-scheme: \${colorScheme};
        }
      \`;

    let stateObj = window.__gbHostCompareState;
    if (!stateObj || stateObj.version !== VERSION) {
      const oldMask = document.getElementById('gb-host-compare-mask');
      if (oldMask) oldMask.remove();
      if (stateObj?.onMessage) window.removeEventListener('message', stateObj.onMessage);
      if (stateObj?.onKeydown) window.removeEventListener('keydown', stateObj.onKeydown);
      if (stateObj?.fallbackTimer) clearTimeout(stateObj.fallbackTimer);
      stateObj = {
        version: VERSION,
        booted: false,
        loadedOriginPath: '',
        pendingReqId: 0,
        fallbackTimer: null,
        onMessage: null,
        onKeydown: null,
      };
      window.__gbHostCompareState = stateObj;
    }

    let mask = document.getElementById('gb-host-compare-mask');
    let frame = document.getElementById('gb-host-compare-frame');
    const closeModal = () => {
      stateObj.pendingReqId += 1;
      if (stateObj.fallbackTimer) {
        clearTimeout(stateObj.fallbackTimer);
        stateObj.fallbackTimer = null;
      }
      mask?.classList.remove('open');
    };
    const revealIfCurrent = (reqId) => {
      if (reqId !== undefined && reqId !== '' && String(reqId) !== String(stateObj.pendingReqId)) return;
      if (stateObj.fallbackTimer) {
        clearTimeout(stateObj.fallbackTimer);
        stateObj.fallbackTimer = null;
      }
      if (mask && !mask.classList.contains('open')) {
        mask.classList.add('open');
      }
      try { frame?.contentWindow?.focus?.(); } catch {}
    };

    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'gb-host-compare-mask';
      mask.innerHTML = '<div id="gb-host-compare-box"><iframe id="gb-host-compare-frame" allowtransparency="true"></iframe></div>';
      document.body.appendChild(mask);
      frame = document.getElementById('gb-host-compare-frame');

      mask.addEventListener('mousedown', (e) => {
        if (e.target === mask) closeModal();
      });
      stateObj.onKeydown = (e) => {
        if (e.key === 'Escape' && mask.classList.contains('open')) closeModal();
      };
      window.addEventListener('keydown', stateObj.onKeydown);

      stateObj.onMessage = (e) => {
        const d = e.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'gb-compare-booted') {
          stateObj.booted = true;
        } else if (d.type === 'gb-compare-ready') {
          stateObj.booted = true;
          revealIfCurrent(d.reqId);
        } else if (d.type === 'gb-close-host-compare') {
          closeModal();
        } else if (d.type === 'gb-open-file-editor') {
          closeModal();
          const sidecarFrame = Array.from(document.querySelectorAll('iframe')).find(
            (f) => f.id !== 'gb-host-compare-frame' && f.src && f.src.includes('git-branches')
          );
          if (sidecarFrame?.contentWindow) {
            sidecarFrame.contentWindow.postMessage(d, '*');
          }
        } else if (d.type === 'gb-compare-mutated') {
          const sidecarFrame = Array.from(document.querySelectorAll('iframe')).find(
            (f) => f.id !== 'gb-host-compare-frame' && f.src && f.src.includes('git-branches')
          );
          if (sidecarFrame?.contentWindow) {
            sidecarFrame.contentWindow.postMessage(d, '*');
          }
        }
      };
      window.addEventListener('message', stateObj.onMessage);
    }

    const reqId = ++stateObj.pendingReqId;
    if (stateObj.fallbackTimer) {
      clearTimeout(stateObj.fallbackTimer);
      stateObj.fallbackTimer = null;
    }

    const canReuse = Boolean(
      frame &&
      frame.contentWindow &&
      stateObj.booted &&
      targetOriginPath &&
      stateObj.loadedOriginPath === targetOriginPath
    );

    if (canReuse) {
      try {
        frame.contentWindow.postMessage({ type: 'gb-open-compare', reqId, params: resolvedParams }, '*');
        stateObj.fallbackTimer = setTimeout(() => revealIfCurrent(reqId), 450);
        return true;
      } catch {}
    }

    stateObj.booted = false;
    stateObj.loadedOriginPath = targetOriginPath;
    if (frame) {
      let nextUrl = URL_STR;
      if (parsed) {
        parsed.searchParams.set('reqId', String(reqId));
        nextUrl = parsed.toString();
      }
      frame.src = nextUrl;
    }
    stateObj.fallbackTimer = setTimeout(() => revealIfCurrent(reqId), 650);
    return true;
  })()`;
}

let cachedCompareCdpWsUrl = '';

app.api('/api/open-url', async (data) => {
  const url = String(data?.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '无效的链接地址' };
  openUrlInBrowser(url);
  return { ok: true };
}, 'POST');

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
    const summary = getTaskSourceSummary({ bypassCache: true });
    const repoRoot = data?.workspace ? await resolveRepoRoot(data.workspace).catch(() => '') : '';
    const nextState = repoRoot ? await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null) : null;
    return {
      ok: true,
      message: summary.available ? `已保存任务源配置（当前启用：${summary.label}）` : '已保存任务源配置（当前未启用任务关联）',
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
    const bindings = mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : {};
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
    const boundBranchByTaskKey = new Map();
    for (const [bName, bItem] of Object.entries(bindings)) {
      if (bItem?.key && !boundBranchByTaskKey.has(bItem.key)) {
        boundBranchByTaskKey.set(bItem.key, bName);
      }
    }
    const byKey = new Map();
    for (const it of live.items) {
      if (it?.key) byKey.set(it.key, it);
    }
    for (const bItem of Object.values(bindings)) {
      if (bItem?.key && !byKey.has(bItem.key)) {
        byKey.set(bItem.key, { ...bItem, scopeTag: 'bound' });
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
      bindings,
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
    const activeBaseUrl = cfg.provider === 'zentao' ? cfg.zentao.baseUrl : cfg.devcollab.baseUrl;
    const store = readLocalZentaoBindingsStore();
    const bKey = ztBindingKey(mainRepoRoot, branch);
    const rawItem = data?.item;

    if (!rawItem) {
      const existing = computeZentaoBindingsForRepo(mainRepoRoot)[branch];
      delete store.bindings[bKey];
      if (existing?.key) {
        store.unbound[bKey] = { key: existing.key, unboundAt: new Date().toISOString() };
      }
      writeLocalZentaoBindingsStore(store);
      const nextState = repoRoot ? await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null) : null;
      return {
        ok: true,
        message: `已解除分支 ${branch} 的任务绑定`,
        bindings: computeZentaoBindingsForRepo(mainRepoRoot),
        state: nextState,
      };
    }

    const normalized = normalizeZtItem(
      { ...rawItem, provider: rawItem.provider || cfg.provider },
      rawItem.type || 'task',
      activeBaseUrl,
    );
    if (!normalized) {
      return { ok: false, error: '无效的任务信息' };
    }

    store.bindings[bKey] = {
      ...normalized,
      branchName: branch,
      worktreePath,
      boundAt: new Date().toISOString(),
    };
    delete store.unbound[bKey];
    writeLocalZentaoBindingsStore(store);

    const nextState = repoRoot ? await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null) : null;
    return {
      ok: true,
      message: `已将 ${branch} 绑定到 ${normalized.displayId || normalized.id}`,
      binding: normalized,
      item: normalized,
      bindings: computeZentaoBindingsForRepo(mainRepoRoot),
      state: nextState,
    };
  } catch (err) {
    return { ok: false, error: err?.message || '绑定任务失败' };
  }
}, 'POST');

function syncDevCollabItemStateLocally(itemId, isBug, patchedFields) {
  if (Array.isArray(devCollabLiveCache.items) && devCollabLiveCache.items.length) {
    devCollabLiveCache.items = devCollabLiveCache.items.map((it) => (
      String(it.id) === itemId && (it.type === 'bug') === isBug
        ? { ...it, ...patchedFields }
        : it
    ));
  }
  const store = readLocalZentaoBindingsStore();
  let storeChanged = false;
  for (const [k, rec] of Object.entries(store.bindings || {})) {
    if (rec && String(rec.id) === itemId && (rec.type === 'bug') === isBug) {
      store.bindings[k] = { ...rec, ...patchedFields };
      storeChanged = true;
    }
  }
  if (storeChanged) {
    writeLocalZentaoBindingsStore(store);
  }
}

async function startDevCollabItem(dcCfg, rawItem, rawReason = '') {
  const itemId = String(rawItem?.id || '').trim();
  if (!itemId) {
    return { ok: false, error: '缺少任务/缺陷 ID' };
  }
  const isBug = rawItem?.type === 'bug' || rawItem?.itemType === 'bug';
  const customReason = String(rawReason || '').trim().slice(0, 4000);
  let finalRawState = 'in_progress';
  let alreadyStarted = false;

  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (!dRes.ok || !dRes.data?.id) {
      return { ok: false, code: dRes.code, error: dRes.error || '读取缺陷最新状态失败' };
    }
    const defect = dRes.data;
    const curState = String(defect.state || '').trim().toLowerCase();
    let lockVersion = Number(defect.lockVersion || 1);
    if (curState === 'retest' || curState === 'closed') {
      const mappedDone = DC_DEFECT_STATE_MAP[curState] || { status: 'resolved', label: '待回归' };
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
      const startBody = {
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
  const msg = alreadyStarted
    ? `${displayId} 在研发协作平台已是「${mapped.label}」，已同步最新状态`
    : (isBug
      ? `已开始修复缺陷 ${displayId} 并同步至研发协作平台（${mapped.label}）`
      : `已开始任务 ${displayId} 并同步至研发协作平台（${mapped.label}）`);

  return {
    ok: true,
    alreadyStarted,
    message: msg,
    patchedFields,
  };
}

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
    const useZentao = rawItem?.provider === 'zentao' || (cfg.provider === 'zentao' && rawItem?.provider !== 'devcollab');
    const res = useZentao
      ? await startZentaoItem(cfg.zentao, rawItem)
      : await startDevCollabItem(cfg.devcollab, rawItem, data?.reason || '');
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

async function completeDevCollabItem(dcCfg, rawItem, rawReason = '') {
  const itemId = String(rawItem?.id || '').trim();
  if (!itemId) {
    return { ok: false, error: '缺少任务/缺陷 ID' };
  }
  const isBug = rawItem?.type === 'bug' || rawItem?.itemType === 'bug';
  const defaultReason = isBug ? '已修复，提交复测' : '已完成开发';
  const cleanReason = (String(rawReason || '').trim() || defaultReason).slice(0, 4000);

  let finalRawState = isBug ? 'retest' : 'testing';
  let alreadyDone = false;

  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8000 });
    if (!dRes.ok || !dRes.data?.id) {
      return { ok: false, code: dRes.code, error: dRes.error || '读取缺陷最新状态失败' };
    }
    const defect = dRes.data;
    const curState = String(defect.state || '').trim().toLowerCase();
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
      const retestRes = await devCollabApiRequest(
        dcCfg,
        `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
        {
          method: 'POST',
          body: {
            expectedLockVersion: lockVersion,
            action: 'submit_retest',
            resolution: 'fixed',
            reason: cleanReason,
          },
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
    let lockVersion = Number(task.lockVersion || 1);
    let adoptionId = String(tRes.data?.technicalGate?.adoptionId || task.technicalAdoptionId || '').trim();
    if (curState === 'testing' || curState === 'in_test' || curState === 'completed' || curState === 'released') {
      finalRawState = curState;
      alreadyDone = true;
    } else if (curState === 'cancelled') {
      return { ok: false, error: '该任务已在平台取消，无法标记完成' };
    } else {
      if (curState === 'pending' || curState === 'blocked') {
        const startBody = {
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
      const doneBody = {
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
    ? (DC_DEFECT_STATE_MAP[finalRawState] || { status: 'resolved', label: '待回归' })
    : (DC_TASK_STATE_MAP[finalRawState] || { status: 'done', label: '已完成' });
  const patchedFields = {
    status: mapped.status,
    statusLabel: mapped.label,
    rawState: finalRawState,
    scopeTag: 'finished',
  };
  syncDevCollabItemStateLocally(itemId, isBug, patchedFields);

  const displayId = rawItem?.displayId || rawItem?.code || `#${itemId.slice(0, 8)}`;
  const msg = alreadyDone
    ? `${displayId} 在研发协作平台已是「${mapped.label}」，已同步最新状态`
    : (isBug
      ? `已将缺陷 ${displayId} 标记已修复并提交复测（${mapped.label}）`
      : `已完成任务 ${displayId} 并同步至研发协作平台（${mapped.label}）`);

  return {
    ok: true,
    alreadyDone,
    message: msg,
    patchedFields,
  };
}

// ==================== ZenTao REST API v1 Integration ====================
const zentaoTokenCache = new Map();
let zentaoLiveCache = { at: 0, cacheKey: '', items: [], warning: '' };

function getZentaoAccountStr(val) {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') return String(val.account || val.username || val.name || '').trim();
  return '';
}

function getZentaoNameStr(val) {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') return String(val.realname || val.name || val.account || '').trim();
  return '';
}

async function fetchZentaoToken(ztCfg, forceRefresh = false) {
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
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!resp.ok || !json?.token) {
      return { ok: false, error: json?.error || json?.message || `禅道登录失败 (HTTP ${resp.status})` };
    }
    const tk = String(json.token).trim();
    zentaoTokenCache.set(cacheKey, tk);
    return { ok: true, token: tk };
  } catch (err) {
    return { ok: false, error: err?.message || '连接禅道服务器失败' };
  }
}

async function zentaoApiRequest(ztCfg, apiPath, opts = {}) {
  const baseUrl = String(ztCfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const account = String(ztCfg?.account || '').trim();
  const cacheKey = `${baseUrl}::${account}`;
  const method = opts.method || 'GET';
  const timeoutMs = opts.timeoutMs || 12000;

  for (let attempt = 0; attempt < 2; attempt++) {
    const tkRes = await fetchZentaoToken(ztCfg, attempt > 0);
    if (!tkRes.ok || !tkRes.token) return { ok: false, error: tkRes.error || '禅道未登录' };
    try {
      const headers = { Token: tkRes.token, Accept: 'application/json' };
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
      let data = null;
      try { data = JSON.parse(text); } catch {}
      if (!resp.ok) {
        return { ok: false, status: resp.status, data, error: data?.error || data?.message || `禅道接口返回 HTTP ${resp.status}` };
      }
      return { ok: true, status: resp.status, data };
    } catch (err) {
      return { ok: false, error: err?.message || '请求禅道接口失败' };
    }
  }
  return { ok: false, error: '禅道认证已失效，请检查账号密码' };
}

async function testZentaoConnection(ztCfg) {
  const tkRes = await fetchZentaoToken(ztCfg, true);
  if (!tkRes.ok || !tkRes.token) return { ok: false, error: tkRes.error || '禅道登录失败' };
  const userRes = await zentaoApiRequest({ ...ztCfg, token: tkRes.token }, '/api.php/v1/user', { timeoutMs: 8000 });
  if (userRes.ok && userRes.data) {
    const profile = userRes.data.profile || userRes.data;
    const realname = String(profile?.realname || profile?.name || '').trim();
    const acc = String(profile?.account || ztCfg.account || '').trim();
    const display = realname && acc ? `${realname} (${acc})` : (realname || acc);
    return { ok: true, message: display ? `连接成功：${display}` : '连接成功', user: { account: acc, realname }, token: tkRes.token };
  }
  const fallbackRes = await zentaoApiRequest({ ...ztCfg, token: tkRes.token }, '/api.php/v1/tasks?limit=1', { timeoutMs: 8000 });
  if (!fallbackRes.ok) return { ok: false, error: userRes.error || fallbackRes.error || '连接测试失败' };
  return { ok: true, message: `连接成功：${ztCfg.account || '已认证'}`, user: { account: String(ztCfg.account || '').trim(), realname: '' }, token: tkRes.token };
}

function normalizeZentaoApiItem(raw, type, baseUrl, account, forcedScopeTag = '') {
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

function parseZentaoWorkJson(res, field) {
  if (!res?.ok || !res?.data) return [];
  const rawData = res.data?.data !== undefined ? res.data.data : res.data;
  let inner = rawData;
  if (typeof rawData === 'string') {
    try { inner = JSON.parse(rawData); } catch { return []; }
  }
  const list = inner?.[field];
  if (Array.isArray(list)) return list;
  if (list && typeof list === 'object') return Object.values(list);
  return [];
}

async function fetchZentaoItems(ztCfg, { forceRefresh = false } = {}) {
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
  const warnings = [];
  if (!assignedTasksRes.ok && !finishedTasksRes.ok) {
    warnings.push(`任务拉取失败: ${assignedTasksRes.error || finishedTasksRes.error || '未知错误'}`);
  }
  if (!assignedBugsRes.ok && !resolvedBugsRes.ok) {
    warnings.push(`Bug 拉取失败: ${assignedBugsRes.error || resolvedBugsRes.error || '未知错误'}`);
  }
  const byKey = new Map();
  const addList = (list, type, forcedScopeTag) => {
    for (const raw of list) {
      const norm = normalizeZentaoApiItem(raw, type, baseUrl, account, forcedScopeTag);
      if (norm && !byKey.has(norm.key)) byKey.set(norm.key, norm);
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

async function lookupZentaoItem(ztCfg, idInput, type = 'task') {
  const m = String(idInput || '').trim().match(/(\d+)/);
  if (!m) throw new Error('请输入有效的禅道数字编号（如 12345）');
  const numId = m[1];
  const ep = type === 'bug' ? `/api.php/v1/bugs/${numId}` : `/api.php/v1/tasks/${numId}`;
  const res = await zentaoApiRequest(ztCfg, ep, { timeoutMs: 10000 });
  if (!res.ok || !res.data?.id) throw new Error(res.error || `未找到禅道${type === 'bug' ? 'Bug' : '任务'} #${numId}`);
  return normalizeZentaoApiItem(res.data, type, ztCfg.baseUrl, ztCfg.account);
}

async function fetchZentaoDetailForNewSession(ztCfg, binding) {
  const isBug = binding?.type === 'bug';
  const numId = String(binding?.id || '').replace(/\D+/g, '');
  if (!numId) return null;
  const ep = isBug ? `/api.php/v1/bugs/${numId}` : `/api.php/v1/tasks/${numId}`;
  const res = await zentaoApiRequest(ztCfg, ep, { timeoutMs: 10000 });
  if (!res.ok || !res.data) return null;
  const detail = res.data;
  const storyId = String(detail.story || binding.story || '').replace(/\D+/g, '');
  let storyDetail = null;
  if (storyId && storyId !== '0') {
    const sRes = await zentaoApiRequest(ztCfg, `/api.php/v1/stories/${storyId}`, { timeoutMs: 8000 }).catch(() => ({ ok: false, data: null }));
    if (sRes.ok && sRes.data) storyDetail = sRes.data;
  }
  return { isBug, binding, detail, storyDetail, baseUrl: ztCfg.baseUrl };
}

function buildZentaoDetailView({ isBug, binding, detail, storyDetail, baseUrl }) {
  const numId = String(detail?.id || binding?.id || '').trim();
  const status = String(detail?.status || binding?.status || '').trim().toLowerCase();
  const statusMap = isBug ? ZT_BUG_STATUS_LABELS : ZT_TASK_STATUS_LABELS;
  const statusLabel = statusMap[status] || status;
  const reqSections = [];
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
    requirement: storyDetail ? { code: `#${storyDetail.id}`, title: String(storyDetail.title || '').trim(), sections: reqSections } : null,
    url: String(binding?.url || (baseUrl ? `${baseUrl}/${isBug ? 'bug' : 'task'}-view-${numId}.html` : '')).trim(),
  };
}

async function startZentaoItem(ztCfg, rawItem) {
  const isBug = rawItem?.type === 'bug';
  const numId = String(rawItem?.id || '').replace(/\D+/g, '');
  if (!numId) return { ok: false, error: '无效的禅道编号' };
  if (isBug) return { ok: false, error: '禅道 Bug 无需执行「开始」，请直接操作「完成/解决」' };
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

async function completeZentaoItem(ztCfg, rawItem, reason = '') {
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
    const useZentao = rawItem?.provider === 'zentao' || (cfg.provider === 'zentao' && rawItem?.provider !== 'devcollab');
    const res = useZentao
      ? await completeZentaoItem(cfg.zentao, rawItem, data?.reason || '')
      : await completeDevCollabItem(cfg.devcollab, rawItem, data?.reason || '');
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

app.api('/api/compare/open-host', async (data) => {
  try {
    const compareUrl = String(data?.compareUrl || '').trim();
    const compareParams = data?.params && typeof data.params === 'object' ? data.params : null;
    if (!compareUrl) return { ok: false, fallback: true };
    const portFile = resolveAntigravityPortFile();
    if (!existsSync(portFile)) return { ok: false, fallback: true };
    const cdpPort = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0].trim();
    if (!cdpPort) return { ok: false, fallback: true };

    const evalScript = buildHostCompareScript(compareUrl, compareParams);
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json`, { signal: AbortSignal.timeout(1500) });
    const targets = await res.json();
    const allPages = Array.isArray(targets)
      ? targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl && !String(t.url || '').startsWith('devtools://'))
      : [];
    const pages = [
      ...allPages.filter((t) => /^https?:\/\/(127\.0\.0\.1|localhost)\b/i.test(t.url || '')),
      ...allPages.filter((t) => !/^https?:\/\/(127\.0\.0\.1|localhost)\b/i.test(t.url || '')),
    ];
    if (!pages.length) return { ok: false, fallback: true };

    // 单窗口且缓存命中时，直接单次连接注入，跳过探测步骤
    if (pages.length === 1 && cachedCompareCdpWsUrl && pages[0].webSocketDebuggerUrl === cachedCompareCdpWsUrl) {
      const ws = await connectCdpWs(cachedCompareCdpWsUrl, 1800).catch(() => null);
      if (ws) {
        try {
          await ws.call('Runtime.evaluate', { expression: evalScript, returnByValue: true });
          ws.close();
          return { ok: true };
        } catch {
          ws.close();
          cachedCompareCdpWsUrl = '';
        }
      }
    }

    // 多窗口并行探测，优先命中聚焦且包含 git-branches 侧栏的宿主窗口
    const probes = await Promise.all(pages.map(async (page) => {
      let ws = null;
      try {
        ws = await connectCdpWs(page.webSocketDebuggerUrl, 1500);
        const probe = await ws.call('Runtime.evaluate', {
          expression: `(() => ({ has: !!Array.from(document.querySelectorAll('iframe')).find((f) => f.src && f.src.includes('git-branches')), focused: document.hasFocus() }))()`,
          returnByValue: true,
        });
        const val = probe?.result?.value || {};
        return { page, ws, has: Boolean(val.has), focused: Boolean(val.focused) };
      } catch {
        try { ws?.close(); } catch {}
        return { page, ws: null, has: false, focused: false };
      }
    }));

    const picked =
      probes.find((p) => p.ws && p.has && p.focused) ||
      probes.find((p) => p.ws && p.has) ||
      probes.find((p) => p.ws);

    let ok = false;
    if (picked?.ws) {
      try {
        await picked.ws.call('Runtime.evaluate', { expression: evalScript, returnByValue: true });
        cachedCompareCdpWsUrl = picked.page.webSocketDebuggerUrl;
        ok = true;
      } catch {
        cachedCompareCdpWsUrl = '';
      }
    }
    for (const p of probes) {
      try { p.ws?.close(); } catch {}
    }
    return ok ? { ok: true } : { ok: false, fallback: true };
  } catch {
    return { ok: false, fallback: true };
  }
}, 'POST');

app.run();
