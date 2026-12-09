import type { Database } from 'bun:sqlite'

import { hasConversationMessageContent } from '@hapi/protocol/messages'
import { decodeMessageContent } from './contentCodec'

import type { StoredMessage } from './types'
import {
    addMessage,
    upsertMessage,
    syncNativeQueuedMessage,
    addImportedMessage,
    cancelQueuedMessage,
    deleteLiveReasoningSnapshots,
    deleteQueuedMessageById,
    claimIndeterminateMessage,
    lookupQueuedMessage,
    getMessages,
    getFirstMessages,
    getDeliverableMessagesAfter,
    getMessagesByPosition,
    getMessagesAfterPosition,
    getNewestMessagePosition,
    getMessageEpoch,
    bumpMessageEpoch,
    getLocalMessageStates,
    getUninvokedLocalMessages,
    getMatureScheduledMessages,
    getImmediateQueuedLocalMessages,
    countFutureScheduledBySessionIds,
    countFutureScheduledLocalMessages,
    minFutureScheduledAtBySessionIds,
    countMessages,
    markMessagesInvoked,
    markMessagesIndeterminate,
    markDispatchingMessagesIndeterminate,
    setMessagesDeliveryState,
    markUninvokedImmediateMessages,
    mergeSessionMessages,
    moveUninvokedScheduledMessages,
    moveUninvokedMessages,
    copyMessageToSession as copyStoredMessageToSession,
    copyMessagesToSession as copyStoredMessagesToSession,
    getAllMessages,
    getMessagesAfterSeq,
    getMinSeq,
    getMessageSeqById,
    getMessageById,
    truncateMessagesFromLocalId,
    type CancelQueuedMessageResult,
    type LookupQueuedMessageResult,
    type LocalMessageState,
    type MessagePosition,
} from './messages'
import {
    hasPotentiallyIncompleteMessageContent,
    searchMessageContent,
    searchMessageContentInSession,
    type MessageContentSearchMatch,
    type SessionMessageContentSearchResult
} from './messageContentSearch'

export class MessageStore {
    private readonly db: Database

    constructor(db: Database) {
        this.db = db
    }

    addMessage(sessionId: string, content: unknown, localId?: string, scheduledAt?: number | null, createdAt?: number): StoredMessage {
        return addMessage(this.db, sessionId, content, localId, scheduledAt, createdAt)
    }

    upsertMessage(sessionId: string, content: unknown, localId: string, createdAt?: number): StoredMessage {
        return upsertMessage(this.db, sessionId, content, localId, createdAt)
    }

    syncNativeQueuedMessage(sessionId: string, localId: string, text: string): StoredMessage {
        return syncNativeQueuedMessage(this.db, sessionId, localId, text)
    }

    deleteLiveReasoningSnapshots(sessionId: string, streamId: string, keepMessageId?: string): number {
        return deleteLiveReasoningSnapshots(this.db, sessionId, streamId, keepMessageId)
    }

    addImportedMessage(sessionId: string, content: unknown, localId: string, createdAt: number): { message: StoredMessage; inserted: boolean } {
        return addImportedMessage(this.db, sessionId, content, localId, createdAt)
    }

    copyMessageToSession(
        sessionId: string,
        message: Pick<StoredMessage, 'content' | 'createdAt' | 'localId' | 'invokedAt' | 'scheduledAt' | 'deliveryState'>
    ): StoredMessage {
        // 中文注释：重复会话合并时需要保留源消息的时间戳和排队信息，因此走专门的复制入口而不是普通 addMessage。
        return copyStoredMessageToSession(this.db, sessionId, message)
    }

    copyMessagesToSession(
        sessionId: string,
        messages: Array<Pick<StoredMessage, 'content' | 'createdAt' | 'localId' | 'invokedAt' | 'scheduledAt' | 'deliveryState'>>
    ): number {
        return copyStoredMessagesToSession(this.db, sessionId, messages)
    }

    getAllMessages(sessionId: string): StoredMessage[] {
        return getAllMessages(this.db, sessionId)
    }

    getMessagesAfterSeq(sessionId: string, afterSeq: number): StoredMessage[] {
        return getMessagesAfterSeq(this.db, sessionId, afterSeq)
    }

    getMinSeq(sessionId: string): number | null {
        return getMinSeq(this.db, sessionId)
    }

    getSeqById(sessionId: string, messageId: string): number | null {
        return getMessageSeqById(this.db, sessionId, messageId)
    }

    getMessageById(sessionId: string, messageId: string): StoredMessage | null {
        return getMessageById(this.db, sessionId, messageId)
    }

    getMessages(sessionId: string, limit: number = 200): StoredMessage[] {
        return getMessages(this.db, sessionId, limit)
    }

    getFirstMessages(sessionId: string, limit: number = 50): StoredMessage[] {
        return getFirstMessages(this.db, sessionId, limit)
    }

    getDeliverableMessagesAfter(sessionId: string, afterSeq: number, now: number, limit: number = 200): StoredMessage[] {
        return getDeliverableMessagesAfter(this.db, sessionId, afterSeq, now, limit)
    }

    getMessagesByPosition(sessionId: string, limit: number, before?: { at: number; seq: number }): StoredMessage[] {
        return getMessagesByPosition(this.db, sessionId, limit, before)
    }

    getMessagesAfterPosition(
        sessionId: string,
        limit: number,
        after: MessagePosition,
        until?: MessagePosition
    ): StoredMessage[] {
        return getMessagesAfterPosition(this.db, sessionId, limit, after, until)
    }

    getNewestMessagePosition(sessionId: string): MessagePosition | null {
        return getNewestMessagePosition(this.db, sessionId)
    }

    getMessageEpoch(sessionId: string): number {
        return getMessageEpoch(this.db, sessionId)
    }

    bumpMessageEpoch(sessionId: string): number {
        return bumpMessageEpoch(this.db, sessionId)
    }

    getLocalMessageStates(sessionId: string, localIds: string[]): LocalMessageState[] {
        return getLocalMessageStates(this.db, sessionId, localIds)
    }

    getUninvokedLocalMessages(sessionId: string, options?: { deliverableOnly?: boolean }): StoredMessage[] {
        return getUninvokedLocalMessages(this.db, sessionId, options)
    }

    getMatureScheduledMessages(beforeTime: number): StoredMessage[] {
        return getMatureScheduledMessages(this.db, beforeTime)
    }

    getImmediateQueuedLocalMessages(sessionId: string): StoredMessage[] {
        return getImmediateQueuedLocalMessages(this.db, sessionId)
    }

    countFutureScheduledLocalMessages(sessionId: string, now: number = Date.now()): number {
        return countFutureScheduledLocalMessages(this.db, sessionId, now)
    }

    countFutureScheduledBySessionIds(sessionIds: string[], now: number = Date.now()): Map<string, number> {
        return countFutureScheduledBySessionIds(this.db, sessionIds, now)
    }

    minFutureScheduledAtBySessionIds(sessionIds: string[], now: number = Date.now()): Map<string, number> {
        return minFutureScheduledAtBySessionIds(this.db, sessionIds, now)
    }

    // ponytail: scans through leading bookkeeping; index content if that prefix becomes costly.
    hasConversationContent(sessionId: string): boolean {
        const query = this.db.prepare<{ content: string | Uint8Array }, [string]>(
            'SELECT content FROM messages WHERE session_id = ? ORDER BY seq ASC'
        )
        try {
            for (const row of query.iterate(sessionId)) {
                if (hasConversationMessageContent(decodeMessageContent(row.content))) return true
            }
            return false
        } finally {
            query.finalize()
        }
    }

    countMessages(sessionId: string): number {
        return countMessages(this.db, sessionId)
    }

    searchContent(
        query: string,
        namespace: string,
        limit: number = 50,
        sessionIds?: readonly string[]
    ): MessageContentSearchMatch[] {
        return searchMessageContent(this.db, query, namespace, limit, sessionIds)
    }

    searchContentInSession(
        query: string,
        namespace: string,
        sessionId: string,
        limit: number = 500
    ): SessionMessageContentSearchResult {
        return searchMessageContentInSession(this.db, query, namespace, sessionId, limit)
    }

    hasPotentiallyIncompleteContent(
        namespace: string,
        query: string,
        sessionIds?: readonly string[]
    ): boolean {
        return hasPotentiallyIncompleteMessageContent(this.db, namespace, query, sessionIds)
    }

    cancelQueuedMessage(sessionId: string, messageId: string): CancelQueuedMessageResult {
        return cancelQueuedMessage(this.db, sessionId, messageId)
    }

    lookupQueuedMessage(sessionId: string, messageId: string): LookupQueuedMessageResult {
        return lookupQueuedMessage(this.db, sessionId, messageId)
    }

    deleteQueuedMessageById(sessionId: string, messageId: string): boolean {
        return deleteQueuedMessageById(this.db, sessionId, messageId)
    }

    claimIndeterminateMessage(sessionId: string, messageId: string): StoredMessage | null {
        return claimIndeterminateMessage(this.db, sessionId, messageId)
    }

    markMessagesInvoked(sessionId: string, localIds: string[], invokedAt: number): number {
        return markMessagesInvoked(this.db, sessionId, localIds, invokedAt)
    }

    markDispatchingMessagesIndeterminate(sessionId: string): string[] {
        return markDispatchingMessagesIndeterminate(this.db, sessionId)
    }

    markMessagesIndeterminate(sessionId: string, localIds: string[]): number {
        return markMessagesIndeterminate(this.db, sessionId, localIds)
    }

    setMessagesDeliveryState(sessionId: string, localIds: string[], state: 'queued' | 'dispatching' | 'indeterminate'): number {
        return setMessagesDeliveryState(this.db, sessionId, localIds, state)
    }

    markUninvokedImmediateMessages(sessionId: string, invokedAt: number): string[] {
        return markUninvokedImmediateMessages(this.db, sessionId, invokedAt)
    }

    moveUninvokedScheduledMessages(fromSessionId: string, toSessionId: string): number {
        return moveUninvokedScheduledMessages(this.db, fromSessionId, toSessionId)
    }

    moveUninvokedMessages(fromSessionId: string, toSessionId: string): number {
        return moveUninvokedMessages(this.db, fromSessionId, toSessionId)
    }

    mergeSessionMessages(fromSessionId: string, toSessionId: string): { moved: number; oldMaxSeq: number; newMaxSeq: number } {
        return mergeSessionMessages(this.db, fromSessionId, toSessionId)
    }

    truncateMessagesFromLocalId(
        sessionId: string,
        localId: string,
        replacement: Array<{
            content: unknown
            localId?: string | null
            createdAt?: number
            invokedAt?: number | null
        }> = []
    ): { deleted: number; inserted: number; epoch: number } {
        return truncateMessagesFromLocalId(this.db, sessionId, localId, replacement)
    }

    private isProtectedControlPlaneRow(row: {
        content: string | Uint8Array
        local_id: string | null
        invoked_at: number | null
        scheduled_at: number | null
        delivery_state: string | null
        queue_held: number
    }): boolean {
        if (row.queue_held === 1) return true
        if (row.scheduled_at !== null && row.invoked_at === null) return true
        if (
            row.invoked_at === null
            && row.local_id !== null
            && !row.local_id.startsWith('local:')
            && (row.delivery_state === 'queued' || row.delivery_state === 'dispatching' || row.delivery_state === 'indeterminate')
        ) {
            try {
                const decoded = decodeMessageContent(row.content) as { role?: unknown } | null
                if (decoded && decoded.role === 'user') return true
            } catch {
                // Unreadable content is not a live queued user prompt
            }
        }
        return false
    }

    /**
     * Count legacy cached non-queued rows in SQLite `messages` (excludes active
     * control-plane queued / held / pending / scheduled user messages).
     */
    countLegacyNonQueuedMessages(): number {
        const rows = this.db.prepare(`
            SELECT content, local_id, invoked_at, scheduled_at, delivery_state, queue_held
            FROM messages
        `).all() as Array<{
            content: string | Uint8Array
            local_id: string | null
            invoked_at: number | null
            scheduled_at: number | null
            delivery_state: string | null
            queue_held: number
        }>
        let legacyCount = 0
        for (const row of rows) {
            if (!this.isProtectedControlPlaneRow(row)) {
                legacyCount += 1
            }
        }
        return legacyCount
    }

    /**
     * Purge legacy cached process/history messages from SQLite `messages` and
     * derived search index tables while strictly preserving control-plane
     * queued, held, pending, and scheduled rows (FR-1.1 / RL-4).
     */
    purgeLegacyNonQueuedMessages(): { deletedMessages: number; remainingMessages: number } {
        const result = this.db.transaction(() => {
            const batchStmt = this.db.prepare(`
                SELECT rowid, id, content, local_id, invoked_at, scheduled_at, delivery_state, queue_held
                FROM messages
                WHERE rowid > ?
                ORDER BY rowid ASC
                LIMIT 200
            `)
            const deleteStmt = this.db.prepare('DELETE FROM messages WHERE id = ?')
            let deletedMessages = 0
            let lastRowId = 0
            while (true) {
                const batch = batchStmt.all(lastRowId) as Array<{
                    rowid: number
                    id: string
                    content: string | Uint8Array
                    local_id: string | null
                    invoked_at: number | null
                    scheduled_at: number | null
                    delivery_state: string | null
                    queue_held: number
                }>
                if (batch.length === 0) break
                for (const row of batch) {
                    lastRowId = row.rowid
                    if (!this.isProtectedControlPlaneRow(row)) {
                        deleteStmt.run(row.id)
                        deletedMessages += 1
                    }
                }
            }
            // Clean orphaned derived search index rows (tables are lazily created on first search)
            const hasLookup = this.db.prepare(
                `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'message_content_search_lookup'`
            ).get()
            if (hasLookup) {
                this.db.exec(`
                    DELETE FROM message_content_search_short
                    WHERE search_rowid IN (
                        SELECT search_rowid FROM message_content_search_lookup
                        WHERE target_message_id NOT IN (SELECT id FROM messages)
                    );
                    DELETE FROM message_content_search
                    WHERE rowid IN (
                        SELECT search_rowid FROM message_content_search_lookup
                        WHERE target_message_id NOT IN (SELECT id FROM messages)
                    );
                    DELETE FROM message_content_search_lookup
                    WHERE target_message_id NOT IN (SELECT id FROM messages);
                `)
            }
            const remaining = this.db.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count: number } | undefined
            return {
                deletedMessages,
                remainingMessages: remaining?.count ?? 0
            }
        })()
        try {
            this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
        } catch {
            // Best-effort checkpoint; in-memory DBs ignore WAL checkpoint
        }
        return result
    }
}
