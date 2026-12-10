# Hub 会话和 SSE 补发

运行 `bun run verify:anyharness --only hub-sse-and-sessions`。脚本先订阅运行中 Hub 的 SSE，收到握手后从真实 CLI HTTP 入口创建会话，检查对应 `session-added` 及其事件 ID。

关闭订阅后再创建会话，用上一条事件的 `Last-Event-ID` 重连。期望先收到 `resume: ok`，随后收到漏掉的会话。用同一 JWT 读取该会话以确认补发事件与 REST 状态对应。
