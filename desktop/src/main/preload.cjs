const { contextBridge, ipcRenderer } = require('electron');
const call = name => (...args) => ipcRenderer.invoke(name, ...args);

const ALLOWED_CHANNELS = [
    'state',
    'agents',
    'readiness',
    'diagnostics',
    'probe-endpoint',
    'probe-channels',
    'active-sessions',
    'workspaces',
    'reconcile-workspaces',
    'set-workspace-visibility',
    'add-manual-workspace',
    'sync-local-sessions',
    'set-theme',
    'open-folder',
    'copy-text',
    'apply',
    'save',
    'choose-program',
    'start',
    'stop',
    'pairing',
    'access-devices',
    'revoke-device',
    'revoke-devices',
    'rotate',
    'open-data',
    'docs'
];

contextBridge.exposeInMainWorld('workbench', Object.freeze(Object.fromEntries(
    ALLOWED_CHANNELS.map(name => [name, call(name)])
)));
