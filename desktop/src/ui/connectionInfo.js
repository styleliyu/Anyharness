function endpoint(value, local) {
    if (typeof value !== 'string' || value.length > 2048) return '';
    try {
        const url = new URL(value);
        const allowed = url.protocol === 'https:' || (local && url.protocol === 'http:');
        if (!allowed || url.username || url.password || url.search || url.hash || url.pathname !== '/') return '';
        return url.origin;
    } catch {
        return '';
    }
}

export function connectionInfo(snapshot) {
    const running = snapshot?.phase === 'running';
    const lan = running ? endpoint(snapshot.lanUrl, true) : '';
    const remote = running ? endpoint(snapshot.publicUrl, false) : '';
    const summary = lan && remote ? '同一网络或外出时均可访问'
        : lan ? '手机需连接同一网络'
        : remote ? '可以远程访问' : '尚无可用连接';
    return { lan, remote, summary };
}

export function connectionReadings(snapshot, links = connectionInfo(snapshot)) {
    const lanProbe = links.lan && snapshot.lanProbe?.url === links.lan ? snapshot.lanProbe : null;
    const probe = links.remote && snapshot.endpointProbe?.url === links.remote ? snapshot.endpointProbe : null;
    const health = snapshot?.networkHealth;
    const selected = health?.activeChannel === 'lan' ? lanProbe : probe;
    const net = selected?.ok && selected.latencyMs === health?.bestLatencyMs && Number.isFinite(selected.latencyMs)
        ? health : null;
    return { lanProbe, probe, net };
}

export function probeSummary(probe, lanProbe, tunnelFailed) {
    const lines = [];
    if (lanProbe) lines.push(lanProbe.ok ? '局域网连接正常' : '局域网暂不可用，请确认电脑和手机在同一网络。');
    if (tunnelFailed) lines.push('远程连接启动失败，请检查隧道设置。');
    else if (probe) lines.push(probe.ok ? '远程连接正常' : '无法访问远程地址，请检查网络和远程连接设置。');
    return lines;
}

export function channelCheckFeedback(snapshot, result) {
    if (!snapshot || snapshot.phase === 'unavailable') return { message: '暂时无法读取服务状态，请稍后刷新。', error: true };
    if (snapshot.phase !== 'running') return { message: '服务尚未运行，启动后再检查网络。', error: true };
    const links = connectionInfo(snapshot);
    const channels = ['lan', 'remote'].filter(name => links[name]).map(name => {
        const probe = result?.[name];
        return probe?.url === links[name] ? probe : null;
    });
    if (!channels.length || channels.some(probe => !probe)) return { message: '网络检查失败，请稍后重试。', error: true };
    if (channels.every(probe => probe.ok === true)) return { message: '网络检查完成，当前连接正常。', error: false };
    const message = !channels.some(probe => probe.ok) ? '暂时无法连接，请检查网络设置。'
        : result.lan?.ok ? '局域网可用，远程连接暂不可用。' : '远程连接可用，局域网暂不可用。';
    return { message, error: true };
}
