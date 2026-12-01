// Executed by the configured Node runtime, independently of the Bun CLI bundle.
export const PI_AUTH_WORKER_SOURCE = String.raw`
import { mkdir, readFile, writeFile, rename, chmod, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { findPackageJSON } from 'node:module';

const sdkUrl = pathToFileURL(process.env.HAPI_PI_SDK_ENTRY);
const { ModelRuntime } = await import(sdkUrl.href);
const { AuthStorage } = await import(new URL('./core/auth-storage.js', sdkUrl).href);
const { ModelConfig } = await import(new URL('./core/model-config.js', sdkUrl).href);
// This dependency exposes compat only under the ESM import condition; using
// createRequire.resolve would incorrectly apply its missing require condition.
const aiManifestPath = findPackageJSON('@earendil-works/pi-ai', sdkUrl);
if (!aiManifestPath) throw new Error('pi_sdk_incompatible');
const aiManifest = JSON.parse(await readFile(aiManifestPath, 'utf8'));
const compatEntry = aiManifest.exports?.['./compat']?.import;
if (typeof compatEntry !== 'string') throw new Error('pi_sdk_incompatible');
const { getSupportedThinkingLevels } = await import(new URL(compatEntry, pathToFileURL(aiManifestPath)).href);
const root = process.env.HAPI_PI_AUTH_ROOT;
const connections = new Map();
const authSessions = new Map();
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
const safeId = value => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9-]{1,128}$/.test(value)) throw new Error('invalid_identity');
    return value;
};
async function protect(directory) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') { await chmod(directory, 0o700); return; }
    const account = process.env.USERDOMAIN && process.env.USERNAME ? process.env.USERDOMAIN + '\\' + process.env.USERNAME : process.env.USERNAME;
    if (!account) throw new Error('storage_unavailable');
    await new Promise((resolve, reject) => {
        const child = spawn('icacls.exe', [directory, '/inheritance:r', '/grant:r', account + ':(OI)(CI)F'], { stdio: 'ignore', windowsHide: true });
        child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error('storage_unavailable')));
    });
}
async function connection(input) {
    const id = safeId(input.connectionId);
    const cached = connections.get(id);
    if (cached && cached.revision === input.revision) return cached;
    const directory = join(root, id);
    await protect(directory);
    const authPath = join(directory, 'auth.json');
    const modelsPath = join(directory, 'models.json');
    if (input.configuration) {
        const pending = modelsPath + '.pending';
        await writeFile(pending, JSON.stringify(input.configuration), { mode: 0o600 });
        if ((await ModelConfig.load(pending)).getError()) { await unlink(pending); throw new Error('invalid_models_configuration'); }
        await rename(pending, modelsPath);
    }
    const storage = AuthStorage.create(authPath);
    const value = { runtime: null, storage, directory, revision: input.revision, onCredentialSaved: null };
    const credentials = {
        read: (...args) => storage.read(...args), list: (...args) => storage.list(...args), delete: (...args) => storage.delete(...args),
        modify: async (...args) => { const result = await storage.modify(...args); value.onCredentialSaved?.(); return result; }
    };
    const runtime = await ModelRuntime.create({ credentials, modelsPath: existsSync(modelsPath) ? modelsPath : null, refreshOnCreate: false, allowModelNetwork: false });
    value.runtime = runtime;
    connections.set(id, value);
    return value;
}
function providerSummary(provider) {
    return { providerId: provider.id, name: provider.name || provider.id, authMethods: [
        ...(provider.auth?.apiKey ? ['api_key'] : []), ...(provider.auth?.oauth ? ['oauth'] : [])
    ] };
}
async function catalog(value, providerId) {
    await value.runtime.refresh({ providers: [providerId], allowNetwork: false });
    const configured = value.runtime.hasConfiguredAuth(providerId);
    const models = value.runtime.getAvailableSnapshot().filter(model => model.provider === providerId).map(model => ({
        modelId: model.id, providerId: model.provider, name: model.name || model.id,
        reasoning: model.reasoning === true, inputKinds: Array.isArray(model.input) ? model.input : ['text'],
        thinkingLevels: getSupportedThinkingLevels(model), capabilitySource: 'sdk'
    }));
    return { credentialStatus: configured ? 'configured' : 'missing', models, observedAt: Date.now() };
}
function publicSession(session) {
    return { authSessionId: session.id, connectionId: session.connectionId, state: session.state,
        revision: session.revision, expiresAt: session.expiresAt, credentialsSaved: session.credentialsSaved,
        interaction: session.interaction, authLink: session.authLink, error: session.error };
}
function statusChanged(session) {
    emit({ event: 'auth-state', data: { authSessionId: session.id, connectionId: session.connectionId,
        state: session.state, revision: session.revision, expiresAt: session.expiresAt, credentialsSaved: session.credentialsSaved } });
}
async function dispatch(request) {
    const input = request.input || {};
    if (request.action === 'providers') {
        const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false, credentials: {
            read: async () => undefined, list: async () => [], modify: async () => { throw new Error('read_only'); }, delete: async () => { throw new Error('read_only'); }
        } });
        return { providers: runtime.getProviders().map(providerSummary) };
    }
    if (['auth-status', 'auth-respond', 'auth-cancel'].includes(request.action)) {
        const session = authSessions.get(safeId(input.authSessionId));
        if (!session) throw new Error('auth_session_missing');
        if (Date.now() >= session.expiresAt && !session.credentialsSaved && ['starting','awaiting_user','authorizing'].includes(session.state)) {
            session.controller.abort(); session.pending?.reject(new Error('expired')); session.pending = null;
            session.interaction = null; session.state = 'expired'; session.revision++; statusChanged(session);
        }
        if (request.action === 'auth-respond') {
            if (!session.pending || session.revision !== input.expectedRevision || session.interaction?.interactionId !== input.interactionId) throw new Error('request_resolved');
            if (typeof input.value !== 'string') throw new Error('invalid_response');
            const pending = session.pending; session.pending = null; session.interaction = null;
            session.state = 'authorizing'; session.revision++; statusChanged(session); pending.resolve(input.value);
        } else if (request.action === 'auth-cancel') {
            if (session.revision !== input.expectedRevision) throw new Error('request_resolved');
            if (session.credentialsSaved) return publicSession(session);
            session.controller.abort(); session.pending?.reject(new Error('cancelled')); session.pending = null;
            session.interaction = null; session.state = 'cancelled'; session.revision++; statusChanged(session);
        }
        return publicSession(session);
    }
    if (request.action === 'auth-begin' && authSessions.has(input.authSessionId)) return publicSession(authSessions.get(input.authSessionId));
    if ([...authSessions.values()].some(item => item.connectionId === input.connectionId && !item.finished)) throw new Error('authorization_active');
    const value = await connection(input);
    const providerId = input.providerId;
    if (request.action === 'configure' || request.action === 'refresh') return catalog(value, providerId);
    if (request.action === 'credential') {
        if (typeof input.secret !== 'string' || !input.secret.trim()) throw new Error('invalid_credential');
        await value.storage.modify(providerId, async () => ({ type: 'api_key', key: input.secret }));
        try {
            await value.runtime.setRuntimeApiKey(providerId, input.secret);
            return { credentialsSaved: true, ...(await catalog(value, providerId)) };
        } catch { return { credentialsSaved: true, credentialStatus: 'configured', catalogError: 'catalog_refresh_failed' }; }
    }
    if (request.action === 'logout') {
        await value.storage.delete(providerId);
        try {
            await value.runtime.removeRuntimeApiKey(providerId);
            await value.runtime.logout(providerId);
            return { credentialsSaved: false, ...(await catalog(value, providerId)) };
        } catch { return { credentialsSaved: false, credentialStatus: 'missing', catalogError: 'catalog_refresh_failed' }; }
    }
    if (request.action === 'auth-begin') {
        const id = safeId(input.authSessionId);
        if (authSessions.has(id)) return publicSession(authSessions.get(id));
        const provider = value.runtime.getProvider(providerId);
        if (!provider || input.method !== 'oauth' || !provider.auth?.oauth) throw new Error('unsupported_auth');
        // A prior in-memory API key must not shadow the OAuth credential being saved.
        await value.runtime.removeRuntimeApiKey(providerId);
        if ([...authSessions.values()].some(item => item.connectionId === input.connectionId && ['starting','awaiting_user','authorizing'].includes(item.state))) throw new Error('authorization_active');
        const controller = new AbortController();
        const session = { id, connectionId: input.connectionId, state: 'starting', revision: 0,
            expiresAt: Date.now() + 10 * 60 * 1000, credentialsSaved: false, interaction: null, authLink: null, error: null, controller, pending: null, finished: false };
        authSessions.set(id, session);
        value.onCredentialSaved = () => { session.credentialsSaved = true; session.state = 'credentials_saved'; session.revision++; statusChanged(session); };
        const update = interaction => { session.interaction = { ...interaction, interactionId: randomUUID() }; session.state = 'awaiting_user'; session.revision++; statusChanged(session); };
        const expiry = setTimeout(() => { if (!session.credentialsSaved && !['completed','failed','cancelled'].includes(session.state)) {
            controller.abort(); session.pending?.reject(new Error('expired')); session.pending = null;
            session.interaction = null; session.state = 'expired'; session.revision++; statusChanged(session);
        } }, 10 * 60 * 1000);
        void value.runtime.login(providerId, 'oauth', {
            signal: controller.signal,
            prompt: prompt => new Promise((resolve, reject) => {
                const aborted = () => { if (session.pending?.resolve === resolve) { session.pending = null; session.interaction = null; session.revision++; statusChanged(session); reject(new Error('cancelled')); } };
                if (prompt.signal?.aborted || controller.signal.aborted) return reject(new Error('cancelled'));
                prompt.signal?.addEventListener('abort', aborted, { once: true });
                controller.signal.addEventListener('abort', aborted, { once: true });
                session.pending = { resolve, reject };
                update({ kind: prompt.type, message: prompt.message, placeholder: prompt.placeholder, options: prompt.options });
            }),
            notify: event => {
                if (event.type === 'auth_url') {
                    // Unknown/loopback callback requirements stay on the computer.
                    session.authLink = { url: event.url, completionLocation: 'computer-browser' };
                    update({ kind: event.type, url: event.url, message: event.instructions, completionLocation: 'computer-browser' });
                } else if (event.type === 'device_code') {
                    session.expiresAt = Math.min(session.expiresAt, Date.now() + (event.expiresInSeconds || 600) * 1000);
                    update({ kind: event.type, url: event.verificationUri, userCode: event.userCode, completionLocation: 'phone-browser' });
                } else { session.state = session.pending ? 'awaiting_user' : 'authorizing'; session.revision++; statusChanged(session); }
            }
        }, { agentName: 'AnyHarness', getDeviceId: () => process.env.HAPI_PI_DEVICE_ID }).then(async () => {
            session.credentialsSaved = true; session.state = 'refreshing'; session.interaction = null; session.revision++; statusChanged(session);
            await catalog(value, providerId); session.state = 'completed'; session.revision++; statusChanged(session);
        }).catch(async error => {
            session.credentialsSaved = error?.name === 'CredentialSynchronizationError' || session.credentialsSaved;
            if (!['cancelled','expired'].includes(session.state) || session.credentialsSaved) {
                session.state = session.credentialsSaved ? 'credentials_saved' : 'failed';
                session.error = session.credentialsSaved ? 'catalog_refresh_failed' : 'authorization_failed';
            }
            session.interaction = null; session.pending = null; session.revision++; statusChanged(session);
        }).finally(() => { clearTimeout(expiry); value.onCredentialSaved = null; session.finished = true; });
        return publicSession(session);
    }
    throw new Error('unsupported_action');
}
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        let request; try { request = JSON.parse(line); } catch { continue; }
        Promise.resolve().then(() => dispatch(request)).then(result => emit({ id: request.id, result })).catch(error => {
            const code = ['invalid_identity','invalid_response','invalid_credential','auth_session_missing','request_resolved','unsupported_auth','authorization_active','storage_unavailable','unsupported_action'].includes(error?.message) ? error.message : 'bridge_failed';
            emit({ id: request.id, error: code });
        });
    }
});
process.stdin.on('end', () => { for (const session of authSessions.values()) session.controller.abort(); process.exit(0); });
emit({ ready: true });
`;
