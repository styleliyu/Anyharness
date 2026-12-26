import { describe, expect, test } from 'bun:test';
import { findQuickTasks } from './quickSearch.js';

function task(id, fields = {}) {
    return {
        id, title: '核对发布', path: 'D:/private/Demo', flavor: 'codex',
        active: true, updatedAt: 10, ...fields
    };
}

const ids = result => result.items.map(item => item.session.id);
const visible = result => result.items.map(({ title, project, agent, status }) => ({ title, project, agent, status }));

describe('quick task search', () => {
    test('returns only openable loaded tasks, with visible status strings and original references', () => {
        const sessions = [
            task('recent', { updatedAt: 50 }),
            task('pinned', { pinned: true }),
            task('answer', { pendingCount: 1, pendingRequestKinds: ['input'] }),
            task('approval', { pendingCount: 1, pinned: true }),
            task('verify', { active: false, unresolvedCount: 1 }),
            task('older', { active: false, hasConversationContent: true }),
            task('background', { active: false, backgroundTaskCount: 1 }),
            task('schedule', { active: false, futureScheduledMessageCount: 1 }),
            task('stub', { active: false, pinned: true }),
            task('archived', { lifecycleState: 'archived', pendingCount: 3 }),
            task('   '), task(null), null
        ];
        const result = findQuickTasks(Object.freeze(sessions), '   ');
        expect(result.total).toBe(8);
        expect(ids(result)).toEqual(['approval', 'answer', 'verify', 'pinned', 'recent', 'older', 'background', 'schedule']);
        expect(result.items[0].session).toBe(sessions[3]);
        expect(result.items.map(item => item.status)).toEqual([
            '等待审批', '等待回答', '待核对', '本轮结束', '本轮结束', '已停止', '已停止', '已停止'
        ]);
        expect(Object.keys(result.items[0]).sort()).toEqual(['agent', 'project', 'session', 'status', 'title']);
        expect(ids(findQuickTasks(sessions, '待处理 置顶'))).toEqual(['approval']);
        expect(ids(findQuickTasks(sessions, '后台'))).toEqual(['background']);
        expect(ids(findQuickTasks(sessions, '计划发送'))).toEqual(['schedule']);
        expect(findQuickTasks(undefined, '')).toEqual({ total: 0, items: [] });
    });

    test('matches every word across labels and only the effective recorded model, reasoning and service settings', () => {
        const codex = task('one', {
            title: '核对 变更', thinking: true, path: 'D:/private/Demo/branch', basePath: 'D:\\private\\Demo\\',
            model: 'gpt-model', modelReasoningEffort: 'xhigh', effort: 'low', serviceTier: 'fast'
        });
        const dsh = task('two', {
            flavor: 'dsh', model: 'deepseek-pro', modelReasoningEffort: 'xhigh', effort: 'low', serviceTier: 'priority'
        });
        const sessions = [codex, dsh, task('three', { flavor: 'agy' })];
        expect(ids(findQuickTasks(sessions, ' 变更   DEMO codex 运行 GPT-model 极高 快速 '))).toEqual(['one']);
        expect(ids(findQuickTasks(sessions, 'xhigh FAST'))).toEqual(['one']);
        expect(ids(findQuickTasks(sessions, 'DeepSeek Harness 低 priority'))).toEqual(['two']);
        expect(ids(findQuickTasks(sessions, 'ＤＳＨ low'))).toEqual(['two']);
        expect(ids(findQuickTasks(sessions, 'Antigravity 发布'))).toEqual(['three']);
        expect(findQuickTasks(sessions, 'dsh').items[0].agent).toBe('DeepSeek Harness');
        expect(findQuickTasks(sessions, 'agy').items[0].agent).toBe('Antigravity');
        expect(findQuickTasks([task('unregistered', { flavor: 'worker-private' })], '').items[0].agent)
            .toBe('其他助手');
        for (const query of ['codex low', 'dsh xhigh', 'dsh 快速', 'agy 模型', 'private', 'branch']) {
            expect(findQuickTasks(sessions, query).total).toBe(0);
        }
        expect(visible(findQuickTasks(sessions, 'xhigh'))).toEqual([
            { title: '核对 变更', project: 'Demo', agent: 'Codex', status: '运行中' }
        ]);
    });

    test('ranks exact titles before prefixes, title fragments and directory matches, with predictable ties', () => {
        const sessions = [
            task('by-folder', { title: '检查', path: '/work/发布', pendingCount: 3 }),
            task('by-fragment', { title: '检查发布', pinned: true }),
            task('by-prefix', { title: '发布总结' }),
            task('exact-old', { title: '发布', updatedAt: 5 }),
            task('exact-new', { title: '发布', updatedAt: 20, path: '/work/ProjectB', thinking: true }),
            task('exact-pinned', { title: '发布', globalPinned: true }),
            task('exact-pending', { title: '发布', path: '/work/ProjectA', pendingCount: 1 })
        ].map(Object.freeze);
        const result = findQuickTasks(sessions, '发布');
        expect(ids(result)).toEqual([
            'exact-pending', 'exact-pinned', 'exact-new', 'exact-old', 'by-prefix', 'by-fragment', 'by-folder'
        ]);
        expect(result.items[0]).toMatchObject({ title: '发布', project: 'ProjectA', status: '等待审批' });
        expect(result.items[2]).toMatchObject({ title: '发布', project: 'ProjectB', status: '运行中' });
        expect(ids(findQuickTasks(sessions, '发布 ProjectB'))).toEqual(['exact-new']);
        expect(findQuickTasks(sessions, '发布', 0)).toEqual({ total: 7, items: [] });
        expect(ids(findQuickTasks(sessions, '发布', 2))).toEqual(['exact-pending', 'exact-pinned']);
    });

    test('registered custom tools match only their display names alongside built-in aliases and task labels', () => {
        const tools = Object.freeze([Object.freeze({
            id: 'private-writer', displayName: ' 排版工坊 ＡＣＰ ',
            get command() { throw new Error('must not inspect commands'); },
            get args() { throw new Error('must not inspect arguments'); },
            get shortLabel() { throw new Error('must not use abbreviated IDs'); }
        })]);
        const sessions = Object.freeze([
            task('custom', { flavor: 'PRIVATE-WRITER', serviceTier: 'standard' }),
            task('builtin', { flavor: 'dsh' }),
            task('unknown', { flavor: 'not-registered', title: 'not-registered' })
        ].map(Object.freeze));
        const search = (query, limit = 30) => findQuickTasks(sessions, query, limit, tools);
        expect(visible(search('发布 排版工坊 ACP 标准'))).toEqual([
            { title: '核对发布', project: 'Demo', agent: '排版工坊 ＡＣＰ', status: '本轮结束' }
        ]);
        expect(search('排版', 0)).toEqual({ total: 1, items: [] });
        expect(ids(search('dsh DeepSeek'))).toEqual(['builtin']);
        expect(ids(search('其他助手'))).toEqual(['unknown']);
        expect(search('private-writer').total).toBe(0);
        expect(search('not-registered').total).toBe(0);
        expect(findQuickTasks(sessions, '排版工坊').total).toBe(0);
        expect(findQuickTasks(sessions, '', 1, null).items[0].agent).toBe('其他助手');
    });

    test('ambiguous, sensitive and unregistered names never become additional search terms', () => {
        const custom = task('custom-one', { flavor: 'private-tool', agentSessionId: 'agent-session', machineId: 'machine-slot' });
        const search = (tools, text = '') => findQuickTasks([custom], text, 30, tools);
        for (const displayName of [
            '', undefined, 'private-tool', '私有 PRIVATE-TOOL', '机器 machine-slot', 'agent-session', 'custom-one',
            'C:\\Tools\\codex.exe', '工具／home／work', 'cmd run', 'node --profile private', '打开 --debug', 'runner.exe',
            'Agent\n标记', '备忘\u202e', '工具 密钥 alpha', 'Bearer demo', 'API_KEY 123', 'bogus-token',
            'ＡＧＹ', 'DeepSeek Harness', 'dsh', 'Antigravity', 'OpenCode', 'Codex', '<b>Code</b>'
        ]) {
            const registration = [{ id: custom.flavor, displayName, shortLabel: '内部缩写' }];
            expect(search(registration).items[0].agent).toBe('其他助手');
            if (displayName) expect(search(registration, displayName).total).toBe(0);
            expect(search(registration, '内部缩写').total).toBe(0);
        }
        const tool = { id: custom.flavor, displayName: '排版 Alpha' };
        for (const other of [
            { id: 'private-tool', displayName: '副本' },
            { id: 'SECOND', displayName: '排版  ＡＬＰＨＡ' }
        ]) {
            expect(search([tool, other]).items[0].agent).toBe('其他助手');
            expect(search([other, tool], '排版').total).toBe(0);
        }
        const blocked = [null, { id: 'unknown', displayName: '误认' }, { id: 'codex', displayName: '覆盖内置' }];
        expect(findQuickTasks([task('default', { flavor: 'unknown' }), task('built')], '', 30, blocked)
            .items.map(item => item.agent)).toEqual(['其他助手', 'Codex']);
    });

    test('never includes internal references, absolute paths or fallback ID fragments in display labels or search', () => {
        const sessions = [
            task('session-internal', { title: 'session-' }),
            task('session-private', { title: '窗口 session-' }),
            task('machine-test', { title: '检查 machine-secret', machineId: 'machine-secret' }),
            task('agent-test', { title: 'native-thread', agentSessionId: 'native-thread', flavor: 'private-agent' }),
            task('path-test', { title: '检查 C:\\private\\secret', path: 'C:\\private\\safe' }),
            task('path-test-2', { title: '打开 /home/private/secret', path: '/home/private/safe/' }),
            task('missing-title', { title: '', path: 'D:/', workspaceKind: 'project' }),
            task('scratch', { title: null, path: 'D:/private/scratch', workspaceKind: 'scratch' }),
            task('a', { title: 'Plan A（2） 2026/12/26', machineId: 'm' })
        ];
        const labels = visible(findQuickTasks(sessions, ''));
        expect(labels.slice(0, 7).every(item => item.title === '未命名任务')).toBe(true);
        expect(labels[6].project).toBe('未归类');
        expect(labels[7]).toMatchObject({ title: '未命名对话', project: '自由对话' });
        expect(labels[8].title).toBe('Plan A（2） 2026/12/26');
        expect(JSON.stringify(labels)).not.toMatch(/session-|native|machine-|private|secret|C:|D:/);
        for (const hidden of ['session-', 'native-thread', 'machine-secret', 'private-agent', 'private', '/home']) {
            expect(findQuickTasks(sessions, hidden).total).toBe(0);
        }
        expect(ids(findQuickTasks(sessions, '未命名任务 safe'))).toEqual(['path-test', 'path-test-2']);
    });

    test('does not expose a path embedded directly after a non-Latin label', () => {
        const session = task('task-34', { title: '修复/home/private/app', basePath: '/home/private/app/' });
        expect(visible(findQuickTasks([session], 'app'))).toEqual([
            { title: '未命名任务', project: 'app', agent: 'Codex', status: '本轮结束' }
        ]);
        expect(findQuickTasks([session], 'private').total).toBe(0);
    });

    test('counts 10,000 tasks while projecting only the requested empty-search page and retaining late exact matches', () => {
        let titlesRead = 0;
        const sessions = Array.from({ length: 10_000 }, (_, index) => ({
            id: 't-' + index, active: true, updatedAt: index,
            get title() { titlesRead++; return index === 9_999 ? '日报' : '日报 记录'; }
        }));
        const recent = findQuickTasks(sessions, '');
        expect(recent.total).toBe(10_000);
        expect(recent.items).toHaveLength(30);
        expect(titlesRead).toBe(30);
        expect(recent.items[0].session).toBe(sessions[9_999]);
        sessions[9_999].updatedAt = 0;
        const matches = findQuickTasks(sessions, '日报', 3);
        expect(matches.total).toBe(10_000);
        expect(ids(matches)).toEqual(['t-9999', 't-9998', 't-9997']);
    });
});
