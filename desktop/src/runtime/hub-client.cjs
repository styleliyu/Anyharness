class HubClient {
    constructor({ getOrigin, getManagerToken, getJwt, setJwt, fetchImpl = fetch }) {
        this.getOrigin = getOrigin;
        this.getManagerToken = getManagerToken;
        this.getJwt = getJwt;
        this.setJwt = setJwt;
        this.fetchImpl = fetchImpl;
        this.refreshingManager = null;
    }

    async request(route, body, method) {
        const origin = this.getOrigin();
        const doFetch = () => this.fetchImpl(origin + route, {
            method: method ?? (body === undefined ? 'GET' : 'POST'),
            headers: {
                Authorization: `Bearer ${this.getJwt()}`,
                'Content-Type': 'application/json'
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(12_000)
        });

        let response = await doFetch();
        if (response.status === 401 && route !== '/api/manager/auth') {
            if (!this.refreshingManager) {
                this.refreshingManager = this.request('/api/manager/auth', { managerToken: this.getManagerToken() })
                    .then(result => { this.setJwt(result.token); })
                    .finally(() => { this.refreshingManager = null; });
            }
            await this.refreshingManager;
            response = await doFetch();
        }

        const result = response.headers.get('content-type')?.includes('application/json')
            ? await response.json()
            : await response.text();
        if (!response.ok) {
            const error = new Error(
                typeof result === 'string'
                    ? result
                    : typeof result.error === 'string'
                        ? result.error
                        : result.error?.message ?? `HTTP ${response.status}`
            );
            error.status = response.status;
            throw error;
        }
        return result;
    }

    async authenticateManager() {
        const result = await this.request('/api/manager/auth', { managerToken: this.getManagerToken() });
        this.setJwt(result.token);
        return result.token;
    }

    async checkHealth(timeoutMs = 1000) {
        const origin = this.getOrigin();
        if (!origin) return false;
        try {
            const response = await this.fetchImpl(`${origin}/health`, {
                signal: AbortSignal.timeout(timeoutMs)
            });
            return Boolean(response.ok);
        } catch {
            return false;
        }
    }
}

module.exports = { HubClient };
