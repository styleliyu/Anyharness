import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { getAgentLaunchCommand, resolveExecutable } from '@/agent/agentLaunchCommand'

const LaunchSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('executable'), executable: z.string().min(1), args: z.array(z.string()).default([]) }).strict(),
    z.object({ kind: z.literal('node-entry'), executable: z.string().min(1), entrypoint: z.string().min(1), args: z.array(z.string()).default([]) }).strict()
])

export function resolvePiLaunchSpec(env: Record<string, string | undefined> = process.env): { command: string; args: string[] } {
    const raw = env.HAPI_PI_LAUNCH_JSON
    if (raw) {
        const launch = LaunchSchema.parse(JSON.parse(raw))
        for (const file of [launch.executable, ...(launch.kind === 'node-entry' ? [launch.entrypoint] : [])]) {
            if (!isAbsolute(file) || !existsSync(file) || !statSync(file).isFile()) throw new Error('Pi launch entry must be an existing absolute file')
        }
        if (launch.args.some(argument => argument.includes('\0'))) throw new Error('Invalid Pi launch argument')
        return { command: launch.executable, args: launch.kind === 'node-entry' ? [launch.entrypoint, ...launch.args] : launch.args }
    }
    const command = getAgentLaunchCommand('pi', env)
    const executable = resolveExecutable(command, { pathValue: env.PATH, pathExt: env.PATHEXT }) ?? command
    if (/\.(cmd|bat)$/i.test(executable)) {
        // Recognized npm installation only. Do not execute an arbitrary shell script.
        const packageRoot = join(dirname(executable), 'node_modules', '@earendil-works', 'pi-coding-agent')
        const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { bin?: { pi?: string } }
        const entrypoint = manifest.bin?.pi ? resolve(packageRoot, manifest.bin.pi) : ''
        const node = resolveExecutable('node', { pathValue: env.PATH, pathExt: env.PATHEXT })
        if (!node || !entrypoint || !existsSync(entrypoint)) throw new Error('Configure the supported Pi Node executable and CLI entrypoint')
        return { command: node, args: [entrypoint] }
    }
    return { command: executable, args: [] }
}
