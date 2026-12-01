import { z } from 'zod'

const JsonMap = z.record(z.string(), z.json())
const ModelFields = {
    name: z.string().min(1).optional(), reasoning: z.boolean().optional(),
    thinkingLevelMap: JsonMap.optional(), input: z.array(z.string()).optional(), inputLimits: JsonMap.optional(),
    cost: JsonMap.optional(), promptCache: JsonMap.optional(), contextWindow: z.number().positive().optional(),
    maxTokens: z.number().positive().optional(), samplingParams: JsonMap.optional(),
    samplingParamsByThinkingLevel: JsonMap.optional(), compat: JsonMap.optional()
}
/** Credential-free subset of pinned Pi 1.4.0 models.json. Unsupported fields block import. */
export const PiProviderConfigurationSchema = z.object({
    name: z.string().min(1).optional(), baseUrl: z.string().url().optional(), api: z.string().min(1).optional(),
    authHeader: z.boolean().optional(), compat: JsonMap.optional(),
    models: z.array(z.object({ id: z.string().min(1), api: z.string().optional(), baseUrl: z.string().url().optional(), ...ModelFields }).strict()).max(1000).optional(),
    modelOverrides: z.record(z.string(), z.object(ModelFields).strict()).optional()
}).strict().superRefine((value, context) => {
    function visit(node: unknown, path: string[]) {
        if (typeof node === 'string' && (node.trim().startsWith('!') || node.includes('${') || /^\$[A-Za-z_]/.test(node))) {
            context.addIssue({ code: 'custom', message: 'Executable and environment expressions require explicit private resolution', path })
        }
        if (!node || typeof node !== 'object') return
        for (const [key, child] of Object.entries(node)) {
            if (/^(apiKey|headers|authorization|password|secret|token|__proto__|constructor|prototype)$/i.test(key)) {
                context.addIssue({ code: 'custom', message: 'Secret or executable fields cannot enter public configuration', path: [...path, key] })
            }
            if (key === 'baseUrl' && typeof child === 'string') {
                try {
                    const url = new URL(child)
                    if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw Error()
                } catch { context.addIssue({ code: 'custom', message: 'Invalid endpoint', path: [...path,key] }) }
            }
            visit(child, [...path,key])
        }
    }
    if (JSON.stringify(value).length > 1024 * 1024) context.addIssue({ code: 'custom', message: 'Configuration too large' })
    visit(value, [])
})
