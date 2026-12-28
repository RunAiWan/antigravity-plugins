import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { SidecarApp } from 'sidecar_sdk';
import { getRepoState } from '../git/state.js';
import { resolveRepoRoot, runGit } from '../git/core.js';
import { findFirstConflictMarkerLine, parseFirstChangedLineFromDiff, readWorktreeFileSafe } from '../compare/index.js';
import { copyTextToOsClipboard, fsPath, openUrlInBrowser } from '../platform/runtime.js';
import { detectInstalledIdes, openFileInIde } from '../platform/ide.js';

export function registerRepoRoutes(app: SidecarApp): void {
app.api('/api/state', async (data) => {
  try {
    const fast = data.fast === '1' || data.fast === 'true';
    const refreshBugs = data.refreshBugs === '1' || data.refreshBugs === 'true';
    return await getRepoState(data.workspace, data.etag || '', {
      ...(fast ? { reuseOtherCache: true } : {}),
      ...(refreshBugs ? { refreshBugs: true } : {}),
    });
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
      const fullPath = fsPath(join(repoRoot, file));
      if (!existsSync(fullPath)) return { ok: false, error: '文件不存在' };
      const st = statSync(fullPath);
      if (st.isDirectory()) {
        return { ok: true, diff: `@@ 新建未跟踪目录: ${file} @@` };
      }
      if (st.size > 200 * 1024) {
        const fd = openSync(fullPath, 'r');
        try {
          const cap = Math.min(st.size, 512 * 1024);
          const buf = Buffer.alloc(cap);
          const bytesRead = readSync(fd, buf, 0, cap, 0);
          const sliceBuf = buf.subarray(0, bytesRead);
          if (sliceBuf.subarray(0, Math.min(bytesRead, 4096)).includes(0)) {
            return { ok: true, diff: `@@ 新文件（${Math.round(st.size / 1024)} KB，二进制文件不展示内容） @@` };
          }
          const text = sliceBuf.toString('utf-8').replace(/\r\n/g, '\n');
          return { ok: true, diff: `@@ 新文件（${Math.round(st.size / 1024)} KB，体积较大仅展示前 200 行） @@\n` + text.split('\n').slice(0, 200).map((l) => '+' + l).join('\n') };
        } finally {
          closeSync(fd);
        }
      }
      const rawBuf = readFileSync(fullPath);
      if (rawBuf.subarray(0, Math.min(rawBuf.length, 4096)).includes(0)) {
        return { ok: true, diff: `@@ 新文件（${Math.round(st.size / 1024)} KB，二进制文件不展示内容） @@` };
      }
      const text = rawBuf.toString('utf-8');
      const lines = text.split(/\r?\n/).slice(0, 300).map((l) => '+' + l).join('\n');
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

app.api('/api/ides', async () => {
  return { ok: true, ides: detectInstalledIdes() };
}, 'GET');

app.api('/api/open-file-ide', async (data) => {
  try {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || '').trim();
    const line = Number(data.line) || 0;
    const ideId = String(data.ideId || '').trim();
    const res: any = await openFileInIde(repoRoot, file, line, ideId);
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, noIde: err?.code === 'NO_IDE', error: err.message };
  }
}, 'POST');

app.api('/api/open-url', async (data) => {
  const url = String(data?.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '无效的链接地址' };
  openUrlInBrowser(url);
  return { ok: true };
}, 'POST');
}
