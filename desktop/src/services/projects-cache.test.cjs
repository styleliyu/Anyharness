const { afterEach, expect, test } = require('bun:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { clearWorkspaceDiscoveryCache, discoverAgentWorkspaces } = require('./projects.cjs');

const owned = [];
function fixture() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anyharness-projects-')));
    owned.push(root);
    const home = path.join(root, 'home');
    const dsh = path.join(home, '.dsh');
    const codex = path.join(home, '.codex');
    const storage = path.join(dsh, 'storages');
    const shards = path.join(storage, 'session_projcache/sessions');
    const sessions = path.join(codex, 'sessions');
    const alpha = path.join(root, 'alpha');
    const bravo = path.join(root, 'bravo');
    for (const dir of [shards, sessions, alpha, bravo]) fs.mkdirSync(dir, { recursive: true });
    const options = { home, agyHomes: [], codexHome: codex, dshHomes: [dsh], excludeTemp: false };
    return {
        alpha, bravo, codex, workspace: path.join(storage, 'workspace.json'),
        index: path.join(storage, 'session_projcache.json'), shard: path.join(shards, 'a.json'),
        log: path.join(sessions, 'a.jsonl'), scan: extra => discoverAgentWorkspaces({ ...options, ...extra })
    };
}

function replace(file, record) {
    const stamp = new Date('2024-04-01T00:00:00Z');
    const staged = file + '.next';
    fs.writeFileSync(staged, JSON.stringify(record));
    fs.utimesSync(staged, stamp, stamp);
    fs.renameSync(staged, file);
}

afterEach(() => {
    clearWorkspaceDiscoveryCache();
    for (const root of owned.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test('DSH workspace, index and shard records retain their respective rules and latest timestamps', () => {
    const { alpha, bravo, codex, workspace, index, shard, scan } = fixture();
    const hiddenAt = Date.parse('2024-03-01T00:00:00Z');
    replace(workspace, { tables: { workspaces: { explicit: { path: codex, updatedAt: new Date(hiddenAt).toISOString() } } } });
    replace(index, { tables: { sessions: {
        first: { identity: { cwd: alpha, createdAt: 40 }, rows: { sessionListMetadata: { val: { lastPromptAt: 70 } } } },
        last: { identity: { cwd: ' ' + alpha + ' ', createdAt: 30 } },
        hidden: { identity: { cwd: codex, createdAt: hiddenAt + 100 } },
        ignored: { cwd: bravo, identity: { createdAt: 999 } }
    } } });
    replace(shard, { cwd: bravo, identity: { createdAt: 60 }, rows: { private: 'not part of workspace discovery' } });
    const expected = [[codex, hiddenAt], [alpha, 70], [bravo, 60]];
    for (const rows of [scan(), scan()]) {
        expect(rows.map(item => [item.path, item.lastActiveAt])).toEqual(expected);
        expect(rows.every(item => item.sources.join() === 'dsh')).toBe(true);
    }
    expect(scan({ includeExcluded: true })[0].lastActiveAt).toBe(hiddenAt + 100);
    replace(shard, { cwd: bravo, identity: { cwd: alpha, createdAt: 80 } });
    expect(scan().map(item => [item.path, item.lastActiveAt])).toEqual([[codex, hiddenAt], [alpha, 80]]);
});

test('a same-size atomic replacement with a preserved modification time invalidates DSH and Codex entries', () => {
    const { alpha, bravo, shard, log, scan } = fixture();
    for (const project of [alpha, bravo]) {
        replace(shard, { identity: { cwd: project } });
        replace(log, { type: 'session_meta', payload: { cwd: project } });
        const rows = scan();
        expect(rows).toHaveLength(1);
        expect(rows[0].path).toBe(project);
        expect(rows[0].sources).toEqual(['codex', 'dsh']);
    }
});

test('a missing or partially written source is retried and never hides a valid sibling', () => {
    const { alpha, bravo, shard, log, scan } = fixture();
    replace(log, { type: 'session_meta', payload: { cwd: bravo } });
    replace(shard, { identity: { cwd: alpha } });
    expect(scan()).toHaveLength(2);
    fs.writeFileSync(shard, '{"identity":');
    expect(scan().map(item => item.path)).toEqual([bravo]);
    fs.renameSync(shard, shard + '.incomplete');
    expect(scan().map(item => item.path)).toEqual([bravo]);
    replace(shard, { cwd: alpha });
    expect(scan().map(item => item.path)).toEqual([bravo, alpha]);
    fs.writeFileSync(log, '{"type":"session_meta","payload":');
    expect(scan().map(item => item.path)).toEqual([alpha]);
    replace(log, { type: 'session_meta', payload: { cwd: bravo } });
    expect(scan().map(item => item.path)).toEqual([bravo, alpha]);
});
