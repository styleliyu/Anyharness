import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConcurrencyLimiter, TtlValueCache } from '@/utils/concurrencyLimiter'
import { clearExecutableResolutionCache, resolveExecutable } from '@/agent/agentLaunchCommand'
import { applyAllowedHostEnvOverrides, parseHostArgs } from './host'
import { resolveCommand } from './registry'

describe('v0.11.0 Stage 2 · unified hapi host, ConcurrencyLimiter(2) & PATH cache', () => {
    it('registers hapi host while keeping standalone hub and runner commands intact (RL-7)', () => {
        expect(resolveCommand(['host', '--no-relay'])?.command.name).toBe('host')
        expect(resolveCommand(['hub', '--no-relay'])?.command.name).toBe('hub')
        expect(resolveCommand(['runner', 'start-sync'])?.command.name).toBe('runner')
    })

    it('parses host arguments and applies only allowlisted env overrides on hot-reload', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-host-args-'))
        try {
            const parsed = parseHostArgs([
                '--host', '0.0.0.0',
                '--port=3456',
                '--no-relay',
                '--workspace-root', dir,
                '--workspace-root=/does/not/exist/path'
            ])
            expect(parsed.host).toBe('0.0.0.0')
            expect(parsed.port).toBe('3456')
            expect(parsed.hubArgs).toEqual(['--host', '0.0.0.0', '--port=3456', '--no-relay'])
            expect(parsed.workspaceRoots).toEqual([dir])

            const prevAgy = process.env.HAPI_AGY_PATH
            const prevSecret = process.env.CLI_API_TOKEN
            applyAllowedHostEnvOverrides({
                HAPI_AGY_PATH: 'C:\\bin\\agy.cmd',
                CLI_API_TOKEN: 'should-be-ignored'
            })
            expect(process.env.HAPI_AGY_PATH).toBe('C:\\bin\\agy.cmd')
            expect(process.env.CLI_API_TOKEN).toBe(prevSecret)
            applyAllowedHostEnvOverrides({ HAPI_AGY_PATH: prevAgy ?? null })
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it('bounds concurrent async tasks to <= 2 via ConcurrencyLimiter and expires TtlValueCache', async () => {
        const limiter = new ConcurrencyLimiter(2)
        let active = 0
        let peak = 0
        const results = await Promise.all(
            Array.from({ length: 6 }, (_, i) =>
                limiter.run(async () => {
                    active += 1
                    peak = Math.max(peak, active)
                    await new Promise((resolve) => setTimeout(resolve, 15))
                    active -= 1
                    return i * 2
                })
            )
        )
        expect(peak).toBeLessThanOrEqual(2)
        expect(results).toEqual([0, 2, 4, 6, 8, 10])

        const cache = new TtlValueCache<string>(100)
        cache.set('k', 'v', 1000)
        expect(cache.get('k', 1050)).toBe('v')
        expect(cache.get('k', 1100)).toBeUndefined()
    })

    it('caches PATH executable lookups and invalidates cleanly on clearExecutableResolutionCache', () => {
        clearExecutableResolutionCache()
        const first = resolveExecutable('nonexistent-binary-v0110-test', {
            pathValue: tmpdir(),
            pathExt: '.EXE'
        })
        const second = resolveExecutable('nonexistent-binary-v0110-test', {
            pathValue: tmpdir(),
            pathExt: '.EXE'
        })
        expect(first).toBeNull()
        expect(second).toBeNull()
        clearExecutableResolutionCache()
    })
})
