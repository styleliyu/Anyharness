/**
 * Encapsulates Electron powerSaveBlocker (prevent-app-suspension while activeSessions > 0
 * and preventSleep !== false, releasing within <= 5s after activeSessions drops to 0)
 * and powerMonitor resume/network-recovery hook (NFR-1.2).
 */
class PowerGuard {
    constructor({ powerSaveBlocker = null, releaseDelayMs = 2000, log = () => {} } = {}) {
        this.powerSaveBlocker = powerSaveBlocker;
        this.releaseDelayMs = Math.max(0, Math.min(4500, releaseDelayMs));
        this.log = log;
        this.blockerId = null;
        this.releaseTimer = null;
        this.activeSessions = 0;
        this.preventSleep = true;
        this.detachResume = null;
    }

    isBlocking() {
        if (this.blockerId === null) return false;
        if (!this.powerSaveBlocker || typeof this.powerSaveBlocker.isStarted !== 'function') return true;
        return Boolean(this.powerSaveBlocker.isStarted(this.blockerId));
    }

    update({ activeSessions, preventSleep } = {}) {
        if (typeof activeSessions === 'number') this.activeSessions = Math.max(0, activeSessions);
        if (typeof preventSleep === 'boolean') this.preventSleep = preventSleep;

        const shouldBlock = this.preventSleep && this.activeSessions > 0;
        if (shouldBlock) {
            if (this.releaseTimer) {
                clearTimeout(this.releaseTimer);
                this.releaseTimer = null;
            }
            this.acquire();
            return this.status();
        }

        if (!this.preventSleep) {
            this.releaseNow();
            return this.status();
        }

        if (this.blockerId !== null && !this.releaseTimer) {
            if (this.releaseDelayMs === 0) {
                this.releaseNow();
            } else {
                this.releaseTimer = setTimeout(() => {
                    this.releaseTimer = null;
                    if (!this.preventSleep || this.activeSessions === 0) {
                        this.releaseNow();
                    }
                }, this.releaseDelayMs);
            }
        }
        return this.status();
    }

    acquire() {
        if (this.blockerId !== null) return;
        if (!this.powerSaveBlocker || typeof this.powerSaveBlocker.start !== 'function') return;
        try {
            this.blockerId = this.powerSaveBlocker.start('prevent-app-suspension');
            this.log({ source: 'desktop', level: 'info', text: `活跃任务防休眠已激活 (sessions=${this.activeSessions})` });
        } catch {
            this.blockerId = null;
        }
    }

    releaseNow() {
        if (this.releaseTimer) {
            clearTimeout(this.releaseTimer);
            this.releaseTimer = null;
        }
        if (this.blockerId === null) return;
        const id = this.blockerId;
        this.blockerId = null;
        if (this.powerSaveBlocker && typeof this.powerSaveBlocker.stop === 'function') {
            try {
                if (typeof this.powerSaveBlocker.isStarted !== 'function' || this.powerSaveBlocker.isStarted(id)) {
                    this.powerSaveBlocker.stop(id);
                }
            } catch { /* ignore */ }
        }
        this.log({ source: 'desktop', level: 'info', text: '活跃任务已归零，已释放防休眠锁' });
    }

    attachPowerMonitor(powerMonitor, onResume) {
        if (!powerMonitor || typeof powerMonitor.on !== 'function' || typeof onResume !== 'function') return;
        const handler = () => {
            this.log({ source: 'desktop', level: 'info', text: '检测到系统休眠唤醒，正在刷新局域网入口并重探通道…' });
            Promise.resolve(onResume()).catch(err => {
                this.log({ source: 'desktop', level: 'warn', text: `唤醒自愈探测异常：${err?.message || err}` });
            });
        };
        powerMonitor.on('resume', handler);
        this.detachResume = () => {
            try { powerMonitor.removeListener?.('resume', handler); } catch { /* ignore */ }
        };
    }

    stop() {
        this.releaseNow();
        if (this.detachResume) {
            this.detachResume();
            this.detachResume = null;
        }
    }

    status() {
        return {
            blocking: this.isBlocking(),
            blockerId: this.blockerId,
            activeSessions: this.activeSessions,
            preventSleep: this.preventSleep
        };
    }
}

module.exports = { PowerGuard };
