import { state, sessionSourceKey } from './store.js';
import { bindAgentsEvents, closeAgentModal, renderAgentsPage } from './pages/agents.js';

// Keep the actual form structure and CSS, without copying a rendered tool list or its listeners.
function copyAgentMarkup(node) {
    const copy = node.cloneNode(false);
    if (['agent-primary-grid', 'agent-custom-acp-grid', 'health-strip-body', 'health-overall-text'].includes(node.id)) {
        return copy;
    }
    if (node.localName === 'input') copy.value = '';
    for (const child of node.childNodes) copy.append(copyAgentMarkup(child));
    return copy;
}

function sampleState() {
    const executable = 'synthetic-program.exe';
    const record = { id: 'dsh', executable, profile: 'sample', patch: 'sample.yml', hasExtraArgs: true };
    return {
        page: 'agents', openAgentMenu: null, editingAgentId: null,
        snapshot: { phase: 'stopped', config: {}, agentStartup: { dsh: record } },
        agents: [{ id: 'dsh', label: 'Sample tool', primary: true, found: true, credentialsReady: false, executable, version: '1.2.3' }],
        sessions: [], workspaces: [], agentDefaults: {}, capabilitiesCatalog: {}, agentDefaultsLoaded: true,
        agentDefaultsSource: null, capabilitiesCatalogLoaded: true,
        customAcpLoaded: true,
        customAcpAgents: [{
            id: 'sample', displayName: 'Sample ACP', command: 'private-launcher', args: ['--token', 'private-argument']
        }],
        diagnostics: { items: [{ id: 'agents', level: 'warn', ok: false, message: 'private-diagnostic' }] },
        healthExpanded: true, dshBridgeStatus: null
    };
}

// Called from the warm, isolated renderer. Keep the probe in one event-loop turn so refresh timers
// cannot observe the temporary state. No host lookups, program launches or writes are needed.
export async function checkAgentDialogs(doc = document) {
    if (doc !== document) return 'agent check requires the active renderer document';
    const win = doc.defaultView;
    const byId = id => doc.getElementById(id);
    const shell = doc.querySelector('.shell');
    const canvas = doc.querySelector('.canvas');
    const activePage = doc.querySelector('.page.active');
    const originals = ['page-agents', 'agent-modal', 'custom-acp-modal'].map(byId);
    if (!win || !shell || !canvas || !activePage || originals.some(node => !node)) return 'agent UI is not mounted';
    if (shell.inert || state.openAgentMenu || state.editingAgentId || doc.querySelector('.modal-backdrop:not(.hidden)')) {
        return 'agent check requires closed dialogs and menus';
    }

    const copies = originals.map(copyAgentMarkup);
    const [page, startup, custom] = copies;
    const focus = doc.activeElement;
    const scroll = [canvas.scrollLeft, canvas.scrollTop];
    const confirm = win.confirm;
    const sample = sampleState();
    const previous = new Map(Object.keys(sample).filter(key => Object.hasOwn(state, key)).map(key => [key, state[key]]));
    const prompts = [];
    let requestedHostAction = false;
    const deny = () => { requestedHostAction = true; };
    const commands = new Proxy({}, { get: () => deny });
    const key = (target, name, options = {}) => {
        const event = new win.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options });
        target.dispatchEvent(event);
        return event.defaultPrevented;
    };
    const trapped = (first, last) => {
        last.focus();
        if (!key(last, 'Tab') || doc.activeElement !== first) return false;
        return key(first, 'Tab', { shiftKey: true }) && doc.activeElement === last;
    };
    const leaked = text => ['private-launcher', 'private-argument', 'private-diagnostic'].some(value => text.includes(value));

    let phase = 'mount';
    try {
        win.confirm = message => { prompts.push(message); return false; };
        Object.assign(state, sample);
        originals.forEach((original, index) => original.replaceWith(copies[index]));
        activePage.classList.remove('active');
        page.classList.add('active');
        canvas.scrollTop = 0;
        bindAgentsEvents({ commands, refreshAll: deny, refreshAgentsAndDiagnostics: deny });
        renderAgentsPage(false);
        if (leaked(page.innerHTML)) return 'private agent material rendered in a card or accessible label';
        if (page.querySelector('details[data-technical][open]')) return 'agent technical details opened by default';
        const basic = page.cloneNode(true);
        basic.querySelectorAll('details[data-technical]').forEach(node => node.remove());
        if (basic.innerHTML.includes('synthetic-program.exe') || basic.innerHTML.includes('1.2.3')) {
            return 'agent program details visible before disclosure';
        }

        phase = 'keyboard menu';
        const trigger = byId('agent-menu-btn-dsh');
        const settings = byId('agent-menu-settings-dsh');
        trigger.focus();
        if (doc.activeElement !== trigger || !key(trigger, 'ArrowDown') || doc.activeElement !== settings ||
            trigger.getAttribute('aria-expanded') !== 'true') return 'agent menu failed to open from keyboard';
        key(settings, 'Escape');
        if (doc.activeElement !== trigger || trigger.getAttribute('aria-expanded') !== 'false') return 'agent menu lost its trigger';
        key(trigger, 'ArrowDown');
        // An untrusted Enter event cannot perform Chromium's native button activation.
        if (doc.activeElement !== settings || key(settings, 'Enter')) return 'agent settings activation was blocked';
        settings.click();

        phase = 'startup dialog';
        const program = byId('agent-exec-input');
        const save = byId('agent-modal-save');
        if (!shell.inert || startup.classList.contains('hidden') || doc.activeElement !== program) return 'startup focus not established';
        if (program.value !== 'synthetic-program.exe' || byId('agent-extra-args-note').classList.contains('hidden')) {
            return 'startup settings lost the hidden-argument warning';
        }
        if (!trapped(byId('agent-modal-close'), save)) return 'startup Tab boundary failed';
        if (!key(save, 'Enter', { repeat: true })) return 'startup repeated Enter was accepted';
        program.focus();
        program.value = 'replacement.exe';
        if (!key(program, 'Enter')) return 'startup input allowed implicit submission';
        key(program, 'Escape', { isComposing: true });
        if (doc.activeElement !== program || startup.classList.contains('hidden')) return 'input composition closed startup';
        sample.agents[0].version = '1.2.4';
        renderAgentsPage(false);
        if (trigger.isConnected || doc.activeElement !== program || program.value !== 'replacement.exe') {
            return 'background render disrupted startup editing';
        }
        save.click();
        byId('agent-reset-auto-btn').click();
        if (requestedHostAction || prompts.length !== 2 || startup.classList.contains('hidden')) {
            return 'startup change or reset bypassed cancellation';
        }
        key(program, 'Escape');
        if (shell.inert || !startup.classList.contains('hidden') || program.value ||
            doc.activeElement !== byId('agent-menu-btn-dsh')) return 'startup did not restore the replacement trigger';

        phase = 'custom tool dialog';
        const add = byId('add-custom-acp-btn');
        add.focus();
        add.click();
        const id = byId('custom-acp-id-input');
        const command = byId('custom-acp-cmd-input');
        const args = byId('custom-acp-args-input');
        const customSave = byId('custom-acp-modal-save');
        if (!shell.inert || doc.activeElement !== id || !trapped(byId('custom-acp-modal-close'), customSave)) {
            return 'custom tool focus or Tab boundary failed';
        }
        if (command.value || args.value || leaked(custom.innerHTML)) return 'custom tool exposed saved launch material';
        id.value = 'codex';
        customSave.click();
        const alert = byId('custom-acp-modal-feedback');
        if (!alert || alert.hidden || !alert.getClientRects().length || !alert.textContent || alert.getAttribute('role') !== 'alert' ||
            id.getAttribute('aria-errormessage') !== alert.id || id.getAttribute('aria-invalid') !== 'true' ||
            doc.activeElement !== id) return 'custom validation not announced on the invalid field';
        id.value = 'sample';
        id.dispatchEvent(new win.Event('input', { bubbles: true }));
        if (!alert.hidden || id.hasAttribute('aria-invalid')) return 'custom validation was not cleared';
        byId('custom-acp-name-input').value = 'Replacement';
        command.value = 'synthetic-tool';
        args.value = 'draft-argument';
        customSave.click();
        if (requestedHostAction || prompts.length !== 3 || leaked(prompts.join(' ')) || custom.classList.contains('hidden')) {
            return 'custom tool replacement bypassed cancellation';
        }
        command.focus();
        key(command, 'Escape');
        if (shell.inert || !custom.classList.contains('hidden') || command.value || args.value || doc.activeElement !== add) {
            return 'custom tool Escape did not clear and restore focus';
        }

        phase = 'program mismatch';
        state.snapshot.phase = 'running';
        state.snapshot.agentStartup.codex = { id: 'codex', executable: 'saved-copy.exe' };
        state.agents = [{ id: 'codex', label: 'Codex', primary: true, found: true, executable: 'other-copy.exe' }];
        state.agentDefaultsSource = sessionSourceKey();
        const internalId = JSON.stringify(['private-provider', 'sample']);
        state.agentDefaults.codex = { model: internalId, permissionMode: 'read-only' };
        state.capabilitiesCatalog.codex = { success: true, capabilities: {
            flavor: 'codex', models: [{ id: internalId, label: 'Sample model' }],
            permissionModes: [{ mode: 'read-only', tone: 'warning' }, { mode: 'yolo', tone: 'danger' }]
        } };
        renderAgentsPage(false);
        const repair = byId('agent-fix-codex');
        if (!repair?.getClientRects().length || page.innerHTML.includes('saved-copy.exe')) return 'missing program check action';
        repair.focus();
        repair.click();
        if (doc.activeElement !== program || program.value !== 'saved-copy.exe') return 'repair opened the wrong program';
        key(program, 'Escape');
        if (doc.activeElement !== repair || program.value) return 'program repair did not clear and restore focus';

        phase = 'new window permissions';
        const mode = byId('agent-permissionMode-codex');
        if (mode?.disabled || mode?.value !== 'read-only' || mode.options.length !== 2 ||
            byId('agent-model-codex')?.selectedOptions[0]?.textContent !== 'Sample model' ||
            page.innerHTML.includes('private-provider')) return 'agent defaults mismatch';
        mode.value = 'yolo';
        mode.dispatchEvent(new win.Event('change', { bubbles: true }));
        if (mode.value !== 'read-only' || prompts.length !== 4 || !prompts.at(-1).includes('无需逐次确认')) {
            return 'cancelled permission change did not restore the previous mode';
        }
        return requestedHostAction ? 'unexpected agent host operation' : '';
    } catch {
        return 'agent dialog check interrupted during ' + phase;
    } finally {
        if (startup.isConnected && !startup.classList.contains('hidden')) closeAgentModal();
        if (custom.isConnected && !custom.classList.contains('hidden')) byId('custom-acp-modal-cancel').click();
        win.confirm = confirm;
        shell.inert = false;
        copies.forEach((copy, index) => { if (copy.isConnected) copy.replaceWith(originals[index]); });
        activePage.classList.add('active');
        for (const key of Object.keys(sample)) {
            if (previous.has(key)) state[key] = previous.get(key);
            else delete state[key];
        }
        if (focus?.isConnected) focus.focus({ preventScroll: true });
        [canvas.scrollLeft, canvas.scrollTop] = scroll;
    }
}
