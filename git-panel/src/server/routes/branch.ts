import type { SidecarApp } from 'sidecar_sdk';
import { fastForwardLocalBranch, fetchRemoteBranch, resolveRepoRoot, runGit } from '../git/core.js';
import { getRepoState } from '../git/state.js';
import { PROTECTED_REMOTE_BRANCHES, formatPushError, pushConflictWorktreeWithMrFallback, resolvePushArgs, syncConflictWorktreeWithRemote } from '../gitlab/index.js';
import { activeConflictFinishes, cleanupConflictWorktreeAfterMerge, readWorktreeConflictMeta, setConflictFinishEvent, wtPathKey } from '../worktree/deps.js';

export function registerBranchRoutes(app: SidecarApp): void {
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
    const curState = await getRepoState(repoRoot);
    if (curState.detached) {
      const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
      if (conflictMeta?.targetEnv) {
        const targetEnv = conflictMeta.targetEnv;
        const syncRes = await syncConflictWorktreeWithRemote(repoRoot, targetEnv);
        const state = await getRepoState(repoRoot);
        if (syncRes.dirty) {
          return { ok: false, error: '当前解冲突工作树存在未提交改动，请先完成合并提交或暂存后再同步远端', state };
        }
        if (syncRes.alreadyMerged) {
          return { ok: true, message: `当前提交已包含在 origin/${targetEnv} 中，可直接推送并销毁`, state };
        }
        return {
          ok: true,
          message: syncRes.mergedRemote
            ? `已拉取并合入 origin/${targetEnv} 最新提交，现在可以直接推送`
            : `当前已是 origin/${targetEnv} 最新基线，无需拉取`,
          state,
        };
      }
    }
    const { stdout } = await runGit(repoRoot, ['pull', '--ff-only'], 60000);
    const state = await getRepoState(repoRoot);
    return { ok: true, message: stdout.trim().split(/\r?\n/)[0] || '拉取成功', state };
  } catch (err: any) {
    const state = await getRepoState(repoRoot).catch(() => null);
    return { ok: false, error: err.message, ...(state ? { state } : {}) };
  }
}, 'POST');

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
          const msg = pushRes.alreadyMerged
            ? `检测到当前提交已合入 origin/${targetEnv}${cleaned ? '，已自动销毁临时解冲突工作树及临时分支' : ''}`
            : pushRes.usedMrFallback
              ? `${targetEnv} 为受保护分支，已${pushRes.syncedRemote ? '自动同步远端新提交并' : ''}通过临时分支 ${pushRes.tempBranch} 自动建 MR 合入 ${targetEnv}${cleanTip}`
              : `${pushRes.syncedRemote ? '已自动同步远端最新提交并' : '已'}推送到 origin/${targetEnv}${cleanTip}`;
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
          const state = await getRepoState(repoRoot).catch(() => null);
          return {
            ok: false,
            error: formatPushError(pushErr.message, targetEnv),
            isNewConflict: Boolean(pushErr?.isNewConflict),
            ...(state ? { state } : {}),
          };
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

app.api('/api/merge', async (data) => {
  const repoRoot = await resolveRepoRoot(data.workspace);
  const action = data.action || 'merge';
  const branch = String(data.branch || '').trim();
  const fetchFirst = Boolean(data.fetchFirst);
  const autoPush = data.autoPush !== undefined ? Boolean(data.autoPush) : fetchFirst;

  try {
    if (action === 'abort') {
      const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
      const targetEnv = String(conflictMeta?.targetEnv || '').trim();
      const lockKey = targetEnv ? wtPathKey(repoRoot) : '';
      if (lockKey) {
        if (activeConflictFinishes.has(lockKey)) {
          return { ok: false, error: `目标分支 ${targetEnv} 正在处理中，请稍候` };
        }
        activeConflictFinishes.add(lockKey);
      }
      try {
        // 允许在已手动 merge --abort 的解冲突工作树上直接销毁，不再因无 MERGE_HEAD 报错
        await runGit(repoRoot, ['merge', '--abort']).catch((abortErr) => {
          if (!targetEnv) throw abortErr;
        });
        if (targetEnv) {
          const abortMsg = `已中止 ${targetEnv} 解冲突，删除临时工作树及冲突分支`;
          const cleaned = await cleanupConflictWorktreeAfterMerge(repoRoot, {
            deleteRemoteTemp: false,
            beforeSessionSwitch: (mainRoot) => setConflictFinishEvent(mainRoot || repoRoot, targetEnv, {
              phase: 'aborted',
              detail: abortMsg,
            }, true),
          });
          if (cleaned) {
            return {
              ok: true,
              abortedConflictWorktree: true,
              targetEnv,
              finishEventId: cleaned.finishEventId || '',
              returnConversationId: cleaned.returnConversationId || '',
              switchedTo: cleaned.switchedTo,
              mainRepoRoot: cleaned.mainRepoRoot,
              message: abortMsg,
              state: cleaned.state,
            };
          }
        }
        const state = await getRepoState(repoRoot);
        return { ok: true, message: '已中止合并并恢复工作区', state };
      } finally {
        if (lockKey) activeConflictFinishes.delete(lockKey);
      }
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
}
