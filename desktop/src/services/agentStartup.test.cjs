const { expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Controller } = require('../controller.cjs');
const { agentStartupSettings, applyAgentStartupEdit, customAcpSummaries } = require('./agentStartup.cjs');

test('a renderer round trip keeps current private arguments, unrelated agents and non-agent settings on disk', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-agent-startup-'));
    try {
        const original = path.join(home, 'original.exe');
        const replacement = path.join(home, 'replacement.exe');
        fs.writeFileSync(original, '');
        fs.writeFileSync(replacement, '');
        const controller = new Controller(home, path.join(home, 'backend', 'hapi.exe'));
        const readSaved = () => JSON.parse(fs.readFileSync(path.join(home, 'desktop.json'), 'utf8'));
        const agents = {
            agy: { executable: original, args: ['--private', 'agy-hidden'] },
            codex: { executable: original, args: ['--token', 'codex-hidden'] },
            dsh: { executable: original, args: ['--token', 'dsh-hidden', '--profile', 'local', '--patch', 'file.yml'] },
            pi: { executable: original, args: ['pi-hidden'], launchKind: 'node-entry', entrypoint: replacement }
        };
        controller.save({ ...controller.config, agents, theme: 'light', cloudflaredToken: 'hidden-tunnel' });
        const snapshot = controller.snapshot();
        expect(snapshot.config.agents).toBeUndefined();
        expect(snapshot.agentStartup.dsh).toEqual({
            id: 'dsh', executable: original, profile: 'local', patch: 'file.yml', hasExtraArgs: true
        });
        expect(snapshot.agentStartup.pi).toBeUndefined();
        for (const value of ['agy-hidden', 'codex-hidden', 'dsh-hidden', 'pi-hidden', 'hidden-tunnel']) {
            expect(JSON.stringify(snapshot)).not.toContain(value);
        }

        await controller.apply({ ...snapshot.config, theme: 'dark' });
        expect(readSaved().agents).toEqual(agents);
        const stale = controller.snapshot();
        const latest = { ...agents, codex: { executable: original, args: ['--new', 'new-hidden'] } };
        controller.save({ ...controller.config, agents: latest });
        await controller.apply({ ...stale.config, startOnLogin: true });
        expect(readSaved().agents).toEqual(latest);

        const edit = { id: 'codex', action: 'save', executable: replacement, expected: stale.agentStartup.codex };
        await expect(controller.apply({ agentStartupEdit: {
            ...edit, expected: stale.agentStartup.agy, confirmedExtraArgs: true
        } })).rejects.toThrow('工具设置已变化');
        await expect(controller.apply({ agentStartupEdit: edit })).rejects.toThrow('工具设置已变化');
        expect(readSaved().agents).toEqual(latest);
        await controller.apply({ agentStartupEdit: { ...edit, confirmedExtraArgs: true } });
        await controller.apply({ agentStartupEdit: {
            id: 'dsh', action: 'save', executable: original, profile: 'work', patch: '', expected: stale.agentStartup.dsh
        } });
        await expect(controller.apply({ agentStartupEdit: {
            id: 'dsh', action: 'save', executable: original, profile: 'acp', patch: '', expected: stale.agentStartup.dsh
        } })).rejects.toThrow('工具设置已变化');
        await controller.setTheme('light');
        const saved = readSaved();
        expect(saved.agents).toEqual({
            ...latest, codex: { executable: replacement, args: latest.codex.args },
            dsh: { executable: original, args: ['--token', 'dsh-hidden', '--profile', 'work'] }
        });
        expect(saved.startOnLogin).toBe(true);
        expect(saved.theme).toBe('light');
        expect(saved.cloudflaredToken).toBe('hidden-tunnel');
        expect(saved.preserveAgentSettings).toBeUndefined();
        expect(saved.agentStartupEdit).toBeUndefined();
        expect(JSON.stringify(controller.snapshot())).not.toContain('new-hidden');
        const reset = { id: 'agy', action: 'reset', expected: stale.agentStartup.agy };
        await expect(controller.apply({ agentStartupEdit: reset })).rejects.toThrow('工具设置已变化');
        await controller.apply({ agentStartupEdit: { ...reset, confirmedExtraArgs: true } });
        expect(readSaved().agents).toEqual({ codex: saved.agents.codex, dsh: saved.agents.dsh, pi: saved.agents.pi });
        await controller.apply({ ...controller.snapshot().config, agents: {} });
        expect(readSaved().agents).toEqual({});
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test('editing standard DSH flags preserves the order and contents of everything outside the form', () => {
    const args = ['--other', 'one', '--patch', 'old.yml', '--profile', 'old', '--', '--profile', 'literal'];
    const agents = { dsh: { executable: '', args } };
    const edit = {
        id: 'dsh', action: 'save', executable: '', profile: 'new', patch: 'new.yml', expected: agentStartupSettings(agents).dsh
    };
    expect(applyAgentStartupEdit(agents, edit).dsh.args).toEqual([
        '--other', 'one', '--patch', 'new.yml', '--profile', 'new', '--', '--profile', 'literal'
    ]);
    expect(applyAgentStartupEdit(agents, { ...edit, profile: 'acp', patch: '' }).dsh.args).toEqual([
        '--other', 'one', '--profile', 'acp', '--', '--profile', 'literal'
    ]);
    expect(applyAgentStartupEdit({}, { ...edit, expected: null }).dsh.args).toEqual(['--profile', 'new', '--patch', 'new.yml']);
    expect(applyAgentStartupEdit({}, { ...edit, expected: null, profile: 'acp', patch: '' })).toEqual({});
    expect(() => applyAgentStartupEdit(agents, { ...edit, expected: null })).toThrow('工具设置已变化');
    expect(() => applyAgentStartupEdit(agents, { ...edit, id: 'pi' })).toThrow('工具设置无效');
    expect(agents.dsh.args[3]).toBe('old.yml');
});

test('nonstandard DSH switches remain opaque and survive a path-only save unchanged', () => {
    for (const args of [
        ['--profile=custom', '--private', 'hidden'], ['--profile', '--token', 'hidden'],
        ['--patch', 'one.yml', '--patch', 'two.yml']
    ]) {
        const agents = { dsh: { executable: 'original', args } };
        expect(agentStartupSettings(agents)).toEqual({
            dsh: { id: 'dsh', executable: 'original', hasExtraArgs: true, customArgsOnly: true }
        });
        const edit = {
            id: 'dsh', action: 'save', executable: 'new', confirmedExtraArgs: true, expected: agentStartupSettings(agents).dsh
        };
        expect(applyAgentStartupEdit(agents, edit).dsh.args).toEqual(args);
        expect(() => applyAgentStartupEdit(agents, { ...edit, profile: 'default', patch: '' })).toThrow('工具设置已变化');
    }
});

test('custom ACP summaries omit commands and launch arguments before IPC', () => {
    const card = { id: 'example', displayName: 'Example', shortLabel: 'EX', usageReporting: 'native' };
    const summary = customAcpSummaries([{ ...card, command: 'private-launcher', args: ['--key', 'secret'] }]);
    expect(summary).toEqual([card]);
});
