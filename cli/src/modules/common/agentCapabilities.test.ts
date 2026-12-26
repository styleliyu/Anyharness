import { describe, expect, it, vi } from 'vitest'
import dshCapabilities from '../../../../shared/fixtures/catalogs/dsh-capabilities.json'
import { listDshModelsForMachine } from './dshModels'
import {
    createTtlCache,
    getDshCapabilities,
    getMachineAgentCapabilities,
    parseAgyMcpListOutput,
    parseAgyPluginListOutput,
    parseCodexDeviceAuthOutput,
    parseCodexLoginStatusOutput,
    parseCodexMcpListOutput
} from './agentCapabilities'
import { buildAgyHeadlessArgs } from '@/agy/headless/agyHeadlessDriver'
import { AgyPlannerAccumulator, parseAgyNdjsonLine } from '@/agy/headless/agyNdjsonParser'

vi.mock('./dshModels', () => ({ listDshModelsForMachine: vi.fn() }))

describe('DSH capabilities', () => {
    it('publishes the same model and effort choices for a session and a machine', async () => {
        const flash = '["deepseek-official","deepseek-flash"]'
        const options = {
            availableModels: [
                { modelId: flash, name: 'DeepSeek-V41-Flash' },
                { modelId: '["deepseek-official","deepseek-v4-pro"]', name: 'DeepSeek-V4-Pro' }
            ],
            currentModelId: flash,
            currentEffort: '2',
            effortOptions: [{ value: '', name: 'Provider default' }, { value: '2', name: 'High' }]
        }
        const now = vi.spyOn(Date, 'now').mockReturnValue(dshCapabilities.capabilities.fetchedAt)
        try {
            await expect(getDshCapabilities(options)).resolves.toEqual(dshCapabilities)
            vi.mocked(listDshModelsForMachine).mockResolvedValueOnce({ success: true, ...options })
            await expect(getMachineAgentCapabilities('dsh')).resolves.toEqual(dshCapabilities)
        } finally {
            now.mockRestore()
        }
    })

    it('does not invent permission or execution choices if the machine probe fails', async () => {
        vi.mocked(listDshModelsForMachine).mockResolvedValueOnce({ success: false, error: 'offline' })
        await expect(getMachineAgentCapabilities('dsh')).resolves.toMatchObject({
            success: false,
            capabilities: { models: [], permissionModes: [], executionModes: [], currentExecutionMode: null }
        })
    })
})

describe('Stage 0 capabilities parsers & streaming primitives', () => {
    it('parses agy mcp list and plugin list output', () => {
        const mcp = parseAgyMcpListOutput(`
NAME         TYPE   STATUS   COMMAND/URL
context7     stdio  enabled  cmd /c npx -y @upstash/context7-mcp
playwright   stdio  enabled  cmd /c npx -y @playwright/mcp@latest
windows-mcp  stdio  disabled uvx windows-mcp
`)
        expect(mcp).toEqual([
            { name: 'context7', type: 'stdio', status: 'enabled' },
            { name: 'playwright', type: 'stdio', status: 'enabled' },
            { name: 'windows-mcp', type: 'stdio', status: 'disabled' }
        ])

        const plugins = parseAgyPluginListOutput(`
Installed plugins:
- gdrive (enabled, 0.0.11)
    Source:     antigravity-plugins-official
    Components: 1 skill
- usage-monitor (enabled, 1.5.8)
    Components: 1 MCP server
`)
        expect(plugins).toEqual([
            { name: 'gdrive', status: 'enabled', version: '0.0.11', source: 'antigravity-plugins-official', components: '1 skill' },
            { name: 'usage-monitor', status: 'enabled', version: '1.5.8', components: '1 MCP server' }
        ])
    })

    it('parses codex login status, device-auth, and mcp list safely', () => {
        expect(parseCodexLoginStatusOutput('Logged in using ChatGPT\n', 0)).toMatchObject({
            ok: true,
            supportsDeviceAuth: true
        })
        expect(parseCodexLoginStatusOutput('Not logged in\n', 1)).toMatchObject({
            ok: false,
            supportsDeviceAuth: true
        })
        expect(parseCodexDeviceAuthOutput('Open https://auth.openai.com/codex/device and enter code ABCD-1234')).toEqual({
            verificationUrl: 'https://auth.openai.com/codex/device',
            userCode: 'ABCD-1234'
        })
        expect(parseCodexMcpListOutput('Name   Status\ncontext7   enabled\n')).toEqual([
            { name: 'context7', status: 'enabled' }
        ])
    })

    it('caches probes within TTL and refreshes on demand', async () => {
        let calls = 0
        const cache = createTtlCache<number>(60_000)
        expect(await cache.get(async () => ++calls)).toBe(1)
        expect(await cache.get(async () => ++calls)).toBe(1)
        expect(await cache.get(async () => ++calls, { refresh: true })).toBe(2)
    })

    it('builds agy headless args with execution mode and sandbox', () => {
        const args = buildAgyHeadlessArgs({
            model: 'gemini-3.5-pro',
            effort: 'xhigh',
            mode: 'auto',
            sandbox: true,
            permissionMode: 'always-proceed'
        })
        expect(args).toContain('--mode')
        expect(args).toContain('auto')
        expect(args).toContain('--effort')
        expect(args).toContain('xhigh')
        expect(args).toContain('--sandbox')
        expect(args).toContain('--dangerously-skip-permissions')
    })

    it('emits ACTIVE tool status and live planner snapshots before DONE', () => {
        const activeTool = parseAgyNdjsonLine(JSON.stringify({
            event: 'step_update',
            step_update: {
                conversation_id: 'conv-1',
                step_index: 3,
                state: 'ACTIVE',
                step_type: 'tool',
                tool_name: 'run_command',
                tool_info: { name: 'run_command', parameters: { CommandLine: 'echo hi' } }
            }
        }))
        expect(activeTool.kind).toBe('tool')
        if (activeTool.kind === 'tool') {
            expect(activeTool.isDone).toBe(false)
            expect(activeTool.entry.status).toBe('ACTIVE')
        }

        const acc = new AgyPlannerAccumulator()
        expect(acc.feedDelta(2, 'Hello ', false)).toBeNull()
        expect(acc.snapshot(2)).toMatchObject({ status: 'ACTIVE', content: 'Hello ' })
        expect(acc.feedDelta(2, 'world', true)).toMatchObject({ status: 'DONE', content: 'Hello world' })
    })
})
