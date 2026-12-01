import { describe, expect, it, vi } from 'vitest';
import { startManagedMemberChannel } from './managedMembers';
import type { HarnessManagedLaunch } from '@hapi/protocol';

const launch = { taskId: 'task', memberId: 'member', runtimeId: 'runtime' } as HarnessManagedLaunch;

describe('managed member loopback capability', () => {
    it('rejects missing credentials, browser origins and caller-selected runtime fields', async () => {
        const forward = vi.fn(async () => ({ members: [] }));
        const channel = await startManagedMemberChannel(launch, forward);
        try {
            channel.activate('execution');
            const send = (body: unknown, headers: Record<string, string> = {}) => fetch(channel.env.ANYHARNESS_MEMBER_URL,
                { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
            expect((await send({ action: 'inspect' })).status).toBe(403);
            const authorization = 'Bearer ' + channel.env.ANYHARNESS_MEMBER_CAPABILITY;
            expect((await send({ action: 'inspect' }, { Authorization: authorization, Origin: 'http://example.test' })).status).toBe(403);
            expect((await send({ action: 'inspect', runtimeId: 'other-runtime' }, { Authorization: authorization })).status).toBe(400);
            expect(forward).not.toHaveBeenCalled();
            expect((await send({ action: 'inspect' }, { Authorization: authorization })).status).toBe(200);
            expect(forward).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task', memberId: 'member', runtimeId: 'runtime', executionId: 'execution' }));
            channel.pause();
            expect((await send({ action: 'inspect' }, { Authorization: authorization })).status).toBe(409);
            expect(forward).toHaveBeenCalledTimes(1);
        } finally { await channel.close(); }
    });

    it('returns the original creation identity after an unconfirmed request without another create', async () => {
        const forward = vi.fn(async () => { throw new Error('reply lost'); });
        const channel = await startManagedMemberChannel(launch, forward);
        try {
            channel.activate('execution');
            const response = await fetch(channel.env.ANYHARNESS_MEMBER_URL, { method: 'POST', headers: {
                'Content-Type': 'application/json', Authorization: 'Bearer ' + channel.env.ANYHARNESS_MEMBER_CAPABILITY,
            }, body: JSON.stringify({ action: 'create', operationId: 'native-tool-call', assignment: 'work' }) });
            expect(await response.json()).toMatchObject({ status: 'unconfirmed', operationId: 'native-tool-call' });
            expect(forward).toHaveBeenCalledTimes(1);
        } finally { await channel.close(); }
    });
});
