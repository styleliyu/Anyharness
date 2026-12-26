const { expect, test } = require('bun:test');
const { exitStartupFailure } = require('./startupFailure.cjs');

const privateDetail = 'D:/private-workspace/desktop.json ?token=private-value';

function capture(error, hiddenTest) {
    const dialogs = [];
    const diagnostics = [];
    const exits = [];
    exitStartupFailure(error, {
        app: { exit: code => exits.push(code) },
        dialog: { showErrorBox: (title, body) => dialogs.push({ title, body }) },
        hiddenTest,
        diagnostic: message => diagnostics.push(message)
    });
    expect(exits).toEqual([1]);
    expect(JSON.stringify([dialogs, diagnostics])).not.toMatch(/private|desktop\.json|token=/);
    return { dialogs, diagnostics };
}

test('startup failures offer local recovery steps without exposing the underlying error', () => {
    for (const [code, hint] of [
        ['EACCES', '访问'], ['EPERM', '权限'], ['EROFS', '写入'], ['ENOSPC', '空间'],
        ['ENOENT', '安装'], ['ENOTDIR', '目录'], ['EBUSY', '占用'], ['ENOMEM', '内存']
    ]) {
        const error = Object.assign(new Error(privateDetail), { code });
        const { dialogs, diagnostics } = capture(error, false);
        expect(dialogs).toHaveLength(1);
        expect(dialogs[0].title).toBe('AnyHarness 无法启动');
        expect(dialogs[0].body).toContain(hint);
        expect(dialogs[0].body).not.toContain(code);
        expect(diagnostics).toEqual([]);
        expect(capture(error, true)).toEqual({ dialogs: [], diagnostics: [`AnyHarness startup failed (${code})`] });
    }
});

test('startup parse errors hide configuration fragments even in hidden test mode', () => {
    const error = new SyntaxError(privateDetail);
    expect(capture(error, false).dialogs[0].body).toContain('检查格式');
    expect(capture(error, true)).toEqual({ dialogs: [], diagnostics: ['AnyHarness startup failed (INVALID_FORMAT)'] });
});

test('unknown startup errors only emit a fixed fallback code during hidden tests', () => {
    for (const error of [null, privateDetail, new Error(privateDetail), { code: privateDetail }, { code: '__proto__' }]) {
        expect(capture(error, false).dialogs[0].body).toContain('重新打开');
        expect(capture(error, true)).toEqual({ dialogs: [], diagnostics: ['AnyHarness startup failed (STARTUP_FAILED)'] });
    }
});
