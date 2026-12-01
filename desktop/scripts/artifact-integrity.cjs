const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
function executableIntegrity(file) {
    if (process.platform !== 'win32' || !fs.existsSync(file)) return;
    const current = execFileSync('icacls.exe', [file], { windowsHide: true, encoding: 'utf8' });
    if (!/Low Mandatory Level|S-1-16-4096/.test(current)) return;
    // A workspace used by DSH may label newly built binaries Low. Desktop
    // hosts must run at normal user integrity; this changes only build output.
    execFileSync('icacls.exe', [file, '/setintegritylevel', 'M'], { windowsHide: true, stdio: 'pipe' });
}
module.exports = executableIntegrity;
module.exports.afterPack = async context => {
    executableIntegrity(path.join(context.appOutDir, 'AnyHarness.exe'));
    executableIntegrity(path.join(context.appOutDir, 'resources', 'backend', 'hapi.exe'));
};
module.exports.afterAllArtifactBuild = async context => {
    for (const artifact of context.artifactPaths) if (path.extname(artifact) === '.exe') executableIntegrity(artifact);
    return [];
};
