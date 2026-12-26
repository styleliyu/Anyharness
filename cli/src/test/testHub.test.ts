import { existsSync } from 'node:fs'
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, inject, it } from 'vitest'
import { getHapiBlobsDir } from '@/constants/uploadPaths'
import { sweepOrphanUploadDirs } from '@/modules/common/handlers/uploads'
import { buildTestChildEnv, createWorkerTempEnv, TEST_OWNED_MARKER_KEY } from './integrationEnv'

it('isolates upload cleanup from sibling workers sharing the same test Hub', async () => {
    const hub = inject('hapiTestHub')
    const child = buildTestChildEnv()
    const here = tmpdir()
    expect(dirname(here)).toBe(hub.tmpHome)
    expect(basename(here)).toMatch(/^w-/)
    for (const key of ['TEMP', 'TMP', 'TMPDIR']) expect(child[key]).toBe(here)
    const sibling = createWorkerTempEnv(hub.tmpHome)
    expect(sibling.TEMP).not.toBe(here)
    expect(getHapiBlobsDir()).toBe(join(here, 'hapi-blobs'))

    async function stageUpload(directory: string) {
        const root = join(directory, 'hapi-blobs')
        await mkdir(root)
        const file = join(root, 'example.part')
        await writeFile(file, 'test', { flag: 'wx' })
        const expired = new Date(Date.now() - 48 * 60 * 60 * 1000)
        await utimes(file, expired, expired)
        return file
    }

    const first = await stageUpload(here)
    const second = await stageUpload(sibling.TEMP)
    expect(await sweepOrphanUploadDirs()).toBe(1)
    expect(existsSync(first)).toBe(false)
    expect(await readFile(second, 'utf8')).toBe('test')
})

it('keeps this project’s isolated Hub and child ownership together', async () => {
    const hub = inject('hapiTestHub')
    expect(basename(hub.tmpHome)).toMatch(/^hapi-test-/)
    expect(existsSync(hub.tmpHome)).toBe(true)
    const child = buildTestChildEnv()
    expect(child[TEST_OWNED_MARKER_KEY]).toBe(hub.tmpHome)
    expect(child.HAPI_HOME).toBe(hub.tmpHome)
    expect(child.HAPI_BUN_EXEC).toBe(hub.bunExec)
    expect(Boolean(hub.token) && child.CLI_API_TOKEN === hub.token).toBe(true)
    const baseUrl = `http://127.0.0.1:${hub.port}`
    expect(child.HAPI_API_URL).toBe(baseUrl)
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(3000) })
    await response.body?.cancel()
    expect(response.ok).toBe(true)
})
