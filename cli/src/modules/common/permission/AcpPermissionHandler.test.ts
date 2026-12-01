import { describe, expect, it } from 'vitest'
import type { AgentState } from '@/api/types'
import type { PermissionRequest, PermissionResponse } from '@/agent/types'
import { AcpPermissionHandler } from './AcpPermissionHandler'

async function respond(kinds: Array<PermissionRequest['options'][number]['kind']>, decision: string, oneShotOnly = true) {
    let incoming!: (request: PermissionRequest) => void
    let answer!: (response: unknown) => Promise<void>
    let state: AgentState = {}
    const responses: PermissionResponse[] = []
    const client = {
        rpcHandlerManager: { registerHandler: (_method: string, handler: typeof answer) => { answer = handler } },
        updateAgentState: (update: (state: AgentState) => AgentState) => { state = update(state) }
    }
    const backend = {
        onPermissionRequest: (handler: typeof incoming) => { incoming = handler },
        respondToPermission: async (_session: string, _request: PermissionRequest, response: PermissionResponse) => { responses.push(response) }
    }
    new AcpPermissionHandler(client as never, backend as never, () => undefined, { oneShotOnly })
    incoming({ id: 'request', sessionId: 'native', toolCallId: 'call', title: 'dangerous_exec',
        options: kinds.map(kind => ({ kind, optionId: kind, name: kind })) })
    await answer({ id: 'request', approved: decision.startsWith('approved'), decision })
    return responses
}

describe('DSH one-shot ACP permissions', () => {
    it('selects allow_once even when allow_always is offered first', async () => {
        expect(await respond(['allow_always', 'allow_once'], 'approved')).toEqual([{ outcome: 'selected', optionId: 'allow_once' }])
    })
    it('cancels when allowing once would require granting permanent permission', async () => {
        expect(await respond(['allow_always'], 'approved')).toEqual([{ outcome: 'cancelled' }])
    })
    it('never turns a denial into the first available allow option', async () => {
        expect(await respond(['allow_always', 'allow_once'], 'denied')).toEqual([{ outcome: 'cancelled' }])
        expect(await respond(['allow_once', 'reject_once'], 'denied')).toEqual([{ outcome: 'selected', optionId: 'reject_once' }])
    })
    it('does not accept session-wide approval on the one-shot DSH path', async () => {
        expect(await respond(['allow_always', 'allow_once'], 'approved_for_session')).toEqual([{ outcome: 'cancelled' }])
    })
    it('preserves the existing mapping for other ACP agents', async () => {
        expect(await respond(['allow_always'], 'approved', false)).toEqual([{ outcome: 'selected', optionId: 'allow_always' }])
    })
})
