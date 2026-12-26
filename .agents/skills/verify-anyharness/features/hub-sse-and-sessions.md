# Hub 会话和 SSE 补发

运行 `bun run verify:anyharness --only hub-sse-and-sessions`。脚本启动临时的真实 Hub，先订阅 SSE，收到 `connection-changed` 和 `connected` 握手后，模拟 CLI 请求 `POST /cli/sessions`。核对实时 `session-added` 携带对应会话 ID 和非空事件 ID。此场景无需独立的 CLI 或模型进程。

关闭订阅后再创建一个会话，用上一条事件的 ID 设置 `Last-Event-ID` 重连。期望先收到 `resume: ok`，再收到漏掉的会话及新的事件 ID。用同一 JWT 读取该会话，确认 REST 返回 `200`。

执行轮次、等待区间及电脑记录的账号隔离见[鉴权场景](hub-auth-and-security.md)。
