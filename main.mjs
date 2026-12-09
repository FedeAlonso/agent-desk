import { app, BrowserWindow, ipcMain, dialog, shell, clipboard, nativeImage, powerSaveBlocker } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { sessionActivity, approveSessionPermissions, activitySnapshot, updateActivity, acknowledgeCompletion } from './activity.mjs';
import { getHarnessOptions, validateSelection, parseModel } from './harness.mjs';
import { resolveMessageLink, sharedMessage, droppedFilePaths, Store, Runtime, agentConfig, integrationSummary, readAgentFile, readContextFolder, readContextInstructions, readExtraContextFiles, sessionProfile, sessionTitle, effectiveConfiguration, validateConfigFile, discoverConfigFiles } from './core.mjs';

import { Diagnostics, diagnosticError } from './diagnostics.mjs';
import { DiscussionRooms } from './rooms.mjs';

app.setName('Agent Desk');
// Keep existing profiles and sessions in their original location after the rename.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'OpenCode Desk'));
const root = path.dirname(fileURLToPath(import.meta.url));
const runtimes = new Map();
const deletingSessions = new Set();
let store;
let discussions;
let window;
let quitting = false;
let awakeBlocker = null;
let diagnostics;
let diagnosticTimer;
const log = (event, details) => diagnostics?.record(event, details);
function keepAwakeActive() { return awakeBlocker !== null && powerSaveBlocker.isStarted(awakeBlocker); }
function releaseKeepAwake() {
  if (keepAwakeActive()) powerSaveBlocker.stop(awakeBlocker);
  awakeBlocker = null;
}
let monitorTimer;
let monitoring = false;
const stateRequests = new Map();
const pendingTurns = new Map();

function runtime(session) {
  if (deletingSessions.has(session.id)) throw new Error('This session is being deleted.');
  if (!runtimes.has(session.id)) {
    const configuration = effectiveConfiguration(session, store.data.settings);
    const profile = { ...sessionProfile(session), configFile: configuration.file, model: session.controls?.model || (session.resetModel ? '' : session.profile.model) };
    runtimes.set(session.id, new Runtime({ profile, cwd: session.directory, diagnostic:log }));
  }
  return runtimes.get(session.id);
}

async function markActivity(session, activity) {
  if (session.activity === activity || !store.data.sessions.some(item => item.id === session.id)) return;
  updateActivity(session, activity);
  await store.save();
}
function readSessionState(session) {
  if (stateRequests.has(session.id)) return stateRequests.get(session.id);
  if (deletingSessions.has(session.id)) return Promise.reject(new Error('This session is being deleted.'));
  const promise = (async () => {
    const engine = runtime(session);
    const id = encodeURIComponent(session.nativeID);
    const [messages, statuses, requests, questions, native] = await Promise.all([
      engine.request(`/session/${id}/message`), engine.request('/session/status'),
      engine.request('/permission'), engine.request('/question'), engine.request(`/session/${id}`),
    ]);
    const permissions = await approveSessionPermissions(engine, session, requests.filter(request => request.sessionID === session.nativeID));
    const state = { messages, status: statuses[session.nativeID] || { type: 'idle' }, permissions,
      questions: questions.filter(question => question.sessionID === session.nativeID) };
    state.activity = sessionActivity({ ...state, native }, pendingTurns.get(session.id));
    if (!['working', 'waiting'].includes(state.activity)) pendingTurns.delete(session.id);
    const previous = Date.parse(session.updatedAt || session.createdAt) || 0;
    let latest = previous;
    for (const message of messages) {
      for (const time of Object.values(message.info.time || {})) if (typeof time === 'number' && Number.isFinite(time)) latest = Math.max(latest, time);
    }
    const changed = updateActivity(session, state.activity) || latest > previous;
    Object.assign(state, activitySnapshot(session));
    if (latest > previous) session.updatedAt = new Date(latest).toISOString();
    if (changed && store.data.sessions.some(item => item.id === session.id)) await store.save();
    return state;
  })().catch(async error => {
    pendingTurns.delete(session.id);
    if (!quitting && !deletingSessions.has(session.id)) await markActivity(session, 'error');
    throw error;
  }).finally(() => stateRequests.delete(session.id));
  stateRequests.set(session.id, promise);
  return promise;
}
async function monitorSessions() {
  if (monitoring || quitting) return;
  monitoring = true;
  try {
    const live = store.data.sessions.filter(session => session.nativeID && runtimes.has(session.id) && !deletingSessions.has(session.id)
      && ['working', 'waiting'].includes(session.activity));
    await Promise.allSettled(live.map(readSessionState));
  } finally { monitoring = false; }
}

async function assertIdle(session) {
  const statuses = await runtime(session).request('/session/status');
  if (statuses[session.nativeID]?.type && statuses[session.nativeID].type !== 'idle') throw new Error('Stop the running turn before changing session controls.');
}
async function sessionOptions(session) {
  const options = await getHarnessOptions(runtime(session), session);
  options.configuration = effectiveConfiguration(session, store.data.settings);
  if (!session.controls?.model && options.selection.model) {
    session.controls = options.selection;
    session.resetModel = false;
    await store.save();
  }
  return options;
}

function handle(name, callback) {
  ipcMain.handle(name, async (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Origin not allowed.');
    try { return await callback(...args); }
    catch (error) {
      log('ipc-error', {operation:name, ...diagnosticError(error)});
      if (['send-message', 'resume-message', 'harness-action', 'abort'].includes(name)) {
        const session = store.data.sessions.find(session => session.id === args[0]);
        if (session) { pendingTurns.delete(session.id); await markActivity(session, 'error'); }
      }
      throw error;
    }
  });
}

async function createWindow() {
  window = new BrowserWindow({ width: 1360, height: 900, minWidth: 960, minHeight: 660,
    backgroundColor: '#111315', title: 'Agent Desk', icon: path.join(root, 'assets/icon.png'),
    webPreferences: { preload: path.join(root, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.on('close', () => log('window-close-requested'));
  window.on('closed', () => log('window-closed'));
  window.on('unresponsive', () => log('window-unresponsive'));
  window.on('responsive', () => log('window-responsive'));
  window.webContents.on('render-process-gone', (_event, details) => log('renderer-gone', {reason:details.reason, exitCode:details.exitCode}));
  window.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => { if (isMainFrame) log('window-load-failed', {errorCode:code}); });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  await window.loadFile(path.join(root, 'index.html'));
  log('window-loaded');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  diagnostics = new Diagnostics(path.join(app.getPath('userData'), 'logs'));
  log('app-start', {version:app.getVersion(), electron:process.versions.electron, node:process.versions.node,
    platform:process.platform, arch:process.arch, parentPID:process.ppid,
    customDataHome:!!process.env.XDG_DATA_HOME, customConfigHome:!!process.env.XDG_CONFIG_HOME});
  process.on('uncaughtExceptionMonitor', (error, origin) => log('uncaught-exception', {origin, ...diagnosticError(error)}));
  process.on('exit', exitCode => log('process-exit', {exitCode}));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { log('termination-signal', {signal}); app.quit(); });
  app.on('child-process-gone', (_event, details) => log('child-process-gone', {type:details.type, reason:details.reason, exitCode:details.exitCode}));
  app.on('quit', (_event, exitCode) => { clearInterval(diagnosticTimer); diagnostics.finish(exitCode); });
  diagnosticTimer = setInterval(() => {
    log('heartbeat', {rssBytes:process.memoryUsage().rss, runtimes:runtimes.size, pendingTurns:pendingTurns.size});
    diagnostics.checkpoint();
  }, 30000);
  diagnosticTimer.unref();
  app.on('second-instance', () => { log('second-instance'); window?.show(); window?.focus(); });
  app.whenReady().then(async () => {
    log('app-ready');
    app.dock?.setIcon(path.join(root, 'assets/icon.png'));
    store = new Store(path.join(app.getPath('userData'), 'workspace'));
    await store.load();
    for (const session of store.data.sessions) if (['working', 'waiting'].includes(session.activity)) session.activity = 'interrupted';
    await store.save();
    monitorTimer = setInterval(monitorSessions, 1200);
    monitorTimer.unref();
    handle('open-logs', async () => {
      const error = await shell.openPath(diagnostics.directory);
      if (error) throw new Error('Could not open the diagnostic logs folder.');
    });
    handle('set-keep-awake', enabled => {
      if (typeof enabled !== 'boolean') throw new Error('Keep awake must be on or off.');
      if (enabled && !keepAwakeActive()) awakeBlocker = powerSaveBlocker.start('prevent-display-sleep');
      if (!enabled) releaseKeepAwake();
      return keepAwakeActive();
    });
    handle('workspace', async () => ({ ...store.data, sessions:store.data.sessions.filter(session => !session.discussionRoomID), rooms:discussions.summaries(), configSources: await discoverConfigFiles(store.data.settings, store.data.profiles, store.data.sessions), dataDirectory: store.directory, logsDirectory:diagnostics.directory, appVersion: app.getVersion(), keepAwake: keepAwakeActive() }));
    handle('open-message-link', async (id, target) => {
      const link = await resolveMessageLink(target, store.session(id).directory);
      if (link.url) await shell.openExternal(link.url);
      else {
        const error = await shell.openPath(link.file);
        if (error) throw new Error(error);
      }
    });
    handle('copy-text', text => {
      if (typeof text !== 'string' || text.length > 1_000_000) throw new Error('Selection is too large to copy.');
      clipboard.writeText(text);
    });
    handle('set-sidebar-order', (kind, input) => store.setSidebarOrder(kind, input));
    handle('save-profile', input => store.saveProfile(input));
    handle('delete-profile', id => store.deleteProfile(id));
    handle('delete-session', async id => {
      const session = store.session(id);
      const engine = runtime(session);
      deletingSessions.add(id);
      await stateRequests.get(id)?.catch(() => {});
      let removed = false;
      try {
        const statuses = await engine.request('/session/status');
        if (statuses[session.nativeID]?.type && statuses[session.nativeID].type !== 'idle') throw new Error('Stop the running turn before deleting this session.');
        let children = [];
        try { children = await engine.request(`/session/${encodeURIComponent(session.nativeID)}/children`); }
        catch (error) { if (error.status !== 404) throw error; }
        const forks = store.data.sessions.filter(item => children.some(child => child.id === item.nativeID));
        if (forks.length) throw new Error(`Delete the linked child sessions first: ${forks.map(item => item.title).join(', ')}`);
        try { await engine.request(`/session/${encodeURIComponent(session.nativeID)}`, { method: 'DELETE' }); }
        catch (error) { if (error.status !== 404) throw error; }
        removed = true;
        await store.deleteSession(id);
      } finally {
        if (removed) { pendingTurns.delete(id); await engine.stop(); runtimes.delete(id); }
        deletingSessions.delete(id);
      }
    });
    handle('pick-repository', async () => {
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      return result.canceled ? null : result.filePaths[0];
    });
    handle('import-markdown', async () => {
      const result = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (result.canceled) return null;
      return readAgentFile(result.filePaths[0]);
    });
    handle('read-agent-file', filename => readAgentFile(filename));
    handle('read-extra-context-files', filenames => readExtraContextFiles(filenames));
    handle('local-file-paths', filenames => droppedFilePaths(filenames));
    handle('paste-image', async (id, bytes) => {
      store.session(id);
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('Paste an image smaller than 20 MB.');
      const image = nativeImage.createFromBuffer(Buffer.from(bytes));
      const {width, height} = image.getSize();
      if (image.isEmpty() || width * height > 40_000_000) throw new Error('The clipboard image is invalid or too large.');
      const png = image.toPNG();
      if (!png.length || png.length > 20 * 1024 * 1024) throw new Error('The screenshot is too large to save (20 MB maximum).');
      const folder = path.join(store.directory, 'screenshots');
      await mkdir(folder, {recursive:true, mode:0o700});
      const filename = path.join(folder, `screenshot-${randomUUID()}.png`);
      await writeFile(filename, png, {mode:0o600, flag:'wx'});
      return filename;
    });
    handle('read-context-folder', (directory, loadInstructions) => readContextFolder(directory, loadInstructions));
    handle('read-context-instructions', (directory, filename) => readContextInstructions(directory, filename));
    handle('pick-context-folder', async () => {
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'], title: 'Import context folder' });
      return result.canceled ? null : readContextFolder(result.filePaths[0]);
    });
    handle('create-session', async (profileID, contextFiles = [], name = '', autoApprove = false) => {
      if (typeof autoApprove !== 'boolean') throw new Error('Choose an approval mode.');
      const profile = structuredClone(store.profile(profileID));
      const extraContext = await readExtraContextFiles(contextFiles);
      const title = sessionTitle(name);
      const now = new Date().toISOString();
      const session = { id: randomUUID(), title, profile, extraContext, directory: profile.contextDirectory || profile.repositories[0],
        createdAt: now, updatedAt: now, autoApprove, activity: 'idle', unread: false, completionVersion: 0, archived: false, nativeID: null, harnessVersion: null };
      if (!session.directory) {
        session.directory = path.join(store.directory, 'sessions', session.id);
        await mkdir(session.directory, { recursive: true, mode: 0o700 });
      }
      const engine = runtime(session);
      try {
        const health = await engine.request('/global/health');
        if (!/^[12]\./.test(health.version || '')) throw new Error(`OpenCode ${health.version}: this version of Desk supports OpenCode 1.x and 2.x.`);
        const native = await engine.request('/session', { method: 'POST', body: { title: session.title } });
        session.nativeID = native.id;
        session.harnessVersion = health.version;
        if (typeof session.nativeID !== 'string') throw new Error('OpenCode did not return a session ID.');
        store.data.sessions.unshift(session);
        await store.save();
        return session;
      } catch (error) { await engine.stop(); runtimes.delete(session.id); throw error; }
    });
    handle('session-state', id => readSessionState(store.session(id)));
    handle('session-activities', () => Object.fromEntries(store.data.sessions.map(session => [session.id, activitySnapshot(session)])));
    handle('mark-session-read', async (id, version) => {
      const session = store.session(id);
      if (!window.isFocused() || window.isMinimized() || !window.isVisible()) return activitySnapshot(session);
      if (acknowledgeCompletion(session, version)) {
        try { await store.save(); } catch (error) { session.unread = true; throw error; }
      }
      return activitySnapshot(session);
    });
    handle('set-auto-approve', async (id, enabled) => {
      if (typeof enabled !== 'boolean') throw new Error('Choose an approval mode.');
      const session = store.session(id);
      const previous = session.autoApprove;
      session.autoApprove = enabled;
      try { await store.save(); } catch (error) { session.autoApprove = previous; throw error; }
      if (enabled && runtimes.has(id)) readSessionState(session).catch(() => {});
      return enabled;
    });
    handle('integrations', async id => {
      const session = store.session(id);
      const engine = runtime(session);
      const [config, statuses] = await Promise.allSettled([engine.request('/config'), engine.request('/mcp', { timeout: 30000 })]);
      const summary = integrationSummary(config.status === 'fulfilled' ? config.value : null,
        statuses.status === 'fulfilled' ? statuses.value : null, session.profile);
      summary.warnings = [];
      if (config.status === 'rejected') summary.warnings.push('Could not read the effective OpenCode configuration.');
      if (statuses.status === 'rejected') summary.warnings.push('Could not retrieve live MCP status.');
      return summary;
    });
    handle('pick-config-file', async () => {
      const result = await dialog.showOpenDialog(window, { properties: ['openFile'], title: 'Choose OpenCode configuration', filters: [{ name: 'OpenCode configuration', extensions: ['json', 'jsonc'] }] });
      return result.canceled ? null : validateConfigFile(result.filePaths[0]);
    });
    handle('set-configuration', async (scope, id, selection) => {
      if (!['global', 'session'].includes(scope)) throw new Error('Unknown configuration scope.');
      if (!selection || !['inherit', 'system', 'file'].includes(selection.mode)) throw new Error('Choose a configuration source.');
      const file = selection.mode === 'file' ? await validateConfigFile(selection.file) : null;
      const affected = scope === 'session' ? [store.session(id)] : store.data.sessions.filter(session =>
        !Object.hasOwn(session, 'configFile') && !Object.hasOwn(session.profile, 'configFile'));
      for (const session of affected) if (runtimes.has(session.id)) await assertIdle(session);
      for (const session of affected) {
        await runtimes.get(session.id)?.stop();
        runtimes.delete(session.id);
        pendingTurns.delete(session.id);
        session.controls = { agent: session.controls?.agent || 'desk', model: '', variant: '' };
        session.resetModel = true;
      }
      if (scope === 'global') store.data.settings = { ...store.data.settings, configFile: file };
      else if (selection.mode === 'inherit') delete store.session(id).configFile;
      else store.session(id).configFile = file;
      await store.save();
    });
    handle('harness-options', id => sessionOptions(store.session(id)));
    handle('set-harness-selection', async (id, input) => {
      const session = store.session(id);
      await assertIdle(session);
      session.controls = validateSelection(input, await sessionOptions(session));
      await store.save();
      return session.controls;
    });
    handle('harness-action', async (id, action, title) => {
      const session = store.session(id);
      await assertIdle(session);
      if (action === 'fork') {
        const forkTitle = sessionTitle(title === undefined ? `${session.title.slice(0, 113)} (fork)` : title);
        const native = await runtime(session).request(`/session/${encodeURIComponent(session.nativeID)}/fork`, { method: 'POST', body: {} });
        const createdAt = new Date().toISOString();
        const fork = { ...structuredClone(session), id: randomUUID(), nativeID: native.id,
          title: forkTitle, createdAt, updatedAt: createdAt, activity: session.activity, unread: false, completionVersion: 0, archived: false };
        await runtime(session).request(`/session/${encodeURIComponent(native.id)}`, { method: 'PATCH', body: { title: fork.title } });
        store.data.sessions.unshift(fork);
        await store.save();
        return { sessionID: fork.id };
      }
      if (action === 'compact') {
        const options = await sessionOptions(session);
        const controls = validateSelection(options.selection, options);
        const model = parseModel(controls.model);
        pendingTurns.set(session.id, Date.now());
        await markActivity(session, 'working');
        await runtime(session).request(`/session/${encodeURIComponent(session.nativeID)}/summarize`, { method: 'POST', body: model, timeout: 180000 });
        return {};
      }
      throw new Error('Unknown session action.');
    });
    async function sendMessage(id, text) {
      if (typeof text !== 'string' || !text.trim() || text.length > 100000) throw new Error('Message is empty or too long.');
      const session = store.session(id);
      const engine = runtime(session);
      const statuses = await engine.request('/session/status');
      const working = (statuses[session.nativeID]?.type || 'idle') !== 'idle' || pendingTurns.has(id);
      if (working && text.trim().startsWith('/')) throw new Error('Wait for the current turn to finish before running a slash command.');
      const options = await sessionOptions(session);
      const selected = validateSelection(options.selection, options);
      const model = parseModel(selected.model);
      pendingTurns.set(session.id, Date.now());
      await markActivity(session, 'working');
      const command = text.trim().match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
      if (command) {
        if (!options.commands.some(item => item.name === command[1])) throw new Error(`Unknown OpenCode command: /${command[1]}. Use the Commands menu to see available commands.`);
        await engine.request(`/session/${encodeURIComponent(session.nativeID)}/command`, { method: 'POST', timeout: 180000,
          body: { agent: selected.agent, model: selected.model, ...(selected.variant ? { variant: selected.variant } : {}), command: command[1], arguments: command[2] || '' } });
      } else {
        const profilePrompt = agentConfig(sessionProfile(session)).agent[session.profile.discussion ? 'discussion' : 'desk'].prompt;
        await engine.request(`/session/${encodeURIComponent(session.nativeID)}/prompt_async`, {
          method: 'POST', body: { agent: selected.agent, model,
            ...(selected.variant ? { variant: selected.variant } : {}),
            ...(selected.agent !== 'desk' ? { system: profilePrompt + (selected.agent === 'plan' ? '\nPlanning mode: investigate and propose a plan. Do not implement changes.' : '') } : {}),
            ...(engine.major === 2 ? { delivery: 'steer', followUp: working } : {}),
            parts: [{ type: 'text', text: text.trim() }] },
        });
      }
      session.updatedAt = new Date().toISOString();
      await store.save();
      return { queued: working };
    }
    discussions = new DiscussionRooms(store, {
      fork: async (source, roomID, member) => {
        await assertIdle(source);
        const options = await sessionOptions(source);
        const history = await runtime(source).request(`/session/${encodeURIComponent(source.nativeID)}/message`);
        const native = history.length
          ? await runtime(source).request(`/session/${encodeURIComponent(source.nativeID)}/fork`, {method:'POST', body:{}})
          : await runtime(source).request('/session', {method:'POST', body:{title:`Discussion participant: ${member.name}`}});
        const now = new Date().toISOString();
        return {...structuredClone(source), id:randomUUID(), nativeID:native.id, discussionRoomID:roomID,
          profile:{...structuredClone(source.profile), discussion:true}, title:member.name, activity:'idle',
          unread:false, completionVersion:0, autoApprove:false, archived:false, createdAt:now, updatedAt:now,
          configFile:effectiveConfiguration(source, store.data.settings).file,
          controls:{...options.selection, agent:'discussion'}};
      },
      state: readSessionState,
      send: (session, text) => sendMessage(session.id, text),
      deliver: async (source, text) => {
        try { return await sendMessage(source.id, text); }
        catch (error) { pendingTurns.delete(source.id); await markActivity(source, 'error'); throw error; }
      },
      stop: async session => {
        await runtime(session).request(`/session/${encodeURIComponent(session.nativeID)}/abort`, {method:'POST', body:{}});
        pendingTurns.delete(session.id);
        await markActivity(session, 'interrupted');
      },
      remove: async session => {
        const engine = runtime(session);
        try { await engine.request(`/session/${encodeURIComponent(session.nativeID)}`, {method:'DELETE'}); }
        catch (error) { if (error.status !== 404) throw error; }
        await engine.stop(); runtimes.delete(session.id); pendingTurns.delete(session.id);
      }
    });
    handle('create-room', (title, members) => discussions.create(title, members));
    handle('room-state', id => discussions.state(id));
    handle('room-activities', () => discussions.summaries());
    handle('ask-room', (id, text, target) => discussions.ask(id, text, target));
    handle('stop-room', id => discussions.stop(id));
    handle('preview-room-sync', (...args) => discussions.preview(...args));
    handle('sync-room', (...args) => discussions.sync(...args));
    handle('delete-room', id => discussions.remove(id));
    handle('send-message', sendMessage);
    handle('share-message', async (sourceID, messageID, targetID, text, instruction) => {
      const source = store.session(sourceID);
      const target = store.session(targetID);
      if (sourceID === targetID) throw new Error('Choose a different destination session.');
      if (target.archived) throw new Error('Restore the destination session before sending to it.');
      const message = sharedMessage(source, messageID, text, instruction);
      const messages = await runtime(source).request(`/session/${encodeURIComponent(source.nativeID)}/message`);
      if (!messages.some(item => item.info.id === messageID)) throw new Error('The original message is no longer available.');
      try {
        const result = await sendMessage(targetID, message);
        return { ...result, sessionID: target.id, title: target.title };
      } catch (error) {
        pendingTurns.delete(targetID);
        await markActivity(target, 'error');
        throw error;
      }
    });
    handle('resume-message', async (id, messageID) => {
      const session = store.session(id);
      const engine = runtime(session);
      await engine.start();
      if (engine.major !== 2) throw new Error('Resuming queued messages requires OpenCode 2.');
      const route = `/api/session/${encodeURIComponent(session.nativeID)}/inbox`;
      const pending = (await engine.http(route)).data;
      if (!pending.some(item => item.id === messageID && item.type === 'user')) return;
      pendingTurns.set(id, Date.now());
      await markActivity(session, 'working');
      await engine.request(`/session/${encodeURIComponent(session.nativeID)}/abort`, { method: 'POST', body: { resume: true } });
      await readSessionState(session);
    });
    handle('abort', async id => {
      const session = store.session(id);
      const engine = runtime(session);
      await engine.request(`/session/${encodeURIComponent(session.nativeID)}/abort`, { method: 'POST', body: { resume: true } });
      pendingTurns.delete(id);
      await readSessionState(session);
    });
    handle('reply-permission', async (id, requestID, reply) => {
      if (!['once', 'always', 'reject'].includes(reply)) throw new Error('Invalid response.');
      const session = store.session(id);
      const engine = runtime(session);
      const pending = await engine.request('/permission');
      const permission = pending.find(p => p.id === requestID && p.sessionID === session.nativeID);
      if (!permission) throw new Error('Permission request not found in this session.');
      if (reply === 'always' && !permission.always?.length) throw new Error('This request has no patterns to remember.');
      return engine.request(`/permission/${encodeURIComponent(requestID)}/reply`, { method: 'POST', body: { reply } });
    });
    handle('reply-question', async (id, requestID, answers) => {
      if (!Array.isArray(answers) || !answers.every(a => Array.isArray(a) && a.every(v => typeof v === 'string'))) throw new Error('Invalid response.');
      const session = store.session(id);
      const engine = runtime(session);
      const pending = await engine.request('/question');
      if (!pending.some(q => q.id === requestID && q.sessionID === session.nativeID)) throw new Error('Question not found.');
      return engine.request(`/question/${encodeURIComponent(requestID)}/reply`, { method: 'POST', body: { answers } });
    });
    handle('update-session', async (id, changes) => {
      const session = store.session(id);
      if (typeof changes.title === 'string' && changes.title.trim()) {
        const title = sessionTitle(changes.title);
        await runtime(session).request(`/session/${encodeURIComponent(session.nativeID)}`, { method: 'PATCH', body: { title } });
        session.title = title;
        session.updatedAt = new Date().toISOString();
      }
      if (typeof changes.archived === 'boolean') session.archived = changes.archived;
      await store.save();
    });
    await createWindow();
  }).catch(error => { log('startup-failed', diagnosticError(error)); dialog.showErrorBox('Could not open Agent Desk', error.message); app.quit(); });
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    log('quit-requested', {runtimes:runtimes.size, pendingTurns:pendingTurns.size});
    releaseKeepAwake();
    clearInterval(monitorTimer);
    Promise.all([...runtimes.values()].map(engine => engine.stop())).catch(error => log('shutdown-error', diagnosticError(error))).finally(() => app.quit());
  });
  app.on('window-all-closed', () => { log('all-windows-closed'); app.quit(); });
}
