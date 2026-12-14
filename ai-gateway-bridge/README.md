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

> **推荐路径**：用插件内置的 **「一键同步到 AGY」** 写入 CC Switch，再开启 **「后台独立常驻」**，全程约 1 分钟，零手工拼 JSON 踩坑。

### 第 1 步：配置上游网关与 API Key
打开 Antigravity 右侧 **「AI 协议转换」** 面板，切到 **「网关配置」** 标签页：
- **如果你已在 CC Switch 配过上游网关（Claude / Codex / AGY 任一渠道均可）**：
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

### 第 3 步：一键同步配置到 CC Switch (AGY)
切到 **「接入 AGY」** 标签页：
1. 确认右上角状态显示已检测到 CC Switch（读取 `~/.cc-switch/cc-switch.db`）。
2. **目标 AGY 渠道**：选择 **新建渠道**，或选择更新你已有的某条 AGY 渠道。
3. **渠道显示名称**：填写好辨认的名称（如 `AI 协议转换` 或 `公司网关-本地桥接`）。
4. **默认模型**：在带搜索的下拉框中选一个第 2 步测通的常用模型（插件会自动将其排在模型列表第 1 位）。
5. 点击 **「🚀 一键同步到 AGY」**。
   - 插件会自动先备份数据库到 `~/.cc-switch/backups/`；
   - 自动将 AGY 地址指向 `http://127.0.0.1:18910`，协议设为 `genai`（Google GenAI），开启 `supportsImages: true`；
   - 自动按 Antigravity 硬性规则补齐所有模型的上下文与最大输出（强制满足 `maxTokens ≥ 2 × maxOutputTokens`）。

### 第 4 步：在 CC Switch 中切换激活该渠道（关键步骤）
> 插件写入的是 CC Switch 本地数据库；若 CC Switch 之前已打开，界面内存不会自动刷新。

1. **完全退出并重新打开一次 CC Switch**（macOS 按 `Cmd + Q` 退出再开；Windows 右键托盘图标退出再开）。
2. 在 CC Switch 顶部切换到 **`AGY`（Antigravity）** 标签页。
3. 找到刚才同步生成的渠道卡片，点击 **启用 / 切换为当前渠道**。
   - 切换成功后，CC Switch 会把配置写入 `~/.gemini/config/config.json`（Antigravity 启动时实际读取的网关配置文件）。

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
1. 首次在 CC Switch 激活该渠道后，**重启一次 Antigravity**（让客户端加载刚写入的 `~/.gemini/config/config.json`）。
2. 打开任意会话，在模型选择器中即可看到同步好的全部模型，默认模型已排在首位，可直接对话、调用工具、粘贴截图与 `read_file` 看图。
3. **后续日常使用**：以后只要 CC Switch 保持选中该渠道且本地桥接在运行（已开启后台独立常驻），每次**直接打开 Antigravity 就可以使用**，无需重复上述任何步骤！

---

## 三、在 CC Switch 中手动配置 / 核对参数

如果你不想使用一键同步，或想在 CC Switch 的 **AGY** 标签页里检查刚才同步出来的参数是否正确，可对照下表：

| CC Switch (AGY) 配置项 | 对应配置键 | 推荐填法与说明 |
| :--- | :--- | :--- |
| **应用类型** | `app_type` | 顶部切换至 **`AGY`（Antigravity）** |
| **请求地址 (Base URL)** | `env.GOOGLE_GEMINI_BASE_URL` | `http://127.0.0.1:18910`（⚠️ 走 `genai` 协议时**不要加 `/v1`**） |
| **API Key** | `env.GEMINI_API_KEY` | 填你的上游网关个人 Key（或填 `sk-bridge`，桥接会自动使用本机 `~/.ai-gateway-bridge/config.json` 中已保存的 Key） |
| **通信协议** | `gateway.wireProtocol` | 选 **`genai`（Google GenAI）**（强烈推荐，完整支持聊天传图与 `read_file` 看图） |
| **默认模型** | `env.GEMINI_MODEL` / `gateway.defaultModel` | 填写上游可用模型 ID（如 `claude-sonnet-4-6` 等，建议同时放在模型列表第 1 位） |
| **模型参数 (`modelOptions`)** | `maxTokens` / `maxOutputTokens` / `supportsImages` | 必须满足 **`maxTokens ≥ 2 × maxOutputTokens`**（例如 `200000` / `65536`）；支持看图的模型勾选 `supportsImages: true` |

**CC Switch `AGY` 渠道 `settings_config` 参考结构：**
```json
{
  "env": {
    "GOOGLE_GEMINI_BASE_URL": "http://127.0.0.1:18910",
    "GEMINI_API_KEY": "sk-your-key",
    "GEMINI_MODEL": "your-default-model"
  },
  "config": {
    "model": { "name": "your-default-model" }
  },
  "gateway": {
    "wireProtocol": "genai",
    "models": ["your-default-model", "another-model"],
    "defaultModel": "your-default-model",
    "modelOptions": {
      "your-default-model": {
        "maxTokens": 200000,
        "maxOutputTokens": 65536,
        "supportsImages": true,
        "effortVariants": ["low", "medium", "high", "xhigh", "max"],
        "defaultEffort": "medium"
      }
    }
  }
}
```

> **接入其它 OpenAI 兼容客户端（非 AGY）**：只需将 Base URL 填为 `http://127.0.0.1:18910/v1`，API Key 填上游 Key（或 `sk-bridge`），即可直接兼容 `/v1/chat/completions` 与 `/v1/responses`。

---

## 四、日常使用与维护

| 场景 | 操作方式 | 是否需重启 CC Switch / Antigravity |
| :--- | :--- | :--- |
| **调整某模型思考等级** | 在「模型与测可用」直接点模型右侧下拉框选择档位 | **无需**，下一条消息立即热生效 |
| **更换上游 API Key / 网关地址** | 在「网关配置」修改并点「保存并测试连接」 | **无需**（若 CC Switch 填的是旧 Key，可再点一次「一键同步到 AGY」同步更新） |
| **上游新增模型 / 更换默认模型** | 先在「模型与测可用」点「刷新」→ 切到「接入 AGY」点「🚀 一键同步到 AGY」 | 若该渠道已是 CC Switch 当前渠道，插件会自动同步写入 `~/.gemini/config/config.json`，**重启一次 Antigravity** 即可看到新列表；若切换了其它渠道则需重启 CC Switch 并重新激活 |
| **修改本地监听端口** | 在「网关配置」改端口保存 → 再去「接入 AGY」重新同步一次 | 需在 CC Switch 重新激活该渠道并重启 Antigravity |
| **查看实时请求与排错日志** | 点击面板右上角 **「日志」** 按钮（独立后台模式同时落盘至 `~/.ai-gateway-bridge/daemon.log`） | — |

---

## 五、常见问题排查（FAQ）

1. **点完「一键同步到 AGY」，在 CC Switch 里看不到新渠道或模型没变？**
   - CC Switch 启动时会缓存数据库内容。请**完全退出（`Cmd+Q` / 托盘退出）并重新打开 CC Switch**，再切到 `AGY` 标签页点击启用该渠道。
2. **打开 Antigravity 发消息报错 `ECONNREFUSED 127.0.0.1:18910` 或连接失败？**
   - 说明本地桥接服务当前未在监听 `18910` 端口。
   - **排查**：在浏览器打开 `http://127.0.0.1:18910/health`，正常应返回包含 `"service":"ai-gateway-bridge","running":true` 的 JSON。
   - **解决**：打开右侧「AI 协议转换」插件面板确认顶部绿点亮起；建议在 **「网关配置 → 后台运行模式」** 开启 **「后台独立常驻」**，彻底避免以后打开 Antigravity 时插件尚未唤醒导致的连接失败。
3. **已在 CC Switch 切换了渠道，但 Antigravity 里还是旧模型？**
   - Antigravity 在启动时读取 `~/.gemini/config/config.json`。在 CC Switch 切换 AGY 渠道后，请**重启一次 Antigravity** 生效。
4. **聊天不能粘贴截图，或者 `read_file` 看图片被拦截？**
   - 原因是 CC Switch 渠道仍在使用旧的 `openai` 协议或未开启 `supportsImages: true`。
   - **解决**：打开插件 **「接入 AGY」** 重新点一次 **「🚀 一键同步到 AGY」**（会自动设为 `wireProtocol: "genai"` 并补齐 `supportsImages: true`），再重启 CC Switch 切一次渠道并重启 Antigravity 即可。
5. **手动在 CC Switch 配置时提示上下文/输出 Token 校验失败？**
   - Antigravity 强制要求 `maxTokens ≥ 2 × maxOutputTokens`（例如上下文 128K 时最大输出不能超过 64K）。直接使用插件「一键同步到 AGY」会自动按规则裁剪合规。
6. **端口 `18910` 被占用怎么办？**
   - 在插件 **「网关配置」** 将端口改为其它空闲端口（如 `18911`）并点 **「保存并测试连接」**，然后到 **「接入 AGY」** 重新同步并重启 CC Switch 激活即可。
