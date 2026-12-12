const fs = require('node:fs');
const path = require('node:path');
const { Tray, Menu, Notification, clipboard } = require('electron');

const GIT_BRANCH_TTL_MS = 15_000;
const TOAST_THROTTLE_MS = 30_000;

class TrayManager {
    constructor({ app, controller, reveal, showPairing }) {
        this.app = app;
        this.controller = controller;
        this.reveal = reveal;
        this.showPairing = showPairing || reveal;
        this.tray = null;
        this.counts = { workspaces: 0, sessions: 0, running: 0, pendingApprovals: 0 };
        this.lastSignature = '';
        this.gitBranchCache = new Map();
        this.prevSessionSnapshot = new Map();
        this.seededSessions = false;
        this.sentToastKeys = new Map();
    }

    async init() {
        this.tray = new Tray(await this.app.getFileIcon(process.execPath));
        this.refresh();
        // Single-click and double-click both reveal the workbench on Windows (FR-2)
        this.tray.on('click', this.reveal);
        this.tray.on('double-click', this.reveal);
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
                    `${item.title || 'Agent 会话'} 需要你回应（待处理 ${curPending} 项）`
                );
            } else if (item.active && prev?.thinking && !curThinking && curPending === 0) {
                this.sendToast(
                    `done:${item.id}:${item.updatedAt || ''}`,
                    'AnyHarness · 任务已完成',
                    `${item.title || 'Agent 会话'} 已完成当前回合`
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
        const portText = this.controller.port ? `:${this.controller.port}` : '';
        const pendingSuffix = this.counts.pendingApprovals > 0
            ? ` · ${this.counts.pendingApprovals} 待处理`
            : this.counts.running > 0
                ? ` · ${this.counts.running} 运行中`
                : '';
        const statusLabel = running
            ? `● 运行中 (${portText}) · ${this.controller.config.workspaceRoots.length} 目录 / ${this.counts.sessions} 窗口${pendingSuffix}`
            : this.controller.phase === 'starting'
                ? '◐ 正在启动连接服务…'
                : '○ 连接服务已停止';
        const preventSleep = this.controller.config.preventSleep !== false;
        const powerBlocking = Boolean(this.controller.powerGuard?.isBlocking?.());
        const connectUrl = this.controller.publicUrl || this.controller.ingress?.getLanUrl?.() || '';
        const signature = `${running ? '1' : '0'}|${preventSleep ? '1' : '0'}|${powerBlocking ? '1' : '0'}|${connectUrl}|${statusLabel}`;
        if (signature === this.lastSignature) return;
        this.lastSignature = signature;
        this.tray.setToolTip(`AnyHarness · ${statusLabel}`);
        this.tray.setContextMenu(Menu.buildFromTemplate([
            { label: statusLabel, enabled: false },
            ...(this.counts.pendingApprovals > 0
                ? [{ label: `待处理请求：${this.counts.pendingApprovals} 项（点击查看）`, click: this.reveal }]
                : []),
            { type: 'separator' },
            { label: '打开 AnyHarness 主界面', click: this.reveal },
            { label: '显示配对二维码', click: this.showPairing },
            {
                label: '复制连接地址',
                enabled: Boolean(connectUrl),
                click: () => {
                    if (connectUrl) {
                        clipboard.writeText(connectUrl);
                        this.sendToast(`copy:${connectUrl}`, '已复制连接地址', connectUrl);
                    }
                }
            },
            { type: 'separator' },
            {
                label: '重启 Runner（平滑重载目录）',
                enabled: running,
                click: () => {
                    void Promise.resolve(this.controller.reloadRunner(this.controller.config))
                        .catch(() => {})
                        .finally(() => this.refresh());
                }
            },
            running
                ? { label: '停止连接服务', click: () => { void this.controller.stop().finally(() => this.refresh()); } }
                : { label: '启动连接服务', click: () => { void this.controller.start().catch(() => {}).finally(() => this.refresh()); } },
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
            { label: '退出底座（Agent 进程保持独立运行）', click: () => this.app.quit() }
        ]));
    }
}

module.exports = { TrayManager };
