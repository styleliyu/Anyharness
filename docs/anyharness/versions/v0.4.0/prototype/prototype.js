const projects = [
    { id: "harness", name: "AnyHarness", icon: "AH", path: "D:/Work/AnyHarness", git: true },
    { id: "gas", name: "GasCheck", icon: "GC", path: "D:/Work/GasCheck", git: true },
    { id: "notes", name: "Lab Notes", icon: "LN", path: "D:/Work/Lab Notes", git: false },
];

const examples = [
    { id: "approval", project: "harness", title: "修复重连后的消息重复", state: "action", request: true, trail: "请求运行回归测试", prompt: "修复 Android 重连后偶发的重复消息，并补一次回归测试。" },
    { id: "review", project: "gas", title: "修正 DAT 导入错误提示", state: "review", result: 1, trail: "2 个文件改动 · 8 项检查通过", prompt: "提示用户选择 Float.DAT 或 Tagname.DAT，避免选到无记录的文件。" },
    { id: "import", project: "harness", title: "整理旧会话的导入入口", state: "running", trail: "正在读取历史会话", prompt: "检查旧会话的导入流程，给出整理方案。" },
    { id: "notes", project: "notes", title: "整理实验记录目录", state: "running", trail: "正在检查文件名", prompt: "统一实验记录的文件名，保留原内容。", current: true },
];

const groups = [
    ["action", "等我处理"],
    ["review", "待验收"],
    ["running", "进行中"],
    ["done", "最近完成"],
];
const statuses = { action: "待审批", review: "待验收", running: "进行中", done: "已完成" };
const view = {
    screen: "work", returnTo: "work", hostReturn: "work", filter: "all", project: null,
    task: null, watchedTask: null, tab: "conversation", file: "source", offline: false, tasks: structuredClone(examples),
    draft: { project: "", prompt: "", current: false }, followUps: new Map(), feedback: "",
};
const app = document.querySelector("#app");

function safe(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
}

const projectById = id => projects.find(project => project.id === id);
const currentTask = () => view.tasks.find(task => task.id === view.task);
const locationOf = task => task.current ? projectById(task.project).path : `D:/Workspaces/${task.project}/${task.id}`;

function chip(text, kind = "") {
    return `<span class="chip ${kind}">${text}</span>`;
}

function hostButton() {
    return `<button type="button" class="chip ${view.offline ? "offline" : "online"}" data-action="host">${view.offline ? "电脑不可达" : "工作电脑在线"}</button>`;
}

function projectIcon(project) {
    return `<span class="project-icon ${project.id}" aria-hidden="true">${project.icon}</span>`;
}

function button(label, action, style = "", attrs = "") {
    return `<button type="button" class="button ${style}" data-action="${action}" ${attrs}>${label}</button>`;
}

function nav(label, action, selected, style) {
    return `<button type="button" class="${style}" data-action="${action}" ${selected ? 'aria-current="page"' : ""}>${label}</button>`;
}

function heading(title, description = "") {
    return `<header class="heading"><div><h2 tabindex="-1">${title}</h2>${description ? `<p class="secondary">${description}</p>` : ""}</div></header>`;
}

function taskRow(task) {
    const project = projectById(task.project);
    return `<button type="button" class="task-row ${task.state === "action" ? "priority" : ""}" data-task="${task.id}">
        ${projectIcon(project)}<span><span class="row-title">${safe(task.title)}</span>
        <span class="row-sub">${project.name} · ${task.trail}</span></span><span class="chevron" aria-hidden="true">›</span>
    </button>`;
}

function work() {
    const filters = [["all", "全部"], ...groups.slice(0, 3)];
    const visible = view.filter === "all" ? groups : groups.filter(([key]) => key === view.filter);
    const sections = visible.map(([key, label]) => {
        const tasks = view.tasks.filter(task => task.state === key);
        if (!tasks.length) return "";
        return `<section class="section"><h3>${label} <span>${tasks.length}</span></h3>${tasks.map(taskRow).join("")}</section>`;
    }).join("");
    const actions = view.tasks.filter(task => task.state === "action").length;
    const reviews = view.tasks.filter(task => task.state === "review").length;
    return `${heading("工作", `${actions} 件等你处理 · ${reviews} 件待验收`)}
        <div class="filters" role="group" aria-label="筛选工作">${filters.map(([key, label]) =>
            `<button type="button" data-filter="${key}" aria-pressed="${view.filter === key}">${label}</button>`).join("")}</div>
        ${sections || '<p class="empty">这里暂时没有任务。</p>'}`;
}

function projectList() {
    const project = projectById(view.project);
    if (project) {
        const rows = view.tasks.filter(task => task.project === project.id).map(taskRow).join("");
        return `<button type="button" class="link back" data-action="projects">← 所有项目</button>
            ${heading(project.name, project.path)}
            ${button("＋ 新任务", "compose", "primary", `data-project="${project.id}"`)}
            <section class="section">${rows || '<p class="empty">还没有任务。</p>'}</section>`;
    }
    return `${heading("项目", "工作电脑上的项目")}
        ${projects.map(item => `<button type="button" class="task-row" data-project="${item.id}">
            ${projectIcon(item)}<span><span class="row-title">${item.name}</span>
            <span class="row-sub">${item.path}</span></span><span class="chevron" aria-hidden="true">›</span>
        </button>`).join("")}`;
}

function compose() {
    const project = projectById(view.draft.project);
    const current = !project?.git || view.draft.current;
    const path = project ? current ? project.path : `${project.path} · 新建独立 worktree` : "选好项目后显示实际运行位置";
    return `<button type="button" class="link back" data-action="back">← 返回</button>
        ${heading("新任务")}
        <form id="new-task">
            <label class="field">项目<select required name="project"><option value="">选择项目</option>
                ${projects.map(item => `<option value="${item.id}" ${item.id === view.draft.project ? "selected" : ""}>${item.name}</option>`).join("")}
            </select></label>
            <label class="field">要做什么<textarea required name="prompt" placeholder="例如，修复 Android 重连时出现的重复消息">${safe(view.draft.prompt)}</textarea></label>
            <div class="panel execution"><h3>将在工作电脑执行</h3><p>受管 Pi · GPT-5.4（项目默认）</p><small class="mono">${path}</small>
                ${project && current ? '<small>会在你当前目录操作，差异可能包含其他改动。</small>' : ""}</div>
            ${project?.git ? `<details ${view.draft.current ? "open" : ""}><summary>更改工作区</summary>
                <label class="field">运行位置<select name="workspace"><option value="isolated">独立工作区 · 从当前提交开始</option>
                <option value="current" ${view.draft.current ? "selected" : ""}>使用当前目录</option></select></label>
                <p class="secondary">独立工作区不包含原目录的未提交改动。</p></details>` : ""}
            ${view.offline ? '<p class="status-line">电脑暂不可达。回到这里后可主动发送草稿。</p>' : ""}
        </form>`;
}

function requestCard(task) {
    return `<section class="panel request" tabindex="-1" aria-label="审批请求"><h3>Agent 请求运行测试</h3>
        <p>主 Agent 想运行消息同步回归测试。授权仅用于这一条命令。</p><pre class="command">bun run test:hub -- messages</pre>
        <p class="secondary mono">${locationOf(task)}</p>
        <div class="actions">${button("允许这一次", "approve", "primary", view.offline ? "disabled" : "")}
        ${button("拒绝", "deny", "", view.offline ? "disabled" : "")}</div></section>`;
}

function conversation(task) {
    const feedback = task.followUp ? `<section class="panel prompt"><h3>补充要求</h3><p>${safe(task.followUp)}</p></section>` : "";
    return `<section class="panel prompt"><h3>你的任务</h3><p>${safe(task.prompt)}</p></section>
        ${feedback}
        ${task.request && task.state === "action" ? requestCard(task) : `<p class="status-line">${task.trail}</p>`}
        <form id="follow-up"><label class="field compact">补充要求
        <textarea required name="message" placeholder="补充给正在处理这项任务的 Agent">${safe(view.followUps.get(task.id))}</textarea></label>
        <div class="actions"><button class="button" type="submit" ${view.offline ? "disabled" : ""}>发送补充</button></div></form>`;
}

function diff(task) {
    const detail = task.result === 2 ? "文件无可用记录。请选择 Float.DAT 或 Tagname.DAT" : "请选择 Float.DAT 或 Tagname.DAT";
    const files = [["source", "replay.ts"], ["test", "replay-import.test.ts"]];
    const isTest = view.file === "test";
    const content = isTest
        ? '<span> it("explains empty replay sources", () => {</span><span class="add">+  expect(importReplay(empty)).toContain("Float.DAT");</span><span> });</span>'
        : `<span> if (!source.recordCount) {</span><span class="del">−  return "无法打开数据文件";</span><span class="add">+  return "${detail}";</span><span> }</span>`;
    return `<div class="filters files" role="group" aria-label="选择变更文件">${files.map(([key, label]) =>
        `<button type="button" data-file="${key}" aria-pressed="${view.file === key}">${label}</button>`).join("")}</div>
        <figure class="diff"><figcaption class="diff-head mono">${isTest ? "tests/replay-import.test.ts" : "src/import/replay.ts"}</figcaption>
        <pre tabindex="0" aria-label="代码差异">${content}</pre></figure>`;
}

function result(task) {
    if (!task.result) return '<p class="empty">目前没有可验收的结果。执行结束后，这里会显示能取得的改动与检查。</p>';
    return `<section class="panel result"><h3>${task.result === 2 ? "返工后的导入提示" : "导入提示已更新"}</h3><p>识别空数据文件，引导用户选择可读的回放文件。</p>
        <div class="evidence">${chip("8 项检查通过", "online")}${chip("2 个文件有变更")}</div>
        <p class="secondary">独立工作区 · 基准 7a0c2d1 · 结果 ${task.result}</p></section>
        <section class="section"><h3>检查记录 <span>退出码 0</span></h3><p class="status-line mono">bun test replay-import.test.ts</p></section>
        <section class="section"><h3>文件差异</h3>${diff(task)}</section>
        ${task.state === "done" ? '<p class="status-line">这个结果已验收。代码仍在原工作区。</p>' : ""}
        ${task.state === "running" ? '<p class="status-line">上一轮结果 · 新一轮正在处理。</p>' : ""}`;
}

function taskPage(task) {
    const project = projectById(task.project);
    const watched = task.id === view.watchedTask;
    return `<div class="task-toolbar"><button type="button" class="link back" data-action="back">← 返回列表</button>
        <button type="button" class="link watch-toggle" data-action="watch" aria-pressed="${watched}">${watched ? "取消关注" : "关注任务"}</button></div>
        <header class="task-title"><div class="pathline"><span>${project.name}</span>${chip(statuses[task.state], task.state)}</div>
        <h2 tabindex="-1">${safe(task.title)}</h2><p class="status-line mono">${locationOf(task)}</p></header>
        <div class="tabs" role="group" aria-label="任务页面">
            <button type="button" data-tab="conversation" aria-pressed="${view.tab === "conversation"}">对话</button>
            <button type="button" data-tab="result" aria-pressed="${view.tab === "result"}">结果</button>
        </div>${view.tab === "result" ? result(task) : conversation(task)}`;
}

function hostPage() {
    return `<button type="button" class="link back" data-action="back">← 返回</button>
        ${heading("工作电脑", "Windows · 1 台已配对手机")}
        <section class="panel"><h3>连接</h3><p>${view.offline ? "电脑暂不可达。读取的是上次同步记录。" : "电脑可达 · 受管 Pi 可用"}</p></section>
        <section class="panel"><h3>项目与模型</h3><p>3 个项目 · 已配置默认模型</p></section>`;
}

function content() {
    const pages = { work, projects: projectList, compose, task: () => taskPage(currentTask()), host: hostPage };
    const offline = view.offline ? '<p class="notice">电脑暂不可达 · 上次同步 14:26</p>' : "";
    return `<div class="content">${offline}${pages[view.screen]()}${view.feedback ? `<p class="status-line">${view.feedback}</p>` : ""}</div>`;
}

function render(focus = false) {
    const task = currentTask();
    const showReviewActions = view.screen === "task" && view.tab === "result" && task.result;
    const review = view.tasks.find(item => item.id === "review");
    document.querySelector("#deliver").hidden = !review.followUp || review.state !== "running" || review.result > 1 || view.offline;
    const preview = document.querySelector("#watch-preview");
    const watched = view.tasks.find(item => item.id === view.watchedTask);
    preview.hidden = !watched;
    preview.innerHTML = watched ? `<button type="button" class="button watch-preview" data-action="open-watch">
        <span><span class="row-title">关注提醒 · 模拟</span>
        <span class="row-sub">${view.offline ? "连接中断 · 上次同步 14:26" : statuses[watched.state]}</span></span>
        <span aria-hidden="true">↗</span></button>` : "";
    const workNav = nav("工作", "work", view.screen === "work", "nav-btn");
    const projectNav = nav("项目", "projects", view.screen === "projects", "nav-btn");
    app.innerHTML = `<div class="shell">
        <header class="mobile-head"><strong>AnyHarness</strong>${hostButton()}</header>
        <div class="scroll">${content()}</div>
        ${["work", "projects"].includes(view.screen) ? `<nav class="dock" aria-label="主导航">${workNav}${projectNav}${button("＋ 新任务", "compose", "primary")}</nav>` : ""}
        ${view.screen === "compose" ? `<div class="dock compose-actions">
            ${button("先存草稿", "save-draft")}
            <button class="button primary" type="submit" form="new-task" ${view.offline ? "disabled" : ""}>发送任务</button>
        </div>` : ""}
        ${showReviewActions ? `<div class="dock review-actions">
            ${task.state === "review" ? button("标记完成", "complete", "primary", view.offline ? "disabled" : "") : ""}
            ${button("要求修改", "revise")}</div>` : ""}
        </div>`;
    if (focus) app.querySelector("h2")?.focus({ preventScroll: true });
    document.querySelector("#announcement").textContent = view.feedback;
}

function navigate(screen) {
    if (["work", "projects"].includes(view.screen)) view.returnTo = view.screen;
    view.screen = screen;
    view.feedback = "";
}

function openTask(id, tab) {
    navigate("task");
    if (view.task !== id) view.file = "source";
    view.task = id;
    view.tab = tab ?? (["review", "done"].includes(currentTask().state) ? "result" : "conversation");
}

function actionFor(action, element) {
    const task = currentTask();
    switch (action) {
        case "projects":
            navigate("projects");
            view.project = null;
            break;
        case "work":
            navigate(action);
            break;
        case "host":
            view.hostReturn = view.screen;
            navigate(action);
            break;
        case "compose":
            navigate("compose");
            if (element.dataset.project || !view.draft.project) view.draft.project = element.dataset.project ?? view.project ?? "";
            break;
        case "save-draft":
            navigate(view.returnTo);
            view.feedback = "草稿已保存在本次原型会话。";
            break;
        case "back":
            navigate(view.screen === "host" ? view.hostReturn : view.returnTo);
            break;
        case "approve":
        case "deny":
            if (view.offline || task.state !== "action") break;
            task.state = "running";
            task.trail = action === "approve" ? "电脑已确认 · 正在运行测试" : "电脑已确认拒绝 · Agent 正在调整";
            view.feedback = action === "approve" ? "已放行示例请求。" : "已拒绝示例请求。";
            break;
        case "complete":
            if (view.offline || task.state !== "review") break;
            task.state = "done";
            task.trail = "当前结果已验收";
            view.feedback = "已标记当前结果完成。";
            break;
        case "revise":
            view.tab = "conversation";
            return "textarea";
        case "watch":
            view.watchedTask = view.watchedTask === task.id ? null : task.id;
            return ".watch-toggle";
        case "open-watch":
            if (view.watchedTask) {
                openTask(view.watchedTask);
                if (currentTask().state === "action") return ".request";
            }
            break;
    }
}

document.addEventListener("click", event => {
    const element = event.target.closest("button");
    if (!element) return;
    const { jump, project, action, task, filter, tab, file } = element.dataset;
    let focus = "";
    if (jump === "approval" || jump === "review") openTask(jump, jump === "review" ? "result" : "conversation");
    else if (jump === "home") navigate("work");
    else if (jump === "compose") actionFor("compose", element);
    else if (action) focus = actionFor(action, element);
    else if (project) { navigate("projects"); view.project = project; }
    else if (task) openTask(task);
    else if (filter) view.filter = filter;
    else if (tab) { view.tab = tab; view.feedback = ""; }
    else if (file) view.file = file;
    else if (element.id === "deliver") {
        const review = view.tasks.find(item => item.id === "review");
        review.result += 1;
        review.state = "review";
        review.trail = "返工结果已就绪 · 8 项检查通过";
        openTask(review.id, "result");
    }
    else if (element.id === "reset") {
        view.tasks = structuredClone(examples);
        view.draft = { project: "", prompt: "", current: false };
        view.followUps.clear();
        view.offline = false;
        view.filter = "all";
        view.project = null;
        view.task = null;
        view.watchedTask = null;
        document.querySelector("#offline").checked = false;
        navigate("work");
    } else return;
    render(Boolean(jump || project || (action && !focus) || task));
    if (focus) app.querySelector(focus)?.focus();
    if (filter) app.querySelector(`[data-filter="${filter}"]`)?.focus();
    if (tab) app.querySelector(`[data-tab="${tab}"]`)?.focus();
    if (file) app.querySelector(`[data-file="${file}"]`)?.focus();
});

document.addEventListener("change", event => {
    const field = event.target;
    if (field.id === "offline") view.offline = field.checked;
    else if (field.name === "project") {
        view.draft.project = field.value;
        view.draft.current = false;
    } else if (field.name === "workspace") view.draft.current = field.value === "current";
    else return;
    render();
    if (field.name) app.querySelector(`select[name="${field.name}"]`)?.focus();
});

app.addEventListener("input", event => {
    if (event.target.name === "prompt") view.draft.prompt = event.target.value;
    if (event.target.name === "message") view.followUps.set(view.task, event.target.value);
});

app.addEventListener("submit", event => {
    event.preventDefault();
    if (view.offline) return;
    if (event.target.id === "new-task") {
        const prompt = view.draft.prompt.trim();
        if (!prompt || !view.draft.project) return;
        const id = `task-${view.tasks.length - examples.length + 1}`;
        const project = projectById(view.draft.project);
        view.tasks.push({ id, project: project.id, prompt, title: prompt.length > 34 ? `${prompt.slice(0, 34)}…` : prompt,
            current: !project.git || view.draft.current, state: "running", trail: "电脑已受理示例任务" });
        view.draft = { project: "", prompt: "", current: false };
        openTask(id);
    } else if (event.target.id === "follow-up") {
        const task = currentTask();
        const followUp = view.followUps.get(task.id)?.trim();
        if (!followUp) return;
        view.followUps.delete(task.id);
        task.followUp = followUp;
        task.trail = task.state === "action" ? "仍有一条审批需要处理" : "电脑已受理补充要求";
        if (task.state !== "action") task.state = "running";
        view.feedback = "补充要求已发送到原任务。";
    }
    render(true);
});

render();
