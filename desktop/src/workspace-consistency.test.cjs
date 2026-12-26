const { describe, expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WorkspaceService } = require('./services/workspace-service.cjs');

describe('Stage 3 Desktop workspace consistency & scratch isolation', () => {
    test('syncProjectVisibility patches Hub project visibility to removed and restores visible (FR-3.1)', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-ws-sync-'));
        const repoDir = path.join(home, 'repo-a');
        fs.mkdirSync(repoDir, { recursive: true });
        const canonicalRepo = fs.realpathSync(repoDir);

        const calls = [];
        let projectRow = {
            projectId: 'proj-1',
            machineId: 'm-1',
            path: canonicalRepo,
            displayName: 'repo-a',
            visibility: 'visible',
            revision: 3
        };

        const service = new WorkspaceService({
            home,
            getConfig: () => ({ workspaceRoots: [canonicalRepo], hiddenWorkspaces: [], manualWorkspaces: [] }),
            isRunning: () => true,
            hasAuth: () => true,
            getMachineId: () => 'm-1',
            api: async (route, body, method) => {
                calls.push({ route, body, method });
                if (route.startsWith('/api/projects?')) {
                    return { items: [projectRow], nextCursor: null };
                }
                if (method === 'PATCH' && route === '/api/projects/proj-1') {
                    projectRow = { ...projectRow, visibility: body.visibility, revision: projectRow.revision + 1 };
                    return { project: projectRow };
                }
                throw new Error(`Unexpected route ${method} ${route}`);
            }
        });

        const hideRes = await service.syncProjectVisibility(canonicalRepo, false);
        expect(hideRes.synced).toBe(true);
        expect(hideRes.action).toBe('removed');
        expect(projectRow.visibility).toBe('removed');
        expect(calls.some(c => c.method === 'PATCH' && c.body?.visibility === 'removed' && c.body?.expectedRevision === 3)).toBe(true);

        const restoreRes = await service.syncProjectVisibility(canonicalRepo, true);
        expect(restoreRes.synced).toBe(true);
        expect(restoreRes.action).toBe('restored');
        expect(projectRow.visibility).toBe('visible');

        fs.rmSync(home, { recursive: true, force: true });
    });

    test('controlled scratch workspace is isolated, excluded from project cards, and rejects outside paths (FR-3.2, RL-8)', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-ws-scratch-'));
        const projectDir = path.join(home, 'project-alpha');
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-ws-outside-'));
        fs.mkdirSync(projectDir, { recursive: true });
        const canonicalProject = fs.realpathSync(projectDir);

        const config = {
            workspaceRoots: [canonicalProject],
            hiddenWorkspaces: [],
            manualWorkspaces: []
        };
        const service = new WorkspaceService({
            home,
            getConfig: () => config,
            isRunning: () => true,
            hasAuth: () => true,
            getMachineId: () => 'm-1',
            api: async (route) => {
                if (route.startsWith('/api/projects')) return { items: [], nextCursor: null };
                if (route.startsWith('/api/sessions')) {
                    return {
                        sessions: [
                            {
                                id: 'sess-scratch-empty',
                                active: true,
                                thinking: false,
                                updatedAt: 2000,
                                metadata: { flavor: 'agy', path: '', name: '自由讨论', workspaceKind: 'scratch' }
                            },
                            {
                                id: 'sess-scratch-dir',
                                active: false,
                                thinking: false,
                                updatedAt: 1500,
                                metadata: { flavor: 'codex', path: service.ensureScratchDirectory(), name: '随手问问' }
                            },
                            {
                                id: 'sess-project',
                                active: true,
                                thinking: false,
                                updatedAt: 1000,
                                metadata: { flavor: 'agy', path: canonicalProject, name: '项目任务' }
                            }
                        ]
                    };
                }
                return {};
            }
        });

        const scratchDir = service.ensureScratchDirectory();
        expect(fs.existsSync(scratchDir)).toBe(true);
        expect(service.isScratchPath(scratchDir)).toBe(true);
        expect(service.isScratchPath(canonicalProject)).toBe(false);

        const runnerRoots = service.runnerWorkspaceRoots(config);
        expect(runnerRoots).toContain(canonicalProject);
        expect(runnerRoots).toContain(scratchDir);
        // Original config.workspaceRoots is NOT polluted with scratch
        expect(config.workspaceRoots).toEqual([canonicalProject]);

        // Sandbox guard allows project + scratch, rejects arbitrary outside directory (RL-8)
        expect(service.resolveAllowedDirectory(scratchDir)).toBe(scratchDir);
        expect(service.resolveAllowedDirectory(canonicalProject)).toBe(canonicalProject);
        expect(() => service.resolveAllowedDirectory(outsideDir)).toThrow();

        // listWorkspaces excludes scratch from ordinary project cards
        const list = await service.listWorkspaces({ agyHomes: [], codexHomes: [], dshHomes: [] });
        expect(list.some(item => service.isScratchPath(item.path))).toBe(false);
        expect(list.some(item => item.path === canonicalProject)).toBe(true);

        // activeSessions marks both empty-path and scratch-dir sessions as scratch
        const { items } = await service.activeSessions();
        expect(items.find(s => s.id === 'sess-scratch-empty')?.workspaceKind).toBe('scratch');
        expect(items.find(s => s.id === 'sess-scratch-dir')?.workspaceKind).toBe('scratch');
        expect(items.find(s => s.id === 'sess-project')?.workspaceKind).toBe('project');

        fs.rmSync(home, { recursive: true, force: true });
        fs.rmSync(outsideDir, { recursive: true, force: true });
    });
});

test('workspace includes late pending windows and uses the full request count instead of previews', async () => {
    const sessions = Array.from({ length: 50 }, (_, id) => ({ id: String(id), pendingRequestsCount: 0 }));
    const title = 'A'.repeat(70) + ' needle';
    sessions.push(
        { id: 'ask', metadata: { name: title }, active: true, thinking: true, pendingRequestsCount: 6, pendingRequestKinds: ['input'], pendingRequests: Array(5) },
        { id: 'lost', active: false, pendingRequestsCount: 7, todoProgress: { completed: 2, total: 4 }, futureScheduledMessageCount: 1, nextScheduledAt: 123, backgroundTaskCount: 2 },
        { id: 'old', active: false, pendingRequestsCount: 2, metadata: { lifecycleState: 'archived' } }
    );
    const service = new WorkspaceService({
        home: os.tmpdir(), isRunning: () => true, hasAuth: () => true,
        api: async route => {
            const limit = new URL(route, 'http://localhost').searchParams.get('limit');
            return { sessions: sessions.slice(0, limit ? Number(limit) : sessions.length) };
        }
    });
    const { items } = await service.activeSessions();
    expect(items[0]).toMatchObject({ id: 'ask', title, pendingCount: 6, pendingRequestKinds: ['input'] });
    expect(items.find(item => item.id === 'lost')).toMatchObject({
        pendingCount: 0, unresolvedCount: 7, todoProgress: { completed: 2, total: 4 },
        futureScheduledMessageCount: 1, nextScheduledAt: 123, backgroundTaskCount: 2
    });
    expect(items.find(item => item.id === 'old')).toMatchObject({ lifecycleState: 'archived', pendingCount: 0 });
});

describe('workspace session configuration', () => {
    const absent = { model: null, modelReasoningEffort: null, effort: null, serviceTier: null };

    async function project(sessions, getSecrets) {
        const service = new WorkspaceService({
            home: os.tmpdir(), isRunning: () => true, hasAuth: () => true, getSecrets,
            api: async route => {
                expect(route).toBe('/api/sessions');
                return { sessions };
            }
        });
        return (await service.activeSessions()).items;
    }

    test('agrees with the shared snapshot, legacy summary and tier updates including custom identifiers', async () => {
        const { summary, legacySummary, updates } = require('../../shared/fixtures/sessions/service-tier.json');
        for (const row of [summary, legacySummary, ...updates.map(update => update.expectedSummary)]) {
            const [projected] = await project([row]);
            expect(projected).toMatchObject({
                model: row.model, modelReasoningEffort: row.modelReasoningEffort,
                effort: row.effort, serviceTier: row.serviceTier ?? null
            });
        }
    });

    test('keeps model, reasoning, agent effort and service tier distinct without passing through session data', async () => {
        const rows = await project([
            {
                id: 'codex', metadata: { flavor: 'codex', name: 'Review' },
                model: ' provider/gpt-5.4:alpha ', modelReasoningEffort: 'xhigh', effort: 'budget_4k', serviceTier: 'fast',
                messages: ['private-input'], pendingRequests: [{ input: 'private-args' }],
                agentState: { requests: { approval: { arguments: 'private-command' } } }
            },
            { id: 'agy', model: 'Gemini 3 Pro (High)', effort: 'max' },
            { id: 'standard', model: '模型 3.1-beta', serviceTier: 'standard' }
        ]);
        expect(rows[0]).toMatchObject({
            model: 'provider/gpt-5.4:alpha', modelReasoningEffort: 'xhigh', effort: 'budget_4k', serviceTier: 'fast'
        });
        expect(rows[1]).toMatchObject({ ...absent, model: 'Gemini 3 Pro (High)', effort: 'max' });
        expect(rows[2]).toMatchObject({ ...absent, model: '模型 3.1-beta', serviceTier: 'standard' });
        expect(JSON.stringify(rows)).not.toContain('private-');
    });

    test('leaves old summaries and invalid or unreported values blank without inferring from other fields', async () => {
        const rows = await project([
            { id: 'legacy', metadata: { flavor: 'codex', model: 'ignore', dshDesiredConfiguration: { effort: 'high' } } },
            { id: 'bad', model: { text: 'model' }, modelReasoningEffort: ' ', effort: ['high'], serviceTier: 'server tier' },
            { id: 'large', model: 'a-'.repeat(65), modelReasoningEffort: 'b-'.repeat(17), effort: 'c-'.repeat(17) },
            { id: 'missing', ...absent }
        ]);
        for (const row of rows) expect(row).toMatchObject(absent);
    });

    test('omits credential-like values, paths, control characters and secrets from before and after a refresh', async () => {
        let reads = 0;
        const rejected = [
            'tenant/old-value', 'new-value', 'Bearer confidential', 'sk-demo', 'ahp.fake.value',
            'https://example.org', 'D:/private', 'provider/../private', 'model\nother', 'model\u202eother',
            '<b>name</b>', 'key?token=abc', '1'.repeat(32), 'abc secret', 'www.example.org'
        ];
        const rows = await project(rejected.map((value, index) => ({
            id: String(index), model: value, modelReasoningEffort: value, effort: value, serviceTier: value
        })), () => [reads++ === 0 ? 'old-value' : 'new-value']);
        for (const row of rows) expect(row).toMatchObject(absent);
        expect(reads).toBe(2);
    });
});
