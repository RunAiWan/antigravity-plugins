import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve, sep, toNamespacedPath } from 'node:path';
import type { SidecarApp } from 'sidecar_sdk';
import { getGitCurrentUser, isSameGitUser, resolveRepoRoot, runGit } from '../git/core.js';
import { buildHostCompareScript, connectCdpWs, extractLineSnippetFromDiff, findFirstConflictMarkerLine, get_cachedCompareCdpWsUrl, isSafeGitRef, parseFirstChangedLineFromDiff, parseNumstatNewPath, parsePorcelainBlame, readCompareSide, readGitBlobSafe, readWorktreeFileSafe, resolveAntigravityPortFile, set_cachedCompareCdpWsUrl } from '../compare/index.js';
import { readIdeEditorSettings } from '../platform/ide.js';
import { isOrcaHost } from '../orca/host.js';

export function registerCompareRoutes(app: SidecarApp): void {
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
    // Windows 超长路径防御（与 readWorktreeFileSafe 同口径）
    const safeAbs = process.platform === 'win32' ? toNamespacedPath(abs) : abs;
    if (!existsSync(safeAbs)) {
      return { ok: false, error: '工作区文件不存在，无法按块撤销' };
    }
    const rawBuf = readFileSync(safeAbs);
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
    writeFileSync(safeAbs, nextText, 'utf-8');
    return { ok: true, message: '已撤销该改动块' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}, 'POST');

app.api('/api/compare/open-host', async (data) => {
  try {
    if (isOrcaHost()) return { ok: false, fallback: true };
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
    if (pages.length === 1 && get_cachedCompareCdpWsUrl() && pages[0].webSocketDebuggerUrl === get_cachedCompareCdpWsUrl()) {
      const ws = await connectCdpWs(get_cachedCompareCdpWsUrl(), 1800).catch(() => null);
      if (ws) {
        try {
          await ws.call('Runtime.evaluate', { expression: evalScript, returnByValue: true });
          ws.close();
          return { ok: true };
        } catch {
          ws.close();
          set_cachedCompareCdpWsUrl('');
        }
      }
    }

    // 多窗口并行探测，优先命中聚焦且包含 git-branches 侧栏的宿主窗口
    const probes = await Promise.all(pages.map(async (page) => {
      let ws = null;
      try {
        ws = await connectCdpWs(page.webSocketDebuggerUrl, 1500);
        const probe = await ws.call('Runtime.evaluate', {
          expression: `(() => ({ has: !!Array.from(document.querySelectorAll('iframe')).find((f) => f.src && (f.src.includes('git-panel') || f.src.includes('git-branches'))), focused: document.hasFocus() }))()`,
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
        set_cachedCompareCdpWsUrl(picked.page.webSocketDebuggerUrl);
        ok = true;
      } catch {
        set_cachedCompareCdpWsUrl('');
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
}
