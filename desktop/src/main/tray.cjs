const fs = require('node:fs');
const path = require('node:path');

const GIT_BRANCH_TTL_MS = 15_000;
const TOAST_THROTTLE_MS = 30_000;

function connectionOrigin(value, local) {
    if (typeof value !== 'string' || !value || value.length > 2048) return '';
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return '';
        return url.href === url.origin + '/' ? url.origin : '';
    } catch {
        return '';
    }
}

function trayConnection(controller) {
    if (controller.phase !== 'running' || controller.hostSupervisor?.isAlive?.() === false) return null;
    const publicUrl = controller.publicUrl || controller.ingress?.getPublicUrl?.(controller.config);
    const remote = connectionOrigin(publicUrl, false);
    const lan = connectionOrigin(controller.ingress?.getLanUrl?.(), true);
    if (!remote && !lan) return null;
    return {
        key: JSON.stringify([controller.startedAt, controller.hostSupervisor?.pid, controller.origin, controller.port, remote, lan]),
        address: remote || lan,
        remote: Boolean(remote)
    };
}

class TrayManager {
    constructor({ app, controller, reveal, showPairing, electron = require('electron') }) {
        this.app = app;
        this.electron = electron;
        this.controller = controller;
        this.reveal = reveal;
        this.showPairing = showPairing || reveal;
        this.tray = null;
        this.counts = { workspaces: 0, sessions: 0, running: 0, pendingApprovals: 0 };
        this.lastSignature = '';
        this.connection = null;
        this.gitBranchCache = new Map();
        this.prevSessionSnapshot = new Map();
        this.seededSessions = false;
        this.sentToastKeys = new Map();
    }

    async init() {
        this.tray = new this.electron.Tray(await this.app.getFileIcon(process.execPath));
        this.refresh();
        // Single-click and double-click both reveal the workbench on Windows (FR-2)
        this.tray.on('click', this.reveal);
        this.tray.on('double-click', this.reveal);
        this.tray.on('right-click', () => this.refresh());
    }

    clearGitBranchCache() {
        this.gitBranchCache.clear();
    }

    readGitBranchFast(directory) {
        const key = process.platform === 'win32' ? directory.toLowerCase() : directory;
        const cached = this.gitBranchCache.get(key);
        if (cached && Date.now() - cached.ts < GIT_BRANCH_TTL_MS) return cached.branch;
        let branch = '';
        try {
            let headPath = path.join(directory, '.git', 'HEAD');
            const gitPath = path.join(directory, '.git');
            if (fs.existsSync(gitPath)) {
                const st = fs.statSync(gitPath);
                if (st.isFile()) {
                    const pointer = fs.readFileSync(gitPath, 'utf8').trim();
                    const match = pointer.match(/^gitdir:\s*(.+)$/i);
                    if (match) {
                        const resolved = path.isAbsolute(match[1]) ? match[1] : path.resolve(directory, match[1]);
                        headPath = path.join(resolved, 'HEAD');
                    } else {
                        headPath = '';
                    }
                }
                if (headPath && fs.existsSync(headPath)) {
                    const head = fs.readFileSync(headPath, 'utf8').trim();
                    const refMatch = head.match(/^ref:\s+refs\/heads\/(.+)$/);
                    branch = refMatch ? refMatch[1].trim() : head.slice(0, 7);
                }
            }
        } catch {
            branch = '';
        }
        this.gitBranchCache.set(key, { ts: Date.now(), branch });
        return branch;
    }

    sendToast(key, title, body) {
        if (this.controller?.config?.desktopNotifications === false) return false;
        const { Notification } = this.electron;
        if (typeof Notification?.isSupported === 'function' && !Notification.isSupported()) return false;
        const now = Date.now();
        const prev = this.sentToastKeys.get(key);
        if (prev && now - prev < TOAST_THROTTLE_MS) return false;
        this.sentToastKeys.set(key, now);
        if (this.sentToastKeys.size > 128) {
            const oldestKey = this.sentToastKeys.keys().next().value;
            this.sentToastKeys.delete(oldestKey);
        }
        try {
            const toast = new Notification({ title, body, silent: false });
            toast.on('click', () => this.reveal());
            toast.show();
            return true;
        } catch {
            return false;
        }
    }

    notifyStartFailure() {
        this.sendToast('hub:start-error', 'AnyHarness · 连接服务未启动', '点击打开 AnyHarness 重试，或在设置中查看诊断信息。');
    }

    showCloseHint() {
        const { desktopNotifications, trayHintShown } = this.controller.config;
        if (desktopNotifications === false || trayHintShown || !this.tray?.displayBalloon) return false;
        try {
            this.tray.displayBalloon({
                title: 'AnyHarness 已缩至系统托盘',
                content: '双击托盘图标可重新打开主窗口。需要退出时，请右击图标并选择退出。'
            });
            return true;
        } catch {
            return false;
        }
    }

    copyConnection(expected) {
        if (!expected) return;
        const current = trayConnection(this.controller);
        // A native menu can remain open across a host restart or a network change.
        if (expected !== this.connection || current?.key !== expected.key) {
            this.refresh();
            this.sendToast('copy:changed', 'AnyHarness · 连接已变化', '未复制地址。请重新打开托盘菜单，或在「连接与设备」中核对。');
            return;
        }
        try {
            this.electron.clipboard.writeText(current.address);
            this.sendToast(current.remote ? 'copy:remote' : 'copy:lan', '已复制连接地址', current.remote
                ? '请在手机上粘贴远程地址。' : '请在同一网络的手机上粘贴局域网地址。');
        } catch {
            this.sendToast('copy:failed', 'AnyHarness · 未能复制地址', '请在「连接与设备」中展开「查看连接地址」后手动复制。');
        }
    }

    observeSessions(items = []) {
        const list = Array.isArray(items) ? items : [];
        const running = list.filter(s => s.active && s.thinking && !s.pendingCount).length;
        const pendingApprovals = list.reduce((sum, s) => sum + (s.active ? Number(s.pendingCount || 0) : 0), 0);
        this.counts.sessions = list.length;
        this.counts.running = running;
        this.counts.pendingApprovals = pendingApprovals;

        if (!this.seededSessions) {
            this.seededSessions = true;
            for (const item of list) {
                this.prevSessionSnapshot.set(item.id, {
                    thinking: Boolean(item.thinking),
                    pendingCount: Number(item.pendingCount || 0)
                });
            }
            this.refresh();
            return;
        }

        const nextMap = new Map();
        for (const item of list) {
            const prev = this.prevSessionSnapshot.get(item.id);
            const curPending = Number(item.pendingCount || 0);
            const curThinking = Boolean(item.thinking);
            if (item.active && curPending > (prev?.pendingCount || 0)) {
                this.sendToast(
                    `approval:${item.id}:${curPending}`,
                    'AnyHarness · 新的待处理请求',
                    `有 ${curPending} 项请求需要回应。点击打开 AnyHarness 核对。`
                );
            } else if (item.active && prev?.thinking && !curThinking && curPending === 0) {
                this.sendToast(
                    `done:${item.id}:${item.updatedAt || ''}`,
                    'AnyHarness · 本轮执行已结束',
                    '点击打开 AnyHarness 查看结果。'
                );
            }
            nextMap.set(item.id, { thinking: curThinking, pendingCount: curPending });
        }
        this.prevSessionSnapshot = nextMap;
        this.refresh();
    }

    updateCounts({ workspaces, sessions, running, pendingApprovals }) {
        if (typeof workspaces === 'number') this.counts.workspaces = workspaces;
        if (typeof sessions === 'number') this.counts.sessions = sessions;
        if (typeof running === 'number') this.counts.running = running;
        if (typeof pendingApprovals === 'number') this.counts.pendingApprovals = pendingApprovals;
        this.refresh();
    }

    refresh() {
        if (!this.tray || !this.controller) return;
        const running = this.controller.phase === 'running';
        const pendingSuffix = this.counts.pendingApprovals > 0
            ? ` · ${this.counts.pendingApprovals} 待处理`
            : this.counts.running > 0
                ? ` · ${this.counts.running} 运行中`
                : '';
        const statusLabel = running
            ? `● 运行中 · ${this.controller.config.workspaceRoots.length} 个目录 · ${this.counts.sessions} 个窗口${pendingSuffix}`
            : this.controller.phase === 'starting'
                ? '◐ 正在启动连接服务…'
                : this.controller.phase === 'error'
                    ? '○ 连接服务异常，请打开主界面重试'
                    : '○ 连接服务已停止';
        const preventSleep = this.controller.config.preventSleep !== false;
        const powerBlocking = Boolean(this.controller.powerGuard?.isBlocking?.());
        const next = trayConnection(this.controller);
        const signature = `${preventSleep}|${powerBlocking}|${statusLabel}`;
        const changed = next?.key !== this.connection?.key;
        if (signature === this.lastSignature && !changed) return;
        if (changed) this.connection = next;
        const connection = this.connection;
        this.lastSignature = signature;
        this.tray.setToolTip(`AnyHarness · ${statusLabel}`);
        this.tray.setContextMenu(this.electron.Menu.buildFromTemplate([
            { label: statusLabel, enabled: false },
            ...(running && this.counts.pendingApprovals > 0
                ? [{ label: `待处理请求：${this.counts.pendingApprovals} 项（点击查看）`, click: this.reveal }]
                : []),
            { type: 'separator' },
            { label: '打开 AnyHarness 主界面', click: this.reveal },
            { label: '打开手机配对页', click: this.showPairing },
            {
                label: '复制连接地址',
                enabled: Boolean(connection),
                click: () => this.copyConnection(connection)
            },
            { type: 'separator' },
            {
                label: '重新加载工作目录和工具设置',
                enabled: running,
                click: () => {
                    void Promise.resolve(this.controller.reloadRunner(this.controller.config))
                        .catch(() => {})
                        .finally(() => this.refresh());
                }
            },
            running
                ? { label: '停止连接服务', click: () => { void this.controller.stop().finally(() => this.refresh()); } }
                : {
                    label: '启动连接服务',
                    click: async () => {
                        try { await this.controller.start(); }
                        catch { this.notifyStartFailure(); }
                        finally { this.refresh(); }
                    }
                },
            {
                label: powerBlocking ? '活跃任务防休眠（已生效）' : '活跃任务自动防休眠',
                type: 'checkbox',
                checked: preventSleep,
                click: () => {
                    const next = { ...this.controller.config, preventSleep: !preventSleep };
                    void Promise.resolve(this.controller.apply(next)).catch(() => {}).finally(() => this.refresh());
                }
            },
            { type: 'separator' },
            { label: '退出 AnyHarness 并停止连接服务', click: () => this.app.quit() }
        ]));
    }
}

module.exports = { TrayManager };
