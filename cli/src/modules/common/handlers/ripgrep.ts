import { realpath } from 'node:fs/promises'
import { logger } from '@/ui/logger'
import type { CommandResponse } from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { run as runRipgrep, runFileSearch, type FileSearchOptions, type RipgrepResult } from '@/modules/ripgrep/index'
import { createSharedFileRead, withMetadataRequest, withMetadataSlot } from '../fileMetadata'
import { resolveRealPathWithinWorkingDirectory } from '../pathSecurity'
import { getErrorMessage, rpcError } from '../rpcResponses'

interface RipgrepRequest {
    args: string[]
    cwd?: string
    fileSearch?: FileSearchOptions
}

/** Share only overlapping, identical searches within one RPC registration. */
export function createRipgrepRunner() {
    const share = createSharedFileRead<RipgrepResult>()
    return async (
        args: string[], cwd: string, search?: FileSearchOptions, connection?: AbortSignal, signal?: AbortSignal,
    ): Promise<RipgrepResult> => {
        if (connection?.aborted || signal?.aborted) throw new Error('File search canceled')
        if (!search) return runRipgrep(args, { cwd }, signal ?? connection)
        const key = JSON.stringify([cwd, args, search.query, search.limit])
        return share(key, shared => runFileSearch(args, { ...search, cwd }, signal ? shared : connection), { connection, signal })
    }
}

export function registerRipgrepHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string): void {
    const run = createRipgrepRunner()
    rpcHandlerManager.registerHandler<RipgrepRequest, CommandResponse>(RPC_METHODS.Ripgrep, async (data) => {
        logger.debug('Ripgrep request with args:', data.args, 'cwd:', data.cwd)

        try {
            return await withMetadataRequest(rpcHandlerManager.fileSearchSignal, async ({ connection, signal }) => {
                const requestedCwd = data.cwd ?? workingDirectory
                const root = await withMetadataSlot(() => realpath(workingDirectory).catch(() => null), signal)
                if (!root) return rpcError('Invalid working directory')
                const safeCwd = requestedCwd === workingDirectory ? root : await withMetadataSlot(
                    () => resolveRealPathWithinWorkingDirectory(requestedCwd, workingDirectory, root), signal,
                )
                if (!safeCwd) return rpcError('Invalid working directory')
                const separatorIndex = data.fileSearch ? data.args.indexOf('--') : -1
                if (separatorIndex >= 0) {
                    for (const path of data.args.slice(separatorIndex + 1)) {
                        const resolved = await withMetadataSlot(
                            () => resolveRealPathWithinWorkingDirectory(path, safeCwd, safeCwd), signal,
                        )
                        if (!resolved) return rpcError('Invalid file search path')
                    }
                }
                const result = await run(data.args, safeCwd, data.fileSearch, connection, signal)
                return { success: true, ...result }
            }, 'File search')
        } catch (error) {
            logger.debug('Failed to run ripgrep:', error)
            return rpcError(getErrorMessage(error, 'Failed to run ripgrep'))
        }
    })
}
