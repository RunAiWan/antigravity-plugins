#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');

if (!skipBuild) {
  execFileSync(process.execPath, [join(__dirname, 'build.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
}

const distPlugin = join(ROOT, 'dist/plugin');
if (!existsSync(distPlugin)) {
  throw new Error('dist/plugin 不存在，请先执行构建');
}

const destDir = join(homedir(), '.gemini', 'config', 'plugins', 'git-panel');
mkdirSync(dirname(destDir), { recursive: true });
rmSync(destDir, { recursive: true, force: true });
cpSync(distPlugin, destDir, { recursive: true });

console.log(`[deploy] 已安装至: ${destDir}`);
console.log('[deploy] 插件「GitFlow 工作台 (git-panel)」已更新到本地，重启 Antigravity 或重开插件面板即可测试。');
