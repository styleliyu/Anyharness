import { RpcHandlerManager } from "@/api/rpc/RpcHandlerManager";
import { logger } from "@/lib";
import { RPC_METHODS } from '@hapi/protocol/rpcMethods';
import { getProcessStartMarker } from '@/utils/process';

interface KillSessionRequest {
    // No parameters needed
}

interface KillSessionResponse {
    success: boolean;
    message: string;
    /** OS pid of this CLI — hub uses it to confirm exit via StopSession when maps miss. */
    pid: number;
    /** Generation marker for `pid`; required before the runner will tree-kill it. */
    processStartMarker?: string;
}

/**
 * tiann/hapi#914: callers can pass either a bare `cleanupAndExit` closure
 * (legacy) or an options object that lets the kill-RPC stamp an explicit
 * `archiveReason` before the lifecycle teardown runs. The hub only sends
 * KillSession when the operator clicked Archive in the UI, so this RPC is
 * the authoritative "user-terminated" signal; out-of-band SIGTERM from a
 * hub-restart cascade no longer collides with the default archive reason.
 */
export interface KillSessionLifecycle {
    cleanupAndExit: () => Promise<void>;
    setArchiveReason?: (reason: string) => void;
}

export function registerKillSessionHandler(
    rpcHandlerManager: RpcHandlerManager,
    lifecycleOrCleanup: KillSessionLifecycle | (() => Promise<void>),
    session?: {
        hubArchived?: boolean
        on(event: 'hub-archived', listener: () => void): unknown
    }
) {
    const lifecycle: KillSessionLifecycle = typeof lifecycleOrCleanup === 'function'
        ? { cleanupAndExit: lifecycleOrCleanup }
        : lifecycleOrCleanup;

    const exitFromHubArchive = () => {
        logger.debug('Hub-archived metadata received; exiting CLI');
        lifecycle.setArchiveReason?.('User terminated');
        void lifecycle.cleanupAndExit();
    };

    rpcHandlerManager.registerHandler<KillSessionRequest, KillSessionResponse>(RPC_METHODS.KillSession, async () => {
        logger.debug('Kill session request received');

        lifecycle.setArchiveReason?.('User terminated');

        // This will start the cleanup process
        void lifecycle.cleanupAndExit();

        // Include pid + start marker so archive can ask the runner to verify
        // this exact process generation exited (#1910) — not a reused PID.
        const processStartMarker = getProcessStartMarker(process.pid) ?? undefined;
        return {
            success: true,
            message: 'Killing hapi CLI process',
            pid: process.pid,
            ...(processStartMarker ? { processStartMarker } : {}),
        };
    });

    if (session?.hubArchived) {
        exitFromHubArchive();
    }
    if (session && typeof session.on === 'function') {
        session.on('hub-archived', exitFromHubArchive);
    }
}
