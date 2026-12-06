import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import {
    HarnessProjectSchema,
    type HarnessProject
} from '@hapi/protocol'

export function createHarnessSchema(db: Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS harness_projects (
            id TEXT PRIMARY KEY, namespace TEXT NOT NULL, machine_id TEXT NOT NULL,
            path TEXT NOT NULL, data TEXT NOT NULL,
            UNIQUE(namespace, machine_id, path)
        );
    `)
}

export class HarnessStoreError extends Error {
    constructor(
        readonly code: 'not_found' | 'revision_conflict' | 'operation_mismatch' | 'path_conflict' | 'control_unsettled' | 'binding_changed' | 'execution_busy',
        readonly latest?: unknown
    ) {
        super(code)
    }
}

type JsonRow = { data: string }

export class HarnessStore {
    constructor(private readonly db: Database) {}

    projects(namespace: string, machineId?: string): HarnessProject[] {
        const rows = machineId
            ? this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_projects WHERE namespace = ? AND machine_id = ?').all(namespace, machineId)
            : this.db.query<JsonRow, [string]>('SELECT data FROM harness_projects WHERE namespace = ?').all(namespace)
        return rows.map(row => HarnessProjectSchema.parse(JSON.parse(row.data)))
    }

    project(namespace: string, id: string): HarnessProject | null {
        const row = this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_projects WHERE namespace = ? AND id = ?').get(namespace, id)
        return row ? HarnessProjectSchema.parse(JSON.parse(row.data)) : null
    }

    importProject(namespace: string, machineId: string, path: string, displayName: string): { status: 'created' | 'existing' | 'restored'; project: HarnessProject } {
        return this.db.transaction(() => {
            const existing = this.projects(namespace, machineId).find(project => project.path === path)
            if (existing) {
                if (existing.visibility === 'visible') return { status: 'existing' as const, project: existing }
                return { status: 'restored' as const, project: this.patchProject(namespace, existing.projectId, existing.revision, { visibility: 'visible' }) }
            }
            const now = Date.now()
            const project: HarnessProject = {
                projectId: randomUUID(),
                machineId,
                path,
                displayName,
                visibility: 'visible',
                revision: 0,
                createdAt: now,
                updatedAt: now
            }
            this.db.query('INSERT INTO harness_projects (id,namespace,machine_id,path,data) VALUES (?,?,?,?,?)')
                .run(project.projectId, namespace, machineId, path, JSON.stringify(project))
            return { status: 'created' as const, project }
        })()
    }

    patchProject(namespace: string, id: string, expectedRevision: number, changes: Partial<Pick<HarnessProject, 'displayName' | 'visibility' | 'path'>>): HarnessProject {
        return this.db.transaction(() => {
            const project = this.project(namespace, id)
            if (!project) throw new HarnessStoreError('not_found')
            if (project.revision !== expectedRevision) throw new HarnessStoreError('revision_conflict', project)
            if (changes.path && this.projects(namespace, project.machineId).some(item => item.projectId !== id && item.path === changes.path)) {
                throw new HarnessStoreError('path_conflict')
            }
            const updated = HarnessProjectSchema.parse({
                ...project,
                ...changes,
                revision: project.revision + 1,
                updatedAt: Date.now()
            })
            this.db.query('UPDATE harness_projects SET path = ?, data = ? WHERE namespace = ? AND id = ?')
                .run(updated.path, JSON.stringify(updated), namespace, id)
            return updated
        })()
    }
}
