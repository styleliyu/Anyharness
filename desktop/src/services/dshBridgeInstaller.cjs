const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PLUGIN_ID = 'anyharness-dsh-bridge';
const MARKER_START = '# >>> anyharness-dsh-bridge (managed single-entry) >>>';
const MARKER_END = '# <<< anyharness-dsh-bridge <<<';

function getDefaultDshProfileDir(homeDir = os.homedir()) {
    return path.join(homeDir, '.dsh', 'profiles', 'desktop');
}

function getDefaultStateFile(homeDir = os.homedir()) {
    return path.join(homeDir, '.anyharness', 'dsh-bridge-state.json');
}

function getDefaultPluginSourceDir() {
    if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
        const packaged = path.join(process.resourcesPath, 'plugins', 'anyharness-dsh-plugin');
        if (fs.existsSync(packaged)) return packaged;
    }
    return path.resolve(__dirname, '..', '..', '..', 'cli', 'src', 'connectors', 'dsh', 'anyharness-dsh-plugin');
}

function readState(stateFile) {
    if (!fs.existsSync(stateFile)) return { userEnabled: false, backups: [] };
    try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        return {
            userEnabled: Boolean(parsed?.userEnabled),
            installedAt: parsed?.installedAt || null,
            backups: Array.isArray(parsed?.backups) ? parsed.backups : []
        };
    } catch {
        return { userEnabled: false, backups: [] };
    }
}

function writeState(stateFile, next) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, stateFile);
}

function escapeYamlString(value) {
    return JSON.stringify(String(value ?? ''));
}

function formatManagedPatchBlock(pluginDir, hostOrigin) {
    const lines = [
        MARKER_START,
        `- id: ${PLUGIN_ID}`,
        `  name: ${escapeYamlString(pluginDir)}`,
        '  config:',
        `    hostOrigin: ${escapeYamlString(hostOrigin || 'http://127.0.0.1:3006')}`,
        MARKER_END
    ];
    return lines.join('\n');
}

function countOccurrences(text, regex) {
    const matches = String(text || '').match(regex);
    return matches ? matches.length : 0;
}

/**
 * Scan both `package.json` and `cordis.patch.yml` strictly before any write
 * to enforce RL-5 / Pitfall #7 (zero `duplicate loader entry id`).
 */
function scanDshProfileEntries(profileDir) {
    const pkgPath = path.join(profileDir, 'package.json');
    const patchPath = path.join(profileDir, 'cordis.patch.yml');

    let inPackageDeps = false;
    let inPackageBundles = false;
    let packageJsonMalformed = false;
    if (fs.existsSync(pkgPath)) {
        try {
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            inPackageDeps = Boolean(pkg?.dependencies?.[PLUGIN_ID]);
            const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];
            inPackageBundles = bundles.some(item => String(item).trim() === PLUGIN_ID);
        } catch {
            packageJsonMalformed = true;
        }
    }

    let patchRaw = '';
    let patchIdCount = 0;
    let hasManagedBlock = false;
    if (fs.existsSync(patchPath)) {
        try {
            patchRaw = fs.readFileSync(patchPath, 'utf8');
            patchIdCount = countOccurrences(patchRaw, /^\s*-\s+id:\s*["']?anyharness-dsh-bridge["']?\s*$/gm);
            hasManagedBlock = patchRaw.includes(MARKER_START) && patchRaw.includes(MARKER_END);
        } catch { /* ignore */ }
    }

    const inPackageJson = inPackageDeps || inPackageBundles;
    const inCordisPatch = patchIdCount > 0;
    const hasDuplicateConflict = (inPackageJson && inCordisPatch) || patchIdCount > 1;

    return {
        profileExists: fs.existsSync(profileDir),
        pkgPath,
        patchPath,
        inPackageDeps,
        inPackageBundles,
        inPackageJson,
        packageJsonMalformed,
        inCordisPatch,
        patchIdCount,
        hasManagedBlock,
        hasDuplicateConflict
    };
}

function createTimestampedBackup(targetFile, now = Date.now()) {
    if (!fs.existsSync(targetFile)) return null;
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const backupPath = `${targetFile}.${stamp}.anyharness.bak`;
    fs.copyFileSync(targetFile, backupPath);
    return backupPath;
}

function stripManagedOrIdEntry(patchRaw) {
    let text = String(patchRaw || '');
    const blockRegex = new RegExp(
        `\\r?\\n?${MARKER_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MARKER_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n?`,
        'g'
    );
    text = text.replace(blockRegex, '\n');
    // Also strip unmanaged YAML list items matching `- id: anyharness-dsh-bridge` and their indented child lines.
    const lines = text.split(/\r?\n/);
    const kept = [];
    let skipping = false;
    let skipIndent = 0;
    for (const line of lines) {
        const idMatch = /^(\s*)-\s+id:\s*["']?anyharness-dsh-bridge["']?\s*$/.exec(line);
        if (idMatch) {
            skipping = true;
            skipIndent = idMatch[1].length;
            continue;
        }
        if (skipping) {
            if (line.trim() === '') continue;
            const indent = (/^(\s*)/.exec(line)?.[1] ?? '').length;
            if (indent > skipIndent && !/^\s*-\s+/.test(line)) {
                continue;
            }
            skipping = false;
        }
        kept.push(line);
    }
    const joined = kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
    return joined ? `${joined}\n` : '';
}

function inspectDshBridgeStatus(options = {}) {
    const profileDir = options.profileDir || getDefaultDshProfileDir(options.homeDir);
    const stateFile = options.stateFile || getDefaultStateFile(options.homeDir);
    const scan = scanDshProfileEntries(profileDir);
    const saved = readState(stateFile);
    const existingBackups = saved.backups.filter(b => b?.backupPath && fs.existsSync(b.backupPath));

    const installed = scan.inCordisPatch || scan.inPackageJson;
    const overwritten = Boolean(saved.userEnabled && !installed && scan.profileExists);

    let message = '未启用 DSH Desktop 插件直连（当前使用后台 ACP 模式）';
    if (!scan.profileExists) {
        message = '未检测到本机 ~/.dsh/profiles/desktop 目录';
    } else if (scan.hasDuplicateConflict) {
        message = '检测到重复注册 anyharness-dsh-bridge（package.json 与 cordis.patch.yml 冲突），请点击「紧急恢复备份」修复';
    } else if (overwritten) {
        message = '检测到 DSH 更新覆写了桌面配置，插件已被移除；可点击「一键重挂」恢复桌面直连';
    } else if (installed) {
        message = '已单入口挂载至 ~/.dsh/profiles/desktop/cordis.patch.yml（含 Fail-Safe 熔断保护）';
    }

    return {
        pluginId: PLUGIN_ID,
        profileDir,
        profileExists: scan.profileExists,
        installed,
        userEnabled: saved.userEnabled,
        overwritten,
        hasDuplicateConflict: scan.hasDuplicateConflict,
        inPackageJson: scan.inPackageJson,
        inCordisPatch: scan.inCordisPatch,
        hasBackup: existingBackups.length > 0,
        latestBackupPath: existingBackups.length ? existingBackups[existingBackups.length - 1].backupPath : null,
        message
    };
}

/**
 * Single-entry lossless installer for DSH Desktop Cordis plugin (RL-5 / Pitfall #7).
 */
function installDshBridge(options = {}) {
    const profileDir = options.profileDir || getDefaultDshProfileDir(options.homeDir);
    const stateFile = options.stateFile || getDefaultStateFile(options.homeDir);
    const pluginDir = options.pluginDir || getDefaultPluginSourceDir();
    const hostOrigin = options.hostOrigin || 'http://127.0.0.1:3006';
    const now = options.now ?? Date.now();

    const scan = scanDshProfileEntries(profileDir);
    if (!scan.profileExists) {
        throw new Error(`未找到 DSH Desktop 配置目录：${profileDir}`);
    }
    if (!fs.existsSync(pluginDir)) {
        throw new Error(`未找到 DSH Bridge 插件目录：${pluginDir}`);
    }
    if (scan.packageJsonMalformed) {
        throw new Error(`DSH Desktop package.json 解析失败（fail-closed）：${scan.pkgPath}`);
    }
    if (scan.hasDuplicateConflict) {
        throw new Error('检测到重复插件 ID 冲突（duplicate loader entry id），已阻止写入；请先执行紧急恢复备份。');
    }
    if (scan.inPackageJson) {
        throw new Error('检测到 package.json 已注册 anyharness-dsh-bridge，严格遵守单入口铁律（RL-5）禁止双处注册。');
    }

    const patchPath = scan.patchPath;
    const backupPath = createTimestampedBackup(patchPath, now);
    const prevRaw = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : '';
    const cleaned = stripManagedOrIdEntry(prevRaw);
    const block = formatManagedPatchBlock(pluginDir, hostOrigin);
    const nextRaw = cleaned.trim() ? `${cleaned.trimEnd()}\n\n${block}\n` : `${block}\n`;

    const tmp = `${patchPath}.tmp-${process.pid}-${now}`;
    fs.writeFileSync(tmp, nextRaw, 'utf8');
    fs.renameSync(tmp, patchPath);

    const state = readState(stateFile);
    const backups = [...state.backups];
    if (backupPath) {
        backups.push({ targetFile: patchPath, backupPath, createdAt: now });
    }
    writeState(stateFile, {
        userEnabled: true,
        installedAt: now,
        backups: backups.slice(-10)
    });

    return {
        ok: true,
        backupPath,
        status: inspectDshBridgeStatus({ profileDir, stateFile })
    };
}

function uninstallDshBridge(options = {}) {
    const profileDir = options.profileDir || getDefaultDshProfileDir(options.homeDir);
    const stateFile = options.stateFile || getDefaultStateFile(options.homeDir);
    const now = options.now ?? Date.now();
    const scan = scanDshProfileEntries(profileDir);

    let backupPath = null;
    if (fs.existsSync(scan.patchPath)) {
        backupPath = createTimestampedBackup(scan.patchPath, now);
        const prevRaw = fs.readFileSync(scan.patchPath, 'utf8');
        const nextRaw = stripManagedOrIdEntry(prevRaw);
        const tmp = `${scan.patchPath}.tmp-${process.pid}-${now}`;
        fs.writeFileSync(tmp, nextRaw, 'utf8');
        fs.renameSync(tmp, scan.patchPath);
    }

    const state = readState(stateFile);
    const backups = [...state.backups];
    if (backupPath) {
        backups.push({ targetFile: scan.patchPath, backupPath, createdAt: now });
    }
    writeState(stateFile, {
        userEnabled: false,
        installedAt: null,
        backups: backups.slice(-10)
    });

    return {
        ok: true,
        backupPath,
        status: inspectDshBridgeStatus({ profileDir, stateFile })
    };
}

/**
 * Emergency one-click backup restore ("救砖") for DSH Desktop profile.
 */
function restoreDshBridgeBackup(options = {}) {
    const profileDir = options.profileDir || getDefaultDshProfileDir(options.homeDir);
    const stateFile = options.stateFile || getDefaultStateFile(options.homeDir);
    const state = readState(stateFile);

    const validBackups = state.backups.filter(b => b?.backupPath && b?.targetFile && fs.existsSync(b.backupPath));
    if (!validBackups.length) {
        throw new Error('未找到可用的时间戳备份文件（*.anyharness.bak）');
    }

    // Prefer the earliest pristine backup if multiple exist? Or latest pre-install backup.
    // Use the latest valid backup recorded before modification.
    const chosen = validBackups[validBackups.length - 1];
    const tmp = `${chosen.targetFile}.restore-${process.pid}-${Date.now()}`;
    fs.copyFileSync(chosen.backupPath, tmp);
    fs.renameSync(tmp, chosen.targetFile);

    writeState(stateFile, {
        ...state,
        userEnabled: false
    });

    return {
        ok: true,
        restoredFrom: chosen.backupPath,
        targetFile: chosen.targetFile,
        status: inspectDshBridgeStatus({ profileDir, stateFile })
    };
}

module.exports = {
    PLUGIN_ID,
    getDefaultDshProfileDir,
    getDefaultStateFile,
    getDefaultPluginSourceDir,
    scanDshProfileEntries,
    inspectDshBridgeStatus,
    installDshBridge,
    uninstallDshBridge,
    restoreDshBridgeBackup
};
