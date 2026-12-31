import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { SidecarApp } from 'sidecar_sdk';
import { NO_HOOKS_ARGS, detectMrModsName, fastForwardLocalBranch, fetchRemoteBranch, fileHasConflictMarkers, getSubmodulePaths, getWorktreesBasic, inferMainRepoFromWorktreePath, readHeadAndGitDir, resolveRepoRoot, runGit, stageAllExcludingSubmodules, worktreeOtherCache } from '../git/core.js';
import { activeConflictFinishes, activeDepsClones, activeWorktreeCreates, cleanupConflictWorktreeAfterMerge, cloneSingleNodeModules, deleteWorktreeNote, detectMainBaseRef, discoverNodeModulesRelDirs, ensureExcludeNodeModules, evictDirInBackground, initWorktreeSubmodules, linkSharedNodeModules, pathEntryExists, pruneStaleWorktreeRegistration, readWorktreeConflictMeta, removeWorktreeFast, renameWithRetry, resolveAutoWorktreePath, resolveNodeModulesPath, resolveWorktreeGitDir, sanitizeSlug, setConflictFinishEvent, setWorktreeNote, stageCloneNodeModules, syncLocalEnvAndAiConfigs, writeWorktreeConflictMeta, wtPathKey } from '../worktree/deps.js';
import { PROTECTED_REMOTE_BRANCHES, formatPushError, pushConflictWorktreeWithMrFallback } from '../gitlab/index.js';
import { buildDevCollabFixBugPrompt, computeZentaoBindingsForRepo, readTaskSourceConfig, resolveZentaoPromptForBranch, saveBranchZentaoBinding, saveBranchZentaoBindings, startDevCollabItem } from '../zentao/index.js';
import { deleteWorkspaceProjectAndConversations, ensureConversationForWorkspace, invalidateWorkspaceSessionCache, pruneOrphanWorktreeProjects } from '../worktree/session.js';
import { getRepoState, getWorktreesState } from '../git/state.js';
import { fsPath, runWithConcurrency, samePath, stripWinLongPrefix, uriToPath } from '../platform/runtime.js';
import { openWorktreeTarget } from '../platform/ide.js';
import { isOrcaHost, orcaAttachWorktree } from '../orca/host.js';

export function registerWorktreeRoutes(app: SidecarApp): void {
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
    const creatingWtKey = wtPathKey(wtPath);
    activeWorktreeCreates.add(creatingWtKey);
    const clearCreatingFlag = () => activeWorktreeCreates.delete(creatingWtKey);
    try {
    const wtParentDir = dirname(wtPath);
    mkdirSync(wtParentDir, { recursive: true });

    // macOS/Linux 提前并行启动主依赖目录的 CoW 零拷贝克隆（兼容根目录与 frontend/web 等子目录）；
    // Windows NTFS 硬链并发 I/O 会严重拖慢 git checkout/submodule，延后到 git 操作完成后再启动
    const preModsName = detectMrModsName(mainRepoRoot, []);
    const depRelDirs = linkDeps ? discoverNodeModulesRelDirs(mainRepoRoot, preModsName, { bypassCache: true }) : [];
    const primaryDepRelDir = depRelDirs[0] ?? null;
    const primaryMainModules = primaryDepRelDir !== null ? resolveNodeModulesPath(mainRepoRoot, primaryDepRelDir) : '';
    const primaryWtModules = primaryDepRelDir !== null ? resolveNodeModulesPath(wtPath, primaryDepRelDir) : '';
    let parallelCloneJob = null;
    if (linkDeps && process.platform !== 'win32' && primaryMainModules && existsSync(primaryMainModules)) {
      parallelCloneJob = {
        cancelled: false,
        promise: stageCloneNodeModules(primaryMainModules, wtParentDir, primaryWtModules),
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

    // 若目标路径（或其他工作树）存在目录已缺失但仍登记在 .git/worktrees 的残留记录，先清理防 worktree add 报 missing but already registered
    const hasMissingReg = worktrees.some((w) => samePath(w.path, wtPath) && !existsSync(w.path));
    if (hasMissingReg) {
      await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
    }

    try {
      await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', ...args], 60000);
    } catch (createErr) {
      const msg = String(createErr?.message || '');
      if (!existsSync(wtPath) && /missing but already registered worktree|already registered worktree/i.test(msg)) {
        await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
        const forceArgs = [args[0], args[1], '-f', ...args.slice(2)];
        try {
          await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', ...forceArgs], 60000);
        } catch (retryErr) {
          abortParallelClone();
          if (stashedCarry) {
            await runGit(repoRoot, ['stash', 'pop']).catch(() => {});
          }
          throw retryErr;
        }
      } else {
        abortParallelClone();
        if (stashedCarry) {
          await runGit(repoRoot, ['stash', 'pop']).catch(() => {});
        }
        throw createErr;
      }
    }

    await initWorktreeSubmodules(mainRepoRoot, wtPath).catch(() => {});

    let depsRes = { count: 0, mode: '', cloningInBackground: false };
    if (linkDeps) {
      const modsName = preModsName;
      ensureExcludeNodeModules(mainRepoRoot, modsName);
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      const remainingRelDirs = depRelDirs.slice(1);

      const applyStagedPrimary = async (staged) => {
        if (!staged || parallelCloneJob?.cancelled || !existsSync(wtPath) || primaryDepRelDir === null) {
          if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
          return { ok: false, mode: '' };
        }
        const wtBaseDir = primaryDepRelDir ? join(wtPath, primaryDepRelDir) : wtPath;
        if (!existsSync(wtBaseDir)) {
          if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
          return { ok: false, mode: '' };
        }
        if (staged.ok && staged.tmpDst && !pathEntryExists(primaryWtModules)) {
          try {
            await renameWithRetry(staged.tmpDst, primaryWtModules);
            return { ok: true, mode: staged.mode };
          } catch {
            evictDirInBackground(staged.tmpDst, wtParentDir);
          }
        }
        if (!pathEntryExists(primaryWtModules) && primaryMainModules && existsSync(primaryMainModules)) {
          try {
            symlinkSync(primaryMainModules, primaryWtModules, linkType);
            return { ok: true, mode: 'symlink' };
          } catch {}
        }
        return { ok: false, mode: '' };
      };

      const cloneRemainingDeps = async (jobRef = null) => {
        for (const relDir of remainingRelDirs) {
          if (jobRef?.cancelled) break;
          const srcNm = resolveNodeModulesPath(mainRepoRoot, relDir);
          const dstBase = relDir ? join(wtPath, relDir) : wtPath;
          const dstNm = resolveNodeModulesPath(wtPath, relDir);
          if (existsSync(srcNm) && existsSync(dstBase)) {
            const subRes = await cloneSingleNodeModules(srcNm, dstNm);
            if (subRes.ok) {
              depsRes.count += 1;
              if (!depsRes.mode) depsRes.mode = subRes.mode;
            }
          }
        }
      };

      if (process.platform === 'win32') {
        // Windows 融合优化：1ms Junction 秒建共享依赖（零磁盘 I/O 与 Defender 扫盘），配合终端自动注入 Webpack 5 快照与缓存隔离补丁
        const winRes = await linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { preferSymlink: true });
        depsRes.count = winRes.count;
        depsRes.mode = winRes.mode;
      } else {
        if (!parallelCloneJob && primaryMainModules && existsSync(primaryMainModules)) {
          parallelCloneJob = {
            cancelled: false,
            promise: stageCloneNodeModules(primaryMainModules, wtParentDir, primaryWtModules),
          };
        }
        if (parallelCloneJob) {
          const raceRes: any = await Promise.race([
            parallelCloneJob.promise.then((staged) => ({ done: true, staged })),
            new Promise((r) => setTimeout(() => r({ done: false }), 1500)),
          ]);
          if (raceRes.done) {
            const applied = await applyStagedPrimary(raceRes.staged);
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
                await applyStagedPrimary(staged);
                await cloneRemainingDeps(jobRef);
              })
              .catch(() => {})
              .finally(() => {
                if (activeDepsClones.get(key) === jobRef) activeDepsClones.delete(key);
              });
          }
        }
        if (!depsRes.cloningInBackground && remainingRelDirs.length) {
          await cloneRemainingDeps();
        }
      }
    }
    syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath);

    let carryTip = '';
    if (stashedCarry) {
      try {
        await runGit(wtPath, ['stash', 'pop']);
        carryTip = ' · 已带入改动';
      } catch {
        carryTip = '（改动恢复有冲突，请检查）';
      }
    }

    const createdBranch = (mode !== 'detach' && !autoDetachedTip && label && !label.startsWith('detached @')) ? label : '';
    let ztBoundTip = '';
    const incomingItems = Array.isArray(data.zentaoItems) && data.zentaoItems.length
      ? data.zentaoItems
      : (data.zentaoItem && typeof data.zentaoItem === 'object' ? [data.zentaoItem] : []);
    if (createdBranch && incomingItems.length) {
      const boundItems = await saveBranchZentaoBindings({
        mainRepoRoot,
        branch: createdBranch,
        worktreePath: wtPath,
        items: incomingItems,
      }).catch(() => []);
      if (boundItems.length === 1) {
        ztBoundTip = ` · 绑定 ${boundItems[0].displayId || `#${boundItems[0].id}`}`;
      } else if (boundItems.length > 1) {
        ztBoundTip = ` · 绑定 ${boundItems[0].displayId || `#${boundItems[0].id}`} 等 ${boundItems.length} 项`;
      }
    }

    let sessionInfo = null;
    const triggerTaskPlan = Boolean(data.triggerTaskPlan);
    const planExtraContext = String(data.planExtraContext || '').trim().slice(0, 12000);
    const planExtraDocs = Array.isArray(data.planExtraDocs) ? data.planExtraDocs.slice(0, 8) : [];
    if (data.openSession !== false && !isOrcaHost()) {
      sessionInfo = await ensureConversationForWorkspace(wtPath, label, false, {
        mainRepoName: basename(mainRepoRoot),
        isMain: false,
        isConflict: false,
        resolveInitialPrompt: (triggerTaskPlan && createdBranch)
          ? () => resolveZentaoPromptForBranch(mainRepoRoot, createdBranch, wtPath, '', planExtraContext, planExtraDocs)
          : undefined,
      }).catch(() => null);
    }

    clearCreatingFlag();
    const state = await getRepoState(repoRoot, '', { reuseOtherCache: true });
    const wtName = basename(wtPath);
    const labelTip = label && label !== wtName ? ` (${label})` : '';
    const depsTip = depsRes.cloningInBackground
      ? ' · 后台克隆依赖'
      : depsRes.count > 0
        ? (depsRes.mode === 'symlink' ? ' · 已共享依赖' : ' · 已克隆依赖')
        : '';
    const ztPromptTip = sessionInfo?.zentaoPrompted ? ' · 已触发计划' : '';
    return {
      ok: true,
      message: `已创建工作树 ${wtName}${labelTip}${ztBoundTip}${depsTip}${autoDetachedTip}${carryTip}${ztPromptTip}`,
      worktreePath: wtPath,
      branch: createdBranch || '',
      projectId: sessionInfo?.projectId || '',
      conversationId: sessionInfo?.conversationId || '',
      state,
    };
    } finally {
      clearCreatingFlag();
    }
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/worktree/read-doc-file', async (data) => {
  try {
    const rawPaths = Array.isArray(data?.paths) ? data.paths : (data?.path ? [data.path] : []);
    const docs: any[] = [];
    for (const raw of rawPaths.slice(0, 8)) {
      const s = String(raw || '').trim().replace(/^["']|["']$/g, '');
      if (!s) continue;
      const abs = stripWinLongPrefix(uriToPath(s));
      const fp = fsPath(abs);
      if (!abs || !existsSync(fp)) continue;
      const st = statSync(fp);
      if (!st.isFile()) continue;
      const name = basename(abs);
      if (st.size > 512 * 1024) {
        docs.push({ name, path: abs, size: st.size, content: '', isBinary: true });
        continue;
      }
      const buf = readFileSync(fp);
      const isBinary = buf.subarray(0, Math.min(buf.length, 4096)).includes(0);
      if (isBinary) {
        docs.push({ name, path: abs, size: st.size, content: '', isBinary: true });
      } else {
        const text = buf.toString('utf-8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
        docs.push({
          name,
          path: abs,
          size: st.size,
          content: text.slice(0, 24000),
          truncated: text.length > 24000,
          isBinary: false,
        });
      }
    }
    return { ok: true, docs };
  } catch (err) {
    return { ok: false, error: err?.message || '读取本地文档失败' };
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
      const rmDepDirs = discoverNodeModulesRelDirs(mainRepoRoot, modsName);
      if ((rmDepDirs.length ? rmDepDirs : ['']).some((d) => pathEntryExists(resolveNodeModulesPath(wtPath, d)))) {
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
      if (rmRes) deleteWorktreeNote(wtPath);
      if (rmRes?.partialDirLocked) {
        lockedTip = '（目录被占用，关终端后可清理）';
      }
    } else {
      await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
    }
    worktreeOtherCache.delete(wtPathKey(wtPath));

    const wtName = basename(wtPath);
    let deletedLocal = false;
    let deletedRemote = false;
    let extraNote = '';
    if ((deleteBranch || deleteRemote) && effectiveBranch && !PROTECTED_REMOTE_BRANCHES.has(effectiveBranch)) {
      const hasLocalBranch = await runGit(mainRepoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${effectiveBranch}`])
        .then(() => true)
        .catch(() => false);
      if (hasLocalBranch) {
        try {
          await runGit(mainRepoRoot, ['branch', (force || isMergedToMainOrHead) ? '-D' : '-d', effectiveBranch]);
          deletedLocal = true;
        } catch (bErr) {
          if (!force && /not fully merged/i.test(bErr.message || '')) {
            extraNote += '（本地分支未合入，已保留）';
          } else {
            extraNote += `（删本地分支失败：${bErr.message || '未知错误'}）`;
          }
        }
      }
      if (deleteRemote) {
        try {
          await runGit(mainRepoRoot, ['push', 'origin', '--delete', effectiveBranch], 30000);
          deletedRemote = true;
        } catch (remoteErr) {
          if (/remote ref does not exist/i.test(remoteErr.message || '')) {
            extraNote += '（远端无此分支）';
          } else {
            extraNote += `（删远端分支失败：${remoteErr.message}）`;
          }
        }
      }
    }

    const sameBranchName = effectiveBranch && effectiveBranch.toLowerCase() === wtName.toLowerCase();
    let removeMsg = `已移除工作树 ${wtName}`;
    if (deletedLocal && deletedRemote) {
      removeMsg = sameBranchName
        ? `已移除工作树及本地/远端分支 ${wtName}`
        : `已移除工作树 ${wtName}，并删本地/远端分支 ${effectiveBranch}`;
    } else if (deletedLocal) {
      removeMsg = sameBranchName
        ? `已移除工作树及本地分支 ${wtName}`
        : `已移除工作树 ${wtName}，并删本地分支 ${effectiveBranch}`;
    } else if (deletedRemote) {
      removeMsg = sameBranchName
        ? `已移除工作树及远端分支 ${wtName}`
        : `已移除工作树 ${wtName}，并删远端分支 ${effectiveBranch}`;
    }

    const sessionCleanup = isOrcaHost()
      ? { deletedProjectIds: [] as string[], deletedConversationIds: [] as string[] }
      : await deleteWorkspaceProjectAndConversations(wtPath, mainRepoRoot).catch((err) => {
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
      message: `${removeMsg}${extraNote}${lockedTip}`,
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
    await runGit(repoRoot, ['worktree', 'prune', '--expire', 'now']);
    const orphanRes = isOrcaHost()
      ? { removedProjects: 0, removedConversations: 0 }
      : await pruneOrphanWorktreeProjects().catch(() => ({ removedProjects: 0, removedConversations: 0 }));
    const state = await getRepoState(repoRoot);
    const orphanTip = orphanRes.removedProjects > 0
      ? `（含 ${orphanRes.removedProjects} 个残留项目）`
      : '';
    return { ok: true, message: `已清理失效工作树${orphanTip}`, state };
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
      return { ok: true, message: '没有可清理的已合入工作树', cleanedCount: 0, deletedConversationIds: [], state };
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
          deleteWorktreeNote(wt.path);
        } catch {
          continue;
        }
      } else {
        await pruneStaleWorktreeRegistration(mainRepoRoot, wt.path);
      }

      if (wt.branch && !PROTECTED_REMOTE_BRANCHES.has(wt.branch)) {
        await runGit(mainRepoRoot, ['branch', '-d', wt.branch]).catch(() => {});
      }
      const cleanup = isOrcaHost()
        ? { deletedProjectIds: [] as string[], deletedConversationIds: [] as string[] }
        : await deleteWorkspaceProjectAndConversations(wt.path, mainRepoRoot).catch(() => ({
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
      message: cleanedCount > 0 ? `已清理 ${cleanedCount} 个已合入工作树` : '未清理（存在未提交改动）',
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
      return { ok: true, cloningInBackground: true, message: '正在后台克隆依赖，请稍候' };
    }

    const jobRef = { cancelled: false };
    const workPromise = linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { upgradeSymlink: true });
    const raceRes: any = await Promise.race([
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
        message: '正在后台克隆依赖…',
        state,
      };
    }

    const depsRes = raceRes.depsRes;
    if (depsRes.count === 0 && depsRes.error) {
      return { ok: false, error: depsRes.error };
    }
    const state = await getRepoState(repoRoot);
    let msg = '无需克隆（无依赖或已是实体目录）';
    if (depsRes.count > 0) {
      if (depsRes.mode === 'cow') {
        msg = depsRes.upgraded ? '已升级为零拷贝依赖' : '已零拷贝克隆依赖';
      } else if (depsRes.mode === 'hardlink') {
        msg = depsRes.upgraded ? '已升级为硬链依赖' : '已硬链克隆依赖';
      } else {
        msg = '已共享主仓库依赖';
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

app.api('/api/worktree/open', async (data) => {
  try {
    const wtPath = String(data.worktreePath || '').trim();
    const target = String(data.target || 'finder').trim();
    const ideId = String(data.ideId || '').trim();
    const message = await openWorktreeTarget(wtPath, target, ideId);
    return { ok: true, message };
  } catch (err) {
    return { ok: false, error: err.message };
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
    const taskKey = String(data.taskKey || '').trim();
    const promptOnly = Boolean(data.promptOnly);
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
    if (promptOnly) {
      const promptMeta = (triggerTaskPlan && effectiveBranch)
        ? await resolveZentaoPromptForBranch(mainRepoRoot, effectiveBranch, wtPath, taskKey)
        : null;
      if (!promptMeta?.prompt) {
        return { ok: false, error: '未能生成该任务的计划提示词（任务可能已完成或状态已变更）', timingMs: Date.now() - startedAt };
      }
      return {
        ok: true,
        prompt: promptMeta.prompt,
        title: promptMeta.title,
        item: promptMeta.item,
        timingMs: Date.now() - startedAt,
      };
    }
    if (isOrcaHost()) {
      const mode: 'open' | 'new-thread' = forceNew || triggerTaskPlan ? 'new-thread' : 'open';
      const planExtraContext = String(data.planExtraContext || '').trim().slice(0, 12000);
      const planExtraDocs = Array.isArray(data.planExtraDocs) ? data.planExtraDocs.slice(0, 8) : [];
      let planPrompt = '';
      if (triggerTaskPlan && effectiveBranch && !cMeta) {
        try {
          const promptMeta = await resolveZentaoPromptForBranch(
            mainRepoRoot,
            effectiveBranch,
            wtPath,
            taskKey,
            planExtraContext,
            planExtraDocs,
          );
          if (promptMeta?.prompt) planPrompt = promptMeta.prompt;
        } catch {}
      }
      const attached = await orcaAttachWorktree({
        worktreePath: wtPath,
        mainRepoRoot,
        mode,
        prompt: planPrompt,
        conflict: Boolean(cMeta),
      }).catch((err: any) => ({ ok: false, linked: false, workspaceId: '', error: err?.message || String(err) }));
      return {
        ok: true,
        conversationId: '',
        workspaceId: attached.workspaceId || '',
        orcaLinked: Boolean(attached.linked),
        timingMs: Date.now() - startedAt,
        message: attached.ok && attached.linked
          ? (mode === 'new-thread' ? '已在 Orca 对应分支中新建会话' : '已切入 Orca 对应分支树工作区')
          : '已切换工作区（未匹配到 Orca 项目，仅切换本面板视图）',
      };
    }
    const info = await ensureConversationForWorkspace(wtPath, effectiveBranch, forceNew, {
      mainRepoName: basename(mainRepoRoot),
      isMain,
      isConflict: Boolean(cMeta),
      bypassCache,
      resolveInitialPrompt: (triggerTaskPlan && !cMeta && effectiveBranch)
        ? () => resolveZentaoPromptForBranch(mainRepoRoot, effectiveBranch, wtPath, taskKey)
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

app.api('/api/worktree/fix-bug', async (data) => {
  const startedAt = Date.now();
  try {
    const wtPath = String(data.worktreePath || data.workspace || '').trim();
    const bugs = Array.isArray(data.bugs) ? data.bugs : (data.bug ? [data.bug] : []);
    if (!bugs.length) {
      return { ok: false, error: '未指定要修复的缺陷' };
    }
    const branch = String(data.branch || '').trim();
    const taskBinding = data.taskBinding || null;
    const promptOnly = Boolean(data.promptOnly);
    let effectiveBranch = branch;
    if (!effectiveBranch && wtPath && existsSync(wtPath)) {
      const head = await readHeadAndGitDir(wtPath).catch(() => null);
      if (head?.currentBranch && head.currentBranch !== 'HEAD') {
        effectiveBranch = head.currentBranch;
      }
    }

    // 点击「解决 Bug」时自动将对应研发协作平台缺陷流转为「修复中」（in_progress），不阻塞后续指令发送
    let effectiveBugs = bugs;
    const tsCfg = readTaskSourceConfig();
    if (tsCfg.provider === 'devcollab' && tsCfg.devcollab?.baseUrl && tsCfg.devcollab?.token) {
      const startedMap = new Map<string, any>();
      await runWithConcurrency(bugs, 4, async (bug) => {
        const bugId = String(bug?.id || '').trim();
        if (!bugId) return;
        const startRes = await startDevCollabItem(
          tsCfg.devcollab,
          { ...bug, type: 'bug' },
          '开始修复缺陷',
          { workspace: wtPath, branch: effectiveBranch },
        ).catch(() => null);
        if (startRes?.ok && startRes.patchedFields) {
          startedMap.set(bugId, startRes.patchedFields);
        }
      });
      if (startedMap.size > 0) {
        effectiveBugs = bugs.map((bug) => {
          const patched = startedMap.get(String(bug?.id || '').trim());
          return patched ? { ...bug, ...patched } : bug;
        });
      }
    }

    const hintedMain = String(data.mainRepoRoot || '').trim();
    let mainRepoRoot = hintedMain && existsSync(hintedMain)
      ? hintedMain
      : (wtPath && existsSync(wtPath) ? inferMainRepoFromWorktreePath(wtPath) : '');
    if (!mainRepoRoot && wtPath && existsSync(wtPath)) {
      const worktrees = await getWorktreesBasic(wtPath).catch(() => []);
      mainRepoRoot = worktrees[0]?.path || wtPath;
    }
    const freshBindings = mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : undefined;

    const built = buildDevCollabFixBugPrompt({
      bugs: effectiveBugs,
      branch: effectiveBranch,
      worktreePath: wtPath,
      taskBinding,
    });
    if (promptOnly) {
      return {
        ok: true,
        title: built.title,
        prompt: built.prompt,
        codes: built.codes,
        bindings: freshBindings,
        timingMs: Date.now() - startedAt,
      };
    }
    if (!wtPath || !existsSync(wtPath)) {
      return { ok: false, error: '工作树目录不存在' };
    }
    if (isOrcaHost()) {
      const codeLabel = built.codes.join('、');
      return {
        ok: true,
        title: built.title,
        prompt: built.prompt,
        codes: built.codes,
        bindings: freshBindings,
        timingMs: Date.now() - startedAt,
        message: `已生成 ${codeLabel} 缺陷修复指令`,
      };
    }
    const isMain = typeof data.isMain === 'boolean' ? data.isMain : samePath(wtPath, mainRepoRoot);
    const info = await ensureConversationForWorkspace(wtPath, effectiveBranch, true, {
      mainRepoName: basename(mainRepoRoot),
      isMain,
      isConflict: false,
      bypassCache: true,
      resolveInitialPrompt: async () => ({
        title: built.title,
        prompt: built.prompt,
        item: effectiveBugs[0],
      }),
    });
    const codeLabel = built.codes.join('、');
    return {
      ok: true,
      ...info,
      codes: built.codes,
      prompt: built.prompt,
      bindings: freshBindings,
      timingMs: Date.now() - startedAt,
      message: `已为该工作树新建会话并触发 ${codeLabel} 缺陷修复${built.skillName ? `（${built.skillName}）` : ''}`,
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
      const sessionInfo = data.openSession !== false && !isOrcaHost()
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
    // 若工作树目录已缺失但仍残留在 .git/worktrees 注册表中（prunable / locked），创建前先彻底清理
    if ((existingWt && !existsSync(wtPath)) || worktrees.some((w) => !w.exists)) {
      await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
    }
    const wtParentDir = dirname(wtPath);
    mkdirSync(wtParentDir, { recursive: true });

    const preModsName = detectMrModsName(mainRepoRoot, []);
    const depRelDirs = discoverNodeModulesRelDirs(mainRepoRoot, preModsName, { bypassCache: true });
    const primaryDepRelDir = depRelDirs[0] ?? null;
    const primaryMainModules = primaryDepRelDir !== null ? resolveNodeModulesPath(mainRepoRoot, primaryDepRelDir) : '';
    const primaryWtModules = primaryDepRelDir !== null ? resolveNodeModulesPath(wtPath, primaryDepRelDir) : '';
    let parallelCloneJob = null;
    if (process.platform !== 'win32' && primaryMainModules && existsSync(primaryMainModules)) {
      parallelCloneJob = {
        cancelled: false,
        promise: stageCloneNodeModules(primaryMainModules, wtParentDir, primaryWtModules),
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
      const msg = String(addErr?.message || '');
      if (!existsSync(wtPath) && /missing but already registered worktree|already registered worktree/i.test(msg)) {
        await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
        try {
          await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, '-c', 'checkout.workers=0', 'worktree', 'add', '-f', '--detach', wtPath, `origin/${targetEnv}`], 60000);
        } catch (retryErr) {
          abortParallelClone();
          throw retryErr;
        }
      } else {
        abortParallelClone();
        throw addErr;
      }
    }
    await initWorktreeSubmodules(mainRepoRoot, wtPath).catch(() => {});
    const modsName = preModsName;
    ensureExcludeNodeModules(mainRepoRoot, modsName);
    if (process.platform === 'win32') {
      await linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { preferSymlink: true });
    } else {
      const remainingRelDirs = depRelDirs.slice(1);
      const applyStagedPrimary = async (staged) => {
        if (!staged || parallelCloneJob?.cancelled || !existsSync(wtPath) || primaryDepRelDir === null) {
          if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
          return { ok: false, mode: '' };
        }
        const wtBaseDir = primaryDepRelDir ? join(wtPath, primaryDepRelDir) : wtPath;
        if (!existsSync(wtBaseDir)) {
          if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
          return { ok: false, mode: '' };
        }
        if (staged.ok && staged.tmpDst && !pathEntryExists(primaryWtModules)) {
          try {
            await renameWithRetry(staged.tmpDst, primaryWtModules);
            return { ok: true, mode: staged.mode };
          } catch {
            evictDirInBackground(staged.tmpDst, wtParentDir);
          }
        }
        if (!pathEntryExists(primaryWtModules) && primaryMainModules && existsSync(primaryMainModules)) {
          try {
            symlinkSync(primaryMainModules, primaryWtModules, 'dir');
            return { ok: true, mode: 'symlink' };
          } catch {}
        }
        return { ok: false, mode: '' };
      };
      const cloneRemainingDeps = async (jobRef = null) => {
        for (const relDir of remainingRelDirs) {
          if (jobRef?.cancelled) break;
          const srcNm = resolveNodeModulesPath(mainRepoRoot, relDir);
          const dstBase = relDir ? join(wtPath, relDir) : wtPath;
          const dstNm = resolveNodeModulesPath(wtPath, relDir);
          if (existsSync(srcNm) && existsSync(dstBase)) {
            await cloneSingleNodeModules(srcNm, dstNm);
          }
        }
      };

      let cloningInBackground = false;
      if (parallelCloneJob) {
        const raceRes: any = await Promise.race([
          parallelCloneJob.promise.then((staged) => ({ done: true, staged })),
          new Promise((r) => setTimeout(() => r({ done: false }), 1500)),
        ]);
        if (raceRes.done) {
          await applyStagedPrimary(raceRes.staged);
        } else {
          const jobRef = parallelCloneJob;
          const key = wtPathKey(wtPath);
          activeDepsClones.set(key, jobRef);
          cloningInBackground = true;
          jobRef.promise
            .then(async (staged) => {
              await applyStagedPrimary(staged);
              await cloneRemainingDeps(jobRef);
            })
            .catch(() => {})
            .finally(() => {
              if (activeDepsClones.get(key) === jobRef) activeDepsClones.delete(key);
            });
        }
      }
      if (!cloningInBackground && remainingRelDirs.length) {
        await cloneRemainingDeps();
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
    const sessionInfo = data.openSession !== false && !isOrcaHost()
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

app.api('/api/worktree/conflict-finish', async (data) => {
  let activeWtPath = '';
  let activeTargetEnv = '';
  let lockKey = '';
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
    lockKey = wtPathKey(wtPath);
    if (activeConflictFinishes.has(lockKey)) {
      return { ok: false, error: `目标分支 ${targetEnv} 正在合并推送中，请勿重复操作` };
    }
    activeConflictFinishes.add(lockKey);
    activeWtPath = wtPath;
    activeTargetEnv = targetEnv;

    const gd = await resolveWorktreeGitDir(wtPath);
    let committedMerge = false;
    if (gd && existsSync(join(gd, 'MERGE_HEAD'))) {
      setConflictFinishEvent(wtPath, targetEnv, {
        phase: 'committing',
        detail: `正在暂存并完成 ${targetEnv} 合并提交，随后推送并销毁临时工作树…`,
      }, true);
      // 允许在合并冲突已清零时一步完成：校验无冲突标记 → 自动暂存 → 完成合并提交 → 推送并销毁
      const { stdout: unmergedOut } = await runGit(wtPath, ['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }));
      const unmergedList = unmergedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const stillConflicted = unmergedList.filter((rel) => fileHasConflictMarkers(join(wtPath, rel)));
      if (stillConflicted.length) {
        const errMsg = `仍有 ${stillConflicted.length} 个文件存在未解决的冲突标记（${stillConflicted[0]}），请先解决后再完成合并`;
        setConflictFinishEvent(wtPath, targetEnv, { phase: 'error', detail: errMsg, error: errMsg });
        return { ok: false, error: errMsg };
      }
      await stageAllExcludingSubmodules(wtPath);
      const customMsg = String(data.message || '').trim();
      const mergeMsgPath = join(gd, 'MERGE_MSG');
      const hasMergeMsg = existsSync(mergeMsgPath) && Boolean(readFileSync(mergeMsgPath, 'utf-8').trim());
      const commitArgs = customMsg
        ? ['commit', '-m', customMsg]
        : (hasMergeMsg ? ['commit', '--no-edit'] : ['commit', '-m', `Merge branch into ${targetEnv}`]);
      await runGit(wtPath, commitArgs, 60000);
      committedMerge = true;
    } else {
      setConflictFinishEvent(wtPath, targetEnv, {
        phase: 'pushing',
        detail: `正在推送并合入 origin/${targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`,
      }, true);
    }
    const stRes = await runGit(wtPath, ['status', '--porcelain=v1']).catch(() => ({ stdout: '' }));
    if (stRes.stdout.trim()) {
      const errMsg = committedMerge
        ? '已完成合并提交，但工作树仍有其他未提交更改，请先提交或清理后再推送'
        : '工作树存在未提交更改，请先提交或清理后再推送';
      setConflictFinishEvent(wtPath, targetEnv, { phase: 'error', detail: errMsg, error: errMsg });
      const state = committedMerge ? await getRepoState(wtPath).catch(() => null) : null;
      return {
        ok: false,
        error: errMsg,
        ...(state ? { state } : {}),
      };
    }

    setConflictFinishEvent(wtPath, targetEnv, {
      phase: 'pushing',
      detail: `正在推送并合入 origin/${targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`,
    });
    const pushRes = await pushConflictWorktreeWithMrFallback(wtPath, targetEnv);
    const isMrFallbackOnly = Boolean(pushRes.usedMrFallback && !pushRes.mrMerged);
    setConflictFinishEvent(wtPath, targetEnv, {
      phase: 'cleaning',
      detail: isMrFallbackOnly
        ? `已推送至临时分支 ${pushRes.tempBranch}，正在销毁临时工作树并切回主仓…`
        : `已合入 origin/${targetEnv}，正在销毁临时工作树并切回 MR 面板…`,
      mrUrl: pushRes.mrUrl || '',
      mrCreated: Boolean(pushRes.mrCreated),
      tempBranch: pushRes.tempBranch || '',
    });
    const buildFinalMsg = (hasCleaned) => (
      pushRes.alreadyMerged
        ? `提交已在 origin/${targetEnv} 中${hasCleaned ? '，已销毁工作树' : ''}`
        : pushRes.usedMrFallback
          ? (pushRes.mrMerged
              ? `已自动建 MR 合入 ${targetEnv}${hasCleaned ? ' 并销毁工作树' : ''}`
              : `已推送至 ${pushRes.tempBranch}${hasCleaned ? ' 并销毁工作树' : ''}，请在 GitLab 完成 MR → ${targetEnv}`)
          : `已合入 origin/${targetEnv}${hasCleaned ? ' 并销毁工作树' : ''}`
    );
    const cleaned = await cleanupConflictWorktreeAfterMerge(wtPath, {
      tempBranch: pushRes.tempBranch || '',
      deleteRemoteTemp: Boolean(!pushRes.usedMrFallback || pushRes.mrMerged),
      fetchPruneInBackground: Boolean(pushRes.needsBackgroundFetchPrune),
      canSwitchConversation: Boolean(data.canSwitchConversation),
      currentConversationId: String(data.currentConversationId || '').trim(),
      beforeSessionSwitch: (mainRoot) => setConflictFinishEvent(mainRoot || wtPath, targetEnv, {
        phase: isMrFallbackOnly ? 'mr_fallback' : 'done',
        detail: buildFinalMsg(true),
        mrUrl: pushRes.mrUrl || '',
        mrCreated: Boolean(pushRes.mrCreated),
        tempBranch: pushRes.tempBranch || '',
        error: pushRes.mrError || '',
      }),
    });
    if (!cleaned && pushRes.needsBackgroundFetchPrune) {
      const fetchCwd = inferMainRepoFromWorktreePath(wtPath) || wtPath;
      const t = setTimeout(() => {
        runGit(fetchCwd, ['fetch', 'origin', '--prune'], 30000).catch(() => {});
      }, 1500);
      if (typeof t.unref === 'function') t.unref();
    }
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
        finishEventId: cleaned.finishEventId || '',
        returnConversationId: cleaned.returnConversationId || '',
        message: buildFinalMsg(true),
        switchedTo: cleaned.switchedTo,
        mainRepoRoot: cleaned.mainRepoRoot,
        deletedConversationIds: cleaned.deletedConversationIds,
        state: cleaned.state,
      };
    }

    const ev = setConflictFinishEvent(wtPath, targetEnv, {
      phase: isMrFallbackOnly ? 'mr_fallback' : 'done',
      detail: buildFinalMsg(false),
      mrUrl: pushRes.mrUrl || '',
      mrCreated: Boolean(pushRes.mrCreated),
      tempBranch: pushRes.tempBranch || '',
      error: pushRes.mrError || '',
    });
    return {
      ok: true,
      usedMrFallback: pushRes.usedMrFallback,
      mrCreated: Boolean(pushRes.mrCreated),
      mrMerged: Boolean(pushRes.mrMerged),
      mrUrl: pushRes.mrUrl || '',
      tempBranch: pushRes.tempBranch || '',
      targetEnv,
      finishEventId: ev?.id || '',
      message: buildFinalMsg(false),
    };
  } catch (err: any) {
    const errMsg = formatPushError(err.message, activeTargetEnv);
    if (activeWtPath && activeTargetEnv) {
      setConflictFinishEvent(activeWtPath, activeTargetEnv, {
        phase: 'error',
        detail: errMsg,
        error: errMsg,
      });
    }
    const state = activeWtPath && existsSync(activeWtPath) ? await getRepoState(activeWtPath).catch(() => null) : null;
    return {
      ok: false,
      error: errMsg,
      isNewConflict: Boolean(err?.isNewConflict),
      ...(state ? { state } : {}),
    };
  } finally {
    if (lockKey) {
      activeConflictFinishes.delete(lockKey);
    }
  }
}, 'POST');

app.api('/api/worktree/note', async (data) => {
  try {
    const wtPath = uriToPath(String(data.worktreePath || ''));
    if (!wtPath) return { ok: false, error: '缺少工作树路径' };
    const saved = setWorktreeNote(wtPath, String(data.note ?? ''));
    if (!saved.ok) return { ok: false, error: '保存备注失败' };
    const repoRoot = await resolveRepoRoot(data.workspace || wtPath);
    const state = await getRepoState(repoRoot, '', { reuseOtherCache: true });
    return {
      ok: true,
      note: saved.note,
      message: saved.note ? '已保存工作树备注' : '已清空工作树备注',
      state,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || '保存备注失败' };
  }
}, 'POST');
}
