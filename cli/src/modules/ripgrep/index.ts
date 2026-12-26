import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { platform } from 'node:os'
import { isWildcardSearch, matchesSearchQuery, toSearchGlob } from '@hapi/protocol'
import { runtimePath } from '@/projectPath'
import { withBunRuntimeEnv } from '@/utils/bunRuntime'

// Stop the owned child before the Hub's 30-second RPC deadline.
const SEARCH_TIMEOUT_MS = 25_000
const MAX_DIAGNOSTIC_CHARS = 16 * 1024
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024

export interface RipgrepResult {
    exitCode: number
    stdout: string
    stderr: string
}

export interface RipgrepOptions {
    cwd?: string
}

export interface FileSearchOptions {
    cwd?: string
    query: string
    limit: number
}

export function getBinaryPath(): string {
    const binaryName = platform() === 'win32' ? 'rg.exe' : 'rg'
    return resolve(join(runtimePath(), 'tools', 'unpacked', binaryName))
}

export function run(args: string[], options?: RipgrepOptions, signal?: AbortSignal): Promise<RipgrepResult> {
    return execute(args, options?.cwd, undefined, signal)
}

export function matchesFileSearchPath(path: string, query: string): boolean {
    const normalizedPath = platform() === 'win32' ? path.replaceAll('\\', '/') : path
    return matchesSearchQuery(normalizedPath, query)
}

function fileMatcher(query: string): (path: string) => boolean {
    const term = query.trim()
    if (!term) return () => true
    if (isWildcardSearch(term) || term.includes('/') || term.includes('\\')) {
        return path => matchesFileSearchPath(path, term)
    }
    // Plain terms never contain a path separator. Fold the term once and avoid
    // allocating a normalized Windows path for every candidate in a large tree.
    const needle = term.toLowerCase()
    return path => path.toLowerCase().includes(needle)
}

export function selectFileSearchPaths(paths: Iterable<string>, query: string, limit: number): string[] {
    const matches: string[] = []
    const accepts = fileMatcher(query)
    const boundedLimit = Math.max(1, limit)
    for (const path of paths) {
        if (accepts(path)) {
            matches.push(path)
            if (matches.length >= boundedLimit) break
        }
    }
    return matches
}

export function runFileSearch(args: string[], options: FileSearchOptions, signal?: AbortSignal): Promise<RipgrepResult> {
    if (typeof options.query !== 'string' || !Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500) {
        return Promise.reject(new Error('Invalid file search options'))
    }
    // A positive --iglob overrides ignored files and tests only the basename.
    // Strip only the Hub's generated prefilter. Explicit scopes and custom globs stay intact.
    const generated = args.length === 3 && args[0] === '--files' && args[1] === '--iglob' &&
        options.query.trim().length > 0 && !options.query.includes('/') &&
        !isWildcardSearch(options.query) && args[2] === toSearchGlob(options.query)
    return execute(generated ? ['--files'] : args, options.cwd, options, signal)
}

function execute(args: string[], cwd?: string, search?: FileSearchOptions, signal?: AbortSignal): Promise<RipgrepResult> {
    if (signal?.aborted) return Promise.reject(new Error('File search canceled'))
    return new Promise((resolve, reject) => {
        const child = spawn(getBinaryPath(), args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            cwd,
            env: withBunRuntimeEnv(),
            windowsHide: process.platform === 'win32'
        })
        const lines = search ? createInterface({ input: child.stdout, crlfDelay: Infinity }) : undefined
        let stdout = ''
        let stdoutBytes = 0
        let stderr = ''
        let matches = 0
        let reachedLimit = false
        let settled = false
        const timer = setTimeout(() => fail(new Error('File search timed out')), SEARCH_TIMEOUT_MS)
        const cancel = () => fail(new Error('File search canceled'))
        signal?.addEventListener('abort', cancel, { once: true })

        function finish(): boolean {
            if (settled) return false
            settled = true
            clearTimeout(timer)
            signal?.removeEventListener('abort', cancel)
            lines?.close()
            return true
        }

        function fail(error: Error): void {
            if (!finish()) return
            try {
                // A previous limit-triggered SIGTERM can have been sent without the child exiting.
                if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
                reject(error)
            } catch (killError) {
                reject(killError)
            } finally {
                child.stdout.destroy()
                child.stderr.destroy()
            }
        }

        function appendOutput(text: string): void {
            stdoutBytes += Buffer.byteLength(text)
            if (stdoutBytes > MAX_OUTPUT_BYTES) {
                fail(new Error('Ripgrep output exceeded the size limit'))
                return
            }
            stdout += text
        }

        child.on('error', fail)
        child.stderr.on('error', fail)
        child.stderr.setEncoding('utf8').on('data', (text: string) => {
            if (stderr.length < MAX_DIAGNOSTIC_CHARS) stderr += text.slice(0, MAX_DIAGNOSTIC_CHARS - stderr.length)
        })
        if (search && lines) {
            const accepts = fileMatcher(search.query)
            lines.on('error', fail)
            lines.on('line', line => {
                if (settled || reachedLimit || !accepts(line)) return
                appendOutput(`${line}\n`)
                if (!settled && ++matches === search.limit) {
                    reachedLimit = true
                    child.kill()
                }
            })
        } else {
            child.stdout.on('error', fail)
            child.stdout.setEncoding('utf8').on('data', appendOutput)
        }
        child.on('close', code => {
            if (!finish()) return
            if (code === null && !reachedLimit) {
                reject(new Error('Ripgrep terminated unexpectedly'))
                return
            }
            const exitCode = reachedLimit ? 0 : code ?? -1
            if (search && exitCode > 1 && matches === 0) {
                reject(new Error(`File search failed (exit code ${exitCode})`))
                return
            }
            resolve({ exitCode, stdout, stderr })
        })
    })
}
