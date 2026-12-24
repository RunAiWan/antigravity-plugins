# Antigravity 效率插件包（GitFlow 工作台 + 悬浮终端 + AI 协议转换）

> 当前版本：**`git-panel v2.0.18`** · **`ghostty-terminal v2.0.13`** · **`ai-gateway-bridge v2.0.12`** · 查看完整 [更新日志 (CHANGELOG.md)](./CHANGELOG.md) · [GitHub Releases](https://github.com/RunAiWan/antigravity-plugins/releases)

一套面向 **Antigravity Desktop** 的零依赖增强插件，原生兼容 **macOS / Windows**，支持浅色与深色主题自适应，三款插件版本号各自独立并内置 GitHub 新版本检测：

1. **`git-panel`（GitFlow 工作台）**：Vue 3 + TypeScript 模块化架构，可视化管理 Git 分支、**Git Worktree（工作树）**、代码 Diff、Blame、AI 生成提交说明、合并冲突（含 AI 解冲突与工作树隔离解冲突）、贮藏（Stash）、提交历史与一键建 MR。（注：原 `git-branches` 目录已归档保留，后续新功能与修复统一在 `git-panel` 维护。）
2. **`ghostty-terminal`（悬浮 / 侧栏终端）**：在顶栏提供随用随收的**悬浮终端**与多标签交互式终端（macOS 走 PTY + zsh/bash，Windows 走零依赖 ConPTY + PowerShell/CMD），并支持一键唤起外部终端。
3. **`ai-gateway-bridge`（AI 协议转换）**：本地零依赖协议桥接，将上游 AI 网关中的 **Anthropic（`/v1/messages`）** 与 **OpenAI** 模型实时转换为 **Google GenAI（`genai`）** 与 **OpenAI Chat Completions** 双协议，让 Antigravity（AGY）/ CC Switch 无缝使用全部模型并完整支持**聊天传图与 `read_file` 看图**；支持流式 SSE、思考链、行内思考等级热切换、工具调用、一键批量测可用、一键同步 CC Switch 与后台独立常驻（开机自启，打开 Antigravity 即可直接使用）。

---

## 一、快速安装

### 方式 A：一行命令安装 / 更新（推荐，秒级增量拉取 + 交互式按需勾选插件）

> 安装脚本会列出全部三款插件并**让你按需选择要安装的插件**（直接回车 = 全部）以及按需询问是否安装 Python 3；也支持传参静默指定：`--all`、`--only=git-panel,ai-gateway-bridge`、`--skip=ghostty-terminal`、`--uninstall`。
>
> 本地缓存目录为 `~/.antigravity-plugins`，首次浅克隆，后续更新走 `git pull` 增量拉取仅需 1~2 秒。Windows 在外部 PowerShell 中执行时，脚本会自动关闭并重启 Antigravity 以释放文件占用；若在 Antigravity 内置终端中执行遇到占用提示，请先手动关闭客户端后重试。

**macOS / Linux：**
```bash
curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.sh | sh
```

**Windows（PowerShell，兼容 Win10/11 默认 PowerShell 5.1+）：**
```powershell
irm https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.ps1 | iex
```

> 上述短命令底层即执行 `~/.antigravity-plugins` 的 `git pull` 增量拉取（首次浅克隆、直连失败自动切国内镜像、无 `git` 自动回退 `update.js`）+ `node install.mjs`，保留完整交互式插件勾选与 Python 3 安装询问。
>
> 如不想走短链脚本，也可直接运行等价原生命令：
> - macOS / Linux：`d="$HOME/.antigravity-plugins"; if [ -d "$d/.git" ]; then git -C "$d" pull; else rm -rf "$d" && git clone --depth 1 https://github.com/RunAiWan/antigravity-plugins.git "$d"; fi && node "$d/install.mjs"`
> - Windows (PowerShell)：`$d="$HOME\.antigravity-plugins"; if(Test-Path "$d\.git"){git -C $d pull}else{git clone --depth 1 https://github.com/RunAiWan/antigravity-plugins.git $d}; node "$d\install.mjs"`

> 默认采用**复制模式**写入 `~/.gemini/config/plugins/`（确保 Antigravity 客户端稳定识别插件目录，避免 Windows Junction / 软链接不被扫描的问题）。

### 方式 B：下载仓库压缩包双击安装（零命令行）
1. 下载并解压本仓库。
2. **macOS 用户**：双击 `install-mac.command`（如提示权限受限，右键 → 打开，或在终端执行 `node install.mjs`）。
3. **Windows 用户**：双击 `install-win.bat`。

### 生效方式
安装完成后，**重启 Antigravity 客户端**（Windows 在外部 PowerShell 执行会自动重启），即可在右侧扩展栏看到 **`GitFlow 工作台`**，并在顶栏「打开 IDE」旁看到 **`>_ 终端`** 悬浮入口。

---

## 二、更新与卸载

- **插件内自动检测更新（`v1.2.0+`）**：
  打开插件面板后会在后台静默检查 GitHub 最新 Release（本地缓存 6 小时，离线自动跳过）。检测到新版本时，右上角工具栏会出现琥珀色 **`🆕 vX.X.X`** 按钮，点击即可一键拉取更新（如文件被占用则自动复制更新命令到剪贴板）。
- **命令行更新插件**：
  ```bash
  # macOS / Linux
  git -C ~/.antigravity-plugins pull && node ~/.antigravity-plugins/install.mjs

  # Windows (在外部 PowerShell 执行时，会自动关闭并重启 Antigravity 客户端)
  git -C "$HOME\.antigravity-plugins" pull; node "$HOME\.antigravity-plugins\install.mjs"
  ```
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
| **`git-panel`** | Node.js 18+、Git | Node.js 18+、Git |
| **`ghostty-terminal`** | Python 3（系统自带） | **需 Python 3**（仅侧边栏/悬浮内嵌终端需要；脚本会说明用途并询问是否通过 `winget` 安装） |
| **`ai-gateway-bridge`** | Node.js 18+（仅使用 CC Switch 一键同步时若 Node 较旧需 Python 3 兜底） | 同左 |

---

## 四、`git-panel`（GitFlow 工作台）详细功能指南

### 1. 提交、Diff 与 AI 提交说明
<p align="center">
  <img src="./docs/git-branches-changes.png" alt="git-branches 提交、Diff 与 AI 生成提交说明界面" width="380" />
</p>

- **改动分组与行内 Diff**：清晰区分「暂存的更改」与「更改」列表，点击任意文件即可展开行内 Diff 预览，支持单文件/批量暂存（`+`）、取消暂存（`−`）、撤销改动，双击或点击跳转图标可直接在编辑器中打开文件。
- **AI 生成规范 Commit Message**：点击输入框右上角 **`✨ 生成`**，自动结合当前暂存区（或工作区）Diff 生成结构化提交说明，支持切换 AI 模型并通过 **`测可用`** 按钮一键校验模型连通性与延迟。
- **快捷提交与撤回**：支持 **`✓ 提交`**、`提交并 Push`，以及一键 **撤回上次提交**（`git reset --soft HEAD~1`，保留所有改动到暂存区）。

### 2. 可视化 Git Worktree（多分支并行开发）
<p align="center">
  <img src="./docs/git-branches-worktree.png" alt="git-branches 工作树管理界面" width="380" />
</p>

无需 `git stash` 或反复切分支中断当前开发，直接在 **「工作树」** 页签可视化操作：
- **三种一键创建模式**：
  - **✨ 新建分支**：默认优先锁定 `origin/master`（自动先拉最新），防止误基于半成品分支切出串代码；支持自定义中文/英文目录名。
  - **📂 已有分支**：检出已有本地或远程分支（自动快进；遇到 `uat / test / demo / stage / pre_prod` 等受保护环境分支自动走 `--detach` 游离检出，不污染本地分支）。
  - **🔍 临时游离 (Detach)**：适合临时查代码、对比版本或解冲突。
- **前端工程开箱即跑**：
  - 自动在同级 `<仓库名>-worktrees/` 下生成工作树目录；
  - 自动离线初始化 Git 子模块（`--reference` 复用主仓库对象）；
  - 自动共享主仓库（及子模块）的 `node_modules`（macOS 软链 / Windows Junction），并自动写入本地 `.git/info/exclude` 保持工作区干净；
  - 自动同步 `.env.local` 与 `.agents / .claude / .gemini` 本地配置。
- **带走未提交改动**：在主分支改了一半才想起忘切分支时，勾选 **「带走当前未提交改动」** 自动完成 `stash → 建树 → pop`。
- **与 Antigravity 会话自动联动**：
  - 每个工作树自动在左侧生成带 `🌿 <名称> · <仓库名>` 标识的独立项目与独立会话，切入工作树自动切换对应会话；
  - 处于子工作树时，右侧面板顶部自动高亮 **`🌲 工作树`** 标识并提供一键 **`🏠 回主区`** 按钮；
  - 移除工作树时自动防误删未推送提交，支持 `仅移目录`、`移+删本地`、`移+删本地与远程`，并同步清理左侧项目与会话；
  - 支持 **`🧹 清理已合入`** 批量回收已合入主干的干净工作树，以及 **`清理残留`** 一键清除失效僵尸项目。

### 3. 贮藏（Stash）、分支管理与提交历史
<p align="center">
  <img src="./docs/git-branches-stash.png" alt="git-branches Stash 贮藏列表界面" width="380" />
</p>

- **Stash 贮藏管理**：右上角快捷 **`Stash`** 按钮或「贮藏」页签一键 **`+ 贮藏当前改动`**，支持每条记录一键 **`Pop`**、**`应用`** 或 **`删`**。
- **本地 / 远程分支**：一键切换、拉取（`Fetch` / `Pull`）、推送（`Push`）、安全删除本地及远程分支；任意分支均支持点 **`+树`** 一键转为独立工作树。
- **提交日志与子仓库**：在「日志」页签按时间线浏览提交记录并展开每次提交的文件变更；自动识别 Git Submodule 并在底部提供独立切换/管理入口。

### 4. 合并冲突处理 & 一键建 MR
- **手动 & AI 解冲突**：存在合并冲突时顶部自动弹出合并横幅，支持查看冲突块对比、右键/按钮一键「用我的 / 用他们的」，或交给 **AI 解决冲突**；AI 解完后保留在未暂存区供确认，支持按文件恢复原始冲突标记或切换模型重解。
- **手动命令同步感知**：即使你在终端或对话中手动解决冲突并 `git add`，面板也会在 2.5~3 秒内自动同步为「冲突已全部解决，可直接完成合并提交」。
- **一键建 MR 与隔离解冲突**：内置项目 `npm run mr` 交互流程（支持多目标环境分支勾选、自动合并与日志实时输出）；若遇到服务端 MR 冲突，自动浮现 **「⚡ 工作树解冲突」**，在临时工作树中解决并推送后自动清理。
- **浅色 / 深色主题 & Windows 编码兼容**：全部横幅、目标分支标签、日志框与 Diff 高亮均自适应浅色与深色模式，Windows 下自动处理 UTF-8 / GBK 输出防乱码。

---

## 五、`ghostty-terminal` 详细功能指南（悬浮终端）

<p align="center">
  <img src="./docs/ghostty-terminal-float.png" alt="ghostty-terminal 顶栏悬浮终端界面" width="520" />
</p>

- **顶栏悬浮终端（随用随收）**：自动在 Antigravity 顶栏「打开 IDE」旁注入 **`>_ 终端`** 按钮，点击即可呼出悬浮终端窗，不占用右侧边栏宝贵宽度，再次点击或按右上角关闭即可收起并保留后台会话。
- **多标签实时交互终端**：
  - macOS 原生走 PTY（支持 `zsh` / `bash` 与完整 ANSI/Powerlevel10k 配色渲染）；
  - Windows 通过零第三方依赖的 Python `ctypes` 调用原生 `CreatePseudoConsole (ConPTY)`，自动适配 `pwsh` / `powershell` / `cmd`；
  - 支持 **`+` 新建多标签**、**`清屏`**、**`终止`**（发送 `Ctrl+C`）。
- **自动跟随工作区与 Worktree**：切换会话或切入不同工作树时，自动定位到当前工作区根目录启动终端。
- **一键唤起外部终端**：右上角下拉菜单支持直接用外部终端打开当前目录（macOS 支持 Ghostty / Terminal / iTerm2，Windows 支持 Windows Terminal / PowerShell / CMD）。

---

## 六、`ai-gateway-bridge` 详细功能指南（AI 协议转换）

<p align="center">
  <img src="./docs/ai-gateway-bridge-models.png" alt="ai-gateway-bridge 模型列表、批量测可用与行内思考等级切换界面" width="380" />
</p>

面向企业 / 团队自建 AI 网关（如 NewAPI / OneAPI 类分发网关）的本地协议桥接插件：很多网关上的模型只开放 **Anthropic `/v1/messages`** 协议，或直连 OpenAI 协议时在 Antigravity 中无法看图。本插件在本地 `127.0.0.1:18910` 起一个零依赖双协议转换层（**Google GenAI `genai` + OpenAI Chat Completions**），一键打通 Antigravity（AGY）与 CC Switch，并完整支持**聊天粘贴截图与 `read_file` 看图**：

- **按模型自动分流 + 原生 GenAI 多模态**：读取网关 `/v1/models` 的 `supported_endpoint_types`，仅支持 Anthropic 的模型自动双向转换（完整支持流式 SSE、思考链 `thought` / `reasoning_content`、`tools` / 多轮多模态 `tool_result`、图片、`reasoning_effort`、Token 统计）；支持 OpenAI 的模型支持 GenAI 转换与原生透传（同时兼容 `/v1/chat/completions` 与 `/v1/responses`）。
- **行内思考等级即选即生效**：每个模型名称右侧直接提供思考等级下拉框（`跟随客户端` / `关闭思考` / `low 2K` / `medium 8K` / `high 16K` / `xhigh 24K` / `max 32K`），**点选即自动保存并立即对下一条请求生效**，无需重启插件或 CC Switch（协议转换与原生透传模型均生效），完整兼容深/浅色主题与 Windows。
- **能力标签与一键批量测可用**：模型卡片直观展示 `默认` 标识、上下文/推理/图片能力标签，支持按关键词筛选；点击 **「⚡ 一键全测」** 并发检测全部模型，直观展示 可用 / 额度超限 / 鉴权失败 / 超时。
- **一键接入 AGY / CC Switch**：自动备份 `~/.cc-switch/cc-switch.db` 后写入本地桥接地址 `http://127.0.0.1:18910`、协议 `genai` 与全部模型（自动将默认模型置顶第一位，补齐 `supportsImages: true` 并满足 AGY「上下文 ≥ 2×输出」硬规则）；若已在 CC Switch 配过网关渠道，支持**一键导入**地址与 Key。
- **后台独立常驻（推荐开启）**：在「网关配置 → 后台运行模式」一键开启后，桥接服务脱离 Antigravity 独立后台运行（macOS LaunchAgent / Windows 无黑框启动项 / Linux systemd --user，均开机自启、异常保活），**以后直接打开 Antigravity 即可开聊，无需先展开插件**；关闭 Antigravity 后其它客户端仍可继续使用，随时可一键关闭卸载。
- **隐私安全**：插件本体不含任何密钥；API Key 仅保存在本机 `~/.ai-gateway-bridge/config.json`（权限 600）。

### 详细配置步骤（在 CC Switch 配好，打开 Antigravity 即用）

> 完整图文教程（含 CC Switch 手动参数对照表、日常维护及排障 FAQ）请见 👉 **[`ai-gateway-bridge/README.md`](./ai-gateway-bridge/README.md)**

1. **安装并启用插件**：执行上方「方式 A」一行命令（或加 `--only=ai-gateway-bridge` 仅装该插件），安装后重启 Antigravity 并在插件管理中确认启用 **「AI 协议转换」**。
2. **填上游网关与 API Key（「网关配置」标签页）**：若已在 CC Switch 配过任意网关渠道（Claude Code / Codex / Antigravity），首次打开会自动读取，也可点 **「从 CC Switch 一键导入」**；否则手填上游网关地址（如 `https://your-ai-gateway.example.com`）与个人 API Key，点 **「保存并测试连接」**，确认顶部绿点亮起。
3. **测试可用并一键同步到 CC Switch**：在 **「模型与测可用」** 点 **「⚡ 一键全测」** 确认可用模型 → 切到 **「接入 AGY」** 选好渠道名称与默认模型 → 点击 **「🚀 一键同步到 AGY」**（自动写入 `http://127.0.0.1:18910` + `Gemini 原生（genai）` 协议 + 合规模型参数与 `支持图片输入`）。
4. **在 CC Switch 切换启用该供应商（关键）**：**完全退出并重新打开一次 CC Switch** → 左侧「应用」选 **`Antigravity`** → 连接模式选 **`直连`** → 点击刚同步的供应商右侧 **`▷`（切换）** 按钮使其变为蓝色 **`• 使用中`**（CC Switch 会自动将配置写入 `~/.gemini/config/config.json`）。
5. **开启「后台独立常驻」实现开箱即用（推荐）**：回到插件 **「网关配置 → 后台运行模式」** 点击 **「开启后台独立常驻」**（开机自启，无需每次手动开插件）→ **重启一次 Antigravity** 即可直接使用全部模型与看图能力；之后每次直接打开 Antigravity 就能开聊！
6. **不打开 Antigravity 直接在 CC Switch 预配置**：新设备也可命令行装完插件后提前写好 `~/.ai-gateway-bridge/config.json` 并一键拉起后台常驻，然后在 CC Switch 的 `Antigravity` 页点 **`+ 添加供应商`**，填写 `请求地址` = `http://127.0.0.1:18910`（⚠️ 不带 `/v1`）、`协议` = **`Gemini 原生（genai）`**、`API Key` = 上游 Key（或 `sk-bridge`），确认 `上下文窗口 ≥ 2 × 输出上限` 且开启 **`支持图片输入`**，保存并切换后直接打开 Antigravity 即可使用；详见 [`ai-gateway-bridge/README.md`](./ai-gateway-bridge/README.md#三不打开-antigravity-时如何在-cc-switch-预配置含手动参数对照)。
7. **日常调思考等级**：直接点任意模型右侧下拉框切换档位，选择即生效，无需再同步或重启。

<p align="center">
  <img src="./docs/cc-switch-agy-list.png" alt="CC Switch 选择 Antigravity 与直连模式并切换启用本地桥接供应商" width="49%" />
  <img src="./docs/cc-switch-agy-config.png" alt="CC Switch 编辑页面：请求地址、Gemini 原生 genai 协议与模型上下文/图片输入配置" width="49%" />
</p>

---

## 七、常见问题

1. **安装后右侧看不到插件图标？**
   - 请完全退出并重新打开 Antigravity 客户端，确认 `~/.gemini/config/plugins/` 下存在你选择安装的插件文件夹（真实目录而非无效软链），并在「插件/自定义设置」中已开启。
2. **更新按钮 `🆕` 什么时候出现？**
   - 更新检测功能自 **`v1.2.0`** 起内置，打开面板约 1.5 秒后后台检查 GitHub 最新 Release（本地缓存 6 小时）；只有远端版本号高于本机当前版本时才会显示。若本机还是 `v1.0.0` / `v1.1.0`，请先执行一次上方的一行命令升级。
3. **Windows 下 `ghostty-terminal` 提示需要 Python 3？**
   - 仅在侧边栏/悬浮内嵌终端中桥接 ConPTY 时需要 Python 3；`git-branches` 与 Antigravity 原生底部终端均不依赖 Python。安装脚本会提示用途并询问是否通过 `winget` 自动安装，也可手动从 Microsoft Store / python.org 安装（勾选 `Add python.exe to PATH`）。
4. **Windows 下创建 Worktree 共享 `node_modules` 需要管理员权限吗？**
   - 不需要。插件在 Windows 上使用的是目录联接（Junction），普通用户权限即可无感创建与安全移除。
5. **Windows 更新/重装/卸载时报错 `Error: EBUSY: resource busy or locked, rmdir ...ghostty_terminal`？**
   - **原因**：Antigravity 客户端或 `ghostty-terminal` 的 Python sidecar 后台进程仍在运行，锁定了旧插件目录。
   - **解决**：使用外部 PowerShell 执行一步到位命令（会自动关闭并重启客户端）；若是从 Antigravity 内置终端执行遇到提示，先手动完全退出客户端再重试即可。
