const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const project = fs.realpathSync(path.resolve(__dirname, '../..'));

function cacheRoots(explicit, temp = os.tmpdir(), repo = project, systemDrive = process.env.SystemDrive) {
    const local = path.join(temp, 'anyharness-electron');
    const roots = [local];
    if (process.platform === 'win32') {
        const drive = path.parse(repo).root;
        const tempDrive = path.parse(temp).root.toLowerCase();
        if (/^[a-z]:\\$/i.test(drive)) {
            const tools = path.join(drive, 'Tools', 'AnyHarnessBuildCache');
            // Respect a relocated TEMP, including an isolated delivery directory.
            const system = path.parse(process.env.SystemRoot || 'C:\\Windows').root;
            if (drive.toLowerCase() !== tempDrive && tempDrive === (systemDrive ? systemDrive + '\\' : system).toLowerCase()) {
                roots.unshift(tools);
            } else {
                roots.push(tools);
            }
        }
    }
    if (explicit) roots.unshift(explicit);
    return [...new Set(roots)];
}

// Both Chromium and NSIS execute files that must stay outside a Low-integrity checkout.
function externalPath(dir) {
    if (!path.isAbsolute(dir)) throw new Error('Build storage must use an absolute path');
    let ancestor = path.resolve(dir);
    while (!fs.existsSync(ancestor)) {
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw new Error('Build storage drive is unavailable');
        ancestor = parent;
    }
    const resolved = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, dir));
    const relative = path.relative(project, resolved);
    if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
        throw new Error('Build storage must be outside the project');
    }
    return resolved;
}

function useCache(roots, prepare) {
    let lastError;
    for (const dir of roots) {
        try {
            const cache = externalPath(dir);
            fs.mkdirSync(cache, { recursive: true });
            return prepare(cache);
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error('No usable build cache directory');
}

function removeStage(stage) {
    if (fs.lstatSync(stage).isSymbolicLink() ||
        path.dirname(fs.realpathSync(stage)) !== fs.realpathSync(path.dirname(stage))) {
        throw new Error('Temporary build directory changed during staging');
    }
    fs.rmSync(stage, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}

module.exports = { cacheRoots, externalPath, useCache, removeStage };
