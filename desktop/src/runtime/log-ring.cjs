const { redactLogLine } = require('./process-runner.cjs');

const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_BATCH_INTERVAL_MS = 150;

function inferLevel(text) {
    const raw = String(text ?? '');
    if (/\b(?:error|fatal|exception|failed|crash|err_)\b|失败|异常|崩溃/i.test(raw)) return 'error';
    if (/\b(?:warn|warning|timeout|retry|degraded|backoff|dropping)\b|警告|超时|重试|降级/i.test(raw)) return 'warn';
    return 'info';
}

/**
 * Fixed-capacity structured redacted ring buffer (NFR-1.1: hard cap 1,000 entries,
 * 150ms throttled IPC batching, 100% RL-2 secret redaction).
 */
class LogRing {
    constructor({ maxEntries = DEFAULT_MAX_ENTRIES, batchIntervalMs = DEFAULT_BATCH_INTERVAL_MS, getSecrets = () => [] } = {}) {
        this.maxEntries = Math.max(10, maxEntries);
        this.batchIntervalMs = Math.max(20, batchIntervalMs);
        this.getSecrets = getSecrets;
        this.entries = [];
        this.nextId = 1;
        this.listeners = new Set();
        this.pendingBatch = [];
        this.flushTimer = null;
    }

    push(input, opts = {}) {
        const isObj = input && typeof input === 'object';
        const rawText = isObj ? String(input.text ?? '') : String(input ?? '');
        if (!rawText.trim()) return null;

        const secrets = [...(this.getSecrets() || []), ...(opts.secrets || [])];
        const text = redactLogLine(rawText, secrets);
        const source = (isObj ? input.source : opts.source) || 'desktop';
        const agent = (isObj ? input.agent : opts.agent) || undefined;
        const level = (isObj ? input.level : opts.level) || inferLevel(text);

        const entry = {
            id: this.nextId++,
            ts: Date.now(),
            source,
            ...(agent ? { agent } : {}),
            level,
            text
        };

        this.entries.push(entry);
        if (this.entries.length > this.maxEntries) {
            this.entries.splice(0, this.entries.length - this.maxEntries);
        }

        if (this.listeners.size > 0) {
            this.pendingBatch.push(entry);
            this.scheduleFlush();
        }
        return entry;
    }

    scheduleFlush() {
        if (this.flushTimer) return;
        this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            this.flushNow();
        }, this.batchIntervalMs);
    }

    flushNow() {
        if (!this.pendingBatch.length) return;
        const batch = this.pendingBatch.splice(0);
        for (const listener of this.listeners) {
            try { listener(batch); } catch { /* ignore */ }
        }
    }

    subscribeBatch(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
            if (this.listeners.size === 0 && this.flushTimer) {
                clearTimeout(this.flushTimer);
                this.flushTimer = null;
                this.pendingBatch = [];
            }
        };
    }

    query({ source = 'all', level = 'all', keyword = '', limit = 400 } = {}) {
        const kw = String(keyword ?? '').trim().toLowerCase();
        const filtered = this.entries.filter(entry => {
            if (source && source !== 'all' && entry.source !== source) return false;
            if (level && level !== 'all') {
                if (level === 'warn' && entry.level !== 'warn' && entry.level !== 'error') return false;
                if (level === 'error' && entry.level !== 'error') return false;
            }
            if (kw && !entry.text.toLowerCase().includes(kw) && !entry.source.toLowerCase().includes(kw)) return false;
            return true;
        });
        return limit > 0 ? filtered.slice(-limit) : filtered;
    }

    tailLines(limit = 120) {
        return this.entries.slice(-limit).map(e => `[${e.source}:${e.level}] ${e.text}`);
    }

    exportRedactedBundle(meta = {}) {
        const secrets = this.getSecrets() || [];
        const payload = {
            exportedAt: new Date().toISOString(),
            ...meta,
            recentLogs: this.entries.slice(-200)
        };
        return redactLogLine(JSON.stringify(payload, null, 2), secrets);
    }

    stop() {
        if (this.flushTimer) {
            clearTimeout(this.flushTimer);
            this.flushTimer = null;
        }
        this.pendingBatch = [];
        this.listeners.clear();
    }
}

module.exports = { LogRing, inferLevel };
