import { describe, expect, test } from 'bun:test'
import {
    AgentConfigDescriptorSchema,
    getAgentConfigDescriptor,
    getBuiltinAgentConfigDescriptors,
    resolveHapiYoloPermissionMode
} from './agentConfig'

describe('agent config descriptors', () => {
    test('exposes model-dependent Antigravity effort at creation and during a session', () => {
        expect(getAgentConfigDescriptor('agy').fields).toContainEqual({
            id: 'effort', section: 'effort', kind: 'select', optionSource: 'model', availability: 'both'
        })
    })

    test('exposes the five Codex fields with their intended placements', () => {
        const descriptor = getAgentConfigDescriptor('codex')
        expect(descriptor.fields.map((field) => [field.id, field.section])).toEqual([
            ['model', 'model'],
            ['effort', 'effort'],
            ['permission', 'permission'],
            ['serviceTier', 'settings'],
            ['collaborationMode', 'settings']
        ])
    })

    test('DSH lets users select the model and effort while the agent manages permissions', () => {
        const descriptor = getAgentConfigDescriptor('dsh')
        expect(descriptor.fields.map((field) => [field.id, field.kind, field.availability])).toEqual([
            ['model', 'select', 'both'],
            ['effort', 'select', 'both'],
            ['permission', 'status', 'managed']
        ])
        expect(descriptor.fields.find(field => field.id === 'permission')?.optionSource).toBeUndefined()
    })

    test('maps HAPI YOLO to each supported agent native permission mode', () => {
        expect(resolveHapiYoloPermissionMode('agy')).toBe('always-proceed')
        expect(resolveHapiYoloPermissionMode('codex')).toBe('yolo')
        expect(resolveHapiYoloPermissionMode('dsh')).toBeNull()
    })

    test('validates descriptors received from a runner', () => {
        expect(AgentConfigDescriptorSchema.safeParse({
            flavor: 'example-agent',
            fields: [{
                id: 'model',
                section: 'model',
                kind: 'grouped-select',
                optionSource: 'directory',
                availability: 'both'
            }]
        }).success).toBe(true)
    })

    test('every builtin descriptor validates and carries a permission field', () => {
        const descriptors = getBuiltinAgentConfigDescriptors()
        expect(descriptors.map((d) => d.flavor)).toEqual(['agy', 'codex', 'dsh'])
        for (const descriptor of descriptors) {
            expect(AgentConfigDescriptorSchema.safeParse(descriptor).success).toBe(true)
            expect(descriptor.fields.some((field) => field.id === 'permission')).toBe(true)
        }
    })
})

test('runner capabilities carry descriptors for every built-in agent', async () => {
    const { RUNNER_CAPABILITIES } = await import('./runnerCapabilities')
    expect(RUNNER_CAPABILITIES.agentConfigs.map((descriptor) => descriptor.flavor)).toEqual(['agy', 'codex', 'dsh'])
})
