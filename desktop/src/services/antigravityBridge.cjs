const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { resolveFetchForUrl } = require('../health/endpoint-probe.cjs');

const DEFAULT_AGY_CDP_PORT = 9333;
const FORBIDDEN_CHROME_PORT = 9222;
const DEFAULT_PROBE_TIMEOUT_MS = 400;
const DEFAULT_LAUNCH_POLL_TIMEOUT_MS = 2000;
const DEFAULT_RELAUNCH_GRACEFUL_TIMEOUT_MS = 6000;
const DEFAULT_RELAUNCH_FORCE_TIMEOUT_MS = 3000;
const DEFAULT_RELAUNCH_POLL_TIMEOUT_MS = 8000;
const DEFAULT_LAUNCH_POLL_INTERVAL_MS = 250;

function validateCdpPort(rawPort) {
    const port = rawPort === undefined || rawPort === null || rawPort === ''
        ? DEFAULT_AGY_CDP_PORT
        : Number.parseInt(String(rawPort), 10);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        return {
            ok: false,
            port: DEFAULT_AGY_CDP_PORT,
            reason: '调试端口必须为 1024–65535 之间的整数（默认 9333）。'
        };
    }
    if (port === FORBIDDEN_CHROME_PORT) {
        return {
            ok: false,
            port,
            reason: '严禁使用 9222 端口（会与 Antigravity 内置 Browser Control 子代理及 Chrome 冲突），请使用 9333 或其他自定义端口。'
        };
    }
    return { ok: true, port };
}

function isElectronVersionInfo(version) {
    if (!version || typeof version !== 'object') return false;
    const browser = typeof version.Browser === 'string' ? version.Browser : '';
    const userAgent = typeof version['User-Agent'] === 'string' ? version['User-Agent'] : '';
    return /electron/i.test(browser) || /electron/i.test(userAgent);
}

async function fetchLoopbackJson(port, endpointPath, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, fetchImpl = fetch) {
    const url = `http://127.0.0.1:${port}${endpointPath}`;
    const activeFetch = resolveFetchForUrl(url, fetchImpl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await activeFetch(url, {
            method: 'GET',
            signal: controller.signal,
            headers: { Accept: 'application/json' }
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

/**
 * RL-2 & RL-3: Probe `http://127.0.0.1:<port>/json/version` and verify Electron host
 * (never connects to regular Chrome).
 */
async function probeAntigravityCdpPort(port = DEFAULT_AGY_CDP_PORT, options = {}) {
    const start = Date.now();
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const fetchImpl = options.fetchImpl ?? fetch;
    const portCheck = validateCdpPort(port);
    if (!portCheck.ok) {
        return {
            ready: false,
            port: portCheck.port,
            nonElectronHost: false,
            pageCount: 0,
            latencyMs: Date.now() - start,
            reason: portCheck.reason
        };
    }

    try {
        const version = await fetchLoopbackJson(portCheck.port, '/json/version', timeoutMs, fetchImpl);
        if (!isElectronVersionInfo(version)) {
            return {
                ready: false,
                port: portCheck.port,
                nonElectronHost: true,
                browser: version?.Browser || version?.['User-Agent'] || 'unknown',
                pageCount: 0,
                latencyMs: Date.now() - start,
                reason: `端口 ${portCheck.port} 被非 Electron 应用（${version?.Browser || 'Chrome'}）占用，已拒绝连接以防误连 Chrome。`
            };
        }

        let pageCount = 0;
        try {
            const list = await fetchLoopbackJson(portCheck.port, '/json/list', timeoutMs, fetchImpl);
            if (Array.isArray(list)) {
                pageCount = list.filter(item => item && item.type === 'page' && !String(item.url || '').startsWith('devtools://')).length;
            }
        } catch { /* optional page count */ }

        return {
            ready: true,
            port: portCheck.port,
            nonElectronHost: false,
            browser: version.Browser || version['User-Agent'] || 'Electron',
            pageCount,
            latencyMs: Date.now() - start
        };
    } catch (error) {
        return {
            ready: false,
            port: portCheck.port,
            nonElectronHost: false,
            pageCount: 0,
            latencyMs: Date.now() - start,
            reason: `127.0.0.1:${portCheck.port} 未开启直连调试端口（${error?.message || '未连接'}）`
        };
    }
}

/**
 * RL-6 / Pitfall #9: Detect running `Antigravity.exe` (including background system tray instances)
 * without EVER killing user processes.
 */
function isAntigravityProcessRunning(options = {}) {
    const platform = options.platform ?? process.platform;
    const execFileFn = options.execFileFn ?? execFile;

    return new Promise(resolve => {
        if (platform === 'win32') {
            execFileFn(
                'tasklist.exe',
                ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'],
                { encoding: 'utf8', timeout: 1500, windowsHide: true },
                (error, stdout) => {
                    if (error) {
                        resolve(false);
                        return;
                    }
                    const text = String(stdout || '');
                    resolve(/"antigravity\.exe"/i.test(text));
                }
            );
            return;
        }

        execFileFn(
            'pgrep',
            ['-f', 'Antigravity'],
            { encoding: 'utf8', timeout: 1500 },
            (error, stdout) => {
                resolve(!error && Boolean(String(stdout || '').trim()));
            }
        );
    });
}

function resolveAntigravityExecutable(controller, env = process.env, existsSyncFn = fs.existsSync) {
    const localAppData = env.LOCALAPPDATA || '';
    const candidates = [];
    if (localAppData) {
        const guiExe = path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe');
        if (existsSyncFn(guiExe)) candidates.push(guiExe);
    }
    const configured = controller?.config?.agents?.agy?.executable;
    if (configured && existsSyncFn(configured) && !/\.cmd$/i.test(configured)) {
        candidates.push(configured);
    }
    candidates.push('antigravity');
    return candidates;
}

/**
 * Build loopback-only Electron CDP launch arguments (RL-2, FR-1.2).
 */
function buildAntigravityBridgeArgs({ directory, port = DEFAULT_AGY_CDP_PORT, disableBackgroundThrottle = true } = {}) {
    const args = [
        `--remote-debugging-port=${port}`,
        '--remote-debugging-address=127.0.0.1'
    ];
    if (disableBackgroundThrottle) {
        args.push('--disable-renderer-backgrounding');
    }
    if (directory) {
        args.push(directory);
    }
    return args;
}

function readAntigravityDevToolsActivePort(options = {}) {
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    const existsSyncFn = options.existsSyncFn ?? fs.existsSync;
    const readFileSyncFn = options.readFileSyncFn ?? fs.readFileSync;
    const candidates = [];
    if (options.devToolsActivePortPath) {
        candidates.push(options.devToolsActivePortPath);
    } else if (platform === 'win32' && env.APPDATA) {
        candidates.push(path.join(env.APPDATA, 'Antigravity', 'DevToolsActivePort'));
    } else if (platform === 'darwin' && env.HOME) {
        candidates.push(path.join(env.HOME, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
    } else if (env.HOME) {
        candidates.push(path.join(env.HOME, '.config', 'Antigravity', 'DevToolsActivePort'));
    }
    for (const filePath of candidates) {
        try {
            if (!existsSyncFn(filePath)) continue;
            const raw = String(readFileSyncFn(filePath, 'utf8') || '');
            const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() || '';
            const port = Number.parseInt(firstLine, 10);
            if (Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== FORBIDDEN_CHROME_PORT) {
                return port;
            }
        } catch { /* ignore unreadable DevToolsActivePort */ }
    }
    return null;
}

async function inspectAntigravityBridgeStatus(options = {}) {
    const portCheck = validateCdpPort(options.port);
    let port = portCheck.port;
    const [primaryProbe, processRunning] = await Promise.all([
        probeAntigravityCdpPort(port, options),
        isAntigravityProcessRunning(options)
    ]);
    let probe = primaryProbe;
    if (portCheck.ok && !probe.ready && !probe.nonElectronHost && options.useDevToolsActivePort !== false) {
        const activePort = readAntigravityDevToolsActivePort(options);
        if (activePort && activePort !== port) {
            const altProbe = await probeAntigravityCdpPort(activePort, options);
            if (altProbe.ready) {
                port = activePort;
                probe = altProbe;
            }
        }
    }

    let state = 'not_running';
    let message = 'Antigravity Desktop 未以直连模式运行，当前自动使用后台 agy CLI 模式。';
    if (!portCheck.ok) {
        state = 'invalid_port';
        message = portCheck.reason;
    } else if (probe.ready) {
        state = 'cdp_ready';
        message = `直连调试端口 127.0.0.1:${port} 已就绪（${probe.browser} · ${probe.pageCount} 个窗口）`;
    } else if (probe.nonElectronHost) {
        state = 'port_conflict_chrome';
        message = probe.reason;
    } else if (processRunning) {
        state = 'single_instance_locked';
        message = '检测到 Antigravity 已在运行但未开启调试端口；如需直连请先彻底退出托盘图标后再点下方按钮（当前已自动使用后台 CLI 模式）。';
    }

    return {
        port,
        ready: probe.ready,
        state,
        processRunning,
        nonElectronHost: probe.nonElectronHost,
        browser: probe.browser || null,
        pageCount: probe.pageCount,
        latencyMs: probe.latencyMs,
        message
    };
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Launch Antigravity Desktop with strict loopback CDP flags (`--remote-debugging-port=<port>`
 * `--remote-debugging-address=127.0.0.1` + optional `--disable-renderer-backgrounding`),
 * respecting Windows single-instance lock protection (never kills existing process!) and
 * polling `/json/version` for up to 2 seconds to confirm the port is live.
 */
async function launchAntigravityWithBridge({
    directory = '',
    port = DEFAULT_AGY_CDP_PORT,
    disableBackgroundThrottle = true,
    controller = null,
    spawnFn,
    execFileFn = execFile,
    fetchImpl = fetch,
    existsSyncFn = fs.existsSync,
    sleepFn = defaultSleep,
    pollTimeoutMs = DEFAULT_LAUNCH_POLL_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_LAUNCH_POLL_INTERVAL_MS
} = {}) {
    const portCheck = validateCdpPort(port);
    if (!portCheck.ok) {
        return {
            ok: false,
            status: 'invalid_port',
            port: portCheck.port,
            ready: false,
            message: portCheck.reason
        };
    }
    const validPort = portCheck.port;

    // 1. Check whether port is already listening (Electron ready vs Chrome conflict)
    const preProbe = await probeAntigravityCdpPort(validPort, { fetchImpl });
    if (preProbe.nonElectronHost) {
        return {
            ok: false,
            status: 'port_conflict_chrome',
            port: validPort,
            ready: false,
            message: preProbe.reason
        };
    }
    if (preProbe.ready) {
        if (directory && typeof spawnFn === 'function') {
            const candidates = resolveAntigravityExecutable(controller, process.env, existsSyncFn);
            for (const cmd of candidates) {
                try {
                    await spawnFn(cmd, [directory], directory, { windowsHide: true });
                    break;
                } catch { /* try next candidate */ }
            }
        }
        return {
            ok: true,
            status: 'already_ready',
            port: validPort,
            ready: true,
            browser: preProbe.browser,
            pageCount: preProbe.pageCount,
            message: `Antigravity 直连端口 127.0.0.1:${validPort} 已就绪${directory ? '，已打开所选目录' : ''}。`
        };
    }

    // 2. RL-6: Single-instance lock check (never taskkill!)
    const processRunning = await isAntigravityProcessRunning({ execFileFn });
    if (processRunning) {
        return {
            ok: false,
            status: 'single_instance_locked',
            port: validPort,
            ready: false,
            processRunning: true,
            message: '检测到 Antigravity 已在运行，直接启动会因 Windows 单实例锁忽略调试参数，请先彻底退出托盘图标后再点此启动（当前已自动使用后台 CLI 模式）'
        };
    }

    // 3. Launch detached with loopback CDP flags
    if (typeof spawnFn !== 'function') {
        throw new Error('缺少 spawnFn，无法启动 Antigravity');
    }
    const args = buildAntigravityBridgeArgs({
        directory,
        port: validPort,
        disableBackgroundThrottle: Boolean(disableBackgroundThrottle)
    });
    const candidates = resolveAntigravityExecutable(controller, process.env, existsSyncFn);
    let launchedCmd = null;
    let lastError = null;
    for (const cmd of candidates) {
        try {
            await spawnFn(cmd, args, directory || process.cwd(), { windowsHide: true });
            launchedCmd = cmd;
            break;
        } catch (error) {
            lastError = error;
        }
    }
    if (!launchedCmd) {
        return {
            ok: false,
            status: 'launch_failed',
            port: validPort,
            ready: false,
            message: `未能启动 Antigravity：${lastError?.message || '未找到可执行程序'}`
        };
    }

    // 4. Poll /json/version for up to 2s to verify the loopback Electron port came up
    const deadline = Date.now() + pollTimeoutMs;
    let latestProbe = null;
    while (Date.now() <= deadline) {
        latestProbe = await probeAntigravityCdpPort(validPort, { fetchImpl });
        if (latestProbe.ready) {
            return {
                ok: true,
                status: 'launched_ready',
                port: validPort,
                ready: true,
                command: launchedCmd,
                args,
                browser: latestProbe.browser,
                pageCount: latestProbe.pageCount,
                message: `Antigravity 已以直连模式启动并验活（127.0.0.1:${validPort} · ${latestProbe.browser}）。`
            };
        }
        if (latestProbe.nonElectronHost) {
            return {
                ok: false,
                status: 'port_conflict_chrome',
                port: validPort,
                ready: false,
                command: launchedCmd,
                args,
                message: latestProbe.reason
            };
        }
        if (Date.now() + pollIntervalMs > deadline) break;
        await sleepFn(pollIntervalMs);
    }

    return {
        ok: true,
        status: 'launched_pending',
        port: validPort,
        ready: false,
        command: launchedCmd,
        args,
        message: `已向 Antigravity 发送直连启动指令（端口 ${validPort}），窗口初始化较慢时请稍等几秒后点「检测端口」刷新状态。`
    };
}

function requestAntigravityClose({ force = false, platform = process.platform, execFileFn = execFile } = {}) {
    return new Promise(resolve => {
        if (platform === 'win32') {
            const args = force
                ? ['/F', '/T', '/IM', 'Antigravity.exe']
                : ['/IM', 'Antigravity.exe'];
            execFileFn(
                'taskkill.exe',
                args,
                { encoding: 'utf8', timeout: 4000, windowsHide: true },
                (error, stdout, stderr) => {
                    resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
                }
            );
            return;
        }
        execFileFn(
            'pkill',
            [force ? '-KILL' : '-TERM', '-f', 'Antigravity'],
            { encoding: 'utf8', timeout: 4000 },
            (error, stdout, stderr) => {
                resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
            }
        );
    });
}

async function waitForAntigravityExit({
    timeoutMs,
    pollIntervalMs = DEFAULT_LAUNCH_POLL_INTERVAL_MS,
    platform = process.platform,
    execFileFn = execFile,
    sleepFn = defaultSleep
}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
        const running = await isAntigravityProcessRunning({ platform, execFileFn });
        if (!running) return true;
        if (Date.now() + pollIntervalMs > deadline) break;
        await sleepFn(pollIntervalMs);
    }
    return !(await isAntigravityProcessRunning({ platform, execFileFn }));
}

/**
 * RL-4 / FR-1.3: Guarded remote/manual Antigravity 9333 bridge relaunch.
 * - Requires explicit user confirmation (`confirmed === true`).
 * - Respects desktop `allowRemoteAgyBridgeRelaunch` toggle (`allowRemote`).
 * - Strictly forbids port 9222.
 * - Blocks relaunch when an AGY desktop turn is actively generating unless `allowInterruptActive`.
 * - Always attempts graceful close (`taskkill /IM Antigravity.exe` without `/F`) first for up to 6s.
 * - Only runs forced `/F /T` cleanup when the user explicitly confirms `forceHungTray === true`.
 */
async function relaunchAntigravityWithBridge({
    port = DEFAULT_AGY_CDP_PORT,
    forceHungTray = false,
    confirmed = false,
    allowRemote = true,
    hasActiveAgyTurn = false,
    allowInterruptActive = false,
    disableBackgroundThrottle = true,
    directory = '',
    controller = null,
    spawnFn,
    execFileFn = execFile,
    fetchImpl = fetch,
    existsSyncFn = fs.existsSync,
    sleepFn = defaultSleep,
    gracefulTimeoutMs = DEFAULT_RELAUNCH_GRACEFUL_TIMEOUT_MS,
    forceTimeoutMs = DEFAULT_RELAUNCH_FORCE_TIMEOUT_MS,
    pollTimeoutMs = DEFAULT_RELAUNCH_POLL_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_LAUNCH_POLL_INTERVAL_MS,
    platform = process.platform
} = {}) {
    if (confirmed !== true) {
        return {
            ok: false,
            httpStatus: 400,
            code: 'confirmation_required',
            ready: false,
            message: '重挂 Antigravity 调试端口需要显式二次确认（confirmed: true）。'
        };
    }
    if (allowRemote === false) {
        return {
            ok: false,
            httpStatus: 403,
            code: 'remote_relaunch_disabled',
            ready: false,
            message: '电脑端已关闭「允许远程重挂调试端口」开关，请在桌面端设置中开启后再试。'
        };
    }

    const portCheck = validateCdpPort(port);
    if (!portCheck.ok) {
        return {
            ok: false,
            httpStatus: 400,
            code: 'invalid_port',
            port: portCheck.port,
            ready: false,
            message: portCheck.reason
        };
    }
    const validPort = portCheck.port;

    if (hasActiveAgyTurn && !allowInterruptActive) {
        return {
            ok: false,
            httpStatus: 409,
            code: 'agy_turn_active',
            port: validPort,
            ready: false,
            message: '检测到电脑端有 Antigravity 桌面会话正在生成中，已阻止重启以免打断输出。'
        };
    }

    const preProbe = await probeAntigravityCdpPort(validPort, { fetchImpl });
    if (preProbe.nonElectronHost) {
        return {
            ok: false,
            httpStatus: 409,
            code: 'port_conflict_chrome',
            port: validPort,
            ready: false,
            message: preProbe.reason
        };
    }
    if (preProbe.ready) {
        return {
            ok: true,
            httpStatus: 200,
            code: 'already_ready',
            status: 'already_ready',
            port: validPort,
            ready: true,
            browser: preProbe.browser,
            pageCount: preProbe.pageCount,
            message: `Antigravity 直连端口 127.0.0.1:${validPort} 已在线，无需重启。`
        };
    }

    let forcedCleanupUsed = false;
    const running = await isAntigravityProcessRunning({ platform, execFileFn });
    if (running) {
        // Step 1: Always attempt graceful close (WM_CLOSE, NO /F) first
        await requestAntigravityClose({ force: false, platform, execFileFn });
        const exitedGracefully = await waitForAntigravityExit({
            timeoutMs: gracefulTimeoutMs,
            pollIntervalMs,
            platform,
            execFileFn,
            sleepFn
        });
        if (!exitedGracefully) {
            if (forceHungTray !== true) {
                return {
                    ok: false,
                    httpStatus: 409,
                    code: 'graceful_exit_timeout',
                    requiresForceConfirm: true,
                    port: validPort,
                    ready: false,
                    processRunning: true,
                    message: '温和关闭 Antigravity 超时（可能存在卡死托盘残留进程）。如确认无未保存工作，请再次确认以强制清理残留并重启。'
                };
            }
            forcedCleanupUsed = true;
            await requestAntigravityClose({ force: true, platform, execFileFn });
            const exitedForced = await waitForAntigravityExit({
                timeoutMs: forceTimeoutMs,
                pollIntervalMs,
                platform,
                execFileFn,
                sleepFn
            });
            if (!exitedForced) {
                return {
                    ok: false,
                    httpStatus: 500,
                    code: 'force_exit_failed',
                    port: validPort,
                    ready: false,
                    processRunning: true,
                    message: '强制清理 Antigravity 残留进程后仍检测到进程存活，请在电脑任务管理器手动结束。'
                };
            }
        }
    }

    const launchRes = await launchAntigravityWithBridge({
        directory,
        port: validPort,
        disableBackgroundThrottle,
        controller,
        spawnFn,
        execFileFn,
        fetchImpl,
        existsSyncFn,
        sleepFn,
        pollTimeoutMs,
        pollIntervalMs
    });
    return {
        ...launchRes,
        httpStatus: launchRes.ok ? 200 : (launchRes.status === 'port_conflict_chrome' || launchRes.status === 'single_instance_locked' ? 409 : 500),
        code: launchRes.status,
        forcedCleanupUsed
    };
}

module.exports = {
    DEFAULT_AGY_CDP_PORT,
    FORBIDDEN_CHROME_PORT,
    DEFAULT_RELAUNCH_GRACEFUL_TIMEOUT_MS,
    DEFAULT_RELAUNCH_POLL_TIMEOUT_MS,
    validateCdpPort,
    isElectronVersionInfo,
    readAntigravityDevToolsActivePort,
    probeAntigravityCdpPort,
    isAntigravityProcessRunning,
    resolveAntigravityExecutable,
    buildAntigravityBridgeArgs,
    inspectAntigravityBridgeStatus,
    launchAntigravityWithBridge,
    relaunchAntigravityWithBridge
};
