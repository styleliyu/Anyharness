import { $, api, showToast } from '../store.js';
import { activityDuration, selectActivity } from './activityReport.js';

const MAX_LENGTH = 32_768;
const localTime = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: '2-digit', timeZoneName: 'shortOffset', hour12: false
});

function shareableTitle(row) {
    if (row.generatedTitle) return '';
    const title = row.title?.trim();
    if (!title || title.length > 120) return '';
    const checked = title.replace(/\b\d{4}\/\d{1,2}\/\d{1,2}\b/g, 'date');
    if (!/^[\p{L}\p{M}\p{N} ._()+！!?？,。，、·「」【】（）‘’“”\-]+$/u.test(checked)) return '';
    const name = title.toLowerCase();
    const id = row.id.toLowerCase();
    const folder = row.path?.split(/[\\/]/).filter(Boolean).at(-1);
    if (name === '窗口 ' + id.slice(0, 8) || name === folder?.toLowerCase()) return '';
    if ([id, row.machineName?.toLowerCase()].some(value => value && (name === value
        || ((value.length >= 8 || (value.length >= 3 && /[._:-]/.test(value))) && name.includes(value))))) return '';
    if (/(?:^|\s)-{1,2}\w|\b(?:git|npm|bun|npx|yarn|pnpm|node|python3?|powershell|pwsh|cmd|bash|curl|echo|rm|make|docker|adb)\s+\S/i.test(title)) return '';
    if (/(?:token|password|api[_ -]?key|secret|bearer|密码|令牌|密钥|私钥|[a-z0-9_-]{24,})/i.test(title)) return '';
    return title;
}

function stats(row) {
    return `执行 ${activityDuration(row.activeMs)} · 等待 ${activityDuration(row.waitMs)} · ${row.turnCount} 轮`;
}

function buildPreview(scope, includeTitles) {
    const { report, search } = scope;
    const { rows, totals, orderLabel } = selectActivity(report, search, scope);
    if (!rows.length) return null;
    const lines = [
        'AnyHarness 执行回顾',
        `${localTime.format(report.since)} 至 ${localTime.format(report.until)}`,
        `${rows.length} 个窗口 · ${stats(totals)}`,
        '按窗口累计，执行已扣除有记录的等待。' + orderLabel + '。',
        ''
    ];
    let omitted = 0;
    rows.forEach((row, index) => {
        const title = includeTitles ? shareableTitle(row) : '';
        if (includeTitles && !title && !row.generatedTitle) omitted++;
        lines.push(`窗口 ${index + 1}${title ? ' · ' + title : ''} · ${stats(row)}`);
    });
    const text = lines.join('\n');
    const tooLong = text.length > MAX_LENGTH;
    const scopeNote = scope.directoryId ? '仅统计所选目录。' : '';
    const note = tooLong ? '摘要超出长度上限，请缩小筛选范围或取消包含标题。'
        : scopeNote + `包含全部匹配页的 ${rows.length} 个窗口。` + (omitted ? `已隐藏 ${omitted} 个可能含敏感信息的标题。` : '');
    return { scope, includeTitles, text: tooLong ? '' : text, note, pending: false };
}

export class Handoff {
    preview = null;

    constructor(readScope, writeText, saveText) {
        this.readScope = readScope;
        this.writeText = writeText;
        this.saveText = saveText;
    }

    open() {
        const scope = this.readScope();
        this.preview = scope && buildPreview({ ...scope }, false);
    }

    isCurrent() {
        const previous = this.preview?.scope;
        const now = this.readScope();
        return Boolean(previous && now && Object.keys(previous).length === Object.keys(now).length &&
            Object.keys(previous).every(key => previous[key] === now[key]));
    }

    setTitles(checked) {
        if (!this.isCurrent() || this.preview.pending) return;
        this.preview = buildPreview(this.preview.scope, checked);
    }

    async transfer(displayedText, write) {
        const preview = this.preview;
        if (!preview?.text || preview.pending || !this.isCurrent() || preview.text !== displayedText) return null;
        if (buildPreview(preview.scope, preview.includeTitles)?.text !== displayedText) return null;
        preview.pending = true;
        try {
            const result = await write(preview.text);
            return this.preview === preview && this.isCurrent() ? result : null;
        } catch {
            return null;
        } finally {
            preview.pending = false;
        }
    }

    async confirm(displayedText) {
        const result = await this.transfer(displayedText, this.writeText);
        return result?.copied === true;
    }

    async save(displayedText) {
        const result = await this.transfer(displayedText, this.saveText);
        if (result?.cancelled === true) return 'cancelled';
        if (result?.exists === true) return 'exists';
        return result?.saved === true ? 'saved' : 'failed';
    }
}

export function bindHandoff(readScope, commands = api) {
    const session = new Handoff(readScope, text => commands['copy-text'](text), text => commands['save-handoff'](text));
    const backdrop = $('handoff-modal');
    const shell = document.querySelector('.shell');
    const field = $('handoff-text');
    const titles = $('handoff-titles');
    const confirm = $('handoff-copy');
    const save = $('handoff-save');
    const cancel = $('handoff-cancel');
    const dismiss = $('handoff-close');
    const note = $('handoff-note');

    function updateControls(pendingButton = null) {
        const pending = Boolean(pendingButton);
        cancel.disabled = dismiss.disabled = pending;
        titles.disabled = pending || !session.preview;
        for (const button of [save, confirm]) {
            button.disabled = pending || !session.preview?.text;
            button.setAttribute('aria-busy', String(button === pendingButton));
        }
    }

    function render() {
        const preview = session.preview;
        field.value = preview.text;
        field.scrollTop = 0;
        titles.checked = preview.includeTitles;
        updateControls();
        note.textContent = preview.note;
    }

    function open() {
        if (session.preview || shell.inert) return;
        session.open();
        if (!session.preview) return;
        render();
        shell.inert = true;
        backdrop.classList.remove('hidden');
        field.focus();
    }

    function close(restore = true) {
        if (!session.preview || (restore && session.preview.pending)) return;
        session.preview = null;
        backdrop.classList.add('hidden');
        shell.inert = false;
        field.value = '';
        titles.checked = false;
        updateControls();
        note.textContent = '';
        if (restore) $('review-handoff')?.focus({ preventScroll: true });
    }

    function invalidate() {
        if (session.preview && !session.isCurrent()) close(false);
    }

    cancel.addEventListener('click', () => close());
    dismiss.addEventListener('click', () => close());
    backdrop.addEventListener('click', event => {
        if (event.target === backdrop) close();
    });
    backdrop.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        if (event.repeat && ['Enter', ' ', 'Escape'].includes(event.key)) {
            event.preventDefault();
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            return close();
        }
        if (event.key !== 'Tab') return;
        const focusable = backdrop.querySelectorAll('button:enabled, input:enabled, textarea');
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        }
    });
    field.addEventListener('copy', event => {
        event.preventDefault();
        if (field.value && !session.preview?.pending) note.textContent = '请点「确认复制」复制完整摘要。';
    });
    titles.addEventListener('change', () => {
        if (!session.isCurrent()) return close(false);
        if (session.preview.pending) {
            titles.checked = session.preview.includeTitles;
            return;
        }
        session.setTitles(titles.checked);
        render();
    });

    async function submit(button) {
        if (!session.isCurrent()) return close(false);
        const preview = session.preview;
        if (preview.pending || !preview.text) return;
        if (field.value !== preview.text || titles.checked !== preview.includeTitles) {
            render();
            note.textContent = '预览已更新，请重新核对摘要。';
            field.focus();
            return;
        }
        const saving = button === save;
        if (document.activeElement === button) field.focus({ preventScroll: true });
        updateControls(button);
        note.textContent = saving ? '请选择保存位置。' : '正在复制…';
        const result = await (saving ? session.save(field.value) : session.confirm(field.value));
        if (session.preview !== preview) return;
        if (!session.isCurrent()) return close(false);
        if (result === true || result === 'saved') {
            close();
            showToast(saving ? '已保存交接摘要' : '已复制交接摘要');
            return;
        }
        updateControls();
        if (result === 'cancelled') note.textContent = '已取消保存。' + preview.note;
        else if (result === 'exists') note.textContent = '该文件已存在，请另选文件名或位置。';
        else note.textContent = saving ? '无法保存，请选择可写入的文件夹后重试。' : '无法复制，请重新核对摘要后重试。';
        button.focus();
    }
    save.addEventListener('click', () => submit(save));
    confirm.addEventListener('click', () => submit(confirm));
    return { open, close, invalidate };
}
