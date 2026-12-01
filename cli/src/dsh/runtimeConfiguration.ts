import type { AcpSdkBackend, AcpConfigOptionDescriptor } from '@/agent/backends/acp/AcpSdkBackend'
import type { DshMode } from './types'

type Backend = Pick<AcpSdkBackend, 'getConfigOptionByCategory' | 'setConfigOptionAndReadback'>
export type DshConfigurationResult = {
    applied: DshMode
    status: 'applied' | 'partial'
    error?: string
}

/** DSH uses opaque ACP values, including "" for provider-default effort. */
export class DshRuntimeConfiguration {
    private model?: AcpConfigOptionDescriptor
    private thought?: AcpConfigOptionDescriptor
    private initialModel?: string
    private busy = false
    private unknown = false

    constructor(private readonly backend: Backend, private readonly sessionId: string) {
        this.model = backend.getConfigOptionByCategory(sessionId, 'model')
        this.thought = backend.getConfigOptionByCategory(sessionId, 'thought_level')
        this.initialModel = this.model?.currentValue
    }

    get actual(): DshMode {
        return {
            ...(this.model?.currentValue !== undefined ? { model: this.model.currentValue } : {}),
            // No thought selector means the model offers no configurable effort.
            effort: this.thought?.currentValue || null,
        }
    }

    get effortOptions(): Array<{ value: string; name?: string }> { return this.thought?.options ?? [] }
    get configurationUnknown(): boolean { return this.unknown }

    async apply(request: DshMode): Promise<DshConfigurationResult> {
        if (this.unknown) throw new Error('DSH configuration outcome is unknown; restore the original session before continuing')
        if (this.busy) throw new Error('DSH configuration is already changing')
        this.busy = true
        let changed = false
        try {
            const model = request.model === null ? this.initialModel : request.model
            if (request.model === null && !model) throw new Error('DSH did not report a default model')
            if (model !== undefined && model !== this.model?.currentValue) {
                this.validate(this.model, model, 'model')
                await this.set(this.model!, model)
                changed = true
                if (this.model?.currentValue !== model) throw new Error('DSH adjusted the requested model')
            }
            if (request.effort !== undefined) {
                const effort = request.effort ?? ''
                // A model without thought controls accepts an unset preference only.
                if (!(request.effort === null && !this.thought) && effort !== this.thought?.currentValue) {
                    this.validate(this.thought, effort, 'thinking level')
                    await this.set(this.thought!, effort)
                    changed = true
                    if (this.thought?.currentValue !== effort) throw new Error('DSH adjusted the requested thinking level')
                }
            }
            return { applied: this.actual, status: 'applied' }
        } catch (error) {
            if (this.unknown || !changed) throw error
            return { applied: this.actual, status: 'partial', error: error instanceof Error ? error.message : String(error) }
        } finally {
            this.busy = false
        }
    }

    private validate(option: AcpConfigOptionDescriptor | undefined, value: string, label: string): void {
        if (!option || !option.options.some(item => item.value === value)) throw new Error(`DSH does not offer this ${label}`)
    }

    private async set(option: AcpConfigOptionDescriptor, value: string): Promise<void> {
        try {
            const returned = await this.backend.setConfigOptionAndReadback(this.sessionId, option.id, value)
            const model = returned?.find(item => item.category === 'model')
            const thought = returned?.find(item => item.category === 'thought_level')
            if (!model || model.currentValue === undefined || (thought && thought.currentValue === undefined)) {
                throw new Error('DSH did not return its actual model/thinking configuration')
            }
            this.model = model
            this.thought = thought
        } catch (error) {
            // No separate native get-config method exists. A failed/empty reply
            // cannot establish whether either field changed; never reuse cache.
            this.unknown = true
            throw error
        }
    }
}
