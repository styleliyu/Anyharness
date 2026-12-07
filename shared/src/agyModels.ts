import type { AgyModelSummary } from './apiTypes'
import { AGY_MODEL_LABELS } from './models'

export const AGY_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type AgyEffortLevel = typeof AGY_EFFORT_LEVELS[number]

export type AgyModelChoice = {
    modelId: string
    name: string
    supportedEfforts: AgyEffortLevel[]
}

const AGY_EFFORT_LABEL_ALIASES: Record<string, AgyEffortLevel> = {
    low: 'low',
    medium: 'medium',
    med: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    'x-high': 'xhigh',
    'extra high': 'xhigh',
    'very high': 'xhigh',
    max: 'max',
    maximum: 'max',
    '低': 'low',
    '中': 'medium',
    '高': 'high',
    '极高': 'xhigh',
    '最高': 'max',
}

/**
 * Normalize an AGY desktop display label (e.g. "Gemini 4 Neon (High)") or wire id
 * (e.g. "gemini-4-neon-high") into a canonical wire model id so desktop/mobile stay aligned.
 */
export function normalizeAgyModelId(
    raw: string | null | undefined,
    catalog?: readonly AgyModelSummary[]
): string | null {
    const trimmed = raw?.trim()
    if (!trimmed) return null
    const lower = trimmed.toLowerCase()
    if (lower === 'auto' || lower === 'default') return null

    // 1. Exact wire ID or display name match against live catalog
    if (catalog && catalog.length > 0) {
        const byId = catalog.find((entry) => entry.modelId.trim().toLowerCase() === lower)
        if (byId) return byId.modelId.trim()
        const byName = catalog.find((entry) => entry.name?.trim().toLowerCase() === lower)
        if (byName) return byName.modelId.trim()
    }

    // 2. Exact match against built-in AGY_MODEL_LABELS
    for (const [id, label] of Object.entries(AGY_MODEL_LABELS)) {
        if (id.toLowerCase() === lower || label.toLowerCase() === lower) {
            return id
        }
    }

    // 3. Already a slug-like wire id (no spaces, no parens)
    if (/^[a-z0-9][a-z0-9._-]*$/i.test(trimmed)) {
        return lower
    }

    // 4. Parse display label such as "Gemini 4 Neon (High)" or "Claude Sonnet 4.6 (Thinking)"
    const parenMatch = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(trimmed)
    const baseLabel = (parenMatch ? parenMatch[1] : trimmed)!.trim()
    const suffixRaw = (parenMatch ? parenMatch[2] : '')!.trim().toLowerCase()
    const mappedEffort = suffixRaw ? AGY_EFFORT_LABEL_ALIASES[suffixRaw] : undefined

    const slugBase = baseLabel
        .toLowerCase()
        .replace(/(\d+)\.(\d+)/g, '$1.$2')
        .replace(/[^a-z0-9.]+/g, '-')
        .replace(/^-+|-+$/g, '')

    if (!slugBase) return trimmed

    const candidateIds: string[] = []
    if (mappedEffort) {
        candidateIds.push(`${slugBase}-${mappedEffort}`)
        candidateIds.push(`${slugBase.replace(/\./g, '-')}-${mappedEffort}`)
    } else if (suffixRaw === 'thinking') {
        candidateIds.push(`${slugBase.replace(/\./g, '-')}-thinking`)
        candidateIds.push(slugBase.replace(/\./g, '-'))
        candidateIds.push(slugBase)
    } else {
        candidateIds.push(slugBase)
        candidateIds.push(slugBase.replace(/\./g, '-'))
    }

    if (catalog && catalog.length > 0) {
        for (const candidate of candidateIds) {
            const hit = catalog.find((entry) => entry.modelId.trim().toLowerCase() === candidate)
            if (hit) return hit.modelId.trim()
        }
    }
    for (const candidate of candidateIds) {
        if (Object.hasOwn(AGY_MODEL_LABELS, candidate)) {
            return candidate
        }
    }

    return candidateIds[0] ?? trimmed
}

export function splitAgyModelSelection(model: string | null | undefined): {
    model: string | null
    effort: AgyEffortLevel | null
} {
    const value = model?.trim()
    if (!value || value === 'auto' || value === 'default') {
        return { model: null, effort: null }
    }
    // Custom names can end in words such as "high" without being effort variants.
    const match = /^(gemini-.+|claude-.+|gpt-oss-.+)-(low|medium|high|xhigh|max)$/.exec(value)
    return match
        ? { model: match[1]!, effort: match[2] as AgyEffortLevel }
        : { model: value, effort: null }
}

export function getAgyModelChoices(catalog: readonly AgyModelSummary[]): AgyModelChoice[] {
    const effortsByModel = new Map<string, Set<AgyEffortLevel>>()
    for (const entry of catalog) {
        const { model, effort } = splitAgyModelSelection(entry.modelId)
        if (!model || !effort) continue
        const efforts = effortsByModel.get(model) ?? new Set<AgyEffortLevel>()
        efforts.add(effort)
        effortsByModel.set(model, efforts)
    }

    const choices = new Map<string, AgyModelChoice>()
    for (const entry of catalog) {
        const { model, effort } = splitAgyModelSelection(entry.modelId)
        if (!model) continue
        const efforts = effortsByModel.get(model)
        // A single variant (e.g. GPT-OSS Medium) does not establish adjustable effort.
        const adjustable = efforts !== undefined && efforts.size > 1
        const modelId = adjustable ? model : entry.modelId
        if (choices.has(modelId)) continue
        const name = adjustable && effort
            ? (entry.name?.replace(new RegExp(`\\s*\\(${effort}\\)$`, 'i'), '') ?? model)
            : (entry.name ?? entry.modelId)
        choices.set(modelId, {
            modelId,
            name,
            supportedEfforts: adjustable ? AGY_EFFORT_LEVELS.filter((level) => efforts.has(level)) : []
        })
    }
    return [...choices.values()]
}
