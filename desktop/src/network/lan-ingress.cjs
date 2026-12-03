const os = require('node:os');

const VIRTUAL_INTERFACE_RE = /(vethernet|wsl|hyper-v|docker|vmware|virtualbox|vbox|virbr|tailscale|zerotier|loopback|npcap|bluetooth|isatap|teredo|hamachi|radmin|mihomo|clash|sing-box|meta|utun|tun\d*|tap\d*|wg\d*)/i;
const PREFERRED_INTERFACE_RE = /(wi-?fi|wlan|wireless|无线|ethernet|以太网|en0|eth0)/i;

function isPrivateIpv4(ip) {
    if (typeof ip !== 'string') return false;
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    if (parts[0] === 10) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return false;
}

function isLinkLocalIpv4(ip) {
    return typeof ip === 'string' && ip.startsWith('169.254.');
}

function scoreLanCandidate(name, ip) {
    if (!isPrivateIpv4(ip) || isLinkLocalIpv4(ip)) return -1;
    if (VIRTUAL_INTERFACE_RE.test(name)) return -1;
    let score = 100;
    if (PREFERRED_INTERFACE_RE.test(name)) score += 60;
    if (ip.startsWith('192.168.')) score += 30;
    else if (ip.startsWith('10.')) score += 20;
    else if (ip.startsWith('172.')) score += 10;
    // Penalize common host-only VM subnets when a real Wi-Fi/Ethernet NIC exists.
    if (/^192\.168\.(56|137)\./.test(ip)) score -= 25;
    return score;
}

function detectLanIpv4Candidates(networkInterfaces = os.networkInterfaces) {
    const ifaces = networkInterfaces() || {};
    const candidates = [];
    for (const [name, list] of Object.entries(ifaces)) {
        for (const item of list ?? []) {
            if (!item || item.internal) continue;
            const isV4 = item.family === 'IPv4' || item.family === 4;
            if (!isV4 || !item.address) continue;
            const score = scoreLanCandidate(name, item.address);
            if (score < 0) continue;
            candidates.push({ interfaceName: name, ip: item.address, score });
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
    }

    refresh({ port, enabled = true } = {}) {
        this.enabled = Boolean(enabled);
        this.url = '';
        this.ip = '';
        this.interfaceName = '';
        this.candidates = [];
        if (!this.enabled || !port) return this.status();
        const found = detectLanIpv4Candidates(this.networkInterfaces);
        this.candidates = found.map(c => ({
            interfaceName: c.interfaceName,
            ip: c.ip,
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
    detectLanIpv4Candidates,
    VIRTUAL_INTERFACE_RE
};
