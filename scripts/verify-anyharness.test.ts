import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { WindowsProcessTable } from '../cli/src/utils/windowsProcessStop'
import {
    desktopReviewFixture, electronTestEnvironment, ownedWindowsDescendants, remainingWindowsDescendants, verificationRoots, withVerificationRuntime
} from './verify-anyharness'

test.skipIf(process.platform !== 'win32')('verification prefers the project drive over system TEMP and honors custom locations', () => {
    const project = 'D:\\work\\project'
    const local = 'C:\\Users\\demo\\AppData\\Local'
    const temp = join(local, 'Temp')
    const env = { LOCALAPPDATA: local, SystemDrive: 'C:', SystemRoot: 'C:\\Windows', TEMP: temp, TMP: temp }
    expect(verificationRoots(env, project)).toEqual(['D:\\Tools\\AnyHarnessBuildCache', temp])
    expect(verificationRoots(env, 'C:\\work\\project')[0]).toBe(temp)
    for (const custom of ['D:\\acceptance', 'E:\\work-tmp', 'C:\\explicit']) {
        expect(verificationRoots({ ...env, TEMP: custom }, project)[0]).toBe(custom)
        expect(verificationRoots({ ...env, TMPDIR: custom }, project)[0]).toBe(custom)
    }
})

async function withTestRoot(run: (parent: string) => Promise<void>): Promise<void> {
    const base = realpathSync(tmpdir())
    const parent = mkdtempSync(join(base, 'verification-storage-test-'))
    try {
        await run(parent)
    } finally {
        expect(dirname(realpathSync(parent))).toBe(base)
        rmSync(parent, { recursive: true, force: true })
    }
}

test('all verifier children inherit a real private temporary directory and independent data paths', () =>
    withTestRoot(async parent => {
        const inherited = {
            ...process.env, TEMP: parent, TMP: parent, TMPDIR: parent, Tmp: 'stale', HAPI_HOME: 'external',
            db_path: 'external', DB_PATH: 'external', ANYHARNESS_DESKTOP_HOME: 'external',
            cli_api_token: 'unused', Telegram_Bot_Token: 'unused', HAPI_MANAGER_PORT: '1456', HAPI_ANDROID_PUSH: 'auto',
            CODEx_HOME: 'outside', USERPROFILE: 'outside', ELECTRON_RUN_AS_NODE: '1'
        }
        const stale = join(parent, 'verify-anyharness-existing')
        mkdirSync(stale)
        await withVerificationRuntime(async ({ env, scratch }) => {
            expect(dirname(scratch)).toBe(parent)
            expect(readdirSync(scratch).sort()).toEqual(['desktop', 'hub', 'tmp'])
            expect(env.Tmp).toBeUndefined()
            expect(env.db_path).toBeUndefined()
            expect(env.TEMP).toBe(join(scratch, 'tmp'))
            expect(env.TMP).toBe(env.TEMP)
            expect(env.TMPDIR).toBe(env.TEMP)
            expect(env.HAPI_HOME).toBe(join(scratch, 'hub'))
            expect(env.DB_PATH).toBe(join(scratch, 'hub/hapi.db'))
            expect(env.ANYHARNESS_DESKTOP_HOME).toBe(join(scratch, 'desktop'))
            expect(env.cli_api_token).toBeUndefined()
            expect(env.Telegram_Bot_Token).toBeUndefined()
            expect(env.HAPI_MANAGER_PORT).toBeUndefined()
            expect(env.HAPI_ANDROID_PUSH).toBe('off')
            expect(env.HAPI_IOS_PUSH).toBe('off')
            const app = electronTestEnvironment({ env, scratch })
            expect(app.HOME).toBe(join(scratch, 'profile'))
            expect(app.USERPROFILE).toBe(app.HOME)
            expect(app.CODEX_HOME).toBe(join(scratch, 'profile', '.codex'))
            expect(app.CODEx_HOME).toBeUndefined()
            expect(app.APPDATA).toBe(join(scratch, 'profile', 'roaming'))
            expect(app.LOCALAPPDATA).toBe(join(scratch, 'profile', 'local'))
            expect(app.ELECTRON_RUN_AS_NODE).toBeUndefined()
            expect(app.TEMP).toBe(env.TEMP)
            expect(env.USERPROFILE).toBe('outside')
            const child = Bun.spawnSync(['node', '-e',
                'process.stdout.write(JSON.stringify([require("node:os").tmpdir(), process.env.DB_PATH]))'
            ], { cwd: scratch, env })
            expect(child.exitCode).toBe(0)
            expect(JSON.parse(child.stdout.toString())).toEqual([env.TEMP, env.DB_PATH])
        }, inherited)
        expect(inherited.DB_PATH).toBe('external')
        expect(readdirSync(parent)).toEqual(['verify-anyharness-existing'])
    }))

test('an unusable first location falls back and failure cleans only the active verification directory', () =>
    withTestRoot(async parent => {
        const blocked = join(parent, 'unavailable')
        writeFileSync(blocked, 'keep')
        await withVerificationRuntime(async outer => {
            await expect(withVerificationRuntime(async inner => {
                expect(dirname(inner.scratch)).toBe(parent)
                expect(inner.scratch).not.toBe(outer.scratch)
                writeFileSync(join(inner.scratch, 'tmp/partial'), 'test')
                throw new Error('interrupted check')
            }, {}, [blocked, parent])).rejects.toThrow('interrupted check')
            expect(existsSync(outer.scratch)).toBe(true)
        }, {}, [parent])
        expect(readdirSync(parent)).toEqual(['unavailable'])
        expect(readFileSync(blocked, 'utf8')).toBe('keep')
    }))

test('verification refuses to delete a replacement at its former path', () =>
    withTestRoot(async parent => {
        let marker = ''
        await expect(withVerificationRuntime(async ({ scratch }) => {
            expect(dirname(realpathSync(scratch))).toBe(parent)
            renameSync(scratch, join(parent, 'moved'))
            mkdirSync(scratch)
            marker = join(scratch, 'keep')
            writeFileSync(marker, 'unrelated')
        }, {}, [parent])).rejects.toThrow(/replaced/)
        expect(readFileSync(marker, 'utf8')).toBe('unrelated')
    }))

test('the desktop review smoke input uses the shared week with merged waits and a live turn', () => {
    expect(desktopReviewFixture()).toMatchObject({
        offline: false,
        totals: { activeMs: 6_000, waitMs: 4_000, turnCount: 3 },
        sessions: [
            {
                id: 'session-1', path: 'D:/demo', activeMs: 4_000, waitMs: 4_000,
                turns: [
                    { open: true, activeMs: 2_000, waitMs: 1_000 },
                    { open: false, activeMs: 2_000, waitMs: 3_000 }
                ]
            },
            { id: 'session-2', open: false, turnCount: 1, waitMs: 0 }
        ]
    })
})

const child = { pid: 10, exitCode: null, signalCode: null, killed: false }
const start = '2026-12-25T12:00:00.0000000Z'
const later = '2026-12-25T12:00:01.0000000Z'
function snapshot(...rows: [number, number, string | null][]): WindowsProcessTable {
    return new Map(rows.map(([pid, parentPid, marker]) => [pid, { parentPid, marker, name: '', commandLine: '' }]))
}

test('captures grandchildren independently of row order and waits past the exit of their parent', () => {
    const table = snapshot([30, 20, later], [20, 10, start], [10, 1, start], [40, 1, start])
    const owned = ownedWindowsDescendants(child, 1, start, table)
    expect(owned).toEqual(new Map([[20, start], [30, later]]))
    const next = snapshot([10, 1, later], [30, 20, later], [50, 30, later])
    expect(remainingWindowsDescendants(owned!, next)).toEqual(new Map([[30, later]]))
})

test('a reused PID and a missing PID both confirm the original instances exited', () => {
    const owned = new Map([[20, start], [30, start]])
    expect(remainingWindowsDescendants(owned, snapshot([20, 10, later])).size).toBe(0)
})

test('an unavailable snapshot or missing creation time cannot confirm exit', () => {
    const owned = new Map([[20, start]])
    expect(remainingWindowsDescendants(owned, null)).toEqual(owned)
    expect(remainingWindowsDescendants(owned, snapshot([20, 10, null]))).toEqual(owned)
})

test('refuses tree termination without a matching live child of this verifier', () => {
    const table = snapshot([10, 1, start])
    expect(ownedWindowsDescendants(child, 1, start, table)).toEqual(new Map())
    expect(ownedWindowsDescendants(child, 1, start, null)).toBeNull()
    expect(ownedWindowsDescendants(child, 1, start, snapshot())).toBeNull()
    expect(ownedWindowsDescendants(child, 1, null, table)).toBeNull()
    expect(ownedWindowsDescendants(child, 2, start, table)).toBeNull()
    expect(ownedWindowsDescendants(child, 1, start, snapshot([10, 1, start], [1, 10, start]))).toBeNull()
    expect(ownedWindowsDescendants(child, 1, start, snapshot([10, 1, later]))).toBeNull()
    expect(ownedWindowsDescendants({ ...child, exitCode: 0 }, 1, start, table)).toBeNull()
    expect(ownedWindowsDescendants({ ...child, signalCode: 'SIGTERM' }, 1, start, table)).toBeNull()
    expect(ownedWindowsDescendants({ ...child, killed: true }, 1, start, table)).toBeNull()
})

test('refuses a tree with a missing or impossible descendant creation time', () => {
    for (const marker of [null, start]) {
        const table = snapshot([10, 1, later], [20, 10, marker])
        expect(ownedWindowsDescendants(child, 1, later, table)).toBeNull()
    }
})
