const net = require('node:net');
const { stopProcessGracefully } = require('./process-runner.cjs');

const AUTO_RESTART_BACKOFF_MS = [2000, 5000, 15000, 30000];
const MAX_AUTO_RESTARTS = 5;

async function freePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

class HubSupervisor {
    constructor({ spawnChild, waitFor, checkHealth, backoffMs = AUTO_RESTART_BACKOFF_MS, maxAutoRestarts = MAX_AUTO_RESTARTS }) {
        this.spawnChild = spawnChild;
        this.waitFor = waitFor;
        this.checkHealth = checkHealth;
        this.backoffMs = backoffMs;
        this.maxAutoRestarts = maxAutoRestarts;
        this.process = null;
        this.intentionalStop = false;
        this.restartAttempts = 0;
        this.restartTimer = null;
    }

    isAlive() {
        return Boolean(this.process && this.process.exitCode === null);
    }

    get pid() {
        return this.isAlive() ? this.process.pid : null;
    }

    cancelScheduledRestart() {
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
    }

    resetBackoff() {
        this.restartAttempts = 0;
        this.cancelScheduledRestart();
    }

    scheduleAutoRestart(onRestart, onExhausted) {
        if (this.intentionalStop) return null;
        if (this.restartTimer) return null;
        if (this.restartAttempts >= this.maxAutoRestarts) {
            onExhausted?.(this.restartAttempts);
            return null;
        }
        const delayMs = this.backoffMs[Math.min(this.restartAttempts, this.backoffMs.length - 1)];
        this.restartAttempts += 1;
        const attempt = this.restartAttempts;
        this.restartTimer = setTimeout(() => {
            this.restartTimer = null;
            if (this.intentionalStop) return;
            void Promise.resolve(onRestart(attempt)).catch(() => {});
        }, delayMs);
        return { attempt, delayMs };
    }

    async start({ useRelay }) {
        this.intentionalStop = false;
        this.cancelScheduledRestart();
        const args = ['hub', useRelay ? '--relay' : '--no-relay'];
        this.process = this.spawnChild(args);
        await this.waitFor(() => this.checkHealth(1000));
        this.restartAttempts = 0;
        return this.process;
    }

    async stop() {
        this.intentionalStop = true;
        this.cancelScheduledRestart();
        this.restartAttempts = 0;
        const hub = this.process;
        this.process = null;
        await stopProcessGracefully(hub, 5000);
    }
}

module.exports = { HubSupervisor, freePort, AUTO_RESTART_BACKOFF_MS, MAX_AUTO_RESTARTS };
