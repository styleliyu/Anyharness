import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

/**
 * Selector list schema: accepts a single CSS selector string or a fallback priority array.
 */
export const CdpSelectorListSchema = z
    .union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1)])
    .transform((value): string[] => (Array.isArray(value) ? value : [value]))

export const ELECTRON_CHAT_SELECTOR_KEYS = [
    'composerInput',
    'composerRoot',
    'sendButton',
    'stopButton',
    'activeConversationTitle',
    'conversationListItem',
    'messageListRoot',
    'assistantMessage',
    'userMessage',
    'thinkingIndicator',
    'approvalAllowButton',
    'approvalDenyButton',
    'modelSelectorTrigger',
    'permissionsSelectorTrigger',
    'permissionsMenuContainer',
    'permissionsMenuItem',
    'fileInput',
    'newConversationButton',
    'projectNewConversationButton',
] as const

export type ElectronChatSelectorKey = (typeof ELECTRON_CHAT_SELECTOR_KEYS)[number]

/**
 * Generic Electron chat UI selector contract (DESIGN#arch-stage0, NFR-4).
 * Adding a new Electron desktop app (e.g. Claude Desktop) only requires providing a selector JSON.
 */
export const ElectronChatSelectorMapSchema = z.object({
    schemaVersion: z.literal(1).default(1),
    vendor: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/),
    description: z.string().optional(),
    activeConversationIdAttr: z.string().trim().min(1).optional(),
    conversationIdAttr: z.string().trim().min(1).optional(),
    composerInput: CdpSelectorListSchema,
    composerRoot: CdpSelectorListSchema.optional(),
    sendButton: CdpSelectorListSchema,
    stopButton: CdpSelectorListSchema,
    activeConversationTitle: CdpSelectorListSchema,
    conversationListItem: CdpSelectorListSchema,
    messageListRoot: CdpSelectorListSchema,
    assistantMessage: CdpSelectorListSchema,
    userMessage: CdpSelectorListSchema,
    thinkingIndicator: CdpSelectorListSchema,
    approvalAllowButton: CdpSelectorListSchema,
    approvalDenyButton: CdpSelectorListSchema,
    modelSelectorTrigger: CdpSelectorListSchema.optional(),
    permissionsSelectorTrigger: CdpSelectorListSchema.optional(),
    permissionsMenuContainer: CdpSelectorListSchema.optional(),
    permissionsMenuItem: CdpSelectorListSchema.optional(),
    fileInput: CdpSelectorListSchema.optional(),
    newConversationButton: CdpSelectorListSchema.optional(),
    projectNewConversationButton: CdpSelectorListSchema.optional(),
})

export type ElectronChatSelectorMap = z.infer<typeof ElectronChatSelectorMapSchema>
export type ElectronChatSelectorInput = z.input<typeof ElectronChatSelectorMapSchema>

/**
 * Partial override schema loaded from `~/.anyharness/cdp-selectors/<vendor>.json` (FR-0.2).
 * Allows hot-patching individual selectors without recompiling when a desktop app updates its DOM.
 */
export const ElectronChatSelectorOverrideSchema = z.object({
    schemaVersion: z.literal(1).optional(),
    description: z.string().optional(),
    activeConversationIdAttr: z.string().trim().min(1).optional(),
    conversationIdAttr: z.string().trim().min(1).optional(),
    composerInput: CdpSelectorListSchema.optional(),
    composerRoot: CdpSelectorListSchema.optional(),
    sendButton: CdpSelectorListSchema.optional(),
    stopButton: CdpSelectorListSchema.optional(),
    activeConversationTitle: CdpSelectorListSchema.optional(),
    conversationListItem: CdpSelectorListSchema.optional(),
    messageListRoot: CdpSelectorListSchema.optional(),
    assistantMessage: CdpSelectorListSchema.optional(),
    userMessage: CdpSelectorListSchema.optional(),
    thinkingIndicator: CdpSelectorListSchema.optional(),
    approvalAllowButton: CdpSelectorListSchema.optional(),
    approvalDenyButton: CdpSelectorListSchema.optional(),
    modelSelectorTrigger: CdpSelectorListSchema.optional(),
    permissionsSelectorTrigger: CdpSelectorListSchema.optional(),
    permissionsMenuContainer: CdpSelectorListSchema.optional(),
    permissionsMenuItem: CdpSelectorListSchema.optional(),
    fileInput: CdpSelectorListSchema.optional(),
    newConversationButton: CdpSelectorListSchema.optional(),
    projectNewConversationButton: CdpSelectorListSchema.optional(),
})

export type ElectronChatSelectorOverride = z.infer<typeof ElectronChatSelectorOverrideSchema>

export interface LoadedElectronSelectors {
    selectors: ElectronChatSelectorMap
    source: 'default' | 'override'
    overridePath: string
    overrideMtimeMs: number | null
    warning?: string
}

export function sanitizeSelectorVendor(vendor: string): string {
    const trimmed = vendor.trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(trimmed)) {
        throw new Error(`非法 CDP 选择器厂商标识 "${vendor}"`)
    }
    return trimmed
}

export function getSelectorOverrideDir(homeDir: string = homedir()): string {
    return join(homeDir, '.anyharness', 'cdp-selectors')
}

export function getSelectorOverridePath(vendor: string, homeDir: string = homedir()): string {
    return join(getSelectorOverrideDir(homeDir), `${sanitizeSelectorVendor(vendor)}.json`)
}

/**
 * Load vendor selectors with automatic hot-override merge from `~/.anyharness/cdp-selectors/<vendor>.json`.
 * Malformed override files never crash the transport; they safely fall back to built-in defaults with a warning.
 */
export function loadElectronSelectors(
    defaultsInput: ElectronChatSelectorInput,
    options: { homeDir?: string; overridePath?: string } = {}
): LoadedElectronSelectors {
    const defaults = ElectronChatSelectorMapSchema.parse(defaultsInput)
    const overridePath = options.overridePath ?? getSelectorOverridePath(defaults.vendor, options.homeDir)

    if (!existsSync(overridePath)) {
        return {
            selectors: defaults,
            source: 'default',
            overridePath,
            overrideMtimeMs: null,
        }
    }

    let mtimeMs: number | null = null
    try {
        mtimeMs = statSync(overridePath).mtimeMs
    } catch {
        mtimeMs = null
    }

    try {
        const raw = readFileSync(overridePath, 'utf8')
        const parsedJson = JSON.parse(raw)
        const override = ElectronChatSelectorOverrideSchema.parse(parsedJson)
        const merged: ElectronChatSelectorMap = {
            ...defaults,
            ...(override.description !== undefined ? { description: override.description } : {}),
            ...(override.activeConversationIdAttr !== undefined ? { activeConversationIdAttr: override.activeConversationIdAttr } : {}),
            ...(override.conversationIdAttr !== undefined ? { conversationIdAttr: override.conversationIdAttr } : {}),
            ...(override.composerInput ? { composerInput: override.composerInput } : {}),
            ...(override.composerRoot ? { composerRoot: override.composerRoot } : {}),
            ...(override.sendButton ? { sendButton: override.sendButton } : {}),
            ...(override.stopButton ? { stopButton: override.stopButton } : {}),
            ...(override.activeConversationTitle ? { activeConversationTitle: override.activeConversationTitle } : {}),
            ...(override.conversationListItem ? { conversationListItem: override.conversationListItem } : {}),
            ...(override.messageListRoot ? { messageListRoot: override.messageListRoot } : {}),
            ...(override.assistantMessage ? { assistantMessage: override.assistantMessage } : {}),
            ...(override.userMessage ? { userMessage: override.userMessage } : {}),
            ...(override.thinkingIndicator ? { thinkingIndicator: override.thinkingIndicator } : {}),
            ...(override.approvalAllowButton ? { approvalAllowButton: override.approvalAllowButton } : {}),
            ...(override.approvalDenyButton ? { approvalDenyButton: override.approvalDenyButton } : {}),
            ...(override.modelSelectorTrigger ? { modelSelectorTrigger: override.modelSelectorTrigger } : {}),
            ...(override.permissionsSelectorTrigger ? { permissionsSelectorTrigger: override.permissionsSelectorTrigger } : {}),
            ...(override.permissionsMenuContainer ? { permissionsMenuContainer: override.permissionsMenuContainer } : {}),
            ...(override.permissionsMenuItem ? { permissionsMenuItem: override.permissionsMenuItem } : {}),
            ...(override.fileInput ? { fileInput: override.fileInput } : {}),
            ...(override.newConversationButton ? { newConversationButton: override.newConversationButton } : {}),
            ...(override.projectNewConversationButton ? { projectNewConversationButton: override.projectNewConversationButton } : {}),
        }
        return {
            selectors: merged,
            source: 'override',
            overridePath,
            overrideMtimeMs: mtimeMs,
        }
    } catch (error) {
        return {
            selectors: defaults,
            source: 'default',
            overridePath,
            overrideMtimeMs: mtimeMs,
            warning: `选择器热覆盖文件解析失败 (${overridePath}): ${error instanceof Error ? error.message : String(error)}`,
        }
    }
}
