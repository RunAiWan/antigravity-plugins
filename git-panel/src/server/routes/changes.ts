import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { SidecarApp } from 'sidecar_sdk';
import { fileHasConflictMarkers, getSubmodulePaths, inferMainRepoFromWorktreePath, readHeadAndGitDir, resolveRepoRoot, runGit, stageAllExcludingSubmodules } from '../git/core.js';
import { getRepoState } from '../git/state.js';
import { aiResolveJobs, generateAiCommitMessage, normalizeWsJobKey } from '../ai/index.js';
import { activeConflictFinishes, cleanupConflictWorktreeAfterMerge, readWorktreeConflictMeta, setConflictFinishEvent, wtPathKey } from '../worktree/deps.js';
import { formatPushError, pushConflictWorktreeWithMrFallback, resolvePushArgs } from '../gitlab/index.js';

export function registerChangesRoutes(app: SidecarApp): void {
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
    const discardAll = Boolean(data.all);

    if (discardAll) {
      const curState = await getRepoState(repoRoot);
      const unstaged = Array.isArray(curState?.changes?.unstagedFiles) ? curState.changes.unstagedFiles : [];
      if (!unstaged.length) {
        return { ok: true, message: '当前没有未暂存更改', state: curState };
      }
      const subPaths = await getSubmodulePaths(repoRoot);
      const subSet = new Set(subPaths.map((p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '')));
      const { stdout: unmergedOut } = await runGit(repoRoot, ['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }));
      const unmergedSet = new Set(unmergedOut.split(/\r?\n/).map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean));

      const untrackedList: string[] = [];
      const trackedList: string[] = [];
      const conflictList: string[] = [];
      for (const item of unstaged) {
        const f = String(item?.file || '').trim();
        if (!f) continue;
        const norm = f.replace(/\\/g, '/').replace(/\/+$/, '');
        if (subSet.has(norm)) continue;
        if (item.isUntracked) {
          untrackedList.push(f);
        } else if (unmergedSet.has(norm)) {
          conflictList.push(f);
        } else {
          trackedList.push(f);
        }
      }

      const chunkSize = 50;
      for (let i = 0; i < trackedList.length; i += chunkSize) {
        await runGit(repoRoot, ['checkout', '--', ...trackedList.slice(i, i + chunkSize)]);
      }
      for (let i = 0; i < conflictList.length; i += chunkSize) {
        await runGit(repoRoot, ['checkout', '-m', '--', ...conflictList.slice(i, i + chunkSize)]);
      }
      for (let i = 0; i < untrackedList.length; i += chunkSize) {
        await runGit(repoRoot, ['clean', '-fd', '--', ...untrackedList.slice(i, i + chunkSize)]);
      }

      const totalCount = trackedList.length + conflictList.length + untrackedList.length;
      const state = await getRepoState(repoRoot);
      return { ok: true, message: `已放弃全部 ${totalCount} 项更改`, state };
    }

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
        msg = `已恢复冲突标记：${basename(file)}`;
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

  const conflictMetaPre = andPush ? await readWorktreeConflictMeta(repoRoot).catch(() => null) : null;
  const preTargetEnv = conflictMetaPre?.targetEnv || '';
  const conflictLockKey = (andPush && preTargetEnv) ? wtPathKey(repoRoot) : '';
  if (conflictLockKey) {
    if (activeConflictFinishes.has(conflictLockKey)) {
      return { ok: false, error: `目标分支 ${preTargetEnv} 正在合并推送中，请勿重复操作` };
    }
    activeConflictFinishes.add(conflictLockKey);
    setConflictFinishEvent(repoRoot, preTargetEnv, {
      sourceBranch: String(conflictMetaPre?.sourceBranch || '').trim(),
      phase: 'committing',
      detail: `正在暂存并完成 ${preTargetEnv} 合并提交，随后推送并销毁临时工作树…`,
    }, true);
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
    let extraResult: any = {};
    if (andPush) {
      // 轻量读取 HEAD 判断是否 detached，避免每次 commit+push 先做一次全量工作树扫描
      const headInfo = await readHeadAndGitDir(repoRoot).catch(() => ({ currentBranch: '' }));
      const isDetachedHead = !headInfo.currentBranch;
      if (isDetachedHead) {
        const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
        if (conflictMeta?.targetEnv) {
          const targetEnv = conflictMeta.targetEnv;
          try {
            setConflictFinishEvent(repoRoot, targetEnv, {
              phase: 'pushing',
              detail: `正在推送并合入 origin/${targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`,
            });
            const pushRes = await pushConflictWorktreeWithMrFallback(repoRoot, targetEnv);
            if (pushRes.usedMrFallback && !pushRes.mrMerged) {
              msg = `${targetEnv} 为受保护分支，已完成提交并推送至临时分支 ${pushRes.tempBranch}，请点击上方按钮在 GitLab 完成 MR（目标分支 ${targetEnv}）`;
              setConflictFinishEvent(repoRoot, targetEnv, {
                phase: 'mr_fallback',
                detail: msg,
                mrUrl: pushRes.mrUrl || '',
                mrCreated: Boolean(pushRes.mrCreated),
                tempBranch: pushRes.tempBranch || '',
                error: pushRes.mrError || '',
              });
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
              const postStatus = await runGit(repoRoot, ['status', '--porcelain=v1']).catch(() => ({ stdout: 'dirty' }));
              const isCleanForCleanup = !String(postStatus.stdout || '').trim();
              if (isCleanForCleanup) {
                setConflictFinishEvent(repoRoot, targetEnv, {
                  phase: 'cleaning',
                  detail: `已合入 origin/${targetEnv}，正在销毁临时工作树并切回 MR 面板…`,
                  mrUrl: pushRes.mrUrl || '',
                  mrCreated: Boolean(pushRes.mrCreated),
                  tempBranch: pushRes.tempBranch || '',
                });
              }
              const doneMsg = (hasCleaned) => {
                const keepTip = isCleanForCleanup ? '' : '（有未提交改动，已保留工作树）';
                if (pushRes.alreadyMerged) {
                  return `提交已在 origin/${targetEnv} 中${hasCleaned ? '，已销毁工作树' : keepTip}`;
                }
                return pushRes.usedMrFallback
                  ? `已自动建 MR 合入 ${targetEnv}${hasCleaned ? ' 并销毁工作树' : keepTip}`
                  : `已合入 origin/${targetEnv}${hasCleaned ? ' 并销毁工作树' : keepTip}`;
              };
              const cleaned = isCleanForCleanup
                ? await cleanupConflictWorktreeAfterMerge(repoRoot, {
                    tempBranch: pushRes.tempBranch || '',
                    deleteRemoteTemp: true,
                    fetchPruneInBackground: Boolean(pushRes.needsBackgroundFetchPrune),
                    canSwitchConversation: Boolean(data.canSwitchConversation),
                    currentConversationId: String(data.currentConversationId || '').trim(),
                    beforeSessionSwitch: (mainRoot) => setConflictFinishEvent(mainRoot || repoRoot, targetEnv, {
                      phase: 'done',
                      detail: doneMsg(true),
                      mrUrl: pushRes.mrUrl || '',
                      mrCreated: Boolean(pushRes.mrCreated),
                      tempBranch: pushRes.tempBranch || '',
                    }),
                  })
                : null;
              if (!cleaned && pushRes.needsBackgroundFetchPrune) {
                const fetchCwd = inferMainRepoFromWorktreePath(repoRoot) || repoRoot;
                const t = setTimeout(() => {
                  runGit(fetchCwd, ['fetch', 'origin', '--prune'], 30000).catch(() => {});
                }, 1500);
                if (typeof t.unref === 'function') t.unref();
              }
              msg = doneMsg(Boolean(cleaned));
              let finishEventId = cleaned?.finishEventId || '';
              if (!cleaned) {
                const ev = setConflictFinishEvent(repoRoot, targetEnv, {
                  phase: 'done',
                  detail: msg,
                  mrUrl: pushRes.mrUrl || '',
                  mrCreated: Boolean(pushRes.mrCreated),
                  tempBranch: pushRes.tempBranch || '',
                });
                finishEventId = ev?.id || '';
              }
              extraResult = {
                usedMrFallback: Boolean(pushRes.usedMrFallback),
                mrCreated: Boolean(pushRes.mrCreated),
                mrMerged: Boolean(pushRes.mrMerged),
                mrUrl: pushRes.mrUrl || '',
                tempBranch: pushRes.tempBranch || '',
                targetEnv,
                finishEventId,
                ...(cleaned ? {
                  switchedTo: cleaned.switchedTo,
                  mainRepoRoot: cleaned.mainRepoRoot,
                  returnConversationId: cleaned.returnConversationId || '',
                  deletedConversationIds: cleaned.deletedConversationIds,
                  _cleanedState: cleaned.state,
                  _skipFinalState: Boolean(cleaned.skippedStateForSwitch),
                } : {}),
              };
            }
          } catch (pushErr: any) {
            const formatted = formatPushError(pushErr.message, targetEnv);
            const errMsg = pushErr?.isNewConflict
              ? `${isMerging ? '合并提交' : '提交'}已完成，${formatted}`
              : `${isMerging ? '合并提交' : '提交'}已完成，但推送失败：${formatted}`;
            setConflictFinishEvent(repoRoot, targetEnv, {
              phase: 'error',
              detail: errMsg,
              error: errMsg,
            });
            const state = await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null);
            return {
              ok: false,
              error: errMsg,
              isNewConflict: Boolean(pushErr?.isNewConflict),
              state,
            };
          }
        } else {
          const state = await getRepoState(repoRoot, '', { reuseOtherCache: true }).catch(() => null);
          return {
            ok: false,
            error: `${isMerging ? '合并提交' : '提交'}已完成，但当前处于 detached HEAD，无法直接推送，请先新建或切换到分支`,
            state,
          };
        }
      } else {
        const curState = await getRepoState(repoRoot, '', { reuseOtherCache: true });
        const { needsPublish, args } = resolvePushArgs(curState);
        await runGit(repoRoot, args, 60000);
        msg = needsPublish
          ? `已提交并发布分支到远端 (origin/${curState.currentBranch})`
          : `已提交并推送到远端 (${curState.currentBranch})`;
      }
    }
    const skipFinalState = Boolean(extraResult._skipFinalState);
    const cleanedState = extraResult._cleanedState;
    delete extraResult._cleanedState;
    delete extraResult._skipFinalState;
    const finalState = skipFinalState
      ? null
      : (cleanedState || await getRepoState(repoRoot, '', { reuseOtherCache: true }));
    return { ok: true, message: msg, ...extraResult, state: finalState };
  } catch (err) {
    const errMsg = formatPushError(err.message);
    if (andPush && preTargetEnv) {
      setConflictFinishEvent(repoRoot, preTargetEnv, {
        phase: 'error',
        detail: errMsg,
        error: errMsg,
      });
    }
    const state = await getRepoState(repoRoot).catch(() => null);
    return { ok: false, error: errMsg, state };
  } finally {
    if (conflictLockKey) {
      activeConflictFinishes.delete(conflictLockKey);
    }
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
      .split(/\r?\n/)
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
      message: '已撤回上次提交（保留暂存）',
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
      mergeSummary = readFileSync(mergeMsgPath, 'utf-8').split(/\r?\n/)[0].trim();
    }

    const details = files.slice(0, 50).map((relPath) => {
      const absPath = join(repoRoot, relPath);
      const hunks = [];
      let truncated = false;
      if (existsSync(absPath)) {
        try {
          const text = readFileSync(absPath, 'utf-8');
          const lines = text.split(/\r?\n/);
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
}
