const { describe, test, expect, afterEach } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateConfig, writeJson, ensureToken, buildEnvironment, loadConfig } = require('./config.cjs');
const { Controller } = require('./controller.cjs');
const { discoverAgents, discoverAgentsAsync } = require('./services/discovery.cjs');
const directories = [];
function temporary() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-desktop-')); directories.push(dir); return dir; }
function isolateToolDiscovery(controller, home) {
    controller.discoverAgentsAsyncFn = (config, options) => discoverAgentsAsync(config, {
        ...options, platform: 'win32', home, env: {}, locations: []
    });
}
afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });
describe('persistent desktop configuration', () => {
    test('normalizes shared roots and rejects nonexistent projects instead of widening the runner scope', () => {
        const root = temporary();
        expect(validateConfig({ projects: [root, root], agents: {} }).projects).toEqual([fs.realpathSync(root)]);
        expect(() => validateConfig({ projects: [path.join(root, 'missing')] })).toThrow();
    });
    test('accepts only origin-only HTTPS pairing endpoints', () => {
        for (const publicUrl of ['http://host', 'https://user:secret@host', 'https://host/path', 'https://host?token=secret']) {
            expect(() => validateConfig({ projects: [], publicUrl })).toThrow();
        }
        expect(validateConfig({ projects: [], publicUrl: 'https://hub.example/' }).publicUrl).toBe('https://hub.example');
    });
    test('rejects invalid executable overrides and non-string argument arrays', () => {
        expect(() => validateConfig({ projects: [], agents: { dsh: { executable: '/missing' } } })).toThrow();
        expect(() => validateConfig({ projects: [], agents: { dsh: { args: [5] } } })).toThrow();
        expect(() => validateConfig({ projects: [], agents: { unsupported: {} } })).toThrow();
    });
    test('keeps the same access identity and saved configuration on a new controller', () => {
        const home = temporary(); const project = temporary();
        const first = new Controller(home, 'hapi.exe');
        first.save({ projects: [project], agents: {}, relay: false });
        const second = new Controller(home, 'hapi.exe');
        expect(second.token).toBe(first.token);
        expect(second.config).toEqual(first.config);
        expect(ensureToken(home)).toBe(first.token);
        expect(loadConfig(home).projects).toEqual([project]);
    });
    test('isolates terminal/test hub identity and unsafe policy overrides from its runner environment', () => {
        const home = temporary();
        const env = buildEnvironment(home, { projects: [], agents: {}, relay: false }, 'own-token', 3456, {
            HAPI_HOME: '/wrong', CLI_API_TOKEN: 'wrong', HAPI_API_URL: 'https://wrong', HAPI_EXTRA_HEADERS_JSON: '{}',
            DSH_PERMISSION_MODE: 'danger-full-access', DSH_HOME: '/wrong', PATH: '/tools', SYSTEMROOT: 'C:\\Windows'
        });
        expect(env.CLI_API_TOKEN).toBe('own-token'); expect(env.HAPI_API_URL).toBe('http://127.0.0.1:3456');
        expect(env.DSH_PERMISSION_MODE).toBeUndefined(); expect(env.HAPI_EXTRA_HEADERS_JSON).toBeUndefined();
        const userDshHome = path.join(os.homedir(), '.dsh');
        const expectedDshHome = fs.existsSync(userDshHome) ? userDshHome : path.join(home, 'dsh');
        expect(env.SYSTEMROOT).toBe('C:\\Windows'); expect(env.DSH_HOME).toBe(expectedDshHome);
    });
    test('keeps configured agent paths separate and passes ACP arguments without a shell command', () => {
        const home = temporary();
        const env = buildEnvironment(home, { projects: [], agents: { kimi: { executable: 'C:\\Tools\\kimi.exe', args: [] },
            dsh: { executable: 'C:\\Tools\\dsh.cmd', args: ['--profile', 'acp', '--patch', 'C:\\a b\\config.yml'] } } }, 'token', 3456, {});
        expect(env.HAPI_KIMI_PATH).toBe('C:\\Tools\\kimi.exe');
        expect(env.HAPI_DSH_ACP_COMMAND).toBe('C:\\Tools\\dsh.cmd');
        expect(JSON.parse(env.HAPI_DSH_ACP_ARGS_JSON)).toEqual(['--profile', 'acp', '--patch', 'C:\\a b\\config.yml']);
    });
    test('rotates both access token and JWT material when revoking paired clients', async () => {
        const home = temporary(); const controller = new Controller(home, 'hapi.exe'); const previous = controller.token;
        writeJson(path.join(home, 'hub', 'jwt-secret.json'), { secretBase64: 'previous' });
        await controller.rotatePairing();
        expect(controller.token).not.toBe(previous);
        expect(require('./config.cjs').readJson(path.join(home, 'hub', 'jwt-secret.json')).secretBase64).not.toBe('previous');
        expect(new Controller(home, 'hapi.exe').token).toBe(controller.token);
        controller.phase = 'running';
        await expect(controller.rotatePairing()).rejects.toThrow();
    });
    test('does not expose tokens in snapshots or logs and keeps a stable local port', () => {
        const home = temporary(); writeJson(path.join(home, 'connection.json'), { port: 3456 });
        const controller = new Controller(home, 'hapi.exe');
        controller.log(`link?code=${controller.token}`);
        controller.log('Authorization: Bearer secret-bearer-token sk-1234567890abcdef123456');
        const dumped = JSON.stringify(controller.snapshot());
        expect(dumped).not.toContain(controller.token);
        expect(dumped).not.toContain('secret-bearer-token');
        expect(dumped).not.toContain('sk-1234567890abcdef123456');
        expect(controller.port).toBe(3456);
        controller.phase = 'running'; expect(() => controller.save({ projects: [] })).toThrow();
    });

    test('hot-reloads workspaceRoots and agent paths in-process without restarting unified Host (RL-7)', async () => {
        const { EventEmitter } = require('node:events');
        const home = temporary();
        const rootA = temporary();
        const rootB = temporary();
        const fakeAgy = path.join(rootA, 'agy.cmd');
        fs.writeFileSync(fakeAgy, '@echo off\n');

        const controller = new Controller(home, 'hapi.exe');
        controller.save({ projects: [], workspaceRoots: [rootA], agents: {}, relay: false });

        const makeProcess = (pid) => {
            const emitter = new EventEmitter();
            emitter.pid = pid;
            emitter.exitCode = null;
            emitter.killed = false;
            emitter.kill = () => {
                emitter.killed = true;
                emitter.exitCode = 0;
                emitter.emit('exit', 0);
            };
            return emitter;
        };

        const hostProc = makeProcess(4242);
        const spawned = [];
        const hotReloadPayloads = [];
        let activeRoots = [fs.realpathSync(rootA)];

        controller.hostProcess = hostProc;
        controller.phase = 'running';
        controller.origin = 'http://127.0.0.1:3456';
        controller.port = 3456;
        controller.jwt = 'test-jwt';
        controller.publicUrl = 'https://hub.example';
        controller.machineId = 'machine-1';

        controller.child = (args) => {
            spawned.push(args);
            return makeProcess(6000 + spawned.length);
        };
        controller.api = async (route, body, method) => {
            if (route === '/api/host/reload-config' && method === 'POST') {
                hotReloadPayloads.push(body);
                activeRoots = body.workspaceRoots ?? [];
                return { ok: true, workspaceRoots: activeRoots, machineId: 'machine-1' };
            }
            if (route === '/api/machines') return { machines: [{ id: 'machine-1', active: true, metadata: { workspaceRoots: activeRoots } }] };
            if (route === '/api/machines/machine-1/agent-availability') return { agents: [{ agent: 'codex', available: true }] };
            throw new Error(`unexpected route ${route}`);
        };

        // 1. Add workspaceRoot + bind agy executable -> hot-reloads IN-PROCESS, 0 processes spawned, PID stays 4242!
        const result = await controller.apply({
            projects: [],
            workspaceRoots: [rootA, rootB],
            agents: { agy: { executable: fakeAgy, args: [] } },
            relay: false
        });
        expect(result).toEqual({ reloaded: 'runner', hubPid: 4242 });
        expect(hostProc.killed).toBe(false);
        expect(controller.hostProcess).toBe(hostProc);
        expect(controller.phase).toBe('running');
        expect(controller.error).toBe('');
        expect(controller.publicUrl).toBe('https://hub.example');
        expect(controller.jwt).toBe('test-jwt');
        expect(spawned).toEqual([]);
        expect(hotReloadPayloads).toHaveLength(1);
        expect(hotReloadPayloads[0].workspaceRoots).toEqual([
            fs.realpathSync(rootA),
            fs.realpathSync(rootB),
            controller.workspaceService.ensureScratchDirectory()
        ]);
        expect(hotReloadPayloads[0].envOverrides.HAPI_AGY_PATH).toBe(fakeAgy);
        expect(controller.environment.HAPI_AGY_PATH).toBe(fakeAgy);

        // 2. Changing only startOnLogin persists without restarting or hot-reloading Host.
        const metaOnly = await controller.apply({
            projects: [],
            workspaceRoots: [rootA, rootB],
            agents: { agy: { executable: fakeAgy, args: [] } },
            relay: false,
            startOnLogin: true
        });
        expect(metaOnly).toEqual({ reloaded: 'saved', hubPid: 4242 });
        expect(spawned).toEqual([]);
        expect(hotReloadPayloads).toHaveLength(1);
        expect(hostProc.killed).toBe(false);
    });

    test('HostSupervisor starts exactly ONE unified hapi host child process (5 -> 3 layers)', async () => {
        const { EventEmitter } = require('node:events');
        const { HostSupervisor } = require('./runtime/host-supervisor.cjs');
        const spawned = [];
        const proc = new EventEmitter();
        proc.pid = 9191;
        proc.exitCode = null;
        proc.kill = () => { proc.exitCode = 0; proc.emit('exit', 0); };

        const supervisor = new HostSupervisor({
            spawnChild: (args) => { spawned.push(args); return proc; },
            stopChild: async (child) => {
                expect(child).toBe(proc);
                child.kill();
            },
            waitFor: async (probe) => probe(),
            checkHealth: async () => true,
            authenticateManager: async () => 'jwt',
            api: async (route) => {
                if (route === '/api/machines') {
                    return { machines: [{ id: 'm-1', active: true, metadata: { workspaceRoots: ['D:\\proj'] } }] };
                }
                if (route === '/api/machines/m-1/agent-availability') {
                    return { agents: [{ agent: 'agy', available: true }] };
                }
                throw new Error(`unexpected ${route}`);
            }
        });

        const started = await supervisor.start({ useRelay: false, workspaceRoots: ['D:\\proj'] });
        expect(spawned).toEqual([['host', '--no-relay', '--workspace-root', 'D:\\proj']]);
        expect(started.machine.id).toBe('m-1');
        expect(supervisor.pid).toBe(9191);
        await supervisor.stop();
        expect(proc.exitCode).toBe(0);
        expect(supervisor.isAlive()).toBe(false);
    });

    test('discovers agy, codex, and dsh from common Windows install locations and marks primary agents', () => {
        const fakeRoot = temporary();
        const localAppData = path.join(fakeRoot, 'LocalAppData');
        const appData = path.join(fakeRoot, 'AppData');
        const agyPath = path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.cmd');
        const codexPath = path.join(appData, 'npm', 'codex.cmd');
        const dshPath = path.join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
        for (const file of [agyPath, codexPath, dshPath]) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, '@echo off\n');
        }
        const discovered = discoverAgents(
            { agents: {} },
            {
                platform: 'win32',
                home: fakeRoot,
                locations: [],
                env: { PATH: '', LOCALAPPDATA: localAppData, APPDATA: appData, PROGRAMFILES: path.join(fakeRoot, 'ProgramFiles') },
                isFile: (candidate) => [agyPath, codexPath, dshPath].some(target => target.toLowerCase() === candidate.toLowerCase())
            }
        );
        const byId = Object.fromEntries(discovered.map(row => [row.id, row]));
        expect(byId.agy).toMatchObject({ found: true, primary: true, executable: agyPath });
        expect(byId.codex).toMatchObject({ found: true, primary: true, executable: codexPath });
        expect(byId.dsh).toMatchObject({ found: true, primary: true, executable: dshPath });
        expect(byId.pi.primary).toBe(false);
    });

    test('enforces RL-1 workspaceRoots realpath sandbox on open-folder including junction escape', () => {
        const home = temporary();
        const allowedRoot = temporary();
        const nested = path.join(allowedRoot, 'sub', 'repo');
        const outside = temporary();
        fs.mkdirSync(nested, { recursive: true });

        const controller = new Controller(home, 'hapi.exe');
        controller.save({ projects: [], workspaceRoots: [allowedRoot], agents: {}, relay: false });

        expect(controller.resolveAllowedDirectory(allowedRoot)).toBe(fs.realpathSync(allowedRoot));
        expect(controller.resolveAllowedDirectory(nested)).toBe(fs.realpathSync(nested));
        expect(() => controller.resolveAllowedDirectory(outside)).toThrow(/工作区范围/);
        expect(() => controller.resolveAllowedDirectory(path.join(allowedRoot, '..', path.basename(outside)))).toThrow(/工作区范围/);

        // Symlink / junction escape test inside allowed root pointing outside
        const linkPath = path.join(allowedRoot, 'escape-link');
        fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
        expect(() => controller.resolveAllowedDirectory(linkPath)).toThrow(/工作区范围/);
    });

    test('probes fixed HTTPS domain /health with layered NFR-5.1 attribution and never mistakes HTML site for Hub', async () => {
        const home = temporary();
        const controller = new Controller(home, 'hapi.exe');
        controller.port = 45678;
        controller.phase = 'running';
        controller.publicUrl = 'https://hub.example.com';
        controller.config.publicUrl = 'https://hub.example.com';

        const okResult = await controller.probePublicEndpoint('https://hub.example.com', async (url) => {
            expect(url).toBe('https://hub.example.com/health');
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json; charset=utf-8' },
                json: async () => ({ status: 'ok', protocolVersion: 1 })
            };
        });
        expect(okResult).toMatchObject({ ok: true, state: 'reachable', protocolVersion: 1 });
        expect(controller.snapshot().linkState).toBe('ready');

        // Plain HTML homepage (e.g., main site) must be classified as wrong_target
        const htmlResult = await controller.probePublicEndpoint('https://example.com', async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'text/html; charset=utf-8' },
            json: async () => { throw new Error('not json'); }
        }));
        expect(htmlResult).toMatchObject({ ok: false, state: 'wrong_target' });
        expect(htmlResult.hint).toContain('hub.example.com');

        // 502 from reverse proxy -> upstream_unreachable mentioning local port
        const badGateway = await controller.probePublicEndpoint('https://hub.example.com', async () => ({
            ok: false,
            status: 502,
            headers: { get: () => 'text/plain' }
        }));
        expect(badGateway).toMatchObject({ ok: false, state: 'upstream_unreachable', status: 502 });
        expect(badGateway.hint).toContain('127.0.0.1:45678');
        expect(controller.snapshot().linkState).toBe('unreachable');

        // DNS failure
        const dnsErr = await controller.probePublicEndpoint('https://hub.example.com', async () => {
            const err = new Error('getaddrinfo ENOTFOUND');
            err.cause = { code: 'ENOTFOUND' };
            throw err;
        });
        expect(dnsErr).toMatchObject({ ok: false, state: 'dns_error' });

        // Rejects non-HTTPS
        const invalid = await controller.probePublicEndpoint('http://example.com');
        expect(invalid).toMatchObject({ ok: false, state: 'invalid_url' });
    });

    test('redacts pairing codes in logs (RL-2) and provides 5-category diagnostics without reading credentials', async () => {
        const home = temporary();
        const fakeUserHome = temporary();
        const root = temporary();
        const credDir = path.join(fakeUserHome, '.dsh');
        fs.mkdirSync(credDir, { recursive: true });
        fs.writeFileSync(path.join(credDir, '.credentials.yaml'), 'api_key: super-secret-dsh-key-9999\n');

        const controller = new Controller(home, 'hapi.exe');
        controller.save({ projects: [], workspaceRoots: [root], agents: {}, relay: false });
        controller.log('hapicompanion://bind?hub=https://hub.example.com&code=one-time-pair-code-xyz');
        const snap = JSON.stringify(controller.snapshot());
        expect(snap).not.toContain('one-time-pair-code-xyz');

        isolateToolDiscovery(controller, fakeUserHome);
        const checkDsh = controller.health.checkDsh.bind(controller.health);
        controller.health.checkDsh = () => checkDsh({ home: fakeUserHome, platform: 'win32' });
        const dshCheck = controller.checkDshEnvironment();
        expect(dshCheck.credentialsFound).toBe(true);
        expect(dshCheck.ok).toBe(true);
        expect(JSON.stringify(dshCheck)).not.toContain('super-secret-dsh-key-9999');

        const diag = await controller.diagnostics();
        expect(diag.items.map(i => i.id)).toEqual(['hub', 'runner', 'remote', 'workspace', 'agents']);
        expect(diag.dsh).toEqual(dshCheck);
        expect(JSON.stringify(diag)).not.toContain('super-secret-dsh-key-9999');
    });

    test('desktop UI keeps its four panels, protected disclosures and read-only handoff preview (RL-5)', async () => {
        const html = fs.readFileSync(path.join(__dirname, 'ui', 'index.html'), 'utf8');
        const css = fs.readFileSync(path.join(__dirname, 'ui', 'style.css'), 'utf8');
        const js = [
            fs.readFileSync(path.join(__dirname, 'ui', 'renderer.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'ui', 'store.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'ui', 'pages', 'connect.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'ui', 'pages', 'workspaces.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'ui', 'pages', 'tasks.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'ui', 'pages', 'agents.js'), 'utf8'),
            fs.readFileSync(path.join(__dirname, 'ui', 'pages', 'settings.js'), 'utf8')
        ].join('\n');
        const mainCjs = fs.readFileSync(path.join(__dirname, 'main', 'main.cjs'), 'utf8');
        const preloadCjs = fs.readFileSync(path.join(__dirname, 'main', 'preload.cjs'), 'utf8');
        const ipcCjs = fs.readFileSync(path.join(__dirname, 'main', 'ipc.cjs'), 'utf8');
        const controllerCjs = fs.readFileSync(path.join(__dirname, 'controller.cjs'), 'utf8');
        const probeCjs = fs.readFileSync(path.join(__dirname, 'health', 'endpoint-probe.cjs'), 'utf8');
        const navMatches = [...html.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
        expect(navMatches).toEqual(['connect', 'workspaces', 'agents', 'settings']);
        expect(html).toContain('type="module"');
        expect(mainCjs).toContain("titleBarStyle: 'hidden'");
        expect(mainCjs).toContain('titleBarOverlay');
        for (const theme of ['light', 'dark']) {
            const palette = css.split(`html[data-theme="${theme}"] {`)[1].split('}')[0];
            const background = palette.match(/--bg: (#[a-f0-9]{6})/i)[1];
            const titlebar = palette.match(/--titlebar: (#[a-f0-9]{6})/i)[1];
            expect(mainCjs).toContain(`${theme}: { bg: '${background}', overlayColor: '${titlebar}'`);
            expect(palette).toContain('--terracotta:');
        }
        const disclosures = [];
        const textareas = [];
        let handoffPreviews = 0;
        await new HTMLRewriter()
            .on('details', { element(node) {
                disclosures.push({
                    id: node.getAttribute('id'),
                    technical: node.hasAttribute('data-technical'),
                    open: node.hasAttribute('open')
                });
            } })
            .on('textarea', { element(node) { textareas.push(node.getAttribute('id')); } })
            .on('#handoff-modal.hidden textarea#handoff-text[readonly]', { element() { handoffPreviews++; } })
            .transform(new Response(html)).text();
        expect(disclosures).toEqual(['pairing-addresses', 'advanced-network', 'ota-qr-wrap', 'desktop-technical']
            .map(id => ({ id, technical: true, open: false })));
        expect(textareas).toEqual(['handoff-text']);
        expect(handoffPreviews).toBe(1);
        expect(html + js + controllerCjs + probeCjs).not.toContain('still-fantasy.com');
        expect(html + js + controllerCjs).not.toContain('icacls');
        for (const forbidden of ['model-import', 'role-import', 'model-services', 'prepared-pi', 'auth-sessions']) {
            expect(js).not.toContain(forbidden);
        }
        for (const removedIpc of ['preview-projects', 'import-projects', 'patch-project', 'relink-project', 'choose-projects', 'scan-projects', 'choose-directory']) {
            expect(preloadCjs).not.toContain(removedIpc);
            expect(ipcCjs).not.toContain(removedIpc);
        }
    });

    test('prunes deleted historical workspaceRoots and missing agent binaries on startup instead of crashing', () => {
        const home = temporary();
        const existingDir = temporary();
        const deletedDir = path.join(home, 'deleted-project');
        const deletedBin = path.join(home, 'missing-agent.exe');
        writeJson(path.join(home, 'desktop.json'), {
            projects: [],
            workspaceRoots: [existingDir, deletedDir],
            projectMigrationComplete: true,
            agents: { agy: { executable: deletedBin, args: [] } },
            relay: true,
            relayForceTcp: true,
            publicUrl: '',
            startOnLogin: false
        });

        const controller = new Controller(home, 'hapi.exe');
        expect(controller.config.workspaceRoots).toEqual([fs.realpathSync(existingDir)]);
        expect(controller.config.agents.agy).toBeUndefined();
        expect(controller.snapshot().logs.some(line => line.includes(deletedDir))).toBe(true);
        // Persisted desktop.json is cleaned automatically
        expect(loadConfig(home).workspaceRoots).toEqual([fs.realpathSync(existingDir)]);
    });

    test('discovers agy in ~/.gemini/bin, extracts DisplayIcon install dir, and reports credentialsReady without reading secrets (RL-2)', () => {
        const fakeHome = temporary();
        const geminiBin = path.join(fakeHome, '.gemini', 'bin');
        const agyExe = path.join(geminiBin, 'agy.exe');
        const agyHome = path.join(fakeHome, '.gemini', 'antigravity');
        const codexHome = path.join(fakeHome, '.codex');
        fs.mkdirSync(geminiBin, { recursive: true });
        fs.mkdirSync(agyHome, { recursive: true });
        fs.mkdirSync(codexHome, { recursive: true });
        fs.writeFileSync(agyExe, 'MZ');
        fs.writeFileSync(path.join(geminiBin, 'agy.version.json'), JSON.stringify({ version: '2.37.0' }));
        fs.writeFileSync(path.join(agyHome, 'installation_id'), 'install-1');
        fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ access_token: 'super-secret-codex-oauth-token' }));

        const discovered = discoverAgents(
            { agents: {} },
            {
                platform: 'win32',
                home: fakeHome,
                locations: [],
                env: { PATH: '', CODEX_HOME: codexHome }
            }
        );
        const byId = Object.fromEntries(discovered.map(row => [row.id, row]));
        expect(byId.agy).toMatchObject({
            found: true,
            primary: true,
            executable: agyExe,
            version: '2.37.0',
            credentialsReady: true
        });
        expect(byId.codex.credentialsReady).toBe(true);
        expect(JSON.stringify(discovered)).not.toContain('super-secret-codex-oauth-token');
        const { extractDirFromExecutableHint } = require('./services/discovery.cjs');
        expect(extractDirFromExecutableHint('C:\\Users\\dev\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe,0'))
            .toBe('C:\\Users\\dev\\AppData\\Local\\Programs\\antigravity');
    });

    test('auto-discovers deduplicated agent workspaces by default and toggles hiddenWorkspaces with Runner-only hot reload (RL-4)', async () => {
        const { EventEmitter } = require('node:events');
        const { Database } = require('bun:sqlite');
        const { pathToFileURL } = require('node:url');
        const { discoverAgentWorkspaces, clearWorkspaceDiscoveryCache } = require('./services/projects.cjs');

        clearWorkspaceDiscoveryCache();
        const home = temporary();
        const fakeUserHome = temporary();
        const projectA = temporary();
        const projectB = temporary();

        // Seed AGY DB pointing to projectA
        const agyHome = path.join(fakeUserHome, '.gemini', 'antigravity');
        fs.mkdirSync(agyHome, { recursive: true });
        const db = new Database(path.join(agyHome, 'conversation_summaries.db'));
        db.exec(`
            CREATE TABLE conversation_summaries (
                conversation_id text PRIMARY KEY,
                title text, preview text, step_count integer,
                last_modified_time text, workspace_uris text,
                parent_conversation_id text, killed integer, app_data_dir text
            );
            INSERT INTO conversation_summaries VALUES (
                '11111111-1111-4111-8111-111111111111', 'A', 'A', 2,
                '2026-12-02T10:00:00Z', '${JSON.stringify([pathToFileURL(projectA).href])}',
                '', 0, 'antigravity'
            );
        `);
        db.close();

        // Seed Codex session pointing to projectA (different case/slashes) and projectB
        const codexHome = path.join(fakeUserHome, '.codex');
        const codexSessDir = path.join(codexHome, 'sessions', '2026', '12', '02');
        fs.mkdirSync(codexSessDir, { recursive: true });
        fs.writeFileSync(path.join(codexSessDir, 's1.jsonl'), JSON.stringify({
            type: 'session_meta',
            payload: { id: '22222222-2222-4222-8222-222222222222', cwd: projectA.replaceAll('\\', '/').toLowerCase() }
        }) + '\n');
        fs.writeFileSync(path.join(codexSessDir, 's2.jsonl'), JSON.stringify({
            type: 'session_meta',
            payload: { id: '33333333-3333-4333-8333-333333333333', cwd: projectB }
        }) + '\n');

        fs.writeFileSync(path.join(codexSessDir, 's3.jsonl'), JSON.stringify({
            type: 'session_meta',
            payload: { id: '44444444-4444-4444-8444-444444444444', cwd: codexHome }
        }) + '\n');

        const dshHome = path.join(fakeUserHome, '.dsh');
        const storageDir = path.join(dshHome, 'storages');
        fs.mkdirSync(storageDir, { recursive: true });
        const workspaceFile = path.join(storageDir, 'workspace.json');
        const workspaceB = { path: projectB, updatedAt: '2026-12-02T11:00:00Z' };
        fs.writeFileSync(workspaceFile, JSON.stringify({ tables: { workspaces: { w1: workspaceB } } }));

        const discoveryOpts = { home: fakeUserHome, codexHome, agyHomes: [agyHome], dshHomes: [dshHome], excludeTemp: false };
        const canonicalCodexHome = fs.realpathSync(codexHome).toLowerCase();
        const isCodexHome = item => item.path.toLowerCase() === canonicalCodexHome;
        const implicit = discoverAgentWorkspaces(discoveryOpts);
        expect(implicit).toHaveLength(2);
        expect(implicit.find(isCodexHome)).toBeUndefined();

        const explicitCodexWorkspace = { path: codexHome, updatedAt: '2026-12-02T11:05:00Z' };
        fs.writeFileSync(workspaceFile, JSON.stringify({
            tables: { workspaces: { w1: workspaceB, w2: explicitCodexWorkspace } }
        }));
        clearWorkspaceDiscoveryCache();
        const discovered = discoverAgentWorkspaces(discoveryOpts);
        expect(discovered).toHaveLength(3);
        expect(discovered.find(isCodexHome)?.sources).toEqual(['dsh']);
        const entryA = discovered.find(item => item.path.toLowerCase() === fs.realpathSync(projectA).toLowerCase());
        const entryB = discovered.find(item => item.path.toLowerCase() === fs.realpathSync(projectB).toLowerCase());
        expect(entryA.sources.sort()).toEqual(['agy', 'codex']);
        expect(entryB.sources.sort()).toEqual(['codex', 'dsh']);

        fs.writeFileSync(workspaceFile, JSON.stringify({ tables: { workspaces: { w1: workspaceB } } }));
        clearWorkspaceDiscoveryCache();

        // Wire mock running unified Host controller
        const controller = new Controller(home, 'hapi.exe');
        const makeProcess = (pid) => {
            const emitter = new EventEmitter();
            emitter.pid = pid;
            emitter.exitCode = null;
            emitter.killed = false;
            emitter.kill = () => { emitter.killed = true; emitter.exitCode = 0; emitter.emit('exit', 0); };
            return emitter;
        };
        const hubProc = makeProcess(7777);
        let activeRoots = [];
        const syncedCalls = [];
        controller.hostProcess = hubProc;
        controller.phase = 'running';
        controller.origin = 'http://127.0.0.1:4567';
        controller.port = 4567;
        controller.jwt = 'jwt-test';
        controller.machineId = 'machine-1';
        controller.api = async (route, body) => {
            syncedCalls.push(route);
            if (route === '/api/host/reload-config') {
                activeRoots = body?.workspaceRoots ?? [];
                return { ok: true, workspaceRoots: activeRoots, machineId: 'machine-1' };
            }
            if (route === '/api/machines') return { machines: [{ id: 'machine-1', active: true, metadata: { workspaceRoots: activeRoots } }] };
            if (route === '/api/machines/machine-1/agent-availability') return { agents: [] };
            if (route.startsWith('/api/projects?')) return { items: [], nextCursor: null };
            if (route === '/api/projects/import') return { items: (body?.entries ?? []).map(() => ({ status: 'created' })) };
            if (route === '/api/machines/machine-1/sync-local-sessions') return { ok: true, synced: 2, created: 2, updated: 0 };
            throw new Error(`unexpected route ${route}`);
        };

        // Reconcile opens BOTH discovered projects by default without restarting Hub
        const reconciled = await controller.reconcileDiscoveredWorkspaces(discoveryOpts);
        expect(reconciled.reloaded).toBe('runner');
        expect(hubProc.killed).toBe(false);
        expect(controller.config.workspaceRoots).toHaveLength(2);
        expect(syncedCalls).toContain('/api/machines/machine-1/sync-local-sessions');

        // Hide projectA -> Runner hot reloads, Hub stays alive, subsequent reconcile respects hiddenWorkspaces!
        const hiddenRes = await controller.setWorkspaceVisibility(projectA, false, discoveryOpts);
        expect(hiddenRes.reloaded).toBe('runner');
        expect(hubProc.killed).toBe(false);
        expect(controller.config.workspaceRoots).toHaveLength(1);
        expect(controller.config.hiddenWorkspaces).toHaveLength(1);

        const reconciledAgain = await controller.reconcileDiscoveredWorkspaces(discoveryOpts);
        expect(reconciledAgain.reloaded).toBe('saved');
        expect(controller.config.workspaceRoots).toHaveLength(1);

        // Restore projectA -> Runner hot reloads, projectA back in workspaceRoots
        const restored = await controller.setWorkspaceVisibility(projectA, true, discoveryOpts);
        expect(restored.reloaded).toBe('runner');
        expect(hubProc.killed).toBe(false);
        expect(controller.config.workspaceRoots).toHaveLength(2);
        expect(controller.config.hiddenWorkspaces).toHaveLength(0);
    });

    test('caches discoverAsync/workspaces and persists theme asynchronously without blocking or reloading processes', async () => {
        const home = temporary();
        const controller = new Controller(home, 'hapi.exe');
        const fakeUserHome = temporary();
        isolateToolDiscovery(controller, fakeUserHome);
        // Fast async theme toggle writes desktop.json without touching phase/apply
        const t0 = performance.now();
        const resDark = await controller.setTheme('dark');
        const elapsedTheme = performance.now() - t0;
        expect(resDark).toEqual({ theme: 'dark' });
        expect(controller.config.theme).toBe('dark');
        expect(loadConfig(home).theme).toBe('dark');
        expect(elapsedTheme).toBeLessThan(200);

        // Warm discoverAsync cache and verify second call hits memory cache instantaneously
        const first = await controller.discoverAsync();
        expect(Array.isArray(first)).toBe(true);
        expect(first.find(agent => agent.id === 'codex')?.found).toBe(false);
        const codex = path.join(fakeUserHome, '.local', 'bin', 'codex.cmd');
        fs.mkdirSync(path.dirname(codex), { recursive: true });
        fs.writeFileSync(codex, '@echo off\n');
        const t1 = performance.now();
        const second = await controller.discoverAsync();
        const elapsedWarm = performance.now() - t1;
        expect(second).toBe(first);
        expect(elapsedWarm).toBeLessThan(20);
        const refreshed = await controller.discoverAsync({ force: true });
        expect(refreshed.find(agent => agent.id === 'codex')?.executable).toBe(codex);
        expect(await controller.discoverAsync()).toBe(refreshed);
    });
});
