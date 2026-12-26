import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { readWindowsProcessTable, windowsGenerationMayBeAlive, type WindowsProcessTable } from '../cli/src/utils/windowsProcessStop'
import { formatAndroidTestResults, readAndroidTestResults } from './android-test-results'
import { PROTOCOL_VERSION, type AgentActivityResponse, type AgentState, type UpdateStateAck } from '../shared/src/index'
import type { SessionSummary } from '../shared/src/sessionSummary'
import { RPC_METHODS } from '../shared/src/rpcMethods'
import rename from '../shared/fixtures/git/rename.json'
import cleanup from '../shared/fixtures/sessions/cleanup.json'

const root = resolve(import.meta.dir, '..')
const names = ['hub-auth-and-security', 'hub-sse-and-sessions', 'desktop-workbench-ui', 'android-protocol-conformance'] as const
type Scenario = typeof names[number]
type Runtime = { env: NodeJS.ProcessEnv; scratch: string }
type Hub = { base: string; token: string; runtime: Runtime }
type CreatedSession = { id: string; agentStateVersion: number }
type EventFrame = { id?: string; data: { type: string; sessionId?: string; data?: { status?: string; resume?: string } } }

async function freePort(): Promise<number> {
    const server = createServer()
    await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
    const address = server.address()
    assert(address && typeof address !== 'string')
    await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()))
    return address.port
}

async function poll<T>(label: string, attempt: () => Promise<T | undefined>, timeoutMs = 20_000, checkRunning?: () => void): Promise<T> {
    let failure: unknown
    const deadline = Date.now() + timeoutMs
    do {
        checkRunning?.()
        try {
            const value = await attempt()
            if (value !== undefined) return value
            failure = undefined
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

async function createSession(hub: Hub): Promise<CreatedSession> {
    const response = await request(hub.base, '/cli/sessions', {
        method: 'POST', headers: headers(`${hub.token}:smoke`),
        body: JSON.stringify({ tag: randomUUID(), metadata: { path: hub.runtime.scratch, host: 'verify-anyharness', flavor: 'codex' } })
    })
    assert.equal(response.status, 200, 'CLI session creation')
    const { session } = await response.json() as { session: CreatedSession }
    assert(session?.id, 'missing created session ID')
    return session
}

async function activity(hub: Hub, token: string, query = ''): Promise<AgentActivityResponse> {
    const response = await request(hub.base, `/api/activity${query}`, { headers: headers(token) })
    assert.equal(response.status, 200, 'activity HTTP status')
    assert.equal(response.headers.get('cache-control'), 'no-store', 'activity must not be cached')
    return await response.json() as AgentActivityResponse
}

async function checkActivity(hub: Hub, session: CreatedSession, own: string, other: string): Promise<void> {
    const { id: sid, agentStateVersion: expectedVersion } = session
    async function sessionSettings() {
        const response = await request(hub.base, '/api/sessions', { headers: headers(own) })
        assert.equal(response.status, 200)
        const { sessions } = await response.json() as { sessions: SessionSummary[] }
        const row = sessions.find(item => item.id === sid)
        assert(row, 'active CLI session missing from workspace')
        return [row.model, row.modelReasoningEffort, row.serviceTier]
    }
    const { io } = createRequire(join(root, 'cli/package.json'))('socket.io-client')
    const socket = io(`${hub.base}/cli`, {
        auth: { token: `${hub.token}:smoke`, clientType: 'session-scoped', sessionId: sid, protocolVersion: PROTOCOL_VERSION },
        transports: ['websocket'], reconnection: false, timeout: 5000
    })
    try {
        await new Promise<void>((done, fail) => {
            socket.once('connect', done)
            socket.once('connect_error', fail)
        })
        const method = `${sid}:${RPC_METHODS.GitDiffFile}`
        const fileRequests: { method: string; params: string }[] = []
        socket.on('rpc-request', (rpc: { method: string; params: string }, reply: (data: string) => void) => {
            fileRequests.push(rpc)
            reply(JSON.stringify(rename.response))
        })
        socket.emit('rpc-register', { method })
        socket.emit('session-alive', {
            sid, time: Date.now(), thinking: true, model: 'review-codex-demo', modelReasoningEffort: 'high', serviceTier: 'fast'
        })
        const running = await poll('open CLI activity turn', async () => {
            const result = await activity(hub, own)
            return result.sessions.some(row => row.id === sid) ? result : undefined
        })
        assert.equal(running.until - running.since, 86_400_000, 'default activity window')
        assert.equal(running.until, running.generatedAt)
        const [row] = running.sessions
        assert.equal(row.id, sid)
        assert.equal(row.flavor, 'codex')
        assert.equal(row.path, hub.runtime.scratch)
        assert.deepEqual(await sessionSettings(), ['review-codex-demo', 'high', 'fast'], 'recorded runtime settings')
        const start = row.turns[0]?.start
        assert(start >= running.since && start < running.until, 'turn start must fall in the current window')
        assert.deepEqual(row.turns, [{ start, end: null, endReason: null, startedBy: 'agent' }])

        const tool = 'request_user_input'
        const agentState: AgentState = {
            completedRequests: { question: { tool, arguments: {}, createdAt: start, completedAt: running.until, status: 'resolved' } }
        }
        const ack: UpdateStateAck = await socket.timeout(5000).emitWithAck('update-state', { sid, expectedVersion, agentState })
        assert.equal(ack.result, 'success', 'CLI test question completion')
        socket.emit('session-alive', { sid, time: Date.now(), thinking: false, serviceTier: null })
        // The heartbeat has no ACK. A subsequent ping waits for it to be processed on this socket.
        await socket.timeout(5000).emitWithAck('ping')
        assert.deepEqual(await sessionSettings(), ['review-codex-demo', 'high', null], 'explicit tier clear must preserve unrelated settings')
        const { path, originalPath, staged } = rename.request
        const queryParams = new URLSearchParams({ path, originalPath, staged: String(staged) })
        const target = `/api/sessions/${sid}/git-diff-file?${queryParams}`
        assert.equal((await request(hub.base, target, { headers: headers(other) })).status, 403)
        assert.equal(fileRequests.length, 0)
        const diff = await request(hub.base, target, { headers: headers(own) })
        assert.equal(diff.status, 200)
        assert.deepEqual(await diff.json(), rename.response)
        assert.equal(fileRequests.length, 1)
        assert.equal(fileRequests[0].method, method)
        assert.deepEqual(JSON.parse(fileRequests[0].params), {
            cwd: hub.runtime.scratch, filePath: path, originalPath, staged
        })
        const until = Date.now() + 1
        const query = `?since=${start}&until=${until}`
        const closed = await activity(hub, own, query)
        assert.equal(closed.since, start)
        assert.equal(closed.until, until)
        assert.deepEqual(closed.sessions.map(item => item.id), [sid])
        const [finished] = closed.sessions
        const end = finished.turns[0]?.end
        assert(end != null && end >= running.until && end < until, 'idle heartbeat must close the CLI turn')
        assert.deepEqual(finished.turns, [{ start, end, endReason: 'idle', startedBy: 'agent' }])
        assert.deepEqual(finished.waits, [{ start, end: running.until, kind: 'input', tool }])
        assert.deepEqual((await activity(hub, other, query)).sessions, [], 'activity crossed namespaces')
        assert.deepEqual((await activity(hub, own, `?since=${end}&until=${until}`)).sessions, [], 'ended turn repeated at its boundary')
    } finally {
        socket.disconnect()
    }
}

async function checkReviewedCleanup(hub: Hub, own: string, other: string): Promise<void> {
    const { id } = await createSession(hub)
    const base = `/api/sessions/${id}`
    const review = async () => {
        const response = await request(hub.base, '/api/sessions', { headers: headers(own) })
        assert.equal(response.status, 200)
        const { sessions } = await response.json() as { sessions: SessionSummary[] }
        const row = sessions.find(candidate => candidate.id === id)
        assert(row && !row.active && !row.thinking, 'missing reviewable session')
        return row
    }
    const clean = (row: SessionSummary, token = own) => request(hub.base, base + '/cleanup', {
        method: 'POST', headers: headers(token),
        body: JSON.stringify({
            createdAt: row.createdAt, updatedAt: row.updatedAt, metadataVersion: row.metadataVersion,
            agentStateVersion: row.agentStateVersion, contentRevision: row.contentRevision
        })
    })
    const pin = async (mode: 'global' | 'none') => {
        const response = await request(hub.base, base + '/pin', {
            method: 'PUT', headers: headers(own), body: JSON.stringify({ mode })
        })
        assert.equal(response.status, 200)
    }
    const reviewed = await review()
    assert.equal((await clean(reviewed, other)).status, 403, 'another account cannot clean a reviewed session')
    assert.equal((await clean({ ...reviewed, metadataVersion: reviewed.metadataVersion + 1 })).status, 409)
    await pin('global')
    assert.equal((await clean(reviewed)).status, 409, 'a pin added after confirmation must stop cleanup')
    assert((await review()).globalPinned, 'conflict removed a protected session')
    await pin('none')
    const accepted = await clean(await review())
    assert.equal(accepted.status, 200)
    assert.deepEqual(await accepted.json(), cleanup.response)
    assert.equal((await request(hub.base, base, { headers: headers(own) })).status, 404)
}

async function checkAuth(hub: Hub): Promise<string> {
    const rejected = await request(hub.base, '/api/auth', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accessToken: 'invalid-smoke-token' })
    })
    assert.equal(rejected.status, 401)
    assert.equal((await request(hub.base, '/api/sessions')).status, 401)
    assert.equal((await request(hub.base, '/api/activity')).status, 401)
    const session = await createSession(hub)
    const { id } = session
    const own = await authenticate(hub, 'smoke')
    const other = await authenticate(hub, 'other')
    assert.equal((await request(hub.base, `/api/sessions/${id}`, { headers: headers(own) })).status, 200)
    assert.equal((await request(hub.base, `/api/sessions/${id}`, { headers: headers(other) })).status, 403)
    assert.equal((await request(hub.base, `/api/events?sessionId=${id}`, { headers: headers(other) })).status, 403)
    await checkActivity(hub, session, own, other)
    await checkReviewedCleanup(hub, own, other)
    return '隔离 HTTP 核对 401、JWT 交换、跨账号 REST/SSE 403、确认后置顶与条件清理。模拟 CLI 核对轮次、等待、配置变更和 Git 改名'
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
        const { id } = await createSession(hub)
        const live = await stream.next()
        assert.equal(live.data.type, 'session-added')
        assert.equal(live.data.sessionId, id)
        assert(live.id, 'SSE event lacks a resume cursor')
        cursor = live.id
    } finally {
        stream.close()
    }
    const { id: missed } = await createSession(hub)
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
    return '脚本通过隔离 Hub 的 CLI 接口创建会话，核对 SSE 首帧握手、实时事件、Last-Event-ID 补发和 REST 会话读取'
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

type ChildState = Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'killed'>

function running(child: ChildState): boolean {
    return child.exitCode === null && child.signalCode === null && !child.killed
}

export function ownedWindowsDescendants(
    child: ChildState, parentPid: number, launchMarker: string | null, table: WindowsProcessTable | null
): Map<number, string> | null {
    const pid = child.pid
    if (!pid || pid === parentPid || !running(child) || !launchMarker || !table) return null
    const root = table.get(pid)
    if (root?.parentPid !== parentPid || root.marker !== launchMarker) return null
    const owned = new Map([[pid, launchMarker]])
    for (const [parent, created] of owned) {
        for (const [id, row] of table) {
            if (row.parentPid !== parent) continue
            // A child predating its apparent parent points to a recycled parent PID.
            if (id === parentPid || owned.has(id) || !row.marker || row.marker < created) return null
            owned.set(id, row.marker)
        }
    }
    owned.delete(pid)
    return owned
}

export function remainingWindowsDescendants(owned: ReadonlyMap<number, string>, table: WindowsProcessTable | null) {
    return new Map([...owned].filter(([pid, marker]) => windowsGenerationMayBeAlive(table, pid, marker)))
}

async function stop({ child, closed }: ReturnType<typeof launch>, windowsLaunchMarker?: Promise<string | null>, desktopScratch?: string): Promise<void> {
    const pid = child.pid
    let pending = new Map<number, string>()
    if (windowsLaunchMarker && pid) {
        const marker = await windowsLaunchMarker
        const table = await poll('Electron process tree snapshot', async () => await readWindowsProcessTable(15_000) ?? undefined)
        const descendants = ownedWindowsDescendants(child, process.pid, marker, table)
        assert(descendants, `PID ${pid} process tree ownership unconfirmed`)
        pending = descendants
    }
    if (desktopScratch && running(child)) {
        writeFileSync(join(desktopScratch, 'quit'), '')
        let grace: ReturnType<typeof setTimeout> | undefined
        try {
            await Promise.race([closed, new Promise<void>(done => {
                grace = setTimeout(done, windowsLaunchMarker ? 90_000 : 15_000)
            })])
        } finally {
            clearTimeout(grace)
        }
    }
    if (pid && running(child)) {
        if (windowsLaunchMarker) {
            const marker = await windowsLaunchMarker
            const table = await readWindowsProcessTable(15_000)
            if (running(child)) {
                const descendants = ownedWindowsDescendants(child, process.pid, marker, table)
                assert(descendants, `PID ${pid} process tree ownership changed before forced shutdown`)
                for (const [id, created] of descendants) pending.set(id, created)
                try {
                    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 })
                } catch (error) {
                    // A graceful quit can finish while taskkill opens the process.
                    const after = await readWindowsProcessTable(15_000, [pid])
                    if (windowsGenerationMayBeAlive(after, pid, marker ?? undefined)) throw error
                }
            }
        } else child.kill()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        await Promise.race([closed, new Promise<never>((_, fail) => {
            // The Windows process tree may still be releasing Electron's files
            // after taskkill has returned. Keep the generation checks below.
            timer = setTimeout(() => fail(new Error(`PID ${pid} did not close`)), windowsLaunchMarker ? 120_000 : 10_000)
        })])
    } finally {
        clearTimeout(timer)
    }
    const deadline = performance.now() + 45_000
    let unverified = false
    while (pending.size) {
        const remaining = deadline - performance.now()
        if (remaining <= 0) {
            const reason = unverified ? 'snapshot unavailable' : 'processes still present'
            throw new Error(`PID ${pid} cleanup timed out (${reason}): ${[...pending.keys()].join(', ')}`)
        }
        const table = await readWindowsProcessTable(Math.min(15_000, remaining), [...pending.keys()])
        unverified = !table
        pending = remainingWindowsDescendants(pending, table)
        if (pending.size) await Bun.sleep(200)
    }
}

type Viewport = { width: number; height: number }

async function evaluate<T>(wsUrl: string, expression: string, screen?: Viewport): Promise<T> {
    return await new Promise<T>((done, fail) => {
        const ws = new WebSocket(wsUrl)
        let activeId = 0
        let waitingFor = 'WebSocket connection'
        let settled = false
        let value: T
        let evaluationError: Error | null = null
        const timer = setTimeout(() => finish(new Error(`Electron CDP timed out waiting for ${waitingFor}`)), 15_000)
        function finish(error: Error | null, value?: T) {
            if (settled) return
            settled = true
            clearTimeout(timer)
            ws.close()
            if (error) fail(error)
            else done(value as T)
        }
        ws.addEventListener('error', () => finish(new Error('Electron CDP WebSocket failed')), { once: true })
        ws.addEventListener('close', () => finish(new Error(`Electron CDP closed before ${waitingFor}`)), { once: true })
        function send(id: number, command: string, params: object) {
            activeId = id
            waitingFor = command
            ws.send(JSON.stringify({ id, method: command, params }))
        }
        function run() {
            send(2, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
        }
        ws.addEventListener('open', () => {
            if (settled) return
            if (screen) send(1, 'Emulation.setDeviceMetricsOverride', { ...screen, deviceScaleFactor: 1, mobile: false })
            else run()
        }, { once: true })
        ws.addEventListener('message', event => {
            const reply = JSON.parse(String(event.data))
            if (settled || reply.id !== activeId) return
            if (reply.error) return finish(new Error(`Electron CDP command failed: ${waitingFor}`))
            if (activeId === 1) return run()
            if (activeId === 3) return finish(evaluationError, value)
            const error = reply.result?.exceptionDetails
            if (error) evaluationError = new Error(`Electron CDP expression failed at ${error.lineNumber + 1}:${error.columnNumber + 1}`)
            value = reply.result?.result?.value
            if (screen) send(3, 'Emulation.clearDeviceMetricsOverride', {})
            else finish(evaluationError, value)
        })
    })
}

export function desktopReviewFixture(): unknown {
    const localRequire = createRequire(import.meta.url)
    const { response } = localRequire('../shared/fixtures/activity/turns-and-waits.json') as { response: AgentActivityResponse }
    const { summarizeActivity } = localRequire('../desktop/src/services/activity-review.cjs')
    return summarizeActivity(response, { since: response.since, until: response.until })
}

function workbenchCapture(scratch: string) {
    let sequence = 0
    return async () => {
        const stem = join(scratch, `frame-${++sequence}`)
        writeFileSync(stem + '.request', '')
        const ready = await poll('Electron frame', async () => {
            if (existsSync(stem + '.error')) return false
            return existsSync(stem + '.png') ? true : undefined
        })
        assert(ready, 'Electron capture failed')
        const image = Buffer.from(await Bun.file(stem + '.png').arrayBuffer())
        assert(image.readUInt32BE(16) >= 900 && image.readUInt32BE(20) >= 580, 'Screenshot still uses a compact test viewport')
        return image
    }
}

async function checkDesktopReview(wsUrl: string, capture: ReturnType<typeof workbenchCapture>, output?: string): Promise<void> {
    // A first host snapshot arriving mid-request invalidates the open report.
    await poll('desktop review host snapshot', async () =>
        await evaluate<boolean>(wsUrl, `import('./store.js').then(({ state }) => !!state.snapshot)`) || undefined)
    // The development shell has no backend. Exercise the normal IPC first, then
    // supply the same projected fixture that the renderer receives when online.
    for (const [selector, range] of [
        ['#ws-view [data-view="review"]', '24h'],
        ['[data-review-range="7d"]', '7d'],
        ['#review-refresh', '7d']
    ]) {
        const loading = await evaluate<boolean>(wsUrl, `(() => {
            document.querySelector('${selector}').click()
            return document.querySelector('#review-refresh').disabled
        })()`)
        assert(loading, `review request did not start for ${selector}`)
        await poll(`offline desktop review ${range}`, async () => await evaluate<boolean>(wsUrl, `(() => {
            return !document.querySelector('#ws-review').hidden && document.querySelector('#ws-current').hidden
                && !!document.querySelector('[data-review-range="${range}"][aria-pressed="true"]')
                && !document.querySelector('#review-refresh').disabled
                && document.querySelector('#review-results').textContent.includes('服务已停止')
        })()`) || undefined)
    }
    const checked = await evaluate<string>(wsUrl, `(async () => {
        const { refreshSessions } = await import('./store.js')
        const { requestReview } = await import('./pages/activity.js')
        const { checkReviewKeys } = await import('./activity.test.viewport.js')
        const { renderWorkspacesPage } = await import('./pages/workspaces.js')
        const report = ${JSON.stringify(desktopReviewFixture())}
        const { id, title, path, flavor } = report.sessions[0]
        await refreshSessions(Promise.resolve({ items: [
            { id, title, path, flavor, updatedAt: report.until, active: true, thinking: true, pendingCount: 0 }
        ] }))
        if (!await requestReview('7d', async () => report)) return 'review superseded'
        renderWorkspacesPage()
        const ids = () => Array.from(document.querySelectorAll('[data-review-row]'), node => node.dataset.reviewRow).join(',')
        const metrics = () => Array.from(document.querySelectorAll('.review-summary .metric-val'), node => node.textContent).join(',')
        const search = document.querySelector('#review-search')
        const type = text => { search.value = text; search.dispatchEvent(new Event('input')) }
        if (ids() !== 'session-1,session-2' || metrics() !== '6 秒,4 秒,3 轮') return 'week totals and recency'
        if (document.querySelector('[data-review-directory="session-2"]')) return 'unverified directory cannot be focused'
        const review = document.querySelector('#review-results')
        if (review.innerText.includes('D:/demo') || review.innerText.includes('窗口 session-')) return 'review exposes technical details'
        document.querySelector('[data-review-path="session-1"]').click()
        if (!document.querySelector('#review-path')?.innerText.includes('D:/demo')) return 'review path not available on request'
        document.querySelector('[data-review-path="session-1"]').click()
        if (review.innerText.includes('D:/demo')) return 'review path not closed'
        document.querySelector('[data-review-directory="session-1"]').click()
        if (ids() !== 'session-1' || metrics() !== '4 秒,4 秒,2 轮' ||
            !document.querySelector('#review-directory')?.textContent.includes('demo') ||
            document.querySelector('#review-directory')?.textContent.includes('D:/demo')) return 'directory scope and totals'
        type('无匹配窗口')
        if (ids() || metrics()) return 'directory focus and local search'
        type('')
        if (ids() !== 'session-1') return 'clearing search retains directory'
        document.querySelector('#review-directory-clear').click()
        if (ids() !== 'session-1,session-2') return 'clearing directory restores windows'
        const sort = document.querySelector('#review-sort')
        const wait = document.querySelector('#review-waiting')
        if (sort.value !== 'recent' || wait.checked) return 'default review filters'
        sort.value = 'wait'
        sort.dispatchEvent(new Event('change', { bubbles: true }))
        wait.click()
        if (ids() !== 'session-1' || metrics() !== '4 秒,4 秒,2 轮') return 'waiting window and totals'
        const handoff = document.querySelector('#review-handoff')
        const text = document.querySelector('#handoff-text')
        const titles = document.querySelector('#handoff-titles')
        const modal = document.querySelector('#handoff-modal')
        handoff.click()
        if (modal.classList.contains('hidden') || titles.checked || text.value.includes(title) ||
            text.value.includes(path) || text.value.includes(id) || !text.value.includes('窗口 1') ||
            text.value.includes('窗口 2') || !text.value.includes('执行 4 秒') ||
            document.querySelector('#handoff-copy').disabled) return 'private filtered handoff preview'
        titles.click()
        if (!text.value.includes(title) || text.value.includes(path)) return 'optional handoff titles'
        document.querySelector('#handoff-cancel').click()
        if (!modal.classList.contains('hidden') || text.value || document.activeElement !== handoff) {
            return 'close handoff and restore focus'
        }
        type('无匹配窗口')
        if (ids() || metrics() || !wait.checked || sort.value !== 'wait') return 'waiting and text filter'
        type('')
        wait.click()
        sort.value = 'recent'
        sort.dispatchEvent(new Event('change', { bubbles: true }))
        if (ids() !== 'session-1,session-2') return 'restore review scope'
        if (!document.querySelector('[data-review-row="session-2"] .review-unavailable') ||
            document.querySelector('[data-review-task="session-2"]')) return 'missing task must remain read-only'
        type('D:/DEMO')
        if (ids() !== 'session-1' || metrics() !== '4 秒,4 秒,2 轮') return 'filtered path and totals'
        type('无匹配窗口')
        if (ids() || metrics() || !document.querySelector('#review-results .empty-block')) return 'empty review search'
        type('')
        document.querySelector('[data-review-turns="session-1"]').click()
        if (!document.querySelector('[data-review-turns="session-1"][aria-expanded="true"]') ||
            document.querySelectorAll('#review-turns tbody tr').length !== 2) return 'expanded review turns'
        if (Array.from(document.querySelectorAll('#review-turns .review-wait-kind'), el => el.textContent).join(',') !== '审批,审批,回答') {
            return 'waiting categories must follow the actual turn intervals'
        }
        document.querySelector('.canvas').scrollTop = 0
        return checkReviewKeys()
    })()`)
    assert.equal(checked, '', 'Electron activity review failed: ' + checked)
    if (output) {
        await evaluate(wsUrl, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
        const png = await capture()
        assert(await evaluate<boolean>(wsUrl, `!!document.querySelector('[data-review-task="session-1"]')
            && document.querySelector('#review-results [data-review-row]')?.getBoundingClientRect().height > 0
            && document.querySelectorAll('#review-turns tbody tr').length === 2`), 'review capture lost its task or turns')
        writeFileSync(join(output, 'activity-review-dark.png'), png)
    }
    const returned = await evaluate<boolean>(wsUrl, `(() => {
        document.querySelector('[data-review-task="session-1"]').click()
        const detail = document.querySelector('[data-task-detail="session-1"][aria-expanded="true"]')
        return !!detail && document.activeElement === detail && document.querySelector('#ws-review').hidden
            && !document.querySelector('#ws-current').hidden && !document.querySelector('#review-results').childElementCount
            && !!document.querySelector('#task-details [data-task-technical="session-1"][aria-expanded="false"]')
            && !document.querySelector('#task-technical-info')
    })()`)
    assert(returned, 'review must focus the original task and clear the previous report')
}

async function checkQuickFind(wsUrl: string, capture: ReturnType<typeof workbenchCapture>, output?: string): Promise<void> {
    const issue = await evaluate<string>(wsUrl, `(async () => {
        const { state, refreshSessions } = await import('./store.js')
        const dialog = document.getElementById('quick-dialog')
        const input = document.getElementById('quick-query')
        const options = document.getElementById('quick-options')
        const opener = document.getElementById('quick-find')
        const current = () => document.getElementById(input.getAttribute('aria-activedescendant'))
        const key = (which, extra = {}) => document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: which, bubbles: true, cancelable: true, ...extra }))
        const type = value => {
            input.value = value
            input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        const layoutIssue = (await import('./quickFind.test.viewport.js')).checkQuickFindViewport()
        if (layoutIssue) return layoutIssue
        opener.focus()
        key('k', { ctrlKey: true, isComposing: true })
        if (dialog.open) return 'shortcut interrupted IME'
        key('k', { ctrlKey: true })
        if (!dialog.open || document.activeElement !== input || options.children.length !== 10) return 'launch'
        if (options.innerText.includes('D:/') || options.querySelector('[data-session-id]')) return 'internal task fields leaked'
        if (!options.innerText.includes('Antigravity') || !options.innerText.includes('DeepSeek Harness')) return 'product names'
        const scope = name => document.getElementById('quick-scope-' + name)
        const selectedScope = name => scope(name).getAttribute('aria-pressed') === 'true'
        key('2', { ctrlKey: true })
        if (options.childElementCount !== 4 || !selectedScope('windows') || document.activeElement !== input) return 'window scope'
        key('End')
        if (current() !== options.lastElementChild) return 'end of window results'
        key('Home')
        if (current() !== options.firstElementChild) return 'start of window results'
        type('AGY')
        if (options.childElementCount !== 1 || !current()?.innerText.includes('Antigravity')) return 'agent alias'
        scope('pages').click()
        if (!selectedScope('pages') || options.childElementCount || input.value !== 'AGY' || document.activeElement !== input) return 'page scope'
        type('')
        if (options.childElementCount !== 6) return 'page destinations'
        key('1', { ctrlKey: true })
        if (!selectedScope('all') || options.childElementCount !== 10) return 'mixed scope'
        type('找不到的窗口')
        key('Enter')
        if (options.childElementCount || !dialog.open) return 'empty selection'
        type('fast')
        if (options.childElementCount !== 1 || !current()?.innerText.includes('检查工作区变更')) return 'fast lookup'
        const original = state.sessions
        const replaceTask = original.map(row => row.id === 'ask' ? { ...row, path: 'D:/Other' } : row)
        await refreshSessions(Promise.resolve({ items: replaceTask }))
        key('Enter')
        if (current() || !dialog.open || !input.value) return 'replacement task selected on refresh'
        await refreshSessions(Promise.resolve({ items: original }))
        key('ArrowDown')
        key('Enter', { isComposing: true })
        if (!dialog.open) return 'committed a task while composing'
        key('Escape')
        if (dialog.open || input.value || options.childElementCount || document.activeElement !== opener) return 'dismissal or focus'
        state.lastFetched.workspaces = Date.now()
        opener.click()
        type('设置')
        key('Enter')
        if (state.page !== 'settings' || dialog.open) return 'navigate from dialog to settings'
        state.lastFetched.workspaces = Date.now()
        key('k', { ctrlKey: true })
        type('fast')
        key('Enter')
        const target = document.querySelector('[data-task-detail="ask"][aria-expanded="true"]')
        if (dialog.open || state.page !== 'workspaces' || !target || target !== document.activeElement ||
            document.querySelector('#task-technical-info')) return 'jump to task from a different page'
        target.click()
        opener.click()
        if (!current()?.innerText.includes('检查工作区变更')) return 'pending task should lead'
        key('ArrowDown')
        const selected = current()?.textContent
        await refreshSessions(Promise.resolve({ items: [...original].reverse() }))
        if (!selected || selected !== current()?.textContent) return 'selection lost on refresh'
        return ''
    })()`)
    assert.equal(issue, '', 'Quick find failed: ' + issue)
    if (output) writeFileSync(join(output, 'quick-find-dark.png'), await capture())
    const dismissed = await evaluate<boolean>(wsUrl, `(() => {
        document.getElementById('quick-close').click()
        document.querySelector('.canvas').scrollTop = 0
        return !document.getElementById('quick-dialog').open && !document.getElementById('quick-options').childElementCount
    })()`)
    assert(dismissed, 'Quick find should release its results')
}

async function checkConnectionDetails(wsUrl: string): Promise<void> {
    const issue = await evaluate<string>(wsUrl, `(async () => {
        const { state, refreshHostSessions } = await import('./store.js')
        const { renderConnectPage, refreshDeviceList } = await import('./pages/connect.js')
        const byId = id => document.getElementById(id)
        state.lastFetched.devices = Date.now()
        state.snapshot = { phase: 'stopped' }
        document.querySelector('.nav-item[data-page="connect"]').click()
        const details = byId('pairing-addresses')
        const lan = 'http://192.0.2.10:62546'
        const remote = 'https://demo.example.invalid'
        const ready = { phase: 'running', hostPid: 47008, port: 62546, lanUrl: lan, publicUrl: remote }
        const load = snapshot => refreshHostSessions(async () => snapshot, async () => ({ items: [] }))
        await load(ready)
        state.readiness = { hub: true, runner: true }
        if (!await refreshDeviceList(() => ({ items: [] }))) return 'connection fixture could not load devices'
        renderConnectPage()
        const page = byId('page-connect')
        const collapsed = () => !details.open && !byId('pairing-url-text').textContent &&
            byId('copy-url-btn').disabled && byId('copy-lan-btn').disabled
        if (details.hidden || !collapsed() || /62546|47008|example[.]invalid/.test(page.innerText)) return 'connection details shown without consent'
        const toggled = new Promise(resolve => details.addEventListener('toggle', resolve, { once: true }))
        details.querySelector('summary').click()
        await toggled
        if (!details.open || !page.innerText.includes(lan) || !page.innerText.includes(remote) ||
            byId('copy-url-btn').disabled || byId('copy-lan-btn').disabled) return 'opening details did not reveal both current endpoints'
        await load({ ...ready, publicUrl: 'https://changed.example.invalid' })
        renderConnectPage()
        if (!collapsed() || page.innerText.includes('example.invalid')) return 'changed address remained visible'
        state.pairing = { expiresAt: Date.now() + 60000, qrDataUrl: 'data:,' }
        renderConnectPage()
        if (!byId('qr-img').hasAttribute('src')) return 'fixture pairing not rendered'
        byId('quick-find').click()
        byId('quick-query').value = 'private-filter'
        await load(null)
        renderConnectPage()
        if (byId('quick-dialog').open || byId('quick-query').value) return 'quick find survived host change'
        if (!collapsed() || !details.hidden || byId('qr-img').hasAttribute('src') || state.pairing ||
            !byId('qr-refresh-btn').disabled || !byId('host-action').disabled ||
            byId('metric-hub-val').textContent !== '状态未知') return 'link or pairing still available after losing host state'
        return ''
    })()`)
    assert.equal(issue, '', 'Connection details check failed: ' + issue)
}

export function electronTestEnvironment({ scratch, env }: Runtime): NodeJS.ProcessEnv {
    const home = join(scratch, 'profile')
    const paths = {
        HOME: home, USERPROFILE: home,
        APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'),
        CODEX_HOME: join(home, '.codex'), DSH_HOME: join(home, '.dsh'),
        TEMP: join(scratch, 'tmp'), TMP: join(scratch, 'tmp'), TMPDIR: join(scratch, 'tmp')
    }
    for (const dir of new Set(Object.values(paths))) mkdirSync(dir, { recursive: true })
    const inherited = { ...env }
    for (const key of Object.keys(inherited)) {
        if (Object.hasOwn(paths, key.toUpperCase()) || /^(?:ELECTRON_|NODE_OPTIONS$|ANYHARNESS_PACKAGE_OUTPUT$)/i.test(key)) {
            delete inherited[key]
        }
    }
    return { ...inherited, ...paths }
}

export function launchElectron(executable: string, args: string[], runtime: Runtime) {
    const app = launch(executable, args, { scratch: runtime.scratch, env: electronTestEnvironment(runtime) })
    const pid = app.child.pid
    const marker = process.platform === 'win32' && pid
        ? poll('Electron launch marker', async () => {
            if (!running(app.child)) return null
            return (await readWindowsProcessTable(15_000, [pid]))?.get(pid)?.marker ?? undefined
        }).catch(() => null)
        : undefined
    return {
        closed: app.closed,
        stop: async (desktopScratch?: string) => {
            try {
                await stop(app, marker, desktopScratch)
            } catch (error) {
                // If ownership of the tree could not be verified, only use the
                // directly spawned child handle. Still report cleanup failure.
                if (running(app.child)) {
                    app.child.kill('SIGKILL')
                    app.child.unref()
                }
                throw error
            }
        }
    }
}

async function checkDesktop(runtime: Runtime): Promise<string> {
    const desktop = join(root, 'desktop')
    assert(!existsSync(join(root, 'cli/dist-exe/bun-windows-x64/hapi.exe')), 'Remove packaging artifacts before isolated Electron checks')
    const localRequire = createRequire(join(desktop, 'package.json'))
    const executable = localRequire('electron') as string
    // The desktop main process places Chromium userData below the isolated
    // workbench home. No per-run copy of the Electron distribution is needed.
    assert.equal(runtime.env.ANYHARNESS_DESKTOP_HOME, join(runtime.scratch, 'desktop'))
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    const capture = workbenchCapture(runtime.scratch)
    const entry = join(runtime.scratch, 'workbench')
    const { name, version } = localRequire('./package.json') as { name: string; version: string }
    mkdirSync(entry)
    writeFileSync(join(entry, 'package.json'), JSON.stringify({ name, version, main: 'main.cjs' }))
    writeFileSync(join(entry, 'main.cjs'), `require(${JSON.stringify(join(root, 'scripts/verify-workbench.cjs'))})`)
    const app = launchElectron(executable, [entry, '--hidden', `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], runtime)
    let exit: number | null | undefined
    void app.closed.then(code => { exit = code }, () => { exit = null })
    const checkRunning = () => {
        const marker = join(runtime.scratch, 'workbench-failure')
        if (existsSync(marker)) {
            const reason = readFileSync(marker, 'utf8')
            throw new Error('Electron workbench renderer stopped: ' + (/^[a-z-]{1,24}$/.test(reason) ? reason : 'unknown'))
        }
        if (exit !== undefined) throw new Error(`Electron workbench exited before the interaction check (exit ${exit})`)
    }
    let checkError: unknown
    try {
        // Chromium publishes the target URL while it is still launching the
        // renderer. Wait for the actual workbench document before sending CDP.
        await poll('Electron workbench document load', async () =>
            existsSync(join(runtime.scratch, 'workbench-loaded')) || undefined,
            process.platform === 'win32' ? 300_000 : 60_000, checkRunning)
        const page = await poll('Electron workbench CDP target', async () => {
            const response = await request(base, '/json/list')
            assert(response.ok)
            const pages = await response.json() as { url: string; webSocketDebuggerUrl: string }[]
            return pages.find(item => item.url === 'anyharness://workbench/index.html')
        }, 60_000, checkRunning)
        const output = process.env.ANYHARNESS_UI_CAPTURE
        if (output) {
            mkdirSync(output, { recursive: true })
            for (const name of ['connect', 'workspaces', 'agents', 'settings']) {
                await poll(name, async () => await evaluate<boolean>(page.webSocketDebuggerUrl, `(() => {
                    document.querySelector('.nav-item[data-page="${name}"]')?.click()
                    return document.querySelector('#page-${name}')?.classList.contains('active')
                })()`) || undefined)
                await Bun.sleep(850)
                writeFileSync(join(output, name + '.png'), await capture())
            }
        }
        await poll('Desktop workbench navigation', async () => {
            const success = await evaluate<boolean>(page.webSocketDebuggerUrl, `(() => {
                const link = document.querySelector('.nav-item[data-page="workspaces"]');
                if (!link || document.querySelectorAll('.nav-item[data-page]').length !== 4) return false;
                link.click();
                return link.classList.contains('active') && document.querySelector('#page-workspaces')?.classList.contains('active');
            })()`)
            return success ? true : undefined
        }, 60_000, checkRunning)
        // The offline shell polls every 12s. Keep that real IPC refresh from
        // replacing the synthetic sessions between a click and its screenshot.
        await poll('desktop ready for session fixtures', async () =>
            await evaluate<boolean>(page.webSocketDebuggerUrl, `import('./store.js').then(({ state }) => {
                if (!state.snapshot || !state.lastFetched.workspaces || state.refreshingLight) return false
                state.refreshingLight = true
                return true
            })`) || undefined, 30_000, checkRunning)
        const checked = await evaluate<string>(page.webSocketDebuggerUrl, `(async () => {
            const { state, refreshSessions } = await import('./store.js')
            const { renderWorkspacesPage } = await import('./pages/workspaces.js')
            const root = 'D:/Projects/AnyHarness'
            const worktree = 'D:/Worktrees/sync'
            const now = Date.now()
            state.workspaces = [root, root + '/android'].map(path => ({
                key: path, name: path.split('/').pop(), path, visible: true, sources: ['codex']
            }))
            state.lastFetched.workspaces = now
            document.querySelector('.nav-item[data-page="settings"]').click()
            const technical = document.querySelector('#desktop-technical')
            if (!technical || technical.open || technical.querySelector('#app-version')?.textContent !== ${JSON.stringify('v' + version)}) return 'version is not in technical settings'
            technical.open = true
            document.querySelector('.nav-item[data-page="workspaces"]').click()
            if (technical.open || document.querySelector('#sidebar-port')?.textContent.includes('127.0.0.1') ||
                document.getElementById('nav-ws-count')?.textContent !== '2') return 'technical settings remain visible after navigation'
            await refreshSessions(Promise.resolve({ items: [
                { id: 'ask', title: '检查工作区变更', flavor: 'codex', path: root + '/android', pendingCount: 6, active: true, thinking: true,
                  pinned: true, model: 'review-codex-demo', modelReasoningEffort: 'high', serviceTier: 'fast', updatedAt: now - 60000 },
                { id: 'run', title: '同步会话列表', flavor: 'agy', path: worktree, basePath: root, active: true, thinking: true, pendingCount: 0,
                  model: 'demo-review', effort: 'high',
                  todoProgress: { completed: 3, total: 5 }, updatedAt: now - 90000, backgroundTaskCount: 2,
                  futureScheduledMessageCount: 2, nextScheduledAt: now + 3600000 },
                { id: 'free', title: '整理发布说明', flavor: 'dsh', workspaceKind: 'scratch', active: true, pendingCount: 0,
                  futureScheduledMessageCount: 1, nextScheduledAt: now + 600000, updatedAt: now - 180000 },
                { id: 'lost', title: '检查配对 <示例>', flavor: 'codex', path: root, active: false, unresolvedCount: 2, updatedAt: now - 900000 }
            ] }))
            renderWorkspacesPage()
            const ordered = () => Array.from(document.querySelectorAll('#workspace-tree [data-task-row], #workspace-tree [data-open-task]'),
                el => el.dataset.taskRow ?? el.dataset.openTask)
            const ids = () => ordered().sort().join(',')
            const click = selector => document.querySelector(selector).click()
            const search = document.getElementById('ws-search')
            const type = value => { search.value = value; search.dispatchEvent(new Event('input')) }
            if (ids() !== 'free') return 'collapsed workspaces still expose scratch'
            click('[data-phase="pending"]')
            if (ids() !== 'ask' || document.querySelector('.ws-name').textContent !== 'android') return 'nested pending workspace'
            click('[data-phase="running"]')
            if (ids() !== 'run') return 'running excludes pending'
            click('[data-phase="all"]')
            type('发布')
            if (ids() !== 'free') return 'scratch title search'
            type('ANDROID')
            if (ids() !== 'ask') return 'case-insensitive path search'
            type('Review-Codex')
            if (ids() !== 'ask') return 'model name in directory search'
            type('')
            if (ids() !== 'free') return 'clear search restores collapse'
            const { checkDirectoryKeys } = await import('./directories.test.viewport.js')
            const directoryIssue = checkDirectoryKeys()
            if (directoryIssue) return directoryIssue
            for (const ws of state.workspaces) {
                const toggle = Array.from(document.querySelectorAll('button[data-toggle-ws]')).find(button => button.dataset.toggleWs === ws.key)
                toggle.click()
            }
            click('#sidebar-theme-btn')
            const allIds = 'ask,free,lost,run'
            if (document.documentElement.dataset.theme !== 'dark' || ids() !== allIds) return 'theme preserves expansion'
            const tasks = () => click('#ws-view [data-view="tasks"]')
            tasks()
            if (document.querySelectorAll('.task-row').length !== 4 || document.querySelector('progress')?.value !== 3) return 'task progress'
            click('[data-phase="history"]')
            if (ids() !== 'free,lost' || !document.querySelector('.task-list').innerText.includes('待核对')) return 'unresolved history'
            type('配对')
            if (ids() !== 'lost' || !document.querySelector('.task-content h3').innerText.includes('<示例>')) return 'escaped title search'
            click('[data-reveal-workspace]')
            if (document.querySelector('.ws-name')?.textContent !== 'AnyHarness' || ids() !== 'lost') return 'reveal workspace'
            type('')
            click('[data-phase="all"]')
            tasks()
            if (ids() !== allIds) return 'return to tasks'

            const keys = Array.from(document.querySelectorAll('#workspace-tree button[data-task-detail]'))
            if (keys.length !== 4) return 'keyboard task targets'
            const move = (key, expected) => {
                const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
                document.activeElement.dispatchEvent(event)
                return event.defaultPrevented && document.activeElement === expected && !document.querySelector('#task-details')
            }
            keys[0].focus()
            if (!move('ArrowDown', keys[1]) || !move('End', keys[3]) || !move('ArrowDown', keys[3]) ||
                !move('ArrowUp', keys[2]) || !move('Home', keys[0])) return 'focus must follow visible task order without opening details'

            type('fast')
            if (ids() !== 'ask') return 'recorded service tier in task search'
            search.focus()
            search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
            if (document.activeElement !== document.querySelector('[data-task-detail="ask"]')) return 'Enter moves from search to first task'
            click('[data-task-detail="ask"]')
            const setting = key => document.querySelector('#task-session-settings [data-setting-field="' + key + '"]')?.textContent.toLowerCase()
            if (!setting('model')?.includes('review-codex-demo') || setting('effort') !== '高' ||
                !setting('serviceTier')?.includes('fast')) return 'recorded task settings'
            click('[data-match-setting="serviceTier"]')
            type('')
            if (ids() !== 'ask') return 'exact tier focus survives clearing the text filter'
            click('[data-clear-setting="serviceTier"]')
            if (ids() !== allIds) return 'clearing tier focus restores the task list'
            if (document.querySelector('[data-task-detail="ask"][aria-expanded="true"]')) click('[data-task-detail="ask"]')
            click('[data-focus="pinned"]')
            if (ids() !== 'ask') return 'pinned focus'
            click('[data-focus="background"]')
            if (ids() !== 'run') return 'background replaces pinned'
            const detail = () => document.querySelector('[data-task-detail="run"]')
            detail().focus()
            detail().click()
            if (setting('model') !== 'demo-review' || setting('serviceTier') !== undefined) return 'unreported task inherited another service tier'
            if (detail().getAttribute('aria-expanded') !== 'true' || document.activeElement !== detail()) return 'detail focus after render'
            if (document.querySelector('#task-technical-info, #workspace-tree [data-session-id]') ||
                document.querySelector('#task-details').textContent.includes(worktree)) return 'raw task details shown by default'
            click('[data-task-technical="run"]')
            const fields = Array.from(document.querySelectorAll('#task-technical-info dd'), node => node.textContent)
            if (!['run', worktree, root].every(value => fields.includes(value)) ||
                !document.querySelector('#task-technical-info [data-session-id="run"]')) return 'task technical details cannot be accessed'
            detail().focus()
            detail().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
            if (document.querySelector('#task-details') || detail().getAttribute('aria-expanded') !== 'false') return 'Escape closes details'
            click('[data-focus="scheduled"]')
            if (ordered().join(',') !== 'free,run') return 'schedule order across phases'
            click('[data-phase="running"]')
            click('[data-flavor-chip="agy"]')
            type('sync')
            if (ids() !== 'run') return 'schedule, phase, agent and path intersection'
            detail().click()
            click('[data-flavor-chip="agy"]')
            click('[data-flavor-chip="codex"]')
            if (ids() || document.querySelector('#task-details') || !document.querySelector('.empty-block')) return 'empty filter hides details'
            click('[data-relax-filter="agents"]')
            if (ids() !== 'run' || search.value !== 'sync' || document.activeElement !== search ||
                !document.querySelector('[data-focus="scheduled"][aria-pressed="true"]') ||
                !document.querySelector('[data-phase="running"][aria-pressed="true"]')) return 'empty state should only relax the blocking filter'
            click('#ws-reset')
            if (ids() !== allIds || search.value || !document.querySelector('#ws-reset').disabled ||
                document.querySelector('[data-focus][aria-pressed="true"]') || document.querySelector('#task-details')) return 'reset all task filters'
            return ''
        })()`)
        assert.equal(checked, '', 'Electron workspace assertion failed: ' + checked)
        const narrow = await evaluate<string>(page.webSocketDebuggerUrl, `(async () => {
            if (innerWidth !== 460 || innerHeight !== 320) return 'viewport was not applied'
            const { checkTaskViewport, checkTaskTechnicalViewport } = await import('./tasks.test.viewport.js')
            const { checkQuickFindViewport } = await import('./quickFind.test.viewport.js')
            const issue = checkTaskViewport() || checkQuickFindViewport()
            if (issue) return issue
            const toggle = () => document.querySelector('[data-task-detail="ask"]').click()
            toggle()
            try {
                if (!document.querySelector('#task-session-settings')) return 'settings lost in compact view'
                return checkTaskViewport() || checkTaskTechnicalViewport()
            } finally {
                toggle()
                document.querySelector('.canvas').scrollTop = 0
            }
        })()`, { width: 460, height: 320 })
        assert.equal(narrow, '', 'Compact task layout failed: ' + narrow)
        const taskOutput = process.env.ANYHARNESS_TASK_CAPTURE || output
        if (taskOutput) mkdirSync(taskOutput, { recursive: true })
        await checkQuickFind(page.webSocketDebuggerUrl, capture, taskOutput)
        if (taskOutput) {
            await Bun.sleep(180)
            const png = await capture()
            assert(await evaluate<boolean>(page.webSocketDebuggerUrl, `document.querySelectorAll('[data-task-row]').length === 4`),
                'task capture lost its fixture')
            writeFileSync(join(taskOutput, 'tasks-dark.png'), png)
            await evaluate(page.webSocketDebuggerUrl, `(() => {
                document.querySelector('[data-focus="scheduled"]').click()
                document.querySelector('[data-task-detail="run"]').click()
            })()`)
            await Bun.sleep(150)
            const details = await capture()
            assert(await evaluate<boolean>(page.webSocketDebuggerUrl, `!!document.querySelector('[data-task-detail="run"][aria-expanded="true"]')
                && !document.querySelector('#task-technical-info')
                && document.querySelector('#task-session-settings')?.textContent.includes('demo-review')`), 'task detail capture lost its settings')
            writeFileSync(join(taskOutput, 'task-details-dark.png'), details)
        }
        if (output) {
            await evaluate(page.webSocketDebuggerUrl, `document.querySelector('#ws-reset').click()`)
            await evaluate(page.webSocketDebuggerUrl, `document.querySelector('#ws-view [data-view="directories"]').click()`)
            await Bun.sleep(150)
            writeFileSync(join(output, 'sessions-dark.png'), await capture())
        }
        await checkDesktopReview(page.webSocketDebuggerUrl, capture, taskOutput)
        await checkConnectionDetails(page.webSocketDebuggerUrl)
        const deviceIssue = await evaluate<string>(page.webSocketDebuggerUrl,
            `import('./devices.test.viewport.js').then(test => test.checkDeviceList())`)
        assert.equal(deviceIssue, '', 'Device list interaction check failed: ' + deviceIssue)
        const settingsIssue = await evaluate<string>(page.webSocketDebuggerUrl,
            `import('./settings.test.viewport.js').then(test => test.checkSettings())`)
        assert.equal(settingsIssue, '', 'Settings interaction check failed: ' + settingsIssue)
        const agentIssue = await evaluate<string>(page.webSocketDebuggerUrl,
            `import('./agents.test.viewport.js').then(test => test.checkAgentDialogs())`)
        assert.equal(agentIssue, '', 'Agent settings keyboard check failed: ' + agentIssue)
        checkRunning()
    } catch (error) {
        checkError = error
        throw error
    } finally {
        try {
            if (exit === undefined) await app.stop(runtime.scratch)
            else if (!checkError) throw new Error(`Electron workbench exited before cleanup (exit ${exit})`)
        } catch (error) {
            if (checkError) throw new AggregateError([checkError, error], 'Desktop check and cleanup both failed')
            throw error
        }
    }
    return '隔离 Electron 核对快速查找与键盘操作、任务筛选、工作树、会话设置、计划发送、回顾与交接预览。覆盖按需展开、同名设备核对、连接设置与失联后的二维码清理，进程树已退出'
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
    const reports = readAndroidTestResults(cwd, true)
    const summary = formatAndroidTestResults(reports)
    assert(reports.every(report => report.passed > 0 && !report.errors && !report.failures), summary)
    return summary
}

const { cacheRoots, useCache } = createRequire(import.meta.url)('../desktop/scripts/build-storage.cjs') as {
    cacheRoots(explicit: undefined, temp: string, project: string, systemDrive?: string): string[]
    useCache<T>(roots: string[], prepare: (dir: string) => T): T
}

export function verificationRoots(env: NodeJS.ProcessEnv = process.env, project = root): string[] {
    if (process.platform !== 'win32') return [resolve(env.TMPDIR || tmpdir())]
    const temp = resolve(env.TEMP || env.TMP || tmpdir())
    const defaults = [env.LOCALAPPDATA, env.SystemRoot].filter(Boolean).map(dir => join(dir!, 'Temp').toLowerCase())
    const custom = [env.TEMP, env.TMP, env.TMPDIR].filter((dir): dir is string =>
        !!dir && isAbsolute(dir) && !defaults.includes(resolve(dir).toLowerCase()))
    // Use TEMP directly for a one-shot run, without a permanent Electron cache beneath it.
    const roots = cacheRoots(undefined, temp, project, env.SystemDrive).map(dir => dirname(dir) === temp ? temp : dir)
    return [...new Set([...custom, ...roots])]
}

export async function withVerificationRuntime(
    action: (runtime: Runtime) => Promise<void>,
    inherited: NodeJS.ProcessEnv = process.env,
    roots = verificationRoots(inherited)
): Promise<void> {
    const { parent, scratch } = useCache(roots, parent => ({
        parent, scratch: mkdtempSync(join(parent, 'verify-anyharness-'))
    }))
    const owner = lstatSync(scratch, { bigint: true })
    try {
        const temp = join(scratch, 'tmp')
        const paths = {
            TEMP: temp, TMP: temp, TMPDIR: temp,
            HAPI_HOME: join(scratch, 'hub'), DB_PATH: join(scratch, 'hub/hapi.db'),
            ANYHARNESS_DESKTOP_HOME: join(scratch, 'desktop')
        }
        for (const dir of [temp, paths.HAPI_HOME, paths.ANYHARNESS_DESKTOP_HOME]) mkdirSync(dir)
        const env = { ...inherited }
        for (const key of Object.keys(env)) {
            if (Object.hasOwn(paths, key.toUpperCase()) ||
                /^(?:HAPI_|CLI_API_TOKEN$|TELEGRAM_|SERVERCHAN_|VAPID_|FCM_|APNS_)/i.test(key)) delete env[key]
        }
        await action({ scratch, env: { ...env, ...paths, HAPI_ANDROID_PUSH: 'off', HAPI_IOS_PUSH: 'off' } })
    } finally {
        assert.equal(dirname(scratch), resolve(parent))
        const deadline = Date.now() + 20_000
        for (;;) {
            const current = lstatSync(scratch, { bigint: true, throwIfNoEntry: false })
            if (!current) break
            assert(current.isDirectory() && !current.isSymbolicLink() && current.dev === owner.dev &&
                current.ino === owner.ino && realpathSync(scratch) === scratch, 'Verification directory was replaced')
            try {
                rmSync(scratch, { recursive: true, force: true })
                break
            } catch (error) {
                if (Date.now() >= deadline || !['EPERM', 'EBUSY', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
                await Bun.sleep(200)
            }
        }
        assert(!existsSync(scratch), 'smoke data remains')
    }
}

async function main(args: string[]): Promise<void> {
    const single = args[0] === '--only' ? names.find(name => name === args[1]) : undefined
    assert(args.length === 0 || (args.length === 2 && single), `Usage: bun run verify:anyharness [--only ${names.join('|')}]`)
    const selected = single ? [single] : names
    let failures = 0
    async function check(name: Scenario, action: () => Promise<string>) {
        if (!selected.includes(name)) return
        try { console.log(`[PASS] ${name} ${await action()}`) }
        catch (error) { failures++; console.error(`[FAIL] ${name}`, error) }
    }

    await withVerificationRuntime(async runtime => {
        const { scratch } = runtime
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
    })
    console.log('[PASS] cleanup 临时目录已删除')
    if (failures) process.exitCode = 1
}

if (import.meta.main) await main(process.argv.slice(2))
