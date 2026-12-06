import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { Store } from './index'

describe('AnyHarness project ownership', () => {
    it('keeps identities and restores removed projects across a restart', () => {
        const directory = mkdtempSync(join(tmpdir(), 'anyharness-store-'))
        const database = join(directory, 'hub.sqlite')
        let store = new Store(database)
        try {
            const project = store.harness.importProject('one', 'computer', 'D:\\work\\one', 'One').project
            store.harness.patchProject('one', project.projectId, project.revision, { visibility: 'removed' })
            store.close()
            store = new Store(database)
            const restored = store.harness.importProject('one', 'computer', project.path, 'Ignored')
            expect(restored.status).toBe('restored')
            expect(restored.project.projectId).toBe(project.projectId)
            expect(store.harness.project('two', project.projectId)).toBeNull()
        } finally {
            store.close()
            const child = relative(tmpdir(), directory)
            if (child && !child.startsWith('..') && !isAbsolute(child)) rmSync(directory, { recursive: true, force: true })
        }
    })

    it('rejects stale edits and cannot silently merge another project during relink', () => {
        const store = new Store(':memory:')
        try {
            const first = store.harness.importProject('one', 'computer', '/one', 'First').project
            store.harness.importProject('one', 'computer', '/two', 'Second')
            const edited = store.harness.patchProject('one', first.projectId, 0, { displayName: 'Edited' })
            expect(() => store.harness.patchProject('one', first.projectId, 0, { displayName: 'Stale' })).toThrow('revision_conflict')
            expect(() => store.harness.patchProject('one', first.projectId, edited.revision, { path: '/two' })).toThrow('path_conflict')
            expect(store.harness.project('one', first.projectId)?.displayName).toBe('Edited')
            expect(store.harness.project('one', first.projectId)?.path).toBe('/one')
        } finally { store.close() }
    })
})
