const { describe, expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Controller } = require('./controller.cjs');

describe('v0.16.0 Stage 1 · Desktop secrets, RL-1 sandbox & UI hardening', () => {
    test('FR-1.5: snapshot() masks cloudflaredToken plaintext and apply() preserves stored token when unchanged', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-stage1-desk-'));
        const allowedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-stage1-ws-'));
        try {
            const secretToken = 'eyJhIjoiU0VDUkVUX0NMT1VERkxBUkVEX1RPS0VOXzEyMzQ1In0=';
            const ctrl = new Controller(home, path.join(home, 'backend', 'hapi.exe'));
            ctrl.save({
                ...ctrl.config,
                workspaceRoots: [allowedDir],
                ingressMode: 'cloudflared',
                cloudflaredToken: secretToken,
                publicUrl: 'https://hub.example.com'
            });

            const snap = ctrl.snapshot();
            expect(snap.config.cloudflaredToken).toBe('');
            expect(snap.hasCloudflaredToken).toBe(true);
            expect(JSON.stringify(snap)).not.toContain(secretToken);

            // Re-applying masked config from renderer must preserve stored secret
            await ctrl.apply({ ...snap.config, theme: 'dark' });
            expect(ctrl.config.cloudflaredToken).toBe(secretToken);
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
            fs.rmSync(allowedDir, { recursive: true, force: true });
        }
    });

    test('FR-1.5: setTheme writes desktop.json atomically via writeJson without leaving .tmp files', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-stage1-theme-'));
        try {
            const ctrl = new Controller(home, path.join(home, 'backend', 'hapi.exe'));
            await ctrl.setTheme('dark');
            const files = fs.readdirSync(home);
            expect(files.some(f => f.endsWith('.tmp'))).toBe(false);
            const saved = JSON.parse(fs.readFileSync(path.join(home, 'desktop.json'), 'utf8'));
            expect(saved.theme).toBe('dark');
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });

    test('FR-1.5: /internal/agy-bridge/relaunch enforces RL-1 directory sandbox and /internal/hot-swap-backend restricts stagedExePath to staging/', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-stage1-ctrl-'));
        const allowedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-stage1-allowed-'));
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-stage1-outside-'));
        const backendDir = path.join(home, 'backend');
        fs.mkdirSync(path.join(backendDir, 'staging'), { recursive: true });
        fs.writeFileSync(path.join(backendDir, 'hapi.exe'), 'old');
        const outsideExe = path.join(outsideDir, 'evil.exe');
        fs.writeFileSync(outsideExe, 'evil');

        const ctrl = new Controller(home, path.join(backendDir, 'hapi.exe'));
        ctrl.save({ ...ctrl.config, workspaceRoots: [allowedDir] });
        let relaunchInvoked = 0;
        ctrl.relaunchAntigravityBridge = async () => {
            relaunchInvoked += 1;
            return { ok: true, httpStatus: 200, code: 'stubbed', message: 'stubbed' };
        };
        ctrl.hostSupervisor = {
            stop: async () => {},
            start: async () => {},
            pid: null
        };
        ctrl.hubClient = {
            checkHealth: async () => true
        };
        try {
            const baseUrl = await ctrl.startDesktopControlServer();
            const headers = {
                Authorization: `Bearer ${ctrl.managerToken}`,
                'Content-Type': 'application/json'
            };

            const relaunchRes = await fetch(`${baseUrl}/internal/agy-bridge/relaunch`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ confirmed: true, directory: outsideDir })
            });
            expect(relaunchRes.status).toBe(403);
            expect(relaunchInvoked).toBe(0);

            const swapRes = await fetch(`${baseUrl}/internal/hot-swap-backend`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ stagedExePath: outsideExe })
            });
            expect(swapRes.status).toBe(403);

            const traversalRes = await fetch(`${baseUrl}/internal/hot-swap-backend`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    stagedExePath: path.join(backendDir, 'staging', '..', 'hapi.exe')
                })
            });
            expect(traversalRes.status).toBe(403);
        } finally {
            await ctrl.stopDesktopControlServer();
            fs.rmSync(home, { recursive: true, force: true });
            fs.rmSync(allowedDir, { recursive: true, force: true });
            fs.rmSync(outsideDir, { recursive: true, force: true });
        }
    });

    test('FR-1.5: index.html CSP locks object-src/base-uri/form-action and store.js escapeHtml escapes single quotes', async () => {
        const html = fs.readFileSync(path.join(__dirname, 'ui', 'index.html'), 'utf8');
        expect(html).toContain("object-src 'none'");
        expect(html).toContain("base-uri 'none'");
        expect(html).toContain("form-action 'none'");

        if (!globalThis.window) globalThis.window = {};
        const { escapeHtml } = await import('./ui/store.js');
        expect(escapeHtml("a'b\"c<d>&")).toBe('a&#39;b&quot;c&lt;d&gt;&amp;');
    });
});
