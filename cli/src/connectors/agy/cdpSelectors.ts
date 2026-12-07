import type { AgyPermissionMode } from '@hapi/protocol'
import {
    DEFAULT_ELECTRON_CDP_PORT,
    type ElectronChatSelectorInput,
} from '@/transports/cdp'

export const AGY_DESKTOP_PERMISSION_MATCHERS: Record<AgyPermissionMode, readonly string[]> = {
    'request-review': ['询问审查', '请求审查', 'ask for review', 'request review'],
    'agent-decides': ['智能体自主决定', 'agent decides', '由智能体决定'],
    'always-proceed': ['无限制', '始终执行', 'unrestricted', 'turbo', 'always proceed'],
}

export function mapDesktopPermissionLabelToMode(label: string | null | undefined): AgyPermissionMode | null {
    const normalized = (label ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
    if (!normalized) return null
    for (const [mode, matchers] of Object.entries(AGY_DESKTOP_PERMISSION_MATCHERS) as Array<[AgyPermissionMode, readonly string[]]>) {
        if (matchers.some((m) => normalized === m.toLowerCase() || normalized.includes(m.toLowerCase()))) {
            return mode
        }
    }
    return null
}

export const ANTIGRAVITY_CDP_VENDOR = 'antigravity' as const
export const ANTIGRAVITY_DEFAULT_CDP_PORT = DEFAULT_ELECTRON_CDP_PORT
export const ANTIGRAVITY_TARGET_TITLE_PATTERN = /antigravity/i
export const ANTIGRAVITY_TARGET_URL_PATTERN = /(vscode-file:|app:|file:|https?:\/\/127\.0\.0\.1|antigravity|workbench)/i

/**
 * Antigravity Desktop 2.0 default DOM/ARIA selector catalog (ordered by priority).
 * Verified against live Antigravity Desktop 2.38.x DOM; legacy fallback selectors kept below.
 * Any field can be hot-patched without recompiling via `~/.anyharness/cdp-selectors/antigravity.json`.
 */
export const ANTIGRAVITY_DEFAULT_SELECTORS: ElectronChatSelectorInput = {
    schemaVersion: 1,
    vendor: ANTIGRAVITY_CDP_VENDOR,
    description: 'Antigravity Desktop 2.0 default Electron CDP selector table (hot-overridable via ~/.anyharness/cdp-selectors/antigravity.json)',
    activeConversationIdAttr: 'data-conversation-id',
    conversationIdAttr: 'data-conversation-id',
    composerInput: [
        '[data-testid="agent-input-box"] [data-lexical-editor="true"][contenteditable="true"]',
        'div[data-lexical-editor="true"][contenteditable="true"]',
        '[data-testid="antigravity-composer-input"]',
        '[data-testid="chat-composer-input"]',
        'div[role="textbox"][contenteditable="true"][aria-label*="Ask" i]',
        'div[role="textbox"][contenteditable="true"][aria-label*="Antigravity" i]',
        'textarea[aria-label*="Ask" i]',
        '.antigravity-composer [contenteditable="true"]',
    ],
    composerRoot: [
        '[data-testid="agent-input-box"]',
        '.antigravity-composer',
    ],
    sendButton: [
        '[data-testid="send-button"]',
        '[data-testid="input-send-button"]',
        '[data-testid="agent-input-box"] button[type="submit"]',
        '[data-testid="antigravity-send-button"]',
        '[data-testid="chat-send-button"]',
        'button[aria-label="Send"]',
        'button[aria-label*="Send message" i]',
        'button[aria-label*="发送"]',
    ],
    stopButton: [
        '[data-testid="input-cancel-button"]',
        '[data-testid="antigravity-stop-button"]',
        '[data-testid="chat-stop-button"]',
        'button[aria-label="Stop"]',
        'button[aria-label*="Cancel" i]',
        'button[aria-label*="停止"]',
    ],
    activeConversationTitle: [
        '[data-testid="breadcrumb-segment"][aria-label^="Conversation:"]',
        '[data-testid="antigravity-active-conversation-title"]',
        '[data-testid="conversation-header-title"]',
        '[aria-current="page"][data-conversation-id]',
        '.antigravity-chat-header [data-conversation-title]',
    ],
    conversationListItem: [
        '[data-testid="conversation-row-sidebar"] a[href^="/c/"]',
        'a[href^="/c/"]',
        '[data-testid="antigravity-conversation-item"]',
        '[data-testid="conversation-list-item"]',
        '[role="listitem"][data-conversation-id]',
        'button[data-conversation-id]',
    ],
    messageListRoot: [
        '[data-testid="conversation-view"]',
        '[data-testid="autoscroll-viewport"]',
        '[data-testid="antigravity-message-list"]',
        '[data-testid="chat-message-list"]',
        '[role="log"][aria-label*="conversation" i]',
        '.antigravity-messages-container',
    ],
    assistantMessage: [
        '[data-testid="agent-response"]',
        '[data-testid="antigravity-assistant-message"]',
        '[data-message-role="assistant"]',
        '[data-role="assistant"]',
    ],
    userMessage: [
        '[data-testid="user-message-content"]',
        '[data-testid="antigravity-user-message"]',
        '[data-message-role="user"]',
        '[data-role="user"]',
    ],
    thinkingIndicator: [
        '[data-testid="input-cancel-button"]',
        '[data-testid="antigravity-thinking-indicator"]',
        '[data-testid="chat-streaming-indicator"]',
        '[aria-busy="true"][data-streaming="true"]',
    ],
    approvalAllowButton: [
        '[data-testid="antigravity-approval-allow"]',
        '[data-testid="permission-allow-button"]',
        'button[aria-label="Accept"]',
        'button[aria-label="Allow"]',
        'button[aria-label="Run"]',
        'button[aria-label*="允许"]',
    ],
    approvalDenyButton: [
        '[data-testid="antigravity-approval-deny"]',
        '[data-testid="permission-deny-button"]',
        'button[aria-label="Reject"]',
        'button[aria-label="Deny"]',
        'button[aria-label*="拒绝"]',
    ],
    modelSelectorTrigger: [
        '[data-testid="model-selector-trigger"]',
        'button[aria-label*="Model" i]',
        '[data-model-label]',
    ],
    permissionsSelectorTrigger: [
        '[data-testid="permissions-selector-trigger"]',
        'button[aria-label*="Permission" i]',
        'button[aria-label*="权限"]',
    ],
    permissionsMenuContainer: [
        '[role="menu"]',
        '[role="listbox"]',
        '[data-radix-popper-content-wrapper]',
    ],
    permissionsMenuItem: [
        '[role="menuitem"]',
        '[role="menuitemradio"]',
        '[role="option"]',
        'button',
    ],
    fileInput: [
        '[data-testid="agent-input-box"] input[type="file"]',
        'input[type="file"][multiple]',
        'input[type="file"]',
    ],
    newConversationButton: [
        '[data-testid="new-conversation-button"]',
        'a[data-testid="new-conversation-button"][href="/"]',
        'a[href="/"][aria-label*="New" i]',
        'button[aria-label*="新建对话"]',
    ],
    projectNewConversationButton: [
        'a[aria-label="项目内新建对话"]',
        'a[aria-label*="New conversation in" i]',
    ],
}
