const fs = require('node:fs');
const path = require('node:path');
const { spawnManagedProcess, stopProcessGracefully, redactLogLine } = require('../runtime/process-runner.cjs');

const DEFAULT_BACKOFF_MS = [2000, 5000, 15000, 30000];
const QUICK_TUNNEL_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

function findCloudflaredBinary({ customPath = '', env = process.env, platform = process.platform } = {}) {
    if (customPath && fs.existsSync(customPath)) return customPath;
    const names = platform === 'win32' ? ['cloudflared.exe', 'cloudflared.cmd'] : ['cloudflared'];
    const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
    if (platform === 'win32') {
        if (env.LOCALAPPDATA) {
            dirs.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
            dirs.push(path.join(env.LOCALAPPDATA, 'Programs', 'cloudflared'));
        }
        if (env.PROGRAMFILES) dirs.push(path.join(env.PROGRAMFILES, 'cloudflared'));
        if (env['PROGRAMFILES(X86)']) dirs.push(path.join(env['PROGRAMFILES(X86)'], 'cloudflared'));
    }
    for (const dir of dirs) {
        for (const name of names) {
            const candidate = path.join(dir, name);
            try {
                if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
            } catch { /* ignore */ }
        }
    }
    return '';
}

class TunnelIngress {
    constructor({
        log = () => {},
        onUrlChange = () => {},
        spawnImpl = spawnManagedProcess,
        findBinary = findCloudflaredBinary,
        backoffDelaysMs = DEFAULT_BACKOFF_MS,
        setTimer = setTimeout,
        clearTimer = clearTimeout
    } = {}) {
        this.log = log;
        this.onUrlChange = onUrlChange;
        this.spawnImpl = spawnImpl;
        this.findBinary = findBinary;
        this.backoffDelaysMs = backoffDelaysMs;
        this.setTimer = setTimer;
        this.clearTimer = clearTimer;

        this.process = null;
        this.retryTimer = null;
        this.retryAttempt = 0;
        this.stopping = false;
        this.url = '';
        this.state = 'stopped';
        this.mode = 'quick'; // 'quick' | 'token'
        this.error = '';
        this.binaryPath = '';
        this._lastOptions = null;
    }

    async start({ port, binaryPath = '', token = '', publicUrl = '', cwd = process.cwd() } = {}) {
        await this.stop();
        this.stopping = false;
        this.error = '';
        this.retryAttempt = 0;
        this._lastOptions = { port, binaryPath, token, publicUrl, cwd };

        const resolvedBin = this.findBinary({ customPath: binaryPath });
        if (!resolvedBin) {
            this.state = 'missing_binary';
            this.error = '未检测到 cloudflared 可执行文件，请安装 cloudflared 或在设置中指定路径';
            this.log(`[Tunnel] ${this.error}`);
            return this.status();
        }
        this.binaryPath = resolvedBin;
        this.mode = token ? 'token' : 'quick';
        this._spawnAttempt();
        return this.status();
    }

    _spawnAttempt() {
        if (this.stopping || !this._lastOptions) return;
        const { port, token, publicUrl, cwd } = this._lastOptions;
        const localTarget = `http://127.0.0.1:${port}`;
        const args = token
            ? ['tunnel', '--no-autoupdate', 'run']
            : ['tunnel', '--no-autoupdate', '--url', localTarget];

        // RL-2: Pass tunnel token via child process env only (never CLI args or logs).
        const env = { ...process.env };
        if (token) env.TUNNEL_TOKEN = token;
        else delete env.TUNNEL_TOKEN;

        this.state = 'starting';
        this.error = '';
        if (token && publicUrl) {
            this.url = publicUrl;
            this.onUrlChange(this.url);
        } else {
            this.url = '';
        }

        const proc = this.spawnImpl({
            command: this.binaryPath,
            args,
            env,
            cwd,
            onLine: line => {
                const clean = redactLogLine(line, [token]);
                if (!token) {
                    const match = String(line ?? '').match(QUICK_TUNNEL_URL_RE);
                    if (match && match[0] !== this.url) {
                        this.url = match[0];
                        this.state = 'running';
                        this.retryAttempt = 0;
                        this.onUrlChange(this.url);
                        this.log(`[Tunnel] Quick Tunnel 已就绪：${this.url}`);
                        return;
                    }
                } else if (/Registered tunnel connection/i.test(clean)) {
                    this.state = 'running';
                    this.retryAttempt = 0;
                }
                if (clean.trim()) this.log(`[Tunnel] ${clean}`);
            },
            onError: err => {
                if (this.stopping || proc !== this.process) return;
                this.error = err.message || 'cloudflared 启动失败';
                this.state = 'error';
                this.log(`[Tunnel] 启动异常：${redactLogLine(this.error, [token])}`);
            },
            onExit: code => {
                if (proc !== this.process) return;
                this.process = null;
                if (this.stopping) {
                    this.state = 'stopped';
                    return;
                }
                const delayMs = this.backoffDelaysMs[Math.min(this.retryAttempt, this.backoffDelaysMs.length - 1)];
                this.retryAttempt += 1;
                this.state = 'reconnecting';
                this.error = `cloudflared 已退出 (${code ?? 'signal'})，${Math.round(delayMs / 1000)}s 后自动重连`;
                if (!token) {
                    this.url = '';
                    this.onUrlChange('');
                }
                this.log(`[Tunnel] ${this.error}`);
                this.retryTimer = this.setTimer(() => {
                    this.retryTimer = null;
                    this._spawnAttempt();
                }, delayMs);
            }
        });
        this.process = proc;
    }

    async stop() {
        this.stopping = true;
        if (this.retryTimer) {
            this.clearTimer(this.retryTimer);
            this.retryTimer = null;
        }
        const proc = this.process;
        this.process = null;
        await stopProcessGracefully(proc, 4000);
        this.url = '';
        this.state = 'stopped';
        this.error = '';
    }

    status() {
        return {
            kind: 'cloudflared',
            mode: this.mode,
            state: this.state,
            ready: Boolean(this.url) && (this.state === 'running' || (this.mode === 'token' && this.state === 'starting')),
            url: this.url,
            binaryPath: this.binaryPath,
            retryAttempt: this.retryAttempt,
            error: this.error
        };
    }
}

module.exports = { TunnelIngress, findCloudflaredBinary, DEFAULT_BACKOFF_MS };
