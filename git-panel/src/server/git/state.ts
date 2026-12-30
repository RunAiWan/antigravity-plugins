import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { SILENT_POLL_CACHE_TTL_MS, detectMrModsName, findMrScriptPath, getSubmodulesState, parseGitStatusOutput, parseRepoSnapshotParts, parseWorktreePorcelain, readAllRefsOnce, readHeadAndGitDir, refineConflictStatus, resolveRepoRoot, runGit, worktreeOtherCache } from './core.js';
import { activeDepsClones, activeWorktreeCreates, detectMainBaseRef, discoverNodeModulesRelDirs, ensureExcludeNodeModules, getConflictFinishEvents, inspectWorktreeNodeModules, pathEntryExists, readWorktreeConflictMeta, readWorktreeNotesMap, resolveNodeModulesPath, resolveWorktreeGitDir, wtPathKey } from '../worktree/deps.js';
import { fsPath, samePath } from '../platform/runtime.js';
import { PROTECTED_REMOTE_BRANCHES } from '../gitlab/index.js';
import { schedulePrewarmWorktreeSessions } from '../worktree/session.js';
import { computeZentaoBindingsForRepo, getTaskSourceSummary, refreshDevCollabRelatedBugs, scheduleDevCollabRelatedBugsRefresh } from '../zentao/index.js';

export async function getWorktreesState(repoRoot, opts: any = {}) {
  const { stdout } = await runGit(repoRoot, ['worktree', 'list', '--porcelain']).catch(() => ({ stdout: '' }));
  const rawList = parseWorktreePorcelain(stdout);
  if (!rawList.length) return [];

  const mainRoot = rawList[0].path;
  const modsName = detectMrModsName(mainRoot, []);
  const mainDepRelDirs = discoverNodeModulesRelDirs(mainRoot, modsName);
  const hasSubWtNodeModules = rawList.some((wt, idx) => {
    if (idx === 0 || !existsSync(wt.path)) return false;
    return (mainDepRelDirs.length ? mainDepRelDirs : ['']).some((relDir) =>
      pathEntryExists(resolveNodeModulesPath(wt.path, relDir)),
    );
  });
  if (hasSubWtNodeModules) {
    ensureExcludeNodeModules(mainRoot, modsName);
  }

  const mainBase = opts.mainBase?.ref ? opts.mainBase : await detectMainBaseRef(mainRoot);
  const remoteShortSet = opts.remoteShortSet instanceof Set ? opts.remoteShortSet : null;
  const isSilentPoll = Boolean(opts.isSilentPoll);
  const activeNorm = resolve(repoRoot);
  const notesMap = readWorktreeNotesMap();
  const results = await Promise.all(
    rawList.map(async (wt) => {
      const exists = existsSync(wt.path);
      const isActive = samePath(wt.path, activeNorm);
      const wtKey = wtPathKey(wt.path);
      // 工作树仍在 worktree add / checkout 途中，跳过未就绪目录避免 git status 扫出大量假删除
      if (activeWorktreeCreates.has(wtKey)) return null;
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
            if (!isMerging) {
              unpushedCount = await runGit(wt.path, ['rev-list', '--count', `origin/${cMeta.targetEnv}..HEAD`])
                .then((r) => Number(r.stdout.trim()) || 0)
                .catch(() => 0);
            }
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
      const nmInfo = inspectWorktreeNodeModules(wt.path, mainRoot, modsName);
      return {
        ...wt,
        name: basename(wt.path),
        exists,
        isActive,
        shortHash,
        relTime,
        subject,
        hasNodeModules: nmInfo.hasNodeModules,
        hasDepsTargets: nmInfo.hasDepsTargets,
        depsDirs: nmInfo.depsDirs,
        isNodeModulesSymlink: nmInfo.isNodeModulesSymlink,
        nodeModulesMode: nmInfo.nodeModulesMode,
        depsCloning: activeDepsClones.has(wtKey),
        unpushedCount,
        isMergedToMain,
        isMerging,
        hasRemote,
        conflictTarget,
        remoteTempBranch,
        note: notesMap[wtKey] || '',
        ...statusInfo,
      };
    })
  );
  return results.filter(Boolean);
}

export async function getRepoState(workspaceInput, prevEtag = '', opts: any = {}): Promise<any> {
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
  const firstLogLine = String(logRes.stdout || '').split(/\r?\n/)[0] || '';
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
    hash.update('\0').update(`${wt.path}|${wt.branch}|${wt.shortHash}|${wt.changesCount}|${wt.conflictsCount}|${wt.unpushedCount}|${wt.isMergedToMain ? 1 : 0}|${wt.isMerging ? 1 : 0}|${wt.hasNodeModules ? 1 : 0}|${wt.nodeModulesMode || ''}|${wt.depsCloning ? 1 : 0}|${wt.prunable ? 1 : 0}|${wt.conflictTarget?.targetEnv || ''}|${wt.note || ''}`);
  }
  const mainRepoRoot = worktrees[0]?.path || repoRoot;
  const taskSource = getTaskSourceSummary();
  let ztBindings = computeZentaoBindingsForRepo(mainRepoRoot);
  const activeBranches = new Set<string>();
  if (currentBranch) activeBranches.add(currentBranch);
  for (const wt of worktrees) {
    if (wt?.branch) activeBranches.add(wt.branch);
  }
  if (refsInfo.localStdout) {
    for (const line of String(refsInfo.localStdout).split(/\r?\n/)) {
      const bn = line.split('\t')[0]?.trim();
      if (bn) activeBranches.add(bn);
    }
  }
  if (taskSource.activeProvider === 'devcollab') {
    if (opts.refreshBugs) {
      await refreshDevCollabRelatedBugs(ztBindings, activeBranches, { forceRefresh: true }).catch(() => {});
      ztBindings = computeZentaoBindingsForRepo(mainRepoRoot);
    } else {
      scheduleDevCollabRelatedBugsRefresh(ztBindings, activeBranches);
    }
  }
  const ztSig = Object.keys(ztBindings).sort().map((k) => {
    const b = ztBindings[k];
    const items = Array.isArray(b.items) && b.items.length ? b.items : [b];
    const itemsSig = items.map((it: any) => {
      const bugsSig = Array.isArray(it.relatedBugs)
        ? it.relatedBugs.map((bug: any) => `${bug.id}:${bug.rawState || bug.status || ''}:${bug.assigneeId || ''}`).join(',')
        : '';
      return `${it.key}:${it.status || ''}:${it.rawState || ''}:${it.statusLabel || ''}:${it.assigneeId || ''}:${it.title || ''}:${it.backendName || ''}:[${bugsSig}]`;
    }).join(';');
    return `${k}=(${itemsSig})`;
  }).join('|');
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
    conflictFinishEvents: getConflictFinishEvents(mainRepoRoot),
    ...parts,
  };
}
