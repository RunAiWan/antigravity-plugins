import { resolve } from 'node:path';
import type { SidecarApp } from 'sidecar_sdk';
import { findMrScriptPath, inferMainRepoFromWorktreePath, resolveRepoRoot, runGit } from '../git/core.js';
import { getRepoState } from '../git/state.js';
import { closeGitLabMrsByUrls, dismissJenkinsBuild, getJenkinsBuildsForRepo, mrCheckFetchInFlight, mrJobs, parseJenkinsBuildsFromJob, runSerializedRepoFetch, spawnMrJob, stopJenkinsBuild, stripAnsi } from '../gitlab/index.js';
import { samePath } from '../platform/runtime.js';
import { getConflictFinishEvents, prepareWorktreeJenkinsConfig, repairSubmoduleOrigin } from '../worktree/deps.js';
import { normalizeWsJobKey } from '../ai/index.js';

export function registerMrRoutes(app: SidecarApp): void {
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

    if (pkg !== 'root' && modsSub && curState.mainRepoRoot && !/^$/i.test(curState.mainRepoRoot)) {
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
      // pkg === 'all'：若主仓或子包 detached 则拦截；两端各有分支时不强制 --source，让批量脚本各自读取当前分支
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

    let cleanupJenkins: (() => void) | null = null;
    if (data.jenkins) {
      const mainRoot = curState.mainRepoRoot || inferMainRepoFromWorktreePath(repoRoot);
      if (mainRoot) {
        cleanupJenkins = prepareWorktreeJenkinsConfig(mainRoot, repoRoot);
      }
    }

    let job;
    try {
      job = spawnMrJob({
        repoRoot,
        scriptPath,
        pkg,
        sourceBranch,
        targets,
        autoMerge: data.autoMerge !== false,
        toMaster: Boolean(data.toMaster),
        jenkins: Boolean(data.jenkins),
        title: String(data.title || '').trim(),
        onFinish: cleanupJenkins
          ? (finishedJobId) => {
              const hasOtherActive = Array.from(mrJobs.values()).some(
                (j) => j.id !== finishedJobId && j.running && samePath(j.repoRoot, repoRoot)
              );
              if (!hasOtherActive) cleanupJenkins?.();
            }
          : undefined,
      });
    } catch (spawnErr) {
      cleanupJenkins?.();
      throw spawnErr;
    }
    return { ok: true, jobId: job.id };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/create-mr/status', async (data) => {
  const job = mrJobs.get(String(data.jobId || ''));
  if (!job) return { ok: false, error: '未找到 MR 执行任务' };
  const urlMatches = [...new Set<string>(
    (stripAnsi(job.output).match(/https?:\/\/[^\s"'<>）)]+/g) || [])
      .map((u: string) => u.replace(/[.,;:!?'"\)\]}。，；：！？、]+$/g, '').replace(/\/+$/, ''))
      .filter(Boolean),
  )].filter((u: string) => !/\.git(?:[?#]|$)/i.test(u) && !/\/merge_requests\/new(?:[?#]|$)/i.test(u));
  const state = (job.running && !job.mrPhaseDone) ? null : await getRepoState(job.repoRoot).catch(() => null);
  return {
    ok: true,
    running: job.running,
    mrPhaseDone: Boolean(job.mrPhaseDone),
    inJenkinsPhase: Boolean(job.inJenkinsPhase),
    jenkinsTimedOut: Boolean(job.jenkinsTimedOut),
    jenkinsBuilds: job.inJenkinsPhase ? parseJenkinsBuildsFromJob(job) : [],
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

app.api('/api/create-mr/jenkins-builds', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const builds = getJenkinsBuildsForRepo(repoRoot);
    return { ok: true, builds };
  } catch (err) {
    return { ok: false, error: err.message, builds: [] };
  }
}, 'GET');

app.api('/api/create-mr/dismiss-jenkins', async (data) => {
  const jobId = String(data.jobId || '').trim();
  const env = String(data.env || '').trim();
  if (!jobId || !env) return { ok: false, error: '缺少 jobId 或 env' };
  const ok = dismissJenkinsBuild(jobId, env);
  return { ok };
}, 'POST');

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

app.api('/api/mr/conflict-events', async (data) => {
  const ws = String(data.mainRepoRoot || data.workspace || '').trim();
  if (!ws) return { ok: true, events: [] };
  return { ok: true, events: getConflictFinishEvents(ws) };
}, 'GET');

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
}
