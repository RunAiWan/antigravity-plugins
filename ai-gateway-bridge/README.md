# AI 协议转换（Antigravity 插件）

<p align="center">
  <img src="../docs/ai-gateway-bridge-models.png" alt="AI 协议转换面板截图" width="380" />
</p>

将企业 / 团队自建 AI 网关（如 NewAPI / OneAPI 等）中的 **Anthropic (`/v1/messages`)** 与 **OpenAI (`/v1/chat/completions`)** 模型，在本地实时转换为 **Google GenAI (`/v1beta/models/*:streamGenerateContent`)** 与 **OpenAI Chat Completions** 双协议，让 **Antigravity (AGY)** 与 **CC Switch** 无缝使用所有模型，并完整支持**聊天传图与 `read_file` 看图**。

```text
Antigravity ──(读取 ~/.gemini/config/config.json，由 CC Switch 切换写入)──▶
  本地桥接 http://127.0.0.1:18910 (Google GenAI / OpenAI 双协议) ──▶
    上游 AI 网关 (自动按模型分流：Anthropic 双向转换 / OpenAI 透传)
```

## 核心特性
- **零外部依赖、跨平台（macOS / Windows / Linux）**：纯 Node 内置模块实现，默认随 Antigravity 自动启停；推荐在「网关配置」中一键开启 **后台独立常驻**（macOS LaunchAgent / Windows 无黑框启动项 / Linux systemd），开机自启、关闭 Antigravity 后继续运行，真正做到**打开 Antigravity 即可直接使用**。
- **原生 GenAI 多模态协议（解决 AGY 读图拦截）**：自动同步为 `wireProtocol: "genai"`（配合 `supportsImages: true`），完整支持聊天粘贴截图与 `read_file` 多模态图片返回（`FunctionResponse.parts`），同时向下兼容 `/v1/chat/completions` 与 `/v1/responses`。
- **自动按模型分流**：自动读取上游 `/v1/models` 的 `supported_endpoint_types`：
  - 仅支持 `anthropic` → 自动双向转换（完整支持流式 SSE、思考链 `thought` / `reasoning_content`、`tools` / 多轮多模态 `tool_result`、图片、`reasoning_effort`、Token 统计）。
  - 支持 `openai` → 支持 GenAI 转换与 OpenAI 原生透传（同时兼容 `/v1/chat/completions` 与 `/v1/responses`）。
- **行内切换思考等级（即选即生效）**：每个模型名称右侧直接提供思考等级下拉框（`跟随客户端` / `关闭思考` / `low 2K` / `medium 8K` / `high 16K` / `xhigh 24K` / `max 32K`），**点选后自动保存并立即对下一条请求生效**，无需重启插件或 CC Switch（协议转换与原生透传模型均生效）。
- **一键批量测可用**：直观查看每个模型是否可用、延迟、是否额度超限（422）或鉴权失败（401）；展示模型上下文、推理与图片能力标签，支持关键词搜索筛选。
- **一键同步 CC Switch (AGY)**：自动备份 `~/.cc-switch/cc-switch.db`，一键写入本地桥接地址与合规模型参数（自动满足「上下文 ≥ 2×输出」规则，并将默认模型排到第一位）；未安装 CC Switch 也可直接复制本地地址手动配置。
- **隐私安全**：插件目录不含任何个人密钥，配置仅保存在本机 `~/.ai-gateway-bridge/config.json`（权限 `600`）。

---

## 一、安装插件

### 方式 A：一行命令安装 / 更新（推荐）
- **macOS / Linux**：
  ```bash
  d="$HOME/.antigravity-plugins"; if [ -d "$d/.git" ]; then git -C "$d" pull; else rm -rf "$d" && git clone https://github.com/RunAiWan/antigravity-plugins.git "$d"; fi && node "$d/install.mjs" --only=ai-gateway-bridge
  ```
- **Windows（PowerShell）**：
  ```powershell
  $d="$HOME\.antigravity-plugins"; if(Test-Path "$d\.git"){git -C $d pull}else{git clone https://github.com/RunAiWan/antigravity-plugins.git $d}; node "$d\install.mjs" --only=ai-gateway-bridge
  ```

### 方式 B：手动复制插件目录
1. 将整个 `ai-gateway-bridge` 文件夹复制到本机 Antigravity 插件目录：
   - **macOS / Linux**：`~/.gemini/config/plugins/ai-gateway-bridge`
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\ai-gateway-bridge`
2. **重启 Antigravity**，在插件管理中确认已启用 **「AI 协议转换」**，右侧扩展栏即可看到插件图标。

---

## 二、详细配置教程（在 CC Switch 配好，打开 Antigravity 即用）

> **推荐路径**：用插件内置的 **「一键同步到 AGY」** 写入 CC Switch，再在 CC Switch 切换为 **「直连」** 使用，并开启插件 **「后台独立常驻」**，全程约 1 分钟，零手工拼 JSON 踩坑。

### 第 1 步：配置上游网关与 API Key
打开 Antigravity 右侧 **「AI 协议转换」** 面板，切到 **「网关配置」** 标签页：
- **如果你已在 CC Switch 配过上游网关（Claude Code / Codex / Antigravity 任一渠道均可）**：
  - 首次打开插件时会自动识别并填入；也可在顶部的 **「从 CC Switch 一键导入」** 卡片中点击对应渠道直接导入地址与 Key。
- **如果是全新配置**：
  1. **上游网关地址**：填你的网关根地址（例如 `https://your-ai-gateway.example.com`，带或不带 `/v1` 均可，插件会自动规范化）。
  2. **API Key**：填入你的个人上游网关 Key。
  3. **本地监听端口**：保持默认 `18910`（如端口冲突可改其它端口），保持勾选 **「随插件自动启动」**。
  4. 点击 **「保存并测试连接」**。
- **验证**：顶部状态栏出现绿色圆点，显示 `运行中`、`http://127.0.0.1:18910/v1` 与上游网关地址，即表示桥接已跑通。

### 第 2 步：拉取并测试模型可用性
切到 **「模型与测可用」** 标签页：
1. 插件会自动拉取上游模型列表，并按 `协议转换`（仅 Anthropic）与 `原生透传`（支持 OpenAI）自动分组。
2. 点击 **「⚡ 一键全测」** 并发检测全部模型，等待几秒即可看到哪些模型状态为 **可用**（以及各自延迟、上下文长度、推理与图片能力标签）。
3. （可选）按需点击任意模型名称右侧的**思考等级下拉框**调整默认思考档位（如 `medium` / `high` / `关闭思考`），点选即热生效。

### 第 3 步：一键同步配置到 CC Switch (Antigravity)
切到 **「接入 AGY」** 标签页：
1. 确认右上角状态显示已检测到 CC Switch（读取 `~/.cc-switch/cc-switch.db`）。
2. **目标 AGY 渠道**：选择 **新建渠道**，或选择更新你已有的某条 Antigravity 渠道。
3. **渠道显示名称**：填写好辨认的名称（如 `AI 协议转换`）。
4. **默认模型**：在带搜索的下拉框中选一个第 2 步测通的常用模型（插件会自动将其排在模型列表第 1 位）。
5. 点击 **「🚀 一键同步到 AGY」**。
   - 插件会自动先备份数据库到 `~/.cc-switch/backups/`；
   - 自动将请求地址设为 `http://127.0.0.1:18910`，协议设为 `Gemini 原生（genai）`，开启 `支持图片输入`；
   - 自动按 Antigravity 硬性规则补齐所有模型的上下文窗口与输出上限（强制满足 `上下文窗口 ≥ 2 × 输出上限`）。

### 第 4 步：在 CC Switch 中切换激活该供应商（关键步骤）
> 插件写入的是 CC Switch 本地数据库；若 CC Switch 之前已打开，界面内存不会自动刷新。

<p align="center">
  <img src="../docs/cc-switch-agy-list.png" alt="CC Switch 中选择 Antigravity、直连模式并切换启用 AI 协议转换供应商" width="760" />
</p>

1. **完全退出并重新打开一次 CC Switch**（macOS 按 `Cmd + Q` 退出再开；Windows 右键托盘图标退出再开）。
2. 在 CC Switch 左侧栏 **「应用」** 中点击 **`Antigravity`**。
3. 顶部连接模式保持/选择 **`直连`**（直连模式下 CC Switch 不经手请求，Antigravity 直接连接本地 `http://127.0.0.1:18910` 桥接服务，延迟最低、体验最原生）。
4. 找到刚同步的 **`AI 协议转换`**（地址为 `http://127.0.0.1:18910`）卡片，点击卡片右侧的 **`▷`（切换）** 按钮，使其变为蓝色 **`• 使用中`** 状态。
   - 切换成功后，CC Switch 会自动将配置写入 `~/.gemini/config/config.json`（Antigravity 启动时实际读取的网关配置文件）。

### 第 5 步：开启「后台独立常驻」—— 实现“打开 Antigravity 就能直接用”（强烈推荐）
为了让你**以后开机或随时打开 Antigravity 时无需先点开右侧插件面板，也无需等待插件冷启动**，强烈建议开启后台独立常驻：
1. 回到 Antigravity 的 **「AI 协议转换 → 网关配置」** 标签页，滚到底部 **「后台运行模式」** 卡片。
2. 点击 **「开启后台独立常驻」**，等待状态变为常驻运行即可：
   - **macOS**：自动注册用户级 LaunchAgent（`~/Library/LaunchAgents/com.agb.ai-gateway-bridge.plist`），开机自启、异常自动拉起；
   - **Windows**：自动写入无黑框用户启动项（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ai-gateway-bridge.vbs`），全程静默无黑窗；
   - **Linux**：自动注册 `systemd --user` 服务。
3. 开启后，桥接服务脱离 Antigravity 独立常驻在 `127.0.0.1:18910`：
   - **日常体验**：直接打开 Antigravity 即可立刻对话，不再依赖先展开插件；关闭 Antigravity 后其它客户端也仍可继续使用本地桥接。
   - 随时可在同一位置点击关闭，自动停止并卸载开机启动项，切回「随插件运行」。

### 第 6 步：重启 / 打开 Antigravity 开始使用
1. 首次在 CC Switch 激活该供应商后，**重启一次 Antigravity**（让客户端加载刚写入的 `~/.gemini/config/config.json`）。
2. 打开任意会话，在模型选择器中即可看到同步好的全部模型，默认模型已排在首位，可直接对话、调用工具、粘贴截图与 `read_file` 看图。
3. **后续日常使用**：以后只要 CC Switch 保持选中该供应商且本地桥接已开启后台独立常驻，每次**直接打开 Antigravity 就可以使用**，无需重复上述任何步骤！

---

## 三、不打开 Antigravity 时如何在 CC Switch 预配置（含手动参数对照）

如果你**还没有打开 Antigravity**（比如新设备刚装好，想先在 CC Switch 配好、切过去，然后一打开 Antigravity 就直接用），或想点供应商卡片右侧 **`✎`（编辑）** 核对参数，按下面步骤操作：

### 第 1 步：让本地桥接 `18910` 拿到上游网关配置（二选一）
先通过上方「方式 A」命令安装 `ai-gateway-bridge` 插件（全程命令行，无需打开 Antigravity），然后二选一：

- **方式 A（最省事，前提：CC Switch 的 `Claude Code` / `Codex` 等其它应用中已配过上游网关）**：
  - 无需额外写任何配置，直接跳到下方第 2 步在 CC Switch 里手动添加供应商；之后打开 Antigravity 时，插件会自动从 CC Switch 的其它渠道读取上游地址与 Key 并拉起 `18910` 端口。
  - *注意*：此方式在打开 Antigravity 前 `18910` 尚未监听，第 2 步的「模型 ID」需先点 **`+ 手动添加`** 填写（此时点「获取模型列表」会连不上）。
- **方式 B（彻底不打开 Antigravity，且在 CC Switch 中可直接点「获取模型列表」）**：
  1. 新建文件 `~/.ai-gateway-bridge/config.json`（Windows 为 `%USERPROFILE%\.ai-gateway-bridge\config.json`）：
     ```json
     {
       "upstreamBase": "https://your-ai-gateway.example.com",
       "apiKey": "你的上游网关Key",
       "host": "127.0.0.1",
       "port": 18910,
       "autoStart": true,
       "keepRunningInBackground": true
     }
     ```
  2. 命令行一键拉起**后台独立常驻**（之后开机自启，无需先打开 Antigravity）：
     - **macOS / Linux**：
       ```bash
       node -e "import(process.env.HOME+'/.gemini/config/plugins/ai-gateway-bridge/sidecars/ai_gateway_bridge/daemon_manager.mjs').then(m=>m.installAndStartDaemon({host:'127.0.0.1',port:18910})).then(r=>console.log('已启动:',r))"
       ```
     - **Windows（PowerShell）**：
       ```powershell
       node -e "import('file:///'+process.env.USERPROFILE.replace(/\\/g,'/')+'/.gemini/config/plugins/ai-gateway-bridge/sidecars/ai_gateway_bridge/daemon_manager.mjs').then(m=>m.installAndStartDaemon({host:'127.0.0.1',port:18910})).then(r=>console.log('已启动:',r))"
       ```

### 第 2 步：在 CC Switch 中添加 / 核对 `Antigravity` 供应商
打开 **CC Switch** → 左侧 **「应用」** 点击 **`Antigravity`** → 顶部连接模式选 **`直连`** → 点右上角 **`+ 添加供应商`**（或点已有卡片右侧 **`✎` 编辑**），对照下图与参数表填写：

<p align="center">
  <img src="../docs/cc-switch-agy-config.png" alt="CC Switch Antigravity 供应商编辑页面配置示例（请求地址、Gemini 原生 genai 协议与模型上下文/图片输入参数）" width="760" />
</p>

| CC Switch 编辑页字段 | 推荐填法与说明 |
| :--- | :--- |
| **名称 `*`** | 自定义便于识别的名称，例如 `AI 协议转换` |
| **API Key `*`** | 填你的上游网关个人 Key（走方式 B 时也可填 `sk-bridge`，桥接会自动使用 `~/.ai-gateway-bridge/config.json` 中已保存的 Key） |
| **请求地址** | `http://127.0.0.1:18910`（⚠️ 填到端口即可，**不要加 `/v1`**，Antigravity 会按协议自动拼接 `/v1beta` 或 `/v1`） |
| **协议** | 下拉选择 **`Gemini 原生（genai）`**（强烈推荐，完整支持聊天传图与 `read_file` 看图） |
| **模型 ID** | 走方式 B 可直接点 **`获取模型列表`** 自动拉取，走方式 A 点 **`+ 手动添加`**；第 1 行带 **`默认`** 标识（点某行右侧 **`↑`** 可设为默认） |
| **模型高级参数**（点模型左侧 **`>`** 展开） | • **上下文窗口 / 输出上限**：非 Gemini / GPT / Claude 系列模型（如 Qwen / GLM / Kimi / DeepSeek）**必须填写**，且满足 **`上下文窗口 ≥ 2 × 输出上限`**（例如 `1000000` / `65536` 或 `200000` / `65536`）<br>• **支持图片输入**：支持看图的模型**务必打开橙色开关**（否则 Antigravity 会拦截非 Gemini/Claude/GPT 模型的读图）<br>• **思考等级**：`直连` 模式下非 Gemini 4 模型建议直接在「AI 协议转换」插件面板行内切换思考等级（即选即生效） |

### 第 3 步：切换启用，打开 Antigravity 直接使用
点击右下角 **`保存`** → 回到 `Antigravity` 列表页点击该供应商右侧 **`▷`（切换）** 启用为蓝色 **`• 使用中`**（CC Switch 自动写入 `~/.gemini/config/config.json`）→ **直接打开 Antigravity 即可使用**。

> **补充说明**：
> - **不装插件直连上游网关**：如果压根不经本地桥接，把「请求地址」改成上游网关真实地址即可；但上游中**仅支持 Anthropic (`/v1/messages`) 的模型**会无法使用，且选 `OpenAI 兼容` 时读图能力受限。
> - **接入其它 OpenAI 兼容客户端（非 AGY）**：将 Base URL 填为 `http://127.0.0.1:18910/v1`，API Key 填上游 Key（或 `sk-bridge`），即可直接兼容 `/v1/chat/completions` 与 `/v1/responses`。

---

## 四、日常使用与维护

| 场景 | 操作方式 | 是否需重启 CC Switch / Antigravity |
| :--- | :--- | :--- |
| **调整某模型思考等级** | 在「模型与测可用」直接点模型右侧下拉框选择档位 | **无需**，下一条消息立即热生效 |
| **更换上游 API Key / 网关地址** | 在「网关配置」修改并点「保存并测试连接」 | **无需**（若 CC Switch 填的是旧 Key，可再点一次「一键同步到 AGY」同步更新） |
| **上游新增模型 / 更换默认模型** | 先在「模型与测可用」点「刷新」→ 切到「接入 AGY」点「🚀 一键同步到 AGY」 | 若该渠道已是 CC Switch 当前渠道，插件会自动同步写入 `~/.gemini/config/config.json`，**重启一次 Antigravity** 即可看到新列表；若切换了其它渠道则需重启 CC Switch 并重新激活 |
| **修改本地监听端口** | 在「网关配置」改端口保存 → 再去「接入 AGY」重新同步一次 | 需在 CC Switch 重新切换激活该供应商并重启 Antigravity |
| **查看实时请求与排错日志** | 点击面板右上角 **「日志」** 按钮（独立后台模式同时落盘至 `~/.ai-gateway-bridge/daemon.log`） | — |

---

## 五、常见问题排查（FAQ）

1. **点完「一键同步到 AGY」，在 CC Switch 里看不到新供应商或模型没变？**
   - CC Switch 启动时会缓存数据库内容。请**完全退出（`Cmd + Q` / 托盘退出）并重新打开 CC Switch**，在左侧选 **`Antigravity`**，点击新供应商右侧 **`▷`（切换）** 启用。
2. **打开 Antigravity 发消息报错 `ECONNREFUSED 127.0.0.1:18910` 或连接失败？**
   - 说明本地桥接服务当前未在监听 `18910` 端口。
   - **排查**：在浏览器打开 `http://127.0.0.1:18910/health`，正常应返回包含 `"service":"ai-gateway-bridge","running":true` 的 JSON。
   - **解决**：打开右侧「AI 协议转换」插件面板确认顶部绿点亮起；建议在 **「网关配置 → 后台运行模式」** 开启 **「后台独立常驻」**，彻底避免以后打开 Antigravity 时插件尚未唤醒导致的连接失败。
3. **已在 CC Switch 切换为 `• 使用中`，但 Antigravity 里还是旧模型？**
   - Antigravity 在启动时读取 `~/.gemini/config/config.json`。在 CC Switch 切换供应商后，请**重启一次 Antigravity** 生效。
4. **聊天不能粘贴截图，或者 `read_file` 看图片报「当前模型不支持」？**
   - 原因是 CC Switch 供应商仍在使用旧的 `OpenAI 兼容` 协议，或模型详情里的 **「支持图片输入」** 开关未开启。
   - **解决**：打开插件 **「接入 AGY」** 重新点一次 **「🚀 一键同步到 AGY」**（会自动设为 `Gemini 原生（genai）` 并开启 `支持图片输入`），再重启 CC Switch 切一次供应商并重启 Antigravity 即可。
5. **手动在 CC Switch 配置时提示上下文/输出 Token 校验失败或一对话就报错？**
   - 非 Gemini / GPT / Claude 系列模型必须填写「上下文窗口」，且 Antigravity 强制要求 `上下文窗口 ≥ 2 × 输出上限`（如上下文 128K 时输出上限不能超过 64K）。直接使用插件「一键同步到 AGY」会自动按规则补齐合规参数。
6. **端口 `18910` 被占用怎么办？**
   - 在插件 **「网关配置」** 将端口改为其它空闲端口（如 `18911`）并点 **「保存并测试连接」**，然后到 **「接入 AGY」** 重新同步并重启 CC Switch 激活即可。
