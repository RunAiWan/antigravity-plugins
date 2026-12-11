# AI 协议转换（Antigravity 插件）

<p align="center">
  <img src="../docs/ai-gateway-bridge-models.png" alt="AI 协议转换面板截图" width="380" />
</p>

将企业 / 团队自建 AI 网关中的 **Anthropic (`/v1/messages`)** 与 **OpenAI (`/v1/chat/completions`)** 模型，在本地实时转换为 **Google GenAI (`/v1beta/models/*:streamGenerateContent`)** 与 **OpenAI Chat Completions** 双协议，让 Antigravity (AGY) 与 CC Switch 可以无缝使用所有模型并完整支持**聊天传图与 `read_file` 看图**。

## 核心特性
- **零外部依赖、跨平台（macOS / Windows / Linux）**：纯 Node 内置模块实现，默认随 Antigravity 自动启停；也可在「网关配置」中一键开启 **后台独立常驻**（macOS LaunchAgent / Windows 无黑框启动项 / Linux systemd），关闭 Antigravity 后继续运行，随时一键关闭卸载。
- **原生 GenAI 多模态协议（解决 AGY 读图拦截）**：自动同步为 `wireProtocol: "genai"`（配合 `supportsImages: true`），完整支持聊天粘贴截图与 `read_file` 多模态图片返回（`FunctionResponse.parts`），同时向下兼容 `/v1/chat/completions` 与 `/v1/responses`。
- **自动按模型分流**：自动读取上游 `/v1/models` 的 `supported_endpoint_types`：
  - 仅支持 `anthropic` → 自动双向转换（完整支持流式 SSE、思考链 `thought` / `reasoning_content`、`tools` / 多轮多模态 `tool_result`、图片、`reasoning_effort`、Token 统计）。
  - 支持 `openai` → 支持 GenAI 转换与 OpenAI 原生透传（同时兼容 `/v1/chat/completions` 与 `/v1/responses`）。
- **行内切换思考等级（即选即生效）**：每个模型名称右侧直接提供思考等级下拉框（`跟随客户端` / `关闭思考` / `low 2K` / `medium 8K` / `high 16K` / `xhigh 24K` / `max 32K`），**点选后自动保存并立即对下一条请求生效**，无需重启插件或 CC Switch（协议转换与原生透传模型均生效）。
- **一键批量测可用**：直观查看每个模型是否可用、延迟、是否额度超限（422）或鉴权失败（401）；展示模型上下文、推理与图片能力标签，支持关键词搜索筛选。
- **一键同步 CC Switch (AGY)**：自动备份 `cc-switch.db`，一键写入本地桥接地址与合规模型参数（自动满足「上下文 ≥ 2×输出」规则，并将默认模型排到第一位）；未安装 CC Switch 也可直接复制本地地址手动配置。
- **隐私安全**：插件目录不含任何个人密钥，配置仅保存在本机 `~/.ai-gateway-bridge/config.json`。

---

## 快速安装与配置指南（30 秒上手）

### 方式 A：通过插件仓库一键安装（推荐）
- **macOS / Linux**：
  ```bash
  d="$HOME/.antigravity-plugins"; if [ -d "$d/.git" ]; then git -C "$d" pull; else rm -rf "$d" && git clone https://github.com/RunAiWan/antigravity-plugins.git "$d"; fi && node "$d/install.mjs" --only=ai-gateway-bridge
  ```
- **Windows（PowerShell）**：
  ```powershell
  $d="$HOME\.antigravity-plugins"; if(Test-Path "$d\.git"){git -C $d pull}else{git clone https://github.com/RunAiWan/antigravity-plugins.git $d}; node "$d\install.mjs" --only=ai-gateway-bridge
  ```

### 方式 B：直接复制插件文件夹
1. 将整个 `ai-gateway-bridge` 文件夹复制到本机 Antigravity 插件目录：
   - **macOS / Linux**：`~/.gemini/config/plugins/ai-gateway-bridge`
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\ai-gateway-bridge`
2. 重启 Antigravity，在插件管理中启用 **「AI 协议转换」**。

---

### 首次配置（2 步完成）

1. **配置上游网关与 API Key（「网关配置」标签页）**
   - 如果已在 CC Switch 配置过网关：首次打开会自动读取，也可点 **「从 CC Switch 一键导入」**。
   - 否则手动填写上游网关地址（如 `https://your-ai-gateway.example.com`）与个人 API Key，点 **「保存并测试连接」**。
2. **一键接入 AGY（「接入 AGY」标签页）**
   - 选择目标渠道（新建或更新已有渠道）与**默认模型**，点击 **「一键同步到 AGY」**。
   - **重启一次 CC Switch** 并切换到同步后的渠道即可在 Antigravity 中使用。
   - 若未安装 CC Switch：将本地地址 `http://127.0.0.1:18910` 与个人 API Key 手动填到客户端，AGY 协议建议选 `genai`（完整支持聊天传图与 `read_file` 看图；其它客户端也可按 OpenAI 兼容填 `http://127.0.0.1:18910/v1`）。

---

### 日常使用与排查
- **切换思考等级**：在「模型与测可用」直接点模型右侧下拉框选择档位，立即热生效，无需同步或重启。
- **修改默认模型**：切到「接入 AGY」重选默认模型 → 点「一键同步到 AGY」→ 重启 CC Switch 重切渠道。
- **后台独立常驻**：如需关闭 Antigravity 后继续让其它客户端访问本地端口，在「网关配置」开启「后台独立常驻」即可。
- **端口冲突**：若 `18910` 端口被占用，在「网关配置」更换端口保存后，再重新同步一次 AGY 渠道即可。
