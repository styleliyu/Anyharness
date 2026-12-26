const { test, expect } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discoverAgents, discoverAgentsAsync } = require('./discovery.cjs');

test('async discovery bounds pending probes and preserves saved, PATH and registry order across delayed results', async () => {
    const home = path.join(os.tmpdir(), 'sample-profile');
    const bin = path.join(home, 'bin');
    const other = path.join(home, 'tools');
    const saved = path.join(bin, 'codex');
    const viaPath = path.join(other, 'codex.exe');
    const viaRegistry = path.join(home, 'app', 'bin', 'codex.cmd');
    const files = new Set([saved + '.cmd', saved, viaPath, viaRegistry].map(file => file.toLowerCase()));
    const config = { agents: { codex: { executable: saved } } };
    const options = {
        platform: 'win32', home, env: { PATH: [bin, bin.toUpperCase(), other].join(';') },
        locations: [{ DisplayName: 'Codex', InstallLocation: path.join(home, 'app'), DisplayVersion: '1.2.3' }],
        isFile: file => files.has(file.toLowerCase()),
        exists: () => false
    };
    let active = 0;
    let peak = 0;
    const probes = [];
    const results = await discoverAgentsAsync(config, {
        ...options,
        isFile: async file => {
            probes.push(file);
            peak = Math.max(peak, ++active);
            if (file === saved + '.cmd') await new Promise(resolve => setTimeout(resolve, 5));
            else await Promise.resolve();
            active--;
            return options.isFile(file);
        }
    });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(probes.filter(file => file === saved + '.cmd')).toHaveLength(1);
    expect(results).toEqual(discoverAgents(config, options));
    const codex = results.find(row => row.id === 'codex');
    expect(codex).toMatchObject({ executable: saved + '.cmd', source: '已保存配置', version: '1.2.3' });
    expect(codex.candidates.map(row => row.executable)).toEqual([saved + '.cmd', saved, viaPath, viaRegistry]);
});

test('only missing commands use the injected fallback and credential markers are never read as metadata', async () => {
    const home = path.join(os.tmpdir(), 'sample-profile');
    const agy = path.join(home, '.gemini', 'bin', 'agy.exe');
    const shim = path.join(home, 'fallback', 'dsh');
    const metadata = path.join(path.dirname(agy), 'agy.version.json');
    const logins = [path.join(home, '.dsh', '.credentials.yaml'), path.join(home, '.codex', 'auth.json')];
    const lookups = [];
    const reads = [];
    const result = await discoverAgentsAsync({}, {
        platform: 'win32', home, locations: [], env: {},
        isFile: file => [agy, shim, shim + '.bat'].includes(file),
        exists: async file => file === metadata || logins.includes(file),
        readFile: async file => {
            reads.push(file);
            return file === metadata ? '{"cliVersion":"2.4.1"}' : 'private-login';
        },
        where: async command => {
            lookups.push(command);
            return command === 'dsh' ? [shim, shim + '.bat'] : [];
        }
    });
    expect(lookups).not.toContain('agy');
    expect(lookups).toContain('dsh');
    expect(result.find(row => row.id === 'agy')).toMatchObject({ version: '2.4.1', credentialsReady: false });
    expect(result.find(row => row.id === 'dsh')).toMatchObject({
        executable: shim + '.bat', credentialsReady: true, source: '系统 PATH 解析'
    });
    expect(result.find(row => row.id === 'codex')).toMatchObject({ found: false, credentialsReady: true });
    expect(reads).toEqual([metadata]);
    expect(JSON.stringify(result)).not.toContain('private-login');
});

test('default async discovery ignores directories and missing files and reads only installed version metadata', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'discovery-'));
    try {
        const bin = path.join(home, '.local', 'bin');
        const pkg = path.join(bin, 'node_modules', '@openai', 'codex', 'package.json');
        fs.mkdirSync(path.dirname(pkg), { recursive: true });
        fs.mkdirSync(path.join(bin, 'codex.exe'));
        fs.writeFileSync(path.join(bin, 'codex.cmd'), '');
        fs.writeFileSync(pkg, '{"version":"5.4.3"}');
        fs.mkdirSync(path.join(home, '.codex'));
        fs.writeFileSync(path.join(home, '.codex', 'auth.json'), '{"access_token":"private-login"}');
        const options = { platform: 'win32', home, locations: [], env: {} };
        const result = await discoverAgentsAsync({}, options);
        expect(result).toEqual(discoverAgents({}, options));
        expect(result.find(row => row.id === 'codex')).toMatchObject({
            executable: path.join(bin, 'codex.cmd'), credentialsReady: true, version: '5.4.3'
        });
        expect(JSON.stringify(result)).not.toContain('private-login');
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});
