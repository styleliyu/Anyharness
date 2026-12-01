const fs = require('node:fs');
const path = require('node:path');
const markers = ['.git', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'CMakeLists.txt', 'build.gradle', 'build.gradle.kts', '*.sln'];
function scanProjects(parent) {
    if (typeof parent !== 'string' || !path.isAbsolute(parent) || !fs.statSync(parent).isDirectory()) throw new Error('请选择存在的父目录');
    const result = [];
    const inspect = directory => {
        const names = fs.readdirSync(directory);
        const detected = markers.filter(marker => marker === '*.sln' ? names.some(name => name.endsWith('.sln')) : names.includes(marker));
        if (detected.length) result.push({ path: fs.realpathSync(directory), name: path.basename(directory), markers: detected });
    };
    inspect(parent);
    // Only the chosen directory and immediate children. No links, recursive disk scan or implicit sharing.
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.') || ['node_modules', 'vendor', 'build', 'dist'].includes(entry.name)) continue;
        try { inspect(path.join(parent, entry.name)); } catch (error) { if (!['EACCES', 'EPERM'].includes(error.code)) throw error; }
    }
    return result;
}
module.exports = { scanProjects };
