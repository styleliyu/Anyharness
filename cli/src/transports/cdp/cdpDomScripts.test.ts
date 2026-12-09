import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import {
    buildAssertUniqueVisibleScript,
    buildDomSnapshotScript,
    buildInstallMutationObserverScript,
    buildReadActiveConversationScript,
    buildSafeSwitchConversationScript,
} from './cdpDomScripts'
import { ElectronChatSelectorMapSchema } from './selectorSchema'

class TestElement {
    readonly click = vi.fn()
    readonly focus = vi.fn()
    readonly isContentEditable = true

    constructor(
        readonly textContent = '',
        readonly attributes: Record<string, string> = {},
        readonly visible = true,
    ) {}

    getAttribute(name: string) {
        return this.attributes[name] ?? null
    }

    hasAttribute(name: string) {
        return this.getAttribute(name) !== null
    }

    getBoundingClientRect() {
        return { width: this.visible ? 100 : 0, height: 100 }
    }

    querySelectorAll() {
        return []
    }

    contains() {
        return false
    }
}

function browser(elements: Record<string, TestElement[]>, pathname = '/') {
    return {
        Element: TestElement,
        document: {
            querySelectorAll: (selector: string) => elements[selector] ?? [],
            title: '  Workbench - Antigravity  ',
        },
        window: {
            getComputedStyle: () => ({ opacity: '1' }),
            location: { pathname },
        },
    }
}

const selectors = ElectronChatSelectorMapSchema.parse({
    vendor: 'antigravity',
    composerInput: '.input',
    composerRoot: '.composer',
    sendButton: '.send',
    stopButton: '.stop',
    activeConversationTitle: '.title',
    conversationListItem: '.item',
    messageListRoot: '.history',
    assistantMessage: '.assistant',
    userMessage: '.user',
    thinkingIndicator: '.thinking',
    approvalAllowButton: '.allow',
    approvalDenyButton: '.deny',
})

describe('CDP DOM scripts', () => {
    it('focuses a single visible editable control and rejects ambiguity without interacting', () => {
        const composer = new TestElement()
        const hidden = new TestElement('', {}, false)
        const script = buildAssertUniqueVisibleScript(['[data-testid="composer"]'], {
            requireEditable: true,
            action: 'focus',
        })
        expect(runInNewContext(script, browser({ '[data-testid="composer"]': [hidden, composer] })))
            .toMatchObject({ ok: true, editable: true, matchCount: 1 })
        expect(composer.focus).toHaveBeenCalledOnce()
        expect(hidden.focus).not.toHaveBeenCalled()

        const duplicate = new TestElement()
        expect(runInNewContext(script, browser({ '[data-testid="composer"]': [composer, duplicate] })))
            .toMatchObject({ ok: false, reason: 'ambiguous', matchCount: 2 })
        expect(composer.focus).toHaveBeenCalledOnce()
        expect(duplicate.focus).not.toHaveBeenCalled()
    })

    it('reads the conversation ID and title from the visible header or the renderer URL', () => {
        const conversationId = '11111111-2222-4333-8444-555555555555'
        const script = buildReadActiveConversationScript(['.title'], 'data-thread')
        const title = new TestElement('  Workbench   notes  ', { 'data-thread': conversationId })
        expect(runInNewContext(script, browser({ '.title': [title] }))).toEqual({
            conversationId, title: 'Workbench notes', selectorMatched: '.title',
        })
        expect(runInNewContext(script, browser({}, `/c/${conversationId}`))).toEqual({
            conversationId, title: 'Workbench', selectorMatched: 'location.pathname',
        })
    })

    it('switches on a unique conversation identity and leaves ambiguous matches untouched', () => {
        const conversationId = '11111111-2222-4333-8444-555555555555'
        const entry = new TestElement('Notes', { href: `/c/${conversationId}` })
        const duplicate = new TestElement('Notes', { 'data-conversation-id': conversationId })
        const script = buildSafeSwitchConversationScript(['.item'], { conversationId })
        expect(runInNewContext(script, browser({ '.item': [entry] })))
            .toEqual({ switched: true, matchCount: 1 })
        expect(entry.click).toHaveBeenCalledOnce()
        expect(runInNewContext(script, browser({ '.item': [entry, duplicate] })))
            .toEqual({ switched: false, matchCount: 2 })
        expect(entry.click).toHaveBeenCalledOnce()
        expect(duplicate.click).not.toHaveBeenCalled()
    })

    it('rejects an ambiguous history root before installing any stream observers', () => {
        const context = {
            ...browser({ '.history': [new TestElement(), new TestElement()] }),
            MutationObserver: vi.fn(),
        }
        const snapshot = {
            ok: false,
            rootMatchCount: 2,
            assistantMessages: [],
            userMessages: [],
            thinking: false,
            approvalVisible: false,
        }
        expect(runInNewContext(buildDomSnapshotScript(selectors), context)).toEqual(snapshot)
        expect(runInNewContext(buildInstallMutationObserverScript(selectors, 'emit', 120), context))
            .toEqual(snapshot)
        expect(context.MutationObserver).not.toHaveBeenCalled()
    })
})
