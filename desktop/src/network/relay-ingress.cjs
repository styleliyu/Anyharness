class RelayIngress {
    constructor() {
        this.url = '';
        this.active = false;
    }

    configure({ enabled = true } = {}) {
        this.active = Boolean(enabled);
        if (!this.active) this.url = '';
    }

    acceptHubLogLine(line) {
        const match = String(line ?? '').match(/^\[Web\] Public: (https:\/\/\S+)$/);
        if (match) {
            this.url = match[1];
            return this.url;
        }
        return null;
    }

    stop() {
        this.url = '';
        this.active = false;
    }

    status() {
        return {
            kind: 'relay',
            enabled: this.active,
            ready: Boolean(this.url),
            url: this.url
        };
    }
}

module.exports = { RelayIngress };
