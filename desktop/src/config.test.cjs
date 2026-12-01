const { describe, test, expect, afterEach } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateConfig, writeJson, ensureToken, buildEnvironment, loadConfig } = require('./config.cjs');
const { Controller } = require('./controller.cjs');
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
        const controller = new Controller(home, 'hapi.exe'); controller.log(`link?code=${controller.token}`);
        expect(JSON.stringify(controller.snapshot())).not.toContain(controller.token);
        expect(controller.port).toBe(3456);
        controller.phase = 'running'; expect(() => controller.save({ projects: [] })).toThrow();
    });
});
