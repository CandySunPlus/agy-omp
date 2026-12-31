# 首个 `tool_call` 前能看到 `write_file.Content` 吗？

**仅靠公开的 ACP 接口，客户端不能要求 agy 提前逐段发送正文。** [ACP v1](https://agentclientprotocol.com/protocol/v1/tool-calls#status) 允许代理在输入仍在生成时就报告调用；[Google 的说明](https://antigravity.google/docs/ide/extensions/acp#work-with-the-agent)没有承诺何时首次发送参数。若首条携带正文的消息已经包含全文，客户端再分段显示只是回放。

## ACP 能传什么

- [稳定版 v1](https://github.com/agentclientprotocol/agent-client-protocol#versioning) 通过 `session/update` 报告 `tool_call`，再按 `toolCallId` 发送 `tool_call_update`。两者都能带 `rawInput`（任意 JSON）；更新时省略或传 `null` 表示保留原值。`pending` 既可能在生成输入，也可能在等审批。代理可以先报告调用、再更新输入；协议没有规定把多次 `rawInput` 拼接起来。[创建、更新及状态](https://agentclientprotocol.com/protocol/v1/tool-calls)
- [v1 正式 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/schema/v1/schema.json) 和 [v1 实验 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/schema/v1/schema.unstable.json) 的 `SessionUpdate` 都没有独立的工具参数分片事件。[v2 预览版](https://agentclientprotocol.com/announcements/acp-v2-preview)改用 `tool_call_update` 创建或更新调用；`tool_call_content_chunk` 追加的是工具产出的 `content`，不是输入参数 `Content`。非空 `rawInput` 整体替换旧值。[v2 更新规则](https://agentclientprotocol.com/protocol/v2/tool-calls#reporting) · [v2 实验 schema](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/schema/v2/schema.unstable.json)
- [`session/request_permission`](https://agentclientprotocol.com/protocol/v1/tool-calls#requesting-permission) 是可选审批请求，`toolCall` 可带参数，也可只有 ID。[`fs/write_text_file`](https://agentclientprotocol.com/protocol/v1/file-system#writing-files) 要求客户端执行写入，单次请求携带路径和正文；[声明 `fs.writeTextFile`](https://agentclientprotocol.com/protocol/v1/file-system#checking-support) 表示能代写文件，不是订阅模型生成过程。

## agy 公开承诺了什么

Google 说明 [`agy acp` 使用 stdio 上的 ACP v1](https://antigravity.google/docs/ide/extensions/acp#other-clients)，[工具执行时显示调用、编辑以 diff 流式返回](https://antigravity.google/docs/ide/extensions/acp#work-with-the-agent)。这不等于在首个调用前推送 `rawInput.Content`；[权限规则](https://antigravity.google/docs/ide/extensions/acp#permissions)已允许或拒绝的操作甚至不会弹出审批。

[ACP 扩展规范](https://agentclientprotocol.com/protocol/v1/extensibility)建议初始化时在能力对象的 `_meta` 中声明扩展；自定义方法以 `_` 开头，未知通知应忽略。Google 公布的 [ACP 选项](https://antigravity.google/docs/ide/extensions/acp#models-thinking-level-and-modes)和[启动参数](https://antigravity.google/docs/ide/extensions/acp#flags)未列出工具参数流开关或对应扩展。客户端单方面声明能力不能保证收到分片。

## agy 1.6.6 实测

以 `agy acp --process-per-session` 启动独立会话，协商结果为 ACP v1，模型返回 `gemini-4-neon`。在 [ACP 客户端](../src/acp/client.ts) 解析前记录 stdout 数据块的到达时间，并在分发前检查每条 JSON-RPC 消息的方法、事件类型、扩展字段名和正文行数。用临时目录分别测试新建和替换，将工具参数和最终文件与预期文本比对。以下是各一次的事件顺序，不是性能基准。

| 操作 | 首个 `tool_call` | 最早的 diff（审批请求） | 工具完成 |
| --- | --- | --- | --- |
| `write_file` 写入 12001–12100，每行一个数 | 9.513 s，`Content` 已包含全部 100 行 | 9.516 s | 9.518 s |
| `edit_file` 将 `BEGIN` 与 `END` 之间的占位行替换为相同内容 | 8.747 s，`Replacement` 已包含全部 100 行 | 8.754 s | 8.759 s |

两次在首个工具事件前分别有 4.745 秒和 4.045 秒未收到任何 stdout 字节，随后先收到 `usage_update`，再收到含完整参数的调用。后续带参数的更新仍是全文。`initialize` 返回的 `_meta.antigravity` 只有 `tier`、`systemPrompt.append`、`autoReview`、`turnUsage`；回合内没发现参数分片通知或携带增量的扩展字段。不能据此区分模型服务端等待和 agy 内部缓冲。

## 其他入口

- [Hooks](https://antigravity.google/docs/hooks#pretooluse)：在另一个临时项目配置 `.agents/hooks.json`，用 `PreToolUse` 匹配 `write_file`，只记录处理脚本开始时间和 `toolCall.args.Content` 行数。ACP 在 5.583 秒收到完整 80 行，钩子脚本在 5.620 秒看到完整 80 行，审批在 5.632 秒出现。时间包含启动钩子进程的成本；“执行前”不等于“参数生成中”。
- [无头模式](https://antigravity.google/docs/cli/headless#streaming-json)：`agy --no-server --mode accept-edits --output-format stream-json -p …` 是独立请求，`text_delta` 是回复文本。实测新建 60 行时，`write_file` 的 `ACTIVE` 和 `DONE` 两条 `step_update` 的 `tool_info.parameters` 均只有 `Path`，没有正文；另一次 100 行也未见 `Content`。两次均收到 `result: SUCCESS` 且文件逐行校验通过，外层管道在结果返回后未自行退出，由采集超时终止。
- [共享服务器](https://antigravity.google/docs/cli/agent-view#shared-local-cli-server)、[Hub](https://antigravity.google/docs/cli/hub) 和 [SDK 流式接口](https://antigravity.google/docs/sdk/streaming)：公开说明中未找到可订阅既有 ACP 会话工具参数增量的接口。这是文档范围内的结论，不代表内部没有此类数据。

对当前版本，客户端可以在首条调用到达时立即展示真实参数或后续 diff，不能把之前的静默解释成已知的写入进度。若上游愿意支持，最小改动是先发 `pending`，随后以同一 `toolCallId` 更新 `rawInput` 快照，并明确哪次输入已定稿；预览不得直接触发写入或授权。

## Gemini 的参数流与 agy 的边界

- [Gemini API 迁移示例](https://ai.google.dev/gemini-api/docs/migrate-to-interactions#streaming_tools_and_function_calls)中，`gemini-2.5-flash-lite` 的流式 `generateContent` 在一个块里返回完整 `functionCall.args`。[Interactions API](https://ai.google.dev/gemini-api/docs/interactions/streaming) 设 `stream: true` 后，客户端函数调用先以 `step.start` 给出名称和 ID，再按步骤索引拼接 `step.delta` 中的 `arguments_delta.arguments` JSON 字符串，收齐后才执行。
- [Google Cloud 的 `streamGenerateContent`](https://docs.cloud.google.com/gemini/platform/models/tools/function-calling#streaming-fc)（v1、v1beta1）对 Gemini 3 及以后模型（不含 Gemini 3.1 Flash-Lite）可设 `toolConfig.functionCallingConfig.streamFunctionCallArguments: true`。按 `functionCall.partialArgs[].jsonPath` 组装参数；片段的 `willContinue` 表示同一字符串还有后文，调用级 `willContinue` 为 `false` 或省略才表示本次调用结束。末块可能是空的 `functionCall`，不一定重发全文。

[托管 Antigravity Agent](https://ai.google.dev/gemini-api/docs/antigravity-agent#supported-tools) 区分沙箱文件工具和客户端自定义函数；[本地 SDK](https://antigravity.google/docs/sdk/reference) 的 `response.tool_calls` 报告去重后的工具调用，`args` 是字典。两者都不能证明 `agy acp` 在上述 `gemini-4-neon` 会话中使用了哪种模型接口、是否请求或收到了参数分片。

## 等待发生在哪一层

[上游 #2983](https://github.com/google-antigravity/antigravity-cli/issues/2983) 包含最小复现及脱敏时间线。这里讨论一次调用**首次出现之前**的静默，不是[多工具一起等待执行](https://github.com/google-antigravity/antigravity-cli/issues/2166)或[工具已经启动后缺少进度](https://github.com/google-antigravity/antigravity-cli/issues/1961)。

在 macOS arm64 上只读检查 `agy 1.6.6` 的 Go 函数表和直接调用点，发现三个不同的阶段：

1. **模型请求与解码。** `CodeAssistClient.GenerateStream` 的请求构造路径调用 `ccpa.buildRequest → buildToolConfig`。在这个构造函数里没有看到显式设置 `StreamFunctionCallArguments`。接收端却有 `convertResponse → convertPart → convertFunctionCall → convertPartialArgs`，后者会构造 `ArgumentsDelta`。能解析分片，不代表此次请求开启了分片。
2. **生成与建步。** `Machine.applyModelChunk` 调用 `modelStreamConsumer.applyChunk` 做聚合；`flushToolCall` 只整理暂存数据。找到的 `createToolStep` 直接调用点位于 `modelStreamConsumer.finish`，由 `completeModelAttempt` 等完成路径调用。即使底层有分片，把它转成可执行工具步骤也不是逐片进行的。
3. **ACP 通知。** `sendStepUpdatesForGen` 分别处理文本、思考和工具。工具路径 `sendToolAndInteractionUpdates` 从步骤取出 `effectiveToolCall`，记录调用并发送 JSON-RPC 通知。未发现 ACP 直接订阅上述 `ArgumentsDelta` 的证据。

这是发布二进制中的静态调用关系，不是某次请求的完整运行栈，也不能排除其他模型路径或后续配置覆盖。仅改客户端的 JSON 解析或刷新频率无法补出未发送的数据。

### 去掉前端和 worker 的对照

直接启动 `agy acp`，空客户端能力、无 MCP，同样请求 100 行。仅在回环 CONNECT 转发器记录加密字节数及时间，不终止 TLS。下表是单次样例，时间从发送 `session/prompt` 起算。

| 实验 | 观察 |
| --- | --- |
| 原生写入 | Cloud Code 活跃连接在 3.638–8.751 秒无入站字节。9.145 秒收到尾部数据，9.148 秒首次看到完整输入，9.152 秒工具完成。 |
| 仅返回同样文本 | 2.813–6.297 秒收到 26 个 `agent_message_chunk`，拼接与预期一致。 |
| 写入前先发简短预告 | 4.709 秒收到预告，8.774 秒才看到完整参数。能交代意图，但没有持续进度。 |
| 只延迟一小段尾部数据 | 8.583 秒收到的 27 字节密文暂不转发，9.985 秒放行，9.987 秒才出现完整工具调用。 |

由此能确定：这次等待的大部分时间里，连接没有向本机送来新数据；另一次延迟末段也相应延迟了调用可见时点。**不能**把 27 字节认定为某种特定 SSE 事件，也不能仅凭密文区分模型生成、服务端聚合和网络缓冲。

### 可行的绕行：文本草稿 + 一次提交

独立实验让同一回合先输出正文，再调用只带一次性草稿编号的本地 MCP 工具。首段在 4.516 秒到达，10.193 秒收到工具调用时已收齐 26 段，10.194 秒收到单次审批，10.195 秒进入 MCP 写入，临时文件 100 行校验通过。没有把正文再作为工具参数生成一次。改善的是**首段可见时间**，没有证明总耗时下降。

实验仅允许新建一个预先指定的临时文件，核对会话、工具调用、草稿编号和已知测试正文，拒绝不匹配的调用。它不是原生工具拦截，也不是产品开关。一般文件没有已知答案，不能把普通回复直接当作写入指令。实际使用需要明确的草稿边界、路径与版本校验、完整 diff 审批、取消即丢弃以及防止重放；多文件和精确保留空白尚未验证。

### 后续实现（已落地）

产品中已按上述模式落地可选工具 `omp_write` 与 `omp_edit`：

- **票据与帧解析：** [`src/acp/draft-stream.ts`](../src/acp/draft-stream.ts) 在常规主会话提示末尾附加一次性票据 `[omp-draft:<ticket>]`，并解析行首第 0 列的 `<<<WRITE T path>>>`、`<<<EDIT T path>>>`、`<<<WITH T>>>`、`<<<END T>>>` 帧；单批限制（最多 `16` 个文件、`512 KiB`）及编辑目标上限（`2 MiB`）统一定义在 [`src/tools/draft-contract.ts`](../src/tools/draft-contract.ts)。
- **批次编排、审批与回放：** [`src/acp/drafts.ts`](../src/acp/drafts.ts)、[`src/app.ts`](../src/app.ts) 与 [`src/ui/draft.ts`](../src/ui/draft.ts) 将每批草稿绑定到当前轮次与票据，实时渲染流式代码或字面 diff 预览，并在保存前进行统一的一次性宿主审批（YOLO 自动保存）；历史回放通过 `replayDraft` 仅作只读展示。
- **暂存、校验与回滚：** [`src/tools/draft-files.ts`](../src/tools/draft-files.ts) 与 [`src/tools/draft-edit.ts`](../src/tools/draft-edit.ts) 负责工作区暂存、冲突检测、符号链接防护、精确保留换行格式与末尾换行状态，以及批次失败时的回滚，避免覆盖并发写入。
- **适用边界：** 在 `/settings omp` 作为两个独立开关默认关闭；仅作用于常规主会话提示，在计划模式、启动启用终端沙盒或设置 `AGY_OMP_GUIDANCE=0` 时不可用，开关关闭后立即在所属会话撤销活跃草稿。二进制文件、删除、重命名等不支持的操作仍沿用原生工具及原有审批流程。
