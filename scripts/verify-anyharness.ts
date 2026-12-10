import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { PROTOCOL_VERSION } from '../shared/src/index'

const root = resolve(import.meta.dir, '..')
const names = ['hub-auth-and-security', 'hub-sse-and-sessions', 'desktop-workbench-ui', 'android-protocol-conformance'] as const
type Scenario = typeof names[number]
type Runtime = { env: NodeJS.ProcessEnv; scratch: string }
type Hub = { base: string; token: string; runtime: Runtime }
type EventFrame = { id?: string; data: { type: string; sessionId?: string; data?: { status?: string; resume?: string } } }

async function freePort(): Promise<number> {
    const server = createServer()
    await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
    const address = server.address()
    assert(address && typeof address !== 'string')
    await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()))
    return address.port
}

async function poll<T>(label: string, attempt: () => Promise<T | undefined>): Promise<T> {
    let failure: unknown
    const deadline = Date.now() + 20_000
    do {
        try {
            const value = await attempt()
            if (value !== undefined) return value
        } catch (error) {
            failure = error
        }
        await Bun.sleep(200)
    } while (Date.now() < deadline)
    throw new Error(`${label} timed out`, { cause: failure })
}

function headers(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
}

async function request(base: string, path: string, init: RequestInit = {}): Promise<Response> {
    return await fetch(`${base}${path}`, { signal: AbortSignal.timeout(5000), ...init })
}

async function authenticate(hub: Hub, namespace: string): Promise<string> {
    const response = await request(hub.base, '/api/auth', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accessToken: `${hub.token}:${namespace}` })
    })
    assert.equal(response.status, 200, 'valid CLI token should exchange for JWT')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const { token } = await response.json() as { token: string }
    assert(token?.split('.').length === 3, 'missing JWT')
    return token
}

async function createSession(hub: Hub): Promise<string> {
    const response = await request(hub.base, '/cli/sessions', {
        method: 'POST', headers: headers(`${hub.token}:smoke`),
        body: JSON.stringify({ tag: randomUUID(), metadata: { path: hub.runtime.scratch, host: 'verify-anyharness', flavor: 'codex' } })
    })
    assert.equal(response.status, 200, 'CLI session creation')
    const { session } = await response.json() as { session: { id: string } }
    assert(session?.id, 'missing created session ID')
    return session.id
}

async function checkAuth(hub: Hub): Promise<string> {
    const rejected = await request(hub.base, '/api/auth', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accessToken: 'invalid-smoke-token' })
    })
    assert.equal(rejected.status, 401)
    assert.equal((await request(hub.base, '/api/sessions')).status, 401)
    const id = await createSession(hub)
    const own = await authenticate(hub, 'smoke')
    const other = await authenticate(hub, 'other')
    assert.equal((await request(hub.base, `/api/sessions/${id}`, { headers: headers(own) })).status, 200)
    assert.equal((await request(hub.base, `/api/sessions/${id}`, { headers: headers(other) })).status, 403)
    assert.equal((await request(hub.base, `/api/events?sessionId=${id}`, { headers: headers(other) })).status, 403)
    return '真实 HTTP 校验无凭据 401、JWT 交换、会话同命名空间 200、跨命名空间 REST/SSE 403'
}

async function openEvents(hub: Hub, token: string, after?: string) {
    const abort = new AbortController()
    const response = await request(hub.base, '/api/events?all=1&visibility=visible', {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12_000)]),
        headers: { ...headers(token), accept: 'text/event-stream', ...(after ? { 'last-event-id': after } : {}) }
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
    assert(response.body)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    return {
        async next(): Promise<EventFrame> {
            for (;;) {
                const end = buffer.indexOf('\n\n')
                if (end >= 0) {
                    const frame = buffer.slice(0, end)
                    buffer = buffer.slice(end + 2)
                    const data = frame.match(/^data: ?(.+)$/m)?.[1]
                    if (data) return { id: frame.match(/^id: ?(.+)$/m)?.[1], data: JSON.parse(data) }
                } else {
                    const chunk = await reader.read()
                    assert(!chunk.done, 'unexpected SSE close')
                    buffer += chunk.value.replaceAll('\r\n', '\n')
                }
            }
        },
        close: () => abort.abort(),
    }
}

async function checkSse(hub: Hub): Promise<string> {
    const jwt = await authenticate(hub, 'smoke')
    const stream = await openEvents(hub, jwt)
    let cursor: string
    try {
        const handshake = await stream.next()
        assert.equal(handshake.data.type, 'connection-changed')
        assert.equal(handshake.data.data?.status, 'connected')
        const id = await createSession(hub)
        const live = await stream.next()
        assert.equal(live.data.type, 'session-added')
        assert.equal(live.data.sessionId, id)
        assert(live.id, 'SSE event lacks a resume cursor')
        cursor = live.id
    } finally {
        stream.close()
    }
    const missed = await createSession(hub)
    const resumed = await openEvents(hub, jwt, cursor)
    try {
        const handshake = await resumed.next()
        assert.equal(handshake.data.type, 'connection-changed')
        assert.equal(handshake.data.data?.resume, 'ok')
        const replay = await resumed.next()
        assert.equal(replay.data.type, 'session-added')
        assert.equal(replay.data.sessionId, missed)
        assert(replay.id && replay.id !== cursor)
        assert.equal((await request(hub.base, `/api/sessions/${missed}`, { headers: headers(jwt) })).status, 200)
    } finally {
        resumed.close()
    }
    return '真实 CLI 创建会话，SSE 首帧握手、实时事件、Last-Event-ID 补发和 REST 会话读取通过'
}

function launch(command: string, args: string[], runtime: Runtime, cwd = root, stdio: 'ignore' | 'inherit' = 'ignore') {
    const child = spawn(command, args, { cwd, env: runtime.env, windowsHide: true, stdio: ['ignore', stdio, stdio] })
    const closed = new Promise<number | null>((done, fail) => {
        child.once('error', fail)
        child.once('close', done)
    })
    void closed.catch(() => {})
    return { child, closed }
}

function pidAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
        throw error
    }
}

function descendants(pid: number): number[] {
    if (process.platform !== 'win32') return []
    const rows = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "{0},{1}" -f $_.ProcessId,$_.ParentProcessId }'], {
        encoding: 'utf8', windowsHide: true, timeout: 10_000
    }).trim().split(/\r?\n/).filter(line => /^\d+,\d+$/.test(line)).map(line => line.split(',').map(Number))
    const owned = new Set([pid])
    for (const parent of owned) for (const [id, ppid] of rows) if (ppid === parent) owned.add(id!)
    return [...owned].filter(id => id !== pid)
}

async function stop({ child, closed }: { child: ChildProcess; closed: Promise<number | null> }, tree = false): Promise<void> {
    const pid = child.pid
    if (!pid) return
    const owned = [pid, ...(tree ? descendants(pid) : [])]
    if (pidAlive(pid)) {
        if (tree && process.platform === 'win32') {
            execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 })
        } else child.kill()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        await Promise.race([closed, new Promise<never>((_, fail) => {
            timer = setTimeout(() => fail(new Error(`PID ${pid} did not close`)), 10_000)
        })])
    } finally {
        clearTimeout(timer)
    }
    await poll(`PID ${pid} process tree cleanup`, async () => owned.some(pidAlive) ? undefined : true)
}

async function evaluate<T>(wsUrl: string, expression: string): Promise<T> {
    return await new Promise<T>((done, fail) => {
        const ws = new WebSocket(wsUrl)
        const timer = setTimeout(() => finish(new Error('Electron CDP evaluation timed out')), 5000)
        function finish(error: Error | null, value?: T) {
            clearTimeout(timer)
            ws.close()
            if (error) fail(error)
            else done(value as T)
        }
        ws.addEventListener('error', () => finish(new Error('Electron CDP WebSocket failed')), { once: true })
        ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })), { once: true })
        ws.addEventListener('message', event => {
            const reply = JSON.parse(String(event.data))
            if (reply.id !== 1) return
            if (reply.error || reply.result?.exceptionDetails) finish(new Error('Electron CDP expression failed'))
            else finish(null, reply.result?.result?.value)
        })
    })
}

async function checkDesktop(runtime: Runtime): Promise<string> {
    const desktop = join(root, 'desktop')
    const localRequire = createRequire(join(desktop, 'package.json'))
    const electron = localRequire('electron') as string
    const executable = join(runtime.scratch, 'electron', process.platform === 'win32' ? 'electron.exe' : 'electron')
    cpSync(dirname(electron), dirname(executable), { recursive: true })
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    const app = launch(executable, [desktop, '--hidden', `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], runtime)
    try {
        const page = await poll('Electron workbench CDP target', async () => {
            const response = await request(base, '/json/list')
            assert(response.ok)
            const pages = await response.json() as { url: string; webSocketDebuggerUrl: string }[]
            return pages.find(item => item.url === 'anyharness://workbench/index.html')
        })
        await poll('Desktop workbench navigation', async () => {
            const success = await evaluate<boolean>(page.webSocketDebuggerUrl, `(() => {
                const link = document.querySelector('.nav-item[data-page="workspaces"]');
                if (!link || document.querySelectorAll('.nav-item[data-page]').length !== 4) return false;
                link.click();
                return link.classList.contains('active') && document.querySelector('#page-workspaces')?.classList.contains('active');
            })()`)
            return success ? true : undefined
        })
    } finally {
        await stop(app, true)
    }
    return '隔离 Electron 加载 workbench，CDP 读到四个导航项并点击工作目录验证页面切换，进程树已退出'
}

async function checkAndroid(runtime: Runtime): Promise<string> {
    const cwd = join(root, 'android')
    const gradle = ['--no-daemon', '--no-configuration-cache', ':core:protocol:test', ':core:data:test', ':app:testDebugUnitTest']
    const windows = process.platform === 'win32'
    const build = launch(windows ? (process.env.ComSpec ?? 'cmd.exe') : join(cwd, 'gradlew'),
        windows ? ['/d', '/c', '.\\gradlew.bat', ...gradle] : gradle, runtime, cwd, 'inherit')
    try {
        assert.equal(await build.closed, 0, 'Android protocol, data, and app Gradle tasks')
    } finally {
        await stop(build)
    }
    return 'Android :core:protocol:test、:core:data:test、:app:testDebugUnitTest 退出 0'
}

async function main(args: string[]): Promise<void> {
    const single = args[0] === '--only' ? names.find(name => name === args[1]) : undefined
    assert(args.length === 0 || (args.length === 2 && single), `Usage: bun run verify:anyharness [--only ${names.join('|')}]`)
    const selected = single ? [single] : names
    const scratch = mkdtempSync(join(tmpdir(), 'verify-anyharness-'))
    const runtime: Runtime = {
        scratch,
        env: { ...process.env, HAPI_HOME: join(scratch, 'hub'), DB_PATH: join(scratch, 'hub/hapi.db'), ANYHARNESS_DESKTOP_HOME: join(scratch, 'desktop') }
    }
    let failures = 0
    async function check(name: Scenario, action: () => Promise<string>) {
        if (!selected.includes(name)) return
        try { console.log(`[PASS] ${name} ${await action()}`) }
        catch (error) { failures++; console.error(`[FAIL] ${name}`, error) }
    }

    try {
        if (selected.includes('hub-auth-and-security') || selected.includes('hub-sse-and-sessions')) {
            const token = randomBytes(32).toString('hex')
            const port = await freePort()
            const base = `http://127.0.0.1:${port}`
            const server = launch(process.execPath, ['run', 'hub/src/index.ts', '--no-relay'], {
                scratch, env: { ...runtime.env, HAPI_LISTEN_HOST: '127.0.0.1', HAPI_LISTEN_PORT: String(port), CLI_API_TOKEN: token }
            })
            try {
                await poll('isolated Hub health', async () => {
                    if (server.child.exitCode !== null) throw new Error(`Hub exited ${server.child.exitCode}`)
                    const health = await request(base, '/health')
                    if (!health.ok) return undefined
                    assert.equal((await health.json() as { protocolVersion: number }).protocolVersion, PROTOCOL_VERSION)
                    return true
                })
                const hub = { base, token, runtime }
                await check('hub-auth-and-security', () => checkAuth(hub))
                await check('hub-sse-and-sessions', () => checkSse(hub))
            } finally {
                await stop(server)
            }
        }
        await check('desktop-workbench-ui', () => checkDesktop(runtime))
        await check('android-protocol-conformance', () => checkAndroid(runtime))
    } finally {
        assert.equal(dirname(scratch), resolve(tmpdir()))
        rmSync(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
        assert(!existsSync(scratch), 'smoke data remains')
        console.log('[PASS] cleanup 临时目录已删除')
    }
    if (failures) process.exitCode = 1
}

if (import.meta.main) await main(process.argv.slice(2))
