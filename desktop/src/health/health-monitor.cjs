const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkDshEnvironment } = require('./dsh-env-check.cjs');
const { probeEndpoint, classifyLatency } = require('./endpoint-probe.cjs');
const {
    DEFAULT_AGY_CDP_PORT,
    readAntigravityDevToolsActivePort,
    probeAntigravityCdpPort,
    isAntigravityProcessRunning
} = require('../services/antigravityBridge.cjs');

const GRADE_LABEL = {
    excellent: '极速',
    good: '流畅',
    degraded: '拥塞',
    offline: '离线'
};

const PUBLIC_HIGH_LATENCY_THRESHOLD_MS = 800;
const PUBLIC_HIGH_LATENCY_CONFIRM_COUNT = 2;

function detectCloudflaredQuicProtocol(userHome = os.homedir()) {
    try {
        const cfgPath = path.join(userHome, '.cloudflared', 'config.yml');
        if (!fs.existsSync(cfgPath)) return false;
        const content = fs.readFileSync(cfgPath, 'utf8');
        return /^\s*protocol\s*:\s*quic\b/im.test(content);
    } catch {
        return false;
    }
}

function buildPublicProxyHint(latencyMs) {
    const quicDetected = detectCloudflaredQuicProtocol();
    const quicAdvice = quicDetected
        ? '检测到本机 ~/.cloudflared/config.yml 使用 protocol: quic，建议改为 protocol: http2 以减少 UDP 丢包重连；'
        : '';
    return `公网延迟偏高（${latencyMs}ms）。${quicAdvice}若电脑开启了代理 / TUN，请将 cloudflared.exe 加入直连（Direct）规则以避免绕行海外节点，或在同组网下使用 Tailscale 直连。`;
}

class HealthMonitor {
    constructor({ controller }) {
        this.controller = controller;
        this.remoteProbe = null;
        this.lanProbe = null;
        this.agyBridgeProbe = null;
        this.consecutiveSlowRemoteProbes = 0;
        this.heartbeatTimer = null;
        this.heartbeatRunning = false;
        this.heartbeatStatsData = {
            probes: 0,
            disconnects: 0,
            lastProbeAt: null,
            lastRttMs: null,
            hubDiagnostics: null,
            agyBridge: null
        };
    }

    reset() {
        this.stopHeartbeat();
        this.remoteProbe = null;
        this.lanProbe = null;
        this.agyBridgeProbe = null;
        this.consecutiveSlowRemoteProbes = 0;
        this.heartbeatStatsData = {
            probes: 0,
            disconnects: 0,
            lastProbeAt: null,
            lastRttMs: null,
            hubDiagnostics: null,
            agyBridge: null
        };
    }

    startHeartbeat(intervalMs = 30_000, fetchImpl = fetch) {
        this.stopHeartbeat();
        if (intervalMs <= 0) return;
        this.heartbeatTimer = setInterval(() => {
            void this.runHeartbeatTick(fetchImpl);
        }, intervalMs);
        if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref();
    }

    stopHeartbeat() {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
        this.heartbeatRunning = false;
    }

    async runHeartbeatTick(fetchImpl = fetch) {
        const c = this.controller;
        if (this.heartbeatRunning || c.phase !== 'running') return null;
        this.heartbeatRunning = true;
        try {
            const started = Date.now();
            const hubOk = await c.hubClient.checkHealth(1500);
            const rttMs = Date.now() - started;
            this.heartbeatStatsData.probes += 1;
            this.heartbeatStatsData.lastProbeAt = Date.now();
            this.heartbeatStatsData.lastRttMs = hubOk ? rttMs : null;
            if (!hubOk) {
                this.heartbeatStatsData.disconnects += 1;
                c.log({ source: 'desktop', level: 'warn', text: `周期心跳检测到 Hub 无响应 (累计断连 ${this.heartbeatStatsData.disconnects} 次)` });
                return { ok: false, rttMs: null };
            }
            if (c.jwt) {
                try {
                    this.heartbeatStatsData.hubDiagnostics = await c.api('/api/diagnostics');
                } catch { /* non-fatal */ }
            }
            const net = await this.probeAll(fetchImpl);
            if (!net.lan?.ok && !net.remote?.ok && (net.summary.lanUrl || net.summary.publicUrl)) {
                this.heartbeatStatsData.disconnects += 1;
            }
            const agyBridge = await this.probeAgyBridge({ fetchImpl });
            return { ok: true, rttMs, network: net.summary, agyBridge };
        } finally {
            this.heartbeatRunning = false;
        }
    }

    /**
     * RL-4: Lightweight passive monitor for Antigravity Desktop loopback CDP port.
     * NEVER kills or restarts Antigravity.exe in the background — only logs & updates status.
     */
    async probeAgyBridge(options = {}) {
        const port = options.port ?? DEFAULT_AGY_CDP_PORT;
        const prevLost = Boolean(this.agyBridgeProbe?.portLost);
        try {
            const [primaryProbe, processRunning] = await Promise.all([
                probeAntigravityCdpPort(port, { timeoutMs: 400, fetchImpl: options.fetchImpl ?? fetch }),
                isAntigravityProcessRunning({ execFileFn: options.execFileFn })
            ]);
            let probe = primaryProbe;
            if (!probe.ready && !probe.nonElectronHost) {
                const activePort = readAntigravityDevToolsActivePort();
                if (activePort && activePort !== port) {
                    const altProbe = await probeAntigravityCdpPort(activePort, { timeoutMs: 400, fetchImpl: options.fetchImpl ?? fetch });
                    if (altProbe.ready) probe = altProbe;
                }
            }
            const portLost = Boolean(processRunning && !probe.ready && !probe.nonElectronHost);
            const snapshot = {
                ready: Boolean(probe.ready),
                port: probe.port,
                processRunning: Boolean(processRunning),
                portLost,
                nonElectronHost: Boolean(probe.nonElectronHost),
                checkedAt: Date.now()
            };
            this.agyBridgeProbe = snapshot;
            this.heartbeatStatsData.agyBridge = snapshot;
            if (portLost && !prevLost) {
                this.controller.log({
                    source: 'desktop',
                    level: 'warn',
                    text: `检测到 Antigravity.exe 正在运行但未开启 127.0.0.1:${snapshot.port} 调试端口（仅告警，不会自动关闭用户进程；可在桌面端或手机报错卡片手动重挂）。`
                });
            }
            return snapshot;
        } catch {
            return this.agyBridgeProbe;
        }
    }

    heartbeatStats() {
        return { ...this.heartbeatStatsData };
    }

    async probePublic(targetUrl, fetchImpl = fetch) {
        const c = this.controller;
        const resolved = targetUrl ?? (c.publicUrl || c.ingress.getPublicUrl(c.config) || c.config.publicUrl);
        const result = await probeEndpoint(resolved, {
            localPort: c.port,
            allowPrivateHttp: false,
            category: 'remote',
            fetchImpl
        });
        const normalized = String(resolved ?? '').trim().replace(/\/$/, '');
        const current = c.publicUrl || c.ingress.getPublicUrl(c.config) || c.config.publicUrl;
        if (normalized && normalized === current) {
            this.remoteProbe = result;
            if (result.ok && typeof result.latencyMs === 'number' && result.latencyMs > PUBLIC_HIGH_LATENCY_THRESHOLD_MS) {
                this.consecutiveSlowRemoteProbes += 1;
            } else {
                this.consecutiveSlowRemoteProbes = 0;
            }
        }
        return result;
    }

    async probeLan(targetUrl, fetchImpl = fetch) {
        const c = this.controller;
        const resolved = targetUrl ?? c.ingress.getLanUrl();
        const result = await probeEndpoint(resolved, {
            localPort: c.port,
            allowPrivateHttp: true,
            allowOverlayVpn: c.config?.allowOverlayVpn === true,
            category: 'lan',
            timeoutMs: 1200,
            fetchImpl
        });
        this.lanProbe = result;
        return result;
    }

    async probeAll(fetchImpl = fetch) {
        const c = this.controller;
        const tasks = [];
        const lanUrl = c.ingress.getLanUrl();
        const publicUrl = c.publicUrl || c.ingress.getPublicUrl(c.config);
        tasks.push(lanUrl ? this.probeLan(lanUrl, fetchImpl) : Promise.resolve(null));
        tasks.push(publicUrl ? this.probePublic(publicUrl, fetchImpl) : Promise.resolve(null));
        const [lan, remote] = await Promise.all(tasks);
        return { lan, remote, summary: this.networkSummary() };
    }

    networkSummary() {
        const c = this.controller;
        const mode = c.ingress.resolveMode(c.config);
        const lanUrl = c.ingress.getLanUrl();
        const publicUrl = c.publicUrl || c.ingress.getPublicUrl(c.config);
        const lan = this.lanProbe;
        const remote = this.remoteProbe;

        let activeChannel = 'none';
        let bestProbe = null;
        if (lan?.ok) {
            activeChannel = 'lan';
            bestProbe = lan;
        } else if (remote?.ok) {
            activeChannel = mode === 'cloudflared' ? 'cloudflared' : mode === 'custom' ? 'custom' : 'relay';
            bestProbe = remote;
        } else if (lanUrl) {
            activeChannel = 'lan';
        } else if (publicUrl) {
            activeChannel = mode === 'cloudflared' ? 'cloudflared' : mode === 'custom' ? 'custom' : 'relay';
        }

        const grade = bestProbe ? classifyLatency(bestProbe.ok, bestProbe.latencyMs) : 'offline';
        const remoteHighLatencyProxyHint = (
            remote?.ok
            && typeof remote.latencyMs === 'number'
            && remote.latencyMs > PUBLIC_HIGH_LATENCY_THRESHOLD_MS
            && this.consecutiveSlowRemoteProbes >= PUBLIC_HIGH_LATENCY_CONFIRM_COUNT
        )
            ? buildPublicProxyHint(remote.latencyMs)
            : null;
        return {
            mode,
            activeChannel,
            grade,
            gradeLabel: GRADE_LABEL[grade] || '离线',
            bestLatencyMs: bestProbe?.latencyMs ?? null,
            lanUrl,
            publicUrl,
            lan,
            remote,
            remoteHighLatencyProxyHint
        };
    }

    checkDsh(options = {}) {
        return checkDshEnvironment({
            home: this.controller.home,
            workspaceRoots: this.controller.config.workspaceRoots,
            platform: options.platform,
            userHome: options.home
        });
    }

    async diagnostics(options = {}) {
        const c = this.controller;
        const [agents, ready] = await Promise.all([
            c.discoverAsync(options),
            c.readiness(options)
        ]);
        const primary = agents.filter(agent => agent.primary);
        const dsh = this.checkDsh();
        const net = this.networkSummary();
        const lanOk = Boolean(net.lan?.ok);
        const remoteOk = Boolean(net.remote?.ok);
        const anyChannelReady = lanOk || remoteOk || Boolean(net.lanUrl || net.publicUrl);
        const tunnelErr = c.ingress.tunnel.status().error;

        const parts = [];
        if (net.lanUrl) {
            parts.push(lanOk
                ? `局域网直连 ${net.lan.latencyMs}ms（${GRADE_LABEL[net.lan.grade] || '正常'}）`
                : `局域网 ${net.lanUrl}`);
        }
        if (net.publicUrl) {
            parts.push(remoteOk
                ? `公网通道 ${net.remote.latencyMs}ms（${GRADE_LABEL[net.remote.grade] || '正常'}）`
                : `公网 ${net.publicUrl}`);
        }
        const networkMsg = parts.length
            ? parts.join(' · ')
            : (tunnelErr || '尚未就绪任何局域网或公网通道');
        const networkHint = tunnelErr
            || net.remoteHighLatencyProxyHint
            || net.remote?.hint
            || net.lan?.hint
            || (c.port ? `本机 Hub 端口：${c.config.lanEnabled !== false ? '0.0.0.0' : '127.0.0.1'}:${c.port}` : '启动服务后自动探测双通道');

        const remoteDegraded = Boolean(net.publicUrl) && (!remoteOk || net.remote?.grade === 'degraded');
        const remoteItemHint = net.remoteHighLatencyProxyHint
            ? (lanOk
                ? `局域网直连正常。${net.remoteHighLatencyProxyHint}`
                : net.remoteHighLatencyProxyHint)
            : (remoteDegraded ? '局域网直连正常，但公网通道偏慢或不可达，离开 Wi-Fi 时可能卡顿。' : networkHint);
        const items = [
            {
                id: 'hub',
                label: '① 本机服务状态',
                ok: ready.hub,
                level: ready.hub ? 'ok' : 'error',
                message: ready.hub ? '本机服务运行正常' : '本机服务未运行',
                hint: ready.hub ? '切换工作目录或修改配置时服务保持在线。' : '请在「连接与设备」启动服务。'
            },
            {
                id: 'runner',
                label: '② 执行器与目录授权',
                ok: ready.runner,
                level: ready.runner ? 'ok' : c.reloadingRunner ? 'warn' : 'error',
                message: c.reloadingRunner ? '正在热重载工作区与环境…' : ready.runner ? `已就绪，已开放 ${c.config.workspaceRoots.length} 个目录` : '执行器尚未就绪或目录未同步',
                hint: ready.runner ? '后台任务独立运行，关闭窗口或手机断网不会中断任务。' : '请查看诊断日志确认执行器状态。'
            },
            {
                id: 'remote',
                label: '③ 双通道网络与延迟监测',
                ok: (lanOk || remoteOk) && !remoteDegraded,
                level: !(lanOk || remoteOk)
                    ? (anyChannelReady ? 'warn' : 'error')
                    : (remoteDegraded || net.grade === 'degraded') ? 'warn' : 'ok',
                message: networkMsg,
                hint: remoteItemHint
            },
            {
                id: 'workspace',
                label: '④ 工作区读写权限',
                ok: c.config.workspaceRoots.length > 0 && dsh.ok,
                level: c.config.workspaceRoots.length === 0 ? 'warn' : dsh.ok ? 'ok' : 'error',
                message: c.config.workspaceRoots.length === 0
                    ? '尚未添加开放工作区目录（手机将无法浏览或创建窗口）'
                    : dsh.ok ? `已开放 ${c.config.workspaceRoots.length} 个目录，读写权限正常` : dsh.issues[0],
                hint: dsh.aclHint
            },
            {
                id: 'agents',
                label: '⑤ 主力 CLI（AGY / Codex / DSH）',
                ok: primary.length > 0 && primary.every(a => a.found),
                level: primary.every(a => a.found)
                    ? (this.agyBridgeProbe?.portLost ? 'warn' : 'ok')
                    : primary.some(a => a.found) ? 'warn' : 'error',
                message: primary.map(a => `${a.label}: ${a.found ? '已就绪' : '未发现'}`).join(' · '),
                hint: this.agyBridgeProbe?.portLost
                    ? `Antigravity 正在运行但丢失了 ${this.agyBridgeProbe.port} 调试端口（桌面会话已锁定身份，可手动重挂调试端口）。`
                    : primary.some(a => !a.found)
                        ? '缺失的 CLI 可点击「选择程序」手动绑定。'
                        : '三大主力 CLI 均已就绪。'
            }
        ];
        return { items, dsh, agents, network: net, agyBridge: this.agyBridgeProbe };
    }
}

module.exports = {
    HealthMonitor,
    GRADE_LABEL,
    PUBLIC_HIGH_LATENCY_THRESHOLD_MS,
    PUBLIC_HIGH_LATENCY_CONFIRM_COUNT,
    buildPublicProxyHint
};
