const { sleep, stopProcessGracefully } = require('./process-runner.cjs');
const { AUTO_RESTART_BACKOFF_MS, MAX_AUTO_RESTARTS } = require('./hub-supervisor.cjs');

function sameRoots(actual, expected) {
    const canonical = values => (values ?? []).map(value => process.platform === 'win32' ? value.toLowerCase() : value).sort();
    return JSON.stringify(canonical(actual)) === JSON.stringify(canonical(expected));
}

class RunnerSupervisor {
    constructor({ spawnChild, api, waitFor, hasActiveHub, backoffMs = AUTO_RESTART_BACKOFF_MS, maxAutoRestarts = MAX_AUTO_RESTARTS }) {
        this.spawnChild = spawnChild;
        this.api = api;
        this.waitFor = waitFor;
        this.hasActiveHub = hasActiveHub;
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

    async start(workspaceRoots) {
        this.intentionalStop = false;
        this.cancelScheduledRestart();
        const args = ['runner', 'start-sync'];
        for (const root of workspaceRoots) args.push('--workspace-root', root);
        this.process = this.spawnChild(args);
        const machine = await this.waitFor(async () => {
            const found = (await this.api('/api/machines')).machines.find(row => row.active);
            if (!found || !sameRoots(found.metadata?.workspaceRoots, workspaceRoots)) return false;
            try {
                return Array.isArray((await this.api(`/api/machines/${found.id}/agent-availability`)).agents) ? found : false;
            } catch (error) {
                if (/RPC handler not registered|offline|not connected/i.test(error.message)) return false;
                throw error;
            }
        });
        this.machineId = machine.id;
        this.restartAttempts = 0;
        return machine;
    }

    async stop() {
        this.intentionalStop = true;
        this.cancelScheduledRestart();
        this.restartAttempts = 0;
        // Detach this.process before stopping so its expected exit does not mark the controller errored.
        const previous = this.process;
        this.process = null;
        if (!previous || previous.exitCode !== null) return;
        if (this.hasActiveHub()) {
            try {
                const stopper = this.spawnChild(['runner', 'stop']);
                await Promise.race([new Promise(resolve => stopper.once('exit', resolve)), sleep(5000)]);
                if (stopper.exitCode === null) stopper.kill();
            } catch { /* direct owned process cleanup below */ }
        }
        await stopProcessGracefully(previous, 5000);
    }
}

module.exports = { RunnerSupervisor, sameRoots };
