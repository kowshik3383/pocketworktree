const $ = (id) => document.getElementById(id);
const state = {
  token: '', login: '', selected: '', tab: 'activity', polling: false,
  repositories: [], connection: null, taskSetup: null,
};
const statuses = {
  queued: 'Queued', running: 'Running', ready: 'Ready for review', publishing: 'Opening PR',
  published: 'PR opened', failed: 'Failed', cancelled: 'Cancelled', empty: 'No changes',
};
const active = new Set(['queued', 'running', 'publishing']);
const storeKey = 'pocketworktree-cloud-v1';
const demoPatch = [
  'diff --git a/src/tasks.ts b/src/tasks.ts', '--- a/src/tasks.ts', '+++ b/src/tasks.ts',
  '@@ -1,3 +1,4 @@', ' export function normalizeTask(input: string) {',
  '-  return input;', '+  const description = input.trim();', '+  return description;', ' }', '',
].join('\n');
const demoCheck = { name: 'npm test', code: 0, log: '2 tests passed.' };
const demoRepo = 'pocketworktree/example';
const seed = [
  { id: 'demo-review', repo: demoRepo, base: 'main', prompt: 'Trim whitespace in task descriptions', status: 'ready',
    files: ['src/tasks.ts'], patch: demoPatch, checks: [demoCheck], created: Date.now() - 3600000, demo: true },
  { id: 'demo-done', repo: demoRepo, base: 'main', prompt: 'Add a keyboard shortcut for new tasks', status: 'published',
    created: Date.now() - 86000000, demo: true },
];
let allTasks;
try {
  allTasks = JSON.parse(localStorage.getItem(storeKey)) || seed;
  if (!Array.isArray(allTasks)) allTasks = seed;
} catch {
  allTasks = seed;
}

function save() {
  try {
    localStorage.setItem(storeKey, JSON.stringify(allTasks.map(({patch, files, checks, digest, activity, ...task}) =>
      task.demo ? { ...task, patch, files, checks } : task)));
  } catch {}
}

function node(tag, text, css) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (css) element.className = css;
  return element;
}

function button(text, handler, css = 'secondary') {
  const element = node('button', text, css);
  element.type = 'button';
  element.addEventListener('click', handler);
  return element;
}

function external(text, href) {
  const link = node('a', text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function message(text = '') {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}

function status(task) {
  return node('span', statuses[task.status] || task.status, 'status ' + task.status);
}

function title(task) {
  const text = task.prompt.split('\n')[0];
  return text.length > 86 ? text.slice(0, 83) + '…' : text;
}

function hasGitHub() {
  return Boolean(state.token);
}

function tasksForMode() {
  return allTasks.filter(task => task.demo ? !hasGitHub() : task.login === state.login);
}

function runUrl(task, id) {
  return 'https://github.com/' + task.repo + '/actions/runs/' + id;
}

function setStatus(task, value, error) {
  task.status = value;
  task.error = error || '';
  save();
}

function render() {
  $('mode').textContent = hasGitHub() ? '@' + state.login : 'Demo workspace';
  $('connect').textContent = hasGitHub() ? 'Disconnect' : 'Connect GitHub';
  $('repositories').hidden = !hasGitHub();
  const filter = $('filter').value;
  const tasks = tasksForMode();
  const visible = tasks.filter(task => filter === 'all' || filter === task.status ||
    (filter === 'active' && active.has(task.status)) ||
    (filter === 'finished' && !active.has(task.status) && task.status !== 'ready'));
  const selected = visible.find(task => task.id === state.selected) || visible[0];
  state.selected = selected?.id || '';
  $('count').textContent = String(tasks.length);
  const list = $('tasks');
  list.replaceChildren();
  for (const task of visible) {
    const item = button('', () => {
      state.selected = task.id;
      state.tab = 'activity';
      render();
      if (window.matchMedia('(max-width: 720px)').matches) $('detail').scrollIntoView({ block: 'nearest' });
      poll();
    }, 'task');
    item.setAttribute('aria-pressed', String(task === selected));
    item.append(node('span', title(task), 'task-title'), node('span', task.repo + ' · ' + task.base, 'task-meta'), status(task));
    list.append(item);
  }
  if (!visible.length) list.append(node('p', tasks.length ? 'No tasks match this filter.' : 'Your coding tasks will appear here.', 'empty'));
  renderDetail(selected);
}

function renderDetail(task) {
  const detail = $('detail');
  const previousTab = detail.querySelector('pre');
  const scroll = previousTab ? [previousTab.scrollTop, previousTab.scrollLeft] : null;
  detail.replaceChildren();
  if (!task) {
    detail.append(node('p', 'Create a task to see its activity, changes, and checks here.', 'empty'));
    return;
  }
  const header = node('div', undefined, 'detail-head');
  const top = node('div', undefined, 'detail-top');
  top.append(node('div', task.repo + ' / ' + task.base, 'context'), status(task));
  const actions = node('div', undefined, 'actions');
  if (task.status === 'ready') {
    const publish = button(task.demo ? 'Simulate opening a PR' : 'Open pull request', () => publishTask(task, publish), 'primary');
    publish.disabled = !task.demo && !task.digest;
    actions.append(publish);
  }
  if (active.has(task.status) && task.status !== 'publishing') {
    actions.append(button('Cancel', (event) => cancelTask(task, event.currentTarget)));
  }
  if (task.status === 'published' && !task.demo) {
    actions.append(task.prUrl ? external('View pull request', task.prUrl) : external('View publish run', runUrl(task, task.publishId)));
  } else if (task.error && task.publishId) {
    actions.append(external('View publish run', runUrl(task, task.publishId)));
  } else if (task.runId) {
    actions.append(external('View GitHub run', runUrl(task, task.runId)));
  }
  if (task.patch) actions.append(button('Download diff', () => downloadPatch(task)));
  header.append(top, node('h2', title(task)), node('p', task.prompt, 'prompt'));
  if (actions.childElementCount) header.append(actions);
  if (task.error) header.append(node('p', task.error, 'form-error'));
  const tabs = node('div', undefined, 'tabs');
  tabs.setAttribute('aria-label', 'Task views');
  for (const [id, label] of [['activity','Activity'], ['changes','Changes'], ['checks','Checks']]) {
    const tab = button(id === 'changes' && task.files?.length ? label + ' · ' + task.files.length : label,
      () => { state.tab = id; renderDetail(task); detail.querySelector('[data-tab="' + id + '"]').focus(); }, 'tab');
    tab.dataset.tab = id;
    tab.setAttribute('aria-pressed', String(state.tab === id));
    tabs.append(tab);
  }
  const body = node('div', undefined, 'content stack');
  if (state.tab === 'changes') showChanges(task, body);
  else if (state.tab === 'checks') showChecks(task, body);
  else showActivity(task, body);
  detail.append(header, tabs, body);
  if (scroll && body.querySelector('pre')) {
    body.querySelector('pre').scrollTop = scroll[0];
    body.querySelector('pre').scrollLeft = scroll[1];
  }
}

function showChanges(task, body) {
  if (!task.patch) {
    body.append(node('p', task.status === 'empty' ? 'OpenCode returned no file changes.' : 'The diff appears after the run completes.', 'hint'));
    return;
  }
  const files = node('ul', undefined, 'files');
  for (const file of task.files || []) files.append(node('li', file));
  const pre = node('pre');
  pre.tabIndex = 0;
  pre.setAttribute('aria-label', 'Git diff');
  for (const line of task.patch.split('\n').slice(0, 2500)) {
    const style = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@') ? 'hunk' : '';
    pre.append(node('span', line || ' ', 'line ' + style));
  }
  body.append(files, pre);
  if (task.patch.split('\n').length > 2500) body.append(node('p', 'Download the diff to review every line.', 'hint'));
}

function showChecks(task, body) {
  body.append(node('h3', 'Repository checks'));
  if (!task.checks?.length) {
    body.append(node('p', active.has(task.status) ? 'Checks appear after the run completes.' : 'No check results were recorded.', 'hint'));
  }
  for (const check of task.checks || []) {
    const row = node('div', undefined, 'check');
    row.append(node('strong', check.name), node('span', check.code === 0 ? 'Passed' : 'Failed', check.code === 0 ? 'pass' : 'fail'));
    body.append(row);
    if (check.log) {
      const log = node('pre');
      log.append(node('span', check.log, 'line'));
      body.append(log);
    }
  }
}

function showActivity(task, body) {
  body.append(node('h3', 'Run activity'));
  const events = [['Task submitted', new Date(task.created).toLocaleString()]];
  if (task.runId || task.status !== 'queued') events.push([task.demo ? 'Demo workflow' : 'GitHub Actions run', statuses[task.status]]);
  if (task.files?.length) events.push(['Changes captured', String(task.files.length) + (task.files.length === 1 ? ' file' : ' files')]);
  if (task.status === 'published') events.push([task.demo ? 'Demo PR opened' : 'Pull request opened', 'Complete']);
  for (const [name, value] of events) {
    const event = node('div', undefined, 'event');
    event.append(node('strong', name), node('span', value));
    body.append(event);
  }
  if (task.demo) body.append(node('p', 'Demo tasks simulate a run locally. Switch to GitHub mode to run OpenCode on a repository.', 'hint'));
  if (task.activity) {
    const log = node('pre');
    log.append(node('span', task.activity, 'line'));
    body.append(log);
  }
}

function downloadPatch(task) {
  const url = URL.createObjectURL(new Blob([task.patch], { type: 'text/plain' }));
  const link = node('a');
  link.href = url;
  link.download = 'pocketworktree-' + task.id + '.patch';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function workflowPath(repo, verb) {
  return '/repos/' + repo + '/actions/workflows/pocketworktree-' + verb + '.yml';
}

async function github(path, { token = state.token, ...options } = {}) {
  const response = await fetch('https://api.github.com' + path, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2026-03-10',
      ...(options.body ? {'Content-Type': 'application/json'} : {}),
    },
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error('GitHub ' + response.status + ' · ' + (data?.message || response.statusText));
    error.status = response.status;
    throw error;
  }
  return data;
}

async function githubList(path, options) {
  const items = [];
  const separator = path.includes('?') ? '&' : '?';
  for (let page = 1; ; page++) {
    const batch = await github(path + separator + 'per_page=100&page=' + page, options);
    if (!Array.isArray(batch)) throw new Error('GitHub returned an invalid list.');
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

async function dispatch(task, verb, inputs) {
  return github(workflowPath(task.repo, verb) + '/dispatches', {
    method: 'POST', body: JSON.stringify({ ref: task.workflowRef, inputs: {task_id: task.id, ...inputs} }),
  });
}

async function lookupRun(task, verb) {
  const id = verb === 'run' ? task.runId : task.publishId;
  if (id) return github('/repos/' + task.repo + '/actions/runs/' + id);
  const result = await github(workflowPath(task.repo, verb) + '/runs?event=workflow_dispatch&per_page=30');
  return result.workflow_runs.find(run => run.display_title === 'PocketWorktree ' + verb + ' ' + task.id);
}

async function loadReview(task) {
  const path = '/repos/' + task.repo + '/actions/runs/' + task.runId + '/artifacts?name=pocket-review';
  const { artifacts } = await github(path);
  const artifact = artifacts.find(item => item.name === 'pocket-review' && !item.expired);
  if (!artifact) throw new Error('The review artifact is unavailable or expired.');
  const response = await fetch('/api/review/' + task.repo + '/' + artifact.id, {
    headers: { Authorization: 'Bearer ' + state.token }, cache: 'no-store',
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Could not read the review artifact.');
  const { result, patch, activity } = data;
  task.artifactReady = true;
  if (result.taskId !== task.id || result.base !== task.base) throw new Error('The review does not match this task.');
  Object.assign(task, { files: result.files, checks: result.checks, digest: result.digest, patch, activity: activity || '' });
  if (task.status === 'published' || task.status === 'publishing') return;
  if (result.agentCode !== 0) setStatus(task, 'failed', 'OpenCode reported an error. See Activity and Changes.');
  else setStatus(task, result.files.length ? 'ready' : 'empty');
}

async function refresh(task) {
  if (task.demo) return;
  if (!active.has(task.status)) {
    if (state.selected === task.id && task.runId && !task.digest && task.artifactReady) {
      await loadReview(task);
    }
    return;
  }
  const publishing = task.status === 'publishing';
  const run = await lookupRun(task, publishing ? 'publish' : 'run');
  if (!run) return;
  if (publishing) task.publishId = run.id;
  else task.runId = run.id;
  if (run.status !== 'completed') {
    setStatus(task, publishing ? 'publishing' : run.status === 'in_progress' ? 'running' : 'queued');
    return;
  }
  if (run.conclusion !== 'success') {
    if (run.conclusion === 'cancelled' && !publishing) setStatus(task, 'cancelled');
    else setStatus(task, publishing ? 'ready' : 'failed', 'GitHub reported ' + run.conclusion + '. Check the ' + (publishing ? 'publish' : 'workflow') + ' run for details.');
    return;
  }
  if (!publishing) {
    await loadReview(task);
    return;
  }
  setStatus(task, 'published');
  const head = task.repo.split('/')[0] + ':pocketworktree/' + task.id;
  try {
    const pulls = await github('/repos/' + task.repo + '/pulls?state=all&head=' + encodeURIComponent(head));
    if (Number.isSafeInteger(pulls[0]?.number)) task.prUrl = 'https://github.com/' + task.repo + '/pull/' + pulls[0].number;
  } catch {
    // The workflow link still leads to the PR if the dashboard token cannot read PRs.
  }
  save();
}

async function poll() {
  if (!hasGitHub() || state.polling) return;
  state.polling = true;
  let changed = false;
  for (const task of tasksForMode().filter(task => active.has(task.status) || state.selected === task.id)) {
    try {
      const before = [task.status, task.error, task.runId, task.publishId, task.digest].join(' ');
      await refresh(task);
      const after = [task.status, task.error, task.runId, task.publishId, task.digest].join(' ');
      changed ||= before !== after;
    } catch (error) {
      if (state.selected === task.id) message(error.message);
    }
  }
  state.polling = false;
  if (changed) render();
}

async function publishTask(task, control) {
  if (task.demo) {
    setStatus(task, 'published');
    message('Demo PR opened. Connect GitHub to try a real pull request.');
    render();
    return;
  }
  control.disabled = true;
  try {
    const result = await dispatch(task, 'publish', { source_run: String(task.runId), digest: task.digest });
    task.publishId = result?.workflow_run_id || null;
    setStatus(task, 'publishing');
    message();
  } catch (error) {
    message(error.message);
  } finally {
    render();
  }
}

async function cancelTask(task, control) {
  if (task.demo) {
    setStatus(task, 'cancelled');
    render();
    return;
  }
  control.disabled = true;
  try {
    const run = await lookupRun(task, 'run');
    if (!run) throw new Error('GitHub is still registering the run. Try again in a few seconds.');
    await github('/repos/' + task.repo + '/actions/runs/' + run.id + '/cancel', { method: 'POST' });
    message('Cancellation requested.');
  } catch (error) {
    message(error.message);
  } finally {
    render();
  }
}

$('filter').addEventListener('change', render);
function renderRepositories() {
  const query = $('repo-search').value.trim().toLowerCase();
  const repositories = state.repositories.filter(repo => repo.full_name.toLowerCase().includes(query));
  const list = $('repo-list');
  list.replaceChildren();
  for (const repo of repositories) {
    const row = button('', () => {
      $('repo-dialog').close();
      openTask(repo);
    }, 'repo-choice');
    row.disabled = Boolean(repo.archived || repo.disabled);
    const details = repo.archived ? 'Archived' : repo.disabled ? 'Disabled' : repo.private ? 'Private' : 'Public';
    row.append(node('strong', repo.full_name), node('span', details, 'hint'));
    list.append(row);
  }
  $('repo-status').textContent = repositories.length
    ? repositories.length + (repositories.length === 1 ? ' repository' : ' repositories')
    : query ? 'No repositories match your search.' : 'This token has no repositories. Check its repository access in GitHub.';
}

function openRepositoryPicker() {
  $('repo-search').value = '';
  renderRepositories();
  $('repo-dialog').showModal();
}

async function openTask(repo) {
  const live = Boolean(repo);
  $('repo').value = repo?.full_name || demoRepo;
  $('base').value = 'main';
  $('prompt').value = '';
  $('sample').hidden = live;
  $('switch-repo').hidden = !live;
  $('demo-branch').hidden = live;
  $('live-branch').hidden = !live;
  $('branch-hint').textContent = '';
  $('task-hint').textContent = live ? 'Checking PocketWorktree workflows…' : 'This task runs in demo mode.';
  $('task-error').textContent = '';
  $('task-setup').hidden = true;
  $('submit').disabled = live;
  $('task-dialog').showModal();
  if (!live) return;

  const controller = new AbortController();
  const setup = { repo, controller, ready: false };
  state.taskSetup = setup;
  const options = { token: state.token, signal: controller.signal };
  const branch = $('branch-select');
  branch.replaceChildren(new Option(repo.default_branch, repo.default_branch));
  branch.disabled = true;
  $('branch-hint').textContent = 'Loading branches…';

  const branches = githubList('/repos/' + repo.full_name + '/branches', options).then((items) => {
    if (state.taskSetup !== setup) return;
    const names = [...new Set([repo.default_branch, ...items.map(item => item.name)])];
    branch.replaceChildren(...names.map(name => new Option(name, name)));
    branch.disabled = false;
    $('branch-hint').textContent = '';
  }, (error) => {
    if (state.taskSetup !== setup) return;
    branch.disabled = false;
    $('branch-hint').textContent = [403, 404].includes(error.status)
      ? 'Only the default branch is available. Give the token Contents read access to list branches.'
      : 'Could not load branches. You can run on the default branch or reopen this repository to retry.';
  });

  const workflows = Promise.all(['run', 'publish'].map(verb => github(workflowPath(repo.full_name, verb), options)))
    .then((items) => {
      if (items.some(item => item?.state !== 'active')) throw new Error('Enable both PocketWorktree workflows in GitHub Actions.');
      if (state.taskSetup !== setup) return;
      setup.ready = true;
      $('task-hint').textContent = 'OpenCode will run in GitHub Actions. You can review the diff before opening a PR.';
      $('submit').disabled = false;
    }).catch((error) => {
      if (state.taskSetup !== setup) return;
      $('task-hint').textContent = error.status === 404
        ? 'PocketWorktree workflows could not be found. Check the default branch and the token’s Actions access.'
        : error.status === 403
          ? 'GitHub did not grant access to Actions. Check the token’s Actions permissions.'
          : error.message;
      $('task-setup').hidden = false;
    });
  await Promise.all([branches, workflows]);
}

$('repo-search').addEventListener('input', renderRepositories);
$('repositories').addEventListener('click', openRepositoryPicker);
$('new').addEventListener('click', () => {
  if (hasGitHub()) openRepositoryPicker();
  else openTask();
});
$('switch-repo').addEventListener('click', () => {
  $('task-dialog').close();
  openRepositoryPicker();
});
$('task-dialog').addEventListener('close', () => {
  if ($('task-dialog').open) return;
  state.taskSetup?.controller.abort();
  state.taskSetup = null;
});
$('sample').addEventListener('click', () => {
  $('prompt').value = seed[0].prompt;
});
$('task-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const live = hasGitHub();
  const setup = state.taskSetup;
  if (live && !setup?.ready) return;
  const repo = live ? setup.repo.full_name : demoRepo;
  const base = (live ? $('branch-select').value : $('base').value).trim();
  const prompt = $('prompt').value.trim();
  if (!base || !prompt) {
    $('task-error').textContent = 'Choose a base branch and enter a task description.';
    return;
  }
  const task = { id: crypto.randomUUID(), repo, base, prompt, demo: !live, login: state.login, created: Date.now(), status: 'queued' };
  $('submit').disabled = true;
  $('task-error').textContent = '';
  try {
    if (!task.demo) {
      task.workflowRef = setup.repo.default_branch;
      const { workflow_run_id } = await dispatch(task, 'run', { base, prompt }) || {};
      task.runId = workflow_run_id || null;
    }
    allTasks.unshift(task);
    save();
    $('task-dialog').close();
    $('filter').value = 'all';
    state.selected = task.id;
    state.tab = 'activity';
    message();
    render();
    if (task.demo) simulate(task);
  } catch (error) {
    $('task-error').textContent = error.message;
  } finally {
    $('submit').disabled = false;
  }
});

function simulate(task) {
  setTimeout(() => {
    if (task.status !== 'queued') return;
    setStatus(task, 'running');
    render();
  }, 650);
  setTimeout(() => {
    if (!active.has(task.status)) return;
    Object.assign(task, { files: ['src/tasks.ts'], patch: demoPatch, checks: [demoCheck] });
    setStatus(task, 'ready');
    render();
  }, 1900);
}

$('connect').addEventListener('click', () => {
  if (hasGitHub()) {
    state.token = '';
    state.login = '';
    state.repositories = [];
    for (const task of allTasks.filter(task => !task.demo)) {
      for (const field of ['patch', 'files', 'checks', 'digest', 'activity']) delete task[field];
    }
    message();
    render();
    return;
  }
  $('connect-error').textContent = '';
  $('connect-status').textContent = '';
  $('token').value = '';
  $('connect-dialog').showModal();
});
$('connect-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = $('token').value.trim();
  if (!token) return;
  const controller = new AbortController();
  state.connection = controller;
  const options = { token, signal: controller.signal };
  $('connect-submit').disabled = true;
  $('connect-error').textContent = '';
  $('connect-status').textContent = 'Loading your GitHub repositories…';
  try {
    const [user, repos] = await Promise.all([
      github('/user', options),
      githubList('/user/repos?visibility=all&affiliation=owner,collaborator,organization_member&sort=full_name', options),
    ]);
    if (state.connection !== controller || !$('connect-dialog').open) return;
    if (!user?.login) throw new Error('GitHub did not return an account for this token.');
    state.token = token;
    state.login = user.login;
    state.repositories = [...new Map(repos.map(repo => [repo.full_name, repo])).values()]
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
    $('token').value = '';
    $('connect-dialog').close();
    $('filter').value = 'all';
    message();
    render();
    openRepositoryPicker();
    poll();
  } catch (error) {
    if (state.connection === controller && $('connect-dialog').open) $('connect-error').textContent = error.message;
  } finally {
    controller.abort();
    if (state.connection === controller) {
      state.connection = null;
      $('connect-submit').disabled = false;
      $('connect-status').textContent = '';
    }
  }
});

for (const control of document.querySelectorAll('.close')) {
  control.addEventListener('click', () => control.closest('dialog').close());
}
$('connect-dialog').addEventListener('close', () => {
  if ($('connect-dialog').open) return;
  state.connection?.abort();
  $('token').value = '';
});
setInterval(poll, 6000);
for (const task of allTasks.filter(task => task.demo && active.has(task.status))) {
  task.status = 'queued';
  simulate(task);
}
render();
