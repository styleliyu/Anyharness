import {
    HAPI_SESSION_EXPORT_SCHEMA_VERSION,
    SESSION_EXPORT_MAX_BYTES,
    SESSION_EXPORT_MESSAGE_LIMIT,
    type HapiSessionExport,
    type HapiSessionExportResult
} from '@hapi/protocol/sessionExport'
import type { AttachmentMetadata, DecryptedMessage, Metadata, Session } from '@hapi/protocol/types'
import {
    isClaudeChatVisibleMessage,
    isRedundantGoalStatusEventContent,
    unwrapRoleWrappedRecordEnvelope
} from '@hapi/protocol/messages'
import { isObject, HarnessInputConfigurationSchema, type HarnessConfigSnapshot } from '@hapi/protocol'
import type {
    MessageContextResponse,
    MessageDeliveryMode,
    MessagesResponse,
    QueuedStateResponse
} from '@hapi/protocol/apiTypes'
import type { Server } from 'socket.io'
import { randomUUID } from 'node:crypto'
import type { Store, CancelQueuedMessageResult } from '../store'
import { EventPublisher } from './eventPublisher'
import { hasControlledQueue, QueueControlError } from './queueControlService'

type StoredMessageForDelivery = ReturnType<Store['messages']['getMessages']>[number]
type MessagePosition = { at: number; seq: number }

// Search jumps only need a compact render window around the hit. Keeping this
// bounded to 41 rows avoids transferring large historical attachments and
// tool payloads that are unrelated to the selected message; normal scrolling
// can request older pages when the user needs more context.
const MESSAGE_CONTEXT_BEFORE_LIMIT = 20
const MESSAGE_CONTEXT_AFTER_LIMIT = 20
/**
 * localId prefix for peer submissions (`hapi ping-peer` / MCP `ping_peer`).
 * Excludes peer rows from the session-end synthetic sweep so their invocation
 * timestamps reflect real runtime consumption and unconsumed rows remain
 * replayable. Shared with the CLI sender.
 */
export const PEER_MESSAGE_LOCAL_ID_PREFIX = 'ping-peer-'

function messagePosition(message: StoredMessageForDelivery): MessagePosition {
    return {
        at: message.invokedAt ?? message.createdAt,
        seq: message.seq
    }
}

function comparePosition(a: MessagePosition, b: MessagePosition): number {
    return a.at !== b.at ? a.at - b.at : a.seq - b.seq
}

function isWebVisibleStoredMessage(message: StoredMessageForDelivery): boolean {
    return !isRedundantGoalStatusEventContent(message.content)
}

function toDecryptedMessage(message: StoredMessageForDelivery): DecryptedMessage {
    return {
        id: message.id,
        seq: message.seq,
        ...(message.contentRevision ? { contentRevision: message.contentRevision } : {}),
        localId: message.localId,
        content: message.content,
        createdAt: message.createdAt,
        invokedAt: message.invokedAt,
        scheduledAt: message.scheduledAt,
        ...(message.queueHeld ? { queueHeld: true as const } : {}),
        ...(message.queueMode ? { queueMode: message.queueMode } : {}),
        ...(message.deliveryState ? { deliveryState: message.deliveryState } : {}),
        ...(message.deliveryPending ? { deliveryPending: true as const } : {})
    }
}

function toVisibleDecryptedMessages(messages: StoredMessageForDelivery[]): DecryptedMessage[] {
    return messages.filter(isWebVisibleStoredMessage).map(toDecryptedMessage)
}

function jsonByteLength(value: unknown): number {
    const json = JSON.stringify(value)
    return json === undefined ? Number.MAX_SAFE_INTEGER : Buffer.byteLength(json, 'utf8')
}

function estimateSessionExportBytes(
    session: Session,
    exportedAt: number,
    messages: StoredMessageForDelivery[]
): number {
    const prefix = JSON.stringify({
        schemaVersion: HAPI_SESSION_EXPORT_SCHEMA_VERSION,
        exportedAt,
        session
    })
    if (prefix === undefined) {
        return Number.MAX_SAFE_INTEGER
    }

    const messageBytes = messages.reduce(
        (total, message, index) => total + jsonByteLength(toDecryptedMessage(message)) + (index > 0 ? 1 : 0),
        0
    )
    return Buffer.byteLength(prefix.slice(0, -1), 'utf8')
        + Buffer.byteLength(',"messages":[', 'utf8')
        + messageBytes
        + Buffer.byteLength(']}', 'utf8')
}

function isQueuedUserMessage(message: StoredMessageForDelivery): boolean {
    const record = unwrapRoleWrappedRecordEnvelope(message.content)
    return record?.role === 'user' && message.invokedAt === null
}

function isExportVisibleStoredMessage(message: StoredMessageForDelivery): boolean {
    if (!isWebVisibleStoredMessage(message) || isQueuedUserMessage(message)) {
        return false
    }

    const record = unwrapRoleWrappedRecordEnvelope(message.content)
    if (record?.role !== 'agent') {
        return true
    }

    if (!isObject(record.content) || record.content.type !== 'output') {
        return true
    }

    const data = isObject(record.content.data) ? record.content.data : null
    if (!data) {
        return true
    }

    if (Boolean(data.isMeta) || Boolean(data.isCompactSummary)) {
        return false
    }

    return isClaudeChatVisibleMessage({ type: data.type, subtype: data.subtype })
}

function getNormalizedDeliveryMode(
    metadata: unknown,
    requestedDeliveryMode: MessageDeliveryMode | undefined,
    scheduledAt: number | null | undefined
): MessageDeliveryMode {
    if (requestedDeliveryMode !== 'steer' || scheduledAt != null) {
        return 'queue'
    }

    return isObject(metadata) && metadata.flavor === 'pi' ? 'steer' : 'queue'
}

/**
 * Native steer is scoped to the Pi turn active at the initial live emit. Once
 * a durable row is delivered through reconnect, backfill, a clear gate, or a
 * scheduled scan, that turn identity is no longer provable. Preserve stored
 * provenance for Web diagnostics, but make deferred CLI delivery an ordinary
 * queue item so it cannot steer a later generation.
 */
export type RetryIndeterminateMessageResult =
    | { status: 'retried'; localId: string }
    | { status: 'already-queued'; localId: string | null }
    | { status: 'retry-unavailable'; localId: string }
    | { status: 'invoked'; message: DecryptedMessage }
    | { status: 'not-found' }

function contentForDeferredDelivery(content: unknown): unknown {
    if (!isObject(content) || content.role !== 'user' || !isObject(content.meta)) {
        return content
    }
    if (content.meta.deliveryMode !== 'steer') return content
    return {
        ...content,
        meta: {
            ...content.meta,
            deliveryMode: 'queue' as const
        }
    }
}

export class MessageService {
    /** One scheduled-matured SSE per localId per hub process (cleared on cancel/consume paths here). */
    private readonly scheduledMatureNotifiedLocalIds = new Set<string>()
    private readonly activeIndeterminateRetries = new Set<string>()

    constructor(
        private readonly store: Store,
        private readonly io: Server,
        private readonly publisher: EventPublisher,
        private readonly onSessionActivity?: (sessionId: string, updatedAt: number) => void,
        private readonly queueReady?: (sessionId: string) => boolean,
        private readonly queueTarget?: (sessionId: string) => string | undefined
    ) {
    }

    private controlled(sessionId: string): boolean {
        return hasControlledQueue(this.store.sessions.getSession(sessionId))
    }

    private deliveryRoom(sessionId: string): string {
        if (!this.controlled(sessionId)) return `session:${sessionId}`
        const target = this.queueTarget?.(sessionId)
        if (!target) throw new QueueControlError('control_unsettled', this.store.sessions.getSession(sessionId)?.queueControl)
        return target
    }

    private queueGated(sessionId: string): boolean {
        const session = this.store.sessions.getSession(sessionId)
        const task = session ? this.store.harness.taskForSession(session.namespace, sessionId) : null
        if (task?.control && task.control.phase !== 'synced') return true
        if (!this.controlled(sessionId)) return false
        return this.store.sessions.getSession(sessionId)?.queueControl?.phase !== 'synced'
            || this.queueReady?.(sessionId) !== true
    }

    private canDeliver(sessionId: string, message: StoredMessageForDelivery): boolean {
        return !this.queueGated(sessionId) && (!this.controlled(sessionId) || (!message.queueHeld
            && !message.deliveryPending && !message.deliveryState && message.invokedAt === null))
    }

    private noteDispatch(sessionId: string, message: StoredMessageForDelivery): void {
        if (this.controlled(sessionId) && message.localId) {
            this.store.messages.setMessagesDeliveryState(sessionId, [message.localId], 'dispatching')
        }
    }

    /** Restore positively retained rows while the runtime's prepare fence is closed. */
    restoreHeldMessages(sessionId: string, present: Set<string>): void {
        for (const msg of this.store.messages.getUninvokedLocalMessages(sessionId)) {
            if (msg.scheduledAt !== null && msg.scheduledAt > Date.now()) continue
            if (!msg.queueHeld || !msg.queueMode || (msg.deliveryState && !msg.deliveryPending) || !msg.localId || present.has(msg.localId)) continue
            this.noteDispatch(sessionId, msg)
            this.io.of('/cli').to(this.deliveryRoom(sessionId)).emit('update', {
                id: msg.id, seq: msg.seq, createdAt: msg.createdAt,
                body: { t: 'new-message', sid: sessionId, message: toDecryptedMessage(msg) }
            })
        }
    }

    confirmRuntimeConsumed(sessionId: string, localIds: string[]): void {
        const states = this.store.messages.getLocalMessageStates(sessionId, localIds)
        const confirmed = states.filter(row => row.invokedAt === null).map(row => row.localId)
        if (!confirmed.length) return
        const invokedAt = Date.now()
        this.store.messages.markMessagesInvoked(sessionId, confirmed, invokedAt)
        this.publisher.emit({ type: 'messages-consumed', sessionId, localIds: confirmed, invokedAt })
    }

    private forgetScheduledMatureNotified(localIds: Iterable<string>): void {
        for (const localId of localIds) {
            this.scheduledMatureNotifiedLocalIds.delete(localId)
        }
    }

    private recordConsumedAcknowledgement(
        sessionId: string,
        localId: string,
    ): CancelQueuedMessageResult {
        const invokedAt = Date.now()
        this.store.messages.markMessagesInvoked(sessionId, [localId], invokedAt)
        this.publisher.emit({ type: 'messages-consumed', sessionId, localIds: [localId], invokedAt })
        const settled = this.store.messages.lookupQueuedMessage(sessionId, localId)
        return settled.status === 'invoked'
            ? settled
            : { status: 'cancelled', localId }
    }

    getMessages(sessionId: string, limit: number = 200): DecryptedMessage[] {
        const stored = this.store.messages.getMessages(sessionId, limit)
        return toVisibleDecryptedMessages(stored)
    }

    getMessageContext(sessionId: string, messageId: string): MessageContextResponse | null {
        const target = this.store.messages.getMessageById(sessionId, messageId)
        if (!target) {
            return null
        }

        const targetPosition = messagePosition(target)
        const before = this.store.messages.getMessagesByPosition(
            sessionId,
            MESSAGE_CONTEXT_BEFORE_LIMIT,
            targetPosition
        )
        const snapshotHead = this.store.messages.getNewestMessagePosition(sessionId)
        const after = this.store.messages.getMessagesAfterPosition(
            sessionId,
            MESSAGE_CONTEXT_AFTER_LIMIT,
            targetPosition,
            snapshotHead ?? undefined
        )
        // Keep pending local prompts visible when a cold client opens a
        // historical result. They are intentionally out-of-band: pending
        // rows must not change the bounded context's pagination cursor.
        const queued = this.store.messages.getUninvokedLocalMessages(sessionId)
        const contextRows = [...new Map(
            [...before, target, ...after, ...queued].map((message) => [message.id, message])
        ).values()].sort((a, b) => comparePosition(messagePosition(a), messagePosition(b)))
        const oldest = before[0] ?? target
        const oldestPosition = messagePosition(oldest)

        return {
            messages: toVisibleDecryptedMessages(contextRows),
            targetMessageId: messageId,
            page: {
                epoch: this.store.messages.getMessageEpoch(sessionId),
                nextBeforeSeq: oldestPosition.seq,
                nextBeforeAt: oldestPosition.at,
                snapshotHeadSeq: snapshotHead?.seq ?? null,
                snapshotHeadAt: snapshotHead?.at ?? null,
                hasMore: this.store.messages.getMessagesByPosition(sessionId, 1, oldestPosition).length > 0
            }
        }
    }

    getQueuedState(sessionId: string, localIds: string[]): QueuedStateResponse {
        const states = this.store.messages.getLocalMessageStates(sessionId, localIds)
        const dispatchingLocalIds = states.filter(state => state.invokedAt === null && state.deliveryState === 'dispatching').map(state => state.localId)
        return {
            ...(this.controlled(sessionId) ? { heldLocalIds: this.store.messages.getUninvokedLocalMessages(sessionId)
                .filter(row => row.queueHeld && row.localId && localIds.includes(row.localId)).map(row => row.localId!) } : {}),
            ...(dispatchingLocalIds.length ? { dispatchingLocalIds } : {}),
            queuedLocalIds: states
                .filter((state) => state.invokedAt === null && state.deliveryState !== 'indeterminate' && state.deliveryState !== 'dispatching')
                .map((state) => state.localId),
            indeterminateLocalIds: states
                .filter((state) => state.invokedAt === null && (state.deliveryState === 'indeterminate' || state.deliveryState === 'dispatching'))
                .map((state) => state.localId),
            invokedLocalMessages: states.flatMap((state) => state.invokedAt === null
                ? []
                : [{ localId: state.localId, invokedAt: state.invokedAt }])
        }
    }

    getSessionExport(
        sessionId: string,
        session: Session,
        options: { force?: boolean } = {}
    ): HapiSessionExportResult {
        const storedMessages = this.store.messages.getAllMessages(sessionId)
            .filter(isExportVisibleStoredMessage)
            .sort((a, b) => {
                const aAt = a.invokedAt ?? a.createdAt
                const bAt = b.invokedAt ?? b.createdAt
                return aAt !== bAt ? aAt - bAt : a.seq - b.seq
            })

        const exportedAt = Date.now()
        const estimatedBytes = estimateSessionExportBytes(session, exportedAt, storedMessages)
        if (estimatedBytes > SESSION_EXPORT_MAX_BYTES) {
            return {
                type: 'too-large',
                count: storedMessages.length,
                estimatedBytes,
                maxBytes: SESSION_EXPORT_MAX_BYTES
            }
        }

        if (!options.force && storedMessages.length > SESSION_EXPORT_MESSAGE_LIMIT) {
            return {
                type: 'warning',
                count: storedMessages.length,
                limit: SESSION_EXPORT_MESSAGE_LIMIT,
                estimatedBytes
            }
        }

        return {
            type: 'success',
            payload: {
                schemaVersion: HAPI_SESSION_EXPORT_SCHEMA_VERSION,
                exportedAt,
                session,
                messages: storedMessages.map(toDecryptedMessage)
            }
        }
    }

    getMessagesPage(
        sessionId: string,
        options: {
            limit: number
            before?: MessagePosition | null
            after?: MessagePosition | null
            until?: MessagePosition | null
            epoch?: number | null
        }
    ): MessagesResponse {
        const epoch = this.store.messages.getMessageEpoch(sessionId)
        if (options.after) {
            if (options.epoch !== undefined && options.epoch !== null && options.epoch !== epoch) {
                return this.getLatestOrBeforeMessagesPage(sessionId, options.limit, null, epoch, true)
            }
            return this.getAfterMessagesPage(
                sessionId,
                options.limit,
                options.after,
                options.until ?? null,
                epoch
            )
        }
        return this.getLatestOrBeforeMessagesPage(
            sessionId,
            options.limit,
            options.before ?? null,
            epoch,
            false
        )
    }

    private getLatestOrBeforeMessagesPage(
        sessionId: string,
        limit: number,
        requestedBefore: MessagePosition | null,
        epoch: number,
        reset: boolean
    ): MessagesResponse {
        const direction = requestedBefore ? 'before' as const : 'latest' as const
        const snapshotHead = this.store.messages.getNewestMessagePosition(sessionId)
        let before = requestedBefore ?? undefined
        let pageRows = this.store.messages.getMessagesByPosition(sessionId, limit, requestedBefore ?? undefined)

        // Latest-page request (no cursor): also include uninvoked local user messages
        // out-of-band, so refresh / secondary clients can still see queued rows even
        // when their position key (createdAt) places them outside the latest page.
        // The cursor stays anchored to pageRows so out-of-band rows don't affect
        // pagination of older pages.
        let queuedRows = requestedBefore === null
            ? this.store.messages.getUninvokedLocalMessages(sessionId)
            : []

        let byId = new Map<string, typeof pageRows[number]>()
        for (const row of pageRows) byId.set(row.id, row)
        for (const row of queuedRows) byId.set(row.id, row)

        let stored = [...byId.values()].sort((a, b) => {
            const at = (a.invokedAt ?? a.createdAt) - (b.invokedAt ?? b.createdAt)
            return at !== 0 ? at : a.seq - b.seq
        })

        let messages = toVisibleDecryptedMessages(stored)

        // The cursor is the oldest row in the actual position-ordered page (pageRows[0]).
        // Out-of-band queued rows are not part of the cursor — they are pinned to
        // every latest-page response.
        let oldest = pageRows[0] ?? null
        let oldestSeq: number | null = oldest?.seq ?? null
        let oldestPositionAt: number | null = oldest
            ? oldest.invokedAt ?? oldest.createdAt
            : null

        let hasMore = oldestSeq !== null && oldestPositionAt !== null
            && this.store.messages.getMessagesByPosition(
                sessionId,
                1,
                { at: oldestPositionAt, seq: oldestSeq }
            ).length > 0

        while (messages.length === 0 && hasMore && oldestSeq !== null && oldestPositionAt !== null) {
            before = { at: oldestPositionAt, seq: oldestSeq }
            pageRows = this.store.messages.getMessagesByPosition(sessionId, limit, before)
            queuedRows = []

            byId = new Map<string, typeof pageRows[number]>()
            for (const row of pageRows) byId.set(row.id, row)
            for (const row of queuedRows) byId.set(row.id, row)

            stored = [...byId.values()].sort((a, b) => {
                const at = (a.invokedAt ?? a.createdAt) - (b.invokedAt ?? b.createdAt)
                return at !== 0 ? at : a.seq - b.seq
            })
            messages = toVisibleDecryptedMessages(stored)

            oldest = pageRows[0] ?? null
            oldestSeq = oldest?.seq ?? null
            oldestPositionAt = oldest
                ? oldest.invokedAt ?? oldest.createdAt
                : null
            hasMore = oldestSeq !== null && oldestPositionAt !== null
                && this.store.messages.getMessagesByPosition(
                    sessionId,
                    1,
                    { at: oldestPositionAt, seq: oldestSeq }
                ).length > 0
        }

        return {
            messages,
            page: {
                ...(direction === 'latest' ? { readThroughRevision: this.store.sessions.getSession(sessionId)?.contentRevision ?? 0 } : {}),
                direction,
                limit,
                epoch,
                reset,
                nextBeforeSeq: oldestSeq,
                nextBeforeAt: oldestPositionAt,
                nextAfterSeq: null,
                nextAfterAt: null,
                snapshotHeadSeq: snapshotHead?.seq ?? null,
                snapshotHeadAt: snapshotHead?.at ?? null,
                hasMore
            }
        }
    }

    private getAfterMessagesPage(
        sessionId: string,
        limit: number,
        after: MessagePosition,
        requestedUntil: MessagePosition | null,
        epoch: number
    ): MessagesResponse {
        const currentHead = this.store.messages.getNewestMessagePosition(sessionId)
        const snapshotHead = currentHead && requestedUntil
            ? (comparePosition(requestedUntil, currentHead) <= 0 ? requestedUntil : currentHead)
            : requestedUntil ?? currentHead

        const atCurrentHead = !currentHead || (snapshotHead !== null && comparePosition(snapshotHead, currentHead) === 0)
        const readThroughRevision = atCurrentHead ? this.store.sessions.getSession(sessionId)?.contentRevision ?? 0 : undefined
        if (!snapshotHead || comparePosition(snapshotHead, after) <= 0) {
            return {
                messages: [],
                page: {
                    readThroughRevision,
                    direction: 'after',
                    limit,
                    epoch,
                    reset: false,
                    nextBeforeSeq: null,
                    nextBeforeAt: null,
                    nextAfterSeq: after.seq,
                    nextAfterAt: after.at,
                    snapshotHeadSeq: snapshotHead?.seq ?? null,
                    snapshotHeadAt: snapshotHead?.at ?? null,
                    hasMore: false
                }
            }
        }

        const pageRows = this.store.messages.getMessagesAfterPosition(
            sessionId,
            limit,
            after,
            snapshotHead
        )
        const last = pageRows[pageRows.length - 1] ?? null
        const nextAfter = last ? messagePosition(last) : snapshotHead
        const hasMore = last !== null && comparePosition(nextAfter, snapshotHead) < 0

        return {
            messages: toVisibleDecryptedMessages(pageRows),
            page: {
                ...(!hasMore && readThroughRevision !== undefined ? { readThroughRevision } : {}),
                direction: 'after',
                limit,
                epoch,
                reset: false,
                nextBeforeSeq: null,
                nextBeforeAt: null,
                nextAfterSeq: nextAfter.seq,
                nextAfterAt: nextAfter.at,
                snapshotHeadSeq: snapshotHead.seq,
                snapshotHeadAt: snapshotHead.at,
                hasMore
            }
        }
    }

    /** CLI reconnect backfill — excludes future-scheduled rows so the runner does
     *  not consume them ahead of their scheduled_at.  See messages.ts:getDeliverableMessagesAfter. */
    getDeliverableMessagesAfter(sessionId: string, options: { afterSeq: number; limit: number; now: number; runtimeId?: string }): DecryptedMessage[] {
        if (this.queueGated(sessionId)) return []
        if (this.controlled(sessionId) && options.runtimeId !== this.store.sessions.getSession(sessionId)?.queueControl?.runtimeId) return []
        const stored = this.store.messages.getDeliverableMessagesAfter(
            sessionId,
            options.afterSeq,
            options.now,
            options.limit
        )
        return stored.filter(message => this.canDeliver(sessionId, message)).map(message => {
            this.noteDispatch(sessionId, message)
            return { ...toDecryptedMessage(message), content: contentForDeferredDelivery(message.content) }
        })
    }

    async cancelQueuedMessage(
        sessionId: string,
        messageId: string
    ): Promise<CancelQueuedMessageResult> {
        // Phase 1: look up the row WITHOUT deleting it.
        // This lets us ask the CLI first and only DELETE if the CLI confirms removal.
        const lookup = this.store.messages.lookupQueuedMessage(sessionId, messageId)

        if (lookup.status === 'absent') {
            // Row not found — already cancelled or wrong id.
            return { status: 'cancelled', localId: null }
        }

        if (lookup.status === 'invoked') {
            // DB row already has invoked_at — CLI consumed it before we arrived.
            // Return the full invoked row so the web client can restore authoritative
            // state (with correct invokedAt) instead of a stale queued snapshot.
            return lookup
        }

        // Phase 2: row is still queued. Ask the CLI whether it already shifted the item
        // (race window between collectBatch() shift and messages-consumed ack).
        const { localId, resolvedId, scheduledAt } = lookup
        if (this.controlled(sessionId) && localId && !(scheduledAt !== null && scheduledAt > Date.now())) {
            if (this.queueGated(sessionId)) throw new QueueControlError('control_unsettled', this.store.sessions.getSession(sessionId)?.queueControl)
            const ack = await this.requestCliCancelAck(sessionId, localId, messageId, 500)
            if (ack === 'consumed') return this.recordConsumedAcknowledgement(sessionId, localId)
            if (ack === 'removed') {
                this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
                const after = this.store.messages.lookupQueuedMessage(sessionId, localId)
                if (after.status === 'invoked') return after
                this.publisher.emit({ type: 'message-cancelled', sessionId, messageId, localId })
                return { status: 'cancelled', localId }
            }
            if (lookup.status !== 'indeterminate') {
                this.store.messages.setMessagesDeliveryState(sessionId, [localId], 'indeterminate')
                this.publisher.emit({ type: 'messages-indeterminate', sessionId, localIds: [localId] })
                return { status: 'busy', localId }
            }
            // Explicit discard of an already unknown row remains the existing
            // resolution path below; do not infer consumption from a missing ack.
        }
        const shared = (this.store.sessions.getSession(sessionId)?.metadata as Metadata | null)?.capabilities?.concurrentClients === true
        const connected = (this.io.of('/cli').adapter.rooms.get(`session:${sessionId}`)?.size ?? 0) > 0
        if (shared && localId && !connected && (scheduledAt === null || scheduledAt <= Date.now())) {
            // A shared worker keeps running through hub outages. Offline does
            // not mean its native queue is empty; never claim cancellation.
            if (localId) {
                this.store.messages.setMessagesDeliveryState(sessionId, [localId], 'indeterminate')
                this.publisher.emit({ type: 'messages-indeterminate', sessionId, localIds: [localId] })
            }
            return { status: 'busy', localId }
        }
        const isDispatching = lookup.status === 'dispatching'
        const isIndeterminate = lookup.status === 'indeterminate'

        if (!localId) {
            // No localId — row exists but has no cancel path; treat as cancelled.
            this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
            this.publisher.emit({ type: 'message-cancelled', sessionId, messageId })
            return { status: 'cancelled', localId: null }
        }

        // A live dispatch is not cancellable by timeout. Convert it to the
        // durable unknown state and require a second explicit resolution.
        if (isDispatching) {
            const ackResult = await this.requestCliCancelAck(sessionId, localId, messageId, 500)
            if (ackResult === 'consumed') {
                return this.recordConsumedAcknowledgement(sessionId, localId)
            }
            // The native request may have reached the agent while the cancel
            // round-trip was pending. Never delete a live dispatch; hold it as
            // unknown and let the user explicitly retry or discard afterwards.
            const changed = this.store.messages.setMessagesDeliveryState(sessionId, [localId], 'indeterminate')
            if (changed === 0) {
                const settled = this.store.messages.lookupQueuedMessage(sessionId, resolvedId)
                if (settled.status === 'invoked') return settled
                if (settled.status === 'absent') return { status: 'cancelled', localId }
            } else {
                this.publisher.emit({ type: 'messages-indeterminate', sessionId, localIds: [localId] })
            }
            return { status: 'busy', localId }
        }

        // An indeterminate steer is never converted to invoked by a cancel
        // timeout. Explicit cancel resolves it by discarding the durable row;
        // an online CLI still gets a chance to remove its held reservation.
        if (isIndeterminate) {
            const roomName = `session:${sessionId}`
            const cliCount = this.io.of('/cli').adapter.rooms.get(roomName)?.size ?? 0
            const ackResult = cliCount > 0
                ? await this.requestCliCancelAck(sessionId, localId, messageId, 500)
                : 'timeout' as const
            if (ackResult === 'consumed') {
                return this.recordConsumedAcknowledgement(sessionId, localId)
            }
            if (ackResult === 'in-flight' || ackResult === 'indeterminate' || (ackResult === 'timeout' && cliCount > 0)
                || (shared && ackResult !== 'removed')) {
                return { status: 'busy', localId }
            }
            this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
            const recheck = this.store.messages.lookupQueuedMessage(sessionId, resolvedId)
            if (recheck.status === 'invoked') {
                // The steer won the race while the cancel ACK was in flight;
                // never broadcast cancellation over a delivered row.
                return recheck
            }
            if (recheck.status !== 'absent') {
                return { status: 'busy', localId }
            }
            this.publisher.emit({ type: 'message-cancelled', sessionId, messageId, localId })
            return { status: 'cancelled', localId }
        }

        // Phase 2b: future-scheduled messages were never emitted to the CLI, so they
        // are not in the CLI's in-memory queue. Asking the CLI whether it can remove
        // the item would always return 'not-found', forcing an unnecessary
        // indeterminate state. Short-circuit: delete the row directly without a CLI
        // ack round-trip.
        //
        // Single event loop turn: the scheduledAt > now check and the
        // deleteQueuedMessageById call execute atomically with no await between
        // them, so the offline-CLI path's re-check pattern is unnecessary here.
        // The offline path needs the re-check because it awaits the
        // markInvoked between the lookup and the delete.
        const now = Date.now()
        if (scheduledAt !== null && scheduledAt > now) {
            this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
            this.forgetScheduledMatureNotified([localId])
            this.publisher.emit({
                type: 'message-cancelled',
                sessionId,
                messageId,
                localId,
            })
            return { status: 'cancelled', localId }
        }

        // Phase 2a: if no CLI socket is currently in the session room, the CLI is
        // offline and there is nobody to ack with.  Delete the row immediately so a
        // later CLI reconnect cannot pick it up via seq-backfill and re-enqueue the
        // cancelled message.
        //
        // TOCTOU note: deleteQueuedMessageById already has an invoked_at IS NULL guard,
        // so if a CLI socket joins between the cliCount read and the DELETE and wins the
        // race by calling markMessagesInvoked first, the DELETE becomes a no-op.
        // We re-read the row after the delete to detect that case and handle it exactly
        // like Race-B (ack returned removed:false).
        const roomName = `session:${sessionId}`
        const cliCount = this.io.of('/cli').adapter.rooms.get(roomName)?.size ?? 0
        if (cliCount === 0) {
            this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
            // Re-check: if CLI joined and invoked the message between our cliCount read
            // and the DELETE, the delete was a no-op and the row now has invoked_at set.
            const recheck = this.store.messages.lookupQueuedMessage(sessionId, resolvedId)
            if (recheck.status === 'invoked') {
                // CLI beat us — treat identically to Race-B (ack returned not-found).
                this.forgetScheduledMatureNotified([localId])
                this.publisher.emit({
                    type: 'messages-consumed',
                    sessionId,
                    localIds: [localId],
                    invokedAt: recheck.message.invokedAt!,
                })
                return recheck
            }
            // Row is gone (absent) — clean cancel.
            this.forgetScheduledMatureNotified([localId])
            this.publisher.emit({
                type: 'message-cancelled',
                sessionId,
                messageId,
                localId,
            })
            return { status: 'cancelled', localId }
        }

        const ackResult = await this.requestCliCancelAck(sessionId, localId, messageId, 500)

        if (ackResult === 'consumed') {
            return this.recordConsumedAcknowledgement(sessionId, localId)
        }
        if (ackResult === 'in-flight' || ackResult === 'indeterminate') {
            // The row is inside an async steer (mid-turn delivery): it can
            // neither be removed nor stamped invoked — the steer's eventual
            // accept/reject decides. Report busy so the caller keeps the row.
            return { status: 'busy', localId }
        }

        if (ackResult === 'not-found' || ackResult === 'timeout') {
            // Neither outcome proves the model consumed the message. The CLI may have
            // reserved it, disconnected, or simply missed the request. Hold the durable
            // row out of automatic replay until a positive consumed ACK arrives or the
            // user explicitly retries/discards it.
            const changed = this.store.messages.setMessagesDeliveryState(sessionId, [localId], 'indeterminate')
            if (changed === 0) {
                const settled = this.store.messages.lookupQueuedMessage(sessionId, resolvedId)
                if (settled.status === 'invoked') return settled
                if (settled.status === 'absent') return { status: 'cancelled', localId }
            } else {
                this.publisher.emit({ type: 'messages-indeterminate', sessionId, localIds: [localId] })
            }
            return { status: 'busy', localId }
        }

        // Phase 3: CLI confirmed removal.  Now DELETE the DB row and broadcast SSE.
        this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
        this.forgetScheduledMatureNotified([localId])
        this.publisher.emit({
            type: 'message-cancelled',
            sessionId,
            messageId
        })

        return { status: 'cancelled', localId }
    }

    async retryIndeterminateMessage(
        sessionId: string,
        messageId: string
    ): Promise<RetryIndeterminateMessageResult> {
        if (this.queueGated(sessionId)) throw new QueueControlError('control_unsettled', this.store.sessions.getSession(sessionId)?.queueControl)
        const held = this.store.messages.getUninvokedLocalMessages(sessionId).find(row => row.id === messageId || row.localId === messageId)
        if (held && (held.queueHeld || (this.controlled(sessionId) && !held.queueMode))) {
            return { status: 'retry-unavailable', localId: held.localId! }
        }
        const lookup = this.store.messages.lookupQueuedMessage(sessionId, messageId)
        if (lookup.status === 'absent') return { status: 'not-found' }
        if (lookup.status === 'invoked') {
            return {
                status: 'invoked',
                message: toDecryptedMessage(lookup.message)
            }
        }
        if (lookup.status === 'queued') {
            return { status: 'already-queued', localId: lookup.localId }
        }
        if (!lookup.localId) return { status: 'not-found' }
        const retryKey = `${sessionId}:${lookup.localId}`
        if (this.activeIndeterminateRetries.has(retryKey)) {
            return { status: 'retry-unavailable', localId: lookup.localId }
        }
        this.activeIndeterminateRetries.add(retryKey)

        try {
        const roomName = `session:${sessionId}`
        const cliCount = this.io.of('/cli').adapter.rooms.get(roomName)?.size ?? 0
        if (this.store.isOpenCodeClearDeliveryGated(sessionId) || cliCount !== 1) {
            return { status: 'retry-unavailable', localId: lookup.localId }
        }

        const cancelResult = await this.requestCliCancelAck(sessionId, lookup.localId, messageId, 500)
        if (cancelResult === 'consumed') {
            const settled = this.recordConsumedAcknowledgement(sessionId, lookup.localId)
            return settled.status === 'invoked'
                ? { status: 'invoked', message: toDecryptedMessage(settled.message) }
                : { status: 'not-found' }
        }
        if (cancelResult === 'in-flight' || cancelResult === 'timeout') {
            return { status: 'retry-unavailable', localId: lookup.localId }
        }
        if ((this.store.sessions.getSession(sessionId)?.metadata as Metadata | null)?.capabilities?.concurrentClients
            && cancelResult !== 'removed') {
            return { status: 'retry-unavailable', localId: lookup.localId }
        }
        const refreshed = this.store.messages.lookupQueuedMessage(sessionId, messageId)
        if (refreshed.status === 'invoked') {
            return { status: 'invoked', message: toDecryptedMessage(refreshed.message) }
        }
        if (refreshed.status === 'absent') return { status: 'not-found' }
        if (refreshed.status === 'dispatching') {
            const changed = this.store.messages.setMessagesDeliveryState(sessionId, [lookup.localId], 'indeterminate')
            if (changed === 0) return { status: 'retry-unavailable', localId: lookup.localId }
        }

        const message = this.store.messages.claimIndeterminateMessage(sessionId, messageId)
        if (!message || !message.localId) return { status: 'not-found' }
        if (this.queueGated(sessionId) || message.queueHeld) {
            this.store.messages.setMessagesDeliveryState(sessionId, [message.localId], 'indeterminate')
            return { status: 'retry-unavailable', localId: message.localId }
        }

        const update = {
            id: message.id,
            seq: message.seq,
            createdAt: message.createdAt,
            body: {
                t: 'retry-queued-message' as const,
                sid: sessionId,
                messageId: message.id,
                localId: message.localId,
                message: {
                    ...(message.queueMode ? { queueMode: message.queueMode } : {}),
                    id: message.id,
                    seq: message.seq,
                    createdAt: message.createdAt,
                    localId: message.localId,
                    content: contentForDeferredDelivery(message.content)
                }
            }
        }
        const room = this.io.of('/cli').to(this.deliveryRoom(sessionId))
        const accepted = await new Promise<boolean>((resolve) => {
            room.timeout(500).emit(
                'update',
                update,
                (_err: Error | null, responses: Array<{ accepted?: boolean }>) => {
                    resolve(responses?.some((response) => response.accepted === true) ?? false)
                }
            )
        })
        if (!accepted) {
            this.store.messages.setMessagesDeliveryState(sessionId, [message.localId], 'indeterminate')
            this.publisher.emit({ type: 'messages-indeterminate', sessionId, localIds: [message.localId] })
            return { status: 'retry-unavailable', localId: message.localId }
        }
        const requeued = this.controlled(sessionId) ? 1 : this.store.messages.setMessagesDeliveryState(sessionId, [message.localId], 'queued')
        if (requeued === 0) {
            const settled = this.store.messages.lookupQueuedMessage(sessionId, message.id)
            if (settled.status === 'invoked') return { status: 'invoked', message: toDecryptedMessage(settled.message) }
            return { status: 'retry-unavailable', localId: message.localId }
        }
        this.publisher.emit({ type: 'messages-requeued', sessionId, localIds: [message.localId] })
        return { status: 'retried', localId: message.localId }
        } finally {
            this.activeIndeterminateRetries.delete(retryKey)
        }
    }

    /**
     * Ask the CLI (via socket.io ack) whether it removed the in-memory queue item.
     * Returns 'removed', 'not-found', or 'timeout'.
     *
     * Re-uses the existing 'update' event channel with a cancel-queued-message body,
     * matching the ack pattern already used by rpcGateway
     * (socket.timeout(ms).emitWithAck / BroadcastOperator.timeout(ms).emit + ack cb).
     */
    private requestCliCancelAck(
        sessionId: string,
        localId: string,
        messageId: string,
        timeoutMs: number
    ): Promise<'removed' | 'in-flight' | 'indeterminate' | 'consumed' | 'not-found' | 'timeout'> {
        return new Promise((resolve) => {
            const room = this.io.of('/cli').to(this.deliveryRoom(sessionId))
            // socket.io v4 BroadcastOperator: .timeout(ms).emit(event, data, ackCb)
            // ack signature: (err: Error | null, responses: T[])
            room.timeout(timeoutMs).emit(
                'update',
                {
                    id: randomUUID(),
                    seq: 0,
                    createdAt: Date.now(),
                    body: {
                        t: 'cancel-queued-message' as const,
                        sid: sessionId,
                        messageId,
                        localId
                    }
                },
                (err: Error | null, responses: Array<{ removed: boolean; inFlight?: boolean; indeterminate?: boolean; consumed?: boolean }>) => {
                    // Check responses before err: in a reconnect overlap or any room with
                    // multiple CLI sockets, Socket.IO may set err (one socket timed out)
                    // while still delivering successful responses from the sockets that did
                    // ack. An explicit in-flight report dominates: one socket may be
                    // dispatching the steer while a stale duplicate socket reports
                    // removed — deleting the row then would orphan the executing message.
                    if (responses?.some((r) => r.consumed === true)) {
                        resolve('consumed')
                        return
                    }
                    if (responses?.some((r) => r.indeterminate === true)) {
                        resolve('indeterminate')
                        return
                    }
                    if (responses?.some((r) => r.inFlight === true)) {
                        resolve('in-flight')
                        return
                    }
                    const removed = responses?.some((r) => r.removed === true) ?? false
                    if (removed) {
                        resolve('removed')
                        return
                    }
                    if (err) {
                        resolve('timeout')
                        return
                    }
                    resolve('not-found')
                }
            )
        })
    }

    async sendMessage(
        sessionId: string,
        payload: {
            text: string
            localId?: string | null
            attachments?: AttachmentMetadata[]
            sentFrom?: 'telegram-bot' | 'webapp'
            scheduledAt?: number | null
            deliveryMode?: MessageDeliveryMode
        },
        onAccepted?: (sessionId: string) => void
    ): Promise<{ actualSessionId: string; createdAt: number }> {
        // Defence-in-depth invariant for non-REST callers (Telegram bot, MCP,
        // internal callers).  Attachment paths live under the CLI session's
        // upload directory which `cleanupUploadDir` purges on session end; a
        // mature scheduled emit after the CLI exits would dereference deleted
        // files via the @path attachment formatter.  REST already rejects this
        // combination at the Zod layer, but enforcing it here keeps the rule in
        // one structural place — same pattern as `addMessage`'s scheduledAt +
        // !localId throw.
        if (payload.scheduledAt != null && (payload.attachments?.length ?? 0) > 0) {
            throw new Error('sendMessage: scheduled messages with attachments are not supported')
        }

        const sentFrom = payload.sentFrom ?? 'webapp'
        const original = payload.localId ? this.store.messages.lookupQueuedMessage(sessionId, payload.localId) : null
        if (this.queueGated(sessionId) && (!original || original.status === 'absent')) {
            throw new QueueControlError('control_unsettled', this.store.sessions.getSession(sessionId)?.queueControl)
        }
        const deliveryMode = getNormalizedDeliveryMode(
            this.store.sessions.getSession(sessionId)?.metadata,
            payload.deliveryMode,
            payload.scheduledAt
        )

        const session = this.store.sessions.getSession(sessionId)
        const metadata = session?.metadata as Metadata | null
        if (metadata?.flavor === 'dsh' && (metadata.runtimeConfiguration?.status !== 'applied' || !metadata.dshDesiredConfiguration)
            && (!original || original.status === 'absent')) {
            throw new QueueControlError('configuration_unconfirmed', session?.queueControl)
        }
        let immutableSnapshot: HarnessConfigSnapshot | undefined
        let piConfiguration: import('@hapi/protocol').HarnessInputConfiguration | undefined
        if (session && metadata?.harnessTask && (!original || original.status === 'absent')) {
            const model = metadata.harnessDesiredConfiguration?.model
            const task = this.store.harness.taskForSession(session.namespace, sessionId)
            const snapshotId = task?.mainMemberId === metadata.harnessTask.memberId ? task.configSnapshotId : metadata.harnessTask.configSnapshotId
            const baseline = snapshotId ? this.store.harness.snapshot(session.namespace, snapshotId) : null
            const actual = HarnessInputConfigurationSchema.safeParse({ configSnapshotId: randomUUID(), model, effort: metadata.harnessDesiredConfiguration?.effort })
            if (!metadata.harnessTask.ready || metadata.runtimeConfiguration?.status !== 'applied' || !baseline || !actual.success
                || metadata.piCatalogRefreshPending || baseline.main.model.providerId !== model?.provider) {
                throw new QueueControlError('configuration_unconfirmed', session.queueControl)
            }
            const connections = baseline.connections.map(expected => this.store.harness.connection(session.namespace, expected.connectionId))
            const mainConnection = this.store.harness.connection(session.namespace, baseline.main.model.connectionId)
            if (connections.some(item => !item || item.credentialStatus !== 'configured' || item.catalogStatus !== 'available')
                || !mainConnection?.models.some(item => item.providerId === model.provider && item.modelId === actual.data.model.modelId)) {
                throw new QueueControlError('model_connection_unavailable', session.queueControl)
            }
            piConfiguration = actual.data
            immutableSnapshot = { ...baseline, configSnapshotId: actual.data.configSnapshotId, createdAt: Date.now(), main: {
                ...baseline.main,
                model: { ...baseline.main.model, modelId: actual.data.model.modelId, providerId: actual.data.model.provider },
                thinking: { mode: 'value', value: actual.data.effort },
            }, connections: connections.map(item => ({ connectionId: item!.connectionId,
                credentialRevision: item!.credentialRevision, catalogRevision: item!.catalogRevision })) }
        }

        const content = {
            role: 'user',
            content: {
                type: 'text',
                text: payload.text,
                attachments: payload.attachments
            },
            meta: {
                sentFrom,
                deliveryMode
            }
        }

        // Every user message needs an identity: agents echo the turn back under
        // it (Shared Codex clientUserMessageId), and (session, localId) is the
        // only dedupe key. A sender that omits one gets a hub-minted id.
        const inserted = this.store.runInTransaction(() => {
            if (immutableSnapshot && session) this.store.harness.saveSnapshot(session.namespace, immutableSnapshot)
            const inserted = this.store.addMessageForCurrentSession(
            sessionId,
            content,
            payload.localId ?? randomUUID(),
            payload.scheduledAt ?? null
            )
            if (this.controlled(inserted.sessionId) && inserted.inserted && inserted.message.localId) {
                const target = this.store.sessions.getSession(inserted.sessionId)!
                const targetMetadata = target.metadata as Metadata | null
                const desiredDsh = targetMetadata?.dshDesiredConfiguration
                const harnessTask = targetMetadata?.harnessTask ? this.store.harness.task(target.namespace, targetMetadata.harnessTask.taskId) : null
                const member = harnessTask ? this.store.harness.members(target.namespace, harnessTask.taskId).find(item => item.sessionId === target.id) : null
                const executionId = member?.role === 'worker' ? member.executionId ?? undefined
                    : harnessTask ? (deliveryMode === 'steer' ? harnessTask.executionId ?? randomUUID() : randomUUID()) : undefined
                const mode = { ...(executionId ? { executionId } : {}), model: target.model, ...(targetMetadata?.flavor === 'dsh' ? {
                    model: desiredDsh?.model !== undefined ? desiredDsh.model : target.model,
                    effort: desiredDsh?.effort !== undefined ? desiredDsh.effort : target.effort,
                } : {}), ...(piConfiguration ? { pi: piConfiguration } : {}) }
                this.store.queueControls.saveMessageSnapshots(inserted.sessionId, target.namespace, [{ localId: inserted.message.localId, mode, held: false }])
                inserted.message.queueMode = mode
            }
            onAccepted?.(inserted.sessionId)
            return inserted
        })
        const actualSessionId = inserted.sessionId
        const msg = inserted.message
        // A duplicate localId is an idempotent retry, not proof that the
        // original Pi turn still exists. Its stored row may retain steer
        // provenance from a POST whose response was lost, so deliver the
        // duplicate through the same turn-safe deferred view as reconnect.
        const cliContent = inserted.inserted
            ? msg.content
            : contentForDeferredDelivery(msg.content)
        const shouldEmitToCli = msg.deliveryState !== 'indeterminate' && this.canDeliver(actualSessionId, msg)
        this.onSessionActivity?.(actualSessionId, msg.createdAt)

        // Only emit to CLI if the message is not scheduled for the future.
        // Mature or non-scheduled messages go through immediately; future scheduled
        // messages wait for the 5-second tick in releaseMatureScheduledMessages.
        // Re-measure Date.now() after addMessage to avoid a TOCTOU window where
        // the pre-insert `now` capture could misclassify a borderline scheduledAt
        // as future when it has already become past by the time we check.
        const isFutureScheduled = msg.scheduledAt !== null && msg.scheduledAt > Date.now()
        if (shouldEmitToCli && !isFutureScheduled && !this.store.isOpenCodeClearDeliveryGated(actualSessionId)) {
            this.noteDispatch(actualSessionId, msg)
            const update = {
                id: msg.id,
                seq: msg.seq,
                createdAt: msg.createdAt,
                body: {
                    t: 'new-message' as const,
                    sid: actualSessionId,
                    message: {
                        id: msg.id,
                        seq: msg.seq,
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        content: cliContent,
                        ...(msg.queueMode ? { queueMode: msg.queueMode } : {})
                    }
                }
            }
            this.io.of('/cli').to(this.deliveryRoom(actualSessionId)).emit('update', update)
        }

        // Always emit message-received to Web SSE so the floating bar renders.
        this.publisher.emit({
            type: 'message-received',
            sessionId: actualSessionId,
            message: {
                id: msg.id,
                seq: msg.seq,
                localId: msg.localId,
                content: msg.content,
                createdAt: msg.createdAt,
                invokedAt: msg.invokedAt,
                scheduledAt: msg.scheduledAt,
                ...(msg.deliveryState ? { deliveryState: msg.deliveryState } : {}),
                ...(msg.deliveryPending ? { deliveryPending: true as const } : {})
            }
        })
        return { actualSessionId, createdAt: msg.createdAt }
    }

    /**
     * Force-invoke all immediate-queued messages for a session at session end.
     *
     * Called by sessionHandlers when the CLI sends 'session-end', so that
     * the floating bar is cleared without leaving queued rows pinned forever.
     *
     * **All scheduled rows are intentionally skipped** (mature or future).  The
     * mature-scan path (releaseMatureScheduledMessages) is the sole emit channel
     * for scheduled rows and relies on the CLI ack to write invoked_at; if this
     * sweep stamped a mature scheduled row, a subsequent re-attach would never
     * see the row in the next mature-scan tick and the user's prompt would be
     * silently dropped.  See HAPI Bot R4 finding.
     *
     * Peer rows (`ping-peer-` localIds) are also skipped: the sweep's synthetic
     * invokedAt is not a runtime-consumption ACK, so stamping one would falsely
     * confirm a delivery the recipient runtime never made. Skipped peer rows
     * stay pending and replayable on re-attach; only a real runtime ACK
     * (messages-consumed) confirms them.
     *
     * Returns the list of localIds that were stamped and the invokedAt timestamp,
     * or null if no messages needed sweeping.
     */
    sweepImmediateQueuedOnSessionEnd(
        sessionId: string,
        invokedAt: number
    ): { localIds: string[]; invokedAt: number } | null {
        if (this.controlled(sessionId)) return null
        const queued = this.store.messages.getImmediateQueuedLocalMessages(sessionId).filter(msg => this.canDeliver(sessionId, msg))
        const localIds = queued
            .map((m) => m.localId)
            .filter((id): id is string => typeof id === 'string' && !id.startsWith(PEER_MESSAGE_LOCAL_ID_PREFIX))
        if (localIds.length === 0) return null
        this.store.messages.markMessagesInvoked(sessionId, localIds, invokedAt)
        this.forgetScheduledMatureNotified(localIds)
        this.publisher.emit({ type: 'messages-consumed', sessionId, localIds, invokedAt })
        return { localIds, invokedAt }
    }

    /** Replay durable immediate prompts whenever their CLI session attaches. */
    replayImmediateQueuedMessages(sessionId: string): number {
        const queued = this.store.messages.getImmediateQueuedLocalMessages(sessionId).filter(msg => this.canDeliver(sessionId, msg))
        if (queued.length === 0 || this.store.isOpenCodeClearDeliveryGated(sessionId)) return 0
        for (const msg of queued) {
            this.noteDispatch(sessionId, msg)
            const update = {
                id: msg.id,
                seq: msg.seq,
                createdAt: msg.createdAt,
                body: {
                    t: 'new-message' as const,
                    sid: sessionId,
                    message: {
                        id: msg.id,
                        seq: msg.seq,
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        content: contentForDeferredDelivery(msg.content),
                        ...(msg.queueMode ? { queueMode: msg.queueMode } : {})
                    }
                }
            }
            this.io.of('/cli').to(this.deliveryRoom(sessionId)).emit('update', update)
        }
        return queued.length
    }

    /** Release a completed clear handoff in finalized seq order. */
    releaseDeliverableQueuedMessages(sessionId: string, now: number = Date.now()): number {
        if (this.store.isOpenCodeClearDeliveryGated(sessionId)) return 0
        const queued = this.store.messages.getUninvokedLocalMessages(sessionId, { deliverableOnly: true })
            .filter((msg) => msg.scheduledAt === null || msg.scheduledAt <= now)
            .filter(msg => this.canDeliver(sessionId, msg))
        for (const msg of queued) {
            this.noteDispatch(sessionId, msg)
            const update = {
                id: msg.id,
                seq: msg.seq,
                createdAt: msg.createdAt,
                body: {
                    t: 'new-message' as const,
                    sid: sessionId,
                    message: {
                        id: msg.id,
                        seq: msg.seq,
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        content: contentForDeferredDelivery(msg.content),
                        ...(msg.queueMode ? { queueMode: msg.queueMode } : {})
                    }
                }
            }
            this.io.of('/cli').to(this.deliveryRoom(sessionId)).emit('update', update)
        }
        return queued.length
    }

    /** Called by the hub 5-second tick (syncEngine.expireInactive).
     *
     * Finds all scheduled messages whose scheduled_at <= now and emits them to
     * the CLI via socket.io.  Does NOT call markMessagesInvoked — the CLI ack
     * (messages-consumed) handles that.  This means a message is re-emitted on
     * each tick until the CLI acks it, which is the correct behaviour for hub
     * restart scenarios (pitfall #2 guard).
     *
     * Race window with cancel: this tick widens the cancel race to 5 s for
     * scheduled messages (vs near-zero for immediate-queued ones). If the CLI
     * has already shift()-ed the row when cancel arrives, a non-positive cancel
     * ACK leaves the row indeterminate; only an explicit consumed ACK stamps it
     * invoked. See messageService.test.ts "cancel × mature race". */
    releaseMatureScheduledMessages(now: number, skipSessionIds?: ReadonlySet<string>): void {
        const mature = this.store.messages.getMatureScheduledMessages(now)
        const maturedSessionIds = new Set<string>()
        const deliveryGateBySession = new Map<string, boolean>()
        for (const msg of mature) {
            if (!this.canDeliver(msg.sessionId, msg)) continue
            let deliveryGated = deliveryGateBySession.get(msg.sessionId)
            if (deliveryGated === undefined) {
                deliveryGated = this.store.isOpenCodeClearDeliveryGated(msg.sessionId)
                deliveryGateBySession.set(msg.sessionId, deliveryGated)
            }
            if (skipSessionIds?.has(msg.sessionId) || deliveryGated) {
                continue
            }
            this.noteDispatch(msg.sessionId, msg)
            const localId = msg.localId
            if (typeof localId === 'string' && !this.scheduledMatureNotifiedLocalIds.has(localId)) {
                this.scheduledMatureNotifiedLocalIds.add(localId)
                maturedSessionIds.add(msg.sessionId)
            }
            const update = {
                id: msg.id,
                seq: msg.seq,
                createdAt: msg.createdAt,
                body: {
                    t: 'new-message' as const,
                    sid: msg.sessionId,
                    message: {
                        id: msg.id,
                        seq: msg.seq,
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        content: contentForDeferredDelivery(msg.content),
                        ...(msg.queueMode ? { queueMode: msg.queueMode } : {})
                    }
                }
            }
            this.io.of('/cli').to(this.deliveryRoom(msg.sessionId)).emit('update', update)
            // NOTE: do NOT call markMessagesInvoked here (pitfall #2).
            // CLI ack (messages-consumed) will handle invoked_at stamping.
        }
        for (const sessionId of maturedSessionIds) {
            this.publisher.emit({ type: 'scheduled-matured', sessionId })
        }
    }
}
