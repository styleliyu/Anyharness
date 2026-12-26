import { describe, expect, it, vi } from 'vitest';
import type { ApiSessionClient } from '@/api/apiSession';
import fixture from '../../../../shared/fixtures/sessions/agent-runs.json';
import { SharedCodexProjection } from './projection';

type Scenario = typeof fixture.cases[number];
type NativeTool = 'spawnAgent' | 'waitAgent' | 'closeAgent';

const v1Starts: Record<string, string> = {
    'v1-completed-cleanup': 'running',
    'v1-pending-running': 'pendingInit',
    'v1-canceled': 'running',
    'v1-unknown': 'futureState'
};

async function nativeRun(root: SharedCodexProjection, { name, agentId, spawnCallId }: Scenario) {
    const send = (method: string, item: Record<string, unknown>) =>
        root.notification(method, { threadId: 'root', turnId: 't', item: { type: 'collabAgentToolCall', ...item } });
    const begin = (id: string, tool: NativeTool) => send('item/started', {
        id, tool, ...(tool === 'spawnAgent' ? { agentType: 'explorer' } : { receiverThreadIds: [agentId] })
    });
    const end = (id: string, tool: NativeTool, state: string, message?: string, status = 'completed') =>
        send('item/completed', {
            id, tool, status, receiverThreadIds: [agentId],
            agentsStates: { [agentId]: { status: state, ...(message ? { message } : {}) } }
        });
    await begin(spawnCallId, 'spawnAgent');
    await end(spawnCallId, 'spawnAgent', v1Starts[name]);
    if (name === 'v1-completed-cleanup') {
        await begin('w1-old', 'waitAgent');
        await begin('w1', 'waitAgent');
        await end('w1', 'waitAgent', 'completed', '核对完成');
        await end('w1-old', 'waitAgent', 'running', undefined, 'timedOut');
        await begin('c1', 'closeAgent');
        await end('c1', 'closeAgent', 'shutdown');
    } else if (name === 'v1-pending-running') {
        await begin('w2', 'waitAgent');
        await end('w2', 'waitAgent', 'running', undefined, 'timedOut');
    } else if (name === 'v1-canceled') {
        await begin('w3', 'waitAgent');
        await end('w3', 'waitAgent', 'cancelled', '已取消');
    }
}

async function rawRun(root: SharedCodexProjection, session: ApiSessionClient, { agentId, spawnCallId }: Scenario) {
    const child = new SharedCodexProjection(session, agentId, async () => {}, 'root');
    const emit = (item: Record<string, unknown>) =>
        root.notification('rawResponseItem/completed', { threadId: 'root', turnId: 't', item });
    const call = (call_id: string, name: string, input: unknown) => emit({
        type: 'function_call', namespace: 'collaboration', call_id, name, arguments: JSON.stringify(input)
    });
    const result = (call_id: string, output: unknown) =>
        emit({ type: 'function_call_output', call_id, output: JSON.stringify(output) });

    await call(spawnCallId, 'spawn_agent', { task_name: 'check' });
    await result(spawnCallId, { agent_id: agentId });
    await child.notification('turn/started', { threadId: agentId, turn: { id: 'ct', status: 'inProgress' } });
    await call('w5', 'wait_agent', { timeout_ms: 10_000 });
    await child.notification('turn/completed', { threadId: agentId, turn: { id: 'ct', status: 'completed' } });
    await result('w5', { status: { [agentId]: { completed: '核对完成' } }, timed_out: false });
}

describe('shared agent lifecycle fixture', () => {
    it('contains each supported native and raw scenario once', () => {
        expect(fixture.fixtureVersion).toBe(1);
        expect(fixture.cases.map(run => run.name).sort()).toEqual([...Object.keys(v1Starts), 'v2-child-completed'].sort());
    });

    it.each(fixture.cases)('matches serialized projection events and durable IDs for $name', async run => {
        const send = vi.fn();
        const session = { sessionId: 'fixture', getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient;
        const root = new SharedCodexProjection(session, 'root', async () => {});
        if (run.name === 'v2-child-completed') await rawRun(root, session, run);
        else await nativeRun(root, run);

        const events = send.mock.calls.map(([body]) => body);
        expect(JSON.parse(JSON.stringify(events))).toStrictEqual(run.events);
        const ids = send.mock.calls.map(([, id]) => id);
        expect(ids).toEqual(run.events.map(event => event.id));
        expect(new Set(ids).size).toBe(ids.length);
    });
});
