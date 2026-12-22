const $ = selector => document.querySelector(selector);
const api = window.desk;
let roomLinkSession = null;
function renderThemeToggle() {
  const light = document.documentElement.dataset.theme === 'light';
  const label = light ? 'Switch to dark theme' : 'Switch to light theme';
  $('#theme-toggle').setAttribute('aria-label', label);
  $('#theme-toggle').setAttribute('aria-pressed', String(light));
  $('#theme-toggle').title = label;
}
renderThemeToggle();
$('#theme-toggle').onclick = () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('theme', theme);
  renderThemeToggle();
};
function renderPaletteChoice() {
  const palette = document.documentElement.dataset.palette;
  $('#palette-choice').dataset.palette = palette;
  const selected = document.querySelector(`#palette-menu button[data-palette="${palette}"]`);
  $('#palette-choice').setAttribute('aria-label', `Color palette: ${selected.title}`);
  document.querySelectorAll('#palette-menu button').forEach(button => button.setAttribute('aria-pressed', String(button === selected)));
}
renderPaletteChoice();
$('#palette-choice').onclick = () => {
  const rect = $('#palette-choice').getBoundingClientRect();
  $('#palette-menu').style.left = `${rect.left}px`;
  $('#palette-menu').style.bottom = `${window.innerHeight - rect.top + 6}px`;
  $('#palette-menu').style.width = `${rect.width}px`;
};
document.querySelectorAll('#palette-menu button').forEach(button => {
  button.onclick = () => {
    document.documentElement.dataset.palette = button.dataset.palette;
    localStorage.setItem('palette', button.dataset.palette);
    renderPaletteChoice();
    $('#palette-menu').hidePopover();
    $('#palette-choice').focus();
  };
});
let workspace = { profiles: [], sessions: [] };
let selectedProfile = null;
let selectedSession = null;
let editingProfile = null;
let startSessionAfterSave = false;
let repositories = [];
let contextDirectory = null;
let primaryFile = null;
let contextRenderVersion = 0;
let pollTimer;
let selectionVersion = 0;
let stateSignature = '';
let requestSignature = '';
let busy = false;
let stopping = false;
let escapeTap = null;
let sending = false;
let integrationsTimer;
let integrationsLoading = false;
let harness = null;
let harnessLoading = false;
let configurationScope = 'global';
let deleteTarget = null;
let sessionMenuTarget = null;
let forkSource = null;
let agentMenuTarget = null;
let extraContextFiles = [];
let extraContextLoading = false;
let resolvingFiles = false;
let sessionDraftVersion = 0;
let updatingApproval = false;
let activityTimer;
let viewedCompletion = null;
let acknowledgingCompletion = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, action, className = 'quiet') {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', () => run(action));
  return node;
}
function errorText(error) {
  return String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
}
function notice(error) {
  $('#notice span').textContent = errorText(error);
  $('#notice').hidden = false;
}
async function run(action) {
  try { await action(); } catch (error) { notice(error); }
}
async function refresh() {
  workspace = await api.workspace();
  renderKeepAwake(workspace.keepAwake);
  $('.version').textContent = `v${workspace.appVersion}`;
  document.title = `Agent Desk ${workspace.appVersion}`;
  if (!workspace.profiles.some(p => p.id === selectedProfile)) selectedProfile = workspace.profiles[0]?.id || null;
  renderSidebar();
  if (typeof renderRoomList === 'function') renderRoomList();
  renderApprovalMode();
}
function sidebarPreference(kind) {
  return workspace.settings?.sidebar?.[kind] || { mode:kind === 'agents' ? 'created-asc' : 'created-desc', order:[] };
}
function orderedSidebarItems(kind) {
  const items = [...(kind === 'agents' ? workspace.profiles : workspace.sessions)];
  const preference = sidebarPreference(kind);
  if (preference.mode === 'manual') {
    const positions = new Map(preference.order.map((id, index) => [id, index]));
    return items.sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
  }
  return items.sort((a, b) => {
    const first = Date.parse(a.createdAt), second = Date.parse(b.createdAt);
    if (!Number.isFinite(first)) return Number.isFinite(second) ? 1 : 0;
    if (!Number.isFinite(second)) return -1;
    return (preference.mode === 'created-asc' ? 1 : -1) * (first - second);
  });
}
function renderSidebarSort(kind) {
  const mode = sidebarPreference(kind).mode;
  const button = $('#sort-' + kind);
  button.textContent = `Creation Date ${mode === 'created-asc' ? '↑' : '↓'}`;
  button.setAttribute('aria-pressed', String(mode !== 'manual'));
  button.title = mode === 'manual' ? 'Manual order. Sort by creation date, newest first.'
    : mode === 'created-asc' ? 'Oldest first. Click for newest first.' : 'Newest first. Click for oldest first.';
  button.setAttribute('aria-label', `${kind}: ${button.title}`);
}
for (const kind of ['agents', 'sessions']) $('#sort-' + kind).onclick = () => run(async () => {
  const button = $('#sort-' + kind); button.disabled = true;
  try { await api.setSidebarOrder(kind, {mode:sidebarPreference(kind).mode === 'created-desc' ? 'created-asc' : 'created-desc'}); await refresh(); }
  finally { button.disabled = false; }
});
let sidebarDrag = null;
function clearSidebarDrag() {
  sidebarDrag = null;
  document.querySelectorAll('.sidebar-dragging, .drop-before, .drop-after').forEach(row => row.classList.remove('sidebar-dragging', 'drop-before', 'drop-after'));
}
async function moveSidebarItem(kind, id, target, after, order = orderedSidebarItems(kind).map(item => item.id)) {
  const ids = order.filter(item => item !== id);
  const position = ids.indexOf(target);
  if (position < 0 || target === id) return;
  ids.splice(position + Number(after), 0, id);
  await api.setSidebarOrder(kind, {mode:'manual', order:ids});
  await refresh();
}
function bindSidebarDrag(row, kind, id) {
  row.draggable = true;
  row.title = 'Drag to reorder · Alt + ↑/↓';
  row.addEventListener('dragstart', event => {
    closeAgentMenu(); closeSessionMenu();
    sidebarDrag = {kind, id, order:orderedSidebarItems(kind).map(item => item.id)};
    event.dataTransfer.setData('application/x-agent-desk-sidebar', JSON.stringify({kind,id}));
    event.dataTransfer.effectAllowed = 'move'; row.classList.add('sidebar-dragging');
  });
  row.addEventListener('dragover', event => {
    if (sidebarDrag?.kind !== kind || sidebarDrag.id === id) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.drop-before, .drop-after').forEach(item => item.classList.remove('drop-before', 'drop-after'));
    row.classList.add(event.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2 ? 'drop-after' : 'drop-before');
  });
  row.addEventListener('dragleave', event => { if (!row.contains(event.relatedTarget)) row.classList.remove('drop-before', 'drop-after'); });
  row.addEventListener('drop', event => {
    if (sidebarDrag?.kind !== kind) return;
    event.preventDefault(); event.stopPropagation();
    const source = sidebarDrag;
    const after = event.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2;
    clearSidebarDrag();
    run(() => moveSidebarItem(kind, source.id, id, after, source.order));
  });
  row.addEventListener('dragend', clearSidebarDrag);
  row.addEventListener('keydown', event => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowUp','ArrowDown'].includes(event.key)) return;
    const rows = [...row.parentElement.children];
    const next = rows[rows.indexOf(row) + (event.key === 'ArrowUp' ? -1 : 1)];
    if (!next) return;
    event.preventDefault();
    const target = kind === 'agents' ? next.dataset.agentId : next.dataset.sessionId;
    run(async () => { await moveSidebarItem(kind,id,target,event.key === 'ArrowDown');
      [...$('#' + kind).children].find(item => (kind === 'agents' ? item.dataset.agentId : item.dataset.sessionId) === id)?.querySelector('button').focus(); });
  });
}
window.addEventListener('blur', clearSidebarDrag);
function renderSidebar() {
  closeAgentMenu();
  closeSessionMenu();
  $('#agents').replaceChildren();
  renderSidebarSort('agents'); renderSidebarSort('sessions');
  for (const profile of orderedSidebarItems('agents')) {
    const row = element('div', undefined, 'agent-row');
    const choose = button(profile.name, () => { selectedProfile = profile.id; renderSidebar(); }, `agent-choice${profile.id === selectedProfile ? ' selected' : ''}`);
    choose.draggable = true;
    choose.prepend(element('span', profile.name.slice(0, 1).toUpperCase(), 'agent-avatar'));
    row.dataset.agentId = profile.id;
    bindSidebarDrag(row, 'agents', profile.id);
    choose.title = `${profile.name} · Right-click for options`;
    choose.setAttribute('aria-haspopup', 'menu');
    choose.setAttribute('aria-expanded', 'false');
    row.oncontextmenu = event => {
      event.preventDefault();
      const bounds = choose.getBoundingClientRect();
      openAgentMenu(profile.id, choose, event.clientX || bounds.left, event.clientY || bounds.bottom);
    };
    choose.onkeydown = event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        const bounds = choose.getBoundingClientRect();
        openAgentMenu(profile.id, choose, bounds.left, bounds.bottom);
      }
    };
    row.append(choose);
    $('#agents').append(row);
  }
  if (!workspace.profiles.length) $('#agents').append(element('p', 'Create an agent to get started.', 'muted'));
  const term = $('#search').value.toLowerCase();
  const sessions = orderedSidebarItems('sessions').filter(s => ($('#show-archived').checked || !s.archived) &&
    `${s.title} ${s.profile.name}`.toLowerCase().includes(term));
  $('#session-count').textContent = sessions.length;
  $('#sessions').replaceChildren();
  for (const session of sessions) {
    const item = button('', () => selectSession(session.id), `session${session.id === selectedSession ? ' active' : ''}`);
    item.draggable = true;
    const heading = element('div', undefined, 'session-heading');
    const badge = element('span', undefined, 'session-state');
    badge.setAttribute('role', 'img');
    const unread = element('span', undefined, 'session-unread');
    unread.hidden = true; unread.title = 'Unread completion'; unread.setAttribute('role', 'img'); unread.setAttribute('aria-label', 'Unread completion');
    heading.append(badge, element('strong', `${session.archived ? '▤ ' : ''}${session.title}`), unread);
    item.append(heading, element('small',
      `${session.profile.name} · ${new Date(session.createdAt).toLocaleDateString('en', { day: 'numeric', month: 'short' })}`));
    const row = element('div', undefined, 'session-row');
    row.dataset.sessionId = session.id;
    bindSidebarDrag(row, 'sessions', session.id);
    const menuButton = button('⋮', () => {
      if (sessionMenuTarget?.id === session.id) { closeSessionMenu(true); return; }
      const bounds = menuButton.getBoundingClientRect();
      openSessionMenu(session.id, menuButton, bounds.right, bounds.bottom);
    }, 'session-menu-toggle icon');
    menuButton.setAttribute('aria-label', `Session options for ${session.title}`);
    menuButton.setAttribute('aria-haspopup', 'menu');
    menuButton.setAttribute('aria-controls', 'session-context-menu');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.title = 'Session options';
    row.oncontextmenu = event => { event.preventDefault(); openSessionMenu(session.id, menuButton, event.clientX, event.clientY); };
    row.append(item, menuButton);
    $('#sessions').append(row);
  }
  renderSessionStatuses();
  $('#welcome-create').textContent = workspace.profiles.length ? 'Start new session ↗' : 'Create my first agent ↗';
}
const activityLabels = { idle: ['•', 'Ready'], working: ['', 'Working'], waiting: ['⚠', 'Needs your response'],
  done: ['✓', 'Completed'], error: ['×', 'Error'], interrupted: ['Ⅱ', 'Stopped'] };
function renderSessionStatuses() {
  for (const row of document.querySelectorAll('.session-row')) {
    const session = workspace.sessions.find(session => session.id === row.dataset.sessionId);
    const state = session?.activity || 'idle';
    const [icon, label] = activityLabels[state] || activityLabels.idle;
    const badge = row.querySelector('.session-state');
    badge.dataset.state = state;
    badge.textContent = icon;
    badge.title = label;
    badge.setAttribute('aria-label', label);
    row.querySelector('.session-unread').hidden = state !== 'done' || session.unread !== true;
  }
  updateSessionMenu();
}
async function refreshActivities() {
  clearTimeout(activityTimer);
  try {
    const [states, rooms] = await Promise.all([api.sessionActivities(), api.roomActivities()]);
    workspace.rooms = rooms;
    renderRoomList();
    for (const session of workspace.sessions) if (Object.hasOwn(states, session.id)) Object.assign(session, states[session.id]);
    renderSessionStatuses();
  } catch {} finally { activityTimer = setTimeout(refreshActivities, 1200); }
}
async function acknowledgeVisibleCompletion() {
  const viewed = viewedCompletion;
  if (acknowledgingCompletion || !viewed || viewed.id !== selectedSession || renderedSessionID !== selectedSession
      || document.hidden || !document.hasFocus() || $('dialog[open]')) return;
  const session = workspace.sessions.find(session => session.id === viewed.id);
  if (!session?.unread || session.activity !== 'done' || session.completionVersion !== viewed.version) return;
  acknowledgingCompletion = true;
  try {
    const state = await api.markSessionRead(viewed.id, viewed.version);
    if (state.completionVersion >= (session.completionVersion || 0)) Object.assign(session, state);
    renderSessionStatuses();
  } catch {} finally { acknowledgingCompletion = false; }
}
window.addEventListener('focus', acknowledgeVisibleCompletion);
document.addEventListener('visibilitychange', () => { if (!document.hidden) acknowledgeVisibleCompletion(); });
function renderApprovalMode() {
  if (updatingApproval) return;
  const session = workspace.sessions.find(session => session.id === selectedSession);
  $('#session-auto-approve').checked = session?.autoApprove === true;
  $('#session-auto-approve').disabled = !session;
}
$('#session-auto-approve').onchange = async () => {
  const id = selectedSession;
  const enabled = $('#session-auto-approve').checked;
  updatingApproval = true;
  $('#session-auto-approve').disabled = true;
  try {
    await api.setAutoApprove(id, enabled);
    await refresh();
    if (enabled && selectedSession === id) {
      for (const card of document.querySelectorAll('#requests > div.request')) card.remove();
      requestSignature = '';
    }
  }
  catch (error) { notice(error); }
  finally { updatingApproval = false; renderApprovalMode(); }
};
function closeSessionMenu(restoreFocus = false) {
  const target = sessionMenuTarget;
  sessionMenuTarget = null;
  const menu = $('#session-context-menu');
  if (menu.matches(':popover-open')) menu.hidePopover();
  target?.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && target?.trigger.isConnected) target.trigger.focus();
}
function updateSessionMenu() {
  if (!sessionMenuTarget) return;
  const session = workspace.sessions.find(session => session.id === sessionMenuTarget.id);
  if (!session) { closeSessionMenu(); return; }
  const fork = $('#session-context-fork');
  fork.disabled = ['working', 'waiting'].includes(session.activity);
  fork.title = fork.disabled ? 'Finish or stop this session before forking.' : 'Copy this conversation and continue independently.';
}
function openSessionMenu(id, trigger, x, y) {
  closeAgentMenu(); closeSessionMenu();
  sessionMenuTarget = { id, trigger };
  updateSessionMenu();
  const menu = $('#session-context-menu');
  menu.style.left = '0px'; menu.style.top = '0px'; menu.showPopover();
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x - bounds.width, window.innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
  trigger.setAttribute('aria-expanded', 'true');
  menu.querySelector('button:not(:disabled)').focus();
}
$('#session-context-menu').addEventListener('toggle', event => {
  if (event.newState === 'closed' && !$('#session-context-menu').matches(':popover-open')) closeSessionMenu();
});
$('#session-context-menu').onkeydown = event => {
  const items = [...$('#session-context-menu').querySelectorAll('button:not(:disabled)')];
  const index = items.indexOf(document.activeElement);
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  } else if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    closeSessionMenu(true);
  }
};
$('#session-context-fork').onclick = () => {
  const id = sessionMenuTarget?.id;
  closeSessionMenu();
  if (id) openForkDialog(id);
};
$('#session-context-delete').onclick = () => {
  const id = sessionMenuTarget?.id;
  closeSessionMenu();
  if (id) openDelete('session', id);
};
function closeAgentMenu(restoreFocus = false) {
  const target = agentMenuTarget;
  agentMenuTarget = null;
  if ($('#agent-context-menu').matches(':popover-open')) $('#agent-context-menu').hidePopover();
  target?.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && target?.trigger.isConnected) target.trigger.focus();
}
function openAgentMenu(id, trigger, x, y) {
  closeAgentMenu();
  agentMenuTarget = { id, trigger };
  const menu = $('#agent-context-menu');
  menu.style.left = '0px'; menu.style.top = '0px';
  menu.showPopover();
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
  trigger.setAttribute('aria-expanded', 'true');
  menu.querySelector('button').focus();
}
$('#agent-context-menu').addEventListener('toggle', event => {
  if (event.newState === 'closed' && agentMenuTarget) closeAgentMenu();
});
$('#agent-context-menu').onkeydown = event => {
  const items = [...$('#agent-context-menu').querySelectorAll('button')];
  const index = items.indexOf(document.activeElement);
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  } else if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    closeAgentMenu(true);
  }
};
$('#agent-context-edit').onclick = () => {
  const profile = workspace.profiles.find(profile => profile.id === agentMenuTarget?.id);
  closeAgentMenu();
  if (profile) openAgent(profile);
};
$('#agent-context-delete').onclick = () => {
  const id = agentMenuTarget?.id;
  closeAgentMenu();
  if (id) openDelete('agent', id);
};
function openNewSession() {
  $('#new-session-name').value = '';
  $('#new-session-auto-approve').checked = false;
  sessionDraftVersion++;
  extraContextFiles = [];
  extraContextLoading = false;
  renderExtraContext();
  $('#session-agent').replaceChildren();
  for (const profile of workspace.profiles) {
    const option = element('option', profile.name);
    option.value = profile.id;
    $('#session-agent').append(option);
  }
  if (selectedProfile) $('#session-agent').value = selectedProfile;
  $('#session-agent').disabled = !workspace.profiles.length;
  $('#start-session').disabled = !workspace.profiles.length;
  $('#session-hint').textContent = workspace.profiles.length
    ? 'Choose an existing agent or import one from a Markdown file.'
    : 'Import an agent from a Markdown file or create one to get started.';
  $('#session-error').hidden = true;
  $('#session-dialog').showModal();
}
function renderExtraContext() {
  $('#extra-context-list').replaceChildren();
  for (const file of extraContextFiles) {
    const row = element('div', undefined, 'repository-row');
    const details = element('details');
    const summary = element('summary', file.name);
    summary.title = file.path;
    details.append(summary, element('p', file.path, 'muted'), element('pre', file.content));
    const remove = button('×', () => { extraContextFiles = extraContextFiles.filter(item => item.path !== file.path); renderExtraContext(); }, 'icon');
    remove.setAttribute('aria-label', `Remove extra context ${file.name}`);
    row.append(details, remove);
    $('#extra-context-list').append(row);
  }
  $('#add-extra-context').disabled = extraContextLoading;
  $('#start-session').disabled = !workspace.profiles.length || extraContextLoading;
}
$('#add-extra-context').onclick = () => { $('#extra-context-files').value = ''; $('#extra-context-files').click(); };
$('#extra-context-files').onchange = async () => {
  const files = [...$('#extra-context-files').files];
  if (!files.length) return;
  const version = sessionDraftVersion;
  extraContextLoading = true;
  $('#session-error').hidden = true;
  renderExtraContext();
  try {
    const imported = await api.readExtraContextFiles(files);
    if (version !== sessionDraftVersion) return;
    const merged = [...new Map([...extraContextFiles, ...imported].map(file => [file.path, file])).values()];
    if (merged.length > 16) throw new Error('Choose up to 16 Markdown context files.');
    if (new TextEncoder().encode(merged.map(file => file.content).join('')).length > 256000) throw new Error('Extra context must be smaller than 256 KB in total.');
    extraContextFiles = merged;
  } catch (error) {
    if (version === sessionDraftVersion) { $('#session-error').textContent = errorText(error); $('#session-error').hidden = false; }
  } finally {
    if (version === sessionDraftVersion) { extraContextLoading = false; renderExtraContext(); }
  }
};
async function importAgent(file) {
  if (!file) return;
  if (!/\.md$/i.test(file.name)) throw new Error('Choose a Markdown (.md) file.');
  if (file.size > 64000) throw new Error('Markdown file is too large (maximum 64 KB).');
  const imported = await api.readAgentFile(file);
  const includeFolder = await chooseContext(imported.directory);
  if (includeFolder === null) return;
  $('#session-dialog').close();
  openAgent({ name: imported.name, instructions: imported.instructions, repositories: [], mcp: {},
    contextDirectory: includeFolder ? imported.directory : null, primaryFile: includeFolder ? imported.primaryFile : null }, { startSession: true });
}
function chooseContext(directory) {
  $('#include-context-path').textContent = directory;
  const dialog = $('#include-context-dialog');
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => {
    resolve(dialog.returnValue === 'include' ? true : dialog.returnValue === 'file' ? false : null);
  }, { once: true }));
}
async function renderContextFolder() {
  const version = ++contextRenderVersion;
  const directory = contextDirectory;
  const select = $('#main-instructions-file');
  select.replaceChildren(new Option('Custom instructions (keep current text)', ''));
  select.disabled = true;
  $('#main-file-field').hidden = !directory;
  $('#context-folder').replaceChildren();
  if (!contextDirectory) {
    $('#context-folder').append(element('p', 'No context folder. A session workspace will be used if no repositories are selected.', 'muted'));
    return;
  }
  const row = element('div', undefined, 'repository-row');
  row.append(element('span', contextDirectory), button('×', () => { contextDirectory = null; primaryFile = null; renderContextFolder(); }, 'icon'));
  $('#context-folder').append(row);
  try {
    const folder = await api.readContextFolder(directory, false);
    if (version !== contextRenderVersion) return;
    for (const filename of folder.markdownFiles) select.add(new Option(filename, filename));
    if (primaryFile && !folder.markdownFiles.includes(primaryFile)) select.add(new Option(primaryFile + ' (unavailable)', primaryFile));
    select.value = primaryFile || '';
    select.disabled = false;
  } catch (error) {
    if (version === contextRenderVersion) { $('#form-error').textContent = errorText(error); $('#form-error').hidden = false; }
  }
}
function importContextFolder(folder) {
  if (!folder) return;
  $('#session-dialog').close();
  openAgent({ name: folder.name, instructions: folder.instructions, repositories: [], mcp: {}, contextDirectory: folder.directory, primaryFile: folder.primaryFile }, { startSession: true });
}
function openAgent(profile = null, { startSession = false } = {}) {
  startSessionAfterSave = startSession;
  $('#save-agent').textContent = startSession ? 'Save and start session' : 'Save agent';
  editingProfile = profile?.id || null;
  $('#delete-agent').hidden = !editingProfile;
  repositories = [...(profile?.repositories || [])];
  contextDirectory = profile?.contextDirectory || null;
  primaryFile = profile?.primaryFile || null;
  renderContextFolder();
  configChoices($('#agent-config-source'), profile && Object.hasOwn(profile, 'configFile') ? profile.configFile : undefined, 'Inherit global default');
  $('#agent-dialog-title').textContent = profile?.id ? 'Edit agent' : 'New agent';
  $('#agent-name').value = profile?.name || '';
  $('#agent-model').value = profile?.model || '';
  $('#agent-instructions').value = profile?.instructions || '';
  $('#agent-mcp').value = profile ? JSON.stringify(profile.mcp, null, 2) : '{}';
  $('#form-error').hidden = true;
  renderRepositories();
  $('#agent-dialog').showModal();
}
function renderRepositories() {
  $('#repository-list').replaceChildren();
  repositories.forEach((directory, i) => {
    const row = element('div', undefined, 'repository-row');
    row.append(element('span', directory));
    if (i === 0) row.append(element('small', 'PRIMARY'));
    const remove = button('×', () => { repositories.splice(i, 1); renderRepositories(); }, 'icon');
    remove.setAttribute('aria-label', `Remove ${directory}`);
    row.append(remove);
    $('#repository-list').append(row);
  });
}
async function createSession() {
  if (extraContextLoading) throw new Error('Wait for the context files to finish loading.');
  if (!selectedProfile) { openAgent(); return; }
  $('#new-session').disabled = true;
  $('#welcome-create').disabled = true;
  try {
    const session = await api.createSession(selectedProfile, extraContextFiles.map(file => file.path), $('#new-session-name').value, $('#new-session-auto-approve').checked);
    extraContextFiles = [];
    $('#new-session-name').value = '';
    $('#new-session-auto-approve').checked = false;
    await refresh();
    await selectSession(session.id);
  } finally { $('#new-session').disabled = false; $('#welcome-create').disabled = false; }
}
function context(session) {
  $('#context-content').replaceChildren();
  const container = $('#context-content');
  container.append(element('h3', session.profile.name), element('p', 'Configuration saved when this session was created.', 'muted'),
    element('h4', 'MODEL'), element('p', selectedModelLabel(session.controls?.model || session.profile.model), 'model'), element('h4', 'CONTEXT FOLDER'), linkedText('p', session.profile.contextDirectory ? `[${session.profile.contextDirectory}](<${session.profile.contextDirectory}>)` : 'None', 'repo'),
    element('h4', 'WORKING DIRECTORY'), linkedText('p', `[${session.directory}](<${session.directory}>)`, 'repo'), element('h4', 'REPOSITORIES'));
  if (!session.profile.repositories.length) container.append(element('p', 'No repositories selected. The agent can ask for paths.', 'muted'));
  session.profile.repositories.forEach(directory => container.append(linkedText('div', `[${directory}](<${directory}>)`, 'repo')));
  if (session.extraContext?.length) {
    container.append(element('h4', 'EXTRA CONTEXT'));
    for (const file of session.extraContext) {
      const details = element('details', undefined, 'session-context-document');
      const summary = element('summary', file.name);
      summary.title = file.path;
      details.append(summary, element('pre', file.content));
      container.append(details);
    }
  }
  container.append(element('h4', 'INSTRUCTIONS'), element('pre', session.profile.instructions),
    element('h4', 'OPENCODE SESSION'), element('p', session.nativeID, 'repo'));
}
async function selectSession(id) {
  exitRoomView();
  saveSessionView();
  renderedSessionID = null;
  viewedCompletion = null;
  escapeTap = null;
  clearTimeout(pollTimer);
  selectionVersion++;
  selectedSession = id;
  stateSignature = '';
  requestSignature = '';
  harness = null;
  harnessLoading = false;
  busy = false;
  sending = false;
  const session = workspace.sessions.find(s => s.id === id);
  $('#welcome').hidden = true;
  $('#conversation').hidden = false;
  $('#rename').hidden = false;
  $('#integrations').disabled = false;
  $('#archive').hidden = false;
  $('#delete-session').hidden = false;
  $('#archive').textContent = session.archived ? 'Restore' : 'Archive';
  $('#title').textContent = session.title;
  renderApprovalMode();
  $('#breadcrumb').textContent = session.profile.name.toUpperCase();
  $('#messages').replaceChildren(element('p', 'Restoring conversation…', 'muted'));
  $('#requests').replaceChildren();
  $('#prompt').value = '';
  $('#status').textContent = 'Connecting';
  controls();
  context(session);
  renderSidebar();
  await Promise.all([poll(id, selectionVersion), loadHarness(id, selectionVersion)]);
  $('#prompt').focus({preventScroll:true});
}
function controls() {
  renderPromptLinks();
  $('#send').disabled = stopping || sending || resolvingFiles || !harness || harnessLoading || !harness.models.some(model => model.key === harness.selection.model);
  $('#send').textContent = busy ? 'Queue ↑' : 'Send ↑';
  for (const id of ['session-mode', 'session-model', 'session-variant', 'open-commands', 'session-config', 'fork-session', 'compact-session']) {
    $("#" + id).disabled = busy || sending || harnessLoading || !harness;
  }
  if (harness && !harness.models.find(model => model.key === harness.selection.model)?.variants.length) $('#session-variant').disabled = true;
  if (!harness?.commands.length) $('#open-commands').disabled = true;
  $('#refresh-harness').disabled = busy || sending || harnessLoading;
  $('#stop').hidden = !busy && !sending;
  $('#stop').disabled = stopping;
  $('#add-file-paths').disabled = resolvingFiles || sending;
  $('#add-file-paths').textContent = resolvingFiles ? 'Adding…' : '＋ Files';
  $('#status').classList.toggle('busy', busy);
}

function sessionMessageLink(target) {
  const match = /^agent-desk:\/\/session\/([^/?#]+)\/([^/?#]+)$/.exec(target);
  if (!match) return null;
  try { return { sessionID:decodeURIComponent(match[1]), messageID:decodeURIComponent(match[2]) }; } catch { return null; }
}
async function openSourceMessage(source) {
  await refresh();
  if (!workspace.sessions.some(session => session.id === source.sessionID)) throw new Error('The source session has been deleted. The shared text is still available here.');
  await selectSession(source.sessionID);
  const entry = [...$('#messages').querySelectorAll('.message-entry')].find(node => node.dataset.scrollId === source.messageID);
  if (!entry) throw new Error('The source message is no longer available.');
  const scroller = $('#messages');
  scroller.scrollTop += entry.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 40;
  entry.classList.add('source-message-highlight');
  setTimeout(() => entry.classList.remove('source-message-highlight'), 2000);
  updateConversationDate();
}
function discussionRoomLink(target) { return /^agent-desk:\/\/room\/([a-z0-9-]+)$/i.exec(target); }
function bindMessageLink(link, target) {
  target = target.trim();
  const roomLink = discussionRoomLink(target);
  if (roomLink) {
    link.href = '#'; link.title = 'Open discussion room in Agent Desk';
    link.onclick = event => { event.preventDefault(); run(async () => { await refresh(); if (!workspace.rooms.some(room => room.id === roomLink[1])) throw new Error('The discussion room was deleted. The shared context is still available.'); await selectRoom(roomLink[1]); }); };
    return;
  }
  const source = sessionMessageLink(target);
  if (source) {
    link.href = '#'; link.title = 'Open the original message in Agent Desk';
    link.onclick = event => { event.preventDefault(); run(() => openSourceMessage(source)); };
    return;
  }
  if (!target || /[\x00-\x1f]/.test(target) || (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^(?:https?:|file:|[a-z]:[\\/])/i.test(target))) {
    link.replaceWith(...link.childNodes);
    return;
  }
  link.href = /^https?:\/\//i.test(target) ? target : '#';
  link.title = `Open ${target} (⌘/Ctrl + click)`;
  const id = selectedSession || roomLinkSession;
  link.onclick = event => {
    event.preventDefault();
    if (window.getSelection()?.toString() && !event.metaKey && !event.ctrlKey) return;
    run(() => api.openMessageLink(id, target));
  };
  link.onauxclick = event => { if (event.button === 1) { event.preventDefault(); run(() => api.openMessageLink(id, target)); } };
}
const escapeMarkdownHTML = text => String(text).replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[character]);
const markdownParser = new marked.Marked({
  gfm: true,
  renderer: {
    html({ text }) { return escapeMarkdownHTML(text); },
    link({ href, tokens }) { return `<a href="#" data-desk-target="${escapeMarkdownHTML(href)}">${this.parser.parseInline(tokens)}</a>`; },
    image({ href, text }) { return `<a href="#" data-desk-target="${escapeMarkdownHTML(href)}">${escapeMarkdownHTML(text || 'Image')}</a>`; },
  },
});
function markdownText(text, className) {
  const node = element('div', undefined, `${className} markdown-body`);
  node.append(DOMPurify.sanitize(markdownParser.parse(text), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ['p','h1','h2','h3','h4','h5','h6','strong','em','del','blockquote','ul','ol','li','pre','code','hr','br','a','table','thead','tbody','tr','th','td','input'],
    ALLOWED_ATTR: ['href','data-desk-target','class','start','align','type','checked','disabled'],
    ALLOW_DATA_ATTR: false,
  }));
  node.querySelectorAll('a[data-desk-target]').forEach(link => {
    const target = link.dataset.deskTarget;
    link.removeAttribute('data-desk-target');
    bindMessageLink(link, target);
  });
  node.querySelectorAll('code').forEach(code => {
    if (code.closest('pre')) return;
    const linked = linkedText('span', '`' + code.textContent + '`');
    const links = linked.querySelectorAll('a');
    if (links.length === 1 && linked.textContent === code.textContent) code.replaceChildren(links[0]);
  });
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('a, pre, code')) textNodes.push(walker.currentNode);
  textNodes.forEach(textNode => textNode.replaceWith(...linkedText('span', textNode.textContent, undefined, true).childNodes));
  node.querySelectorAll('table').forEach(table => {
    const scroll = element('div', undefined, 'markdown-table-scroll');
    table.replaceWith(scroll); scroll.append(table);
  });
  return node;
}
function linkedText(tag, text, className, plain = false, literal = false) {
  const node = element(tag, undefined, className);
  // Keep model output as text; only recognized links become DOM elements.
  const pattern = /\[([^\]\n]+)\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)|`([^`\n]+)`|https?:\/\/[^\s<>`]+|file:\/\/[^\s<>`]+|(?:~[\\/]|\/[A-Za-z0-9_.-]|[A-Za-z]:[\\/]|(?:\.{1,2}[\\/])?[A-Za-z0-9_.-]+[\\/])[^\s<>`]*\.[A-Za-z0-9]{1,12}(?::\d+(?::\d+)?)?|\b[A-Za-z0-9_.-]+\.(?:md|html?|pdf|txt|json|ya?ml|csv|png|jpe?g|svg|log|mjs|cjs|jsx?|tsx?|py|go|rs|java|css|toml|xml|sql|zip|xlsx|docx)\b/g;
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    node.append(document.createTextNode(text.slice(end, match.index)));
    if (plain && (match[1] !== undefined || match[3] !== undefined)) {
      node.append(document.createTextNode(match[0])); end = match.index + match[0].length; continue;
    }
    const markdown = match[1] !== undefined;
    let target = markdown ? match[2].replace(/^<|>$/g, '') : match[3] ?? match[0];
    let suffix = '';
    if (!markdown && match[3] === undefined) {
      const trimmed = target.replace(/[.,;!?]+$/, '');
      suffix = target.slice(trimmed.length); target = trimmed;
      while (target.endsWith(')') && (target.match(/\)/g)?.length || 0) > (target.match(/\(/g)?.length || 0)) {
        target = target.slice(0, -1); suffix = ')' + suffix;
      }
    }
    const web = /^https?:\/\//i.test(target);
    const local = !/^[a-z][a-z0-9+.-]*:/i.test(target) || /^(?:file:|[a-z]:[\\/])/i.test(target);
    const file = /^(?:file:|[~./\\]|[a-z]:[\\/])/i.test(target) || /[\\/].*\.[a-z0-9]+(?::\d+(?::\d+)?)?$/i.test(target) || /^[^\n]+\.(?:md|html?|pdf|txt|json|ya?ml|csv|png|jpe?g|svg|log|mjs|cjs|jsx?|tsx?|py|go|rs|java|css|toml|xml|sql|zip|xlsx|docx)$/i.test(target);
    if (web || (markdown && (sessionMessageLink(target) || discussionRoomLink(target))) || (local && (markdown || file))) {
      const link = element('a', literal ? match[0].slice(0, match[0].length - suffix.length) : markdown ? match[1] : target);
      bindMessageLink(link, target);
      node.append(link, document.createTextNode(suffix));
    } else node.append(document.createTextNode(match[0]));
    end = match.index + match[0].length;
  }
  node.append(document.createTextNode(text.slice(end)));
  return node;
}
// Keep the native textarea for editing, selection and IME. Its visual mirror
// preserves every character, so link styling never changes the submitted text.
function renderPromptLinks() {
  const prompt = $('#prompt');
  const mirror = $('#prompt-highlights');
  if (mirror.textContent !== prompt.value) {
    mirror.replaceChildren(...linkedText('div', prompt.value, undefined, false, true).childNodes);
    mirror.querySelectorAll('a').forEach(link => { link.tabIndex = -1; });
  }
  mirror.style.width = `${prompt.clientWidth}px`;
  $('#prompt-link-viewport').style.height = `${prompt.clientHeight}px`;
  mirror.style.transform = `translate(${-prompt.scrollLeft}px, ${-prompt.scrollTop}px)`;
}
function promptLinkAt(event) {
  return [...$('#prompt-highlights').querySelectorAll('a')].find(link =>
    [...link.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom));
}
$('#prompt').addEventListener('input', renderPromptLinks);
$('#prompt').addEventListener('scroll', renderPromptLinks);
new ResizeObserver(renderPromptLinks).observe($('#prompt'));
$('#prompt').addEventListener('mousedown', event => {
  if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return;
  const link = promptLinkAt(event);
  if (link) { event.preventDefault(); link.dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true, metaKey:event.metaKey, ctrlKey:event.ctrlKey })); }
});
$('#prompt').addEventListener('mousemove', event => {
  const link = promptLinkAt(event);
  $('#prompt').style.cursor = link && (event.metaKey || event.ctrlKey) ? 'pointer' : '';
  $('#prompt').title = link?.title || '';
});
function setContextCollapsed(collapsed) {
  document.body.classList.toggle('context-collapsed', collapsed);
  $('#toggle-context').setAttribute('aria-expanded', String(!collapsed));
  $('#toggle-context').setAttribute('aria-label', collapsed ? 'Show context' : 'Hide context');
  $('#toggle-context').title = collapsed ? 'Show context' : 'Hide context';
  localStorage.setItem('context-collapsed', String(collapsed));
}
setContextCollapsed(localStorage.getItem('context-collapsed') === 'true');
$('#toggle-context').onclick = () => setContextCollapsed(!document.body.classList.contains('context-collapsed'));
function setHarnessCollapsed(collapsed) {
  $('#harness-controls').hidden = collapsed;
  const toggle = $('#toggle-harness');
  toggle.setAttribute('aria-expanded', String(!collapsed));
  toggle.setAttribute('aria-label', collapsed ? 'Show agent options' : 'Hide agent options');
  toggle.title = collapsed ? 'Show agent options' : 'Hide agent options';
  localStorage.setItem('harness-collapsed', String(collapsed));
}
setHarnessCollapsed(localStorage.getItem('harness-collapsed') === 'true');
$('#toggle-harness').onclick = () => setHarnessCollapsed(!$('#harness-controls').hidden);

const composerResizer = $('#composer-resizer');
let composerHeight = Number(localStorage.getItem('composer-height')) || 65;
let composerDrag = null;
function resizeComposer(height = composerHeight) {
  const conversation = $('#conversation');
  if (conversation.hidden) return;
  const prompt = $('#prompt');
  const outerHeight = node => {
    if (node.hidden) return 0;
    const style = getComputedStyle(node);
    return node.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
  };
  const overhead = ['#requests', '#composer-resizer', '.harness-toggle-bar', '#harness-controls', '.persistence-note']
    .reduce((sum, selector) => sum + outerHeight($(selector)), 0)
    + outerHeight($('#composer')) - prompt.getBoundingClientRect().height;
  const maximum = Math.max(65, Math.floor(conversation.clientHeight - overhead - 100));
  const value = Math.max(65, Math.min(maximum, height));
  prompt.style.height = `${value}px`;
  composerResizer.setAttribute('aria-valuemin', '65');
  composerResizer.setAttribute('aria-valuemax', String(maximum));
  composerResizer.setAttribute('aria-valuenow', String(value));
  return value;
}
function saveComposerHeight(value) {
  composerHeight = value;
  localStorage.setItem('composer-height', String(value));
}
composerResizer.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  composerResizer.focus();
  composerDrag = { pointerID:event.pointerId, y:event.clientY, height:$('#prompt').getBoundingClientRect().height };
  composerResizer.setPointerCapture(event.pointerId);
  composerResizer.classList.add('resizing');
  document.body.classList.add('resizing-composer');
});
composerResizer.addEventListener('pointermove', event => {
  if (composerDrag?.pointerID === event.pointerId) composerHeight = resizeComposer(composerDrag.height + composerDrag.y - event.clientY);
});
composerResizer.addEventListener('lostpointercapture', () => {
  if (!composerDrag) return;
  saveComposerHeight($('#prompt').getBoundingClientRect().height);
  composerDrag = null;
  composerResizer.classList.remove('resizing');
  document.body.classList.remove('resizing-composer');
});
composerResizer.addEventListener('keydown', event => {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const current = $('#prompt').getBoundingClientRect().height;
  saveComposerHeight(resizeComposer(event.key === 'Home' ? 65 : event.key === 'End' ? Infinity : current + (event.key === 'ArrowUp' ? 24 : -24)));
});
new ResizeObserver(() => resizeComposer()).observe($('#conversation'));
new ResizeObserver(() => resizeComposer()).observe($('#harness-controls'));
new ResizeObserver(() => resizeComposer()).observe($('#requests'));


let copiedToastTimer;
function copySelection() {
  const active = document.activeElement;
  const editable = active?.matches('textarea, input:not([type=password])') && typeof active.selectionStart === 'number';
  const text = editable ? active.value.slice(active.selectionStart, active.selectionEnd) : window.getSelection()?.toString();
  if (!text || active?.matches('input[type=password]')) return;
  run(async () => {
    await api.copyText(text);
    const toast = $('#copied-toast');
    clearTimeout(copiedToastTimer);
    if (!toast.matches(':popover-open')) toast.showPopover();
    copiedToastTimer = setTimeout(() => toast.hidePopover(), 1000);
  });
}
document.addEventListener('mouseup', copySelection);
document.addEventListener('keyup', event => { if (event.key === 'Shift' || event.shiftKey || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a')) copySelection(); });
function textPreview(text) {
  text = typeof text === 'string' ? text.trim() : '';
  const firstLine = text.split(/\r?\n/, 1)[0].trim();
  return firstLine.slice(0, 160).trimEnd() + (text.includes('\n') || firstLine.length > 160 ? '…' : '');
}
function toolPreview(part) {
  const input = part.state?.input;
  const candidates = [input?.description, part.state?.title, input?.command,
    input?.pattern && [input.pattern, input.path].filter(Boolean).join(' · '),
    input?.filePath, input?.path, input?.query, input?.url, typeof input === 'string' ? input : ''];
  const text = candidates.find(value => typeof value === 'string' && value.trim())?.trim() || '';
  return textPreview(text);
}
function activityDuration(part, running = false) {
  const time = { ...part.state?.time, ...part.time };
  const start = time.start ?? time.ran ?? time.created;
  const end = time.end ?? time.completed;
  if (!Number.isFinite(start) || start <= 0 || (end != null && (!Number.isFinite(end) || end < start)) || (end == null && !running)) return null;
  const duration = element('span', undefined, 'activity-duration');
  duration.dataset.start = String(start);
  if (end != null) duration.dataset.end = String(end);
  return duration;
}
function refreshActivityDurations(now = Date.now()) {
  document.querySelectorAll('.activity-duration').forEach(node => {
    const elapsed = Math.max(0, (Number(node.dataset.end ?? now) - Number(node.dataset.start)) / 1000);
    const label = elapsed < 60 ? `${elapsed.toFixed(1)}s` : `${Math.floor(elapsed / 60)}m ${Math.floor(elapsed % 60)}s`;
    if (node.textContent !== ` · ${label}`) node.textContent = ` · ${label}`;
  });
}
const messageDateFormat = new Intl.DateTimeFormat('en-GB', { day:'2-digit', month:'short', year:'numeric' });
const messageShortDateFormat = new Intl.DateTimeFormat('en-GB', { day:'2-digit', month:'short' });
const messageClockFormat = new Intl.DateTimeFormat('en-GB', { hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
const messageFullTimeFormat = new Intl.DateTimeFormat('en-GB', { dateStyle:'full', timeStyle:'long' });
function messageCreated(message) {
  const candidates = [message.info.time?.created, ...message.parts.map(part => part.time?.created ?? part.time?.start ?? part.state?.time?.start)];
  return candidates.find(value => typeof value === 'number' && value > 0 && Number.isFinite(new Date(value).getTime())) ?? null;
}
function messageTimestamp(created) {
  const date = new Date(created);
  const node = element('time', undefined, 'message-timestamp');
  node.dateTime = date.toISOString();
  node.title = messageFullTimeFormat.format(date);
  node.append(element('span', messageShortDateFormat.format(date), 'message-date'), element('span', messageClockFormat.format(date), 'message-clock'));
  return node;
}
function firstVisibleMessage(entries, top) {
  let low = 0, high = entries.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (entries[middle].getBoundingClientRect().bottom <= top) low = middle + 1;
    else high = middle;
  }
  return entries[low];
}
function updateConversationDate() {
  const scroller = $('#messages');
  const badge = scroller.querySelector('.conversation-date');
  if (!badge) return;
  const top = scroller.getBoundingClientRect().top + 40;
  const entries = [...scroller.querySelectorAll('.message-entry')];
  const current = firstVisibleMessage(entries, top) || entries.at(-1);
  badge.hidden = !current?.dataset.created;
  if (current?.dataset.created) {
    const label = messageDateFormat.format(Number(current.dataset.created));
    if (badge.firstChild.textContent !== label) badge.firstChild.textContent = label;
  }
}
let conversationDateFrame;
function scheduleConversationDate() {
  if (conversationDateFrame) return;
  conversationDateFrame = requestAnimationFrame(() => { conversationDateFrame = null; updateConversationDate(); });
}
$('#messages').addEventListener('scroll', scheduleConversationDate);
$('#messages').addEventListener('toggle', scheduleConversationDate, true);
new ResizeObserver(scheduleConversationDate).observe($('#messages'));
let renderedSessionID = null;
let sessionViewTimer;
function sessionViewKey(id) { return `session-view:${id}`; }
function readSessionView(id) {
  try {
    const view = JSON.parse(localStorage.getItem(sessionViewKey(id)));
    if (!view || typeof view.atBottom !== 'boolean' || !Number.isFinite(view.top) || view.top < 0) return null;
    return { atBottom:view.atBottom, top:view.top, anchor:typeof view.anchor === 'string' ? view.anchor : null,
      offset:Number.isFinite(view.offset) ? view.offset : 0, expanded:Array.isArray(view.expanded) ? view.expanded.filter(id=>typeof id === 'string') : [] };
  } catch { return null; }
}
function captureSessionView() {
  const scroller = $('#messages');
  const top = scroller.getBoundingClientRect().top;
  const anchor = firstVisibleMessage(scroller.querySelectorAll('.message-entry[data-scroll-id]'), top);
  return { top:scroller.scrollTop, atBottom:scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 24,
    anchor:anchor?.dataset.scrollId || null, offset:anchor ? top - anchor.getBoundingClientRect().top : 0,
    expanded:[...scroller.querySelectorAll('details[open][data-activity-id]')].map(node=>node.dataset.activityId) };
}
function saveSessionView() {
  clearTimeout(sessionViewTimer);
  if (!renderedSessionID || renderedSessionID !== selectedSession) return;
  try { localStorage.setItem(sessionViewKey(renderedSessionID), JSON.stringify(captureSessionView())); } catch {}
}
function scheduleSessionViewSave() {
  if (!renderedSessionID || renderedSessionID !== selectedSession) return;
  clearTimeout(sessionViewTimer);
  sessionViewTimer = setTimeout(saveSessionView, 150);
}
function forgetSessionView(id) { try { localStorage.removeItem(sessionViewKey(id)); } catch {} }
$('#messages').addEventListener('scroll', scheduleSessionViewSave);
$('#messages').addEventListener('toggle', scheduleSessionViewSave, true);
window.addEventListener('beforeunload', saveSessionView);
function restoreSessionView(view) {
  const scroller = $('#messages');
  if (!view || view.atBottom) { scroller.scrollTop = scroller.scrollHeight; return; }
  const anchor = [...scroller.querySelectorAll('.message-entry[data-scroll-id]')].find(entry => entry.dataset.scrollId === view.anchor);
  scroller.scrollTop = anchor ? scroller.scrollTop + anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top + view.offset : view.top;
}
// Preserve unchanged nodes, including expanded activity bodies and text selection.
function reconcileMessageChildren(parent, children) {
  const keep = new Set(children);
  for (const child of [...parent.childNodes]) if (!keep.has(child)) child.remove();
  let next = parent.firstChild;
  for (const child of children) {
    if (child === next) next = next.nextSibling;
    else parent.insertBefore(child, next);
  }
}
function renderActivityBody(details, render) {
  let rendered = false;
  const show = () => {
    if (!details.open || rendered) return;
    rendered = true;
    render();
  };
  details.addEventListener('toggle', show);
  show();
}
function renderMessages(messages) {
  const scroller = $('#messages');
  const view = renderedSessionID === selectedSession ? captureSessionView() : readSessionView(selectedSession);
  const openActivities = new Set(view?.expanded || []);
  const reuse = renderedSessionID === selectedSession;
  const entries = new Map(reuse ? [...scroller.querySelectorAll('.message-entry')].map(node => [node.dataset.scrollId, node]) : []);
  const articles = new Map(reuse ? [...scroller.querySelectorAll('article[data-group-id]')].map(node => [node.dataset.groupId, node]) : []);
  const dateBadge = (reuse && scroller.querySelector('.conversation-date')) || element('div', undefined, 'conversation-date');
  dateBadge.setAttribute('aria-live', 'off');
  if (!dateBadge.firstChild) { dateBadge.hidden = true; dateBadge.append(element('span')); }
  const children = [dateBadge];
  const groups = [];
  if (!messages.length) {
    const empty = element('div', undefined, 'empty-chat');
    empty.append(element('h2', 'Let’s get started.'), element('p', 'Your agent’s instructions and repositories are ready.'));
    children.push(empty);
  }
  let article;
  let group;
  let groupChildren;
  let counter;
  let commands = 0;
  let thoughts = 0;
  let previousIdentity = null;
  let previousDay = null;
  for (const [messageIndex, message] of messages.entries()) {
    const assistant = message.info.role === 'assistant';
    const created = messageCreated(message);
    const day = created ? messageDateFormat.format(created) : null;
    const reported = { agent: message.info.agent || '', providerID: message.info.providerID || '', modelID: message.info.modelID || '' };
    const identity = assistant && !Object.values(reported).some(Boolean) && previousIdentity ? previousIdentity : reported;
    const continuation = assistant && previousIdentity && (!day || !previousDay || day === previousDay) && JSON.stringify(identity) === JSON.stringify(previousIdentity);
    if (!continuation) {
      const groupID = String(message.info.id || messageIndex);
      article = articles.get(groupID) || element('article', undefined, `message ${message.info.role}`);
      article.className = `message ${message.info.role}`;
      article.dataset.groupId = groupID;
      groupChildren = [];
      group = {article, children:groupChildren};
      groups.push(group);
      const label = assistant ? ['Agent', identity.agent,
        identity.providerID && identity.modelID ? selectedModelLabel(`${identity.providerID}/${identity.modelID}`) : ''].filter(Boolean).join(' · ') : 'You';
      const headingSignature = JSON.stringify([label, !!message.info.queued, message.info.queued && busy]);
      let heading = article.querySelector(':scope > .message-label');
      if (heading?.renderSignature !== headingSignature) {
        heading = element('div', label, 'message-label');
        heading.renderSignature = headingSignature;
        if (message.info.queued) {
          heading.append(element('span', 'Queued', 'queued-label'));
          const resume = element('button', 'Continue', 'quiet resume-message');
          resume.type = 'button';
          resume.hidden = busy;
          resume.onclick = () => run(async () => {
            resume.disabled = true;
            try { await api.resumeMessage(selectedSession, message.info.id); await poll(selectedSession, selectionVersion); }
            finally { resume.disabled = false; }
          });
          heading.append(resume);
        }
      }
      groupChildren.push(heading);
      counter = assistant ? article.querySelector(':scope > .activity-summary') || element('div', undefined, 'activity-summary') : null;
      group.counter = counter;
      commands = 0; thoughts = 0;
      if (counter) groupChildren.push(counter);
      children.push(article);
    }
    previousIdentity = assistant ? identity : null;
    previousDay = assistant ? day || previousDay : day;
    const key = String(message.info.id || messageIndex);
    const active = busy && (messageIndex === messages.length - 1 || message.parts.some(part => part.type === 'tool' && part.state?.status === 'running'));
    const signature = JSON.stringify([message, active]);
    const previous = entries.get(key);
    commands += message.parts.filter(part => part.type === 'tool').length;
    thoughts += assistant ? message.parts.filter(part => part.type === 'reasoning').length : 0;
    group.commands = commands;
    group.thoughts = thoughts;
    if (previous?.renderSignature === signature) { groupChildren.push(previous); continue; }
    const entry = element('div', undefined, 'message-entry');
    entry.dataset.scrollId = key;
    entry.renderSignature = signature;
    const content = element('div', undefined, 'message-content');
    if (created) { entry.dataset.created = created; entry.classList.add('has-timestamp'); entry.append(messageTimestamp(created)); }
    entry.append(content); groupChildren.push(entry);
    const shareText = message.parts.filter(part => part.type === 'text' && !part.synthetic).map(part => part.text || '').join('\n\n').trim();
    if (message.info.id && (shareText || message.parts.some(part => part.type === 'reasoning' && part.text))) {
      const action = element('button', '⋮', 'icon message-menu-toggle');
      action.type = 'button'; action.title = 'Message options'; action.setAttribute('aria-label', 'Message options');
      action.setAttribute('aria-haspopup', 'menu');
      action.onmousedown = event => { if (window.getSelection()?.toString()) event.preventDefault(); };
      const open = event => openMessageMenu(event, entry, message.info.id, shareText, action);
      action.onclick = open; entry.oncontextmenu = event => { if (!event.target.closest('a')) open(event); };
      entry.append(action);
    }

    for (const [partIndex, part] of message.parts.entries()) {
      const activityID = `${message.info.id || messageIndex}:${part.id || partIndex}`;
      if (part.type === 'text' && !part.synthetic && part.text) content.append(assistant ? markdownText(part.text, 'message-text') : linkedText('p', part.text, 'message-text'));
      if (assistant && part.type === 'reasoning') {
        const thought = element('details', undefined, 'thought');
        thought.dataset.activityId = activityID;
        thought.open = openActivities.has(activityID);
        const summary = element('summary', 'Thought');
        const running = busy && messageIndex === messages.length - 1 && message.info.time?.completed == null;
        const duration = activityDuration(part, running);
        if (duration) summary.append(duration);
        const preview = textPreview(part.text);
        if (preview) summary.append(element('span', preview, 'thought-preview'));
        thought.append(summary);
        renderActivityBody(thought, () => thought.append(part.text ? markdownText(part.text, 'thought-text') : element('p', running ? 'Thinking…' : 'No reasoning text available.', 'thought-text')));
        content.append(thought);
      }
      if (part.type === 'tool') {
        const tool = element('details', undefined, 'tool');
        tool.dataset.activityId = activityID;
        tool.open = openActivities.has(activityID);
        const summary = element('summary', `Command · ${part.tool} · ${part.state?.status || 'pending'}`);
        const duration = activityDuration(part, busy && part.state?.status === 'running');
        if (duration) summary.append(duration);
        const preview = toolPreview(part);
        if (preview) summary.append(element('span', preview, 'tool-preview'));
        tool.append(summary);
        renderActivityBody(tool, () => {
          if (part.state?.input) tool.append(element('pre', JSON.stringify(part.state.input, null, 2)));
          if (part.state?.output) tool.append(linkedText('pre', part.state.output));
          if (part.state?.error) tool.append(element('pre', part.state.error));
        });
        content.append(tool);
      }
    }
    if (message.info.error) content.append(element('p', message.info.error.data?.message || JSON.stringify(message.info.error), 'message-error'));
  }
  for (const group of groups) {
    if (group.counter) {
      const {commands, thoughts} = group;
      const label = [commands && `${commands} command${commands === 1 ? '' : 's'}`, thoughts && `${thoughts} thought${thoughts === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
      group.counter.hidden = !label;
      if (group.counter.textContent !== label) group.counter.textContent = label;
    }
    reconcileMessageChildren(group.article, group.children);
  }
  reconcileMessageChildren(scroller, children);
  refreshActivityDurations();
  restoreSessionView(view);
  renderedSessionID = selectedSession;
  updateConversationDate();
}
let messageMenuSource = null;
let shareSource = null;
let sharedDestination = null;
let sharedToastTimer;
function openMessageMenu(event, entry, messageID, text, trigger) {
  event.preventDefault();
  const selection = window.getSelection();
  const selected = selection?.rangeCount && entry.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection.toString().trim() : '';
  messageMenuSource = { sessionID:selectedSession, messageID, text, selected, trigger };
  $('#share-whole-message').disabled = !text;
  $('#share-selected-text').disabled = !selected;
  const menu = $('#message-context-menu');
  menu.style.left = '0px'; menu.style.top = '0px';
  menu.showPopover();
  const bounds = menu.getBoundingClientRect(), buttonBounds = trigger.getBoundingClientRect();
  const x = event.type === 'contextmenu' ? event.clientX : buttonBounds.right;
  const y = event.type === 'contextmenu' ? event.clientY : buttonBounds.bottom;
  menu.style.left = `${Math.max(8, Math.min(x - bounds.width, window.innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
  [...menu.querySelectorAll('button')].find(button => !button.disabled)?.focus();
}
async function openShareDialog(selectionOnly) {
  const source = messageMenuSource;
  if (!source) return;
  const text = selectionOnly ? source.selected : source.text;
  $('#message-context-menu').hidePopover();
  if (!text) return;
  await refresh();
  const origin = workspace.sessions.find(session => session.id === source.sessionID);
  if (!origin) throw new Error('The source session is no longer available.');
  shareSource = source;
  $('#share-destination').replaceChildren();
  for (const session of orderedSidebarItems('sessions').filter(session => session.id !== source.sessionID && !session.archived)) {
    const option = element('option', `${session.title} · ${session.profile.name}`);
    option.value = session.id; $('#share-destination').append(option);
  }
  $('#share-origin').textContent = `From “${origin.title}” · ${selectionOnly ? 'Selected text' : 'Complete message'}`;
  $('#share-text').value = text; $('#share-instruction').value = '';
  $('#share-error').textContent = 'Create or restore another session to share context with it.';
  $('#share-error').hidden = !!$('#share-destination').options.length;
  $('#send-share').disabled = !$('#share-destination').options.length;
  $('#share-dialog').showModal();
}
$('#share-whole-message').onclick = () => run(() => openShareDialog(false));
$('#share-selected-text').onclick = () => run(() => openShareDialog(true));
$('#message-context-menu').onkeydown = event => {
  const buttons = [...$('#message-context-menu').querySelectorAll('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus(); }
  if (event.key === 'Escape') { event.preventDefault(); $('#message-context-menu').hidePopover(); messageMenuSource?.trigger.focus(); }
};
function closeShareDialog() { if (!$('#cancel-share').disabled) $('#share-dialog').close(); }
$('#close-share').onclick = closeShareDialog;
$('#cancel-share').onclick = closeShareDialog;
$('#share-dialog').addEventListener('cancel', event => { if ($('#cancel-share').disabled) event.preventDefault(); });
$('#share-form').onsubmit = async event => {
  event.preventDefault();
  if (!shareSource || $('#send-share').disabled) return;
  const source = shareSource;
  const targetID = $('#share-destination').value;
  $('#send-share').disabled = true; $('#cancel-share').disabled = true; $('#close-share').disabled = true;
  $('#send-share').textContent = 'Sending…'; $('#share-error').hidden = true;
  try {
    const result = await api.shareMessage(source.sessionID, source.messageID, targetID, $('#share-text').value, $('#share-instruction').value);
    $('#share-dialog').close();
    sharedDestination = result.sessionID;
    $('#shared-toast span').textContent = `${result.queued ? 'Queued for' : 'Sent to'} “${result.title}”`;
    clearTimeout(sharedToastTimer); $('#shared-toast').showPopover();
    sharedToastTimer = setTimeout(() => $('#shared-toast').hidePopover(), 8000);
    await refresh();
  } catch (error) { $('#share-error').textContent = errorText(error); $('#share-error').hidden = false; }
  finally { $('#send-share').disabled = !$('#share-destination').options.length; $('#cancel-share').disabled = false; $('#close-share').disabled = false; $('#send-share').textContent = 'Send to session'; }
};
$('#open-shared-session').onclick = () => run(async () => { $('#shared-toast').hidePopover(); await refresh(); if (!workspace.sessions.some(session => session.id === sharedDestination)) throw new Error('The destination session has been deleted.'); await selectSession(sharedDestination); });
$('#dismiss-shared-toast').onclick = () => $('#shared-toast').hidePopover();
function renderRequests(permissions, questions, id, container = $('#requests'), onReply = () => { requestSignature = ''; }, allowAlways = true) {
  container.replaceChildren();
  for (const permission of permissions) {
    const card = element('div', undefined, 'request');
    card.append(element('strong', 'Approval required'), element('p', permission.permission), element('pre', permission.patterns.join('\n')));
    const choices = [['Allow once', 'once']];
    if (allowAlways && permission.always?.length) {
      const details = element('details');
      details.append(element('summary', 'Patterns covered by “Allow matching actions”'), element('pre', permission.always.join('\n')),
        element('p', permission.durable ? 'OpenCode saves these approvals for this project, including after a restart. New patterns still ask.' : 'OpenCode will approve these patterns for the current OpenCode session. New patterns still ask; approvals may need to be renewed after a restart.', 'muted'));
      card.append(details);
      choices.push(['Allow matching actions', 'always']);
    }
    choices.push(['Reject', 'reject']);
    for (const [label, reply] of choices) {
      card.append(button(label, async () => {
        const buttons = card.querySelectorAll('button');
        buttons.forEach(button => { button.disabled = true; });
        try {
          await api.replyPermission(id, permission.id, reply);
          onReply();
        } finally { buttons.forEach(button => { button.disabled = false; }); }
      }, reply === 'once' ? 'primary' : 'quiet'));
    }
    container.append(card);
  }
  for (const request of questions) {
    const form = element('form', undefined, 'request');
    form.append(element('strong', 'Your agent has a question'));
    request.questions.forEach((question, index) => {
      const group = element('fieldset');
      group.append(element('legend', question.header || `Question ${index + 1}`), element('p', question.question));
      for (const option of question.options || []) {
        const label = element('label');
        const input = element('input');
        input.type = question.multiple ? 'checkbox' : 'radio';
        input.name = `question-${index}`;
        input.value = option.label;
        label.append(input, document.createTextNode(` ${option.label}${option.description ? ` — ${option.description}` : ''}`));
        group.append(label);
      }
      if (question.custom !== false) {
        const free = element('input');
        free.name = `custom-${index}`;
        free.placeholder = 'Write another answer';
        free.setAttribute('aria-label', `Custom answer: ${question.question}`);
        group.append(free);
      }
      form.append(group);
    });
    const submit = element('button', 'Reply', 'primary');
    submit.type = 'submit';
    form.append(submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      run(async () => {
        const answers = request.questions.map((_, index) => {
          const free = form.elements.namedItem(`custom-${index}`)?.value.trim();
          return free ? [free] : [...form.querySelectorAll(`input[name="question-${index}"]:checked`)].map(input => input.value);
        });
        if (answers.some(answer => !answer.length)) throw new Error('Answer all questions.');
        await api.replyQuestion(id, request.id, answers);
        onReply();
      });
    });
    container.append(form);
  }
}
async function poll(id, version) {
  // Other running sessions are monitored by the main process.
  let delay = 1200;
  try {
    const state = await api.sessionState(id);
    if (selectedSession !== id || selectionVersion !== version) return;
    busy = state.status.type !== 'idle';
    const session = workspace.sessions.find(session => session.id === id);
    if (session) Object.assign(session, {activity:state.activity, unread:state.unread === true, completionVersion:state.completionVersion || 0});
    renderSessionStatuses();
    $('#status').textContent = state.permissions.length || state.questions.length ? 'Needs your response' : busy ? 'Working' : 'Ready';
    const signature = JSON.stringify([state.messages, busy]);
    if (signature !== stateSignature) { renderMessages(state.messages); stateSignature = signature; }
    refreshActivityDurations();
    viewedCompletion = {id, version:state.completionVersion || 0};
    await acknowledgeVisibleCompletion();
    if (selectedSession !== id || selectionVersion !== version) return;
    const permissions = session?.autoApprove === true ? [] : state.permissions;
    const requests = JSON.stringify([permissions, state.questions]);
    if (requests !== requestSignature) { renderRequests(permissions, state.questions, id); requestSignature = requests; }
    controls();
  } catch (error) {
    if (selectedSession !== id || selectionVersion !== version) return;
    $('#status').textContent = 'Disconnected';
    notice(error);
    delay = 6000;
  }
  if (selectedSession === id && selectionVersion === version) pollTimer = setTimeout(() => poll(id, version), delay);
}

function selectedModelLabel(key) {
  const model = harness?.models.find(model => model.key === key);
  return model ? `${model.name} · ${model.provider}` : key || 'Loading OpenCode default…';
}
function configChoices(select, selected, inheritLabel) {
  select.replaceChildren();
  const choices = [...(inheritLabel ? [['__inherit__', inheritLabel]] : []), ['__system__', 'OpenCode system default'],
    ...(workspace.configSources || []).map(source => [source.path, source.label])];
  const value = selected === undefined ? '__inherit__' : selected === null ? '__system__' : selected;
  if (!choices.some(([key]) => key === value)) choices.push([value, value]);
  for (const [key, label] of choices) { const option = element('option', label); option.value = key; select.append(option); }
  select.value = value;
}
function configValue(value) { return value === '__inherit__' ? undefined : value === '__system__' ? null : value; }
function openConfiguration(scope) {
  configurationScope = scope;
  const session = workspace.sessions.find(session => session.id === selectedSession);
  const selected = scope === 'global' ? workspace.settings?.configFile || null
    : session && Object.hasOwn(session, 'configFile') ? session.configFile : undefined;
  configChoices($('#configuration-source'), selected, scope === 'session' ? 'Inherit agent / global default' : null);
  $('#configuration-scope').textContent = scope === 'global' ? 'GLOBAL DEFAULT' : 'SESSION OVERRIDE';
  $('#configuration-help').textContent = scope === 'global'
    ? 'Applies to new sessions and existing sessions that inherit the global configuration. Model selections are reset for affected sessions.'
    : `Applies only to this session. Current source: ${harness?.configuration.file || harness?.configuration.source || 'system default'}. Applying resets the model to the configuration default.`;
  $('#configuration-error').hidden = true;
  $('#configuration-dialog').showModal();
}
async function browseConfig(select) {
  const filename = await api.pickConfigFile();
  if (!filename) return;
  if (!workspace.configSources.some(source => source.path === filename)) workspace.configSources.push({ path: filename, label: filename });
  configChoices(select, filename, select.id === 'configuration-source' && configurationScope === 'global' ? null : 'Inherit global / agent default');
}
$('#global-config').onclick = () => openConfiguration('global');
$('#session-config').onclick = () => openConfiguration('session');
$('#close-configuration').onclick = () => $('#configuration-dialog').close();
$('#agent-config-browse').onclick = () => run(() => browseConfig($('#agent-config-source')));
$('#configuration-browse').onclick = () => run(() => browseConfig($('#configuration-source')));
$('#apply-configuration').onclick = async () => {
  $('#apply-configuration').disabled = true;
  try {
    const value = configValue($('#configuration-source').value);
    await api.setConfiguration(configurationScope, selectedSession, { mode: value === undefined ? 'inherit' : value === null ? 'system' : 'file', file: value });
    await refresh();
    $('#configuration-dialog').close();
    if (selectedSession) await loadHarness();
  } catch (error) { $('#configuration-error').textContent = errorText(error); $('#configuration-error').hidden = false; }
  finally { $('#apply-configuration').disabled = false; }
};
async function loadHarness(id = selectedSession, version = selectionVersion) {
  if (!id) return;
  harnessLoading = true;
  controls();
  try {
    const options = await api.harnessOptions(id);
    if (id !== selectedSession || version !== selectionVersion) return;
    harness = options;
    stateSignature = '';
    $('#session-config').title = options.configuration.file || options.configuration.source;
    renderHarness();
    await refresh();
    context(workspace.sessions.find(session => session.id === id));
  } catch (error) {
    if (id === selectedSession) { $('#harness-note').textContent = 'Could not load OpenCode controls. Click refresh to retry.'; notice(error); }
  } finally {
    if (id === selectedSession && version === selectionVersion) { harnessLoading = false; controls(); $('#refresh-harness').disabled = busy || sending; }
  }
}
function renderHarness() {
  for (const [selector, entries, value] of [
    ['#session-mode', harness.modes.map(mode => [mode.name, mode.label]), harness.selection.agent],
    ['#session-model', harness.models.map(model => [model.key, `${model.provider} · ${model.name}`]), harness.selection.model],
    ['#session-variant', [['', 'Default'], ...(harness.models.find(model => model.key === harness.selection.model)?.variants || []).map(variant => [variant, variant])], harness.selection.variant],
  ]) {
    $(selector).replaceChildren();
    if (value && !entries.some(([key]) => key === value)) entries.unshift([value, `Unavailable: ${value}`]);
    for (const [key, label] of entries) { const option = element('option', label); option.value = key; $(selector).append(option); }
    $(selector).value = value;
  }
  $('#harness-note').textContent = harness.selection.agent === 'plan'
    ? 'Plan mode · file edits and delegated tasks are blocked. Model and mode apply to the next message.'
    : 'Model, mode and variant apply to the next message. Choices are saved with this session.';
}
async function changeHarnessSelection() {
  if (!harness || busy || sending) return;
  const id = selectedSession;
  const version = selectionVersion;
  const selection = { agent: $('#session-mode').value, model: $('#session-model').value,
    variant: $('#session-model').value === harness.selection.model ? $('#session-variant').value : '' };
  harnessLoading = true; controls();
  try {
    const saved = await api.setHarnessSelection(id, selection);
    if (id !== selectedSession || version !== selectionVersion) return;
    harness.selection = saved;
    await refresh(); context(workspace.sessions.find(session => session.id === id));
  } catch (error) { if (id === selectedSession) notice(error); }
  finally { if (id === selectedSession && version === selectionVersion) { harnessLoading = false; renderHarness(); controls(); } }
}
for (const selector of ['#session-mode', '#session-model', '#session-variant']) $(selector).onchange = () => run(changeHarnessSelection);
$('#refresh-harness').onclick = () => run(() => loadHarness());
$('#open-commands').onclick = () => {
  $('#command-choice').replaceChildren();
  for (const command of harness.commands) { const option = element('option', `/${command.name}`); option.value = command.name; $('#command-choice').append(option); }
  $('#command-arguments').value = '';
  commandDescription();
  $('#commands-dialog').showModal();
};
function commandDescription() {
  const command = harness?.commands.find(command => command.name === $('#command-choice').value);
  $('#command-description').textContent = command?.description || '';
  $('#command-arguments').placeholder = command?.hints.join(' ') || 'Arguments passed to the command';
}
$('#command-choice').onchange = commandDescription;
$('#close-commands').onclick = () => $('#commands-dialog').close();
$('#run-command').onclick = () => {
  $('#prompt').value = `/${$('#command-choice').value}${$('#command-arguments').value.trim() ? ` ${$('#command-arguments').value.trim()}` : ''}`;
  $('#commands-dialog').close();
  $('#composer').requestSubmit();
};
async function harnessAction(action, id = selectedSession, title) {
  if (sending || (id === selectedSession && busy)) throw new Error('Wait for the current operation to finish before forking or changing this session.');
  sending = true; controls();
  try {
    const result = await api.harnessAction(id, action, title);
    await refresh();
    if (result.sessionID) await selectSession(result.sessionID);
  } finally { sending = false; controls(); }
}
function openForkDialog(id) {
  const source = workspace.sessions.find(session => session.id === id);
  if (!source) return;
  forkSource = id;
  $('#fork-name').value = `${source.title.slice(0, 113)} (fork)`;
  $('#fork-error').hidden = true;
  $('#fork-dialog').showModal();
  $('#fork-name').focus(); $('#fork-name').select();
}
$('#fork-session').onclick = () => openForkDialog(selectedSession);
$('#cancel-fork').onclick = () => $('#fork-dialog').close();
$('#fork-dialog').addEventListener('close', () => { forkSource = null; });
$('#fork-dialog').addEventListener('cancel', event => { if ($('#create-fork').disabled) event.preventDefault(); });
$('#fork-form').onsubmit = async event => {
  event.preventDefault();
  const id = forkSource;
  if (!id || $('#create-fork').disabled) return;
  $('#create-fork').disabled = true; $('#cancel-fork').disabled = true;
  $('#fork-error').hidden = true;
  try { await harnessAction('fork', id, $('#fork-name').value); $('#fork-dialog').close(); }
  catch (error) { $('#fork-error').textContent = errorText(error); $('#fork-error').hidden = false; }
  finally { $('#create-fork').disabled = false; $('#cancel-fork').disabled = false; }
};
$('#compact-session').onclick = () => run(() => harnessAction('compact'));
function renderIntegrations(summary) {
  const labels = { connected: 'Connected', disabled: 'Disabled', failed: 'Failed', needs_auth: 'Needs authentication',
    needs_client_registration: 'Needs client registration', unknown: 'Unknown', configured: 'Configured', active: 'Active', pending: 'Connecting' };
  $('#mcp-heading').textContent = `MCP servers (${summary.mcp.length})`;
  $('#plugins-heading').textContent = `Plugins (${summary.plugins.length})`;
  for (const [target, items, empty] of [
    ['#mcp-list', summary.mcp, summary.configurationAvailable ? 'No MCP servers configured.' : 'MCP configuration unavailable.'],
    ['#plugin-list', summary.plugins, summary.configurationAvailable ? 'No external plugins configured.' : 'Plugin configuration unavailable.'],
  ]) {
    $(target).replaceChildren();
    if (!items.length) $(target).append(element('p', empty, 'muted'));
    for (const item of items) {
      const card = element('div', undefined, 'integration-card');
      const heading = element('div', undefined, 'integration-heading');
      heading.append(element('strong', item.name), element('span', labels[item.status] || item.status,
        `integration-status ${['connected', 'failed', 'disabled', 'configured'].includes(item.status) ? item.status : 'unknown'}`));
      card.append(heading);
      if (item.source) card.append(element('p', `${item.type === 'local' ? 'Local process' : item.type === 'remote' ? 'Remote server' : 'Server'} · ${item.source}`, 'muted'));
      if (item.error) card.append(element('pre', item.error, 'integration-error'));
      $(target).append(card);
    }
  }
  $('#integrations-error').textContent = summary.warnings.join(' ');
  $('#integrations-error').hidden = !summary.warnings.length;
  $('#integrations-updated').textContent = `Checked ${new Date(summary.checkedAt).toLocaleTimeString('en')}`;
}
async function loadIntegrations() {
  if (integrationsLoading || !selectedSession || !$('#integrations-dialog').open) return;
  clearTimeout(integrationsTimer);
  integrationsLoading = true;
  $('#refresh-integrations').disabled = true;
  const id = selectedSession;
  try {
    const summary = await api.integrations(id);
    if (selectedSession === id && $('#integrations-dialog').open) renderIntegrations(summary);
  } catch (error) {
    $('#integrations-error').textContent = `Could not refresh integrations. ${error.message}`;
    $('#integrations-error').hidden = false;
  } finally {
    integrationsLoading = false;
    $('#refresh-integrations').disabled = false;
    if ($('#integrations-dialog').open) integrationsTimer = setTimeout(loadIntegrations, 5000);
  }
}
$('#integrations').onclick = () => {
  $('#mcp-list').replaceChildren(element('p', 'Loading integrations…', 'muted'));
  $('#plugin-list').replaceChildren();
  $('#mcp-heading').textContent = 'MCP servers';
  $('#plugins-heading').textContent = 'Plugins';
  $('#integrations-updated').textContent = '';
  $('#integrations-error').hidden = true;
  $('#integrations-dialog').showModal();
  run(loadIntegrations);
};
$('#close-integrations').onclick = () => $('#integrations-dialog').close();
$('#integrations-dialog').addEventListener('close', () => clearTimeout(integrationsTimer));
$('#refresh-integrations').onclick = () => run(loadIntegrations);
$('#new-agent').onclick = () => openAgent();
$('#new-session').onclick = openNewSession;
$('#welcome-create').onclick = () => workspace.profiles.length ? openNewSession() : openAgent();
$('#close-session').onclick = () => $('#session-dialog').close();
$('#cancel-session').onclick = () => $('#session-dialog').close();
$('#session-create-agent').onclick = () => {
  $('#session-dialog').close();
  openAgent(null, { startSession: true });
};
$('#include-folder').onclick = () => $('#include-context-dialog').close('include');
$('#file-only').onclick = () => $('#include-context-dialog').close('file');
$('#cancel-context-import').onclick = () => $('#include-context-dialog').close();
$('#import-context').onclick = async () => {
  try { importContextFolder(await api.pickContextFolder()); }
  catch (error) { $('#session-error').textContent = errorText(error); $('#session-error').hidden = false; }
};
$('#choose-context').onclick = () => run(async () => {
  const directory = await api.pickRepository();
  if (directory) { contextDirectory = directory; primaryFile = null; renderContextFolder(); }
});
$('#main-instructions-file').onchange = async () => {
  const select = $('#main-instructions-file');
  const filename = select.value;
  if (!filename) { primaryFile = null; return; }
  const directory = contextDirectory;
  select.disabled = true;
  $('#save-agent').disabled = true;
  try {
    const imported = await api.readContextInstructions(directory, filename);
    if (contextDirectory !== directory || !$('#agent-dialog').open) return;
    $('#agent-instructions').value = imported.instructions;
    primaryFile = filename;
    $('#form-error').hidden = true;
  } catch (error) {
    select.value = primaryFile || '';
    $('#form-error').textContent = errorText(error);
    $('#form-error').hidden = false;
  } finally { select.disabled = false; $('#save-agent').disabled = false; }
};
$('#import-agent').onclick = () => { $('#agent-file').value = ''; $('#agent-file').click(); };
$('#agent-file').onchange = async () => {
  $('#session-error').hidden = true;
  try { await importAgent($('#agent-file').files[0]); }
  catch (error) { $('#session-error').textContent = errorText(error); $('#session-error').hidden = false; }
};
$('#session-form').onsubmit = async event => {
  event.preventDefault();
  selectedProfile = $('#session-agent').value;
  if (!selectedProfile) return;
  $('#start-session').disabled = true;
  $('#session-error').hidden = true;
  try { await createSession(); $('#session-dialog').close(); }
  catch (error) { $('#session-error').textContent = errorText(error); $('#session-error').hidden = false; }
  finally { $('#start-session').disabled = !workspace.profiles.length || extraContextLoading; }
};
$('#close-agent').onclick = () => $('#agent-dialog').close();
$('#dismiss').onclick = () => { $('#notice').hidden = true; };
$('#search').oninput = renderSidebar;
$('#show-archived').onchange = renderSidebar;
function renderKeepAwake(enabled) {
  const button = $('#keep-awake');
  button.setAttribute('aria-pressed', String(enabled));
  button.setAttribute('aria-label', `Keep awake: ${enabled ? 'on' : 'off'}`);
  button.querySelector('span').textContent = enabled ? 'On' : 'Off';
}
$('#keep-awake').onclick = () => run(async () => {
  const button = $('#keep-awake');
  button.disabled = true;
  try { workspace.keepAwake = await api.setKeepAwake(button.getAttribute('aria-pressed') !== 'true'); renderKeepAwake(workspace.keepAwake); }
  finally { button.disabled = false; }
});
$('#storage').onclick = () => {
  notice(`Application data: ${workspace.dataDirectory}\nConversations are also saved in OpenCode’s native storage. Back up both locations.\nDiagnostic logs: ${workspace.logsDirectory}`);
  const button = element('button', 'Open diagnostic logs', 'quiet');
  button.onclick = () => run(() => api.openLogs());
  $('#notice span').append(document.createElement('br'), button);
};
$('#import-md').onclick = () => run(async () => {
  const imported = await api.importMarkdown();
  if (!imported) return;
  const includeFolder = await chooseContext(imported.directory);
  if (includeFolder === null) return;
  $('#agent-instructions').value = imported.instructions;
  contextDirectory = includeFolder ? imported.directory : null;
  primaryFile = includeFolder ? imported.primaryFile : null;
  renderContextFolder();
});
$('#add-repository').onclick = () => run(async () => {
  const directory = await api.pickRepository();
  if (directory && !repositories.includes(directory)) { repositories.push(directory); renderRepositories(); }
});
$('#agent-form').onsubmit = async event => {
  event.preventDefault();
  $('#save-agent').disabled = true;
  try {
    const profile = await api.saveProfile({ id: editingProfile, name: $('#agent-name').value,
      instructions: $('#agent-instructions').value, model: $('#agent-model').value, mcp: $('#agent-mcp').value, repositories, contextDirectory, primaryFile, configFile: configValue($('#agent-config-source').value) });
    selectedProfile = profile.id;
    await refresh();
    $('#agent-dialog').close();
    if (startSessionAfterSave) {
      startSessionAfterSave = false;
      await run(createSession);
    }
  } catch (error) { $('#form-error').textContent = errorText(error); $('#form-error').hidden = false; }
  finally { $('#save-agent').disabled = false; }
};
function quoteFilePath(filename) {
  const runs = filename.match(/`+/g) || [];
  const fence = '`'.repeat(Math.max(0, ...runs.map(run => run.length)) + 1);
  return runs.length ? `${fence} ${filename} ${fence}` : `${fence}${filename}${fence}`;
}
async function insertFileReferences(files, resolvePaths = () => api.localFilePaths(files)) {
  if (!selectedSession) throw new Error('Open a conversation before adding file paths.');
  if (resolvingFiles || sending) throw new Error('Wait for the current paths or message to finish.');
  if (!files.length) return;
  const id = selectedSession;
  const prompt = $('#prompt');
  const original = prompt.value;
  const selection = [prompt.selectionStart, prompt.selectionEnd];
  resolvingFiles = true; controls();
  try {
    const paths = await resolvePaths();
    if (selectedSession !== id) throw new Error('The conversation changed. Add the files again in the intended conversation.');
    const [start, end] = prompt.value === original ? selection : [prompt.selectionStart, prompt.selectionEnd];
    const before = prompt.value.slice(0, start);
    const after = prompt.value.slice(end);
    const prefix = before && !/\s$/.test(before) ? ' ' : '';
    const suffix = !after || !/^\s/.test(after) ? ' ' : '';
    const insertion = prefix + paths.map(quoteFilePath).join(' ') + suffix;
    if (prompt.value.length - (end - start) + insertion.length > 100000) throw new Error('The message would be too long. Add fewer files.');
    prompt.setRangeText(insertion, start, end, 'end');
    prompt.dispatchEvent(new Event('input', {bubbles:true}));
    prompt.focus();
  } finally { resolvingFiles = false; controls(); }
}
$('#add-file-paths').onclick = () => { $('#file-path-picker').value = ''; $('#file-path-picker').click(); };
$('#file-path-picker').onchange = () => run(() => insertFileReferences([...$('#file-path-picker').files]));
$('#prompt').addEventListener('paste', event => {
  const images = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (!images.length) return;
  event.preventDefault();
  const id = selectedSession;
  run(() => insertFileReferences(images, async () => {
    if (images.length > 8 || images.some(image => image.size > 20 * 1024 * 1024)) throw new Error('Paste up to 8 images, each smaller than 20 MB.');
    const paths = [];
    for (const image of images) paths.push(await api.pasteImage(id, new Uint8Array(await image.arrayBuffer())));
    return paths;
  }));
});
const hasDraggedFiles = event => [...(event.dataTransfer?.types || [])].includes('Files');
let fileDragDepth = 0;
function clearFileDrag() { fileDragDepth = 0; $('#conversation').classList.remove('dragging-files'); }
$('#conversation').addEventListener('dragenter', event => {
  if (!hasDraggedFiles(event) || !selectedSession || $('dialog[open]')) return;
  event.preventDefault(); fileDragDepth++; $('#conversation').classList.add('dragging-files');
});
$('#conversation').addEventListener('dragleave', () => {
  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (!fileDragDepth) clearFileDrag();
});
document.addEventListener('dragover', event => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('drop', event => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault(); clearFileDrag();
  if (!$('#conversation').contains(event.target) || $('dialog[open]')) { notice(new Error('Drop files into an open conversation.')); return; }
  run(() => insertFileReferences([...event.dataTransfer.files]));
});
document.addEventListener('dragend', clearFileDrag);
window.addEventListener('blur', clearFileDrag);
$('#composer').onsubmit = event => {
  event.preventDefault();
  if (stopping || sending || resolvingFiles || !harness || harnessLoading || !$('#prompt').value.trim()) return;
  const id = selectedSession;
  const text = $('#prompt').value;
  sending = true;
  controls();
  run(async () => {
    try {
      await api.sendMessage(id, text);
      if (selectedSession === id) { if ($('#prompt').value === text) $('#prompt').value = ''; busy = true; }
      await refresh();
      if (selectedSession === id) $('#title').textContent = workspace.sessions.find(s => s.id === id).title;
    } finally { if (selectedSession === id) { sending = false; controls(); } }
  });
};
$('#prompt').onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('#composer').requestSubmit(); } };
$('#stop').onclick = () => run(async () => {
  if (stopping || !selectedSession) return;
  const id = selectedSession;
  escapeTap = null;
  stopping = true; controls();
  try { await api.abort(id); }
  finally { stopping = false; controls(); }
});
function clearConversation() {
  saveSessionView();
  renderedSessionID = null;
  viewedCompletion = null;
  escapeTap = null;
  clearTimeout(pollTimer);
  selectionVersion++;
  selectedSession = null;
  harness = null;
  harnessLoading = false;
  busy = false;
  sending = false;
  $('#conversation').hidden = true;
  $('#welcome').hidden = false;
  for (const id of ['rename', 'archive', 'delete-session']) $('#' + id).hidden = true;
  $('#integrations').disabled = true;
  $('#title').textContent = 'A home for your agents.';
  $('#breadcrumb').textContent = 'YOUR WORKSPACE';
  $('#status').textContent = 'OpenCode';
  $('#status').classList.remove('busy');
  $('#messages').replaceChildren();
  $('#requests').replaceChildren();
  $('#prompt').value = '';
  $('#context-content').replaceChildren(element('p', 'Select a conversation to see its agent and repositories.', 'muted'));
}
function openDelete(kind, id) {
  const item = kind === 'agent' ? workspace.profiles.find(profile => profile.id === id) : workspace.sessions.find(session => session.id === id);
  if (!item) return;
  deleteTarget = { kind, id };
  $('#delete-title').textContent = kind === 'agent' ? `Delete agent “${item.name}”?` : `Delete session “${item.title}”?`;
  $('#delete-description').textContent = kind === 'agent'
    ? 'This permanently removes the agent and its saved instructions from Desk. Existing sessions keep their agent snapshot. Imported files, context folders and repositories are kept.'
    : 'This permanently deletes the conversation history from Desk and OpenCode, including internal child conversations. Independent forks are kept; linked child sessions must be deleted first. Repository, context and workspace files are kept.';
  $('#delete-error').hidden = true;
  $('#delete-dialog').showModal();
}
$('#delete-agent').onclick = () => openDelete('agent', editingProfile);
$('#delete-session').onclick = () => openDelete('session', selectedSession);
$('#cancel-delete').onclick = () => $('#delete-dialog').close();
$('#delete-dialog').addEventListener('cancel', event => { if ($('#confirm-delete').disabled) event.preventDefault(); });
$('#confirm-delete').onclick = async () => {
  const target = deleteTarget;
  if (!target) return;
  const current = selectedSession;
  const pausesCurrent = target.kind === 'session' && target.id === current;
  if (pausesCurrent) { clearTimeout(pollTimer); selectionVersion++; }
  $('#confirm-delete').disabled = true;
  $('#confirm-delete').textContent = 'Deleting…';
  $('#cancel-delete').disabled = true;
  try {
    if (target.kind === 'agent') await api.deleteProfile(target.id);
    else await api.deleteSession(target.id);
    if (target.kind === 'agent' && editingProfile === target.id) $('#agent-dialog').close();
    if (pausesCurrent) clearConversation();
    if (target.kind === 'session') forgetSessionView(target.id);
    await refresh();
    $('#delete-dialog').close();
    if (pausesCurrent) {
      const next = workspace.sessions.find(session => !session.archived) || ($('#show-archived').checked ? workspace.sessions[0] : null);
      if (next) run(() => selectSession(next.id));
    }
  } catch (error) {
    $('#delete-error').textContent = errorText(error);
    $('#delete-error').hidden = false;
    if (pausesCurrent && selectedSession === current) pollTimer = setTimeout(() => poll(current, selectionVersion), 1200);
  } finally {
    $('#confirm-delete').disabled = false;
    $('#confirm-delete').textContent = 'Delete permanently';
    $('#cancel-delete').disabled = false;
  }
};
$('#archive').onclick = () => run(async () => {
  const session = workspace.sessions.find(s => s.id === selectedSession);
  await api.updateSession(session.id, { archived: !session.archived });
  await refresh();
  $('#archive').textContent = session.archived ? 'Archive' : 'Restore';
});
$('#rename').onclick = () => { $('#session-name').value = workspace.sessions.find(s => s.id === selectedSession).title; $('#name-dialog').showModal(); };
$('#cancel-name').onclick = () => $('#name-dialog').close();
$('#name-form').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    await api.updateSession(selectedSession, { title: $('#session-name').value });
    await refresh();
    $('#title').textContent = workspace.sessions.find(s => s.id === selectedSession).title;
    $('#name-dialog').close();
  });
};
window.addEventListener('blur', () => { escapeTap = null; });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (event.repeat || event.isComposing) return;
    if (event.defaultPrevented || $('dialog[open], [popover="auto"]:popover-open') || !selectedSession || (!busy && !sending)) {
      escapeTap = null;
      return;
    }
    const now = performance.now();
    if (escapeTap?.session === selectedSession && now - escapeTap.at <= 800) {
      escapeTap = null;
      event.preventDefault();
      $('#stop').click();
    } else escapeTap = { session:selectedSession, at:now };
    return;
  }
  escapeTap = null;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n' && !$('dialog[open]')) {
    event.preventDefault(); openNewSession();
  }
});
run(async () => { await refresh(); await refreshActivities(); });
