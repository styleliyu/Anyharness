const { expect, test } = require('bun:test');
const { EventEmitter } = require('node:events');
const { TrayManager } = require('./tray.cjs');

const remote = 'https://desktop.example.invalid';
const local = 'http://192.0.2.10:61234';
const sensitive = /example\.invalid|192\.0\.2|61234|47008|private-|EACCES|token=|Runner/;

async function fixture() {
    const clipboard = [];
    const notifications = [];
    const actions = [];
    class Tray extends EventEmitter {
        setToolTip(text) { this.tooltip = text; }
        setContextMenu(menu) { this.menu = menu; }
    }
    class Notification extends EventEmitter {
        constructor(options) {
            super();
            this.options = options;
        }
        show() { notifications.push(this); }
    }
    const electron = {
        Tray, Notification, Menu: { buildFromTemplate: items => items },
        clipboard: { writeText: text => clipboard.push(text) }
    };
    const controller = {
        config: { workspaceRoots: ['D:/private-project'] },
        phase: 'running', startedAt: 100, port: 61234, origin: 'http://127.0.0.1:61234',
        publicUrl: remote + '/', lanUrl: local,
        ingress: { getLanUrl: () => controller.lanUrl, getPublicUrl: () => controller.relayUrl },
        hostSupervisor: { pid: 47008, isAlive: () => true }
    };
    const manager = new TrayManager({
        app: { getFileIcon: async () => ({}), quit: () => actions.push('quit') },
        controller, electron,
        reveal: () => actions.push('reveal'),
        showPairing: () => actions.push('pair')
    });
    await manager.init();
    const menu = label => manager.tray.menu.find(entry => entry.label === label);
    const copy = () => menu('复制连接地址');
    const text = () => [manager.tray.tooltip, ...manager.tray.menu.map(entry => entry.label),
        ...notifications.flatMap(({ options }) => [options.title, options.body])].join('\n');
    return { manager, controller, electron, menu, copy, clipboard, notifications, actions, text };
}

test('tray only copies the selected origin on explicit request and never displays it in the menu or notification', async () => {
    const { manager, controller, copy, clipboard, notifications, actions, text } = await fixture();
    expect(clipboard).toEqual([]);
    expect(copy().enabled).toBe(true);
    expect(text()).not.toMatch(sensitive);
    const original = copy();
    manager.updateCounts({ sessions: 4, running: 1 });
    original.click();
    expect(clipboard).toEqual([remote]);
    expect(notifications[0].options.body).toContain('远程地址');
    notifications[0].emit('click');
    expect(actions).toEqual(['reveal']);
    controller.publicUrl = '';
    manager.tray.emit('right-click');
    expect(clipboard).toEqual([remote]);
    copy().click();
    expect(clipboard).toEqual([remote, local]);
    expect(notifications[1].options.body).toContain('局域网地址');
    expect(text()).not.toMatch(sensitive);
});

test('old menu clicks cannot write a stale address or silently switch to another route', async () => {
    for (const change of [
        c => { c.phase = 'stopping'; },
        c => { c.publicUrl = 'https://second.example.invalid'; },
        c => { c.lanUrl = 'http://192.0.2.45:61234'; },
        c => { c.port++; },
        c => { c.startedAt++; },
        c => { c.hostSupervisor.pid++; },
        c => { c.hostSupervisor.isAlive = () => false; }
    ]) {
        const { controller, copy, clipboard, notifications, text } = await fixture();
        const previous = copy();
        change(controller);
        previous.click();
        expect(clipboard).toEqual([]);
        expect(notifications[0].options.body).toContain('未复制');
        expect(text()).not.toMatch(sensitive);
    }
});

test('a stopped service disables copying and a recycled address requires a new menu selection', async () => {
    const { controller, manager, copy, clipboard } = await fixture();
    const previous = copy();
    controller.phase = 'stopped';
    manager.refresh();
    expect(copy().enabled).toBe(false);
    controller.phase = 'running';
    manager.refresh();
    previous.click();
    expect(clipboard).toEqual([]);
    copy().click();
    expect(clipboard).toEqual([remote]);
});

test('tray rejects non-origin addresses, prefers a current secure remote route and falls back to valid LAN', async () => {
    const { manager, controller, copy, clipboard, text } = await fixture();
    controller.lanUrl = '';
    for (const bad of [
        local, 'https://private-user:private-pass@desktop.example.invalid',
        remote + '/api', remote + '?token=private-key', remote + '#private-key', 'file:///D:/private-project', 'invalid'
    ]) {
        controller.publicUrl = bad;
        manager.refresh();
        expect(copy().enabled).toBe(false);
        expect(text()).not.toMatch(sensitive);
    }
    controller.lanUrl = local;
    manager.refresh();
    copy().click();
    controller.publicUrl = '';
    controller.relayUrl = remote;
    manager.refresh();
    copy().click();
    expect(clipboard).toEqual([local, remote]);
});

test('approval, completion, startup and clipboard errors keep task and host material out of Windows notifications', async () => {
    const { manager, controller, menu, copy, clipboard, notifications, actions, text, electron } = await fixture();
    const item = { id: 'private-id', active: true, thinking: true, title: 'private-project EACCES ' + remote };
    manager.observeSessions([item]);
    expect(notifications).toHaveLength(0);
    manager.observeSessions([{ ...item, pendingCount: 2 }]);
    expect(notifications[0].options.body).toContain('2 项请求');
    menu('待处理请求：2 项（点击查看）').click();
    manager.observeSessions([{ ...item, thinking: false }]);
    expect(notifications[1].options.title).toContain('已结束');
    controller.error = item.title;
    manager.notifyStartFailure();
    expect(notifications[2].options.body).toContain('重试');
    electron.clipboard.writeText = () => { throw new Error(item.title); };
    copy().click();
    expect(clipboard).toEqual([]);
    expect(notifications[3].options.title).toContain('未能复制');
    expect(text()).not.toMatch(sensitive);
    notifications[0].emit('click');
    notifications[1].emit('click');
    menu('打开手机配对页').click();
    expect(actions).toEqual(['reveal', 'reveal', 'reveal', 'pair']);
});

test('turning off Windows alerts does not disable deliberate copy or opening the workbench', async () => {
    const { manager, controller, copy, clipboard, notifications, actions } = await fixture();
    controller.config.desktopNotifications = false;
    manager.notifyStartFailure();
    manager.observeSessions([]);
    manager.observeSessions([{ id: 'private-id', active: true, pendingCount: 1 }]);
    copy().click();
    manager.tray.emit('click');
    manager.tray.emit('double-click');
    expect(clipboard).toEqual([remote]);
    expect(notifications).toHaveLength(0);
    expect(actions).toEqual(['reveal', 'reveal']);
});

test('the first close hint respects Windows alerts and is only marked shown after the balloon succeeds', async () => {
    const { manager, controller } = await fixture();
    const balloons = [];
    expect(manager.showCloseHint()).toBe(false);
    manager.tray.displayBalloon = () => { throw new Error('unsupported'); };
    expect(manager.showCloseHint()).toBe(false);
    manager.tray.displayBalloon = options => balloons.push(options);
    controller.config.desktopNotifications = false;
    expect(manager.showCloseHint()).toBe(false);
    expect(balloons).toEqual([]);
    controller.config.desktopNotifications = true;
    expect(manager.showCloseHint()).toBe(true);
    controller.config.trayHintShown = true;
    expect(manager.showCloseHint()).toBe(false);
    expect(balloons).toHaveLength(1);
    expect(balloons[0].content).toContain('双击托盘图标');
    expect(balloons[0].content).toContain('退出');
    expect(balloons[0].content).not.toContain('Agent');
});

test('manual startup failures keep the error visible in the tray even with Windows alerts turned off', async () => {
    for (const enabled of [true, false]) {
        const { manager, controller, menu, copy, notifications, text } = await fixture();
        controller.config.desktopNotifications = enabled;
        controller.phase = 'stopped';
        controller.start = async () => {
            controller.phase = 'error';
            controller.error = 'EACCES D:/private-project';
            throw new Error(controller.error);
        };
        manager.refresh();
        await menu('启动连接服务').click();
        expect(notifications).toHaveLength(enabled ? 1 : 0);
        if (enabled) expect(notifications[0].options.title).toContain('未启动');
        expect(manager.tray.tooltip).toContain('连接服务异常');
        expect(copy().enabled).toBe(false);
        expect(controller.error).toContain('EACCES');
        expect(text()).not.toMatch(sensitive);
    }
});
