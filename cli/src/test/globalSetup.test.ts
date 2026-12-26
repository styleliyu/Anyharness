import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, writeFileSync, type RmOptions } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, inject, it, vi, type ProvidedContext } from 'vitest'
import type { TestProject } from 'vitest/node'
import setup from './globalSetup'

const owned = vi.hoisted(() => ({ home: '' }))

vi.mock('node:child_process', () => ({ execSync: () => 'fixture-bun', spawn: vi.fn() }))
vi.mock('./auditTestProcesses', () => ({ reapTestOwnedProcesses: async () => [] }))
vi.mock('node:fs', async original => {
    const fs = await original<typeof import('node:fs')>()
    return {
        ...fs,
        mkdtempSync(prefix: string) {
            owned.home = fs.mkdtempSync(prefix)
            return owned.home
        },
    }
})
vi.mock('node:fs/promises', async original => {
    const fs = await original<typeof import('node:fs/promises')>()
    return {
        ...fs,
        rm: vi.fn((home: string, options: RmOptions) => {
            if (!owned.home || home !== owned.home) throw new Error('Unexpected test home')
            return fs.rm(home, options)
        }),
    }
})

afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    if (owned.home && existsSync(owned.home)) {
        await rm(owned.home, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
    owned.home = ''
    vi.clearAllMocks()
})

function projectFixture(options?: { failProvide: boolean }) {
    const hub = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null, kill: vi.fn() })
    vi.mocked(spawn).mockReturnValueOnce(hub as unknown as ReturnType<typeof spawn>)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const failure = new Error('Failed to provide test context')
    const provide = vi.fn((_key: string, config: ProvidedContext['hapiTestHub']) => {
        if (!owned.home || config.tmpHome !== owned.home) throw new Error('Unexpected project home')
        writeFileSync(join(owned.home, 'hapi.db'), 'fixture')
        if (options?.failProvide) throw failure
    })
    return { hub, log, failure, provide, project: { provide } as unknown as TestProject }
}

it('reports direct Hub cleanup once after close and removal without printing project details', async () => {
    const { hub, log, project } = projectFixture()
    const teardown = await setup(project)
    const pending = teardown()
    expect(log).not.toHaveBeenCalled()
    hub.emit('close', null, 'SIGTERM')
    await pending
    expect(existsSync(owned.home)).toBe(false)
    const audit = process.platform === 'win32' ? 'Windows 未审计进程树' : '已核查带测试标记的进程'
    expect(log).toHaveBeenCalledExactlyOnceWith(`[globalSetup] 测试 Hub 直属进程已关闭，临时目录已删除，${audit}`)
})

it('keeps the Hub process temp directories and database within the owned home on all platforms', async () => {
    const { hub, project } = projectFixture()
    const teardown = await setup(project)
    try {
        const env = vi.mocked(spawn).mock.calls[0]?.[2]?.env
        expect(env?.HAPI_HOME).toBe(owned.home)
        expect(env?.DB_PATH).toBe(join(owned.home, 'hapi.db'))
        for (const key of ['TEMP', 'TMP', 'TMPDIR']) expect(env?.[key]).toBe(owned.home)
    } finally {
        const pending = teardown()
        hub.emit('close', null, 'SIGTERM')
        await pending
    }
    expect(existsSync(owned.home)).toBe(false)
})

it('does not report direct Hub cleanup if removing the temporary home fails', async () => {
    const { hub, log, project } = projectFixture()
    const teardown = await setup(project)
    const failure = new Error('Temporary directory still in use')
    vi.mocked(rm).mockRejectedValueOnce(failure)
    const pending = teardown()
    hub.emit('close', null, 'SIGTERM')
    await expect(pending).rejects.toBe(failure)
    expect(log).not.toHaveBeenCalled()
})

it('waits for the spawned Hub to close before removing its own home when project.provide fails', async () => {
    const outer = inject('hapiTestHub')
    const { hub, log, failure, provide, project } = projectFixture({ failProvide: true })
    const stopping = new Promise<void>(resolve => {
        hub.kill.mockImplementation(() => {
            resolve()
            return true
        })
    })
    const result = setup(project).catch(error => error)
    await Promise.race([stopping, result])
    try {
        expect(provide.mock.calls[0]?.[0]).toBe('hapiTestHub')
        expect(owned.home).not.toBe(outer.tmpHome)
        expect(hub.kill).toHaveBeenCalledOnce()
        hub.emit('exit', null, 'SIGTERM')
        await new Promise<void>(resolve => setImmediate(resolve))
        expect(rm).not.toHaveBeenCalled()
        expect(existsSync(join(owned.home, 'hapi.db'))).toBe(true)
    } finally {
        hub.emit('close', null, 'SIGTERM')
    }
    expect(await result).toBe(failure)
    expect(log).not.toHaveBeenCalled()
    expect(rm).toHaveBeenCalledExactlyOnceWith(owned.home, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    expect(existsSync(owned.home)).toBe(false)
    expect(existsSync(outer.tmpHome)).toBe(true)
})

it('reports both the startup and cleanup failures without losing the original cause', async () => {
    const { hub, log, failure, project } = projectFixture({ failProvide: true })
    const cleanupError = new Error('Temporary directory still in use')
    hub.kill.mockImplementation(() => {
        hub.emit('close', null, 'SIGTERM')
        return true
    })
    vi.mocked(rm).mockRejectedValueOnce(cleanupError)
    await expect(setup(project)).rejects.toMatchObject({ cause: failure, errors: [failure, cleanupError] })
    expect(log).not.toHaveBeenCalled()
    expect(hub.kill).toHaveBeenCalledOnce()
    expect(rm).toHaveBeenCalledOnce()
})
