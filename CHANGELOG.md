# 更新日志 (Changelog)

## ghostty-terminal v2.0.15 (2026-12-25)
- 修复终止进程后提示符消失及焦点丢失导致无法继续输入的问题

## git-panel v2.0.26 (2026-12-25)
- 支持Monorepo子目录node_modules自动识别与克隆、精简提示文案去重、加固Windows UTF-8防乱码与缓存防卡顿

## git-panel v2.0.25 (2026-12-25)
- 任务详情弹窗相关文档链接固定在底部不随正文滚动，关联任务操作图标补齐即时悬浮提示

## git-panel v2.0.24 (2026-12-25)
- MR面板合并链接复制按钮改为纯图标样式，复制成功切换对勾反馈

## git-panel v2.0.23 (2026-12-25)
- 补全解冲突合并推送三阶段进度横幅文案，前后端统一展示完整流程提示

## git-panel v2.0.22 (2026-12-25)
- MR面板顶部环境胶囊不再重复展示Jenkins构建转圈与终止按钮，收敛到下方构建卡片

## ghostty-terminal v2.0.14 (2026-12-25)
- 悬浮终端优化进程终止速度：支持macOS/Windows分级快速强杀子进程树、连点/3次Ctrl+C秒杀、关闭标签清理端口残留

## git-panel v2.0.21 (2026-12-24)
- 修复Windows下MR链接栏多出MR胶囊的问题

## git-panel v2.0.20 (2026-12-24)
- 简化分支拉取与合并提示文案

## git-panel v2.0.19 (2026-12-24)
- 解冲突自动合并对齐MR脚本改为优先直走glab CLI并补齐Windows注册表Path读取，避免invalid_token掩盖真实原因

## git-panel v2.0.18 (2026-12-24)
- Jenkins构建卡片改为一行并排显示，彩色转圈移入卡片内部

## git-panel v2.0.17 (2026-12-24)
- MR面板Jenkins构建分行卡片对齐步骤图标并显示彩色转圈，隐藏顶部重复构建栏与Jenkins页面长链接汇总，终止图标化悬浮提示，去掉建MR按钮角标与重复toast emoji

## git-panel v2.0.16 (2026-12-24)
- 还原关闭MR面板自动收起终态Jenkins记录的逻辑至v2.0.14行为，保留终止构建按钮持续loading

## git-panel v2.0.15 (2026-12-24)
- 关闭MR面板即收起终态Jenkins后台构建记录，终止构建按钮增加持续loading与终止中文案

## git-panel v2.0.14 (2026-12-24)
- MR与Jenkins构建状态解耦并新增后台构建条、修复Windows受保护分支invalid_token及解冲突横幅重复

## git-panel v2.0.13 (2026-12-24)
- 按工作区持久化提交说明草稿与自动暂存勾选，切换Tab不再丢失

## git-panel v2.0.12 / ghostty-terminal v2.0.13 (2026-12-24)
- 迁入 GitFlow 工作台并切为主维护插件，三款插件独立版本与增强更新重载机制

## v2.0.12 (2026-12-24)
- 恢复冲突详情与AI解决详情代码配色，支持解冲突工作树自动同步远端前进提交后重试推送及Pull同步

## v2.0.11 (2026-12-24)
- 提示条支持手动关闭并兼容深浅色主题

## v2.0.10 (2026-12-23)
- 为 Stash 及状态栏/贮藏页/子仓库按钮统一补齐悬浮提示（含禁用态）

## v2.0.9 (2026-12-23)
- 合并推送销毁途中锁定轮询并保持专属 loading 横幅，消除中间态闪出重复按钮

## v2.0.8 (2026-12-23)
- 修复工作树残留注册记录导致重建报 missing but already registered 的问题

## v2.0.7 (2026-12-23)
- 修复 AI 解冲突点击卡顿、中止合并自动销毁回主面板及防重复弹窗/崩溃

## v2.0.6 (2026-12-23)
- 整合解冲突一步合并推送并销毁，补齐 loading 与跨会话 MR 面板实时进度同步

## v2.0.5 (2026-12-23)
- 修复 Windows 顶部工作区下拉框空白及 update.js 乱码与管道交互丢失

## v2.0.4 (2026-12-23)
- 修复 Windows 建 MR 时子进程弹出 cmd 黑框

## v2.0.3 (2026-12-23)
- Blame弹窗支持离线搞怪头像与自己显示「你」，插件显示名改为「Git 分支」

## v2.0.2 (2026-12-23)
- 提交并 Push 期间暂停后台轮询，同步清空提交信息与暂存列表

## v2.0.1 (2026-12-22)
- 修复 Windows 下启动 `.cmd`/`.bat` 编辑器时 `cmd.exe /d /s /c` 缺少 `windowsVerbatimArguments: true` 与外层引号（含空格路径可能启动失败）的问题。
- 将服务端剩余的 `.split('\n')` 统一改为 `.split(/\r?\n/)`，完整兼容 Windows CRLF 行尾。

## v2.0.0 (2026-12-22)
- 升级为 **GitFlow 工作台 v2.0.0**（Vue 3 + TypeScript 前端 + Node.js 模块化 esbuild 零依赖打包），保留全部原有分支/Worktree/对比/MR/Jenkins 实时状态与 `ABORTED` 终止构建能力。
- 任务源弹窗新增 Antigravity MCP（`/mcp`）接入状态徽章与同步勾选框：保存时可安全写入/移除 `~/.gemini/config/mcp_config.json` 中的 `devcollab`（原子写入 `0600`、保留其他 MCP 服务）；测试连接时一并校验 MCP 连通性与工具数。
- 新建任务会话引导提示在已接入 `devcollab` MCP 时自动附带工具调用提示。

## v1.8.17 (2026-12-22)
- git-branches: Jenkins 实时构建状态、单环境终止按钮与 ABORTED 状态区分（兼容 Windows 与深浅色主题）

## v1.8.16 (2026-12-22)
- 分支搜索仅匹配分支名，避免误命中提交说明

## v1.8.15 (2026-12-21)
- git-branches: MR 面板合并完成即提示且 toast 去重，不再等待 Jenkins 监控

## v1.8.14 (2026-12-21)
- 拉并合并结果提示改为准确描述合并目标分支、推送分支、本地同步与冲突状态

## v1.8.13 (2026-12-18)
- 适配禅道任务完成/解决弹窗提示文案

## v1.8.12 (2026-12-18)
- 简化 AI 状态圆点展示并恢复禅道数据源支持

## v1.8.11 (2026-12-18)
- 同步多仓 MR 分组展示、子包冲突按分支关闭及深浅色/Windows 兼容

## v1.8.10 (2026-12-18)
- 修复子包建 MR 错用主仓分支及工作树子模块 origin 被覆盖为本地 file URL 的问题

## v1.8.9 (2026-12-18)
- 建 MR 选择子包或全部仓库时动态切换源分支提示

## v1.8.8 (2026-12-18)
- 修复在子工作树移除其他工作树时面板闪烁切回主仓库的问题

## v1.8.7 (2026-12-18)
- 修复 DeepSeek V4/V4.1 默认 128K 截断与 GPT-5/6 输出上限占比过高问题

## v1.8.6 (2026-12-18)
- 修复关闭冲突 MR 时交互提示闪烁及关闭后状态与汇总展示

## v1.8.5 (2026-12-18)
- 日志折叠面板添加平滑展开收起动画并仅在文本截断时显示悬浮提示

## v1.8.4 (2026-12-18)
- `git-branches`：修复窄行任务胶囊（`.zt-trigger`）在空间不足时内部标签溢出并与右侧「明细 / 平台」按钮文字重叠的问题（补充 `overflow: hidden` 与弹性收缩约束，后端人员标签支持省略号截断）

## v1.8.3 (2026-12-18)
- `git-branches`：修复任务完成同步接口状态传值问题——将研发协作平台任务完成目标状态由终态 `completed` 修正为开发完成态 `testing`（`completed` 为提测单完成后的系统终态，直接传入会被平台拦截），并同步补全 `testing`（开发完成）与 `in_test`（测试中）状态映射及幂等处理，确保完整贴合平台提测主流程

## v1.8.2 (2026-12-17)
- `git-branches`：修复任务下拉选择器刷新列表后因锚点 DOM 重绘导致弹层飞回左上角的问题（重绘后自动重新匹配新触发按钮并保留兜底坐标）
- `git-branches`：优化任务下拉弹出位置稳定性——打开时锁定向上/向下展开方向，列表最大高度随当前展开侧可用空间自适应收敛，刷新、切标签或搜索时不再上下跳变，窗口缩放自动重新对齐

## v1.8.1 (2026-12-17)
- 自动检测工作树解冲突合并状态并加固跨平台轮询安全

## v1.8.0 (2026-12-17)
- `git-branches`：全面迁移任务源至通用研发协作平台 OpenAPI（`/open/v1/*`，Bearer PAT 认证），彻底移除旧禅道工作台接入代码；顶部栏新增「任务源」配置弹窗（支持「不启用 / 研发协作平台」切换、平台地址与加密保存 PAT 令牌、测试连接并按本机 Git 用户名自动推荐当前身份、可选项目筛选），未配置任务源时自动隐藏所有「关联研发任务」下拉入口
- `git-branches`：任务选择器严格仅拉取指派给当前用户的任务与缺陷，并将需求任务与缺陷/Bug 彻底拆分为「指派给我 / 全部需求 / 已完成 / 缺陷/Bug」四个独立标签页（带各自计数、需求/Bug 类型标识、跨类型搜索命中提示及按编号直查绑定）
- `git-branches`：新增面板内「任务明细预览」弹窗（已绑定任务胶囊旁文档图标与下拉列表项右上角「明细」按钮均可直接打开），支持实时查看并一键复制完整 Markdown 明细（含任务/缺陷描述、验收标准、父子任务、排期/工时/阻塞原因、关联需求全章节正文、需求池补充分析与自动识别分类的外链文档，点击直接用系统浏览器打开）
- `git-branches`：`+会话 ▾`「新建会话并触发任务计划」与新建工作树「立即触发任务计划」同步升级为拉取上述全量任务/需求/需求池明细与外链，深色/浅色双主题与 Windows 跨平台（原子配置写入、无黑框外链打开、WebView2 细滚动条与中文 IME 保护）全面兼容

## v1.7.3 (2026-12-17)
- `git-branches`：缩小提交说明右上角「✨ 生成」按钮尺寸与加载图标，同步收紧输入框右侧留白并上移对齐清空按钮

## v1.7.2 (2026-12-16)
- `git-branches`：工作树列表移除冗余文件路径行，并将「当前面板」所在工作树始终置顶显示在第一位
- `git-branches`：修复禅道「指派给我」多出历史任务的问题——识别禅道 Web JSON 登录超时并自动轻量续签，在线拉取成功时严格以实时指派列表为准，前端「指派给我」标签严格按 `scopeTag === 'assigned'` 过滤
- `git-branches`：禅道任务计划改为按需触发——「新建工作树」表单新增「立即触发任务计划」复选框（默认不勾选，仅在选中进行中/未开始任务或激活 Bug 且勾选自动切入会话时显示）；卡片 `+会话` 按钮在绑定活跃禅道任务时升级为 `+会话 ▾` 下拉，可自由选择「新建空白会话」或「新建会话并触发任务计划」；任务内容自动带入关联需求正文、验收标准、文档链接与禅道附件，并支持「未开始」状态任务
- `git-branches`：全插件输入框/搜索框/提交说明文本框统一补齐内联 `×` 一键清空按钮（不弹多余悬浮提示），新建工作树表单底部新增一键「清空」按钮
- `git-branches`：Windows 专项细节完善——隐藏 Edge/WebView2 原生密码/清除图标防重叠、未启动禅道工作台时自动续签遵循 30s 离线熔断不卡顿、工作区路径使用反引号防反斜杠转义

## v1.7.1 (2026-12-16)
- `git-branches`：文本溢出悬浮提示支持移入停留与拖选复制全文（`pointer-events: auto` + `180ms` 移入缓冲），并按动态宽度 `calc(100vw - 52px)` 与多行实际最长行自动收紧，消除长词换行后的右侧留白
- `git-branches`：优化禅道任务编号、Bug 编号、状态标签及推荐标记的浅色/深色双主题对比度，全部对齐插件内建主题变量混色公式

## v1.7.0 (2026-12-16)
- `git-branches`：新增禅道任务下拉选择与绑定能力（自动检测本机禅道工作台配置，无配置时静默隐藏；支持工作树卡片、当前分支卡片、本地分支列表及「新建工作树」表单内关联/切换/解绑，并与禅道工作台双向同步）
- `git-branches`：禅道任务选择器默认展示「指派给我」并支持「全部 / 已完成 / Bug」筛选、每页 200 条分页加载更多、按任务/Bug ID 直查绑定、中文输入法（IME）组字防打断、分支数字智能推荐匹配及全量异步操作内联 Loading
- `git-branches`：绑定处于「进行中」的禅道任务或「激活」Bug 后，在对应分支/工作树点击 `+会话` 或新建工作树自动切入新会话时，自动拉取完整任务描述、关联需求正文、文档链接与补充备注，先整理需求要点并询问是否开始开发（不直接改动代码）
- `git-branches`：悬浮提示体验升级——文本展示类元素仅在实际溢出截断时带 `320ms` 延迟换行展示完整原文，说明类按钮提示保持即时展示
- `git-branches`：Windows 专项兼容与性能优化——修复盘符根目录工作树路径拼接与 `\\?\` 长路径匹配、增加 JSON 文件 `mtimeMs` 缓存与原子重试写入防 NTFS/Defender 占锁、新增本地回环端口 30s 离线熔断消除 2 秒 TCP 重试卡顿、优化 Windows 细滚动条与中文 IME 快捷键守卫

## v1.6.4 (2026-12-14)
- `ghostty-terminal`：修复 Antigravity 2.40+ 主窗口地址协议改为 `http://127.0.0.1` 后状态栏「终端」按钮消失的问题，兼容 `http` / `https`、`127.0.0.1` / `localhost` 及未来自定义协议兜底探测
- `ghostty-terminal`：全面加固状态栏「终端」按钮常驻稳定性——新增 4 级可见优先 DOM 锚点（含 `pane-titlebar-toolbar` / `title-menu-bar` 常驻容器兜底）、rAF 防抖监听 + 2.5s 周期自愈、Sidecar 端口/Token 变更热同步，以及深浅主题自适应高亮态
- `ghostty-terminal`：强化 Windows 兼容——多路径（`APPDATA` / `LOCALAPPDATA`）按修改时间探活 `DevToolsActivePort` 自动跳过残留死端口、强制 IPv4 连接规避 `localhost` 解析 `::1` 拒连、补全 64-bit WebSocket 帧头与 101 握手校验及防重入轮询锁

## v1.6.3 (2026-12-11)
- 点击行展示真实作者 Blame、支持在 IDE 中以项目工作区打开文件并优化生成按钮 Loading 对齐

## v1.6.2 (2026-12-11)
- `git-branches`：受保护分支解冲突后改为优先走纯 Node GitLab REST API v4 自动创建并合并 MR（修复 `glab-cli/config.yml` 4 空格缩进解析与端口丢失，补齐 1.5s 初始等待 + 7 轮指数退避重试与真源状态轮询；失败回退 `glab` CLI 也在主仓库上下文执行）
- `git-branches`：工作树解冲突与自动合并完成后，即时同步更新「建 MR」面板步骤条、胶囊链接与顶部汇总为绿色完成态，并安全停止卡在冲突询问处的旧 MR 任务轮询、恢复运行按钮，支持窗口重获焦点时自动校准状态
- `git-branches` / `ghostty-terminal`：彻底消除 Windows 下拉起解冲突工作树或打开链接时短暂闪出 CMD 黑框（`worktree add` / `merge` / 子模块初始化统一注入 `core.hooksPath=NUL` 与 `GCM_INTERACTIVE=never`，Windows 优先免 shell 离线克隆初始化子模块，链接打开改用 `rundll32.exe` + `windowsHide: true`）

## v1.6.1 (2026-12-11)
- 修复Windows受保护分支自动MR合并拆参与黑框、新增GitLab API兜底与临时分支彻底清理，并兼容中文逗号等安装选项格式

## v1.6.0 (2026-12-11)
- 对比弹窗新增行级Git Blame悬浮详情卡、文件历史时间线、基线切换、内建查找、按块撤销与迷你定位标尺

## v1.5.7 (2026-12-11)
- `git-branches`：修复更改列表行内样式溢出——文件名改为可收缩并用省略号截断（原先 `flex-shrink: 0` 会把「对比 / 打开 / 撤销 / 暂存」按钮和状态字母挤出可视区、彼此叠字），右侧操作区固定贴右不再被长文件名顶穿
- `git-branches`：更改 / 已暂存文件行不再显示文件名后面的目录路径（完整路径仍可通过悬停 tooltip 查看），列表更清爽

## v1.5.6 (2026-12-11)
- 对比弹窗直接定位首处改动、复用iframe去闪烁、大文件分块懒渲染并增强Windows兼容

## v1.5.5 (2026-12-11)
- AI 协议转换支持原生 GenAI 多模态看图，优化 Git 分支操作与本机 AI 模型切换

## v1.5.4 (2026-12-11)
- 修复 Ghostty 顶栏终端按钮回退锚点并缩小 Git 分支行内标识尺寸

## v1.5.3 (2026-12-11)
- `ai-gateway-bridge`：思考等级改为模型卡片行内直出下拉（支持 `跟随客户端` / `关闭思考` / `low` ~ `max`），点选自动保存并立即对下一条请求生效，无需重启插件或 CC Switch（同时覆盖 Anthropic 转换模型与 OpenAI 原生透传 `/v1/chat/completions`、`/v1/responses`）
- `ai-gateway-bridge`：下拉菜单新增丝滑跟随滑块悬停动效、深/浅色主题高对比适配与「默认」精巧标识置顶模型名旁；移除 Tab 悬停背景框并新增底部高亮条平滑滑动切换
- `ai-gateway-bridge`：Windows 跨平台兼容加固——后台常驻增加 `config.json` 修改时间热重载兜底、`runPythonSqlite` 改用 `stdin` 传参规避 Windows 32KB 环境变量上限、`restartDaemon` 增加端口释放等待防 `EADDRINUSE`
- 文档：同步更新总仓库 `README.md` 与 `ai-gateway-bridge/README.md` 安装配置与日常使用指南

## v1.5.2 (2026-12-10)
- `ai-gateway-bridge`：模型列表新增 `上下文 · 推理 · 图片` 能力标签（支持按 `推理` / `图片` / `1M` / `256K` 等关键词搜索筛选），默认模型在模型列表与「接入 AGY」下拉框中自动置顶第一位
- `ai-gateway-bridge`：新增模型卡「思考」档位与兜底等级配置（支持 `low` / `medium` / `high` / `xhigh` / `max`），补齐主流思考模型默认档位，并支持一键同步至 CC Switch（同时将默认模型排到列表首位）
- 全部三款插件（`ai-gateway-bridge` / `git-branches` / `ghostty-terminal`）：统一滚动条为鼠标移入或滚动时自动显示、离开后渐隐，采用透明固定轨道消除布局抖动，完整兼容 macOS 与 Windows 深浅色主题

## v1.5.1 (2026-12-10)
- `git-branches`：对齐「工作树解冲突」与「新建工作树」的依赖克隆逻辑，macOS/Linux 改为并行零拷贝克隆（`⚡ 零拷贝依赖`，不再出现 `⚠️ 软链依赖` 提示），Windows 保持 1ms Junction 秒建
- `ai-gateway-bridge`：Windows 后台常驻启动脚本 `.vbs` 改用 UTF-16LE + BOM 编码，彻底兼容中文 Windows 用户名路径
- 安装脚本：`install-win.bat` 支持透传命令行参数（如 `--only=` / `--all`），Windows 更新/卸载进程清理同步覆盖 `Antigravity Helper.exe`

## v1.5.0 (2026-12-10)
- 新增第三款插件 **`ai-gateway-bridge`（AI 协议转换）**：本地零依赖桥接，将仅支持 Anthropic 协议的上游网关模型实时转换为 OpenAI Chat Completions 接入 AGY / CC Switch（支持流式、思考链、工具调用）
- 支持面板内一键批量测可用、一键同步 CC Switch（自动备份 + 自动满足上下文≥2×输出规则）、从 CC Switch 一键导入网关地址与 Key
- 可选后台独立常驻模式（macOS LaunchAgent / Windows 无黑框启动项 / Linux systemd --user，开机自启、关闭 Antigravity 后继续服务）
- 安装脚本升级：支持三款插件逐个选择安装（`--all` / `--only=` / `--skip=`），未选终端插件时自动跳过 Python 依赖检查

## v1.4.31 (2026-12-10)
- 写索引命令前置等锁并扩充 Unable to write index 等锁竞争自动重试

## v1.4.30 (2026-12-10)
- 修复子面板收起上弹抖动并统一主/子面板无外框卡片风格

## v1.4.29 (2026-12-10)
- 优化 master MR 状态解析并在合并链接后新增一键复制按钮
- 修复主/子面板折叠留白、Tab 栏自适应铺满、主列表滚动抖动及短内容下子面板紧跟占位问题

## v1.4.28 (2026-12-10)
- 优化折叠与下拉箭头为 SVG 图标并统一方向

## v1.4.27 (2026-12-10)
- 优化全局跨平台字体与建 MR 流程步骤清单及胶囊样式

## v1.4.26 (2026-12-10)
- 修复右侧面板打开时跨源 iframe 吞事件导致悬浮终端无法拖拽缩放的问题

## v1.4.25 (2026-12-10)
- 优化工作树切入预热缓存、直连127.0.0.1长连接与低配并发降负，修复悬浮终端底部黑条

## v1.4.24 (2026-12-09)
- Windows 工作树改 1ms Junction 秒建 + 终端自动注入 Webpack 5 隔离补丁 + 工作树切入极速缓存路径

## v1.4.23 (2026-12-09)
- 离线直克隆兜底修复工作树子模块为空并修复删除被占用工作树后卡死非Git仓库

## v1.4.22 (2026-12-09)
- 深度优化 Windows 分支切换/工作树创建速度并修复子模块初始化、转克隆与悬浮终端滚动

## v1.4.21 (2026-12-09)
- use unsigned buffer for Windows ConPTY ReadFile to fix crash on non-ASCII/UTF-8 output

## v1.4.20 (2026-12-09)
- add host-window IDE-themed diff compare modal in git-branches and fix Windows IME/Ctrl+C/PSReadLine in ghostty-terminal

## v1.4.19 (2026-12-09)
- isolate ConPTY stdio handles and enforce UTF-8 encoding on Windows

## v1.4.18 (2026-12-09)
- exempt .gb-modal-mask from global .hidden display:none !important so modal transitions play smoothly

## v1.4.17 (2026-12-09)
- sync AI config modal mode before opening to eliminate tab jump

## v1.4.16 (2026-12-09)
- add smooth sliding tab indicator and bidirectional modal/collapse transitions

## v1.4.15 (2026-12-09)
- use opaque background for sticky model picker group header

## v1.4.14 (2026-12-09)
- support custom AI API configuration and upstream model list fetching

## v1.4.13 (2026-12-09)
- remove redundant top-bar Open IDE button

## v1.4.12 (2026-12-09)
- prevent transient scrollbar flicker when expanding panel-box and conflict-panel

## v1.4.11 (2026-12-09)
- 工作树卡片默认仅展示切入/+会话/IDE与「更多」，其余操作收进更多面板并修复标题挤压

## v1.4.10 (2026-12-09)
- 启动时跨平台静默关闭 IDE 自动扫描工作树（git.detectWorktrees=false），避免重复显示与 10K 警告

## v1.4.9 (2026-12-08)
- 远程/本地分支默认展示拉取与检出/切换按钮，其余操作收进「更多」并带异步 loading

## v1.4.8 (2026-12-08)
- 工作树创建启用 checkout.workers=0 并行检出，移除改为秒级移出+prune+后台清理

## v1.4.7 (2026-12-08)
- 修复 Windows 并行克隆 node_modules 内部 Junction 目标路径重映射

## v1.4.6 (2026-12-08)
- 并行零拷贝克隆依赖与后台异步清理缓存，消除创建与移除工作树等待耗时

## v1.4.5 (2026-12-08)
- macOS 使用 /usr/bin/open 并隔离宿主环境变量

## v1.4.4 (2026-12-08)
- macOS Electron 类 IDE 改用 open -n -a --args -n 以支持已运行实例新开目录

## v1.4.3 (2026-12-08)
- macOS 统一使用 open -a 启动 IDE，修复 antigravity-ide CLI 报错退出导致无反应的问题

## v1.4.2 (2026-12-08)
- 过滤非IDE宿主应用并优先通过IDE CLI(-n)打开工作区目录

## v1.4.1 (2026-12-08)
- 支持选择本地已安装 IDE 打开当前工作区或工作树

## v1.4.0 (2026-12-08)

### `git-branches` (v1.4.0)
- **工作树依赖改用跨平台零拷贝 / 硬链克隆（修复 Webpack 5 热更新与懒编译卡死）**：
  - **macOS**：优先调用 APFS 内核 `clonefile(2)` 目录级写时复制克隆（2～4 秒完成、0 额外磁盘空间），自动跳过/清理 `.cache`；
  - **Windows**：自动识别 Dev Drive / ReFS 写时复制，标准 NTFS 分区采用免管理员高并发实体目录 + 硬链接克隆，内置 `\\?\` 长路径支持与 Defender 重命名重试，跨盘时安全回退 Junction；
  - **Linux**：优先 Btrfs/XFS `--reflink=always`，不支持时回退并发硬链目录树；
  - 工作树卡片区分 `⚡ 零拷贝依赖`、`⚡ 硬链克隆`、`📦 独立依赖` 与 `⚠️ 软链依赖`，支持一键「转克隆」升级旧软链并清理残留缓存；移除工作树改为先做干净校验再清理依赖。
- **新建分支与工作树交互优化**：
  - 顶部与子仓库统一更名为 **`+ 新分支`**（工作树页签下弱化蓝底避免与 `+ 新建工作树` 混淆），新建分支默认基线改为 **`origin/master` / `origin/main`**（自动拉取最新，切非主干时显示提示）；
  - 主工作区卡片固定以 **`🏠 主工作区 (目录名)`** 为主标题，当前分支以 `分支: xxx` 徽章展示；
  - 补齐全量敏感操作二次确认（本地推送、Stash 丢弃、中止合并、解冲突推送销毁、文件右键撤销/删除等），以及工作树切换/会话新建 Loading 态。
- **稳定性与布局修复**：修复中文路径 NFC 规范化对比、已合入主干分支误判、子仓库折叠闪缩与布局压缩/空白问题。

### `ghostty-terminal` (v1.4.0)
- **多终端并行性能优化**：`pty_bridge.py` 增加 16ms / 32KB 输出帧合批与多帧合并写入，多开构建服务不卡顿。
- **服务端口直达与误关保护**：自动识别终端输出中的本地/开发服务地址，在标签页展示可点击绿色 `:port` 徽章一键浏览器打开；关闭运行中子进程标签页需 2.5 秒内二次点击确认。
- **工作树重建目录自愈**：检测已删除旧 inode 目录并自动重建终端会话，消除重名重建工作树后的 `ENOENT uv_cwd` 报错。

## v1.3.2 (2026-12-07)
- **原生下拉框视觉与交互全面升级**：
  - 美化 `git-branches` 与 `ghostty-terminal` 所有下拉框触发器样式（自定义箭头、悬停高亮、聚焦光环与浅/深色主题自适应）；
  - 新增零常驻开销的圆角浮层下拉菜单（仅点击时按需挂载，支持自适应上下翻转、`✓` 选中标识、Esc/失焦自动收起，选项超过 10 条时自动附带即时搜索框）。

## v1.3.1 (2026-12-07)
- **还原 `git-branches` 为原生 HTML/JS 极速架构**：回退 `v1.3.0` 的 Vue 3 + Naive UI 前端至 `v1.2.4` 原生轻量实现，恢复毫秒级加载与零框架开销（保留 `v1.2.0`~`v1.2.4` 的自动更新、浅色/深色主题自适应、Windows 乱码修复与 Stash「贮藏」文案）。

## v1.2.4 (2026-12-07)
- **`git-branches` 前端全面重构为 Vue 3 + Vite + Naive UI**：
  - 采用组件化架构拆分顶栏、当前分支卡、合并冲突/AI 解冲突区、MR 面板、Worktree 表单、提交区、6 大页签列表与子模块面板；
  - 使用 `vite-plugin-singlefile` 编译为单文件产物 `sidecars/git_branches/index.html`，**用户安装与更新依然零依赖免构建**；
  - 原生接入 Naive UI `darkTheme` / 浅色主题动态切换与组件库级对比度适配，支持右键菜单 `NDropdown`、二次确认 `NPopconfirm` 与 `NMessage` 提示。
- **安装脚本排除 `node_modules`**：`install.mjs` 复制插件时自动跳过 `node_modules` 与 `.DS_Store`，保持秒级安装体积。

## v1.2.4 (2026-12-07)
- **一键自动更新增强**：点击面板右上角更新按钮时，即使本地尚未存在 `~/.antigravity-plugins` 仓库，也会自动执行浅克隆拉取并覆盖更新；仅当自动更新失败（如网络异常或 Windows 文件被占用）时才回退复制命令行提示手动更新。

## v1.2.3 (2026-12-07)
- **修复 `ghostty-terminal` 更新按钮默认显示问题**：修正 `.gt-btn.gt-btn-update` CSS 优先级被 `.gt-btn` 覆盖的 Bug，确保无新版本时按钮保持隐藏，仅在检测到更高版本时显示 `🆕 vX.X.X`。

## v1.2.2 (2026-12-07)
- **浅色模式全量配色补齐**：修复 `git-branches` 建 MR 目标分支勾选标签（`uat` / `test` / `demo` / `stage` / `pre_prod`）、紫色按钮、MR 执行日志框及 AI 报告代码块在浅色模式下文字发白看不清的问题。
- **安装脚本交互优化**：`install.mjs` 检测不到 Python 3 时先说明用途并询问用户是否安装，不再直接静默安装。

## v1.2.1 (2026-12-07)
- **浅色/深色主题全适配**：修复 `git-branches` 合并横幅（`.merge-banner`）、模型下拉框（`.ai-model-select`）、状态提示、Diff 高亮及冲突对比等区域在浅色模式下文字发白看不清的问题，统一采用基于 `--gb-fg` 的 `color-mix` 自适应配色。
- **Windows 中文乱码修复**：`runClaudePrompt` 增加 `chcp 65001` 与 GBK 自动回退解码，并针对未安装 `claude` CLI 的情况给出清晰中文提示，消除 `'claude' 不是内部或外部命令` 在 Windows 下的 `` 乱码。

## v1.2.0 (2026-12-07)
- **内置更新检测与一键升级**：`git-branches` 与 `ghostty-terminal` 打开面板后自动在后台静默检查 GitHub 最新 Release（6 小时本地缓存，离线静默跳过）；发现新版本时顶部显示 `🆕 vX.X.X` 提示按钮，点击可直接拉取更新并提示重启生效（若文件被占用或未通过 `~/.antigravity-plugins` 安装，自动复制一键更新命令到剪贴板）。

## v1.1.0 (2026-12-07)

### 安装与跨平台体验
- **一步到位安装/更新命令**：[README.md](./README.md) 新增新装与更新通用的一行命令（兼容 Win10/11 默认 PowerShell 5.1+）。
- **默认复制模式安装**：`install.mjs` 默认改为复制模式，修复 Windows Junction（目录联接）不被 Antigravity 客户端扫描导致插件消失的问题（保留 `--symlink` 可选参数）。
- **Windows 自动关闭并重启客户端**：在外部 PowerShell 执行 `install.mjs` 时，自动结束 `Antigravity.exe` 与占用目录的 `ghostty_terminal` 进程，避免 `EBUSY` 锁定报错，安装完成后自动拉起重启客户端。
- **自动检测并安装 Python 3**：检测不到真实可用的 Python 3 时，Windows 自动通过 `winget` 安装用户级 Python 3.12 并刷新 `PATH`（macOS 支持通过 Homebrew 安装）。

### `git-branches` (v1.1.0)
- **Windows 跨平台兼容加固**：补全后台 `git` 执行 `windowsHide: true`（无黑框闪烁）、CRLF 行尾与反斜杠路径兼容，增强建 MR 脚本检测。
- **冲突处理与工作树增强**：支持冲突恢复重解、单文件 AI 解决、AI 解冲突后保留在未暂存区待确认并支持完成合并时自动全部暂存；解冲突工作树合入后自动销毁工作树并清理本地/远端临时分支。
- **AI 模型连通性**：面板加载后自动静默检测默认 AI 模型可用性，并在模型选择旁新增连通性测试按钮与状态指示。
- **文案统一**：将 Stash 相关「暂存」文案统一改为「贮藏」，避免与 `git add` 暂存区混淆。

### `ghostty-terminal` (v1.1.0)
- **Windows Python 探测修复**：跳过 `Microsoft\WindowsApps` 商店假占位符 `python3.exe`，并在未生效到 `PATH` 时自动回退扫描本地已安装的 `Python3*` 目录。

---

## v1.0.0 (2026-12-02)
- 初始发布 `git-branches`（Git 分支 / Worktree / Diff / Stash / 冲突解决 / MR）与 `ghostty-terminal`（macOS PTY / Windows ConPTY 侧边栏交互终端）。
