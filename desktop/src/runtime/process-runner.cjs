const { spawn } = require('node:child_process');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function redactLogLine(line, secrets = []) {
    let clean = String(line ?? '');
    for (const secret of secrets) {
        if (secret && typeof secret === 'string') {
            clean = clean.replaceAll(secret, '[凭据已隐藏]');
        }
    }
    return clean
        .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT]')
        .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [已隐藏]')
        .replace(/\b(?:ahd|ahp)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[HAPI_TOKEN]')
        .replace(/([?&](?:code|token|accessToken|managerToken)=)[^&\s]+/gi, '$1[已隐藏]')
        .replace(/(--(?:token|manager-token|api-key)(?:=|\s+))[^\s"']+/gi, '$1[已隐藏]')
        .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[API_KEY]');
}

function spawnManagedProcess({
    command,
    args = [],
    env,
    cwd,
    onLine,
    onError,
    onExit
}) {
    const child = spawn(command, args, {
        env,
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let buffer = '';
    const accept = chunk => {
        buffer += chunk.toString();
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, index).replace(/\r$/, '');
            buffer = buffer.slice(index + 1);
            if (onLine) onLine(line);
        }
    };
    child.stdout?.on('data', accept);
    child.stderr?.on('data', accept);
    child.on('error', error => {
        if (onError) onError(error);
    });
    child.on('exit', (code, signal) => {
        if (buffer.trim() && onLine) {
            onLine(buffer.replace(/\r$/, ''));
            buffer = '';
        }
        if (onExit) onExit(code, signal);
    });
    return child;
}

async function stopProcessGracefully(proc, timeoutMs = 5000) {
    if (!proc || proc.exitCode !== null) return;
    const exited = new Promise(resolve => proc.once('exit', resolve));
    try { proc.kill(); } catch { /* ignore */ }
    await Promise.race([exited, sleep(timeoutMs)]);
}

module.exports = {
    sleep,
    redactLogLine,
    spawnManagedProcess,
    stopProcessGracefully
};
