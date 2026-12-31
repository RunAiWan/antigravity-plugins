#!/usr/bin/env node
import { build as esbuild } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST_CLIENT = join(ROOT, 'dist', 'client');
const OUT_DIR = join(ROOT, 'dist', 'sevmind-plugin');

const args = process.argv.slice(2);
const skipTypecheck = args.includes('--skip-typecheck');

const pluginId = 'git-panel';
const displayName = 'GitFlow 工作台';
const description =
  '在 SevMind 右侧边栏查看当前 Git 分支、工作树（Worktree）、工作区改动、最近提交、代码对比与 MR 流程。';

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version || '2.0.0';

function runCmd(cmd, cmdArgs) {
  execFileSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

console.log(`[build:sevmind] 目标插件: ${pluginId} (${displayName}) v${version}`);

if (!skipTypecheck) {
  console.log('[build:sevmind] 1/4 TypeScript 类型检查...');
  runCmd('npm', ['run', 'typecheck']);
} else {
  console.log('[build:sevmind] 1/4 跳过类型检查 (--skip-typecheck)');
}

console.log('[build:sevmind] 2/4 Vite 构建前端单文件 panel...');
runCmd('npx', ['vite', 'build']);

const builtHtmlPath = join(DIST_CLIENT, 'index.html');
if (!existsSync(builtHtmlPath)) {
  throw new Error(`前端产物不存在: ${builtHtmlPath}`);
}

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

console.log('[build:sevmind] 3/4 esbuild 打包 SevMind worker (main.mjs)...');
await esbuild({
  entryPoints: [join(ROOT, 'src/server/orca-entry.ts')],
  outfile: join(OUT_DIR, 'main.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  charset: 'utf8',
  legalComments: 'none',
  alias: {
    sidecar_sdk: join(ROOT, 'src/server/orca/sidecar-sdk-shim.ts'),
  },
  define: {
    __PLUGIN_NAME__: JSON.stringify(pluginId),
    __PLUGIN_DISPLAY_NAME__: JSON.stringify(displayName),
    __PLUGIN_VERSION__: JSON.stringify(version),
  },
  banner: {
    js: '// Built by git-panel (SevMind plugin worker)\n',
  },
});

console.log('[build:sevmind] 4/4 生成 sevmind-plugin.json 与 panel.html...');
const rawHtml = readFileSync(builtHtmlPath, 'utf8');
// Antigravity injects /preload.js; SevMind frames get window.sevmind from the frame shell instead.
const panelHtml = rawHtml.replace(/^\s*<script src="\/preload\.js"><\/script>\s*$/m, '');
writeFileSync(join(OUT_DIR, 'panel.html'), panelHtml, 'utf8');

const manifest = {
  $schema: 'https://raw.githubusercontent.com/RunAiWan/SevMind/main/docs/schemas/plugins/orca-plugin.v2.schema.json',
  manifestVersion: 2,
  execution: 'trusted-worker',
  id: pluginId,
  name: displayName,
  version,
  description,
  author: { name: 'RunAiWan' },
  license: 'MIT',
  engines: { sevmind: '>=1.4.291' },
  pluginApi: 1,
  main: 'main.mjs',
  capabilities: [
    { kind: 'workspace:read' },
    { kind: 'workspace:write' },
    { kind: 'agent:launch' },
  ],
  contributes: {
    panels: [
      {
        id: 'git-panel',
        title: displayName,
        icon: {
          path: 'M12 2 L22 12 L12 22 L2 12 Z M8.5 8.9 V15.1 M9.9 7.5 a 1.4 1.4 0 1 0 -2.8 0 a 1.4 1.4 0 1 0 2.8 0 Z M9.9 16.5 a 1.4 1.4 0 1 0 -2.8 0 a 1.4 1.4 0 1 0 2.8 0 Z M8.5 13 c 0 -2.2 1.6 -3.8 3.8 -3.8 h 2 M16.9 9 a 1.4 1.4 0 1 0 -2.8 0 a 1.4 1.4 0 1 0 2.8 0 Z',
          mode: 'stroke',
        },
        entry: 'panel.html',
        ui: 'html',
        whenHidden: 'keep',
      },
    ],
  },
};
writeFileSync(join(OUT_DIR, 'sevmind-plugin.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`[build:sevmind] 完成！SevMind 插件目录: ${OUT_DIR}`);
