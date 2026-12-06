const { resolveFetchForUrl } = require('../health/endpoint-probe.cjs');

function isManagerRoute(route) {
    return route === '/api/manager/auth'
        || route.startsWith('/api/manager/')
        || route.startsWith('/api/host/')
        || route === '/api/pairing-grants'
        || route.startsWith('/api/pairing-grants/')
        || route === '/api/access-devices'
        || route.startsWith('/api/access-devices/');
}

class HubClient {
    constructor({ getOrigin, getManagerOrigin, getManagerToken, getJwt, setJwt, fetchImpl = fetch }) {
        this.getOrigin = getOrigin;
        this.getManagerOrigin = getManagerOrigin || getOrigin;
        this.getManagerToken = getManagerToken;
        this.getJwt = getJwt;
        this.setJwt = setJwt;
        this.fetchImpl = fetchImpl;
        this.refreshingManager = null;
    }

    resolveOriginFor(route) {
        if (isManagerRoute(route)) {
            return this.getManagerOrigin() || this.getOrigin();
        }
        return this.getOrigin();
    }

    async request(route, body, method) {
        const origin = this.resolveOriginFor(route);
        const doFetch = () => {
            const url = origin + route;
            const activeFetch = resolveFetchForUrl(url, this.fetchImpl);
            return activeFetch(url, {
                method: method ?? (body === undefined ? 'GET' : 'POST'),
                headers: {
                    Authorization: `Bearer ${this.getJwt()}`,
                    'Content-Type': 'application/json'
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: AbortSignal.timeout(12_000)
            });
        };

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
            const url = `${origin}/health`;
            const activeFetch = resolveFetchForUrl(url, this.fetchImpl);
            const response = await activeFetch(url, {
                signal: AbortSignal.timeout(timeoutMs)
            });
            return Boolean(response.ok);
        } catch {
            return false;
        }
    }
}

module.exports = { HubClient, isManagerRoute };
