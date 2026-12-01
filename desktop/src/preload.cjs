const { contextBridge, ipcRenderer } = require('electron');
const call = name => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('workbench', Object.freeze(Object.fromEntries(
    ['state', 'agents', 'apply', 'library', 'projects', 'readiness', 'preview-projects', 'prepared-pi', 'model-services', 'model-import-preview', 'model-import-apply', 'model-import-discard', 'role-import-preview', 'role-import-apply', 'model-action', 'choose-pi-entry', 'open-auth-url', 'import-projects', 'patch-project', 'relink-project', 'choose-projects', 'scan-projects', 'choose-directory', 'choose-program', 'save', 'start', 'stop', 'pairing', 'access-devices', 'revoke-device', 'revoke-devices', 'update-url', 'rotate', 'open-data', 'docs', 'tasks'].map(name => [name, call(name)])
)));
