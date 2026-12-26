const { describe, expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Controller } = require('../controller.cjs');

const offline = { items: [], offline: true };
const payload = id => ({ sessions: [{ id, metadata: { name: id, workspaceKind: 'project' } }] });

async function withWorkspace(run) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-workspace-source-'));
    try {
        const host = new Controller(home, 'unused');
        const reads = [];
        Object.assign(host, {
            phase: 'running', origin: 'http://127.0.0.1:3210', startedAt: 10,
            hostProcess: { pid: 50 }, machineId: 'test-machine',
            token: 'synthetic-cli', jwt: 'synthetic-before', managerToken: 'synthetic-manager',
            api: (route, body, method) => {
                const pending = Promise.withResolvers();
                reads.push({ route, body, method, ...pending });
                return pending.promise;
            }
        });
        host.workspaceService.discoverWorkspaces = () => [];
        await run(host, reads);
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
}

describe('workspace reads belong to the connected Hub', () => {
    test('only the model in a DeepSeek provider tuple reaches task details, search and exact filters', () =>
        withWorkspace(async (host, reads) => {
            const { sessionSettings, matchesSession, matchesSettingFilters } = await import('../ui/logic.js');
            const read = host.activeSessions();
            const limit = 'x-'.repeat(64);
            const tuple = '["deepseek-official","deepseek-v4-pro"]';
            const models = [
                tuple, ' [ "private-provider", " 模型 3.1-beta " ] ',
                JSON.stringify(['private-provider', limit]).padEnd(512),
                ' provider/gpt-5.4:alpha ', 'deepseek-v4-pro'
            ];
            reads[0].resolve({ sessions: models.map((model, i) => ({
                id: String(i), metadata: { flavor: 'dsh' }, model, effort: tuple, serviceTier: tuple
            })) });
            const { items } = await read;
            expect(items.map(item => item.model)).toEqual([
                'deepseek-v4-pro', '模型 3.1-beta', limit, 'provider/gpt-5.4:alpha', 'deepseek-v4-pro'
            ]);
            expect(JSON.stringify(items)).not.toMatch(/deepseek-official|private-provider/);
            expect(matchesSession(items[0], null, 'v4-pro')).toBe(true);
            expect(matchesSession(items[0], null, 'deepseek-official')).toBe(false);
            const settings = sessionSettings(items[0]);
            expect(settings).toEqual([{ key: 'model', label: '模型', raw: 'deepseek-v4-pro', value: 'deepseek-v4-pro' }]);
            expect(items.filter(item => matchesSettingFilters(item, settings)).map(item => item.id)).toEqual(['0', '4']);
        }));

    test('rejects malformed, nested, oversized and sensitive models, including both sides of a credential refresh', () =>
        withWorkspace(async (host, reads) => {
            const read = host.activeSessions();
            host.jwt = 'synthetic-after';
            const credentials = ['Basic private', 'Authorization: private', 'model_pk_private', 'AKIA' + 'X'.repeat(12)];
            const models = [
                '[bad]', '[]', '["one"]', '["a","b","c"]', '[null,"ok"]', '[1,"ok"]', '["a",true]',
                '["a",null]', '[["a"],"ok"]', '["a",["b","ok"]]', '["a",{"model":"ok"}]',
                ['a', 'ok'], { model: 'ok' }, '["private-provider","ok"]'.padEnd(513),
                ...credentials,
                ...[...credentials, '', '  ', '["nested","ok"]', 'x-'.repeat(65), 'sk-sample', 'Bearer confidential',
                    'synthetic-before', 'synthetic-after', 'synthetic-cli', 'https://unknown', 'invalid\nmodel',
                    'invalid\u202emodel', 'D:/private', '<b>unsafe</b>'
                ].map(value => JSON.stringify(['private-provider', value]))
            ];
            reads[0].resolve({ sessions: models.map((model, i) => ({ id: String(i), metadata: { flavor: 'dsh' }, model })) });
            const { items } = await read;
            expect(items).toHaveLength(models.length);
            expect(items.every(row => row.model === null)).toBe(true);
            expect(JSON.stringify(items)).not.toMatch(/private-provider|synthetic-|confidential/);
        }));

    test('does not reuse a read after a process restart or evict the new request on late completion', () =>
        withWorkspace(async (host, reads) => {
            const old = host.activeSessions();
            const joined = host.activeSessions();
            expect(reads).toHaveLength(1);
            host.hostProcess = { pid: 50 };
            const current = host.activeSessions();
            expect(reads.map(read => read.route)).toEqual(['/api/sessions', '/api/sessions']);
            reads[0].resolve(payload('old'));
            expect(await old).toEqual(offline);
            expect(await joined).toEqual(offline);
            const shared = host.activeSessions();
            expect(reads).toHaveLength(2);
            reads[1].resolve(payload('current'));
            const result = await current;
            expect(result.items.map(item => item.id)).toEqual(['current']);
            expect(await shared).toEqual(result);
            expect(JSON.stringify(result)).not.toMatch(/synthetic|test-machine|127\.0\.0\.1/);
        }));

    test('rejects late reads after identity or availability changes even without another caller', () =>
        withWorkspace(async (host, reads) => {
            for (const [key, next] of [
                ['origin', 'http://127.0.0.1:3211'], ['startedAt', 11], ['machineId', 'different'],
                ['token', 'rotated-cli'], ['managerToken', 'rotated-manager'], ['phase', 'stopped'], ['jwt', '']
            ]) {
                const previous = host[key];
                const read = host.activeSessions();
                host[key] = next;
                reads.at(-1).resolve(payload('old'));
                expect(await read).toEqual(offline);
                host[key] = previous;
            }
        }));

    test('retains shared reads across JWT refresh and recovers from failed reads', () =>
        withWorkspace(async (host, reads) => {
            const original = host.activeSessions();
            host.jwt = 'synthetic-new';
            const joined = host.activeSessions();
            expect(reads).toHaveLength(1);
            reads[0].resolve({ sessions: [{ id: 'one', model: 'synthetic-new', effort: 'synthetic-before' }] });
            const result = await original;
            expect(await joined).toEqual(result);
            expect(result.items[0]).toMatchObject({ id: 'one', model: null, effort: null });
            const failed = host.activeSessions();
            reads[1].reject(new Error('temporary'));
            await expect(failed).rejects.toThrow('temporary');
            const retry = host.activeSessions();
            reads[2].resolve(payload('new'));
            expect((await retry).items[0].id).toBe('new');
        }));

    test('an offline transition invalidates the previous request even when the same host reconnects', () =>
        withWorkspace(async (host, reads) => {
            const old = host.activeSessions();
            host.phase = 'stopped';
            expect(await host.activeSessions()).toEqual(offline);
            host.phase = 'running';
            const fresh = host.activeSessions();
            expect(reads).toHaveLength(2);
            reads[1].resolve(payload('reconnected'));
            expect((await fresh).items[0].id).toBe('reconnected');
            reads[0].reject(new Error('obsolete upstream error'));
            expect(await old).toEqual(offline);
        }));

    test('stops old project pagination, discards completed pages and never imports from a stale listing', () =>
        withWorkspace(async (host, reads) => {
            const oldProject = { projectId: 'old', path: host.home };
            const projects = host.projects();
            reads[0].resolve({ items: [oldProject], nextCursor: 'old-cursor' });
            await Promise.resolve();
            expect(reads[1].route).toContain('cursor=old-cursor');
            host.machineId = 'new-machine';
            reads[1].resolve({ items: [oldProject], nextCursor: 'must-not-cross' });
            await Promise.resolve();
            expect(reads).toHaveLength(2);
            expect(await projects).toEqual(offline);

            const folders = host.listWorkspaces();
            host.startedAt++;
            reads[2].resolve({ items: [oldProject], nextCursor: null });
            expect(await folders).toEqual([]);

            const visibility = host.workspaceService.syncProjectVisibility(host.home, true);
            host.hostProcess = { pid: 99 };
            reads[3].resolve({ items: [], nextCursor: null });
            expect(await visibility).toEqual({ synced: false, reason: 'offline' });
            expect(reads).toHaveLength(4);
            expect(reads.every(read => read.route.startsWith('/api/projects?') && !read.body)).toBe(true);
        }));
});
