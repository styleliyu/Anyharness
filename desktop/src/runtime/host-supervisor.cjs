const { stopProcessGracefully } = require('./process-runner.cjs');
const { freePort, AUTO_RESTART_BACKOFF_MS, MAX_AUTO_RESTARTS } = require('./hub-supervisor.cjs');
const { sameRoots } = require('./runner-supervisor.cjs');

/**
 * Unified single-process supervisor for `hapi host` (v0.11.0 Stage 2).
 *
 * Replaces separate HubSupervisor + RunnerSupervisor child processes with ONE
 * managed backend process (`hapi host`), cutting Windows process layers from 5 → 3
 * and enabling in-process workspaceRoots/agent hot-reload via `/api/host/reload-config`
 * without disconnecting mobile clients.
 */
class HostSupervisor {
    constructor({
        spawnChild,
        api,
        waitFor,
        checkHealth,
        authenticateManager,
        backoffMs = AUTO_RESTART_BACKOFF_MS,
        maxAutoRestarts = MAX_AUTO_RESTARTS
    }) {
        this.spawnChild = spawnChild;
        this.api = api;
        this.waitFor = waitFor;
        this.checkHealth = checkHealth;
        this.authenticateManager = authenticateManager;
        this.backoffMs = backoffMs;
        this.maxAutoRestarts = maxAutoRestarts;
        this.process = null;
        this.machineId = null;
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

    async start({ useRelay, workspaceRoots = [] }) {
        this.intentionalStop = false;
        this.cancelScheduledRestart();

        const args = ['host', useRelay ? '--relay' : '--no-relay'];
        for (const root of workspaceRoots) {
            args.push('--workspace-root', root);
        }

        this.process = this.spawnChild(args);
        await this.waitFor(() => this.checkHealth(1000));
        await this.authenticateManager();

        const machine = await this.waitFor(async () => {
            const found = (await this.api('/api/machines')).machines.find(row => row.active);
            if (!found || !sameRoots(found.metadata?.workspaceRoots, workspaceRoots)) return false;
            try {
                return Array.isArray((await this.api(`/api/machines/${found.id}/agent-availability`)).agents)
                    ? found
                    : false;
            } catch (error) {
                if (/RPC handler not registered|offline|not connected/i.test(error.message)) return false;
                throw error;
            }
        });

        this.machineId = machine.id;
        this.restartAttempts = 0;
        return { process: this.process, machine };
    }

    /**
     * In-process hot-reload of workspaceRoots & Agent CLI paths via the loopback
     * manager endpoint (`/api/host/reload-config`). Zero child process restarts
     * and zero mobile SSE disconnects.
     */
    async hotReloadConfig({ workspaceRoots = [], envOverrides = {} }) {
        const res = await this.api('/api/host/reload-config', {
            workspaceRoots,
            envOverrides
        }, 'POST');
        if (res?.machineId) {
            this.machineId = res.machineId;
        }
        return res;
    }

    async stop() {
        this.intentionalStop = true;
        this.cancelScheduledRestart();
        this.restartAttempts = 0;
        const proc = this.process;
        this.process = null;
        this.machineId = null;
        await stopProcessGracefully(proc, 5000);
    }
}

module.exports = {
    HostSupervisor,
    freePort,
    sameRoots,
    AUTO_RESTART_BACKOFF_MS,
    MAX_AUTO_RESTARTS
};
