const http = require('node:http');
const { isPrivateIpv4 } = require('../network/lan-ingress.cjs');

// Shared keep-alive pool for loopback/LAN requests to eliminate TIME_WAIT storms (#28).
const sharedDirectAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 15_000,
    maxSockets: 6,
    maxFreeSockets: 4
});

function isLoopbackHost(hostname) {
    const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function isLoopbackOrPrivateHost(hostname, { allowOverlayVpn = false } = {}) {
    return isLoopbackHost(hostname) || isPrivateIpv4(hostname, { allowOverlayVpn });
}

/**
 * Direct HTTP request via node:http that strictly bypasses HTTP_PROXY / HTTPS_PROXY /
 * Chromium system proxies for loopback and RFC1918 private LAN targets.
 */
function directHttpFetch(url, options = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const signal = options.signal;
        const limit = options.maxResponseBytes;
        if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
            throw new RangeError('Invalid response size limit');
        }
        let settled = false;
        if (signal?.aborted) {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
            return;
        }
        const headers = options.headers ? { ...options.headers } : {};
        const hasBody = options.body !== undefined && options.body !== null;
        const bodyBuf = hasBody
            ? (Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8'))
            : null;
        if (bodyBuf && !Object.keys(headers).some(k => k.toLowerCase() === 'content-length')) {
            headers['Content-Length'] = String(bodyBuf.byteLength);
        }

        const req = http.request({
            protocol: parsed.protocol,
            hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
            port: parsed.port || 80,
            path: `${parsed.pathname}${parsed.search}`,
            method: options.method || 'GET',
            headers,
            agent: sharedDirectAgent
        }, res => {
            const chunks = [];
            const declared = Number(res.headers['content-length']);
            let bytes = 0;
            let buffer;
            const tooLarge = () => {
                buffer = undefined;
                interrupt(Object.assign(new Error('Response too large'), { code: 'ERR_RESPONSE_TOO_LARGE' }));
            };
            res.on('error', fail);
            if (limit !== undefined) {
                res.once('close', () => {
                    if (!settled) fail(new Error('Incomplete HTTP response'));
                });
                if (declared > limit) {
                    tooLarge();
                    return;
                }
            }
            res.on('data', chunk => {
                if (settled) return;
                if (limit === undefined) {
                    chunks.push(chunk);
                    return;
                }
                const size = bytes + chunk.byteLength;
                if (size > limit) return tooLarge();
                // Pack fragments so a stream of tiny chunks cannot retain a
                // separate Buffer object per byte up to the review limit.
                if (!buffer || buffer.length < size) {
                    const capacity = Math.max(size, buffer ? buffer.length * 2 : declared || 64 * 1024);
                    const next = Buffer.allocUnsafe(Math.min(limit, capacity));
                    buffer?.copy(next, 0, 0, bytes);
                    buffer = next;
                }
                chunk.copy(buffer, bytes);
                bytes = size;
            });
            res.on('end', () => {
                if (settled) return;
                if (limit !== undefined && (res.complete === false || (Number.isFinite(declared) && bytes !== declared))) {
                    fail(new Error('Incomplete HTTP response'));
                    return;
                }
                cleanup();
                const raw = buffer ? buffer.toString('utf8', 0, bytes) : Buffer.concat(chunks).toString('utf8');
                const status = res.statusCode || 0;
                resolve({
                    ok: status >= 200 && status < 300,
                    status,
                    headers: {
                        get(name) {
                            const val = res.headers[String(name || '').toLowerCase()];
                            if (Array.isArray(val)) return val.join(', ');
                            return val === undefined ? null : String(val);
                        }
                    },
                    text: async () => raw,
                    json: async () => JSON.parse(raw)
                });
            });
        });

        const cleanup = () => {
            settled = true;
            if (signal) signal.removeEventListener('abort', onAbort);
        };
        const fail = err => {
            cleanup();
            reject(err);
        };
        const interrupt = err => {
            fail(err);
            req.destroy(err);
        };
        const onAbort = () => {
            const reason = signal?.reason;
            interrupt(reason instanceof Error ? reason : Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        req.on('error', fail);
        if (bodyBuf) req.write(bodyBuf);
        req.end();
    });
}

function resolveFetchForUrl(url, fetchImpl, { allowOverlayVpn = false } = {}) {
    if (fetchImpl !== fetch) return fetchImpl;
    try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' && isLoopbackOrPrivateHost(parsed.hostname, { allowOverlayVpn })) {
            return directHttpFetch;
        }
    } catch { /* fall through */ }
    return fetchImpl;
}

function classifyLatency(ok, latencyMs) {
    if (!ok || typeof latencyMs !== 'number' || !Number.isFinite(latencyMs)) return 'offline';
    if (latencyMs < 80) return 'excellent';
    if (latencyMs <= 250) return 'good';
    return 'degraded';
}

function isAllowedProbeUrl(parsed, allowPrivateHttp, allowOverlayVpn = false) {
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
        return false;
    }
    if (parsed.protocol === 'https:') return true;
    if (allowPrivateHttp && parsed.protocol === 'http:' && isPrivateIpv4(parsed.hostname, { allowOverlayVpn })) return true;
    return false;
}

async function probeEndpoint(targetUrl, {
    localPort = null,
    allowPrivateHttp = false,
    allowOverlayVpn = false,
    category = 'remote',
    timeoutMs = 5000,
    fetchImpl = fetch
} = {}) {
    const raw = String(targetUrl ?? '').trim().replace(/\/$/, '');
    const localHint = localPort ? `http://127.0.0.1:${localPort}` : '本机 Hub 端口';
    if (!raw) {
        return {
            ok: false,
            state: 'not_configured',
            grade: 'offline',
            category,
            url: '',
            status: null,
            latencyMs: null,
            protocolVersion: null,
            message: category === 'lan' ? '局域网直连未就绪' : '尚未配置固定 HTTPS 域名，且内置中继未就绪',
            hint: category === 'lan'
                ? '连接 Wi-Fi 或以太网后将自动探测局域网 IPv4 地址。'
                : `可填写自有固定域名（如 https://hub.example.com）转发至 ${localHint}，或开启内置 HTTPS 中继。`,
            checkedAt: Date.now()
        };
    }

    let parsed;
    try {
        parsed = new URL(raw);
        if (!isAllowedProbeUrl(parsed, allowPrivateHttp, allowOverlayVpn)) throw new Error('invalid');
    } catch {
        return {
            ok: false,
            state: 'invalid_url',
            grade: 'offline',
            category,
            url: raw,
            status: null,
            latencyMs: null,
            protocolVersion: null,
            message: allowPrivateHttp
                ? '入口地址格式无效，仅允许 HTTPS 域名或局域网私有 IPv4 地址'
                : '固定地址格式无效，必须是无路径的 HTTPS 域名（如 https://hub.example.com）',
            hint: '请移除末尾路径与查询参数，仅保留协议与主机名。',
            checkedAt: Date.now()
        };
    }

    const origin = parsed.origin;
    const started = Date.now();
    const healthUrl = `${origin}/health`;
    const activeFetch = resolveFetchForUrl(healthUrl, fetchImpl, { allowOverlayVpn });
    try {
        const response = await activeFetch(healthUrl, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(timeoutMs)
        });
        const latencyMs = Date.now() - started;
        const contentType = response.headers?.get?.('content-type') || '';
        if (response.ok && contentType.includes('application/json')) {
            const payload = await response.json().catch(() => null);
            if (payload && payload.status === 'ok' && payload.protocolVersion !== undefined) {
                const grade = classifyLatency(true, latencyMs);
                return {
                    ok: true,
                    state: 'reachable',
                    grade,
                    category,
                    url: origin,
                    status: response.status,
                    latencyMs,
                    protocolVersion: payload.protocolVersion,
                    message: `${category === 'lan' ? '局域网直连' : '远端入口'}可达（${latencyMs} ms · 协议 v${payload.protocolVersion}）`,
                    hint: category === 'lan'
                        ? '同 Wi-Fi 下手机自动优先走局域网直连。'
                        : '手机在 Wi-Fi 与蜂窝网络下均可直接通过该地址连接并自动重连。',
                    checkedAt: Date.now()
                };
            }
        }
        if ([502, 503, 504].includes(response.status)) {
            return {
                ok: false,
                state: 'upstream_unreachable',
                grade: 'offline',
                category,
                url: origin,
                status: response.status,
                latencyMs,
                protocolVersion: null,
                message: `域名网关可达，但未连上本机 Hub（HTTP ${response.status}）`,
                hint: `请确认隧道（Cloudflare Tunnel / frpc / 反向代理）正在运行，且目标指向 ${localHint}。`,
                checkedAt: Date.now()
            };
        }
        if (response.ok) {
            return {
                ok: false,
                state: 'wrong_target',
                grade: 'offline',
                category,
                url: origin,
                status: response.status,
                latencyMs,
                protocolVersion: null,
                message: '该域名返回了非 AnyHarness 页面（/health 未命中 Hub）',
                hint: `若主站已部署其他网页，建议单独用子域名（如 https://hub.${parsed.hostname.replace(/^hub\./i, '')}）反向代理至 ${localHint}。`,
                checkedAt: Date.now()
            };
        }
        return {
            ok: false,
            state: 'unreachable',
            grade: 'offline',
            category,
            url: origin,
            status: response.status,
            latencyMs,
            protocolVersion: null,
            message: `入口响应异常（HTTP ${response.status}）`,
            hint: `请检查反向代理是否将 /health、/api/*、/cli/* 与 SSE 流透传至 ${localHint}。`,
            checkedAt: Date.now()
        };
    } catch (error) {
        const latencyMs = Date.now() - started;
        const code = error?.cause?.code || error?.code || error?.name || '';
        const msg = String(error?.message || '');
        let state = 'unreachable';
        let message = `无法连接到 ${origin}`;
        let hint = `请确认网络、HTTPS 证书及隧道转发（目标 ${localHint}）已就绪。`;
        if (code === 'TimeoutError' || code === 'AbortError' || /timeout|aborted/i.test(msg)) {
            state = 'timeout';
            message = `连接 ${origin} 超时`;
            hint = '请检查外网防火墙、端口或隧道是否在线。';
        } else if (/ENOTFOUND|EAI_AGAIN/i.test(code + ' ' + msg)) {
            state = 'dns_error';
            message = `域名 ${parsed.hostname} 尚未解析（DNS 未找到记录）`;
            hint = '请在域名 DNS 控制台添加 A / CNAME 记录指向隧道或代理服务器。';
        } else if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code + ' ' + msg)) {
            state = 'tls_error';
            message = `${origin} 的 HTTPS 证书校验失败`;
            hint = 'Android 端要求有效受信任 HTTPS 证书（如 Let’s Encrypt / Cloudflare Edge 证书）。';
        } else if (/ECONNREFUSED/i.test(code + ' ' + msg)) {
            state = 'upstream_unreachable';
            message = `${origin} 拒绝连接`;
            hint = `请确认服务端口或隧道已启动并指向 ${localHint}。`;
        }
        return {
            ok: false,
            state,
            grade: 'offline',
            category,
            url: origin,
            status: null,
            latencyMs,
            protocolVersion: null,
            message,
            hint,
            checkedAt: Date.now()
        };
    }
}

module.exports = {
    probeEndpoint,
    classifyLatency,
    isLoopbackHost,
    isLoopbackOrPrivateHost,
    directHttpFetch,
    resolveFetchForUrl
};
