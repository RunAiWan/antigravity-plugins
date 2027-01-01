#!/usr/bin/env node
import { build as esbuild } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST_DIR = join(ROOT, 'dist');
const DIST_CLIENT = join(DIST_DIR, 'client');
const DIST_PLUGIN = join(DIST_DIR, 'plugin');

const args = process.argv.slice(2);
const skipTypecheck = args.includes('--skip-typecheck');

const pluginName = 'git-panel';
const sidecarDirName = 'git_panel';
const displayName = 'GitFlow 工作台';
const logoFileName = 'logo.svg';

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version || '2.0.0';

function runCmd(cmd, cmdArgs) {
  execFileSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

console.log(`[build] 目标插件: ${pluginName} (${displayName}) v${version}`);

if (!skipTypecheck) {
  console.log('[build] 1/4 TypeScript 类型检查...');
  runCmd('npm', ['run', 'typecheck']);
} else {
  console.log('[build] 1/4 跳过类型检查 (--skip-typecheck)');
}

console.log('[build] 2/4 Vite 构建前端 Vue 3 + TS (singlefile)...');
runCmd('npx', ['vite', 'build']);

const builtHtmlPath = join(DIST_CLIENT, 'index.html');
if (!existsSync(builtHtmlPath)) {
  throw new Error(`前端产物不存在: ${builtHtmlPath}`);
}

const sidecarOutDir = join(DIST_PLUGIN, 'sidecars', sidecarDirName);
rmSync(DIST_PLUGIN, { recursive: true, force: true });
mkdirSync(join(DIST_PLUGIN, 'assets'), { recursive: true });
mkdirSync(sidecarOutDir, { recursive: true });

console.log('[build] 3/4 esbuild 打包后端 Node.js + TS (零依赖单文件 ESM)...');
await esbuild({
  entryPoints: [join(ROOT, 'src/server/index.ts')],
  outfile: join(sidecarOutDir, 'main.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  external: ['sidecar_sdk'],
  charset: 'utf8',
  legalComments: 'none',
  define: {
    __PLUGIN_NAME__: JSON.stringify(pluginName),
    __PLUGIN_DISPLAY_NAME__: JSON.stringify(displayName),
    __PLUGIN_VERSION__: JSON.stringify(version),
  },
  banner: {
    js: '// Built by git-panel (Node.js + TypeScript modular sidecar)\n',
  },
});

console.log('[build] 3.5/4 esbuild 打包 AI 协议转换独立后台守护 daemon (agw-daemon.mjs)...');
await esbuild({
  entryPoints: [join(ROOT, 'src/server/ai-gateway/daemon.ts')],
  outfile: join(sidecarOutDir, 'agw-daemon.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  charset: 'utf8',
  legalComments: 'none',
  banner: {
    js: '// Built by git-panel (AI Gateway background daemon)\n',
  },
});

console.log('[build] 4/4 生成插件清单与静态资源，并同步写入仓库根目录产物...');
copyFileSync(builtHtmlPath, join(sidecarOutDir, 'index.html'));
copyFileSync(join(ROOT, 'src/server/ai-gateway/agw.html'), join(sidecarOutDir, 'agw.html'));
const logoSrcPath = existsSync(join(ROOT, 'assets', logoFileName))
  ? join(ROOT, 'assets', logoFileName)
  : join(ROOT, 'assets/logo.svg');
if (existsSync(logoSrcPath)) {
  copyFileSync(logoSrcPath, join(DIST_PLUGIN, 'assets/logo.svg'));
}
if (existsSync(join(ROOT, 'assets/webpack_worktree_preload.cjs'))) {
  copyFileSync(
    join(ROOT, 'assets/webpack_worktree_preload.cjs'),
    join(sidecarOutDir, 'webpack_worktree_preload.cjs')
  );
}
if (existsSync(join(ROOT, 'assets/win_hide_preload.cjs'))) {
  copyFileSync(
    join(ROOT, 'assets/win_hide_preload.cjs'),
    join(sidecarOutDir, 'win_hide_preload.cjs')
  );
}

const pluginJson = {
  name: pluginName,
  displayName,
  description: '在右侧扩展面板查看当前 Git 分支、工作树（Worktree）、工作区改动、最近提交、代码对比与 MR 流程，支持 Vue 3 + TS 响应式交互与跨平台零黑框执行。',
  version,
  logo: 'assets/logo.svg',
};
writeFileSync(join(DIST_PLUGIN, 'plugin.json'), JSON.stringify(pluginJson, null, 2) + '\n', 'utf8');

const sidecarJson = {
  command: 'node',
  args: ['main.mjs'],
  restart_policy: 'always',
  display_name: displayName,
  description: '查看当前分支、切换分支、基于本地或远程分支一键新建分支、可视化管理 Git Worktree、代码对比与快捷建 MR。',
  has_web_ui: true,
  agent_permissions: {
    allows_user_interactions: true,
  },
  ui_config: {
    display_name: displayName,
    views: [
      {
        path: '/',
        entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
        title: displayName,
      },
    ],
  },
};
writeFileSync(join(sidecarOutDir, 'sidecar.json'), JSON.stringify(sidecarJson, null, 2) + '\n', 'utf8');

const sidecarPkgJson = {
  name: pluginName,
  version,
  type: 'module',
  description: 'Antigravity GitFlow 工作台 UI Extension',
};
writeFileSync(join(sidecarOutDir, 'package.json'), JSON.stringify(sidecarPkgJson, null, 2) + '\n', 'utf8');

// 同步输出可直接运行的插件产物到 git-panel 根目录（plugin.json + sidecars/git_panel/），供 install.mjs 与仓库直发使用
const repoSidecarDir = join(ROOT, 'sidecars', sidecarDirName);
rmSync(join(ROOT, 'sidecars'), { recursive: true, force: true });
mkdirSync(repoSidecarDir, { recursive: true });
copyFileSync(join(DIST_PLUGIN, 'plugin.json'), join(ROOT, 'plugin.json'));
for (const fname of ['index.html', 'main.mjs', 'agw.html', 'agw-daemon.mjs', 'package.json', 'sidecar.json', 'webpack_worktree_preload.cjs', 'win_hide_preload.cjs']) {
  const fsrc = join(sidecarOutDir, fname);
  if (existsSync(fsrc)) copyFileSync(fsrc, join(repoSidecarDir, fname));
}

console.log(`[build] 完成！产物已同步至: ${ROOT}/plugin.json 与 ${repoSidecarDir}`);
