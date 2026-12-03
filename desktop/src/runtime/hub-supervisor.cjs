const net = require('node:net');
const { stopProcessGracefully } = require('./process-runner.cjs');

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
    constructor({ spawnChild, waitFor, checkHealth }) {
        this.spawnChild = spawnChild;
        this.waitFor = waitFor;
        this.checkHealth = checkHealth;
        this.process = null;
    }

    isAlive() {
        return Boolean(this.process && this.process.exitCode === null);
    }

    get pid() {
        return this.isAlive() ? this.process.pid : null;
    }

    async start({ useRelay }) {
        const args = ['hub', useRelay ? '--relay' : '--no-relay'];
        this.process = this.spawnChild(args);
        await this.waitFor(() => this.checkHealth(1000));
        return this.process;
    }

    async stop() {
        const hub = this.process;
        this.process = null;
        await stopProcessGracefully(hub, 5000);
    }
}

module.exports = { HubSupervisor, freePort };
