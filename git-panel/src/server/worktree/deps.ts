import { execFile } from 'node:child_process';
import { constants as fsConstants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, promises as fsp, readdirSync, readFileSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fsPath, readJsonSafe, samePath, stripWinLongPrefix, uriToPath, writeJsonFileSafe } from '../platform/runtime.js';
import { NO_HOOKS_ARGS, detectMrModsName, getSubmodulePaths, getWorktreesBasic, inferMainRepoFromWorktreePath, readGitDirSyncFast, repoRootCache, runGit } from '../git/core.js';
import { getRepoState } from '../git/state.js';
import { PROTECTED_REMOTE_BRANCHES } from '../gitlab/index.js';
import { deleteWorkspaceProjectAndConversations, ensureConversationForWorkspace } from './session.js';
import { isOrcaHost } from '../orca/host.js';

export function pathEntryExists(targetPath) {
  try {
    lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeSlug(input) {
  const clean = String(input || '')
    .trim()
    .replace(/^origin\//, '')
    .replace(/[\\/:*?"<>|\s\x00-\x1f]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return (clean || 'wt').slice(0, 48);
}

export function resolveAutoWorktreePath(mainRepoRoot, rawSlug) {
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

const NODE_MODULES_SCAN_SKIP = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  'out',
  '.next',
  '.nuxt',
  '.cache',
  '.idea',
  '.vscode',
  'vendor',
  'logs',
  '__pycache__',
  '.venv',
  'venv',
]);

const discoveredNmDirsCache = new Map<string, { ts: number; dirs: string[] }>();

function toPosixRel(relPath: string): string {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/**
 * 自动发现仓库内已安装的 node_modules 所在相对目录（支持根目录、子模块及最多 2 层子目录如 frontend/web）
 * 返回值示例：['']（根目录）、['frontend/web']（Monorepo 子目录）、['', 'sub-pkg'] 等
 */
export function discoverNodeModulesRelDirs(
  rootDir: string,
  modsName = '',
  { bypassCache = false, maxDepth = 2 }: { bypassCache?: boolean; maxDepth?: number } = {},
): string[] {
  if (!rootDir || !existsSync(rootDir)) return [];
  const cacheKey = `${wtPathKey(rootDir)}|${toPosixRel(modsName)}|${maxDepth}`;
  const now = Date.now();
  const cached = discoveredNmDirsCache.get(cacheKey);
  const cacheTtlMs = process.platform === 'win32' ? 30000 : 5000;
  if (!bypassCache && cached && now - cached.ts < cacheTtlMs) {
    return cached.dirs.slice();
  }

  const found: string[] = [];
  const seen = new Set<string>();
  const addIfExists = (relDir: string) => {
    const clean = toPosixRel(relDir);
    const key = process.platform === 'win32' ? clean.toLowerCase() : clean;
    if (seen.has(key)) return;
    const nmAbs = clean ? join(rootDir, clean, 'node_modules') : join(rootDir, 'node_modules');
    if (pathEntryExists(nmAbs) && existsSync(nmAbs)) {
      seen.add(key);
      found.push(clean);
    }
  };

  addIfExists('');
  if (modsName) addIfExists(modsName);

  const scanDir = (relBase: string, depth: number) => {
    if (depth > maxDepth) return;
    const absBase = relBase ? join(rootDir, relBase) : rootDir;
    let entries: any[] = [];
    try {
      entries = readdirSync(absBase, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const name = String(ent.name || '');
      if (!name || name.startsWith('.') || NODE_MODULES_SCAN_SKIP.has(name)) continue;
      if (!ent.isDirectory()) continue;
      const childRel = relBase ? `${relBase}/${name}` : name;
      addIfExists(childRel);
      if (depth < maxDepth) {
        scanDir(childRel, depth + 1);
      }
    }
  };
  scanDir('', 1);

  discoveredNmDirsCache.set(cacheKey, { ts: now, dirs: found.slice() });
  return found;
}

export function resolveNodeModulesPath(rootDir: string, relDir: string): string {
  const clean = toPosixRel(relDir);
  return clean ? join(rootDir, clean, 'node_modules') : join(rootDir, 'node_modules');
}

export function inspectWorktreeNodeModules(wtPath: string, mainRepoRoot: string, modsName = '') {
  const expectedDirs = discoverNodeModulesRelDirs(mainRepoRoot, modsName);
  // 仅统计当前工作树分支上确实存在对应父目录的依赖目标
  const applicableDirs = expectedDirs.filter((relDir) => {
    if (!relDir) return true;
    return existsSync(join(wtPath, relDir));
  });

  // 主仓库无任何 node_modules 时，兜底检查工作树自身是否独立装了依赖
  const targetDirs = applicableDirs.length ? applicableDirs : discoverNodeModulesRelDirs(wtPath, modsName);
  if (!targetDirs.length) {
    return {
      hasDepsTargets: false,
      depsDirs: [] as string[],
      hasNodeModules: false,
      isNodeModulesSymlink: false,
      nodeModulesMode: '',
    };
  }

  let presentCount = 0;
  let anySymlink = false;
  let mode = '';
  for (const relDir of targetDirs) {
    const nmPath = resolveNodeModulesPath(wtPath, relDir);
    try {
      const st = lstatSync(fsPath(nmPath));
      const isSym = st.isSymbolicLink();
      const ok = existsSync(nmPath);
      if (!ok) continue;
      presentCount += 1;
      if (isSym) {
        anySymlink = true;
        mode = 'symlink';
      } else {
        const metaPath = join(nmPath, '.gb-deps-meta.json');
        let curMode = 'independent';
        if (existsSync(metaPath)) {
          try {
            const meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
            curMode = meta?.mode === 'cow' || meta?.mode === 'hardlink' ? meta.mode : 'cloned';
          } catch {
            curMode = 'cloned';
          }
        }
        if (!mode || mode === 'independent') mode = curMode;
      }
    } catch {}
  }

  const allPresent = presentCount === targetDirs.length && presentCount > 0;
  return {
    hasDepsTargets: true,
    depsDirs: targetDirs.filter(Boolean),
    hasNodeModules: allPresent,
    isNodeModulesSymlink: allPresent && anySymlink,
    nodeModulesMode: allPresent ? (anySymlink ? 'symlink' : mode) : '',
  };
}

// 将 node_modules 及本地同步项（无尾部斜杠）写入主仓库 .git/info/exclude，避免 symlink/本地文件被 Git 识别为未跟踪文件
export function ensureExcludeNodeModules(mainRepoRoot, modsName = '', extraEntries = []) {
  try {
    const excludeFile = join(mainRepoRoot, '.git', 'info', 'exclude');
    mkdirSync(dirname(excludeFile), { recursive: true });
    const existing = existsSync(excludeFile) ? readFileSync(excludeFile, 'utf-8') : '';
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    const entries = ['node_modules', ...extraEntries];
    if (modsName) entries.push(`${toPosixRel(modsName)}/node_modules`);
    for (const relDir of discoverNodeModulesRelDirs(mainRepoRoot, modsName)) {
      if (relDir) entries.push(`${relDir}/node_modules`);
    }
    const missing = [...new Set(entries)].filter((e) => e && !lines.includes(e));
    if (!missing.length) return;
    const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
    writeFileSync(excludeFile, `${existing}${prefix}${missing.join('\n')}\n`, 'utf-8');
  } catch {}
}

export const LOCAL_SYMLINK_DIRS = ['.agents', '.claude', '.gemini'];

export const LOCAL_COPY_FILES = ['.env.local', '.env.development.local', '.mcp.json'];

/**
 * 为 worktree 临时准备主仓库最新的 .jenkins.local.json（给未合入新 MR 脚本的老分支无感兜底）。
 * - 每次触发 Jenkins 构建前以主仓库为准同步最新令牌，换令牌永不过期；
 * - 若原本 worktree 不存在该文件，返回 cleanup() 在构建结束后自动清理临时副本，不留明文残留；
 * - 若脚本交互期间用户写入了新令牌导致副本内容变化，清理前自动回写主仓库，全分支共享。
 * - 全程使用 copyFileSync + fsPath，兼容 macOS / Windows（无需管理员软链权限）。
 */
export function prepareWorktreeJenkinsConfig(mainRepoRoot, wtPath): (() => void) | null {
  if (!mainRepoRoot || !wtPath || samePath(mainRepoRoot, wtPath)) return null;
  const src = join(mainRepoRoot, '.jenkins.local.json');
  const dst = join(wtPath, '.jenkins.local.json');
  const srcFs = fsPath(src);
  const dstFs = fsPath(dst);
  if (!existsSync(srcFs)) return null;

  let srcBuf: Buffer;
  try {
    srcBuf = readFileSync(srcFs);
  } catch {
    return null;
  }

  const existed = pathEntryExists(dstFs);
  if (existed) {
    // 若 worktree 原本已有手工拷贝的旧副本且不是软链，主仓库更新时自动刷新避免读到过期令牌
    try {
      const dstStat = lstatSync(dstFs);
      if (dstStat.isFile() && !dstStat.isSymbolicLink()) {
        const dstBuf = readFileSync(dstFs);
        const srcStat = statSync(srcFs);
        if (!dstBuf.equals(srcBuf) && srcStat.mtimeMs >= dstStat.mtimeMs) {
          copyFileSync(srcFs, dstFs);
        }
      }
    } catch {}
    return null;
  }

  try {
    copyFileSync(srcFs, dstFs);
    ensureExcludeNodeModules(mainRepoRoot, '', ['.jenkins.local.json']);
  } catch {
    return null;
  }

  return () => {
    try {
      if (!pathEntryExists(dstFs)) return;
      const dstStat = lstatSync(dstFs);
      if (!dstStat.isFile() || dstStat.isSymbolicLink()) return;
      const curBuf = readFileSync(dstFs);
      if (!curBuf.equals(srcBuf)) {
        // 构建期间脚本交互更新了令牌，回写主仓库唯一凭据文件
        try {
          writeFileSync(srcFs, curBuf);
        } catch {}
      }
      unlinkSync(dstFs);
    } catch {}
  };
}

export function syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath) {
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

export async function renameWithRetry(src, dst, retries = 4) {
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

export function removeSymlinkSync(target) {
  const p = fsPath(target);
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p);
  }
}

export async function removeDirFast(target) {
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
export async function cloneDirDarwinCow(src, dst) {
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
export function cloneDirLinuxCow(src, dst) {
  return new Promise((resolveDone) => {
    execFile('cp', ['-a', '--reflink=always', src, dst], { timeout: 180000, windowsHide: true }, (err) => resolveDone(!err));
  });
}

export function remapSymlinkTarget(rawTarget, srcRoot, dstRoot) {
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
export async function cloneDirZeroCopyTree(srcRoot, dstRoot, finalDstRoot = dstRoot) {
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
        const fatal: any = new Error(`clone unsupported: ${err.code}`);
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

  const queue: any[] = [{ type: 'dir', src: srcRoot, dst: dstRoot, depth: 0 }];
  let inFlight = 0;

  await new Promise<void>((resolveAll, rejectAll) => {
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

export const activeDepsClones = new Map();
export const activeWorktreeCreates = new Set<string>();
export const activeConflictFinishes = new Set<string>();
export const conflictFinishEvents = new Map<string, Map<string, any>>();
let conflictFinishEventSeq = 1;

const CONFLICT_EVENT_TERMINAL_TTL_MS = 120000;
const CONFLICT_EVENT_ACTIVE_TTL_MS = 300000;

export function wtPathKey(p) {
  const raw = stripWinLongPrefix(uriToPath(String(p || '')) || String(p || ''));
  const norm = resolve(raw).normalize('NFC');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function resolveConflictEventRepoKey(repoRoot) {
  if (!repoRoot) return '';
  const raw = stripWinLongPrefix(uriToPath(String(repoRoot)) || String(repoRoot));
  const inferred = inferMainRepoFromWorktreePath(raw);
  return wtPathKey(inferred || raw);
}

export function setConflictFinishEvent(repoRoot, targetEnv, patch: any = {}, startNew = false) {
  const env = String(targetEnv || '').trim();
  const repoKey = resolveConflictEventRepoKey(repoRoot);
  if (!repoKey || !env) return null;
  let envMap = conflictFinishEvents.get(repoKey);
  if (!envMap) {
    envMap = new Map();
    conflictFinishEvents.set(repoKey, envMap);
  }
  const now = Date.now();
  const prev = !startNew ? envMap.get(env) : null;
  const next = {
    id: prev?.id || `cf_${now}_${conflictFinishEventSeq++}`,
    targetEnv: env,
    sourceBranch: patch.sourceBranch !== undefined ? String(patch.sourceBranch) : (prev?.sourceBranch || ''),
    phase: patch.phase || prev?.phase || 'pushing',
    detail: patch.detail !== undefined ? String(patch.detail) : (prev?.detail || ''),
    mrUrl: patch.mrUrl !== undefined ? String(patch.mrUrl || '') : (prev?.mrUrl || ''),
    mrCreated: patch.mrCreated !== undefined ? Boolean(patch.mrCreated) : Boolean(prev?.mrCreated),
    tempBranch: patch.tempBranch !== undefined ? String(patch.tempBranch || '') : (prev?.tempBranch || ''),
    error: patch.error !== undefined ? String(patch.error || '') : (prev?.error || ''),
    startedAt: prev?.startedAt || now,
    updatedAt: now,
  };
  envMap.set(env, next);
  return next;
}

export function getConflictFinishEvents(repoRoot) {
  const repoKey = resolveConflictEventRepoKey(repoRoot);
  if (!repoKey) return [];
  const envMap = conflictFinishEvents.get(repoKey);
  if (!envMap || !envMap.size) return [];
  const now = Date.now();
  const list = [];
  for (const [env, ev] of envMap.entries()) {
    const isTerminal = ev.phase === 'done' || ev.phase === 'mr_fallback' || ev.phase === 'aborted' || ev.phase === 'error';
    const ttl = isTerminal ? CONFLICT_EVENT_TERMINAL_TTL_MS : CONFLICT_EVENT_ACTIVE_TTL_MS;
    if (now - ev.updatedAt > ttl) {
      envMap.delete(env);
      continue;
    }
    list.push({ ...ev });
  }
  if (!envMap.size) conflictFinishEvents.delete(repoKey);
  return list;
}

export function cancelActiveDepsClone(wtPath) {
  const key = wtPathKey(wtPath);
  const job = activeDepsClones.get(key);
  if (job) {
    job.cancelled = true;
    activeDepsClones.delete(key);
  }
}

export async function evictDirInBackground(target, trashParentDir = '') {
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

export async function stageCloneNodeModules(src, stagingParentDir, finalDstRoot = '') {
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

export async function cloneSingleNodeModules(src, dst, { preferSymlink = false, upgradeSymlink = false } = {}) {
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

export async function linkSharedNodeModules(mainRepoRoot, wtPath, modsName = '', options = {}) {
  let count = 0;
  let mode = '';
  let upgraded = false;
  let error = '';
  const relDirs = discoverNodeModulesRelDirs(mainRepoRoot, modsName, { bypassCache: true });
  if (!relDirs.length) {
    return { count: 0, mode: '', upgraded: false, error: '主仓库未检测到 node_modules' };
  }
  for (const relDir of relDirs) {
    const mainModules = resolveNodeModulesPath(mainRepoRoot, relDir);
    const wtBaseDir = relDir ? join(wtPath, relDir) : wtPath;
    const wtModules = resolveNodeModulesPath(wtPath, relDir);
    if (!existsSync(mainModules) || !existsSync(wtBaseDir)) continue;
    const res = await cloneSingleNodeModules(mainModules, wtModules, options);
    if (res.ok) {
      count += 1;
      if (!mode) mode = res.mode;
      if (res.upgraded) upgraded = true;
      // 将旧软链升级为实体克隆目录时，顺带清理对应目录下可能残留的旧构建缓存
      if (res.upgraded && relDir && existsSync(join(wtBaseDir, '.cache'))) {
        await removeDirFast(join(wtBaseDir, '.cache'));
      }
    } else if (!error && res.error) {
      error = res.error;
    }
  }
  if (count > 0 || relDirs.some((d) => pathEntryExists(resolveNodeModulesPath(wtPath, d)))) {
    ensureExcludeNodeModules(mainRepoRoot, modsName);
  }
  return { count, mode, upgraded, error };
}

export function unlinkOnlySymlinksInWorktree(wtPath, modsName = '', mainRepoRoot = '') {
  const relDirs = new Set<string>(['']);
  if (modsName) relDirs.add(toPosixRel(modsName));
  if (mainRepoRoot) {
    for (const d of discoverNodeModulesRelDirs(mainRepoRoot, modsName)) relDirs.add(d);
  }
  for (const d of discoverNodeModulesRelDirs(wtPath, modsName, { bypassCache: true })) relDirs.add(d);

  const candidates = [
    ...Array.from(relDirs).map((d) => resolveNodeModulesPath(wtPath, d)),
    ...LOCAL_SYMLINK_DIRS.map((d) => join(wtPath, d)),
  ];
  for (const target of candidates) {
    try {
      const st = lstatSync(fsPath(target));
      if (st.isSymbolicLink()) {
        removeSymlinkSync(target);
      }
    } catch {}
  }
}

export async function pruneStaleWorktreeRegistration(mainRepoRoot, targetWtPath = '') {
  if (!mainRepoRoot) return;
  await runGit(mainRepoRoot, ['worktree', 'prune', '--expire', 'now'], 30000).catch(() => {});
  if (!targetWtPath || existsSync(targetWtPath)) return;
  const stillListed = await getWorktreesBasic(mainRepoRoot)
    .then((list) => list.some((w) => samePath(w.path, targetWtPath)))
    .catch(() => false);
  if (!stillListed) return;
  // 若被 locked 标记导致普通 prune 跳过，先 unlock 再 prune，最后兜底 remove --force --force
  await runGit(mainRepoRoot, ['worktree', 'unlock', targetWtPath], 15000).catch(() => {});
  await runGit(mainRepoRoot, ['worktree', 'prune', '--expire', 'now'], 30000).catch(() => {});
  const stillAfterUnlock = await getWorktreesBasic(mainRepoRoot)
    .then((list) => list.some((w) => samePath(w.path, targetWtPath)))
    .catch(() => false);
  if (stillAfterUnlock) {
    await runGit(mainRepoRoot, ['worktree', 'remove', '--force', '--force', targetWtPath], 30000).catch(() => {});
    await runGit(mainRepoRoot, ['worktree', 'prune', '--expire', 'now'], 30000).catch(() => {});
  }
}

export async function removeWorktreeFast(mainRepoRoot, wtPath, modsName = '', subPaths = [], force = false) {
  if (!wtPath || !mainRepoRoot || samePath(wtPath, mainRepoRoot)) return { partialDirLocked: false };
  cancelActiveDepsClone(wtPath);
  const wtKey = process.platform === 'win32' ? resolve(wtPath).toLowerCase() : resolve(wtPath);
  repoRootCache.delete(wtKey);
  if (!existsSync(wtPath)) {
    await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
    return { partialDirLocked: false };
  }
  // 1. 先摘掉所有指向主仓库的软链/Junction（双保险，防后台删除触碰主仓库）
  unlinkOnlySymlinksInWorktree(wtPath, modsName, mainRepoRoot);
  // 2. 极速路径：rename 移出目录（~1ms）+ git worktree prune --expire now（~50ms）+ 后台静默清理（15s -> 0.15s，兼容 macOS/Windows/Linux）
  const trashPath = join(dirname(wtPath), `.gb-trash-wt-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    await renameWithRetry(wtPath, trashPath);
    await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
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
        await runGit(mainRepoRoot, ['worktree', 'prune', '--expire', 'now'], 30000).catch(() => {});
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

export async function cleanupWorktreeDepsAndLinks(wtPath, mainRepoRoot, modsName = '') {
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

export async function resolveWorktreeGitDir(wtPath) {
  const fast = readGitDirSyncFast(wtPath);
  if (fast) return fast;
  const { stdout } = await runGit(wtPath, ['rev-parse', '--git-dir']).catch(() => ({ stdout: '' }));
  const raw = stdout.trim();
  if (!raw) return '';
  return isAbsolute(raw) ? raw : join(wtPath, raw);
}

export async function readWorktreeConflictMeta(wtPath, knownGitDir = '') {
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

export async function writeWorktreeConflictMeta(wtPath, meta) {
  try {
    const gd = await resolveWorktreeGitDir(wtPath);
    if (!gd) return;
    writeFileSync(join(gd, 'gb-conflict-target.json'), JSON.stringify(meta), 'utf-8');
  } catch {}
}

export const WORKTREE_NOTES_FILE = join(homedir(), '.gemini', 'git-branches-worktree-notes.json');

export function readWorktreeNotesMap(): Record<string, string> {
  const data = readJsonSafe(WORKTREE_NOTES_FILE);
  const notes = data && typeof data === 'object' && data.notes && typeof data.notes === 'object'
    ? data.notes
    : {};
  return notes;
}

export function setWorktreeNote(wtPath: string, note: string): { ok: boolean; note: string } {
  const key = wtPathKey(wtPath);
  if (!key) return { ok: false, note: '' };
  const cleaned = String(note || '').replace(/\r?\n/g, ' ').trim().slice(0, 200);
  const raw = readJsonSafe(WORKTREE_NOTES_FILE, { bypassCache: true });
  const notes: Record<string, string> =
    raw && typeof raw === 'object' && raw.notes && typeof raw.notes === 'object'
      ? { ...raw.notes }
      : {};
  if (cleaned) {
    notes[key] = cleaned;
  } else {
    delete notes[key];
  }
  const ok = writeJsonFileSafe(WORKTREE_NOTES_FILE, { notes });
  return { ok, note: cleaned };
}

export function deleteWorktreeNote(wtPath: string): void {
  const key = wtPathKey(wtPath);
  if (!key) return;
  const raw = readJsonSafe(WORKTREE_NOTES_FILE, { bypassCache: true });
  if (!raw || typeof raw !== 'object' || !raw.notes || !(key in raw.notes)) return;
  const notes = { ...raw.notes };
  delete notes[key];
  writeJsonFileSafe(WORKTREE_NOTES_FILE, { notes });
}

export async function detectMainBaseRef(mainRoot) {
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

export async function getSubmoduleEntries(repoRoot) {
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

export function isDirNonEmpty(dirPath) {
  try {
    return existsSync(dirPath) && readdirSync(dirPath).some((n) => n !== '.git');
  } catch {
    return false;
  }
}

export async function repairSubmoduleOrigin(mainRepoRoot: string, wtPath: string, subPath: string): Promise<void> {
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

export async function initWorktreeSubmodules(mainRepoRoot, wtPath) {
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

export async function cleanupConflictWorktreeAfterMerge(wtPath, options: any = {}) {
  const worktrees = await getWorktreesBasic(wtPath);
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
  await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);

  // 1. 本地临时分支立即删除（毫秒级）；远端临时分支删除与 fetch --prune 延后放到后台异步执行，
  //    避免 3~6s 网络耗时阻塞切回主会话与 MR 面板即时翻绿，并错开 1.5s 防 Windows 下与主会话刷新的 .git 锁竞争
  const remoteDeleteBranches = [];
  for (const tempBranch of candidateTempBranches) {
    const hasLocalTemp = await runGit(mainRepoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${tempBranch}`])
      .then(() => true)
      .catch(() => false);
    if (hasLocalTemp) {
      await runGit(mainRepoRoot, ['branch', '-D', tempBranch]).catch(() => {});
    }
    if (options.deleteRemoteTemp) {
      remoteDeleteBranches.push(tempBranch);
    }
  }
  const needBackgroundFetchPrune = Boolean(options.fetchPruneInBackground);
  if (remoteDeleteBranches.length || needBackgroundFetchPrune) {
    const bgTimer = setTimeout(() => {
      (async () => {
        let shouldFetchPrune = needBackgroundFetchPrune;
        for (const tempBranch of remoteDeleteBranches) {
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
          shouldFetchPrune = true;
        }
        if (shouldFetchPrune) {
          await runGit(mainRepoRoot, ['fetch', 'origin', '--prune'], 30000).catch(() => {});
        }
      })().catch(() => {});
    }, 1500);
    if (typeof bgTimer.unref === 'function') bgTimer.unref();
  }

  // 在切回主会话之前先写入终态事件，确保主会话 MR 面板醒来的第一帧就能即时翻绿/弹提示
  let finishEventId = '';
  if (typeof options.beforeSessionSwitch === 'function') {
    try {
      const ev = options.beforeSessionSwitch(mainRepoRoot);
      if (ev?.id) finishEventId = String(ev.id);
    } catch {}
  }

  // 先查找/复用主工作区目标会话 ID 返回给前端，由前端先平滑切回主会话；
  // 延后 1.8s 再后台删除解冲突工作树的旧会话与旧项目，避免删除当前正激活的会话窗口导致 Antigravity 崩溃/白屏
  let returnConversationId = '';
  if (!isOrcaHost()) {
    try {
      const sess = await ensureConversationForWorkspace(returnWs, '', false, {
        mainRepoRoot,
        isMain: samePath(returnWs, mainRepoRoot),
      });
      returnConversationId = String(sess?.conversationId || '');
    } catch {}
  }

  if (!isOrcaHost()) {
    const deleteTimer = setTimeout(() => {
      deleteWorkspaceProjectAndConversations(wtPath, returnWs).catch(() => {});
    }, process.platform === 'win32' ? 2500 : 1800);
    if (typeof deleteTimer.unref === 'function') deleteTimer.unref();
  }

  const currentConvId = String(options.currentConversationId || '').trim();
  const willSwitchConversation = Boolean(
    options.canSwitchConversation
    && returnConversationId
    && returnConversationId !== currentConvId,
  );
  // 若前端即将直接 toggleConversation 切回主会话，当前解冲突窗口不会渲染 state，跳过耗时全量扫描；
  // 留在本窗口时复用其他工作树缓存，显著缩短切换耗时
  const state = willSwitchConversation
    ? null
    : await getRepoState(returnWs, '', { reuseOtherCache: true }).catch(() => null);
  return {
    switchedTo: returnWs,
    mainRepoRoot,
    returnConversationId,
    finishEventId,
    deletedConversationIds: [],
    skippedStateForSwitch: willSwitchConversation,
    state,
  };
}
