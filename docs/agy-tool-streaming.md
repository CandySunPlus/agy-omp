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
