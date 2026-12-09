import type { AgentFlavor, CodexCollaborationMode, CopilotAgentMode, PermissionMode } from '@hapi/protocol/types'
import { PERMISSION_REQUEST_NOT_FOUND_MESSAGE, RPC_METHODS } from '@hapi/protocol/rpcMethods'
import {
    ArchiveCodexSessionRpcResponseSchema,
    AgentAvailabilityResponseSchema,
    CursorChatStoreStatusSchema,
    ListCodexSessionsRpcResponseSchema,
    ListLocalAgentSessionsRpcResponseSchema,
    ListOpencodeSessionsRpcResponseSchema,
    ListPiSessionsRpcResponseSchema,
    LoadLocalAgentSessionMessagesRpcResponseSchema
} from '@hapi/protocol/apiTypes'
import type {
    AgyModelsResponse,
    ClaudeModelsResponse,
    AgentAvailabilityResponse,
    CodexModelSummary,
    CodexModelsResponse,
    CommandResponse,
    CursorModelSummary,
    CursorModelsResponse,
    CursorChatStoreStatus,
    DeleteUploadResponse,
    DirectoryEntry,
    DshModelsResponse,
    FileReadResponse,
    GeneratedImageResponse,
    ImplementCodexPlanResult,
    CopilotModelsResponse,
    GrokModelsResponse,
    KimiModelsResponse,
    GrokReasoningEffortResponse,
    ListDirectoryResponse,
    ListCodexSessionsRpcResponse,
    ListLocalAgentSessionsRpcResponse,
    ListPiSessionsRpcResponse,
    ListOpencodeSessionsRpcResponse,
    LoadLocalAgentSessionMessagesRpcResponse,
    LocalAgentSessionFlavor,
    ArchiveCodexSessionRpcResponse,
    OpencodeModelsResponse,
    OpencodeModelSummary,
    OpencodeModelVariantsResponse,
    OpencodeReasoningEffortResponse,
    PathExistsResponse,
    PiModelsResponse,
    SlashCommandsResponse,
    StatFilesResponse,
    UploadFileResponse,
    WorkspaceReadFileRequest,
    WorkspaceListDirectoryRequest,
    WorkspaceStatFilesRequest,
    WorkspaceGitStatusRequest,
    WorkspaceGitDiffNumstatRequest,
    WorkspaceGitDiffFileRequest,
    WorkspaceRipgrepRequest
} from '@hapi/protocol/apiTypes'
import type { Server } from 'socket.io'
import type { RpcRegistry } from '../socket/rpcRegistry'
import { QueueRuntimeSnapshotSchema, QueueControlRpcResponseSchema, type QueueControlRpcRequest, type QueueSyncRequest } from '@hapi/protocol'
import { defaultDiagnosticsRegistry, type DiagnosticsRegistry } from '../diagnostics/diagnosticsRegistry'

const DEFAULT_RPC_TIMEOUT_MS = 30_000
const MODEL_LIST_RPC_TIMEOUT_MS = 120_000
// Codex can spend 30s awaiting startup after preflight and process creation.
const CODEX_SPAWN_RPC_TIMEOUT_MS = 60_000
const STALE_SESSION_PING_TIMEOUT_MS = 1_500

export class RunnerStopRpcError extends Error {
    constructor(readonly timedOut: boolean, cause: unknown) {
        super('Runner stop acknowledgement was not received', { cause })
        this.name = 'RunnerStopRpcError'
    }
}

/**
 * tiann/hapi#916: thrown by {@link RpcGateway.rpcCall} when the target CLI is
 * unreachable (handler not registered or socket disconnected). Callers can
 * narrow on this to treat "CLI gone" as a benign condition (e.g. archive
 * still succeeds at the hub level) without swallowing real RPC errors like
 * timeouts or protocol failures.
 */
export class RpcTargetMissingError extends Error {
    readonly code: 'handler-not-registered' | 'socket-disconnected'
    readonly method: string

    constructor(method: string, reason: 'handler-not-registered' | 'socket-disconnected') {
        super(reason === 'handler-not-registered'
            ? `RPC handler not registered: ${method}`
            : `RPC socket disconnected: ${method}`)
        this.name = 'RpcTargetMissingError'
        this.code = reason
        this.method = method
    }
}

/**
 * The CLI no longer has this permission request pending — most often because
 * it was already answered, or canceled on the agent side (e.g. Claude Code
 * sent a control_cancel_request for it) before this answer arrived.
 */
export class PermissionRequestNotFoundError extends Error {
    constructor(requestId: string) {
        super(`Permission request is no longer active: ${requestId}`)
        this.name = 'PermissionRequestNotFoundError'
    }
}

// Matches on the specific shared message rather than treating any error on
// the Permission RPC method as "not found" — a future, unrelated throw in
// handlePermissionResponse's success path should surface as a genuine error,
// not get relabeled as a stale request.
function isPermissionRequestNotFoundResponse(response: unknown): boolean {
    if (!response || typeof response !== 'object') return false
    const error = (response as Record<string, unknown>).error
    return error === PERMISSION_REQUEST_NOT_FOUND_MESSAGE
}

export type RpcCommandResponse = CommandResponse
export type FileSearchOptions = {
    query: string
    limit: number
}
export type RpcReadFileResponse = FileReadResponse
export type RpcGeneratedImageResponse = GeneratedImageResponse
export type RpcUploadFileResponse = UploadFileResponse
export type RpcDeleteUploadResponse = DeleteUploadResponse
export type RpcDirectoryEntry = DirectoryEntry
export type RpcListDirectoryResponse = ListDirectoryResponse
export type RpcStatFilesResponse = StatFilesResponse
export type RpcPathExistsResponse = PathExistsResponse
export type RpcCodexModel = CodexModelSummary
export type RpcListCodexModelsResponse = CodexModelsResponse
export type RpcListCodexSessionsResponse = ListCodexSessionsRpcResponse
export type RpcListPiSessionsResponse = ListPiSessionsRpcResponse
export type RpcListOpencodeSessionsResponse = ListOpencodeSessionsRpcResponse
export type RpcArchiveCodexSessionResponse = ArchiveCodexSessionRpcResponse
export type RpcCursorModel = CursorModelSummary
export type RpcListCursorModelsResponse = CursorModelsResponse
export type RpcCursorChatStoreStatus = CursorChatStoreStatus
export type RpcOpencodeModel = OpencodeModelSummary
export type RpcListOpencodeModelsResponse = OpencodeModelsResponse
export type RpcListOpencodeModelVariantsResponse = OpencodeModelVariantsResponse
export type RpcListGrokModelsResponse = GrokModelsResponse
export type RpcListCopilotModelsResponse = CopilotModelsResponse
export type RpcListKimiModelsResponse = KimiModelsResponse
export type RpcListGrokReasoningEffortOptionsResponse = GrokReasoningEffortResponse
export type RpcListOpencodeReasoningEffortOptionsResponse = OpencodeReasoningEffortResponse
export type RpcListAgyModelsResponse = AgyModelsResponse
export type RpcListDshModelsResponse = DshModelsResponse
export type RpcListPiModelsResponse = PiModelsResponse
export type RpcListClaudeModelsResponse = ClaudeModelsResponse

export class RpcGateway {
    queueConnection(sessionId: string, namespace: string): string | undefined {
        const socketId = this.rpcRegistry.getSocketIdForMethod(`${sessionId}:${RPC_METHODS.QueueSnapshot}`, namespace)
        if (!socketId || this.rpcRegistry.getSocketIdForMethod(`${sessionId}:${RPC_METHODS.QueueControl}`, namespace) !== socketId
            || this.io.of('/cli').sockets.get(socketId)?.data.namespace !== namespace
            || this.io.of('/cli').sockets.get(socketId)?.handshake.auth.sessionId !== sessionId) return undefined
        return socketId
    }

    async syncQueue(sessionId: string, request: QueueSyncRequest, namespace: string) {
        if (!this.queueConnection(sessionId, namespace)) throw new Error('Queue runtime unavailable in this namespace')
        return QueueRuntimeSnapshotSchema.parse(await this.sessionRpc(sessionId, RPC_METHODS.QueueSnapshot, request, DEFAULT_RPC_TIMEOUT_MS, namespace))
    }

    async controlQueue(sessionId: string, request: QueueControlRpcRequest, namespace: string) {
        if (!this.queueConnection(sessionId, namespace)) throw new Error('Queue runtime unavailable in this namespace')
        return QueueControlRpcResponseSchema.parse(await this.sessionRpc(sessionId, RPC_METHODS.QueueControl, request, DEFAULT_RPC_TIMEOUT_MS, namespace))
    }
    private readonly stalePingFailures = new Map<string, number>()

    constructor(
        private readonly io: Server,
        private readonly rpcRegistry: RpcRegistry,
        private readonly diagnostics: DiagnosticsRegistry = defaultDiagnosticsRegistry,
        private readonly onStaleSessionSocket?: (sessionId: string, socketId: string, reason: string) => void,
        private readonly namespaceResolvers?: {
            resolveSessionNamespace?: (sessionId: string) => string | null
            resolveMachineNamespace?: (machineId: string) => string | null
        }
    ) {
    }

    /**
     * FR-1.6: Lightweight 1500ms session socket liveness probe.
     * Unregisters zombie handlers and invokes `onStaleSessionSocket` when a session socket is dead/hung.
     */
    async probeSessionSocketAlive(sessionId: string, socketId: string, timeoutMs = STALE_SESSION_PING_TIMEOUT_MS): Promise<boolean> {
        const socket = this.io.of('/cli').sockets.get(socketId)
        if (!socket || socket.connected === false) {
            this.stalePingFailures.delete(sessionId)
            this.onStaleSessionSocket?.(sessionId, socketId, 'socket-disconnected')
            return false
        }
        try {
            await socket.timeout(timeoutMs).emitWithAck('rpc-request', {
                method: `${sessionId}:__hapi_ping__`,
                params: '{}'
            })
            this.stalePingFailures.delete(sessionId)
            return true
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            if (!/timed out|timeout|disconnect/i.test(msg)) {
                // Any fast JSON-RPC/method-not-found ACK proves the socket event loop is alive.
                this.stalePingFailures.delete(sessionId)
                return true
            }
            const failures = (this.stalePingFailures.get(sessionId) ?? 0) + 1
            this.stalePingFailures.set(sessionId, failures)
            const stillConnected = this.io.of('/cli').sockets.get(socketId)?.connected === true
            if (failures >= 2 || !stillConnected) {
                this.stalePingFailures.delete(sessionId)
                try {
                    this.rpcRegistry.unregisterAll(socket)
                } catch { /* ignore cleanup failure */ }
                this.onStaleSessionSocket?.(sessionId, socketId, 'ping-timeout')
            }
            return false
        }
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        mode?: PermissionMode,
        allowTools?: string[],
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        answers?: Record<string, string[]> | Record<string, { answers: string[] }>
    ): Promise<void> {
        const response = await this.sessionRpc(sessionId, RPC_METHODS.Permission, {
            id: requestId,
            approved: true,
            mode,
            allowTools,
            decision,
            answers
        })
        if (isPermissionRequestNotFoundResponse(response)) {
            throw new PermissionRequestNotFoundError(requestId)
        }
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    ): Promise<void> {
        const response = await this.sessionRpc(sessionId, RPC_METHODS.Permission, {
            id: requestId,
            approved: false,
            decision
        })
        if (isPermissionRequestNotFoundResponse(response)) {
            throw new PermissionRequestNotFoundError(requestId)
        }
    }

    async abortSession(sessionId: string): Promise<void> {
        await this.sessionRpc(sessionId, RPC_METHODS.Abort, { reason: 'User aborted via Telegram Bot' })
    }

    async switchSession(sessionId: string, to: 'remote' | 'local'): Promise<void> {
        await this.sessionRpc(sessionId, RPC_METHODS.Switch, { to })
    }

    async requestSessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            model?: { provider: string; modelId: string } | string | null
            modelReasoningEffort?: string | null
            effort?: string | null
            collaborationMode?: CodexCollaborationMode
            copilotAgentMode?: CopilotAgentMode
        }
    ): Promise<unknown> {
        return await this.sessionRpc(sessionId, RPC_METHODS.SetSessionConfig, config)
    }

    async refreshPiModelCatalog(sessionId: string, connectionId: string): Promise<unknown> {
        return this.sessionRpc(sessionId, RPC_METHODS.RefreshPiModelCatalog, { connectionId }, 20_000)
    }
    async confirmPiConfiguration(sessionId: string, request: { operationId: string; runtimeId: string; observedAt: number; action: 'observe' | 'accept' }) {
        return this.sessionRpc(sessionId, RPC_METHODS.ConfirmPiConfiguration, request)
    }

    async killSession(sessionId: string): Promise<{ pid?: number; processStartMarker?: string }> {
        const result = await this.sessionRpc(sessionId, RPC_METHODS.KillSession, {})
        if (!result || typeof result !== 'object') return {}
        const pid = (result as { pid?: unknown }).pid
        const processStartMarker = (result as { processStartMarker?: unknown }).processStartMarker
        return {
            ...(typeof pid === 'number' ? { pid } : {}),
            ...(typeof processStartMarker === 'string' ? { processStartMarker } : {}),
        }
    }

    async stopRunnerSession(
        machineId: string,
        sessionId: string,
        opts?: { processStartMarker?: string; timeoutMs?: number }
    ): Promise<'stopped' | 'already_gone' | 'still_alive' | 'unknown'> {
        const timeoutMs = opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
        const started = performance.now()
        let result: unknown
        try {
            result = await this.machineRpc(machineId, RPC_METHODS.StopSession, {
                sessionId,
                ...(opts?.processStartMarker ? { processStartMarker: opts.processStartMarker } : {}),
            }, timeoutMs)
        } catch (error) {
            if (error instanceof RpcTargetMissingError) throw error
            // Ack timeout does not cancel the remote stop. Preserve uncertainty
            // instead of claiming that the process is definitely still alive.
            throw new RunnerStopRpcError(performance.now() - started >= timeoutMs, error)
        }
        const status = result && typeof result === 'object' ? (result as { status?: unknown }).status : undefined
        if (status === 'stopped' || status === 'already_gone' || status === 'still_alive' || status === 'unknown') return status
        throw new Error('Unexpected stop-session response')
    }

    async handoffSessionToLocal(sessionId: string): Promise<void> {
        await this.sessionRpc(sessionId, RPC_METHODS.HandoffLocal, {})
    }

    async spawnSession(
        machineId: string,
        directory: string,
        agent: AgentFlavor = 'claude',
        model?: string,
        modelReasoningEffort?: string,
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        resumeSessionId?: string,
        effort?: string,
        permissionMode?: PermissionMode,
        serviceTier?: string,
        existingSessionId?: string,
        collaborationMode?: CodexCollaborationMode,
        copilotAgentMode?: CopilotAgentMode,
        startingMode?: 'remote' | 'pty',
        // Hub session id for this spawn (preallocated stub or reopen). Runner
        // stamps `--existing-session-id` or `--hapi-session-id` by flavor; the
        // latter is adopt-stub (create/getOrCreate with id), not reopen.
        forkSession?: boolean,
        /** Fresh machine-spawn stub — distinct from reopen existingSessionId. */
        reservedSessionId?: string,
        managedTask?: import('@hapi/protocol').HarnessManagedLaunch
    ): Promise<
        | { type: 'success'; sessionId: string }
        | {
            type: 'error'
            message: string
            code?: 'agent_unavailable' | 'outside_workspace_roots'
            agent?: AgentFlavor
            /** Explicit false = no OS child; stub safe to delete (#1911 B3). */
            childStarted?: boolean
            childExited?: true
        }
    > {
        try {
            const result = await this.machineRpc(
                machineId,
                RPC_METHODS.SpawnHappySession,
                {
                    type: 'spawn-in-directory',
                    managedTask,
                    directory,
                    agent,
                    model,
                    modelReasoningEffort,
                    yolo,
                    sessionType,
                    worktreeName,
                    resumeSessionId,
                    effort,
                    permissionMode,
                    serviceTier,
                    existingSessionId,
                    reservedSessionId,
                    // Local HTTP / tracking may still read sessionId; prefer
                    // reserved stub id, then reopen id.
                    sessionId: reservedSessionId ?? existingSessionId,
                    collaborationMode,
                    copilotAgentMode,
                    startingMode,
                    forkSession: forkSession === true
                },
                agent === 'codex' ? CODEX_SPAWN_RPC_TIMEOUT_MS : DEFAULT_RPC_TIMEOUT_MS
            )
            if (result && typeof result === 'object') {
                const obj = result as Record<string, unknown>
                if (obj.type === 'success' && typeof obj.sessionId === 'string') {
                    return { type: 'success', sessionId: obj.sessionId }
                }
                if (obj.type === 'error' && typeof obj.errorMessage === 'string') {
                    const code = obj.code === 'agent_unavailable' || obj.code === 'outside_workspace_roots'
                        ? obj.code
                        : undefined
                    const unavailableAgent = typeof obj.agent === 'string' ? obj.agent as AgentFlavor : undefined
                    const childStarted = obj.childStarted === false ? false : undefined
                    return {
                        type: 'error',
                        message: obj.errorMessage,
                        ...(code ? { code } : {}),
                        ...(unavailableAgent ? { agent: unavailableAgent } : {}),
                        ...(childStarted === false ? { childStarted: false } : {}),
                        ...(managedTask && obj.childExited === true ? { childExited: true } : {}),
                    }
                }
                if (obj.type === 'requestToApproveDirectoryCreation' && typeof obj.directory === 'string') {
                    return {
                        type: 'error',
                        message: `Directory creation requires approval: ${obj.directory}`,
                        childStarted: false,
                    }
                }
                if (typeof obj.error === 'string') {
                    return { type: 'error', message: obj.error }
                }
                if (obj.type !== 'success' && typeof obj.message === 'string') {
                    return { type: 'error', message: obj.message }
                }
            }
            const details = typeof result === 'string'
                ? result
                : (() => {
                    try {
                        return JSON.stringify(result)
                    } catch {
                        return String(result)
                    }
                })()
            return { type: 'error', message: `Unexpected spawn result: ${details}` }
        } catch (error) {
            // Ambiguous: the machine RPC may have started a child before failing.
            // Do not claim childStarted: false — hub keeps the stub.
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
    }

    async listMachineDirectory(machineId: string, path: string, includeHidden?: boolean): Promise<RpcListDirectoryResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListMachineDirectory, { path, includeHidden }) as RpcListDirectoryResponse | unknown
        if (!result || typeof result !== 'object') {
            return { success: false, error: 'Unexpected list-directory result' }
        }
        return result as RpcListDirectoryResponse
    }

    async resolveProjectDirectory(machineId: string, path: string): Promise<unknown> {
        return await this.machineRpc(machineId, RPC_METHODS.ResolveProjectDirectory, { path })
    }

    async modelConnectionControl(machineId: string, action: string, input: Record<string, unknown>): Promise<unknown> {
        return await this.machineRpc(machineId, RPC_METHODS.ModelConnectionControl, { action, input }, 45_000)
    }

    async getAgentAvailability(machineId: string): Promise<AgentAvailabilityResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.AgentAvailability, {})
        return AgentAvailabilityResponseSchema.parse(result)
    }

    async checkPathsExist(machineId: string, paths: string[]): Promise<PathExistsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.PathExists, { paths }) as RpcPathExistsResponse | unknown
        if (!result || typeof result !== 'object') {
            throw new Error('Unexpected path-exists result')
        }

        const existsValue = (result as RpcPathExistsResponse).exists
        if (!existsValue || typeof existsValue !== 'object') {
            throw new Error('Unexpected path-exists result')
        }

        const exists: Record<string, boolean> = {}
        for (const [key, value] of Object.entries(existsValue)) {
            exists[key] = value === true
        }
        const outsideWorkspaceRoots = Array.isArray((result as RpcPathExistsResponse).outsideWorkspaceRoots)
            ? (result as RpcPathExistsResponse).outsideWorkspaceRoots?.filter((path): path is string => typeof path === 'string')
            : undefined
        return {
            exists,
            ...(outsideWorkspaceRoots?.length ? { outsideWorkspaceRoots } : {}),
        }
    }

    async getCursorChatStoreStatus(
        machineId: string,
        workspacePath: string,
        cursorSessionId: string,
        homeDir?: string
    ): Promise<RpcCursorChatStoreStatus> {
        const result = await this.machineRpc(
            machineId,
            RPC_METHODS.CursorChatStoreStatus,
            { workspacePath, cursorSessionId, homeDir }
        )
        return CursorChatStoreStatusSchema.parse(result)
    }

    async stopRunner(machineId: string): Promise<void> {
        await this.machineRpc(machineId, RPC_METHODS.StopRunner, {})
    }

    async getGitStatus(sessionId: string, cwd?: string): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitStatus, { cwd }) as RpcCommandResponse
    }

    async getGitDiffNumstat(sessionId: string, options: { cwd?: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitDiffNumstat, options) as RpcCommandResponse
    }

    async getGitDiffFile(sessionId: string, options: { cwd?: string; filePath: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitDiffFile, options) as RpcCommandResponse
    }

    async readSessionFile(sessionId: string, path: string, options?: { maxBytes?: number }): Promise<RpcReadFileResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ReadFile, { path, ...options }) as RpcReadFileResponse
    }

    async readGeneratedImage(sessionId: string, imageId: string): Promise<RpcGeneratedImageResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ReadGeneratedImage, { id: imageId }) as RpcGeneratedImageResponse
    }

    async listDirectory(sessionId: string, path: string): Promise<RpcListDirectoryResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListDirectory, { path }) as RpcListDirectoryResponse
    }

    async statFiles(sessionId: string, paths: string[]): Promise<RpcStatFilesResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.StatFiles, { paths }) as RpcStatFilesResponse
    }

    async uploadFile(sessionId: string, filename: string, content: string, mimeType: string): Promise<RpcUploadFileResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.UploadFile, { sessionId, filename, content, mimeType }, 120_000) as RpcUploadFileResponse
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<RpcDeleteUploadResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.DeleteUpload, { sessionId, path }) as RpcDeleteUploadResponse
    }

    async readWorkspaceFile(machineId: string, request: WorkspaceReadFileRequest): Promise<RpcReadFileResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceReadFile, request) as RpcReadFileResponse
    }

    async listWorkspaceDirectory(machineId: string, request: WorkspaceListDirectoryRequest): Promise<RpcListDirectoryResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceListDirectory, request) as RpcListDirectoryResponse
    }

    async statWorkspaceFiles(machineId: string, request: WorkspaceStatFilesRequest): Promise<RpcStatFilesResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceStatFiles, request) as RpcStatFilesResponse
    }

    async getWorkspaceGitStatus(machineId: string, request: WorkspaceGitStatusRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitStatus, request) as RpcCommandResponse
    }

    async getWorkspaceGitDiffNumstat(machineId: string, request: WorkspaceGitDiffNumstatRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitDiffNumstat, request) as RpcCommandResponse
    }

    async getWorkspaceGitDiffFile(machineId: string, request: WorkspaceGitDiffFileRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitDiffFile, request) as RpcCommandResponse
    }

    async runRipgrep(sessionId: string, args: string[], cwd?: string, fileSearch?: FileSearchOptions): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.Ripgrep, { args, cwd, fileSearch }) as RpcCommandResponse
    }

    async runWorkspaceRipgrep(machineId: string, request: WorkspaceRipgrepRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceRipgrep, request) as RpcCommandResponse
    }

    async listSlashCommands(sessionId: string, agent: string): Promise<SlashCommandsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListSlashCommands, { agent }) as SlashCommandsResponse
    }

    async listSkills(sessionId: string, flavor?: string): Promise<{
        success: boolean
        skills?: Array<{ name: string; description?: string }>
        error?: string
    }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListSkills, { flavor }) as {
            success: boolean
            skills?: Array<{ name: string; description?: string }>
            error?: string
        }
    }

    async listCodexModelsForMachine(machineId: string): Promise<RpcListCodexModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListCodexModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListCodexModelsResponse
    }

    async listOpencodeModelVariantsForMachine(machineId: string, cwd?: string | null): Promise<RpcListOpencodeModelVariantsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListOpencodeModelVariants, { cwd: cwd ?? null }, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListOpencodeModelVariantsResponse
    }

    async listCodexModelsForSession(sessionId: string): Promise<RpcListCodexModelsResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ListCodexModels,
            {},
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListCodexModelsResponse
    }

    async listCodexSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListCodexSessionsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListCodexSessions, { cwd: cwd ?? null, sessionIds }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ListCodexSessionsRpcResponseSchema.parse(result)
    }

    async listPiSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListPiSessionsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListPiSessions, { cwd: cwd ?? null, sessionIds }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ListPiSessionsRpcResponseSchema.parse(result)
    }

    async listOpencodeSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListOpencodeSessionsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListOpencodeSessions, { cwd: cwd ?? null, sessionIds }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ListOpencodeSessionsRpcResponseSchema.parse(result)
    }

    async listLocalAgentSessionsForMachine(
        machineId: string,
        options?: { flavors?: LocalAgentSessionFlavor[]; limit?: number }
    ): Promise<ListLocalAgentSessionsRpcResponse> {
        const result = await this.machineRpc(
            machineId,
            RPC_METHODS.ListLocalAgentSessions,
            options ?? {},
            MODEL_LIST_RPC_TIMEOUT_MS
        )
        return ListLocalAgentSessionsRpcResponseSchema.parse(result)
    }

    async loadLocalAgentSessionMessagesForMachine(
        machineId: string,
        flavor: LocalAgentSessionFlavor,
        nativeSessionId: string
    ): Promise<LoadLocalAgentSessionMessagesRpcResponse> {
        const result = await this.machineRpc(
            machineId,
            RPC_METHODS.LoadLocalAgentSessionMessages,
            { flavor, nativeSessionId },
            MODEL_LIST_RPC_TIMEOUT_MS
        )
        return LoadLocalAgentSessionMessagesRpcResponseSchema.parse(result)
    }

    async archiveCodexSessionForMachine(machineId: string, sessionId: string): Promise<RpcArchiveCodexSessionResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ArchiveCodexSession, { sessionId }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ArchiveCodexSessionRpcResponseSchema.parse(result)
    }

    async listCursorModelsForSession(sessionId: string): Promise<RpcListCursorModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListCursorModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListCursorModelsResponse
    }

    async listCursorModelsForMachine(machineId: string): Promise<RpcListCursorModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListCursorModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListCursorModelsResponse
    }

    async listOpencodeModelsForSession(sessionId: string): Promise<RpcListOpencodeModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListOpencodeModels, {}) as RpcListOpencodeModelsResponse
    }

    async listOpencodeModelsForCwd(machineId: string, cwd: string): Promise<RpcListOpencodeModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListOpencodeModelsForCwd, { cwd }) as RpcListOpencodeModelsResponse
    }

    async listGrokModelsForCwd(machineId: string, cwd: string): Promise<RpcListGrokModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListGrokModelsForCwd, { cwd }) as RpcListGrokModelsResponse
    }

    async listGrokModelsForSession(sessionId: string): Promise<RpcListGrokModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListGrokModels, {}) as RpcListGrokModelsResponse
    }

    async listDshModelsForMachine(machineId: string): Promise<RpcListDshModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListDshModelsForMachine, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListDshModelsResponse
    }

    async listDshModelsForSession(sessionId: string): Promise<RpcListDshModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListDshModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListDshModelsResponse
    }

    async listGrokReasoningEffortOptionsForSession(sessionId: string): Promise<RpcListGrokReasoningEffortOptionsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListGrokReasoningEffortOptions, {}) as RpcListGrokReasoningEffortOptionsResponse
    }

    async listCopilotModelsForCwd(machineId: string, cwd: string): Promise<RpcListCopilotModelsResponse> {
        return await this.machineRpc(
            machineId,
            RPC_METHODS.ListCopilotModelsForCwd,
            { cwd },
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListCopilotModelsResponse
    }

    async listCopilotModelsForSession(sessionId: string): Promise<RpcListCopilotModelsResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ListCopilotModels,
            {},
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListCopilotModelsResponse
    }

    async listKimiModelsForCwd(machineId: string, cwd: string): Promise<RpcListKimiModelsResponse> {
        return await this.machineRpc(
            machineId,
            RPC_METHODS.ListKimiModelsForCwd,
            { cwd },
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListKimiModelsResponse
    }

    /**
     * Active-session Kimi discovery. The probe runs in the CLI that owns the
     * session, so it works without a background runner on the machine.
     */
    async listKimiModelsForSession(sessionId: string): Promise<RpcListKimiModelsResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ListKimiModels,
            {},
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListKimiModelsResponse
    }

    /** Generic Pi RPC call — routes all Pi-specific session RPCs through
     *  a single entry point instead of per-method wrappers. */
    async callPiRpc<T = unknown>(sessionId: string, method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
        return await this.sessionRpc(sessionId, method, params ?? {}, timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS) as T
    }

    /**
     * Ask the CLI to deliver one queued message into the active Pi turn
     * (Pi native steer). Only the pi flavor registers this handler.
     */
    async steerQueuedMessage(
        sessionId: string,
        localId: string
    ): Promise<{ steered: boolean; error?: string }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.SteerQueuedMessage, { localId }) as {
            steered: boolean
            error?: string
        }
    }

    async forkConversation(
        sessionId: string,
        params: { messageLocalId?: string }
    ): Promise<import('@hapi/protocol/apiTypes').ForkConversationRpcResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ForkConversation,
            params,
            120_000
        ) as import('@hapi/protocol/apiTypes').ForkConversationRpcResponse
    }

    async forkArchivedCodex(machineId: string, request: import('@hapi/protocol/apiTypes').ForkArchivedCodexRequest): Promise<import('@hapi/protocol/apiTypes').ForkArchivedCodexResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ForkArchivedCodex, request, 120_000) as Record<string, unknown>
        if (typeof result?.error === 'string') return { error: result.error, rollbackSafe: result.rollbackSafe === true }
        if (typeof result?.nativeSessionId !== 'string' || !result.nativeSessionId) throw new Error('Native archived fork did not return a session id')
        return { nativeSessionId: result.nativeSessionId }
    }

    async clearConversation(sessionId: string): Promise<{ sessionId: string }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ClearConversation, {}, 120_000) as { sessionId: string }
    }

    async implementCodexPlan(sessionId: string, planId: string): Promise<ImplementCodexPlanResult> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ImplementCodexPlan, { planId }, 60_000) as ImplementCodexPlanResult
    }

    async rewindConversation(
        sessionId: string,
        params: { messageLocalId: string }
    ): Promise<import('@hapi/protocol/apiTypes').RewindConversationRpcResult> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.RewindConversation,
            params,
            120_000
        ) as import('@hapi/protocol/apiTypes').RewindConversationRpcResult
    }

    async listOpencodeReasoningEffortOptionsForSession(sessionId: string): Promise<RpcListOpencodeReasoningEffortOptionsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListOpencodeReasoningEffortOptions, {}) as RpcListOpencodeReasoningEffortOptionsResponse
    }

    async listAgyModelsForMachine(machineId: string, options?: { refresh?: boolean }): Promise<RpcListAgyModelsResponse> {
        const params = { refresh: options?.refresh === true }
        return await this.machineRpc(machineId, RPC_METHODS.ListAgyModels, params, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListAgyModelsResponse
    }

    async listPiModelsForMachine(machineId: string): Promise<RpcListPiModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListPiModelsForMachine, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListPiModelsResponse
    }

    async listClaudeModelsForMachine(machineId: string): Promise<RpcListClaudeModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListClaudeModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListClaudeModelsResponse
    }

    async getAgentCapabilitiesForSession(
        sessionId: string,
        options?: { refresh?: boolean }
    ): Promise<import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.GetAgentCapabilities,
            { refresh: options?.refresh === true },
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse
    }

    async getAgentCapabilitiesForMachine(
        machineId: string,
        flavor: string,
        options?: { refresh?: boolean }
    ): Promise<import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse> {
        return await this.machineRpc(
            machineId,
            RPC_METHODS.GetAgentCapabilities,
            { flavor, refresh: options?.refresh === true },
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as import('@hapi/protocol/apiTypes').SessionCapabilitiesResponse
    }

    async startCodexDeviceAuthForSession(
        sessionId: string
    ): Promise<import('@hapi/protocol/apiTypes').CodexDeviceAuthResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.StartCodexDeviceAuth, {}, 20_000) as import('@hapi/protocol/apiTypes').CodexDeviceAuthResponse
    }

    async startCodexDeviceAuthForMachine(
        machineId: string
    ): Promise<import('@hapi/protocol/apiTypes').CodexDeviceAuthResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.StartCodexDeviceAuth, {}, 20_000) as import('@hapi/protocol/apiTypes').CodexDeviceAuthResponse
    }

    private async sessionRpc(
        sessionId: string,
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
        namespaceOverride?: string
    ): Promise<unknown> {
        const fullMethod = `${sessionId}:${method}`
        const namespace = namespaceOverride ?? this.namespaceResolvers?.resolveSessionNamespace?.(sessionId) ?? null
        if (!namespace) {
            throw new RpcTargetMissingError(fullMethod, 'handler-not-registered')
        }
        const socketId = this.rpcRegistry.getSocketIdForMethod(fullMethod, namespace)
        try {
            const result = await this.rpcCall(fullMethod, params, timeoutMs, namespace)
            this.stalePingFailures.delete(sessionId)
            return result
        } catch (error) {
            if (error instanceof RpcTargetMissingError && error.code === 'socket-disconnected' && socketId) {
                this.onStaleSessionSocket?.(sessionId, socketId, 'socket-disconnected')
            } else {
                const msg = error instanceof Error ? error.message : String(error)
                if (/timed out|timeout/i.test(msg) && socketId) {
                    void this.probeSessionSocketAlive(sessionId, socketId)
                }
            }
            throw error
        }
    }

    private async machineRpc(
        machineId: string,
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
        namespaceOverride?: string
    ): Promise<unknown> {
        const fullMethod = `${machineId}:${method}`
        const namespace = namespaceOverride ?? this.namespaceResolvers?.resolveMachineNamespace?.(machineId) ?? null
        if (!namespace) {
            throw new RpcTargetMissingError(fullMethod, 'handler-not-registered')
        }
        return await this.rpcCall(fullMethod, params, timeoutMs, namespace)
    }

    private async rpcCall(
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
        namespace: string
    ): Promise<unknown> {
        const started = performance.now()
        const socketId = this.rpcRegistry.getSocketIdForMethod(method, namespace)
        if (!socketId) {
            this.diagnostics.recordRpc(performance.now() - started, 'error')
            throw new RpcTargetMissingError(method, 'handler-not-registered')
        }

        const socket = this.io.of('/cli').sockets.get(socketId)
        if (!socket || socket.data.namespace !== namespace) {
            this.diagnostics.recordRpc(performance.now() - started, 'error')
            throw new RpcTargetMissingError(method, 'socket-disconnected')
        }

        let response: unknown
        try {
            response = await socket.timeout(timeoutMs).emitWithAck('rpc-request', {
                method,
                params: JSON.stringify(params)
            }) as unknown
            this.diagnostics.recordRpc(performance.now() - started, 'ok')
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            const isTimeout = /timed out|timeout/i.test(msg)
            this.diagnostics.recordRpc(performance.now() - started, isTimeout ? 'timeout' : 'error')
            throw error
        }

        if (typeof response !== 'string') {
            return response
        }

        try {
            return JSON.parse(response) as unknown
        } catch {
            return response
        }
    }
}
