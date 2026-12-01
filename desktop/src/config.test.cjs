const { describe, test, expect, afterEach } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateConfig, writeJson, ensureToken, buildEnvironment, loadConfig } = require('./config.cjs');
const { Controller } = require('./controller.cjs');
const { discoverAgents } = require('./discovery.cjs');
const directories = [];
function temporary() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-desktop-')); directories.push(dir); return dir; }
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
        expect(env.SYSTEMROOT).toBe('C:\\Windows'); expect(env.DSH_HOME).toBe(path.join(home, 'dsh'));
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

    test('hot-reloads only Runner without stopping Hub when workspaceRoots or agent paths change (RL-7)', async () => {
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

        const hubProc = makeProcess(4242);
        const runner1 = makeProcess(5001);
        const spawned = [];
        let activeRoots = [fs.realpathSync(rootA)];

        controller.hub = hubProc;
        controller.runner = runner1;
        controller.phase = 'running';
        controller.origin = 'http://127.0.0.1:3456';
        controller.port = 3456;
        controller.jwt = 'test-jwt';
        controller.publicUrl = 'https://hub.example';
        controller.machineId = 'machine-1';

        controller.child = (args) => {
            spawned.push(args);
            const proc = makeProcess(6000 + spawned.length);
            if (args[0] === 'runner' && args[1] === 'stop') {
                setImmediate(() => {
                    proc.exitCode = 0;
                    proc.emit('exit', 0);
                    runner1.exitCode = 0;
                    runner1.emit('exit', 0);
                });
            } else if (args[0] === 'runner' && args[1] === 'start-sync') {
                const roots = [];
                for (let i = 0; i < args.length; i++) if (args[i] === '--workspace-root') roots.push(args[i + 1]);
                activeRoots = roots;
            }
            return proc;
        };
        controller.api = async (route) => {
            if (route === '/api/machines') return { machines: [{ id: 'machine-1', active: true, metadata: { workspaceRoots: activeRoots } }] };
            if (route === '/api/machines/machine-1/agent-availability') return { agents: [{ agent: 'codex', available: true }] };
            throw new Error(`unexpected route ${route}`);
        };

        // 1. Add workspaceRoot + bind agy executable -> hot-reloads Runner ONLY, Hub PID stays 4242!
        const result = await controller.apply({
            projects: [],
            workspaceRoots: [rootA, rootB],
            agents: { agy: { executable: fakeAgy, args: [] } },
            relay: false
        });
        expect(result).toEqual({ reloaded: 'runner', hubPid: 4242 });
        expect(hubProc.killed).toBe(false);
        expect(controller.hub).toBe(hubProc);
        expect(controller.phase).toBe('running');
        expect(controller.error).toBe('');
        expect(controller.publicUrl).toBe('https://hub.example');
        expect(controller.jwt).toBe('test-jwt');
        expect(spawned).toEqual([
            ['runner', 'stop'],
            ['runner', 'start-sync', '--workspace-root', fs.realpathSync(rootA), '--workspace-root', fs.realpathSync(rootB)]
        ]);
        expect(controller.environment.HAPI_AGY_PATH).toBe(fakeAgy);

        // 2. Changing only startOnLogin persists without restarting Hub or Runner.
        spawned.length = 0;
        const metaOnly = await controller.apply({
            projects: [],
            workspaceRoots: [rootA, rootB],
            agents: { agy: { executable: fakeAgy, args: [] } },
            relay: false,
            startOnLogin: true
        });
        expect(metaOnly).toEqual({ reloaded: 'saved', hubPid: 4242 });
        expect(spawned).toEqual([]);
        expect(hubProc.killed).toBe(false);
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
});
