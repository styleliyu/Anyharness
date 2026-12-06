const USER_REQUEST_BLOCK_RE = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi
const AGY_SYSTEM_BLOCKS_RE = /<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|CONVERSATION_SUMMARY)>[\s\S]*?<\/\1>/gi
const AGY_ORPHAN_TAGS_RE = /<\/?(?:USER_REQUEST|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/gi
const HAPI_BLOB_MENTION_RE = /@(?:[a-zA-Z]:[\\/]|\/)[^\s"'<>]*?(?:temp[\\/])?hapi-blobs[\\/][^\s"'<>]*/gi

const DSH_RUNTIME_CONTEXT_PREFIX_RE = /^Current runtime context\.\s*This snapshot supersedes\b/i
const DSH_INJECTED_BLOCK_RE = /<(system-reminder|available_skills|runtime-context|environment_context)>[\s\S]*?<\/\1>/gi
const CODEX_MEM_CITATION_BLOCK_RE = /<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/gi
const CODEX_MEM_CITATION_ORPHAN_RE = /<\/?(?:oai-mem-citation|citation_entries|entry|rollout_ids|id)>/gi
const TEMP_BLOB_TITLE_RE = /^@(?:[a-zA-Z]:[\\/]|\/)[^\r\n]*?(?:AppData[\\/]Local[\\/]Temp|temp[\\/]hapi-blobs|hapi-blobs)/i

function basenameOfPath(rawPath: string): string {
    const cleaned = rawPath.replace(/^@/, '').replace(/[\\/]+$/, '')
    const parts = cleaned.split(/[\\/]/)
    return parts[parts.length - 1] || cleaned
}

/**
 * Sanitize Antigravity `USER_INPUT` / preview text for UI bubbles & session summaries:
 * - Unwraps `<USER_REQUEST>...</USER_REQUEST>` when present.
 * - Strips `<ADDITIONAL_METADATA>...</ADDITIONAL_METADATA>` and `<USER_SETTINGS_CHANGE>...</USER_SETTINGS_CHANGE>`.
 * - Strips temporary uploaded `@...\Temp\hapi-blobs\...` raw host paths (preserving a compact
 *   `[附件: filename]` placeholder only if no other user text remains).
 */
export function sanitizeAgyUserText(raw: string): string {
    if (!raw || typeof raw !== 'string') return ''

    let text = raw
    const requestMatches: string[] = []
    USER_REQUEST_BLOCK_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = USER_REQUEST_BLOCK_RE.exec(raw)) !== null) {
        const inner = (match[1] ?? '').replace(/^\r?\n/, '').replace(/\r?\n$/, '').trim()
        if (inner) requestMatches.push(inner)
    }

    if (requestMatches.length > 0) {
        text = requestMatches.join('\n\n')
    } else {
        text = text.replace(AGY_SYSTEM_BLOCKS_RE, '')
        text = text.replace(AGY_ORPHAN_TAGS_RE, '')
    }

    const attachmentNames: string[] = []
    text = text.replace(HAPI_BLOB_MENTION_RE, (token) => {
        const name = basenameOfPath(token)
        if (name) attachmentNames.push(name)
        return ''
    })

    // Collapse empty attachment intro lines or leftover spaces around stripped @blob paths
    const cleaned = text
        .replace(/[ \t]+\r?\n/g, '\n')
        .replace(/\r?\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()

    if (cleaned) return cleaned
    if (attachmentNames.length > 0) {
        return attachmentNames.map(name => `[附件: ${name}]`).join(' ')
    }
    return ''
}

/**
 * Returns true when a DSH `user/message` entry is purely a system-injected snapshot/reminder
 * rather than genuine user input (e.g. `Current runtime context. This snapshot supersedes...`,
 * `<system-reminder>...</system-reminder>`, `<available_skills>...</available_skills>`).
 */
export function isDshSystemInjectedUserMessage(raw: string): boolean {
    if (!raw || typeof raw !== 'string') return false
    const trimmed = raw.trim()
    if (!trimmed) return false
    if (DSH_RUNTIME_CONTEXT_PREFIX_RE.test(trimmed)) return true
    const stripped = trimmed.replace(DSH_INJECTED_BLOCK_RE, '').trim()
    return stripped.length === 0
}

/**
 * Strips DSH system-injected reminder/skills blocks from `user/message` text, returning `''`
 * when the entire message was system-injected noise.
 */
export function sanitizeDshUserText(raw: string): string {
    if (!raw || typeof raw !== 'string') return ''
    if (isDshSystemInjectedUserMessage(raw)) return ''
    return raw
        .replace(DSH_INJECTED_BLOCK_RE, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

/**
 * Strips Codex internal memory-citation XML blocks (`<oai-mem-citation>...</oai-mem-citation>`)
 * from assistant prose so raw internal tags never leak into mobile chat bubbles.
 */
export function sanitizeCodexAssistantText(raw: string): string {
    if (!raw || typeof raw !== 'string') return ''
    return raw
        .replace(CODEX_MEM_CITATION_BLOCK_RE, '')
        .replace(CODEX_MEM_CITATION_ORPHAN_RE, '')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

/**
 * Normalizes a session title candidate by discarding dirty literal values
 * (`"undefined"`, `"null"`, raw `@C:\...\Temp\...` upload paths, whitespace-only strings).
 */
export function sanitizeSessionTitle(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed) return null
    const lower = trimmed.toLowerCase()
    if (lower === 'undefined' || lower === 'null' || lower === '[object object]') return null
    if (TEMP_BLOB_TITLE_RE.test(trimmed)) return null
    return trimmed
}
