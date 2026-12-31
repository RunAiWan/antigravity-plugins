# Git 面板（git-panel）

Antigravity 右侧扩展面板的 Git 分支、工作树（Worktree）、工作区更改、代码对比与快捷建 MR 插件——基于 **Vue 3 + TypeScript（Vite singlefile 打包）** 与 **Node.js + TypeScript（模块化 + esbuild 零依赖打包）** 重构。

## 目录结构

```text
git-panel/
├── src/
│   ├── shared/           # 前后端共享 TypeScript 类型定义
│   ├── server/           # 后端 Node.js + TypeScript 模块化服务（20 个领域模块）
│   │   ├── platform/     # 跨平台路径/进程/剪贴板/浏览器/IDE 抽象层
│   │   ├── git/          # Git 执行队列、锁重试、快照解析、仓库状态聚合
│   │   ├── worktree/     # CoW 零拷贝/Junction 依赖克隆、Antigravity 会话管理
│   │   ├── gitlab/       # GitLab REST API v4 双引擎自动合并、MR 任务调度
│   │   ├── ai/           # AI 模型配置、提交信息生成、自动解冲突
│   │   ├── zentao/       # 研发任务/禅道关联与状态同步
│   │   ├── compare/      # Diff/Blame/History 与宿主全屏对比弹窗 CDP 桥接
│   │   ├── updater/      # GitHub Release 检查更新与一键热更新
│   │   └── routes/       # 9 个领域路由模块（全部 66 个 API 端点）
│   └── client/           # 前端 Vue 3 (<script setup>) + TypeScript
│       ├── api/          # 类型安全 API 客户端
│       ├── stores/       # 响应式状态中心（repo / mr / ai / compare / toast）
│       ├── styles/       # Antigravity 明暗主题自适应变量与滚动条体系
│       └── components/   # layout / changes / branches / worktrees / history / mr / compare / modals
├── scripts/
│   ├── build.mjs         # 全量类型检查 + Vite singlefile + esbuild 零依赖打包
│   └── deploy.mjs        # 本地并行安装（git-panel）或发布覆盖（git-branches）
└── dist/plugin/          # 构建输出的零依赖插件目录（可直接分发 Mac/Windows）
```

## 常用命令

```bash
# 仅执行前后端 TypeScript 类型检查
npm run typecheck

# 完整构建零依赖插件产物（输出到 dist/plugin/）
npm run build

# 构建并以独立插件「Git 面板 (git-panel)」安装到本机 ~/.gemini/config/plugins/git-panel
# 与旧版「Git 分支 (git-branches)」完全并存，互不影响，便于并行对比测试
npm run deploy:local

# 验收通过后：构建并以「Git 面板 (git-branches)」写入本机插件目录，供后续脱敏推送到 GitHub
npm run deploy:branches
```

## SevMind 插件（GitFlow 工作台）

SevMind 通过本地开发插件路径加载本目录产物：

```bash
# 在 git-panel 目录下构建 SevMind 插件（输出到 dist/orca-plugin/）
npm run build:sevmind

# 说明：npm run build:orca 保留为等价别名
```

SevMind 设置 → 插件中 `devPluginPaths` 指向 `dist/orca-plugin`，重新构建后 SevMind 会自动监听变更并刷新插件（若未生效，重启 SevMind 或关闭再打开右侧 GitFlow 工作台面板）。`orca-plugin.json` 清单文件名、`window.orca`、`--orca-*` 主题令牌与 `engines.orca` 等底层协议名保持不变以确保与 SevMind 插件加载器兼容；插件内用户可见的文案已统一为 SevMind。
