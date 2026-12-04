const fs = require('node:fs');
const path = require('node:path');
const { Tray, Menu } = require('electron');

const GIT_BRANCH_TTL_MS = 15_000;

class TrayManager {
    constructor({ app, controller, reveal }) {
        this.app = app;
        this.controller = controller;
        this.reveal = reveal;
        this.tray = null;
        this.counts = { workspaces: 0, sessions: 0 };
        this.lastSignature = '';
        this.gitBranchCache = new Map();
    }

    async init() {
        this.tray = new Tray(await this.app.getFileIcon(process.execPath));
        this.refresh();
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

    updateCounts({ workspaces, sessions }) {
        if (typeof workspaces === 'number') this.counts.workspaces = workspaces;
        if (typeof sessions === 'number') this.counts.sessions = sessions;
        this.refresh();
    }

    refresh() {
        if (!this.tray || !this.controller) return;
        const running = this.controller.phase === 'running';
        const portText = this.controller.port ? `:${this.controller.port}` : '';
        const statusLabel = running
            ? `● 运行中 (${portText}) · ${this.controller.config.workspaceRoots.length} 目录 / ${this.counts.sessions} 窗口`
            : this.controller.phase === 'starting'
                ? '◐ 正在启动连接服务…'
                : '○ 连接服务已停止';
        const preventSleep = this.controller.config.preventSleep !== false;
        const powerBlocking = Boolean(this.controller.powerGuard?.isBlocking?.());
        const signature = `${running ? '1' : '0'}|${preventSleep ? '1' : '0'}|${powerBlocking ? '1' : '0'}|${statusLabel}`;
        if (signature === this.lastSignature) return;
        this.lastSignature = signature;
        this.tray.setToolTip(`AnyHarness · ${statusLabel}`);
        this.tray.setContextMenu(Menu.buildFromTemplate([
            { label: statusLabel, enabled: false },
            { type: 'separator' },
            { label: '打开 AnyHarness 主界面', click: this.reveal },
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
