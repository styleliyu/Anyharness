import fastify from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { HarnessManagedLaunch, HarnessRuntimeRequest, HarnessRuntimeResponse } from '@hapi/protocol';

const MemberCall = z.object({ action: z.enum(['create', 'inspect']),
    operationId: z.string().min(1).max(512).optional(), memberId: z.string().uuid().optional(),
    assignment: z.string().min(1).max(64000).optional() }).strict();

/** A run-scoped capability, never the CLI root token. No browser/CORS entry. */
export async function startManagedMemberChannel(launch: HarnessManagedLaunch,
    forward: (request: HarnessRuntimeRequest) => Promise<HarnessRuntimeResponse>) {
    const capability = randomBytes(32).toString('base64url');
    let executionId: string | null = null;
    let localId: string | undefined;
    let paused = true;
    const app = fastify({ logger: false, bodyLimit: 100_000, forceCloseConnections: true });
    app.post('/member', async (request, reply) => {
        const supplied = request.headers.authorization;
        const expected = `Bearer ${capability}`;
        const bytes = Buffer.from(typeof supplied === 'string' ? supplied : '');
        if (request.headers.origin !== undefined || bytes.length !== Buffer.byteLength(expected)
            || !timingSafeEqual(bytes, Buffer.from(expected))) return reply.code(403).send({ error: 'access_denied' });
        if (!executionId || paused || launch.role === 'worker') return reply.code(409).send({ error: 'member_control_paused' });
        const parsed = MemberCall.safeParse(request.body);
        if (!parsed.success || (parsed.data.action === 'create' && (!parsed.data.operationId || !parsed.data.assignment))) {
            return reply.code(400).send({ error: 'invalid_member_request' });
        }
        const input = parsed.data;
        const invocationId = localId;
        const execution = executionId;
        const operationId = input.operationId ? (input.operationId.startsWith(launch.runtimeId + ':') ? input.operationId : `${launch.runtimeId}:${input.operationId}`) : undefined;
        if (operationId && operationId.length > 512) return reply.code(400).send({ error: 'invalid_operation_identity' });
        try {
            let result = await forward({ taskId: launch.taskId, memberId: launch.memberId, runtimeId: launch.runtimeId,
                executionId: execution, localId: invocationId, action: input.action, operationId, targetMemberId: input.memberId, assignment: input.assignment });
            if (input.action === 'create') for (let attempt = 0; attempt < 30 && !paused; attempt++) {
                if (result.operation?.state === 'succeeded') break;
                await new Promise(resolve => setTimeout(resolve, 500));
                if (paused || !executionId) break;
                result = await forward({ taskId: launch.taskId, memberId: launch.memberId, runtimeId: launch.runtimeId,
                    executionId: execution, localId: invocationId, action: 'inspect', operationId });
            }
            return result;
        } catch {
            // A timed-out create may already have reserved a member. Give its
            // original identity back for inspect, never automatically recreate.
            return { status: 'unconfirmed', operationId: input.operationId, message: '请使用原 operationId 查询成员，不要重新创建' };
        }
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Member channel unavailable');
    return {
        env: { ANYHARNESS_MEMBER_URL: `http://127.0.0.1:${address.port}/member`, ANYHARNESS_MEMBER_CAPABILITY: capability },
        activate(id: string, invocationId?: string) { executionId = id; localId = invocationId; paused = false; },
        pause() { paused = true; },
        resume() { if (executionId) paused = false; },
        clear() { paused = true; executionId = null; localId = undefined; },
        close() { paused = true; executionId = null; return app.close(); },
    };
}

export const PI_MEMBER_TOOL_SOURCE = String.raw`
    if (process.env.ANYHARNESS_MEMBER_URL && process.env.ANYHARNESS_MEMBER_CAPABILITY) pi.registerTool({
        name: 'task_member', label: '任务成员',
        description: 'Create a persistent worker, inspect it, or wait for its result. To reuse an idle worker, pass its memberId with create. On an unconfirmed create, inspect its original operationId; never recreate automatically. Workers use the task worker model and the same project permissions.',
        parameters: Type.Object({ action: Type.Union([Type.Literal('create'), Type.Literal('inspect'), Type.Literal('wait')]),
            assignment: Type.Optional(Type.String()), memberId: Type.Optional(Type.String()), operationId: Type.Optional(Type.String()) }),
        async execute(toolCallId, params, signal) {
            if (params.action === 'wait' && !params.memberId) return { content: [{ type: 'text', text: 'wait 需要明确的 memberId；请先 inspect 查询成员。' }], details: {} };
            const call = async (action) => {
                const response = await fetch(process.env.ANYHARNESS_MEMBER_URL, { method: 'POST', signal,
                    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.ANYHARNESS_MEMBER_CAPABILITY },
                    body: JSON.stringify({ action, operationId: params.operationId ?? (params.action === 'create' ? toolCallId : undefined),
                        memberId: params.memberId, assignment: action === 'create' ? params.assignment : undefined }) });
                if (!response.ok) return { status: 'blocked', message: '成员通道暂不可用，未确认新的工作投递' };
                return response.json();
            };
            let result = await call(params.action === 'create' ? 'create' : 'inspect');
            if (params.action === 'wait') {
                while (result.members && !signal?.aborted) {
                    const member = result.members.find(item => item.memberId === params.memberId);
                    if (!member || member.executionState === 'settled' || member.executionState === 'unknown') break;
                    await new Promise((resolve, reject) => {
                        const abort = () => { clearTimeout(timer); reject(new Error('Member wait cancelled')); };
                        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, 1000);
                        signal?.addEventListener('abort', abort, { once: true });
                    });
                    result = await call('inspect');
                }
            }
            return { content: [{ type: 'text', text: JSON.stringify(result) }], details: {} };
        }
    });
`;
