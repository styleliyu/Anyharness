import { randomUUID } from 'node:crypto'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { PI_THINKING_LEVELS } from '@hapi/protocol'
import { patchHarnessConfiguration, type HarnessConfiguration, type HarnessConfigSnapshot } from '@hapi/protocol'
import type { HarnessStore } from '../store/harnessStore'

export function inspectHarnessConfiguration(store: HarnessStore, namespace: string, projectId: string, expectedRevision: number, overrides: HarnessConfiguration = {}) {
    const project = store.project(namespace, projectId)
    if (!project || project.visibility !== 'visible') throw new HTTPException(404)
    const machine = store.configuration(namespace, 'machine', project.machineId)
    const defaults = store.configuration(namespace, 'project', projectId)
    if (defaults.revision !== expectedRevision) throw new HTTPException(409, { message: '项目默认已变更，请重新读取配置' })
    const config = patchHarnessConfiguration(patchHarnessConfiguration(machine.overrides, defaults.overrides), patchHarnessConfiguration({}, overrides))
    if (config.runtimeDefinitionId?.mode === 'model-default') throw new HTTPException(422, { message: '运行端不支持模型默认选项' })
    const runtimeDefinitionId = config.runtimeDefinitionId?.mode === 'value' ? config.runtimeDefinitionId.value : `pi:${project.machineId}`
    if (runtimeDefinitionId !== `pi:${project.machineId}`) throw new HTTPException(422, { message: '当前受管任务需要本机独立 Pi 运行端' })
    const resolveRole = (role: typeof config.main): HarnessConfigSnapshot['main'] => {
        const roleId = role?.roleDefinitionId?.mode === 'value' ? role.roleDefinitionId.value : undefined
        const definition = roleId ? store.roleDefinitions(namespace, project.machineId).find(item => item.roleDefinitionId === roleId) : undefined
        if (roleId && !definition) throw new HTTPException(422, { message: '角色定义不存在或不属于当前电脑，请重选' })
        if (definition?.model && (!role?.model || role.model.mode !== 'value')) role = { ...role, model: { mode: 'value', value: definition.model } }
        if (definition?.thinking && (!role?.thinking || role.thinking.mode === 'inherit')) role = { ...role, thinking: { mode: 'value', value: definition.thinking } }
        if (!role?.model || role.model.mode !== 'value') throw new HTTPException(422, { message: '请选择明确的模型服务与模型' })
        const modelChoice = role.model.value
        const connection = store.connection(namespace, modelChoice.connectionId)
        if (!connection || connection.machineId !== project.machineId || connection.providerId !== role.model.value.providerId
            || connection.credentialStatus !== 'configured' || connection.catalogStatus !== 'available'
            || !connection.models.some(model => model.modelId === modelChoice.modelId && model.providerId === connection.providerId)) {
            throw new HTTPException(422, { message: '模型服务未就绪或目录已变化，请在电脑刷新后重选' })
        }
        const thinking = role.thinking?.mode === 'value'
            ? { mode: 'value' as const, value: z.enum(PI_THINKING_LEVELS).parse(role.thinking.value) }
            : { mode: 'model-default' as const }
        return { model: role.model.value, thinking, ...(definition ? { roleDefinitionId: definition.roleDefinitionId, definition } : {}) }
    }
    const main = resolveRole(config.main)
    const worker = config.worker?.model ? resolveRole(config.worker) : resolveRole({ ...config.main, ...config.worker })
    const connectionIds = [...new Set([main.model.connectionId, worker.model.connectionId])]
    const modelSource = (['task', 'project', 'machine'] as const).find((scope, index) => {
        const layer = [overrides, defaults.overrides, machine.overrides][index]?.main
        return main.definition && config.main?.model?.mode !== 'value'
            ? layer?.roleDefinitionId?.mode === 'value' : layer?.model?.mode === 'value'
    })
    const configuration: Omit<HarnessConfigSnapshot, 'configSnapshotId'> = {
        projectId, machineId: project.machineId, runtimeDefinitionId,
        main, worker, policyRevision: 1, createdAt: Date.now(),
        sourceRevisions: [{ scope: 'machine', id: project.machineId, revision: machine.revision }, { scope: 'project', id: projectId, revision: defaults.revision }],
        connections: connectionIds.map(id => {
            const item = store.connection(namespace, id)!
            return { connectionId: id, credentialRevision: item.credentialRevision, catalogRevision: item.catalogRevision }
        })
    }
    return { configuration, modelSource }
}

export function resolveHarnessConfiguration(store: HarnessStore, namespace: string, projectId: string, expectedRevision: number, overrides: HarnessConfiguration = {}): HarnessConfigSnapshot {
    const { configuration } = inspectHarnessConfiguration(store, namespace, projectId, expectedRevision, overrides)
    return store.saveSnapshot(namespace, { ...configuration, configSnapshotId: randomUUID() })
}
