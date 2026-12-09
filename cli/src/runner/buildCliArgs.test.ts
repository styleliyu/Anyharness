import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCliArgs, classifyRecoveredProcessGeneration, createSpawnDeduplicator, probeRecoveredProcessGeneration, releaseRecoveredSpawnDedupe } from './run'

describe('buildCliArgs', () => {
    it('adds --permission-mode for valid permission mode', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            permissionMode: 'yolo',
        })
        expect(args).toContain('--permission-mode')
        expect(args).toContain('yolo')
        expect(args).not.toContain('--yolo')
    })

    it('ignores invalid permission mode and falls back to --yolo', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            permissionMode: 'not-a-real-mode',
        }, true)
        expect(args).not.toContain('--permission-mode')
        expect(args).toContain('--yolo')
    })

    it('ignores invalid permission mode without yolo fallback', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            permissionMode: 'not-a-real-mode',
        })
        expect(args).not.toContain('--permission-mode')
        expect(args).not.toContain('--yolo')
    })

    it('prefers --permission-mode over --yolo when both present', () => {
        const args = buildCliArgs('cursor', {
            directory: '/tmp',
            permissionMode: 'yolo',
        }, true)
        expect(args).toContain('--permission-mode')
        expect(args).toContain('yolo')
        // --yolo flag should NOT be added when --permission-mode is used
        const permIdx = args.indexOf('--permission-mode')
        const yoloIdx = args.indexOf('--yolo')
        expect(yoloIdx).toBe(-1)
    })

    it('uses the default launcher when an unknown agent reaches the argument builder', () => {
        expect(buildCliArgs('gemini', { directory: '/tmp' })[0]).toBe('codex')
    })

    it('adds --yolo when no permissionMode and yolo is true', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
        }, true)
        expect(args).toContain('--yolo')
        expect(args).not.toContain('--permission-mode')
    })

    it('passes --model through for Codex (mid-session model change support)', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            model: 'ollama/exaone:4.5-33b-q8',
        })
        expect(args).toContain('--model')
        expect(args).toContain('ollama/exaone:4.5-33b-q8')
    })



    it('passes --model-reasoning-effort through for Codex', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            modelReasoningEffort: 'high',
        })
        expect(args).toContain('--model-reasoning-effort')
        expect(args).toContain('high')
    })

    it('passes --service-tier through for codex (resume preserves Fast/Standard)', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            serviceTier: 'fast',
        })
        expect(args).toContain('--service-tier')
        expect(args).toContain('fast')
    })

    it('passes --collaboration-mode through for codex Plan mode', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            collaborationMode: 'plan',
        })
        expect(args).toContain('--collaboration-mode')
        expect(args).toContain('plan')
    })

    it('omits --collaboration-mode for default collaboration mode', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            collaborationMode: 'default',
        })
        expect(args).not.toContain('--collaboration-mode')
    })

    it('does not pass --service-tier for non-codex agents', () => {
        const args = buildCliArgs('agy', {
            directory: '/tmp',
            serviceTier: 'fast',
        })
        expect(args).not.toContain('--service-tier')
    })

    it('passes existing Hapi session id separately from Codex resume thread', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            resumeSessionId: 'codex-thread-1',
            existingSessionId: 'hapi-session-1',
            model: 'gpt-5.5',
            modelReasoningEffort: 'low',
        })
        expect(args).toEqual([
            'codex',
            'resume',
            'codex-thread-1',
            '--started-by',
            'runner',
            '--existing-session-id',
            'hapi-session-1',
            '--model',
            'gpt-5.5',
            '--model-reasoning-effort',
            'low',
        ])
    })



    it('does not pass --collaboration-mode for non-codex agents', () => {
        const args = buildCliArgs('agy', {
            directory: '/tmp',
            collaborationMode: 'plan',
        })
        expect(args).not.toContain('--collaboration-mode')
    })

    it('passes each current Codex permission mode', () => {
        for (const mode of ['default', 'autoReview', 'read-only', 'yolo']) {
            const args = buildCliArgs('codex', {
                directory: '/tmp',
                permissionMode: mode,
            })
            expect(args).toContain('--permission-mode')
            expect(args).toContain(mode)
        }
    })

    it('does not pass --cursor-worktree for non-cursor worktree sessions', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp/repo',
            sessionType: 'worktree',
            worktreeName: 'feature-x',
        })
        expect(args).not.toContain('--cursor-worktree')
    })

    it('still passes --resume for agy when resumeSessionId is provided', () => {
        // Guard against accidentally swallowing claude's --resume when
        // the pi branch was added.
        const args = buildCliArgs('agy', {
            directory: '/tmp',
            resumeSessionId: 'some-agy-session-id',
        })
        expect(args).toContain('--resume')
        expect(args).toContain('some-agy-session-id')
    })

    it('emits --existing-session-id for agy reopen', () => {
        const args = buildCliArgs('agy', {
            directory: '/tmp',
            existingSessionId: 'existing-hub-id',
            startingMode: 'remote',
        })
        expect(args).toContain('--existing-session-id')
        expect(args[args.indexOf('--existing-session-id') + 1]).toBe('existing-hub-id')
        expect(args).not.toContain('--hapi-session-id')
    })

    it('builds a remote DSH ACP runner command without unsupported policy flags', () => {
        const args = buildCliArgs('dsh', {
            directory: '/tmp',
            existingSessionId: 'existing-hub-id',
            startingMode: 'remote',
            permissionMode: 'read-only'
        }, true)
        expect(args).toEqual([
            'dsh',
            '--hapi-starting-mode', 'remote',
            '--started-by', 'runner',
            '--existing-session-id', 'existing-hub-id'
        ])
    })

    it('stamps --hapi-session-id for local HTTP sessionId hints (reap / adopt-stub)', () => {
        // sessionId alone is not reopen — that was the round-4 Major when we
        // collapsed everything onto --existing-session-id.
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            sessionId: 'spawned-test-456',
        })
        expect(args).toContain('--hapi-session-id')
        expect(args[args.indexOf('--hapi-session-id') + 1]).toBe('spawned-test-456')
        expect(args).not.toContain('--existing-session-id')
    })

    it('does not stamp UUID local-HTTP sessionId as adopt (would 404/409)', () => {
        // #1911 Opus Major: controlServer passes sessionId through; UUID entered
        // resolveReservedHubSessionId → adoptPreallocatedSession against a
        // non-stub / missing row.
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            sessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        })
        expect(args).not.toContain('--hapi-session-id')
        expect(args).not.toContain('--existing-session-id')
    })

    it('stamps --hapi-session-id for reservedSessionId (fresh machine-spawn stub)', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            reservedSessionId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            startingMode: 'remote',
        })
        expect(args).toContain('--hapi-session-id')
        expect(args[args.indexOf('--hapi-session-id') + 1]).toBe('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
        expect(args).not.toContain('--existing-session-id')
    })

    it('prefers existingSessionId over reservedSessionId when both are set', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            existingSessionId: 'live-row',
            reservedSessionId: 'stub-row',
        })
        expect(args).toContain('--existing-session-id')
        expect(args).not.toContain('--hapi-session-id')
    })

    it('does not emit --hapi-session-id for a non-pty flavor that already uses --existing-session-id', () => {
        const args = buildCliArgs('codex', {
            directory: '/tmp',
            existingSessionId: 'existing-hub-id',
            startingMode: 'remote',
        })
        expect(args).not.toContain('--hapi-session-id')
        expect(args).toContain('--existing-session-id')
    })

})


describe('createSpawnDeduplicator', () => {
    it('rehydrates a live child after runner restart without spawning again', async () => {
        let calls = 0
        const dedupe = createSpawnDeduplicator(async () => {
            calls += 1
            return { type: 'success' as const, sessionId: 'duplicate' }
        })

        dedupe.recoverChild('fresh-hapi-session', {
            type: 'error',
            errorMessage: 'Session fresh-hapi-session is still starting'
        })

        await expect(dedupe({ directory: '/tmp', existingSessionId: 'fresh-hapi-session' })).resolves.toEqual({
            type: 'error', errorMessage: 'Session fresh-hapi-session is still starting'
        })
        expect(calls).toBe(0)
    })

    it('shares an in-flight spawn and its successful result while the child is alive', async () => {
        let calls = 0
        let resolveSpawn: ((result: { type: 'success'; sessionId: string }) => void) | undefined
        const dedupe = createSpawnDeduplicator(async () => {
            calls += 1
            return await new Promise<{ type: 'success'; sessionId: string }>((resolve) => {
                resolveSpawn = resolve
            })
        })

        const first = dedupe({ directory: '/tmp', existingSessionId: 'fresh-hapi-session' })
        const concurrentRetry = dedupe({ directory: '/tmp', existingSessionId: 'fresh-hapi-session' })
        expect(calls).toBe(1)
        resolveSpawn?.({ type: 'success', sessionId: 'fresh-hapi-session' })
        await expect(first).resolves.toEqual({ type: 'success', sessionId: 'fresh-hapi-session' })
        await expect(concurrentRetry).resolves.toEqual({ type: 'success', sessionId: 'fresh-hapi-session' })

        await expect(dedupe({ directory: '/tmp', existingSessionId: 'fresh-hapi-session' })).resolves.toEqual({
            type: 'success', sessionId: 'fresh-hapi-session'
        })
        expect(calls).toBe(1)
    })

    it('retries immediately when spawning fails before a child PID is registered', async () => {
        let calls = 0
        const dedupe = createSpawnDeduplicator(async () => {
            calls += 1
            return { type: 'error' as const, errorMessage: 'Failed to spawn HAPI process - no PID returned' }
        })

        const options = { directory: '/tmp', existingSessionId: 'fresh-hapi-session' }
        await expect(dedupe(options)).resolves.toEqual({ type: 'error', errorMessage: 'Failed to spawn HAPI process - no PID returned' })
        await expect(dedupe(options)).resolves.toEqual({ type: 'error', errorMessage: 'Failed to spawn HAPI process - no PID returned' })

        expect(calls).toBe(2)
    })

    it('keeps a timed-out child deduped until the runner observes its exit', async () => {
        let calls = 0
        let dedupe!: ReturnType<typeof createSpawnDeduplicator>
        dedupe = createSpawnDeduplicator(async (options) => {
            calls += 1
            dedupe.markChildAlive(options.existingSessionId!)
            return { type: 'error' as const, errorMessage: 'Session webhook timeout' }
        })

        const options = { directory: '/tmp', existingSessionId: 'fresh-hapi-session' }
        await expect(dedupe(options)).resolves.toEqual({ type: 'error', errorMessage: 'Session webhook timeout' })
        await expect(dedupe(options)).resolves.toEqual({ type: 'error', errorMessage: 'Session webhook timeout' })
        expect(calls).toBe(1)

        dedupe.onChildExited('fresh-hapi-session')
        await expect(dedupe(options)).resolves.toEqual({ type: 'error', errorMessage: 'Session webhook timeout' })
        expect(calls).toBe(2)
    })

    it('keeps a stopped child deduped until the runner observes its exit', async () => {
        let calls = 0
        let dedupe!: ReturnType<typeof createSpawnDeduplicator>
        dedupe = createSpawnDeduplicator(async (options) => {
            calls += 1
            dedupe.markChildAlive(options.existingSessionId!)
            return { type: 'success' as const, sessionId: 'fresh-hapi-session' }
        })

        const options = { directory: '/tmp', existingSessionId: 'fresh-hapi-session' }
        await expect(dedupe(options)).resolves.toEqual({ type: 'success', sessionId: 'fresh-hapi-session' })

        // stopSession() has only requested termination; the child can still be alive.
        dedupe.markChildStopping('fresh-hapi-session')
        await expect(dedupe(options)).resolves.toEqual({ type: 'success', sessionId: 'fresh-hapi-session' })
        expect(calls).toBe(1)

        dedupe.onChildExited('fresh-hapi-session')
        await expect(dedupe(options)).resolves.toEqual({ type: 'success', sessionId: 'fresh-hapi-session' })
        expect(calls).toBe(2)
    })
})

describe('classifyRecoveredProcessGeneration', () => {
    it('releases a recovered record from a different boot even when its PID is alive and its marker is unavailable', () => {
        expect(classifyRecoveredProcessGeneration(true, null, 'old-marker', {
            pid: 123, threadGroupId: 123,
            currentBootId: 'new-boot', persistedBootId: 'old-boot'
        })).toBe('exited')
    })

    it('releases a legacy process ID now occupied by a non-leader thread', () => {
        expect(classifyRecoveredProcessGeneration(true, null, 'old-marker', {
            pid: 123, threadGroupId: 456, currentBootId: null
        })).toBe('exited')
    })

    it('does not treat missing boot or thread information as proof of exit', () => {
        expect(classifyRecoveredProcessGeneration(true, null, 'old-marker', {
            pid: 123, threadGroupId: null, currentBootId: null, persistedBootId: 'old-boot'
        })).toBe('quarantined')
        expect(classifyRecoveredProcessGeneration(true, 'old-marker', 'old-marker', {
            pid: 123, threadGroupId: 123, currentBootId: 'new-boot'
        })).toBe('verified')
    })

    it('quarantines a live recovered child while its generation marker is unavailable', () => {
        expect(classifyRecoveredProcessGeneration(true, null, 'persisted-marker')).toBe('quarantined')
    })

    it('releases quarantine only after exit or a generation mismatch is proven', () => {
        expect(classifyRecoveredProcessGeneration(false, null, 'persisted-marker')).toBe('exited')
        expect(classifyRecoveredProcessGeneration(true, 'other-marker', 'persisted-marker')).toBe('exited')
        expect(classifyRecoveredProcessGeneration(true, 'persisted-marker', 'persisted-marker')).toBe('verified')
    })
})

describe('releaseRecoveredSpawnDedupe', () => {
    it('allows an immediate same-row spawn after a recovered child reaches a terminal stop branch', async () => {
        let calls = 0
        const dedupe = createSpawnDeduplicator(async () => {
            calls += 1
            return { type: 'success' as const, sessionId: 'fresh-hapi-session' }
        })
        dedupe.recoverChild('fresh-hapi-session', { type: 'success', sessionId: 'fresh-hapi-session' })
        const recovered = new Map([[123, 'fresh-hapi-session']])

        releaseRecoveredSpawnDedupe(123, recovered, dedupe)
        await dedupe({ directory: '/tmp', existingSessionId: 'fresh-hapi-session' })

        expect(calls).toBe(1)
        expect(recovered.has(123)).toBe(false)
    })
})


describe.skipIf(process.platform !== 'linux')('Linux recovered process generation', () => {
    it('releases a legacy PID actually occupied by a live non-leader thread', () => {
        const tid = readdirSync(`/proc/${process.pid}/task`).map(Number).find(id => id !== process.pid)
        expect(tid).toBeDefined()
        // Use a real, still-live thread: signal 0 succeeds but ps -p cannot
        // provide a process start marker, exactly as after the reported reboot.
        expect(process.kill(tid!, 0)).toBe(true)
        expect(probeRecoveredProcessGeneration(tid!, { processStartMarker: 'Sun Oct 25 04:46:27 2026' })).toBe('exited')
        expect(process.kill(tid!, 0)).toBe(true)
    })
})
