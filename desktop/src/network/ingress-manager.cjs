const { LanIngress } = require('./lan-ingress.cjs');
const { RelayIngress } = require('./relay-ingress.cjs');
const { TunnelIngress } = require('./tunnel-ingress.cjs');
const { CustomOriginIngress } = require('./custom-origin-ingress.cjs');

class IngressManager {
    constructor({
        log = () => {},
        onPublicUrlChange = () => {},
        networkInterfaces,
        tunnelOptions = {}
    } = {}) {
        this.lan = new LanIngress({ networkInterfaces });
        this.relay = new RelayIngress();
        this.tunnel = new TunnelIngress({
            log,
            onUrlChange: url => onPublicUrlChange(url, 'cloudflared'),
            ...tunnelOptions
        });
        this.custom = new CustomOriginIngress();
        this.onPublicUrlChange = onPublicUrlChange;
        this.mode = 'auto';
    }

    resolveMode(config = {}) {
        if (config.ingressMode === 'cloudflared' || config.ingressMode === 'custom' || config.ingressMode === 'auto') {
            return config.ingressMode;
        }
        return config.publicUrl ? 'custom' : 'auto';
    }

    shouldUseHubRelay(config = {}) {
        const mode = this.resolveMode(config);
        if (mode !== 'auto') return false;
        if (config.publicUrl) return false;
        return config.relay !== false;
    }

    configureForStart(config, port) {
        this.mode = this.resolveMode(config);
        this.custom.configure(this.mode === 'custom' ? (config.publicUrl || '') : '');
        this.relay.configure({ enabled: this.shouldUseHubRelay(config) });
        this.lan.refresh({
            port,
            enabled: config.lanEnabled !== false,
            allowOverlayVpn: config.allowOverlayVpn === true
        });
    }

    async startAuxiliary(config, port, cwd) {
        if (this.mode === 'cloudflared') {
            await this.tunnel.start({
                port,
                binaryPath: config.cloudflaredBin || '',
                token: config.cloudflaredToken || '',
                publicUrl: config.publicUrl || '',
                cwd
            });
        }
    }

    acceptHubLogLine(line) {
        if (!this.relay.active) return null;
        const url = this.relay.acceptHubLogLine(line);
        if (url) this.onPublicUrlChange(url, 'relay');
        return url;
    }

    getPublicUrl(config = {}) {
        const mode = this.resolveMode(config);
        if (mode === 'custom') return config.publicUrl || '';
        if (mode === 'cloudflared') return this.tunnel.url || (config.cloudflaredToken ? (config.publicUrl || '') : '');
        return this.relay.url || '';
    }

    getLanUrl() {
        return this.lan.url || '';
    }

    buildPairingPayload({ publicUrl, lanUrl, accessToken }) {
        const primary = publicUrl || lanUrl;
        if (!primary) return null;
        const params = new URLSearchParams({ hub: primary, code: accessToken });
        if (publicUrl && lanUrl && lanUrl !== publicUrl) {
            params.set('lan', lanUrl);
        }
        return {
            uri: `hapicompanion://bind?${params}`,
            hubUrl: primary,
            lanUrl: lanUrl || ''
        };
    }

    async stop() {
        this.lan.stop();
        this.relay.stop();
        this.custom.stop();
        await this.tunnel.stop();
    }

    snapshot(config = {}) {
        return {
            mode: this.resolveMode(config),
            lan: this.lan.status(),
            relay: this.relay.status(),
            tunnel: this.tunnel.status(),
            custom: this.custom.status(),
            publicUrl: this.getPublicUrl(config),
            lanUrl: this.getLanUrl()
        };
    }
}

module.exports = { IngressManager };
