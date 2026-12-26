const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const DEFAULT_HEALTH_TIMEOUT_MS = 15_000;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 250;

function sha256File(filePath) {
    const data = fs.readFileSync(filePath);
    return {
        size: data.length,
        sha256: createHash('sha256').update(data).digest('hex')
    };
}

function atomicCopyFile(srcPath, destPath) {
    const dir = path.dirname(destPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
    try {
        fs.copyFileSync(srcPath, tmpPath);
        fs.renameSync(tmpPath, destPath);
    } catch (error) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        throw error;
    }
}

function atomicWriteJson(destPath, obj) {
    const dir = path.dirname(destPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
    try {
        fs.writeFileSync(tmpPath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
        fs.renameSync(tmpPath, destPath);
    } catch (error) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        throw error;
    }
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * RL-7 / FR-3.1: Atomic backend hot-swap with mandatory `.bak` backup, `.tmp` rename,
 * health verification (<= 15s), and automatic rollback on failure.
 * Never touches user `desktop.json` or `hapi.db`.
 */
async function hotSwapBackendExecutable({
    targetExePath,
    stagedExePath,
    expectedSha256 = null,
    stopHost = async () => {},
    startHost = async () => {},
    checkHealth = async () => true,
    healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
    healthPollIntervalMs = DEFAULT_HEALTH_POLL_INTERVAL_MS,
    sleepFn = defaultSleep
}) {
    if (!targetExePath || !stagedExePath) {
        throw new Error('缺少 targetExePath 或 stagedExePath');
    }
    if (!fs.existsSync(stagedExePath)) {
        throw new Error(`暂存后端程序不存在：${stagedExePath}`);
    }
    const stagedMeta = sha256File(stagedExePath);
    if (expectedSha256 && stagedMeta.sha256.toLowerCase() !== String(expectedSha256).trim().toLowerCase()) {
        throw new Error(`暂存后端 SHA-256 校验不匹配（期望 ${expectedSha256}，实际 ${stagedMeta.sha256}）`);
    }

    const bakPath = `${targetExePath}.bak`;
    const tmpPath = `${targetExePath}.tmp`;
    const hadOriginal = fs.existsSync(targetExePath);
    let backedUp = false;
    let swapped = false;

    const waitHealthy = async () => {
        const deadline = Date.now() + healthTimeoutMs;
        while (Date.now() <= deadline) {
            try {
                if (await checkHealth()) return true;
            } catch { /* keep polling */ }
            if (Date.now() + healthPollIntervalMs > deadline) break;
            await sleepFn(healthPollIntervalMs);
        }
        try { return Boolean(await checkHealth()); } catch { return false; }
    };

    try {
        // 1. Gracefully stop hostSupervisor to release hapi.exe file lock on Windows
        await stopHost();

        // 2. Stage copy to `.tmp` in the same volume so rename is atomic
        fs.mkdirSync(path.dirname(targetExePath), { recursive: true });
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        fs.copyFileSync(stagedExePath, tmpPath);

        // 3. Backup existing executable -> `.bak`, then promote `.tmp` -> target
        if (hadOriginal) {
            if (fs.existsSync(bakPath)) fs.unlinkSync(bakPath);
            fs.renameSync(targetExePath, bakPath);
            backedUp = true;
        }
        fs.renameSync(tmpPath, targetExePath);
        swapped = true;

        // 4. Restart hostSupervisor and verify /health within budget
        await startHost();
        const healthy = await waitHealthy();
        if (!healthy) {
            throw new Error(`新后端启动验活超时（>${healthTimeoutMs}ms）`);
        }

        return {
            ok: true,
            swapped: true,
            rolledBack: false,
            sha256: stagedMeta.sha256,
            size: stagedMeta.size,
            backupPath: hadOriginal ? bakPath : null
        };
    } catch (error) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        let rolledBack = false;
        let rollbackError = null;
        if ((backedUp || swapped) && hadOriginal && fs.existsSync(bakPath)) {
            if (swapped) {
                try { await stopHost(); } catch { /* ignore */ }
            }
            try {
                if (fs.existsSync(targetExePath)) fs.unlinkSync(targetExePath);
                fs.renameSync(bakPath, targetExePath);
                rolledBack = true;
                try { await startHost(); } catch { /* best-effort restart after rollback */ }
            } catch (rbErr) {
                rollbackError = rbErr instanceof Error ? rbErr.message : String(rbErr);
            }
        }
        return {
            ok: false,
            swapped,
            rolledBack,
            ...(rollbackError ? { rollbackError } : {}),
            error: error instanceof Error ? error.message : String(error)
        };
    }
}

const ANDROID_RELEASE_NOTES = [
    {
        versionName: '0.20.0',
        versionCode: 21,
        text: [
            '在工作台标记稍后跟进，回顾最近一天或一周的任务。',
            '在对话和源码中查找内容，给改动加批注并记录审阅进度。',
            '新建任务时可恢复草稿，配对详情和技术信息按需展开。'
        ].join('\n')
    }
];

function androidUpdateNotes(element, override) {
    const explicit = typeof override === 'string' ? override.trim() : '';
    const text = explicit || ANDROID_RELEASE_NOTES.find(release =>
        release.versionName === element.versionName && release.versionCode === element.versionCode
    )?.text;
    return text?.slice(0, 500).replace(/[\ud800-\udbff]$/, '').trimEnd();
}

/**
 * Atomically publish Android APK and manifest.json (`updateProtocol: 1`) into
 * `<target>/resources/updates/` via `.tmp` + rename (zero process lock).
 */
function atomicPublishAndroidUpdate({
    targetUpdatesDir,
    apkPath,
    metadataPath = null,
    taskProtocol = 1,
    notes = '',
    builtAt = new Date().toISOString()
}) {
    const resolvedApk = path.resolve(apkPath);
    const resolvedMeta = metadataPath
        ? path.resolve(metadataPath)
        : path.join(path.dirname(resolvedApk), 'output-metadata.json');
    if (!fs.existsSync(resolvedApk) || !fs.existsSync(resolvedMeta)) {
        throw new Error(`未找到 Android APK 或 output-metadata.json：${resolvedApk}`);
    }
    const metadata = JSON.parse(fs.readFileSync(resolvedMeta, 'utf8'));
    const element = (metadata.elements || []).find(
        entry => path.resolve(path.dirname(resolvedApk), entry.outputFile) === resolvedApk
    );
    if (!element || metadata.applicationId !== 'run.hapi.companion') {
        throw new Error('APK output-metadata.json 与 run.hapi.companion 不匹配');
    }
    const { size, sha256 } = sha256File(resolvedApk);
    const cleanNotes = androidUpdateNotes(element, notes);
    const manifest = {
        updateProtocol: 1,
        packageName: metadata.applicationId,
        versionName: element.versionName,
        versionCode: element.versionCode,
        size,
        sha256,
        buildType: metadata.variantName === 'debug' ? 'debug' : 'release',
        taskProtocol,
        apkPath: '/anyharness/android.apk',
        builtAt,
        ...(cleanNotes ? { notes: cleanNotes } : {})
    };

    fs.mkdirSync(targetUpdatesDir, { recursive: true });
    atomicCopyFile(resolvedApk, path.join(targetUpdatesDir, 'android.apk'));
    atomicWriteJson(path.join(targetUpdatesDir, 'manifest.json'), manifest);
    return manifest;
}

module.exports = {
    DEFAULT_HEALTH_TIMEOUT_MS,
    sha256File,
    atomicCopyFile,
    atomicWriteJson,
    hotSwapBackendExecutable,
    atomicPublishAndroidUpdate
};
