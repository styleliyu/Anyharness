export interface HostConfigHotReloadPayload {
    workspaceRoots?: string[]
    envOverrides?: Record<string, string | null>
}

export type HostConfigHotReloadHandler = (
    payload: HostConfigHotReloadPayload
) => Promise<{ workspaceRoots?: string[]; machineId?: string | null }>

export interface HubInstance {
    stop(): Promise<void>
    listenPort: number
}

export interface StartHubOptions {
    args?: string[]
    onHotReloadConfig?: HostConfigHotReloadHandler
}

export function startHub(options?: StartHubOptions): Promise<HubInstance>
