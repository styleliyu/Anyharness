const os = require('node:os');

const OVERLAY_VPN_INTERFACE_RE = /(tailscale|zerotier|wireguard|^wg\d*$|wg\d+)/i;
const STRICT_VIRTUAL_INTERFACE_RE = /(vethernet|wsl|hyper-v|docker|vmware|virtualbox|vbox|virbr|loopback|npcap|bluetooth|isatap|teredo|hamachi|radmin|mihomo|clash|sing-box|meta|utun|tun\d*|tap\d*)/i;
const VIRTUAL_INTERFACE_RE = /(vethernet|wsl|hyper-v|docker|vmware|virtualbox|vbox|virbr|tailscale|zerotier|loopback|npcap|bluetooth|isatap|teredo|hamachi|radmin|mihomo|clash|sing-box|meta|utun|tun\d*|tap\d*|wg\d*|wireguard)/i;
const PREFERRED_INTERFACE_RE = /(wi-?fi|wlan|wireless|无线|ethernet|以太网|en0|eth0)/i;

function isPrivateIpv4(ip, { allowOverlayVpn = false } = {}) {
    if (typeof ip !== 'string') return false;
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    if (parts[0] === 10) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    // RFC6598 CGNAT (100.64.0.0/10) used by Tailscale — ONLY allowed when explicitly enabled (RL-7).
    if (allowOverlayVpn && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
}

function isLinkLocalIpv4(ip) {
    return typeof ip === 'string' && ip.startsWith('169.254.');
}

function isOverlayVpnInterface(name) {
    return OVERLAY_VPN_INTERFACE_RE.test(String(name || ''));
}

function scoreLanCandidate(name, ip, { allowOverlayVpn = false } = {}) {
    const isOverlay = isOverlayVpnInterface(name);
    if (isOverlay && !allowOverlayVpn) return -1;
    if (!isOverlay && VIRTUAL_INTERFACE_RE.test(name)) return -1;
    if (STRICT_VIRTUAL_INTERFACE_RE.test(name) && !isOverlay) return -1;
    if (!isPrivateIpv4(ip, { allowOverlayVpn: allowOverlayVpn && isOverlay }) || isLinkLocalIpv4(ip)) return -1;

    if (isOverlay) {
        // Overlay VPN interfaces stay below physical LAN interfaces so LAN wins on the same Wi-Fi.
        return 75;
    }

    let score = 100;
    if (PREFERRED_INTERFACE_RE.test(name)) score += 60;
    if (ip.startsWith('192.168.')) score += 30;
    else if (ip.startsWith('10.')) score += 20;
    else if (ip.startsWith('172.')) score += 10;
    // Penalize common host-only VM subnets when a real Wi-Fi/Ethernet NIC exists.
    if (/^192\.168\.(56|137)\./.test(ip)) score -= 25;
    return score;
}

function detectLanIpv4Candidates(networkInterfaces = os.networkInterfaces, options = {}) {
    const allowOverlayVpn = options?.allowOverlayVpn === true;
    const ifaces = networkInterfaces() || {};
    const candidates = [];
    for (const [name, list] of Object.entries(ifaces)) {
        for (const item of list ?? []) {
            if (!item || item.internal) continue;
            const isV4 = item.family === 'IPv4' || item.family === 4;
            if (!isV4 || !item.address) continue;
            const score = scoreLanCandidate(name, item.address, { allowOverlayVpn });
            if (score < 0) continue;
            candidates.push({
                interfaceName: name,
                ip: item.address,
                score,
                overlayVpn: isOverlayVpnInterface(name)
            });
        }
    }
    return candidates.sort((a, b) => b.score - a.score || a.interfaceName.localeCompare(b.interfaceName));
}

class LanIngress {
    constructor({ networkInterfaces = os.networkInterfaces } = {}) {
        this.networkInterfaces = networkInterfaces;
        this.url = '';
        this.ip = '';
        this.interfaceName = '';
        this.candidates = [];
        this.enabled = true;
        this.allowOverlayVpn = false;
    }

    refresh({ port, enabled = true, allowOverlayVpn = false } = {}) {
        this.enabled = Boolean(enabled);
        this.allowOverlayVpn = allowOverlayVpn === true;
        this.url = '';
        this.ip = '';
        this.interfaceName = '';
        this.candidates = [];
        if (!this.enabled || !port) return this.status();
        const found = detectLanIpv4Candidates(this.networkInterfaces, { allowOverlayVpn: this.allowOverlayVpn });
        this.candidates = found.map(c => ({
            interfaceName: c.interfaceName,
            ip: c.ip,
            overlayVpn: Boolean(c.overlayVpn),
            url: `http://${c.ip}:${port}`
        }));
        if (found.length) {
            this.ip = found[0].ip;
            this.interfaceName = found[0].interfaceName;
            this.url = `http://${found[0].ip}:${port}`;
        }
        return this.status();
    }

    stop() {
        this.url = '';
        this.ip = '';
        this.interfaceName = '';
        this.candidates = [];
    }

    status() {
        return {
            kind: 'lan',
            enabled: this.enabled,
            allowOverlayVpn: this.allowOverlayVpn,
            ready: Boolean(this.url),
            ip: this.ip,
            interfaceName: this.interfaceName,
            url: this.url,
            candidates: this.candidates
        };
    }
}

module.exports = {
    LanIngress,
    isPrivateIpv4,
    isOverlayVpnInterface,
    detectLanIpv4Candidates,
    VIRTUAL_INTERFACE_RE,
    OVERLAY_VPN_INTERFACE_RE
};
