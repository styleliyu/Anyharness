import { BUILTIN_CONNECTOR_MANIFESTS } from './connectorContract'
import type { AgentFlavor } from './modes'

export const Capabilities = {
    ModelChange: 'model-change',
    Effort: 'effort',
} as const

export type Capability = typeof Capabilities[keyof typeof Capabilities]

const FLAVOR_CAPS: Record<AgentFlavor, ReadonlySet<Capability>> = {
    agy: new Set([Capabilities.ModelChange, Capabilities.Effort]),
    codex: new Set([Capabilities.ModelChange]),
    dsh: new Set([Capabilities.ModelChange, Capabilities.Effort]),
}

const FLAVOR_LABELS: Record<AgentFlavor, string> = Object.fromEntries(
    BUILTIN_CONNECTOR_MANIFESTS.map((manifest) => [manifest.id, manifest.displayName])
) as Record<AgentFlavor, string>

export function isKnownFlavor(flavor: string | null | undefined): flavor is AgentFlavor {
    return typeof flavor === 'string' && Object.hasOwn(FLAVOR_CAPS, flavor)
}

export function hasCapability(flavor: string | null | undefined, cap: Capability): boolean {
    if (!isKnownFlavor(flavor)) return false
    return FLAVOR_CAPS[flavor].has(cap)
}

export function getFlavorLabel(flavor: string | null | undefined): string {
    if (!isKnownFlavor(flavor)) return 'Unknown'
    return FLAVOR_LABELS[flavor]
}

export function supportsModelChange(flavor: string | null | undefined): boolean {
    return hasCapability(flavor, Capabilities.ModelChange)
}

export function supportsEffort(flavor: string | null | undefined): boolean {
    return hasCapability(flavor, Capabilities.Effort)
}

export function isCodexFamilyFlavor(flavor: string | null | undefined): boolean {
    return flavor === 'codex'
}
