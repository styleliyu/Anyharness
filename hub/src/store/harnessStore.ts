import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import {
    HarnessConfigurationSchema,
    HarnessConfigSnapshotSchema,
    HarnessConnectionSchema,
    HarnessMemberSchema,
    HarnessOperationSchema,
    HarnessProjectSchema,
    HarnessTaskSchema,
    HarnessTaskControlSchema,
    patchHarnessConfiguration,
    type HarnessConfiguration,
    type HarnessConfigSnapshot,
    type HarnessConnection,
    type HarnessMember,
    type HarnessOperation,
    type HarnessProject,
    type HarnessTask
} from '@hapi/protocol'

export function createHarnessSchema(db: Database): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS harness_projects (
            id TEXT PRIMARY KEY, namespace TEXT NOT NULL, machine_id TEXT NOT NULL,
            path TEXT NOT NULL, data TEXT NOT NULL,
            UNIQUE(namespace, machine_id, path)
        );
        CREATE TABLE IF NOT EXISTS harness_tasks (
            id TEXT PRIMARY KEY, namespace TEXT NOT NULL, project_id TEXT NOT NULL,
            data TEXT NOT NULL, FOREIGN KEY(project_id) REFERENCES harness_projects(id)
        );
        CREATE INDEX IF NOT EXISTS idx_harness_tasks_project ON harness_tasks(namespace, project_id);
        CREATE TABLE IF NOT EXISTS harness_members (
            id TEXT PRIMARY KEY, namespace TEXT NOT NULL, task_id TEXT NOT NULL,
            session_id TEXT, data TEXT NOT NULL,
            UNIQUE(namespace, session_id), FOREIGN KEY(task_id) REFERENCES harness_tasks(id)
        );
        CREATE INDEX IF NOT EXISTS idx_harness_members_task ON harness_members(namespace, task_id);
        CREATE TABLE IF NOT EXISTS harness_configuration (
            namespace TEXT NOT NULL, scope TEXT NOT NULL, target_id TEXT NOT NULL,
            revision INTEGER NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY(namespace, scope, target_id)
        );
        CREATE TABLE IF NOT EXISTS harness_operations (
            namespace TEXT NOT NULL, id TEXT NOT NULL, request TEXT NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY(namespace, id)
        );
        CREATE TABLE IF NOT EXISTS harness_connections (
            id TEXT PRIMARY KEY, namespace TEXT NOT NULL, machine_id TEXT NOT NULL,
            data TEXT NOT NULL, configuration TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_harness_connections_machine ON harness_connections(namespace,machine_id);
        CREATE TABLE IF NOT EXISTS harness_auth_sessions (
            id TEXT PRIMARY KEY, namespace TEXT NOT NULL, connection_id TEXT NOT NULL,
            owner_id TEXT NOT NULL, data TEXT NOT NULL,
            FOREIGN KEY(connection_id) REFERENCES harness_connections(id)
        );
        CREATE TABLE IF NOT EXISTS harness_config_snapshots (
            id TEXT PRIMARY KEY, namespace TEXT NOT NULL, project_id TEXT NOT NULL,
            data TEXT NOT NULL, FOREIGN KEY(project_id) REFERENCES harness_projects(id)
        );
    `)
}

export class HarnessStoreError extends Error {
    constructor(readonly code: 'not_found' | 'revision_conflict' | 'operation_mismatch' | 'path_conflict' | 'control_unsettled' | 'binding_changed' | 'execution_busy', readonly latest?: unknown) {
        super(code)
    }
}

type JsonRow = { data: string }
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
    if (value !== null && typeof value === 'object') {
        const object = value as Record<string, unknown>
        return `{${Object.keys(object).sort().filter(key => object[key] !== undefined)
            .map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`
    }
    return JSON.stringify(value) ?? 'null'
}

export class HarnessStore {
    constructor(private readonly db: Database) {}

    saveSnapshot(namespace: string, snapshot: HarnessConfigSnapshot): HarnessConfigSnapshot {
        const value = HarnessConfigSnapshotSchema.parse(snapshot)
        if (!this.project(namespace, value.projectId)) throw new HarnessStoreError('not_found')
        this.db.query('INSERT INTO harness_config_snapshots (id,namespace,project_id,data) VALUES (?,?,?,?)')
            .run(value.configSnapshotId, namespace, value.projectId, JSON.stringify(value))
        return value
    }

    snapshot(namespace: string, id: string): HarnessConfigSnapshot | null {
        const row = this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_config_snapshots WHERE namespace = ? AND id = ?').get(namespace, id)
        return row ? HarnessConfigSnapshotSchema.parse(JSON.parse(row.data)) : null
    }

    /** Reserve task/member/session identities and the operation before any spawn. */
    prepareTask(namespace: string, operationId: string, request: { configSnapshotId: string; initialLocalId: string; [key: string]: unknown }, projectId: string, expectedRevision: number) {
        return this.db.transaction(() => {
            const accepted = this.acceptOperation(namespace, operationId, 'task-create', request)
            if (!accepted.created) return { created: false, operation: accepted.operation }
            const project = this.project(namespace, projectId)
            if (!project) throw new HarnessStoreError('not_found')
            if (project.revision !== expectedRevision) throw new HarnessStoreError('revision_conflict', project)
            const sessionId = randomUUID()
            const task = HarnessTaskSchema.parse({ ...this.linkSession(namespace, projectId, sessionId, '新任务'),
                creationOperationId: operationId, configSnapshotId: request.configSnapshotId, initialLocalId: request.initialLocalId })
            this.db.query('UPDATE harness_tasks SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(task), namespace, task.taskId)
            const member = this.members(namespace, task.taskId)[0]!
            const operation = this.finishOperation(namespace, operationId, 'running', { task, member, sessionId, runtimeId: randomUUID() })
            return { created: true, operation }
        })()
    }

    confirmMemberRuntime(namespace: string, taskId: string, sessionId: string, runtimeId: string): HarnessMember {
        return this.db.transaction(() => {
            const member = this.members(namespace, taskId).find(value => value.sessionId === sessionId)
            if (!member) throw new HarnessStoreError('not_found')
            if (member.runtimeId === runtimeId) return member
            if (member.runtimeId !== null) throw new HarnessStoreError('revision_conflict', member)
            const updated = HarnessMemberSchema.parse({ ...member, runtimeId, bindingRevision: member.bindingRevision + 1, revision: member.revision + 1 })
            this.db.query('UPDATE harness_members SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(updated), namespace, member.memberId)
            return updated
        })()
    }

    connections(namespace: string, machineId: string): HarnessConnection[] {
        return this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_connections WHERE namespace = ? AND machine_id = ?')
            .all(namespace, machineId).map(row => HarnessConnectionSchema.parse(JSON.parse(row.data)))
    }

    connection(namespace: string, id: string): HarnessConnection | null {
        const row = this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_connections WHERE namespace = ? AND id = ?').get(namespace, id)
        return row ? HarnessConnectionSchema.parse(JSON.parse(row.data)) : null
    }

    connectionConfiguration(namespace: string, id: string): unknown {
        const row = this.db.query<{ configuration: string | null }, [string, string]>('SELECT configuration FROM harness_connections WHERE namespace = ? AND id = ?').get(namespace, id)
        return row?.configuration ? JSON.parse(row.configuration) : undefined
    }

    insertConnection(namespace: string, value: HarnessConnection, configuration?: unknown): void {
        const parsed = HarnessConnectionSchema.parse(value)
        this.db.query('INSERT INTO harness_connections (id,namespace,machine_id,data,configuration) VALUES (?,?,?,?,?)')
            .run(parsed.connectionId, namespace, parsed.machineId, JSON.stringify(parsed), configuration === undefined ? null : JSON.stringify(configuration))
    }

    updateConnection(namespace: string, id: string, expectedRevision: number, changes: Partial<HarnessConnection>): HarnessConnection {
        return this.db.transaction(() => {
            const current = this.connection(namespace, id)
            if (!current) throw new HarnessStoreError('not_found')
            if (current.revision !== expectedRevision) throw new HarnessStoreError('revision_conflict', current)
            const updated = HarnessConnectionSchema.parse({ ...current, ...changes, connectionId: current.connectionId, machineId: current.machineId, revision: current.revision + 1 })
            this.db.query('UPDATE harness_connections SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(updated), namespace, id)
            return updated
        })()
    }

    saveAuthSession(namespace: string, id: string, connectionId: string, ownerId: string, metadata: unknown): void {
        this.db.query(`INSERT INTO harness_auth_sessions (id,namespace,connection_id,owner_id,data) VALUES (?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE namespace=excluded.namespace AND connection_id=excluded.connection_id AND owner_id=excluded.owner_id`)
            .run(id, namespace, connectionId, ownerId, JSON.stringify(metadata))
    }

    authSession(namespace: string, id: string): { connectionId: string; ownerId: string; metadata: unknown } | null {
        const row = this.db.query<{ connection_id: string; owner_id: string; data: string }, [string, string]>('SELECT connection_id,owner_id,data FROM harness_auth_sessions WHERE namespace = ? AND id = ?').get(namespace, id)
        return row ? { connectionId: row.connection_id, ownerId: row.owner_id, metadata: JSON.parse(row.data) } : null
    }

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
            const project: HarnessProject = { projectId: randomUUID(), machineId, path, displayName,
                visibility: 'visible', revision: 0, createdAt: now, updatedAt: now }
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
            const updated = HarnessProjectSchema.parse({ ...project, ...changes, revision: project.revision + 1, updatedAt: Date.now() })
            this.db.query('UPDATE harness_projects SET path = ?, data = ? WHERE namespace = ? AND id = ?')
                .run(updated.path, JSON.stringify(updated), namespace, id)
            return updated
        })()
    }

    tasks(namespace: string, projectId: string): HarnessTask[] {
        return this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_tasks WHERE namespace = ? AND project_id = ?')
            .all(namespace, projectId).map(row => HarnessTaskSchema.parse(JSON.parse(row.data)))
    }

    task(namespace: string, id: string): HarnessTask | null {
        const row = this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_tasks WHERE namespace = ? AND id = ?').get(namespace, id)
        return row ? HarnessTaskSchema.parse(JSON.parse(row.data)) : null
    }

    members(namespace: string, taskId: string): HarnessMember[] {
        return this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_members WHERE namespace = ? AND task_id = ?')
            .all(namespace, taskId).map(row => HarnessMemberSchema.parse(JSON.parse(row.data)))
    }

    taskForSession(namespace: string, sessionId: string): HarnessTask | null {
        const row = this.db.query<{ task_id: string }, [string, string]>(
            'SELECT task_id FROM harness_members WHERE namespace = ? AND session_id = ?').get(namespace, sessionId)
        return row ? this.task(namespace, row.task_id) : null
    }

    runtimeMember(namespace: string, sessionId: string, request: import('@hapi/protocol').HarnessRuntimeRequest): HarnessMember {
        const member = this.members(namespace, request.taskId).find(item => item.memberId === request.memberId)
        if (!member || member.sessionId !== sessionId || member.runtimeId !== request.runtimeId) throw new HarnessStoreError('binding_changed')
        return member
    }

    updateMember(namespace: string, value: HarnessMember): HarnessMember {
        const current = this.members(namespace, value.taskId).find(item => item.memberId === value.memberId)
        if (!current || current.revision !== value.revision) throw new HarnessStoreError('revision_conflict', current)
        const next = HarnessMemberSchema.parse({ ...value, revision: value.revision + 1 })
        this.db.query('UPDATE harness_members SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(next), namespace, next.memberId)
        return next
    }

    beginExecution(namespace: string, sessionId: string, request: import('@hapi/protocol').HarnessRuntimeRequest, configSnapshotId: string): HarnessMember {
        return this.db.transaction(() => {
            const member = this.runtimeMember(namespace, sessionId, request)
            const task = this.task(namespace, member.taskId)!
            if (task.control && task.control.phase !== 'synced') throw new HarnessStoreError('control_unsettled')
            if (member.executionState === 'running') {
                if (member.executionId === request.executionId && member.activeLocalId === request.localId) return member
                throw new HarnessStoreError('execution_busy')
            }
            if (member.role === 'main') {
                if (this.members(namespace, task.taskId).some(item => item.role === 'worker' && (item.executionState !== 'settled'
                    || (item.sessionId && this.db.query('SELECT 1 FROM messages WHERE session_id = ? AND invoked_at IS NULL AND queue_held = 0 LIMIT 1').get(item.sessionId))))) throw new HarnessStoreError('execution_busy')
                const next = HarnessTaskSchema.parse({ ...task, executionId: request.executionId, executionConfigSnapshotId: configSnapshotId,
                    revision: task.revision + 1, updatedAt: Date.now() })
                this.db.query('UPDATE harness_tasks SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(next), namespace, task.taskId)
            } else {
                if (member.executionId !== request.executionId) throw new HarnessStoreError('binding_changed')
                if (task.executionId !== request.executionId) {
                    const main = this.members(namespace, task.taskId).find(item => item.role === 'main')!
                    if (main.executionState !== 'settled' || this.members(namespace, task.taskId).some(item => item.role === 'worker'
                        && item.executionState === 'running' && item.executionId !== request.executionId)) throw new HarnessStoreError('execution_busy')
                    const next = HarnessTaskSchema.parse({ ...task, executionId: request.executionId, revision: task.revision + 1, updatedAt: Date.now() })
                    this.db.query('UPDATE harness_tasks SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(next), namespace, task.taskId)
                }
            }
            return this.updateMember(namespace, { ...member, executionId: request.executionId, activeLocalId: request.localId, executionState: 'running', result: undefined, outcome: undefined })
        })()
    }

    settleExecution(namespace: string, sessionId: string, request: import('@hapi/protocol').HarnessRuntimeRequest): HarnessMember {
        return this.db.transaction(() => {
            const member = this.runtimeMember(namespace, sessionId, request)
            if (!request.localId || member.executionId !== request.executionId || member.activeLocalId !== request.localId) throw new HarnessStoreError('binding_changed')
            return member.executionState === 'settled' ? member : this.updateMember(namespace, { ...member, executionState: 'settled', result: request.result ?? '', outcome: request.outcome ?? 'completed' })
        })()
    }

    reserveWorker(namespace: string, sessionId: string, request: import('@hapi/protocol').HarnessRuntimeRequest) {
        return this.db.transaction(() => {
            const parent = this.runtimeMember(namespace, sessionId, request)
            const task = this.task(namespace, parent.taskId)!
            const previous = this.operation(namespace, request.operationId!)
            if (previous) return this.acceptOperation(namespace, request.operationId!, 'member-create', { sessionId, ...request })
            if (task.control && task.control.phase !== 'synced') throw new HarnessStoreError('control_unsettled')
            if (parent.role !== 'main' || parent.executionState !== 'running' || parent.executionId !== request.executionId
                || parent.activeLocalId !== request.localId
                || task.executionId !== request.executionId || !task.executionConfigSnapshotId) throw new HarnessStoreError('binding_changed')
            const baseline = this.snapshot(namespace, task.executionConfigSnapshotId)!
            if (request.targetMemberId) {
                const worker = this.members(namespace, task.taskId).find(item => item.memberId === request.targetMemberId && item.parentMemberId === parent.memberId)
                if (!worker || worker.executionState !== 'settled' || !worker.configSnapshotId
                    || (worker.sessionId && this.db.query('SELECT 1 FROM messages WHERE session_id = ? AND invoked_at IS NULL LIMIT 1').get(worker.sessionId))) throw new HarnessStoreError('execution_busy')
                const original = this.snapshot(namespace, worker.configSnapshotId)!
                if (canonical(original.main) !== canonical(baseline.worker)) throw new HarnessStoreError('binding_changed')
                const accepted = this.acceptOperation(namespace, request.operationId!, 'member-create', { sessionId, ...request })
                this.updateMember(namespace, { ...worker, executionId: request.executionId, activeLocalId: undefined, executionState: 'starting', result: undefined, outcome: undefined, creationOperationId: request.operationId })
                this.finishOperation(namespace, request.operationId!, 'running', { memberId: worker.memberId, localId: randomUUID(), assignment: request.assignment, dispatch: 'reserved', reused: true })
                return accepted
            }
            const snapshot = this.saveSnapshot(namespace, { ...baseline, configSnapshotId: randomUUID(), createdAt: Date.now(), main: baseline.worker })
            const member: HarnessMember = { memberId: randomUUID(), taskId: task.taskId, parentMemberId: parent.memberId,
                role: 'worker', sessionId: randomUUID(), runtimeId: randomUUID(), bindingRevision: 1, revision: 0,
                configSnapshotId: snapshot.configSnapshotId, executionId: request.executionId, executionState: 'starting', creationOperationId: request.operationId }
            const accepted = this.acceptOperation(namespace, request.operationId!, 'member-create', { sessionId, ...request })
            this.db.query('INSERT INTO harness_members (id,namespace,task_id,session_id,data) VALUES (?,?,?,?,?)')
                .run(member.memberId, namespace, task.taskId, member.sessionId, JSON.stringify(member))
            this.finishOperation(namespace, request.operationId!, 'running', { memberId: member.memberId, localId: randomUUID(), assignment: request.assignment, dispatch: 'reserved' })
            return accepted
        })()
    }

    setTaskControl(namespace: string, taskId: string, expectedRevision: number, control: import('@hapi/protocol').HarnessTaskControl) {
        return this.db.transaction(() => {
            const task = this.task(namespace, taskId)
            if (!task) throw new HarnessStoreError('not_found')
            if ((task.control?.revision ?? 0) !== expectedRevision) throw new HarnessStoreError('revision_conflict', task.control)
            const next = HarnessTaskControlSchema.parse({ ...control, revision: expectedRevision + 1 })
            const updated = HarnessTaskSchema.parse({ ...task, control: next, revision: task.revision + 1, updatedAt: Date.now() })
            this.db.query('UPDATE harness_tasks SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(updated), namespace, taskId)
            return next
        })()
    }

    prepareRestore(namespace: string, taskId: string, operationId: string, expectedRevision: number, targets: unknown[]) {
        return this.db.transaction(() => {
            const previous = this.operation(namespace, operationId)
            if (previous) return this.acceptOperation(namespace, operationId, 'task-restore', { taskId, expectedRevision })
            const task = this.task(namespace, taskId)
            if (!task) throw new HarnessStoreError('not_found')
            if (task.revision !== expectedRevision) throw new HarnessStoreError('revision_conflict', task)
            if (task.restoreOperationId && ['running', 'waiting_confirmation'].includes(this.operation(namespace, task.restoreOperationId)?.state ?? '')) throw new HarnessStoreError('execution_busy')
            const accepted = this.acceptOperation(namespace, operationId, 'task-restore', { taskId, expectedRevision })
            const control = { ...(task.control ?? { revision: 0, members: [] }), policy: 'held' as const, phase: 'unknown' as const, operationId, executionId: task.executionId ?? null }
            const updated = HarnessTaskSchema.parse({ ...task, restoreOperationId: operationId, control: { ...control, revision: control.revision + 1 }, revision: task.revision + 1, updatedAt: Date.now() })
            this.db.query('UPDATE harness_tasks SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(updated), namespace, taskId)
            this.finishOperation(namespace, operationId, 'running', { taskId, targets })
            return accepted
        })()
    }

    replaceRuntime(namespace: string, taskId: string, memberId: string, previousRuntimeId: string, runtimeId: string) {
        const member = this.members(namespace, taskId).find(item => item.memberId === memberId)
        if (!member) throw new HarnessStoreError('not_found')
        if (member.runtimeId === runtimeId) return member
        if (member.runtimeId !== previousRuntimeId) throw new HarnessStoreError('binding_changed')
        return this.updateMember(namespace, { ...member, runtimeId, bindingRevision: member.bindingRevision + 1,
            executionState: 'settled', outcome: 'cancelled', activeLocalId: undefined })
    }

    linkSession(namespace: string, projectId: string, sessionId: string, title: string): HarnessTask {
        return this.db.transaction(() => {
            const existing = this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_members WHERE namespace = ? AND session_id = ?').get(namespace, sessionId)
            if (existing) {
                const member = HarnessMemberSchema.parse(JSON.parse(existing.data))
                const task = this.task(namespace, member.taskId)
                if (!task) throw new HarnessStoreError('not_found')
                return task
            }
            if (!this.project(namespace, projectId)) throw new HarnessStoreError('not_found')
            const now = Date.now()
            const task: HarnessTask = { taskId: randomUUID(), projectId, mainMemberId: randomUUID(), title,
                archived: false, pinned: false, revision: 0, createdAt: now, updatedAt: now }
            const member: HarnessMember = { memberId: task.mainMemberId, taskId: task.taskId, parentMemberId: null,
                role: 'main', sessionId, runtimeId: null, bindingRevision: 0, revision: 0 }
            this.db.query('INSERT INTO harness_tasks (id,namespace,project_id,data) VALUES (?,?,?,?)')
                .run(task.taskId, namespace, projectId, JSON.stringify(task))
            this.db.query('INSERT INTO harness_members (id,namespace,task_id,session_id,data) VALUES (?,?,?,?,?)')
                .run(member.memberId, namespace, task.taskId, sessionId, JSON.stringify(member))
            return task
        })()
    }

    patchTask(namespace: string, id: string, expectedRevision: number, changes: Partial<Pick<HarnessTask, 'title' | 'pinned' | 'archived' | 'configSnapshotId'>>): HarnessTask {
        return this.db.transaction(() => {
            const task = this.task(namespace, id)
            if (!task) throw new HarnessStoreError('not_found')
            if (task.revision !== expectedRevision) throw new HarnessStoreError('revision_conflict', task)
            const updated = HarnessTaskSchema.parse({ ...task, ...changes, revision: task.revision + 1, updatedAt: Date.now() })
            this.db.query('UPDATE harness_tasks SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(updated), namespace, id)
            return updated
        })()
    }

    roleDefinitions(namespace: string, machineId: string): import('@hapi/protocol').HarnessRoleDefinition[] {
        return this.db.query<JsonRow, [string]>('SELECT data FROM harness_configuration WHERE namespace=? AND scope=\'role-definition\'').all(namespace)
            .map(row => JSON.parse(row.data) as { machineId: string; definition: import('@hapi/protocol').HarnessRoleDefinition })
            .filter(row => row.machineId === machineId).map(row => row.definition)
    }
    insertRoleDefinition(namespace: string, machineId: string, definition: import('@hapi/protocol').HarnessRoleDefinition) {
        this.db.query('INSERT INTO harness_configuration(namespace,scope,target_id,revision,data) VALUES(?,\'role-definition\',?,0,?)')
            .run(namespace, definition.roleDefinitionId, JSON.stringify({ machineId, definition }))
    }

    configuration(namespace: string, scope: string, targetId: string): { revision: number; overrides: HarnessConfiguration } {
        const row = this.db.query<{ revision: number; data: string }, [string, string, string]>(
            'SELECT revision,data FROM harness_configuration WHERE namespace = ? AND scope = ? AND target_id = ?').get(namespace, scope, targetId)
        return row ? { revision: row.revision, overrides: HarnessConfigurationSchema.parse(JSON.parse(row.data)) } : { revision: 0, overrides: {} }
    }

    saveConfiguration(namespace: string, scope: string, targetId: string, expectedRevision: number, overrides: HarnessConfiguration) {
        return this.db.transaction(() => {
            const current = this.configuration(namespace, scope, targetId)
            if (current.revision !== expectedRevision) throw new HarnessStoreError('revision_conflict', current)
            const parsed = patchHarnessConfiguration(current.overrides, HarnessConfigurationSchema.parse(overrides))
            this.db.query(`INSERT INTO harness_configuration (namespace,scope,target_id,revision,data) VALUES (?,?,?,?,?)
                ON CONFLICT(namespace,scope,target_id) DO UPDATE SET revision=excluded.revision,data=excluded.data`)
                .run(namespace, scope, targetId, expectedRevision + 1, JSON.stringify(parsed))
            return { revision: expectedRevision + 1, overrides: parsed }
        })()
    }

    operation(namespace: string, id: string): HarnessOperation | null {
        const row = this.db.query<JsonRow, [string, string]>('SELECT data FROM harness_operations WHERE namespace = ? AND id = ?').get(namespace, id)
        return row ? HarnessOperationSchema.parse(JSON.parse(row.data)) : null
    }

    acceptOperation(namespace: string, id: string, kind: string, request: unknown): { created: boolean; operation: HarnessOperation } {
        return this.db.transaction(() => {
            const key = canonical({ kind, request })
            const previous = this.db.query<{ request: string; data: string }, [string, string]>('SELECT request,data FROM harness_operations WHERE namespace = ? AND id = ?').get(namespace, id)
            if (previous) {
                if (previous.request !== key) throw new HarnessStoreError('operation_mismatch')
                return { created: false, operation: HarnessOperationSchema.parse(JSON.parse(previous.data)) }
            }
            const now = Date.now()
            const operation: HarnessOperation = { operationId: id, kind, state: 'accepted', revision: 0,
                createdAt: now, updatedAt: now, result: null, error: null }
            this.db.query('INSERT INTO harness_operations (namespace,id,request,data) VALUES (?,?,?,?)').run(namespace, id, key, JSON.stringify(operation))
            return { created: true, operation }
        })()
    }

    finishOperation(namespace: string, id: string, state: HarnessOperation['state'], result: unknown, error: string | null = null): HarnessOperation {
        const operation = this.operation(namespace, id)
        if (!operation) throw new HarnessStoreError('not_found')
        const updated = HarnessOperationSchema.parse({ ...operation, state, result, error, revision: operation.revision + 1, updatedAt: Date.now() })
        this.db.query('UPDATE harness_operations SET data = ? WHERE namespace = ? AND id = ?').run(JSON.stringify(updated), namespace, id)
        return updated
    }
}
