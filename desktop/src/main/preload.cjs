const { contextBridge, ipcRenderer } = require('electron');
const call = name => (...args) => ipcRenderer.invoke(name, ...args);

const ALLOWED_CHANNELS = [
    'state',
    'agents',
    'readiness',
    'diagnostics',
    'probe-endpoint',
    'probe-channels',
    'activity-review',
    'active-sessions',
    'workspaces',
    'reconcile-workspaces',
    'set-workspace-visibility',
    'add-manual-workspace',
    'sync-local-sessions',
    'set-theme',
    'open-folder',
    'open-in-tool',
    'ota-info',
    'restart-runner',
    'copy-text',
    'save-handoff',
    'apply',
    'save',
    'choose-program',
    'start',
    'stop',
    'pairing',
    'access-devices',
    'rename-device',
    'revoke-device',
    'revoke-devices',
    'logs-query',
    'export-diagnostics',
    'rotate',
    'open-data',
    'docs',
    'get-agent-defaults',
    'save-agent-defaults',
    'get-capabilities-catalog',
    'get-storage-status',
    'purge-legacy-messages',
    'get-custom-acp-agents',
    'save-custom-acp-agent',
    'delete-custom-acp-agent',
    'dsh-bridge-status',
    'dsh-bridge-install',
    'dsh-bridge-uninstall',
    'dsh-bridge-restore',
    'codex-daemon-status',
    'agy-bridge-status',
    'launch-antigravity-bridge',
    'relaunch-antigravity-bridge',
    'hot-swap-backend'
];

const bridge = Object.fromEntries(ALLOWED_CHANNELS.map(name => [name, call(name)]));
bridge.onLogBatch = listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, batch) => {
        if (Array.isArray(batch)) listener(batch);
    };
    ipcRenderer.on('log-batch', wrapped);
    return () => ipcRenderer.removeListener('log-batch', wrapped);
};
bridge.onNavigatePage = listener => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, page) => {
        if (typeof page === 'string') listener(page);
    };
    ipcRenderer.on('navigate-page', wrapped);
    return () => ipcRenderer.removeListener('navigate-page', wrapped);
};

contextBridge.exposeInMainWorld('workbench', Object.freeze(bridge));
