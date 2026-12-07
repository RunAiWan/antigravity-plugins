# Antigravity 效率插件包（Git 分支 & Worktree + 内置终端）

> 当前版本：**`v1.2.1`** · 查看完整 [更新日志 (CHANGELOG.md)](./CHANGELOG.md) · [GitHub Releases](https://github.com/RunAiWan/antigravity-plugins/releases)

一套面向 **Antigravity Desktop** 的零依赖侧边栏扩展插件，原生兼容 **macOS / Windows**：

1. **`git-branches`（Git 分支）**：右侧面板可视化管理 Git 分支、**Git Worktree（工作树）**、代码 Diff、AI 生成提交说明、暂存（Stash）、提交历史、冲突一键解决与 MR 流程。
2. **`ghostty-terminal`（内置终端）**：在右侧面板直接运行交互式终端（macOS 走 PTY + zsh/bash，Windows 走 ConPTY + PowerShell/CMD），支持多标签页与一键唤起外部终端。

<p align="center">
  <img src="./docs/git-branches-worktree.png" alt="git-branches 工作树与子模块管理界面预览" width="420" />
</p>

---

## 一、快速安装

### 方式 A：一行命令安装 / 更新（推荐，新装和更新通用）

> Windows 在外部 PowerShell 中执行时，脚本会自动关闭并重启 Antigravity 以释放文件占用；若在 Antigravity 内置终端中执行遇到占用提示，请先手动关闭客户端后重试。

**macOS / Linux：**
```bash
d="$HOME/.antigravity-plugins"; if [ -d "$d/.git" ]; then git -C "$d" pull; else rm -rf "$d" && git clone https://github.com/RunAiWan/antigravity-plugins.git "$d"; fi && node "$d/install.mjs"
```

**Windows（PowerShell，兼容 Win10/11 默认 PowerShell 5.1+）：**
```powershell
$d="$HOME\.antigravity-plugins"; if(Test-Path "$d\.git"){git -C $d pull}else{git clone https://github.com/RunAiWan/antigravity-plugins.git $d}; node "$d\install.mjs"
```

> 无论之前是否安装过、目录是否已存在，直接复制上面这一行执行即可自动拉取最新代码并安装；默认采用**复制模式**写入 `~/.gemini/config/plugins/`（确保 Antigravity 客户端稳定识别插件目录，避免 Windows Junction / 软链接不被扫描的问题）。

### 方式 B：下载仓库压缩包双击安装（零命令行）
1. 下载并解压本仓库（注意保留解压目录，或使用 `node install.mjs --copy` 复制安装）。
2. **macOS 用户**：双击 `install-mac.command`（如提示权限受限，右键 → 打开，或在终端执行 `node install.mjs`）。
3. **Windows 用户**：双击 `install-win.bat`。

### 生效方式
安装完成后，**重启 Antigravity 客户端**（或在客户端的「插件 / 自定义设置」中确认已启用 `Git 分支` 与 `Ghostty 终端`），即可在右侧扩展栏看到对应图标。

---

## 二、更新与卸载

- **更新插件**：
  ```bash
  # macOS / Linux
  git -C ~/.antigravity-plugins pull && node ~/.antigravity-plugins/install.mjs

  # Windows (在外部 PowerShell 执行时，会自动关闭并重启 Antigravity 客户端)
  git -C "$HOME\.antigravity-plugins" pull; node "$HOME\.antigravity-plugins\install.mjs"
  ```
  更新后重启 Antigravity 客户端（或刷新侧边栏）即可生效。
- **软链接安装模式**（仅调试用，部分客户端版本可能不识别软链/Junction）：
  ```bash
  node install.mjs --symlink
  ```
- **卸载插件**：
  ```bash
  node install.mjs --uninstall
  ```

> **Windows 覆盖安装 / 卸载提示**：在**外部 PowerShell** 执行 `node install.mjs` 时会自动关闭并重启 Antigravity，无需手动退出；若在 Antigravity 内置终端执行遇到 `EBUSY` 占用提示，请先手动关闭客户端或改用外部 PowerShell 重试。

---

## 三、环境要求

| 插件 | macOS | Windows |
| :--- | :--- | :--- |
| **`git-branches`** | Node.js 18+、Git | Node.js 18+、Git |
| **`ghostty-terminal`** | Python 3（系统自带） | **需 Python 3**（安装脚本会自动尝试通过 `winget` 安装；若失败请手动安装并加入 `PATH`） |

---

## 四、`git-branches` 核心功能一览

### 1. 可视化 Git Worktree（多分支并行开发神器）
无需 `git stash` 或反复切分支中断当前开发，直接在 **「工作树」** 页签可视化操作：
- **三种一键创建模式**：
  - **✨ 新建分支**：默认优先锁定 `origin/master`（自动先拉最新），防止误基于半成品分支切出串代码；支持自定义中文/英文目录名。
  - **📂 已有分支**：检出已有本地或远程分支（自动快进；遇到 `uat / test / demo / stage / pre_prod` 等受保护环境分支自动走 `--detach` 游离检出，不污染本地分支）。
  - **🔍 临时游离 (Detach)**：适合临时查代码、对比版本或解冲突。
- **前端工程开箱即跑**：
  - 自动在同级 `<仓库名>-worktrees/` 下生成目录；
  - 自动离线初始化 Git 子模块（`--reference` 复用主仓库对象）；
  - 自动共享主仓库（及子模块）的 `node_modules`（macOS 软链 / Windows Junction），并自动写入本地 `.git/info/exclude` 保持工作区干净；
  - 自动同步 `.env.local` 与 `.agents / .claude / .gemini` 本地配置。
- **带走未提交改动**：在主分支改了一半才想起忘切分支时，勾选 **「带走当前未提交改动」** 自动完成 `stash → 建树 → pop`。
- **与 Antigravity 会话自动联动**：
  - 每个工作树自动在左侧生成带 `🌿 <名称> · <仓库名>` 标识的独立项目与独立会话，切入工作树自动切换对应会话；
  - 处于子工作树时，右侧面板顶部自动高亮 **`🌲 工作树`** 标识并提供一键 **`🏠 回主区`** 按钮；
  - 移除工作树时自动防误删未推送提交，支持 `仅移目录`、`移+删本地`、`移+删本地与远程`，并同步清理左侧项目与会话；
  - 支持 **`🧹 清理已合入`** 批量回收已合入主干的干净工作树，以及 **`清理残留`** 一键清除失效僵尸项目。

### 2. 日常 Git 全流程提效
- **本地 / 远程分支**：一键切换、拉取、拉并合并、发布/推送、安全删本地及远程分支；任意分支均支持点 **`+树`** 一键转为工作树。
- **提交与 Diff**：行内查看文件 Diff、双击直接打开文件、单文件撤销/暂存、支持 **✨ AI 生成规范 Commit Message**、撤回上次提交（`reset --soft HEAD~1`）。
- **合并冲突处理**：冲突文件预览、右键/按钮一键「用我的 / 用他们的」或发送给 **AI 解决冲突**；MR 流程检测到冲突时自动浮现 **「⚡ 工作树解冲突」** 隔离解决并推送销毁。
- **子仓库联动**：自动识别 Git Submodule 并在底部提供独立折叠面板管理。

---

## 五、`ghostty-terminal` 核心功能一览
- 右侧边栏内嵌多标签交互式终端，自动定位到当前会话绑定的工作区目录；
- macOS 支持一键唤起外部 Ghostty / Terminal；Windows 自动适配 PowerShell / Windows Terminal。

---

## 六、常见问题

1. **安装后右侧看不到插件图标？**
   - 请完全退出并重新打开 Antigravity 客户端，确认 `~/.gemini/config/plugins/` 下存在 `git-branches` 和 `ghostty-terminal` 两个文件夹，并在「插件/自定义设置」中已开启。
2. **Windows 下打开 `ghostty-terminal` 提示找不到 Python？**
   - 从官网或 Microsoft Store 安装 Python 3（安装时勾选 `Add python.exe to PATH`），重启 Antigravity 即可。
3. **Windows 下创建 Worktree 共享 `node_modules` 需要管理员权限吗？**
   - 不需要。插件在 Windows 上使用的是目录联接（Junction），普通用户权限即可无感创建与安全移除。
4. **Windows 更新/重装/卸载时报错 `Error: EBUSY: resource busy or locked, rmdir ...ghostty_terminal`？**
   - **原因**：Antigravity 客户端或 `ghostty-terminal` 的 Python sidecar 后台进程仍在运行，锁定了旧插件目录。
   - **解决**：先**完全退出 Antigravity 客户端**（若任务管理器中仍有残留 `python.exe` 占用该目录可一并结束），然后直接重新运行 `node "$HOME\.antigravity-plugins\install.mjs"`（若已 clone 过仓库，无需重复 `git clone`），完成后再打开客户端即可。
