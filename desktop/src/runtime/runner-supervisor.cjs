const { sleep, stopProcessGracefully } = require('./process-runner.cjs');

function sameRoots(actual, expected) {
    const canonical = values => (values ?? []).map(value => process.platform === 'win32' ? value.toLowerCase() : value).sort();
    return JSON.stringify(canonical(actual)) === JSON.stringify(canonical(expected));
}

class RunnerSupervisor {
    constructor({ spawnChild, api, waitFor, hasActiveHub }) {
        this.spawnChild = spawnChild;
        this.api = api;
        this.waitFor = waitFor;
        this.hasActiveHub = hasActiveHub;
        this.process = null;
        this.machineId = null;
    }

    isAlive() {
        return Boolean(this.process && this.process.exitCode === null);
    }

    async start(workspaceRoots) {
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
        return machine;
    }

    async stop() {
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
