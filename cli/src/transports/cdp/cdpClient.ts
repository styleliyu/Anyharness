import WebSocket from 'ws'

/**
 * RL-2 / FR-0.1: Default Electron CDP port is strictly 9333 to avoid colliding with
 * built-in Browser Control subagents / Chrome on port 9222.
 */
export const DEFAULT_ELECTRON_CDP_PORT = 9333
export const DEFAULT_CDP_TIMEOUT_MS = 400
export const FORBIDDEN_DEFAULT_CHROME_PORT = 9222

const STRICT_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])

export type CdpDiscoveryErrorCode =
    | 'CDP_NON_LOOPBACK_REJECTED'
    | 'CDP_INVALID_PORT'
    | 'CDP_UNREACHABLE'
    | 'CDP_NON_ELECTRON_HOST'
    | 'CDP_TARGET_NOT_FOUND'

export interface CdpVersionInfo {
    Browser?: string
    'Protocol-Version'?: string
    'User-Agent'?: string
    'V8-Version'?: string
    'WebKit-Version'?: string
    webSocketDebuggerUrl?: string
    [key: string]: unknown
}

export interface CdpTargetInfo {
    id: string
    type: string
    title: string
    url: string
    webSocketDebuggerUrl?: string
    devtoolsFrontendUrl?: string
    description?: string
    [key: string]: unknown
}

export interface DiscoverElectronTargetOptions {
    /** Must be 127.0.0.1 or localhost (defaults to 127.0.0.1). Any other host is rejected. */
    host?: string
    /** Defaults to 9333 (never 9222). */
    port?: number
    /** Per-request HTTP timeout in ms (default 400ms). */
    timeoutMs?: number
    /** Optional URL matcher to narrow down the main renderer window. */
    urlPattern?: RegExp | string
    /** Optional title matcher to narrow down the main renderer window. */
    titlePattern?: RegExp | string
    /** Injectable fetch implementation for deterministic testing. */
    fetchImpl?: typeof fetch
}

export interface DiscoverElectronTargetResult {
    ok: boolean
    host: string
    port: number
    version?: CdpVersionInfo
    target?: CdpTargetInfo
    candidates?: CdpTargetInfo[]
    errorCode?: CdpDiscoveryErrorCode
    reason?: string
}

/**
 * RL-2: Strictly validate that a hostname is loopback (`127.0.0.1` or `localhost`).
 * Explicitly rejects `0.0.0.0`, `::`, LAN IPs, and external hostnames.
 */
export function isStrictLoopbackHost(rawHost: string): boolean {
    const normalized = rawHost.trim().toLowerCase()
    return STRICT_LOOPBACK_HOSTS.has(normalized)
}

/**
 * RL-2: Assert that a URL (http:// or ws://) points strictly to loopback (`127.0.0.1` or `localhost`).
 */
export function assertStrictLoopbackUrl(rawUrl: string): URL {
    let parsed: URL
    try {
        parsed = new URL(rawUrl)
    } catch {
        throw new Error(`CDP_NON_LOOPBACK_REJECTED: 非法 CDP 地址 "${rawUrl}"`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') {
        throw new Error(`CDP_NON_LOOPBACK_REJECTED: 仅允许本机明文回环 http/ws 协议，拒绝 "${parsed.protocol}"`)
    }
    if (!isStrictLoopbackHost(parsed.hostname)) {
        throw new Error(`CDP_NON_LOOPBACK_REJECTED: 严格禁止非 127.0.0.1 回环目标 "${parsed.hostname}"`)
    }
    return parsed
}

/**
 * RL-3: Validate `/json/version` identifies an Electron renderer host rather than regular Chrome/Chromium.
 */
export function isElectronVersionInfo(version: CdpVersionInfo | null | undefined): boolean {
    if (!version || typeof version !== 'object') return false
    const browser = typeof version.Browser === 'string' ? version.Browser : ''
    const userAgent = typeof version['User-Agent'] === 'string' ? version['User-Agent'] : ''
    return /electron/i.test(browser) || /electron/i.test(userAgent)
}

function matchesPattern(value: string, pattern?: RegExp | string): boolean {
    if (!pattern) return true
    if (typeof pattern === 'string') {
        return value.toLowerCase().includes(pattern.toLowerCase())
    }
    return pattern.test(value)
}

function isMainElectronPageTarget(target: CdpTargetInfo): boolean {
    if (!target || target.type !== 'page') return false
    if (!target.webSocketDebuggerUrl) return false
    try {
        assertStrictLoopbackUrl(target.webSocketDebuggerUrl)
    } catch {
        return false
    }
    const url = (target.url || '').trim().toLowerCase()
    if (
        !url
        || url === 'about:blank'
        || url.startsWith('devtools://')
        || url.startsWith('chrome-devtools://')
        || url.startsWith('chrome-extension://')
        || url.startsWith('chrome://')
    ) {
        return false
    }
    return true
}

async function fetchJsonWithTimeout<T>(
    url: string,
    timeoutMs: number,
    fetchImpl: typeof fetch
): Promise<T> {
    assertStrictLoopbackUrl(url)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        const res = await fetchImpl(url, {
            method: 'GET',
            signal: controller.signal,
            headers: { Accept: 'application/json' },
        })
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`)
        }
        return (await res.json()) as T
    } finally {
        clearTimeout(timer)
    }
}

/**
 * RL-2 & RL-3: Discover a verified Electron renderer page target strictly on `127.0.0.1:<port>`.
 * Step 1: GET /json/version -> verify Electron host (reject Chrome / non-Electron).
 * Step 2: GET /json/list -> filter main renderer page target by URL/title pattern (reject devtools/extensions).
 */
export async function discoverElectronTarget(
    options: DiscoverElectronTargetOptions = {}
): Promise<DiscoverElectronTargetResult> {
    const rawHost = options.host ?? '127.0.0.1'
    const port = options.port ?? DEFAULT_ELECTRON_CDP_PORT
    const timeoutMs = options.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS
    const fetchImpl = options.fetchImpl ?? fetch

    if (!isStrictLoopbackHost(rawHost)) {
        return {
            ok: false,
            host: rawHost,
            port,
            errorCode: 'CDP_NON_LOOPBACK_REJECTED',
            reason: `RL-2: 拒绝非回环 CDP 主机 "${rawHost}"，仅允许 127.0.0.1`,
        }
    }

    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return {
            ok: false,
            host: '127.0.0.1',
            port,
            errorCode: 'CDP_INVALID_PORT',
            reason: `无效的本机 CDP 端口: ${port}（需在 1024-65535 之间）`,
        }
    }

    const baseUrl = `http://127.0.0.1:${port}`
    let version: CdpVersionInfo
    try {
        version = await fetchJsonWithTimeout<CdpVersionInfo>(`${baseUrl}/json/version`, timeoutMs, fetchImpl)
    } catch (error) {
        return {
            ok: false,
            host: '127.0.0.1',
            port,
            errorCode: 'CDP_UNREACHABLE',
            reason: `本机 CDP 端口 ${port} 未就绪或连接超时: ${error instanceof Error ? error.message : String(error)}`,
        }
    }

    if (!isElectronVersionInfo(version)) {
        return {
            ok: false,
            host: '127.0.0.1',
            port,
            version,
            errorCode: 'CDP_NON_ELECTRON_HOST',
            reason: `RL-3: 端口 ${port} 宿主为 "${version.Browser ?? version['User-Agent'] ?? 'unknown'}"，非 Electron 应用，已拒绝连接以防误连 Chrome`,
        }
    }

    let targets: CdpTargetInfo[]
    try {
        const rawList = await fetchJsonWithTimeout<unknown>(`${baseUrl}/json/list`, timeoutMs, fetchImpl)
        targets = Array.isArray(rawList) ? (rawList as CdpTargetInfo[]) : []
    } catch (error) {
        return {
            ok: false,
            host: '127.0.0.1',
            port,
            version,
            errorCode: 'CDP_UNREACHABLE',
            reason: `读取 /json/list 失败: ${error instanceof Error ? error.message : String(error)}`,
        }
    }

    const pageCandidates = targets.filter(isMainElectronPageTarget)
    const matched = pageCandidates.filter(t =>
        matchesPattern(t.url, options.urlPattern) && matchesPattern(t.title, options.titlePattern)
    )

    if (matched.length === 0) {
        return {
            ok: false,
            host: '127.0.0.1',
            port,
            version,
            candidates: pageCandidates,
            errorCode: 'CDP_TARGET_NOT_FOUND',
            reason: `端口 ${port} 的 Electron 宿主未找到匹配的主渲染窗口（共检测到 ${pageCandidates.length} 个页面目标）`,
        }
    }

    return {
        ok: true,
        host: '127.0.0.1',
        port,
        version,
        target: matched[0],
        candidates: matched,
    }
}

/** Minimal WebSocket shape allowing real `ws` or lightweight in-memory mocks in tests. */
export interface CdpWebSocketLike {
    readonly readyState: number
    send(data: string): void
    close(): void
    on(event: 'open', listener: () => void): this
    on(event: 'message', listener: (data: WebSocket.RawData) => void): this
    on(event: 'close', listener: (code: number, reason: Buffer) => void): this
    on(event: 'error', listener: (err: Error) => void): this
}

export type CdpWebSocketFactory = (url: string) => CdpWebSocketLike

export interface CdpClientOptions {
    timeoutMs?: number
    wsFactory?: CdpWebSocketFactory
}

interface PendingRpc {
    resolve: (result: unknown) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
    method: string
}

export interface CdpEventPayload {
    method: string
    params?: Record<string, unknown>
}

export interface CdpClientLike {
    readonly connected: boolean
    send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>
    evaluate<T = unknown>(expression: string, options?: { timeoutMs?: number; awaitPromise?: boolean }): Promise<T>
    insertText(text: string, timeoutMs?: number): Promise<void>
    onEvent(method: string, listener: (params: Record<string, unknown>) => void): () => void
    onClose?(listener: (info: { code: number; reason: string; manual: boolean }) => void): () => void
    close(): void
}

/**
 * Lightweight Chrome DevTools Protocol client built directly on `ws` (RL-8, NFR-1).
 * Enforces strict 127.0.0.1 loopback validation on every connection.
 */
export class CdpClient implements CdpClientLike {
    private ws: CdpWebSocketLike | null = null
    private nextId = 1
    private readonly pending = new Map<number, PendingRpc>()
    private readonly eventListeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()
    private readonly anyEventListeners = new Set<(event: CdpEventPayload) => void>()
    private readonly closeListeners = new Set<(info: { code: number; reason: string; manual: boolean }) => void>()
    private readonly defaultTimeoutMs: number
    private readonly wsFactory: CdpWebSocketFactory
    private isOpen = false
    private manualClose = false

    constructor(options: CdpClientOptions = {}) {
        this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS
        this.wsFactory = options.wsFactory ?? ((url: string) => new WebSocket(url))
    }

    get connected(): boolean {
        return this.isOpen && this.ws !== null
    }

    async connect(webSocketDebuggerUrl: string, timeoutMs = this.defaultTimeoutMs): Promise<void> {
        const parsed = assertStrictLoopbackUrl(webSocketDebuggerUrl)
        if (parsed.protocol !== 'ws:') {
            throw new Error(`CDP_NON_LOOPBACK_REJECTED: CDP WebSocket 必须为本机 ws:// 协议，收到 "${parsed.protocol}"`)
        }

        if (this.ws) {
            this.close()
        }

        const socket = this.wsFactory(parsed.toString())
        this.ws = socket
        this.manualClose = false

        await new Promise<void>((resolve, reject) => {
            let settled = false
            const finish = (err?: Error) => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                if (err) {
                    this.isOpen = false
                    try { socket.close() } catch { /* ignore */ }
                    if (this.ws === socket) this.ws = null
                    reject(err)
                } else {
                    this.isOpen = true
                    resolve()
                }
            }

            const timer = setTimeout(() => {
                finish(new Error(`CDP WebSocket 连接超时 (${timeoutMs}ms)`))
            }, timeoutMs)

            socket.on('open', () => finish())
            socket.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))))
            socket.on('message', (raw) => this.handleMessage(raw))
            socket.on('close', (code, reason) => {
                const wasOpen = this.isOpen
                const manual = this.manualClose
                this.isOpen = false
                if (this.ws === socket) this.ws = null
                this.rejectAllPending(new Error('CDP WebSocket 连接已关闭'))
                if (!settled) {
                    finish(new Error('CDP WebSocket 在握手完成前关闭'))
                }
                if (wasOpen) {
                    const reasonText = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason ?? '')
                    for (const listener of this.closeListeners) {
                        try { listener({ code: typeof code === 'number' ? code : 1006, reason: reasonText, manual }) } catch { /* isolate */ }
                    }
                }
            })
        })
    }

    async send<T = Record<string, unknown>>(
        method: string,
        params: Record<string, unknown> = {},
        timeoutMs = this.defaultTimeoutMs
    ): Promise<T> {
        if (!this.connected || !this.ws) {
            throw new Error(`CDP 未连接，无法调用 ${method}`)
        }

        const id = this.nextId++
        const payload = JSON.stringify({ id, method, params })

        return await new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                reject(new Error(`CDP 调用 ${method} 超时 (${timeoutMs}ms)`))
            }, timeoutMs)

            this.pending.set(id, {
                resolve: (value) => resolve(value as T),
                reject,
                timer,
                method,
            })

            try {
                this.ws!.send(payload)
            } catch (error) {
                clearTimeout(timer)
                this.pending.delete(id)
                reject(error instanceof Error ? error : new Error(String(error)))
            }
        })
    }

    async evaluate<T = unknown>(
        expression: string,
        options: { timeoutMs?: number; awaitPromise?: boolean } = {}
    ): Promise<T> {
        const res = await this.send<{
            result?: { value?: T; type?: string; description?: string }
            exceptionDetails?: { text?: string; exception?: { description?: string } }
        }>(
            'Runtime.evaluate',
            {
                expression,
                returnByValue: true,
                awaitPromise: options.awaitPromise ?? true,
                userGesture: true,
            },
            options.timeoutMs ?? Math.max(this.defaultTimeoutMs, 1_500)
        )

        if (res.exceptionDetails) {
            const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime.evaluate exception'
            throw new Error(`CDP evaluate error: ${detail}`)
        }
        return res.result?.value as T
    }

    /**
     * RL-7: Inject text strictly via CDP `Input.insertText` without ever touching the OS clipboard.
     */
    async insertText(text: string, timeoutMs = Math.max(this.defaultTimeoutMs, 1_500)): Promise<void> {
        await this.send('Input.insertText', { text }, timeoutMs)
    }

    onEvent(method: string, listener: (params: Record<string, unknown>) => void): () => void {
        let bucket = this.eventListeners.get(method)
        if (!bucket) {
            bucket = new Set()
            this.eventListeners.set(method, bucket)
        }
        bucket.add(listener)
        return () => {
            bucket?.delete(listener)
            if (bucket && bucket.size === 0) {
                this.eventListeners.delete(method)
            }
        }
    }

    onAnyEvent(listener: (event: CdpEventPayload) => void): () => void {
        this.anyEventListeners.add(listener)
        return () => this.anyEventListeners.delete(listener)
    }

    onClose(listener: (info: { code: number; reason: string; manual: boolean }) => void): () => void {
        this.closeListeners.add(listener)
        return () => this.closeListeners.delete(listener)
    }

    close(): void {
        this.manualClose = true
        this.isOpen = false
        const socket = this.ws
        this.ws = null
        this.rejectAllPending(new Error('CDP 客户端已主动断开'))
        if (socket) {
            try { socket.close() } catch { /* ignore */ }
        }
    }

    private handleMessage(raw: WebSocket.RawData): void {
        let msg: {
            id?: number
            result?: unknown
            error?: { code?: number; message?: string }
            method?: string
            params?: Record<string, unknown>
        }
        try {
            const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
            msg = JSON.parse(text)
        } catch {
            return
        }

        if (typeof msg.id === 'number') {
            const pending = this.pending.get(msg.id)
            if (!pending) return
            clearTimeout(pending.timer)
            this.pending.delete(msg.id)
            if (msg.error) {
                pending.reject(new Error(`CDP ${pending.method} error (${msg.error.code ?? 'unknown'}): ${msg.error.message ?? 'unknown error'}`))
            } else {
                pending.resolve(msg.result ?? {})
            }
            return
        }

        if (typeof msg.method === 'string') {
            const params = msg.params ?? {}
            const listeners = this.eventListeners.get(msg.method)
            if (listeners) {
                for (const listener of listeners) {
                    try { listener(params) } catch { /* isolate listener error */ }
                }
            }
            for (const listener of this.anyEventListeners) {
                try { listener({ method: msg.method, params }) } catch { /* isolate listener error */ }
            }
        }
    }

    private rejectAllPending(error: Error): void {
        for (const [id, entry] of this.pending) {
            clearTimeout(entry.timer)
            entry.reject(error)
            this.pending.delete(id)
        }
    }
}
