import { describe, expect, it } from 'bun:test'
import type { Session } from '../sync/syncEngine'
import { Store } from '../store'
import { FcmNotificationChannel } from '../fcm/fcmNotificationChannel'
import { AndroidRelayService } from '../fcm/androidRelayService'
import { decryptEnvelope } from '../push-native/envelope'
import type { EncryptedPushRequest } from '../push-native/transport'
import { composeInputRequestNotification } from './inputRequest'

const session: Session = {
    id: 'session-input', namespace: 'default', active: true,
    seq: 1, createdAt: 0, updatedAt: 0, activeAt: 0,
    metadataVersion: 0, agentStateVersion: 0, thinking: false, thinkingAt: 0,
    model: null, modelReasoningEffort: null, effort: null, serviceTier: null,
    metadata: { flavor: 'codex', name: '查看 PR #1842 的改动', path: '/project', host: 'test' },
    agentState: { requests: {
        'request-input': { tool: 'request_user_input', toolCallId: 'not-the-request-id', arguments: {
            threadId: 'private-thread', questions: [{ id: 'scope', question: '需要检查安全性吗？' },
                { id: 'tests', question: '需要补测试吗？' }]
        } },
        'request-approval': { tool: 'Bash', arguments: { command: 'echo second' } }
    } }
}
const expected = composeInputRequestNotification(session)!

describe('input-request notification channels', () => {
    it('preserves the summary, type and routing through encrypted android delivery', async () => {
        const store = new Store(':memory:')
        try {
            const key = Buffer.alloc(32, 1)
            store.fcm.upsertDevice(session.namespace, { token: 'device-token', deviceId: 'device-1',
                platform: 'phone', pushKey: key.toString('base64') })
            const requests: EncryptedPushRequest[] = []
            const transport = { async send(request: EncryptedPushRequest) {
                requests.push(request)
                return 'sent' as const
            } }
            const channel = new FcmNotificationChannel(
                new AndroidRelayService(transport, store),
                { sendToast: async () => 1 } as never,
                { hasVisibleConnection: () => true } as never
            )
            const ctx = { nativeGate: { sent: false } }
            await channel.sendPermissionRequest(session, ctx)
            expect(ctx.nativeGate.sent).toBe(true)
            expect(requests).toHaveLength(1)
            const { tag: _tag, ...data } = expected
            expect(JSON.parse(decryptEnvelope(key, requests[0].envelope))).toEqual({ ...data, contractVersion: '1' })
            expect(requests[0].priority).toBe(10)
            expect(requests[0].collapseId).toBeUndefined()
        } finally {
            store.close()
        }
    })
})
