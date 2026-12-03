class CustomOriginIngress {
    constructor() {
        this.url = '';
    }

    configure(publicUrl = '') {
        this.url = String(publicUrl ?? '').trim().replace(/\/$/, '');
        return this.status();
    }

    stop() {
        this.url = '';
    }

    status() {
        return {
            kind: 'custom',
            enabled: Boolean(this.url),
            ready: Boolean(this.url),
            url: this.url
        };
    }
}

module.exports = { CustomOriginIngress };
