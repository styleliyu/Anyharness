const startupHints = new Map([
    ['EACCES', '无法访问启动文件。请检查当前用户对安装目录的读取权限和数据目录的读写权限。'],
    ['EPERM', '系统阻止了启动操作。请检查当前用户对安装目录和数据目录的访问权限。'],
    ['EROFS', '启动时需要写入数据。请确认数据目录所在的磁盘可以写入。'],
    ['ENOENT', '找不到启动所需的文件或目录。请确认安装完整，数据目录所在的磁盘已连接。'],
    ['ENOTDIR', '无法打开启动目录。请检查安装目录和数据目录是否有效。'],
    ['ENOSPC', '磁盘空间不足。请释放一些空间后重新打开 AnyHarness。'],
    ['EBUSY', '启动文件正被占用。请关闭占用文件的程序后重试。'],
    ['ENOMEM', '可用内存不足。请关闭一些应用后重新打开 AnyHarness。'],
    ['INVALID_FORMAT', '无法解析启动数据。如果刚修改过配置，请检查格式后重试。'],
    ['STARTUP_FAILED', '请重新打开 AnyHarness。如果仍无法启动，请检查安装是否完整。']
]);

function exitStartupFailure(error, { app, dialog, hiddenTest, diagnostic = console.error }) {
    const reason = error instanceof SyntaxError ? 'INVALID_FORMAT' : error?.code;
    const code = startupHints.has(reason) ? reason : 'STARTUP_FAILED';
    try {
        if (hiddenTest) diagnostic(`AnyHarness startup failed (${code})`);
        else dialog.showErrorBox('AnyHarness 无法启动', startupHints.get(code));
    } finally {
        app.exit(1);
    }
}

module.exports = { exitStartupFailure };
