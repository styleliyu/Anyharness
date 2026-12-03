const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function checkDshEnvironment({ home, workspaceRoots = [], platform = process.platform, userHome = os.homedir() }) {
    const dshHome = path.join(home, 'dsh');
    const credentialsPath = path.join(userHome, '.dsh', '.credentials.yaml');
    // RL-2: check presence only; never read or copy secret contents.
    const credentialsFound = fs.existsSync(credentialsPath);
    let dshHomeWritable = false;
    try {
        fs.mkdirSync(dshHome, { recursive: true });
        fs.accessSync(dshHome, fs.constants.R_OK | fs.constants.W_OK);
        dshHomeWritable = true;
    } catch {
        dshHomeWritable = false;
    }
    const rootIssues = [];
    for (const root of workspaceRoots) {
        try {
            fs.accessSync(root, fs.constants.R_OK | fs.constants.W_OK);
            if (platform === 'win32' && /^[a-z]:\\(windows|program files|program files \(x86\))(\\|$)/i.test(root)) {
                rootIssues.push({ path: root, reason: '系统受保护目录，DSH 可能因缺少完全控制（Full Control）权限而拒绝写入' });
            }
        } catch {
            rootIssues.push({ path: root, reason: '当前用户对该工作区缺少读写权限' });
        }
    }
    const issues = [];
    if (!credentialsFound) issues.push('未检测到 ~/.dsh/.credentials.yaml（若首次使用 DSH，请在终端完成一次 dsh 登录）');
    if (!dshHomeWritable) issues.push(`本机 DSH 运行目录不可写：${dshHome}`);
    for (const item of rootIssues) issues.push(`${item.path}：${item.reason}`);
    return {
        ok: dshHomeWritable && rootIssues.length === 0,
        credentialsFound,
        dshHomeWritable,
        rootIssues,
        issues,
        aclHint: platform === 'win32'
            ? '若 DSH 启动或写入文件提示目录权限不足，请在文件夹「属性 → 安全」中确认当前 Windows 用户具备完全读写权限。'
            : '请确认当前用户对工作区目录具备读写执行权限。'
    };
}

module.exports = { checkDshEnvironment };
