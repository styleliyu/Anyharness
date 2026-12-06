import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import {
    basename,
    dirname,
    isAbsolute,
    join,
    relative,
    resolve,
    sep,
} from 'node:path'

export function normalizeWindowsDriveRoot(path: string): string {
    return /^[A-Za-z]:$/.test(path) ? `${path}\\` : path
}

function canonicalizeExistingPathSync(path: string): string {
    return normalizeWindowsDriveRoot(realpathSync.native(path))
}

function normalizeRoots(paths: readonly string[]): string[] {
    return Array.from(new Set(paths.map((path) => {
        try {
            return canonicalizeExistingPathSync(path)
        } catch {
            return normalizeWindowsDriveRoot(resolve(path))
        }
    })))
}

function isPathWithinRoots(path: string, roots: readonly string[]): boolean {
    return roots.some((root) => {
        const child = relative(root, path)
        return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
    })
}

const FORBIDDEN_BROWSE_SEGMENTS = new Set([
    '$recycle.bin',
    'system volume information',
    'recovery',
    'perflogs',
    '.ssh',
    '.gnupg',
    '.aws',
    '.kube',
])

const FORBIDDEN_WINDOWS_ROOT_DIRS = new Set([
    'windows',
    'program files',
    'program files (x86)',
    'programdata',
    'windowsapps',
])

function isForbiddenHostBrowsePath(normalizedPath: string): boolean {
    const trimmed = normalizedPath.trim()
    if (!trimmed) return true
    const lower = trimmed.toLowerCase().replace(/\//g, '\\')
    const segments = lower.split('\\').filter(Boolean)
    // Allow bare drive roots like `C:\` or `D:\` for top-level navigation
    if (segments.length <= 1) return false
    // Block top-level Windows OS directories (e.g. C:\Windows, C:\Program Files)
    if (/^[a-z]:$/.test(segments[0]!) && FORBIDDEN_WINDOWS_ROOT_DIRS.has(segments[1]!)) {
        return true
    }
    // Block sensitive credential or system folders anywhere in the path
    for (const seg of segments.slice(1)) {
        if (FORBIDDEN_BROWSE_SEGMENTS.has(seg)) return true
    }
    return false
}

/**
 * Single authority for machine-scoped path access.
 *
 * Browsing allows safe host-wide directory discovery (drive roots & user dirs while
 * blocking OS system and credential folders) so mobile `+ 新窗口` can pick any valid
 * project directory on the computer, while keeping explicit spawn guards intact.
 */
export class MachinePathPolicy {
    readonly workspaceRoots: readonly string[]

    constructor(options: {
        workspaceRoots?: readonly string[]
        denyUnscoped?: boolean
        allowHostBrowse?: boolean
    } = {}) {
        this.workspaceRoots = normalizeRoots(options.workspaceRoots ?? [])
        this.denyUnscoped = options.denyUnscoped ?? process.env.HAPI_WORKSPACE_ACCESS === 'scoped'
        this.allowHostBrowse = options.allowHostBrowse ?? (process.env.HAPI_HOST_MODE === 'unified')
    }

    private readonly denyUnscoped: boolean
    private readonly allowHostBrowse: boolean

    hasWorkspaceRoots(): boolean {
        return this.workspaceRoots.length > 0
    }

    isWithinSpawnRoots(path: string): boolean {
        return this.hasWorkspaceRoots()
            ? isPathWithinRoots(path, this.workspaceRoots)
            : !this.denyUnscoped
    }

    isWithinBrowseRoots(path: string): boolean {
        if (isForbiddenHostBrowsePath(path)) return false
        if (this.hasWorkspaceRoots() && isPathWithinRoots(path, this.workspaceRoots)) {
            return true
        }
        return this.allowHostBrowse || !this.denyUnscoped
    }

    async resolveForCheck(path: string): Promise<string> {
        const absolute = resolve(path)
        try {
            return normalizeWindowsDriveRoot(await realpath(absolute))
        } catch {
            const missing: string[] = []
            let cursor = absolute
            while (cursor !== dirname(cursor)) {
                missing.unshift(basename(cursor))
                cursor = dirname(cursor)
                try {
                    return join(normalizeWindowsDriveRoot(await realpath(cursor)), ...missing)
                } catch {
                    // Continue to the nearest existing ancestor. This resolves
                    // symlinks in the existing prefix before adding a missing tail.
                }
            }
            return normalizeWindowsDriveRoot(absolute)
        }
    }

    async allowsSpawn(path: string): Promise<boolean> {
        return this.isWithinSpawnRoots(await this.resolveForCheck(path))
    }

    async allowsBrowse(path: string): Promise<boolean> {
        return this.isWithinBrowseRoots(await this.resolveForCheck(path))
    }
}
