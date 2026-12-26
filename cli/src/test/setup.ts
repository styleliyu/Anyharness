import { inject } from 'vitest'
import { createWorkerTempEnv } from './integrationEnv'

declare module 'vitest' {
    interface ProvidedContext {
        hapiTestHub: { port: number; token: string; tmpHome: string; bunExec: string }
    }
}

// Set these before the CLI configuration singleton is imported. The Vitest
// project scopes the credentials even when another run shares the temp root.
const config = inject('hapiTestHub')

// Registering upload RPCs sweeps stale hapi-blobs under os.tmpdir().
// Isolate it before application imports, even when two workers share the same Hub.
Object.assign(process.env, createWorkerTempEnv(config.tmpHome))
process.env.HAPI_API_URL = `http://127.0.0.1:${config.port}`
process.env.CLI_API_TOKEN = config.token
process.env.HAPI_HOME = config.tmpHome
process.env.HAPI_BUN_EXEC = config.bunExec
// The stress test starts 20 real CLI children. On slower/loaded machines their
// session webhooks can take longer than the production control-client default.
process.env.HAPI_RUNNER_HTTP_TIMEOUT ??= '60000'
// Keep heartbeat short so the version-mismatch test doesn't need to wait 60s
process.env.HAPI_RUNNER_HEARTBEAT_INTERVAL ??= '30000'
