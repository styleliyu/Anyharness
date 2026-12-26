import { readRunnerStateFile } from '@/persistence'
import { getHapiRunnerProcessIdentity } from '@/utils/process'

type RunnerStatus = { status: 'stopped' | 'unknown' } | {
    status: 'running'
    startedAt?: string
    pid?: number
    httpPort?: number
    cliVersion?: string
}

function isSnapshot(value: unknown): value is Record<string, unknown> & { pid: number } {
    return typeof value === 'object' && value !== null && 'pid' in value &&
        typeof value.pid === 'number' && Number.isInteger(value.pid) && value.pid > 0 && value.pid <= 0x7fffffff
}

function startedAtUtc(value: unknown): string | undefined {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return
    const time = Date.parse(value)
    if (!Number.isFinite(time)) return
    const iso = new Date(time).toISOString()
    return iso === value || iso.replace('.000Z', 'Z') === value ? iso : undefined
}

// A status query must distinguish missing and unreadable state without logging
// parser errors or triggering the startup path's stale-state cleanup.
export async function readRunnerStatus(details: boolean): Promise<RunnerStatus> {
    let state: unknown
    try {
        state = await readRunnerStateFile()
    } catch (error) {
        return { status: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'stopped' : 'unknown' }
    }

    try {
        if (!isSnapshot(state)) return { status: 'unknown' }
        const identity = getHapiRunnerProcessIdentity(state.pid)
        if (identity === 'unknown') return { status: 'unknown' }

        // A restart can replace the state while the process identity is checked.
        const current = await readRunnerStateFile()
        if (!isSnapshot(current) || current.pid !== state.pid || current.startTime !== state.startTime) {
            return { status: 'unknown' }
        }
        if (identity !== 'runner') return { status: 'stopped' }

        const result: RunnerStatus = { status: 'running' }
        const startedAt = startedAtUtc(current.startTime)
        if (startedAt) result.startedAt = startedAt
        if (details) {
            result.pid = current.pid
            const port = current.httpPort
            if (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) result.httpPort = port
            const version = current.startedWithCliVersion
            if (typeof version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) result.cliVersion = version
        }
        return result
    } catch {
        return { status: 'unknown' }
    }
}
