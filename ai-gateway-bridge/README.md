# AI 协议转换（Antigravity 插件）

将企业 AI 网关中**仅支持 Anthropic (`/v1/messages`) 协议**的模型（如 Qwen / GLM / Kimi / DeepSeek 等），在本地实时转换为 **OpenAI Chat Completions (`/v1/chat/completions`)**，让 Antigravity (AGY) 与 CC Switch 可以无缝使用；对原生支持 OpenAI 协议的模型自动原样透传。

## 特性
- **零外部依赖、跨平台**：纯 Node 内置模块实现，默认随 Antigravity 自动启停；也可在「网关配置」中一键开启 **后台独立常驻**（macOS LaunchAgent / Windows 无黑框启动项），关闭 Antigravity 后继续运行，随时一键关闭卸载。
- **自动按模型分流**：自动读取上游 `/v1/models` 的 `supported_endpoint_types`：
  - 仅支持 `anthropic` → 自动双向转换（完整支持流式 SSE、思考链 `reasoning_content`、`tools` / 多轮 `tool_result`、图片、`reasoning_effort`、Token 统计）。
  - 支持 `openai` → 原样透传。
- **一键批量测可用**：直观查看每个模型是否可用、耗时、是否额度超限（422）或鉴权失败（401）。
- **一键同步 CC Switch (AGY)**：自动备份 `cc-switch.db`，一键写入本地桥接地址与合规模型参数；未安装 CC Switch 也可直接复制参数手动配置。
- **隐私安全**：插件目录不含任何个人密钥，配置仅保存在本机 `~/.ai-gateway-bridge/config.json`。

## 给同事的安装方式（30 秒上手）

1. 将整个 `ai-gateway-bridge` 文件夹复制到本机 Antigravity 插件目录：
   - **macOS / Linux**：`~/.gemini/config/plugins/ai-gateway-bridge`
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\ai-gateway-bridge`
2. 重启 Antigravity，在插件管理中启用 **「AI 协议转换」**。
3. 打开右侧 **AI 协议转换** 面板：
   - 如果你已在 CC Switch 配置过公司网关：进入 **网关配置** → 点 **「从 CC Switch 一键导入」**（首次打开也会自动识别）。
   - 否则手动填写上游网关地址与你自己的 API Key，点 **「保存并测试连接」**。
4. 切到 **接入 AGY** 标签页，选好默认模型，点 **「一键同步到 AGY」**，重启一次 CC Switch 即可在 AGY 中使用。
