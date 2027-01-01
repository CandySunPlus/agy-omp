# agy-omp

[English](README.md) | 简体中文

在 **Tern** 中使用 **Google Antigravity**。启动独立界面，在同一个窗格里折叠工具输出、逐行审阅改动、继续上次会话。也可以将 `agy-acp-omp` 配置为 Tern 自定义代理，在内置对话中切换规划和执行模型。

[安装](#安装) · [两种使用方式](#两种使用方式) · [会话展示](#会话展示) · [官网](https://candysunplus.github.io/agy-omp/)

![Tern 中的 agy-omp 欢迎页](site/welcome.png)

*Tern 1.0.2 原生渲染 · agy-omp 1.3.1 · 本地 ACP 测试程序提供空会话和 “Local fixture” 模型名称，未连接在线模型。*

## 环境要求

- `PATH` 中已安装 [Bun](https://bun.sh/)
- `PATH` 中已安装 Google Antigravity CLI（`agy`）
- [Tern](https://stencil.so/tern) 终端

## 快速开始

按下方说明安装后，在启用了 Native Program Surfaces 的 Tern 中进入项目目录。

```sh
agy-omp              # 新建会话
agy-omp --continue   # 或继续最近的会话
```

运行 `/review` 审阅改动，用 `/btw 问题` 单独提问。在 Shell 中运行 `agy-omp mcp list` 可检查 MCP 配置，或运行 `agy-omp usage` 查看配额与本地用量。

<details>
<summary>查看启动界面和斜杠命令菜单（Tern 原生截图，使用同一本地测试程序）</summary>

![启动界面](site/startup.png)

![输入 / 后的命令列表](site/commands.png)

</details>

<details>
<summary>查看 CLI 参数与子命令（<code>agy-omp --help</code>）</summary>

```text
agy-omp — 面向 Google Antigravity 的 OMP 风格 Tern 界面客户端

用法：agy-omp [选项] [初始提示词]

选项：
  -c, --continue                  继续最近的 Antigravity 会话
  -r, --resume <id>               恢复指定的 Antigravity 会话 ID
  --model <id>                    初始模型 ID
  --mode <id>                     初始执行模式 (default|plan|accept-edits|auto|yolo)
  --lang <lang>                   界面语言 (auto|en|zh)
  --cwd <dir>                     工作区目录（默认：当前目录）
  --add-dir <dir>                 添加额外工作区目录（可重复指定）
  --mcp-config <path>             额外加载指定的 MCP JSONC 配置文件（可重复指定）
  --no-project-mcp                禁用自动发现项目内的 .agents/mcp_config*.json
  --agent <name>                  Antigravity 智能体配置名
  --sandbox                       启用终端沙盒运行 Antigravity
  --dangerously-skip-permissions  自动批准所有工具权限请求
  --no-splash                     跳过启动过渡动画界面
  -v, --version                   显示版本号
  -h, --help                      显示此帮助信息

子命令：
  mcp [list] [options]            查看项目、全局与插件 MCP 服务器状态
  usage [options]                 查看 Antigravity 配额与本地用量统计摘要
  update [check] [options]        检查并安装最新版 agy-omp 与 Tern 插件
```

```text
agy-omp mcp — 查看项目、全局与插件 MCP 服务器状态

用法：agy-omp mcp [list] [选项]

选项：
  --cwd <dir>                     工作区目录（默认：当前目录）
  --mcp-config <path>             额外加载指定的 MCP JSONC 配置文件（可重复指定）
  --no-project-mcp                禁用自动发现项目内的 .agents/mcp_config*.json
  --json                          以 JSON 格式输出结果
  -h, --help                      显示此帮助信息
```

```text
agy-omp usage — Antigravity 配额与本地用量统计

用法：agy-omp usage [选项]

选项：
  --model <id>                    初始模型 ID
  --lang <lang>                   界面语言 (auto|en|zh)
  --agy-bin <path>                指定 agy 可执行文件路径
  --json                          以 JSON 格式输出结果
  -h, --help                      显示此帮助信息
```

```text
agy-omp update — 检查并安装 agy-omp 与 Tern 插件更新

用法：agy-omp update [check] [选项]

选项：
  check, -c, --check              仅检查是否有新版本，不执行安装
  -v, --version <ver>             目标发布版本或标签（默认：latest）
  -f, --force                     即使已是最新或处于源码目录也强制安装
  --no-plugin                     跳过更新 Tern Luau 插件
  --plugin-only                   仅更新 Tern Luau 插件
  --bin-dir <dir>                 指定启动脚本安装目录
  --install-dir <dir>             指定程序安装目录
  --tern-plugin-dir <dir>         将 Tern 插件直接复制到 <dir>/agy-omp
  --repo <owner/repo>             GitHub 仓库（默认：CandySunPlus/agy-omp）
  --archive <path>                从本地发布归档包安装更新
  --json                          以 JSON 格式输出结果
  -h, --help                      显示此帮助信息
```

</details>

## 安装

### 快速安装（发布版）

> 需要本机已安装 [Bun](https://bun.sh/)。如果尚未安装 `bun`，安装脚本会提示对应的 Bun 安装命令（Linux/macOS 上为 `curl -fsSL https://bun.sh/install | bash`，Windows 上为 `powershell -c "irm bun.sh/install.ps1 | iex"`）。

#### Linux / macOS

```sh
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash
```

或直接从最新的 GitHub Release 资源安装：

```sh
curl -fsSL https://github.com/CandySunPlus/agy-omp/releases/latest/download/install.sh | bash
```

安装指定版本、跳过 Tern 插件或卸载：

```sh
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash -s -- --version v1.0.0
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash -s -- --no-plugin
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash -s -- --uninstall
```

#### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1 | iex
```

带参数运行（指定版本、跳过插件或卸载）：

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1))) -Version v1.0.0
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1))) -NoPlugin
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1))) -Uninstall
```

两种安装脚本都会同时配置 `agy-omp`、`agy-acp-omp` 以及 Tern Luau 插件（`plugin/`）。

### 更新

通过 CLI 检查是否有新版本，或直接更新已安装的程序包与 Tern 插件：

```sh
agy-omp update --check
agy-omp update
```

也可以在 `agy-omp` 界面中运行 `/update`（检查更新）或 `/update apply`（执行更新）。

### 从源码安装（开发模式）

```sh
git clone https://github.com/CandySunPlus/agy-omp.git
cd agy-omp
bun link
```

这会将 `agy-omp`（独立 TSP 前端）和 `agy-acp-omp`（透明 ACP stdio 代理）同时链接到你的 `PATH` 中。

## 两种使用方式

面向 **Google Antigravity**（`agy acp --process-per-session`）的 OMP 风格 **Tern Surface Protocol (TSP)** 界面客户端与透明 **ACP stdio 代理**。

基于 Tern 原生 TSP 角色构建（`omp.editor`、`omp.working`、`omp.welcome`、`omp.user`、`omp.assistant`、`omp.thinking`、`omp.run`、`omp.overlay.permission`、`omp.autocomplete`、`omp.overlay.hotkeys`），与 `tern acp` 布局保持一致，支持折叠工具输出（Fold Work）、折叠思考过程（Fold Thinking）、`+A -R` 差异审阅、输入框锚定选择器、OSC 7501/9;4 状态上报、SVG 图标上传以及原生输入法（IME）编辑。

### 1. 作为 Tern 内置 ACP 对话的透明代理（`agy-acp-omp`）

在 Tern 中将 `agy-acp-omp` 添加为自定义智能体（**Settings › Agents › Custom agents**，或编辑 `settings.json`）：

```json
{
  "agents": {
    "custom": [
      {
        "id": "agy-omp",
        "name": "Antigravity (OMP)",
        "command": "agy-acp-omp",
        "args": []
      }
    ]
  }
}
```

或者不执行 `bun link`，直接调用源码入口：

```json
{
  "agents": {
    "custom": [
      {
        "id": "agy-omp",
        "name": "Antigravity (OMP)",
        "command": "bun",
        "args": ["run", "/path/to/agy-omp/src/acp-proxy.ts"]
      }
    ]
  }
}
```

代理在原生 `agy acp` 之上增强了以下能力：
- **Orchestrator 配置下拉框**：在 Tern 原生 ACP 界面中直接展示 `Planner`（规划器）、`Worker / Executor`（执行器）和 `Presets`（预设），以原子方式同步至 `~/.gemini/antigravity-cli/settings.json` 并支持透明重载工作进程。
- **默认模型与执行模式自动同步**：在 `session/new` 时自动与 `agy` 的 `settings.json` 同步默认模型，并在 `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json` 中记住你选择的执行模式 `defaultMode`（包含虚拟 `YOLO` 模式），跨新建与恢复会话持续生效。
- **虚拟 YOLO 模式**：在 Tern 的 Mode 下拉列表中提供 `YOLO` 选项，并新增 `/yolo`（`[on | off | status]`）命令；开启后将底层 ACP 模式切换为 `auto`，并由代理自动批准 `session/request_permission` 权限请求。
- **清爽的 `/` 命令补全**：自动去重 `ck:*` / `ck-*` 技能，将多行描述精简为单行提示，补全 `--flag` 参数提示，并合并本地技能目录（`~/.omp/agent/skills`、`.claude/skills`、`.agents/skills`）。
- **项目级 MCP 配置（`.agents/mcp_config.json`）**：自动发现仓库内的 `.agents/mcp_config.json`（以及 `.agents/mcp_config.local.json` 和 `--mcp-config <path>`），在 `session/new|load|resume|fork` 及工作进程重载时向 `agy acp` 注入受信任的项目级 MCP 服务器；同时支持通过 `/mcp list` 统一查看项目、全局（`~/.gemini/config/mcp_config.json`）与插件 MCP。
- **零 Token 本地命令**：`/orch`、`/skills`、`/mcp`、`/usage`（实时 5 小时与每周 Antigravity 配额表）以及 `/yolo` 均在代理本地直接执行，不消耗模型 Token。

### 2. 独立 OMP 风格 TSP 界面（`agy-omp`）+ Tern 启动插件

可在任意 Tern 终端中直接运行 `agy-omp`，或安装 Luau 启动与语言同步插件（`host.luau` + `window.luau`；要求 `PATH` 中存在 `bun`、`agy` 与 `agy-omp`）：

```sh
tern plugin install github.com/CandySunPlus/agy-omp/plugin
```

功能与命令面板（`Ctrl+Shift+P` / `Cmd+K`）命令：
- **新建 Antigravity (OMP 界面) 标签页**（`New Antigravity (OMP UI) tab`）
- **在右侧打开 Antigravity (OMP 界面)**（`Open Antigravity (OMP UI) beside`）
- **继续最近的 Antigravity (OMP 界面) 会话**（`Continue latest Antigravity (OMP UI) session`）
- **Tern 原生会话恢复与休眠（OSC 7577）**：活动中的 `agy-omp` 会话通过带签名的 OSC 7577 协议上报恢复指令，由 Tern 守护进程原生接管重启/崩溃恢复及空闲休眠唤醒
- **退出恢复提示**：退出活动中的 `agy-omp` 会话时，会在终端滚动区打印对应的 `agy-omp --resume <sessionId>` 恢复命令
- **Tern 配额小组件（`Antigravity Usage`）**：`host.luau` 与 `widget.css` 定时调用 `agy-omp usage --json`，在 Tern 小组件栏中以双同心环（`ring`）、进度条（`bar`）或文本（`text`）样式展示 5 小时与每周配额

你可以在 **Settings › Keyboard** 中为以上命令自由绑定快捷键。

## 会话展示

当代理支持追加系统指令时，两种客户端都会引导模型在多步任务开始时简述计划，之后每两三轮工具调用汇报发现和下一步。模型不一定每次都照做。启动新会话前设置 `AGY_OMP_GUIDANCE=0` 可关闭引导。恢复旧会话会保留原有指令。

`agy-omp` 的新旧会话均支持**本地进度**：思考、执行工具或处理计划期间，连续 30 秒没有公开回复，就在折叠区外显示当前步骤和实际操作次数。不展示思考内容，不发给模型，不计入复制的回答。模型回复或本轮结束时自动收起。

在 `agy-omp` 中，Tern 可将思考和工具操作一起折叠，阶段性正文保持可见。连续三次及以上成功的读取或搜索会合并为可展开的摘要。重复读取同一文件时按行范围归组。展开工具可查看搜索命中、命令输出和退出码、网页来源或 MCP 参数及结果。

支持原生预览的 Tern 可直接展示单独成行的工作区媒体链接，例如 PDF、音视频和三维模型。展开命令可切换原文（Raw）和伪代码（Pseudo）。ACP 只报告整条命令的结果，不支持逐条语句回放。旧版宿主保留文件链接和代码块。请求失败时，错误与回复分开展示，可复制错误、切换模型或重新检查提问。

- 数值表格输出完整后，由 [OMP 本地图表规划器](https://github.com/can1357/oh-my-pi/tree/e685ac70ca400aa0817e881a554ef27554fb690b/packages/coding-agent/src/auto-graph) 按需生成跟随主题配色的 SVG，支持多列数据。数据过少或数值接近时可能只显示表格。不会额外调用模型。设置 `AGY_OMP_AUTO_GRAPH=0` 可关闭自动图表。
- 回复支持 Mermaid、静态 SVG、图片、提示块、标签页、分栏、指标、步骤、卡片和目录树。单独一行的 `<iframe src="demo.html" title="预览"></iframe>` 可展示工作区 HTML 文件或 HTTP(S) 页面。**页面进入可视区域时，Tern 可能自动加载它。** 设置 `AGY_OMP_WEB=0` 可改为仅显示链接。
- 透明代理原样传递 Markdown，由宿主决定如何展示。独立客户端的渲染不会改写已保存的消息。

连续 20 秒没有新的 ACP 活动事件时，会话中会显示等待时间和仍在执行的工具；30 秒后高亮提醒。展开可查看诊断，按 `F5` 可停止并修改提问。重试会把提问放回输入框，**不会回滚改动或自动重发**。展开每轮末尾的耗时，可查看响应时间、工具执行情况和 agy 提供的 Token 用量。恢复历史会话时可能没有用量数据。

进度段落不显示按钮。整轮结束后，点用量行的复制图标可复制最终回答。右键或长按某一段可单独复制、复制整轮或重试。`/copy` 复制最近的回答。读取图片和文件后可在折叠区外查看预览，上下文压缩摘要可单独展开。

右键回复可选择内容块复制或打开文本批注。`/copy blocks` 浏览可复制的段落与代码，`/copy links` 浏览链接。批注完成后会放入草稿，不自动发送。

`Alt+E` 打开分支图，单击选择、双击恢复。支持侧栏的 Tern 会将设置停靠在会话旁。

历史页可用方向键浏览，`Tab` 切换列表与正文，`Enter` 追问，`C` 复制，`Esc` 返回。支持原生覆盖视图时，进入支线或子代理阅读器会保留主会话的滚动位置。

支持 HTTP MCP 的 agy 可通过 `agy_ask` 向独立客户端发送选择题、表单或逐张确认的卡片。只提交非敏感信息。此服务仅监听本机，不写入项目配置。设置 `AGY_OMP_ASK=0` 可关闭。

agy 委派任务时，点开托盘卡片或代理状态条即可查看详情。`Ctrl+S` 优先聚焦托盘，`/agents` 打开代理列表和活动记录。展开任务卡片（`Ctrl+O` 展开全部）可查看任务说明、嵌套代理、工具、模型、Token 用量与汇报。连续派发的多个子代理合并到一张任务卡，按实际回报统计结束、失败与停止数量。悬停查看任务说明，点击代理行展开详情。右键选择「查看线程」或点击回复中的代理标签进入线程，`Esc` 返回。同名代理按派发顺序编号；复制回复保留原始链接。历史详情只读自当前会话关联的本地 agy 记录，恢复会话后也可查看；缺少记录时仅显示委派信息。收到汇报不代表任务已成功。

主会话空闲后，可向已关联且空闲的子代理发起**追问**。发送前请核对输入框上方的收件人；按 `Esc` 可取消指定。追问期间按停止只取消这次子会话请求，不会停止由主会话调度的其他代理。未汇报给主会话的直接回复在恢复会话后可能不可见。

### 可选 OMP 增强（仅独立客户端）

在 `/settings omp` 分别开启，默认均关闭。工具开关在新建会话时注册；关闭后立即停止本地调用。需要 agy 支持 HTTP MCP，已有名为 `omp` 的 MCP 时不会覆盖它。工具运行在本机客户端中，不受 agy 终端沙盒约束；仅在可信项目中启用。

- **下一轮提示预测**：从 OMP 模型列表中搜索并选择 `provider/id`，不改变 agy 对话模型。主会话正常结束、没有草稿或排队消息时，将最近至多 8 条可见问答的截断文本发送给所选模型。过滤已识别的密钥，不附带工具输出、思考或附件；正文仍可能含敏感信息，也可能产生模型费用。`Tab` / `→` 仅填入草稿。输入文字会暂时隐藏建议，删空后恢复原来选中的那条，不会重新请求模型。建议显示时按 `Esc` 可取消，多候选时用 `Alt+↑/↓` 切换。默认超时 5 秒，失败时不显示建议。
- **语义查找**：新会话会引导 agy 在大范围调查陌生代码或文档时先用 `omp_find`，而不是列出整个工作区。已知文件或精确查找则直接使用对应工具。例如，生成更新日志时可用 Find 定位发布说明，用 Git 查询标签和提交历史。遇到排序不可用、超时或无有效命中时，按标识符用 `omp_grep`，按文件名用 `omp_glob`，相应工具不可用时才使用原生搜索。先利用已有命中和未排序的字面匹配，只补查缺失部分。权限拒绝不触发回退。Find 使用单独安装的 OMP CLI 和它自己的查找配置，可能向其模型提供商发送查询和代码片段。
- **只读工作区工具**：`omp_read` 支持从 1 开始、含首尾的行区间。安装 `rg` 可用 `omp_grep` 和 `omp_glob`。用 `./*` 只查当前搜索目录下的文件，`*.ts` 等不带路径的模式会递归匹配。安装 `ast-grep` 可用 `omp_ast_grep`。`omp_lsp` 需要 `rg` 及带经典语言服务的 `tsserver`，提供 TS/JS 定义、引用和悬停信息，不加载项目插件或 `tsconfig`。工具限当前工作区；缺少依赖时不注册对应工具。
- **新建文件**（`omp_write`）和**编辑文件**（`omp_edit`）可独立开启。用 `/new` 新建会话后，在主聊天中指定工作区相对路径、本机绝对路径或 `~/` 路径，例如 `~/Downloads/CHANGELOG.md`。**YOLO 模式自动保存，包括工作区外的文件。** 关闭 YOLO 时，核对完整目标路径后逐批批准。保存成功后，agy 会收到 `~/` 展开后的实际路径，用于生成文件链接。工作区搜索和 `omp_read` 的范围不变。
  可实时预览 UTF-8 文本（每批最多 16 个文件、512 KiB，编辑目标文件上限 2 MiB）。新建不会覆盖已有文件，编辑保留原有换行格式和文件末尾的换行状态。拒绝、取消或关闭工具会丢弃该批次。草稿会检测冲突并在失败时回滚，不覆盖并发保存的内容。在 macOS 上，若目标卷不支持保证不覆盖目标的重命名操作，整批改动会在暂存前停止。子代理、计划模式、启用终端沙盒或设置 `AGY_OMP_GUIDANCE=0` 时不可用。
- **跟踪待办任务**：`omp_todo` 在对话中和输入框上方显示分阶段清单。新会话仅在你要求列清单或有多项独立任务时建议使用。一次修改及其验证即使涉及多个文件，也按一项任务处理。无需安装 OMP CLI 或配置 Hook。
- **本机 Bash**：`omp_bash` 在 macOS/Linux 上从工作区根目录用 `/bin/bash` 运行非交互命令。**它不受 agy 沙盒限制**，可用当前用户权限访问工作区外的资源。YOLO 模式自动放行每条命令（包括后台启动），不保存永久授权。退出 YOLO 后恢复逐条审批。启动时显式开启终端沙盒则不注册。命令卡片实时显示输出，只向 agy 返回限长结果。`Esc` 可中断前台回合；要求后台运行时，任务在回复后继续，可在 `/jobs` 中停止。默认超时 120 秒，后台默认 1 小时，上限均为 1 小时。关闭开关、清空或切换会话、退出客户端都会停止本机任务。
  前台命令输出过长时会显示开头和结尾。需要更多细节时，agy 可在同一回合内用 `next.cursor` 分页补读省略的中间部分，不重复传输首尾，也不重新执行命令。超过保留上限时则需缩小查询范围。

agy 自行选择是否调用 MCP。已启用的草稿工具不支持的操作（如处理二进制文件、删除或重命名文件、无法用唯一匹配的整行文本块表达的编辑）可沿用原生工具及其审批流程。草稿被拒绝、取消或执行失败时，不应换用其他工具绕过。

`Ctrl+O` 可展开工具结果。分页结果可用 `next` 更新原参数读取下一段或下一页。Find 命中过多时，可缩小搜索目录或直接读取命中行。

在 `/usage` → 详情中，点击 **OMP Tools 用量** 或按 `T`，可比较各工具的完成、失败和停止次数、返回文本大小及耗时。包含其他工具的会话显示为**工具用量**。配额刷新失败时可按 `R` 重试。Find 报告的模型 Token 与主会话分开统计；返回文本大小不是 Token 数。

## 斜杠命令与快捷键（`agy-omp`）

| 命令 / 快捷键 | 功能说明 |
| --- | --- |
| `/model` 或 `Alt+P` / `Ctrl+M` | 切换 Antigravity 模型与思考强度滑块（Orchestrator、Gemini 4、Claude）——自动与 `agy` `settings.json` 同步 |
| `/orchestrator`（`/orch`）或 `Alt+O` | 配置 Orchestrator **规划器（Planner）** 与 **执行器（Worker / Executor）** 模型、预设组合及实时重载 ACP 工作进程 |
| `/skills`（`/skill`）或 `Alt+S` / `Ctrl+K` | 打开支持搜索的完整技能浏览器弹窗（最近使用、项目、ClaudeKit `ck:*`、OMP、Antigravity 插件） |
| `/mcp`（`/mcp list`） | 查看并管理项目（`.agents/mcp_config.json`）、全局（`~/.gemini/config/mcp_config.json`）与插件 MCP 服务器（支持 `reload`、`trust`、`enable`、`disable`；CLI 命令：`agy-omp mcp list`） |
| `/skill:<name>` 或 `/<skill>` | 在句首或提示词行内调用技能（自动去重 `ck:*`/`ck-*`，解析本地/OMP 的 `SKILL.md`） |
| 斜杠命令后输入 `--<flag>` | OMP 风格的技能参数自动补全（例如 `/ck:cook --tdd --fast`、`/ck:plan --hard --html`） |
| `/mode` 或 `Alt+M` | 切换/循环执行模式（`Default`、`Accept edits`、`Auto`、`Plan`、`YOLO`）——保存在 `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json` 并跨会话生效 |
| `/yolo` | 开关虚拟 **YOLO** 模式（`on` / `off` / `status`）——自动批准所有工具权限请求 |
| `/effort` 或 `Shift+Tab` / `Alt+T` | 循环切换或选择思考/推理强度档位（`Low`、`Medium`、`High`、`Extra`） |
| `/usage`（`/quota`）或 `Alt+U` | 查看账号配额、会话用量和近一年活动热力图。`Tab` 切换详情。启用用量显示时，仅在本机按日期和模型累计新完成轮次的计数，不保存消息正文。 |
| `/sessions`（`/resume`） / `/fork` | 分页浏览、搜索本地会话正文、恢复或分叉会话。`Alt+E` 查看可用的分支关系。 |
| `/btw 问题` · `/tan 任务` | 独立旁问或支线任务，不自动带入主会话记录，不授予工具权限。省略参数可查看历史，聚焦后可追问，`Esc` 返回。 |
| `/jobs` | 查看后台命令的状态、用时和输出。选中本机 `omp_bash` 任务后按 `x` 可停止；原生任务只读。 |
| `/review` · `/git` | 逐行或按文件批注，按 `P` 把选中的反馈放入草稿；支持媒体前后对比。 |
| `/plan-review [文件]` | 审阅计划，按 `S` 另存、左右键选模型。确认后先生成草稿，不自动发送。 |
| `/mcp add [名称]` | 逐步添加项目本地服务器。保存后默认禁用，检查配置后再授权、启用。 |
| `/new` / `/copy` / `/clear` | 开启新会话 / 复制上一条回复（OSC 52） / 清空当前可见对话记录 |
| `/config`（`/settings`） | 打开统一设置与 ACP 配置面板（`Ctrl+O` 展开/折叠全部工具输出）。在「会话与 ACP → 终端沙盒」选择继承 agy、开启或关闭，重启 `agy-omp` 生效。Auto 模式和 `--sandbox` 强制开启；关闭时 YOLO 不再优先使用 Auto。 |
| `/agents` · `Ctrl+S` | 打开代理中心或聚焦托盘。`Enter` 查看代理，`V` 切换公开会话，`/` 搜索，`[`、`]` 翻页。查看任务时可点输入框上方的上级代理返回。 |
| `/hub` | 在支持托盘的 Tern 中打开工作时间线，旧版改为显示活动记录。 |
| `Ctrl+T` | 展开或折叠对话中的待办清单。agy 上报步骤或使用 `omp_todo` 时，输入框上方同步显示进度，恢复会话时也会还原。 |
| `/config` → 显示与对话 → 开场场景 | 选择粒子潮汐（默认）、行星破晓、跃迁隧道或霓虹地形，下次启动生效。按 `Enter`、空格或 `Esc` 跳过动画 |
| `/update` | 检查更新（`/update` 或 `/update check`）或安装最新发布版与 Tern 插件（`/update apply`） |
| `/help` 或空输入框按 `?` | 显示命令、技能与快捷键帮助弹窗（连按两次 `Esc` 清空草稿；`Alt+Up` / `Shift+Up` 或点击排队项可在发送前编辑） |
| 在输入框中输入 `/`、`--` 或 `@` | 补全命令、参数和工作区文件；输入 `/skill:` 可选择技能。 |
| `src/`、`./`、`../`、`/tmp/`、`~/`（也可加 `@` 前缀） | 普通路径使用光标旁的紧凑列表，`@` 默认向上展开文件选择栏。用 ↑↓ 选择，`Tab` 进入目录或插入文件，不发送消息。`Esc` 关闭。 |
| `Ctrl+V` / `Alt+V`（或拖放） | 粘贴剪贴板图片、复制/拖入的图片文件（PNG/JPEG/GIF/WebP/BMP），或自动折叠大段文本粘贴（`Ctrl+Shift+V` 粘贴原始文本） |
| `Enter` / `Alt+Enter` / `Ctrl+Enter` / `Ctrl+Q` / `Esc` | 发送提示词（忙碌时按 `/config` 中的 `queuedMessages` 设置执行排队 `Queue` 或引导 `Steer`） / 临时切换提交方式（`引导 ↔ 排队`） / 始终排队（`Ctrl+Q`） / 关闭弹窗、中止当前轮次（并将排队消息还原回输入框）或拒绝权限请求 |

## 架构与流程图

项目运行边界、核心模块依赖与交互主流程图示（完整 HTML 编辑版与摘要说明见 [docs/diagrams/](docs/diagrams/)）：

### 系统架构与运行边界

面向 Google Antigravity（`agy acp --process-per-session`）的双形态运行时架构：透明 ACP 代理（`agy-acp-omp`）与独立 TSP 富终端客户端（`agy-omp`）共用 `src/acp/*`、`src/commands/*` 与 `src/tsp/resume.ts`（带签名的 OSC 7577 原生恢复协议）。独立客户端通过共享 `LocalMcp` 本机回环服务提供 `agy_ask` 表单与可选 `omp` 工具（本机 `omp`、`rg`、`ast-grep`、`tsserver`、分阶段 `omp_todo`、带批量宿主审批的流式 `omp_write`/`omp_edit` 草稿及单独审批的 `omp_bash`），配合 Luau 插件（`host.luau` / `window.luau` / `widget.css` 轮询 `agy-omp usage --json` 并经 `tern-locale.json` 同步语言）以及本地 `settings.json`、`forks.sqlite` 与 `usage.sqlite` 存储。

![agy-omp 系统架构图](docs/diagrams/architecture.svg)

HTML 源文件：[docs/diagrams/architecture.html](docs/diagrams/architecture.html)

### 核心模块分层与依赖关系

按运行时依赖深度划分为四层（`7` 节点 / `14` 边）：合并后的共享叶层（`editor/*`、`tsp/*`、`commands/*`）以 `5 IN` 成为最高扇入汇聚点，`src/acp/*`（`3 IN`）衔接工具层 `src/tools/*`（`2 IN`，涵盖工作区查找、本机 Bash 与草稿暂存），同时 `src/git/client.ts` 反向导入 4 个 `src/ui/*` 文件构成跨层依赖环。

![agy-omp 核心模块依赖图](docs/diagrams/modules.svg)

HTML 源文件：[docs/diagrams/modules.html](docs/diagrams/modules.html)

### 用户请求提交到 TSP 上屏主流程

描述输入经 `submitComposer()` 与 `submitPromptText()` 后的完整决策链：本地面板与独立支线分流、忙碌态队列/引导（`pendingQuestion` 期间暂停自动出队）、统一宿主审批（`bash` / `draft`）与本机 `LocalMcp` 回调（`agy_ask`、受限分页的只读 `omp` 工具、分阶段 `omp_todo`、流式 `omp_write`/`omp_edit` 草稿和 `omp_bash`）、`tsp/differ` 增量渲染、`/usage` 工具统计与可选 `omp/prediction` 下一轮提示预测闭环。

![agy-omp 核心交互流程图](docs/diagrams/flow.svg)

HTML 源文件：[docs/diagrams/flow.html](docs/diagrams/flow.html)

## 开发与测试

```sh
cd agy-omp
bun test
```

### 分支与发布流程

- 所有日常开发均在 `dev` 分支进行。
- `main` 为发布分支。推送至 `main` 会自动运行测试、构建发布归档包（`agy-omp-v<version>.tar.gz`、`agy-omp-v<version>.zip`、`install.sh`、`install.ps1`、`SHA256SUMS.txt`）、在 Linux 和 Windows 上验证安装脚本，并在对应 `v<version>` 标签尚不存在时自动发布 GitHub Release。
- **Verify macOS release** 在发布后独立验证同一份产物，不阻塞发版。也可在 Actions 中手动运行，输入已发布的标签（如 `v1.3.0`）重新验证。
- 将 `dev` 合并至 `main` 准备发布新版本前，请先同步递增 `package.json` 与 `plugin/plugin.toml` 中的版本号：

```sh
bun run release:bump patch   # 或 minor | major | X.Y.Z
```

## 许可证

[MIT](LICENSE) — 最初分叉自 [LinhDangDev/agy-omp](https://github.com/LinhDangDev/agy-omp)，现独立维护。
