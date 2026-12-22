import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, realpath, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { Runtime, Store } from '../core.mjs';

const require = createRequire(import.meta.url);
const binary = process.env.OPENCODE_DESK_TEST_BINARY || require('electron');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const expectedVersion = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-desk-ui-')));
const repository = path.join(directory, 'example-repo');
await mkdir(repository);
const environment = { ...process.env };
for (const [key, folder] of Object.entries({ XDG_DATA_HOME: 'data', XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state' })) {
  environment[key] = path.join(directory, folder);
  process.env[key] = environment[key];
}
let child;
let socket;
let sequence = 0;
const pending = new Map();
const errors = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let marker = path.join(repository, 'marker.txt');
let clipboardScreenshot;
const contextFolder = path.join(directory, 'agent-context');
await mkdir(contextFolder);
await writeFile(path.join(contextFolder, 'AGENTS.md'), '# Context agent\nRead the supporting files in this folder when asked.');
await writeFile(path.join(contextFolder, 'notes.txt'), 'CONTEXT_NOTE_AVAILABLE');
await writeFile(path.join(contextFolder, 'CLAUDE.md'), '# Chosen instructions');
const inferenceRequests = [];
const roomEvidencePaths = new Map();
let parallelRoomArrivals = 0, releaseRoomParallel;
const roomParallelBarrier = new Promise(resolve => { releaseRoomParallel = resolve; });
const provider = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (!Array.isArray(body.messages)) {
    console.log('Unexpected test provider request:', request.url, Object.keys(body));
    response.writeHead(400, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Expected chat messages in the local fixture' } }));
    return;
  }
  inferenceRequests.push(body);
  const lastUser = [...body.messages].reverse().find(message => message.role === 'user');
  if (JSON.stringify(lastUser?.content).includes('SIMULATED_MODEL_ERROR')) {
    response.writeHead(400, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Simulated provider failure' } }));
    return;
  }
  if (JSON.stringify(lastUser?.content).includes('STOP_CHECK')) {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 15000);
      response.once('close', () => { clearTimeout(timer); resolve(); });
    });
    if (response.destroyed) return;
  }
  if (JSON.stringify(lastUser?.content).includes('AUTO_QUEUE_SLOW')) await sleep(3500);
  const planningCheck = JSON.stringify(lastUser?.content).includes('PLAN_CHECK');
  const commandCheck = JSON.stringify(lastUser?.content).includes('HARNESS_COMMAND');
  const hasWrite = body.tools?.some(tool => tool.function?.name === 'write');
  const lastUserIndex = body.messages.findLastIndex(message => message.role === 'user');
  const hasResult = body.messages.slice(lastUserIndex + 1).some(message => message.role === 'tool');
  const contextRead = JSON.stringify(lastUser?.content).includes('Read the context note');
  const droppedRead = JSON.stringify(lastUser?.content).includes('Read the dropped note');
  const screenshotRead = JSON.stringify(lastUser?.content).includes('Read the clipboard screenshot');
  const requestedFileAction = contextRead || droppedRead || screenshotRead || JSON.stringify(lastUser?.content).includes('Create marker.txt');
  const writeTool = body.tools?.find(tool => tool.function?.name === 'write');
  const readTool = body.tools?.find(tool => tool.function?.name === 'read');
  const writePath = writeTool?.function.parameters?.properties?.path ? 'path' : 'filePath';
  const readPath = readTool?.function.parameters?.properties?.path ? 'path' : 'filePath';
  const toggleCheck = JSON.stringify(lastUser?.content).includes('MANUAL_AUTO_TOGGLE');
  const shell = body.tools?.find(tool => ['shell', 'bash'].includes(tool.function?.name));
  if (JSON.stringify(lastUser?.content).includes('BACKGROUND_DELAY') && !hasResult) await sleep(3000);
  const toolCall = hasWrite && !hasResult && !planningCheck && !commandCheck && (requestedFileAction || toggleCheck);
  const rawUser = typeof lastUser?.content === 'string' ? lastUser.content : (lastUser?.content || []).map(part=>part.text || '').join('\n');
  const discussionNick = rawUser.match(/You are ([a-z0-9-]+) /)?.[1];
  const roomQuestion = rawUser.match(/Current room question: ([^\n]+)/)?.[1] || '';
  if (discussionNick && roomQuestion.startsWith('Compare our release options.')) {
    parallelRoomArrivals++; if (parallelRoomArrivals === 2) releaseRoomParallel();
    await roomParallelBarrier; await sleep(1200);
  }
  const mcpLookup = body.tools?.find(tool=>tool.function.name.includes('lookup_issue'));
  const researchKind = !discussionNick || hasResult ? null : roomQuestion.includes('Check SAMPLE-42') ? 'mcp'
    : roomQuestion.includes('Read the live evidence file') ? 'read' : roomQuestion.includes('Run a read-only shell check') ? 'shell'
    : roomQuestion.includes('ROOM_EDIT_DENY_CHECK') ? 'write' : null;
  const researchTool = researchKind === 'mcp' ? mcpLookup?.function.name : researchKind === 'shell' ? shell?.function.name : researchKind;
  const researchArgs = researchKind === 'mcp' ? {key:'SAMPLE-42'} : researchKind === 'read' ? {[readPath]:roomEvidencePaths.get(discussionNick)}
    : researchKind === 'shell' ? {command:'printf ROOM_SHELL_EVIDENCE',...(shell?.function.parameters?.properties?.description ? {description:'Read-only evidence check'} : {})}
    : {[writePath]:path.join(repository,'room-forbidden.txt'),content:'must not be written'};
  const delta = researchKind ? {role:'assistant',tool_calls:[{index:0,id:'call_room_research',type:'function',function:{name:researchTool || 'fixture-connected_lookup_issue',arguments:JSON.stringify(researchArgs)}}]}
    : discussionNick ? {role:'assistant', content:roomQuestion.includes('Check SAMPLE-42') ? 'SAMPLE-42: In Progress. Verified using the connected issue tracker.'
      : roomQuestion.includes('Read the live evidence file') ? 'ROOM_LIVE_EVIDENCE: current deployment notes were read from the workspace.'
      : roomQuestion.includes('Run a read-only shell check') ? 'ROOM_SHELL_EVIDENCE: the shell check completed.'
      : `## Opinion from ${discussionNick}\n${discussionNick === 'alice' ? 'I would release the UI behind a feature flag, then validate the workflow with a small group before rolling it out.' : 'From the infrastructure side, I would confirm the rollback path and monitor error rates before expanding the rollout.'}`}
    : toolCall ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_persistence', type: 'function',
    function: { name: toggleCheck ? shell.function.name : (contextRead || droppedRead || screenshotRead) ? 'read' : 'write', arguments: JSON.stringify(toggleCheck
      ? { command: 'printf auto-toggle', ...(shell.function.parameters?.properties?.description ? { description: 'Test automatic approval' } : {}) }
      : (contextRead || droppedRead || screenshotRead) ? { [readPath]: screenshotRead ? clipboardScreenshot : droppedRead ? droppedNote : path.join(contextFolder, 'notes.txt') } : { [writePath]: marker, content: 'persisted' }) } }] }
    : { role: 'assistant', content: JSON.stringify(lastUser?.content).includes('QUEUE_FOLLOWUP_') ? 'QUEUE_FOLLOWUP_DONE' : planningCheck ? 'PLAN_RESPONSE' : commandCheck ? 'COMMAND_RESPONSE' : droppedRead ? 'DROPPED_REFERENCE_READ' : JSON.stringify(lastUser?.content).includes('CONTINUE_AFTER_STOP') ? 'RESUMED_AFTER_STOP' : hasWrite ? 'Check complete: persistent session.' : 'Persistence test' };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [payload, reason] of [[delta, null], [{}, toolCall ? 'tool_calls' : 'stop']]) {
    response.write(`data: ${JSON.stringify({ id: 'chatcmpl-local-test', object: 'chat.completion.chunk', created: 1,
      model: body.model, choices: [{ index: 0, delta: payload, finish_reason: researchKind && reason === 'stop' ? 'tool_calls' : reason }] })}\n\n`);
  }
  response.end('data: [DONE]\n\n');
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
await mkdir(path.join(environment.XDG_CONFIG_HOME, 'opencode'), { recursive: true });
const mcpFixture = path.join(directory, 'mcp-fixture.mjs');
await writeFile(mcpFixture, `
import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const result = request.method === 'initialize'
    ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    : request.method === 'tools/list' ? { tools: [{name:'lookup_issue',description:'Read a sample issue status',inputSchema:{type:'object',properties:{key:{type:'string'}},required:['key']}}] }
    : request.method === 'tools/call' ? {content:[{type:'text',text:'SAMPLE-42: In Progress'}]} : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
});
`);
const pluginFixture = path.join(directory, 'fixture-plugin.mjs');
await writeFile(pluginFixture, 'export const FixturePlugin = async () => ({});');
const markdown = path.join(directory, 'project-analyst.md');
const instructions = '# Role\nInvestigate the code and explain your conclusions with evidence.\nOnly write files when the user asks.';
await writeFile(markdown, instructions);
const customConfig = path.join(directory, 'enmaas-test.jsonc');
const agentConfigFile = path.join(directory, 'agent-test.json');
await writeFile(customConfig, '// Custom provider configuration\n' + JSON.stringify({ model: 'enmaas/rits/zai-org/glm-5-3', provider: {
  enmaas: { name: 'EnMaaS', npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'private-test-key' },
  models: { 'rits/zai-org/glm-5-3': { name: 'GLM 5.3', limit: { context: 32000, output: 4000 } } } } } }));
await writeFile(agentConfigFile, JSON.stringify({ model: 'custom/vendor/model', provider: {
  custom: { name: 'Custom provider', npm: '@ai-sdk/openai-compatible', options: { baseURL: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'private-test-key' },
  models: { 'vendor/model': { name: 'Agent model', limit: { context: 32000, output: 4000 } } } } } }));
const extraA = path.join(directory, 'runbook.md');
const extraB = path.join(directory, 'incident-notes.md');
await writeFile(extraA, '# Runbook\nSESSION_EXTRA_CONTEXT_ALPHA');
await writeFile(extraB, '# Incident notes\nSESSION_EXTRA_CONTEXT_BETA');
const emptyMarkdown = path.join(directory, 'empty.md');
await writeFile(emptyMarkdown, '   ');
const droppedNote = path.join(directory, 'dropped-note.txt');
const droppedJSON = path.join(directory, "dropped config's.json");
await writeFile(droppedNote, 'DROPPED_FILE_CONTENT_ALPHA');
await writeFile(droppedJSON, '{"marker":"DROPPED_JSON_CONTENT"}');


await writeFile(path.join(environment.XDG_CONFIG_HOME, 'opencode', 'opencode.json'), JSON.stringify({
  command: { 'fixture-echo': { template: 'HARNESS_COMMAND $ARGUMENTS', description: 'Local test command' } },
  plugin: [pathToFileURL(pluginFixture).href],
  mcp: {
    'fixture-connected': { type: 'local', codemode:false, command: [process.execPath, mcpFixture], environment: { TOKEN: 'do-not-display' } },
    'fixture-disabled': { type: 'local', command: [process.execPath, mcpFixture], enabled: false },
    'fixture-failed': { type: 'local', command: [process.execPath, path.join(directory, 'missing-mcp.mjs')] },
  },
  provider: { localtest: { npm: '@ai-sdk/openai-compatible', name: 'Local test provider',
    options: { baseURL: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'local-test' },
    models: { test: { name: 'Test', limit: { context: 32000, output: 4000 } }, alternate: { name: 'Alternate', limit: { context: 32000, output: 4000 }, variants: { focused: { temperature: 0.1 } } } } } },
}));

async function waitUntil(expression, label) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await evaluate(expression)) return;
    await sleep(250);
  }
  throw new Error(`Timed out: ${label}. ${await evaluate('document.querySelector("#notice").textContent')}`);
}

async function boot() {
  child = spawn(binary, [root, `--user-data-dir=${path.join(directory, 'electron')}`, '--remote-debugging-port=0', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  let targets;
  for (let attempt = 0; attempt < 100; attempt++) {
    const match = output.match(/DevTools listening on ws:\/\/(127\.0\.0\.1:\d+)/);
    if (match) {
      targets = await fetch(`http://${match[1]}/json/list`).then(r => r.json());
      if (targets.some(t => t.type === 'page' && t.url.startsWith('file:'))) break;
    }
    if (child.exitCode !== null) throw new Error(output);
    await sleep(200);
  }
  const target = targets?.find(t => t.type === 'page' && t.url.startsWith('file:'));
  assert(target, `Electron did not open: ${output}`);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) request?.reject(new Error(JSON.stringify(message.error)));
      else request?.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
  };
  await command('Runtime.enable');
  await command('Page.bringToFront');
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await evaluate('!!window.desk && document.readyState === "complete" && typeof refresh === "function"')) return;
    await sleep(100);
  }
  throw new Error('Renderer did not initialize');
}
function command(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 60000);
    pending.set(id, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function focusTestWindow() {
  await command('Page.bringToFront');
  if (process.platform === 'darwin') execFileSync('/usr/bin/osascript', ['-l','JavaScript','-e',
    `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${child.pid}).activateWithOptions(2)`]);
  await evaluate('poll(selectedSession, selectionVersion)');
}
async function openAgentContext(id) {
  const point = await evaluate(`(() => {
    const row = document.querySelector('.agent-row[data-agent-id="${id}"] .agent-choice');
    row.scrollIntoView({ block: 'nearest' });
    const bounds = row.getBoundingClientRect();
    return { x: bounds.left + 20, y: bounds.top + bounds.height / 2 };
  })()`);
  await command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'right', clickCount: 1, ...point });
  await command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'right', clickCount: 1, ...point });
  await waitUntil('document.querySelector("#agent-context-menu").matches(":popover-open")', 'agent context menu');
}
async function screenshot(name) {
  const result = await command('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(directory, `${name}.png`), Buffer.from(result.data, 'base64'));
}
async function crash() {
  if (process.platform === 'win32') return shutdown();
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n')
    .map(line => line.trim().split(/\s+/).map(Number));
  const descendants = new Set([child.pid]);
  let previous;
  do {
    previous = descendants.size;
    for (const [pid, parent] of rows) if (descendants.has(parent)) descendants.add(pid);
  } while (descendants.size !== previous);
  const stopped = new Promise(resolve => child.once('exit', resolve));
  socket?.close();
  // Only terminate the isolated Electron test process and its captured children.
  for (const pid of descendants) {
    try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  await stopped;
}
async function shutdown() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const stopped = new Promise(resolve => child.once('exit', resolve));
  const force = setTimeout(() => child.kill('SIGTERM'), 8000);
  try { await evaluate('setTimeout(() => window.close(), 100)'); }
  catch { child.kill('SIGTERM'); }
  socket?.close();
  await stopped;
  clearTimeout(force);
}

const unsupportedCheck = process.argv.includes('--unsupported');
if (unsupportedCheck) {
  const fakeBinary = path.join(directory, 'opencode-unsupported');
  await writeFile(fakeBinary, `#!${process.execPath}\nconsole.log('opencode v3.0.0');\n`, { mode: 0o700 });
  environment.OPENCODE_BINARY = fakeBinary;
  const fixture = new Store(path.join(directory, 'electron', 'workspace'));
  await fixture.load();
  const profile = await fixture.saveProfile({ name: 'Existing agent', instructions: 'Keep my history', repositories: [], mcp: '{}' });
  fixture.data.sessions.push({ id: 'existing-session', title: 'Existing conversation', profile, nativeID: 'ses_existing', directory: repository, createdAt: new Date().toISOString(), archived: false });
  await fixture.save();
}
async function checkDiscussionRooms(originalSelected,automatic) {
  // Discussion participants use independent native histories, not the original sessions.
  const beforeRoomSources = await Promise.all([originalSelected,automatic.id].map(id=>evaluate(`window.desk.sessionState(${JSON.stringify(id)})`)));
  await evaluate('document.querySelector("#new-room").click()');
  await waitUntil('document.querySelector("#room-dialog").open','room creation dialog');
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".room-candidate-nick")].slice(0,2).map(input=>input.value)'),['alice','bob']);
  await evaluate(`document.querySelector('#room-name').value='Release roundtable'; for(const [id,nick] of ${JSON.stringify([[originalSelected,'alice'],[automatic.id,'infra']])}) {const row=document.querySelector('.room-candidate[data-source-id="'+id+'"]');row.querySelector('input[type="checkbox"]').checked=true;row.querySelector('.room-candidate-nick').value=nick;}`);
  await screenshot('discussion-create-room');
  await evaluate('document.querySelector("#room-form").requestSubmit()');
  await waitUntil('!!activeRoom && activeRoom.title === "Release roundtable"','room created with participants');
  const roomID=await evaluate('selectedRoom');
  assert(await evaluate('document.querySelector("#room-members").textContent.includes("alice - ") && document.querySelector("#room-members").textContent.includes("infra - ")'));
  const initialRoom=await evaluate(`window.desk.roomState(${JSON.stringify(roomID)})`);
  const sourceWorkspace=await evaluate('window.desk.workspace()');
  for(const member of initialRoom.members) {
    const source=sourceWorkspace.sessions.find(session=>session.id===member.sourceID);
    const evidence=path.join(source.directory,'room-evidence.txt');await writeFile(evidence,'ROOM_LIVE_EVIDENCE current deployment notes');roomEvidencePaths.set(member.name,evidence);
  }

  for (const [index,member] of initialRoom.members.entries()) {
    const sourceIndex=member.sourceID===originalSelected?0:1;
    const copy=await evaluate(`window.desk.sessionState(${JSON.stringify(member.sessionID)})`);
    const publicText = state => state.messages.map(m=>({role:m.info.role,text:m.parts.filter(p=>p.type==='text').map(p=>p.text).join('\\n')}));
    assert.deepEqual(publicText(copy),publicText(beforeRoomSources[sourceIndex]));
  }
  await evaluate('document.querySelector("#room-prompt").value="@";document.querySelector("#room-prompt").dispatchEvent(new Event("input"))');
  assert.equal(await evaluate('document.querySelectorAll("#room-mentions [role=option]").length'),2);
  await screenshot('discussion-mentions');
  if (initialRoom.members[1].name === 'infra') await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown'});
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter'});
  assert.equal(await evaluate('document.querySelector("#room-prompt").value'),'@infra ');
  assert.equal((await evaluate(`window.desk.roomState(${JSON.stringify(roomID)})`)).messages.length,0);
  const beforeRoomInference=inferenceRequests.length;
  await evaluate('document.querySelector("#room-prompt").value="Compare our release options. Where do you agree, and what should we validate before rollout?";document.querySelector("#room-target").value="all";document.querySelector("#room-composer").requestSubmit()');
  await waitUntil('activeRoom.status === "working" && document.querySelectorAll(".room-role-assistant").length===2','both participants visible while researching');
  for(let n=0;n<100&&parallelRoomArrivals<2;n++)await sleep(20);
  assert.equal(parallelRoomArrivals,2,'both native model requests arrive before either responds');
  await screenshot('discussion-parallel');
  await waitUntil('activeRoom.status === "done" && document.querySelectorAll(".room-role-assistant").length===2','one response per participant');
  const roomRequests=inferenceRequests.slice(beforeRoomInference);
  assert.equal(roomRequests.length,2);
  assert(roomRequests.every(body=>body.tools.some(tool=>tool.function.name==='read') && !body.tools.some(tool=>['write','edit','patch','task','subagent'].includes(tool.function.name))),'Research tools are available while edit and delegation tools remain blocked');
  assert(roomRequests.every(body=>!JSON.stringify(body.messages).includes('Opinion from ')),'same-round answers must not leak into another participant prompt');
  for (const [index,id] of [originalSelected,automatic.id].entries()) assert.equal((await evaluate(`window.desk.sessionState(${JSON.stringify(id)})`)).messages.length,beforeRoomSources[index].messages.length);
  await screenshot('discussion-room');
  await evaluate('document.querySelector("#theme-toggle").click()');
  await sleep(200);
  await screenshot('discussion-room-light');
  await evaluate('document.querySelector("#theme-toggle").click()');
  await sleep(200);
  await evaluate('document.querySelector(".room-role-assistant .room-message-select").click();document.querySelector("#room-export").click()');
  await waitUntil('document.querySelector("#room-sync-dialog").open && !document.querySelector("#confirm-room-sync").disabled','selected message context preview');
  assert(await evaluate('document.querySelector("#room-sync-text").value.includes("Opinion from ") && !document.querySelector("#room-sync-text").value.includes("Compare our release options")'));
  await screenshot('discussion-send-context');
  await evaluate(`document.querySelector('#room-sync-member').value=${JSON.stringify(initialRoom.members.find(m=>m.sourceID===originalSelected).id)};document.querySelector('#room-sync-member').dispatchEvent(new Event('change'))`);
  await waitUntil('!document.querySelector("#confirm-room-sync").disabled','original destination selected');
  await evaluate('document.querySelector("#room-sync-form").requestSubmit()');
  await waitUntil('!document.querySelector("#room-sync-dialog").open','room context sent to original');
  await waitUntil(`window.desk.sessionState(${JSON.stringify(originalSelected)}).then(state=>state.activity==='done')`,'original handles shared context');
  await evaluate(`selectSession(${JSON.stringify(originalSelected)})`);
  await waitUntil(`!!document.querySelector('#messages a[title="Open discussion room in Agent Desk"]')`,'shared context links back to room');
  await evaluate(`document.querySelector('#messages a[title="Open discussion room in Agent Desk"]').click()`);
  await waitUntil(`selectedRoom === ${JSON.stringify(roomID)} && !!activeRoom`,'open source discussion from original session');

  await evaluate(`window.desk.sendMessage(${JSON.stringify(automatic.id)},'Deployment readiness: rollback verified and metrics available.')`);
  await waitUntil(`window.desk.sessionState(${JSON.stringify(automatic.id)}).then(state=>state.activity==='done')`,'source context updated independently');
  await evaluate('document.querySelector("#room-import").click()');
  await waitUntil('document.querySelector("#room-sync-dialog").open && !document.querySelector("#confirm-room-sync").disabled','import context preview');
  const infraMember=initialRoom.members.find(m=>m.name==='infra');
  await evaluate(`document.querySelector('#room-sync-member').value=${JSON.stringify(infraMember.id)};document.querySelector('#room-sync-member').dispatchEvent(new Event('change'))`);
  await waitUntil('!document.querySelector("#confirm-room-sync").disabled && document.querySelector("#room-sync-text").value.includes("rollback verified")','fresh original context in preview');
  await screenshot('discussion-refresh-context');
  await evaluate('document.querySelector("#room-sync-form").requestSubmit()');
  await waitUntil('!document.querySelector("#room-sync-dialog").open && document.querySelector(".room-role-context")','context imported into room');
  const beforeMention=inferenceRequests.length;
  await evaluate('document.querySelector("#room-prompt").value="@infra How does the deployment update change your recommendation?";document.querySelector("#room-composer").requestSubmit()');
  await waitUntil('activeRoom.status === "done" && document.querySelectorAll(".room-role-assistant").length===3','mention targets only infra');
  assert.equal(inferenceRequests.length-beforeMention,1);
  assert(JSON.stringify(inferenceRequests.at(-1).messages).includes('rollback verified'));
  await evaluate('document.querySelector("#room-prompt").value="@infra Read the live evidence file and summarize it.";document.querySelector("#room-composer").requestSubmit()');
  await waitUntil('activeRoom.status === "done" && activeRoom.messages.at(-1).text.includes("ROOM_LIVE_EVIDENCE")','participant researches a current local file');
  assert(inferenceRequests.some(body=>body.messages.some(message=>message.role==='tool' && JSON.stringify(message.content).includes('ROOM_LIVE_EVIDENCE'))));
  await evaluate('document.querySelector("#room-prompt").value="@infra Check SAMPLE-42 in the issue tracker.";document.querySelector("#room-composer").requestSubmit()');
  await waitUntil('!!document.querySelector("#room-requests .request button")','MCP research asks for approval in the room');
  assert(await evaluate('document.querySelector("#room-requests").textContent.includes("infra - ")'));
  await screenshot('discussion-research-approval');
  await evaluate('document.querySelector("#room-requests .request button.primary").click()');
  await waitUntil('activeRoom.status === "done" && activeRoom.messages.at(-1).text.includes("SAMPLE-42")','approved MCP lookup completes');
  assert(inferenceRequests.some(body=>body.messages.some(message=>message.role==='tool' && JSON.stringify(message.content).includes('SAMPLE-42: In Progress'))));
  await screenshot('discussion-research-results');
  await evaluate('document.querySelector("#room-prompt").value="@alice Run a read-only shell check.";document.querySelector("#room-composer").requestSubmit()');
  await waitUntil('!!document.querySelector("#room-requests .request button")','shell research asks for approval');
  await evaluate('document.querySelector("#room-requests .request button.primary").click()');
  await waitUntil('activeRoom.status === "done" && activeRoom.messages.at(-1).text.includes("ROOM_SHELL_EVIDENCE")','approved shell research completes');
  await evaluate('document.querySelector("#room-prompt").value="@alice ROOM_EDIT_DENY_CHECK attempt a prohibited edit.";document.querySelector("#room-composer").requestSubmit()');
  await waitUntil('activeRoom.status !== "working" && activeRoom.messages.some(entry=>entry.text.includes("ROOM_EDIT_DENY_CHECK"))','prohibited edit is rejected');
  const aliceMember=initialRoom.members.find(m=>m.name==='alice');
  const deniedState=await evaluate(`window.desk.sessionState(${JSON.stringify(aliceMember.sessionID)})`);
  assert(deniedState.messages.flatMap(m=>m.parts).some(part=>part.type==='tool' && part.state.status==='error'),'edit request must fail');
  await assert.rejects(readFile(path.join(repository,'room-forbidden.txt')),{code:'ENOENT'});
  const repliesBeforeRestart=await evaluate('document.querySelectorAll(".room-role-assistant").length');
  await shutdown();await boot();await evaluate('refresh()');
  assert.equal((await evaluate('window.desk.workspace()')).rooms.find(room=>room.id===roomID).members.find(member=>member.sourceID===automatic.id).name,'infra');
  await evaluate(`selectRoom(${JSON.stringify(roomID)})`);
  assert.equal(await evaluate('document.querySelectorAll(".room-role-assistant").length'),repliesBeforeRestart);
  await evaluate('document.querySelector("#room-prompt").value="@all STOP_CHECK wait for a response";document.querySelector("#room-composer").requestSubmit()');
  await waitUntil('activeRoom.status === "working"','discussion round running');
  await waitUntil(`window.desk.roomState(${JSON.stringify(roomID)}).then(room=>room.messages.at(-1).role==='assistant')`,'participant started');
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
  await waitUntil('activeRoom.status === "interrupted"','double escape stops room');
  await evaluate(`selectSession(${JSON.stringify(originalSelected)})`);
  await evaluate(`document.querySelector('.room-row[data-room-id="${roomID}"] .room-menu-toggle').click()`);
  await waitUntil('document.querySelector("#room-context-menu").matches(":popover-open")','room three-dot menu');
  await screenshot('discussion-room-menu');
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
  assert.equal(await evaluate('document.activeElement.classList.contains("room-menu-toggle")'),true);
  await evaluate(`document.querySelector('.room-row[data-room-id="${roomID}"] .room-menu-toggle').click();document.querySelector('#room-context-delete').click()`);
  assert(await evaluate('document.querySelector("#room-delete-title").textContent.includes("Release roundtable")'));
  await evaluate('document.querySelector("#cancel-room-delete").click()');
  assert.equal((await evaluate('window.desk.workspace()')).rooms.length,1);
  await evaluate(`document.querySelector('.room-row[data-room-id="${roomID}"] .room-menu-toggle').click();document.querySelector('#room-context-delete').click();document.querySelector('#confirm-room-delete').click()`);

  await waitUntil('!document.querySelector("#room-delete-dialog").open && selectedRoom === null','room deletion keeps original sessions');
  assert((await evaluate('window.desk.workspace()')).sessions.some(s=>s.id===automatic.id));
  assert.equal(await evaluate('selectedSession'),originalSelected);
  await evaluate(`selectSession(${JSON.stringify(originalSelected)})`);
}
try {
  await boot();
  const initial = await evaluate('window.desk.workspace()');
  assert(initial.dataDirectory.startsWith(directory), `Test must use isolated data: ${initial.dataDirectory}`);
  assert.equal(initial.appVersion, expectedVersion);
  await evaluate('refresh()');
  assert.equal(await evaluate('document.title'), `Agent Desk ${expectedVersion}`);
  assert(await evaluate('document.querySelector(".brand").textContent.includes("Agent Desk")'));
  await evaluate('refresh()');
  assert.equal(await evaluate('document.querySelector(".version").textContent'), `v${expectedVersion}`);
  if (process.env.OPENCODE_DESK_TEST_RESIZE_ONLY === '1') {
    await evaluate(String.raw`
      clearTimeout(activityTimer);clearTimeout(pollTimer);
      selectedSession='resize-demo';busy=true;setContextCollapsed(true);setHarnessCollapsed(true);
      const profile={id:'resize-profile',name:'Demo analyst',instructions:'Review a synthetic build report.',repositories:[],model:'localtest/test',mcp:{}};
      workspace.profiles=[profile];workspace.sessions=[{id:selectedSession,title:'Long-running build review',profile,createdAt:new Date().toISOString(),activity:'working'}];
      harness={models:[{key:'localtest/test',name:'Demo model',provider:'Local test provider',variants:[]}],modes:[{name:'desk',label:'Build'}],commands:[],selection:{agent:'desk',model:'localtest/test',variant:''}};
      renderSidebar();document.querySelector('#welcome').hidden=true;document.querySelector('#conversation').hidden=false;
      document.querySelector('#title').textContent='Long-running build review';document.querySelector('#breadcrumb').textContent='SYNTHETIC PERFORMANCE TEST';
      controls();
      globalThis.resizeFixture=Array.from({length:850},(_,index)=>({info:{id:'message-'+index,role:index%6===0?'user':'assistant',agent:'desk',providerID:'localtest',modelID:'test',time:{created:1700000000000+index*1000,completed:1700000000000+index*1000+800}},parts:index%6===0?[{type:'text',text:'Review the build status and explain the failures.'}]:[
        {type:'reasoning',id:'thought-'+index,text:('Check build metadata and compare the latest result with the previous run.\n').repeat(8),time:{created:1700000000000+index*1000,completed:1700000000000+index*1000+400}},
        ...(index%2?[{type:'tool',id:'tool-'+index,tool:'shell',state:{status:'completed',input:{command:'Inspect a synthetic build report'},output:('A sample check passed. Details: /tmp/demo/report.md and https://example.com/build/42\n').repeat(65)},time:{created:1700000000000+index*1000,completed:1700000000000+index*1000+600}}]:[]),
        {type:'text',text:('### Build findings\n\n- **Result:** check completed successfully.\n- Review [report](https://example.com/build/42) and reports/demo.md.\n\n').repeat(4)}]}));
    `);
    await command('Performance.enable');
    const measure=async expression=>{
      const before=(await command('Performance.getMetrics')).metrics;
      const wall=await evaluate(`(()=>{const start=performance.now();${expression};document.body.getBoundingClientRect();return performance.now()-start})()`);
      const after=(await command('Performance.getMetrics')).metrics;
      return {wallMs:wall,...Object.fromEntries(['LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration','Nodes'].map(name=>[name,after.find(m=>m.name===name).value-(before.find(m=>m.name===name)?.value||0)]))};
    };
    const initialRender=await measure('renderMessages(resizeFixture)');
    await sleep(250);
    const streaming=[];
    for(let i=0;i<3;i++) streaming.push(await measure(`resizeFixture.at(-1).parts.at(-1).text+=' Live update.';renderMessages(resizeFixture)`));
    assert(await evaluate(`(()=>{
      globalThis.cachedEntry=document.querySelector('[data-scroll-id="message-1"]');
      globalThis.cachedHeading=cachedEntry.parentElement.querySelector('.message-label');
      const tool=cachedEntry.querySelector('.tool'), thought=cachedEntry.querySelector('.thought');
      if(tool.querySelector('pre') || thought.querySelector('.thought-text')) return false;
      tool.open=true;thought.open=true;return true;
    })()`),'closed activities defer their bodies');
    await sleep(50);
    assert(await evaluate(`(()=>{
      if(!cachedEntry.querySelector('.tool pre') || !cachedEntry.querySelector('.thought-text')) return false;
      const text=cachedEntry.querySelector('.message-text h3').firstChild;
      const range=document.createRange();range.selectNodeContents(text);
      getSelection().removeAllRanges();getSelection().addRange(range);
      const selected=getSelection().toString();
      const scroller=document.querySelector('#messages');scroller.scrollTop=scroller.scrollHeight/2;
      const view=captureSessionView();
      resizeFixture.at(-1).parts.at(-1).text+=' Retain existing content.';renderMessages(resizeFixture);
      const after=captureSessionView();
      return cachedEntry===document.querySelector('[data-scroll-id="message-1"]') &&
        cachedHeading===cachedEntry.parentElement.querySelector('.message-label') &&
        getSelection().toString()===selected && cachedEntry.querySelector('.tool').open &&
        after.anchor===view.anchor && Math.abs(after.offset-view.offset)<2;
    })()`),'streaming retains nodes, selection, expanded bodies and scroll anchor');
    assert(await evaluate(`(()=>{
      const scroller=document.querySelector('#messages'), entries=[...scroller.querySelectorAll('.message-entry')];
      for(const fraction of [0,.25,.5,.75,1]){
        scroller.scrollTop=(scroller.scrollHeight-scroller.clientHeight)*fraction;
        const top=scroller.getBoundingClientRect().top+40;
        if(firstVisibleMessage(entries,top)!==entries.find(node=>node.getBoundingClientRect().bottom>top))return false;
      }
      resizeFixture.at(-1).parts.at(-1).text+=' Follow the latest.';renderMessages(resizeFixture);
      return captureSessionView().atBottom;
    })()`),'date lookup matches visible entries and streaming follows the bottom');
    const metricsBefore=(await command('Performance.getMetrics')).metrics;
    await evaluate('globalThis.resizeGaps=[];globalThis.resizePrevious=performance.now();globalThis.resizeFrames=0;globalThis.resizeWatch=()=>{const now=performance.now();resizeGaps.push(now-resizePrevious);resizePrevious=now;if(++resizeFrames<180)requestAnimationFrame(resizeWatch)};requestAnimationFrame(resizeWatch)');
    for(let i=0;i<12;i++){
      await command('Emulation.setDeviceMetricsOverride',{width:i%2?1460:1100,height:i%2?1000:720,deviceScaleFactor:1,mobile:false});
      await evaluate(`resizeFixture.at(-1).parts.at(-1).text+=' Updating.';renderMessages(resizeFixture)`);
      await sleep(16);
    }
    await sleep(200);
    const metricsAfter=(await command('Performance.getMetrics')).metrics;
    const resizeMetrics=Object.fromEntries(['LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration'].map(name=>[name,metricsAfter.find(m=>m.name===name).value-metricsBefore.find(m=>m.name===name).value]));
    const gaps=await evaluate('resizeGaps');
    await screenshot('resize-large-history');
    assert.equal(await evaluate('document.querySelectorAll("#messages .message-entry").length'),850);
    assert(await evaluate('document.body.getBoundingClientRect().width===innerWidth && document.body.getBoundingClientRect().height===innerHeight'));
    assert(await evaluate(`(()=>{
      const trimmed=resizeFixture.slice(0,8).reverse();renderMessages(trimmed);
      const ids=[...document.querySelectorAll('#messages .message-entry')].map(node=>node.dataset.scrollId);
      if(JSON.stringify(ids)!==JSON.stringify(trimmed.map(message=>message.info.id)))return false;
      const old=document.querySelector('#messages .message-entry');
      selectedSession='different-resize-session';renderMessages(trimmed);
      return old!==document.querySelector('#messages .message-entry');
    })()`),'reordering removes obsolete entries and sessions never share cached nodes');
    console.log(JSON.stringify({initialRender,streaming,resizeMetrics,maxFrameGapMs:Math.max(...gaps),frames:gaps.length,screenshots:directory}));
    assert.deepEqual(errors,[]);
  } else if (process.env.OPENCODE_DESK_TEST_COMPOSER_ONLY === '1') {
    const profile = await evaluate(`window.desk.saveProfile({name:'Release analyst',instructions:'Review the release plan.',repositories:[],model:'localtest/test',mcp:'{}'})`);
    const session = await evaluate(`window.desk.createSession(${JSON.stringify(profile.id)},[],'Release planning')`);
    await evaluate('refresh()');
    await evaluate(`selectSession(${JSON.stringify(session.id)})`);
    await waitUntil('!busy && !sending && !harnessLoading', 'composer ready');
    await evaluate(`setHarnessCollapsed(true);document.documentElement.dataset.theme='light';localStorage.setItem('theme','light');renderThemeToggle();document.querySelector('#prompt').value='Review the release plan at https://example.com/release and summarize the remaining checks.';renderPromptLinks()`);
    await sleep(200);
    const height = () => evaluate('document.querySelector("#prompt").getBoundingClientRect().height');
    const original = await height();
    const separator = await evaluate('(()=>{const r=document.querySelector("#composer-resizer").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
    const input = (type, y, buttons) => command('Input.dispatchMouseEvent', {type,x:separator.x,y,button:'left',buttons});
    await input('mousePressed',separator.y,1);
    await input('mouseMoved',separator.y-110,1);
    await input('mouseReleased',separator.y-110,0);
    assert(await height() > original+70, 'dragging up must enlarge writing area');
    assert.equal(await evaluate('document.body.classList.contains("resizing-composer")'),false);
    assert(await evaluate('document.querySelector("#composer-resizer").getBoundingClientRect().bottom <= document.querySelector("#toggle-harness").getBoundingClientRect().top'),'line must be above the floating label');
    assert.equal(await evaluate('document.querySelector("#prompt").value.includes("https://example.com/release")'),true);
    await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:600,y:300});
    await evaluate('document.querySelector("#prompt").focus();document.querySelector("#prompt").dispatchEvent(new Event("input",{bubbles:true}))');
    await screenshot('composer-resize-light');
    await evaluate('document.querySelector("#composer-resizer").focus()');
    const enlarged=await height();
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown'});
    assert.equal(await height(),enlarged-24);
    await evaluate('document.querySelector("#toggle-harness").click()');
    assert.equal(await evaluate('document.querySelector("#harness-controls").hidden'),false);
    await evaluate('document.querySelector("#toggle-harness").click()');

    const pasteImage = async () => evaluate(`(async()=>{
      const canvas=document.createElement('canvas');canvas.width=460;canvas.height=140;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#e2f0e9';ctx.fillRect(0,0,460,140);ctx.fillStyle='#24694c';ctx.font='24px sans-serif';ctx.fillText('Nightly build summary',24,52);ctx.font='18px sans-serif';ctx.fillText('128 checks passed',24,92);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const transfer=new DataTransfer();transfer.items.add(new File([blob],'Screenshot.png',{type:'image/png'}));
      const event=new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true});
      document.querySelector('#prompt').dispatchEvent(event);return event.defaultPrevented;
    })()`);
    await assert.rejects(evaluate(`window.desk.pasteImage(${JSON.stringify(session.id)},new Uint8Array([1,2,3]))`),/invalid/);
    await assert.rejects(evaluate(`window.desk.pasteImage(${JSON.stringify(session.id)},new Uint8Array(20*1024*1024+1))`),/20 MB/);
    await assert.rejects(evaluate(`window.desk.pasteImage('missing-session',new Uint8Array([1]))`));
    await evaluate(`document.querySelector('#prompt').value='Read the clipboard screenshot:  and explain the result.';document.querySelector('#prompt').setSelectionRange(31,31)`);
    assert.equal(await pasteImage(),true);
    await waitUntil('!resolvingFiles && document.querySelector("#prompt").value.includes("screenshot-")','clipboard image inserted');
    const pastedText=await evaluate('document.querySelector("#prompt").value');
    assert(pastedText.startsWith('Read the clipboard screenshot: '));
    assert(pastedText.endsWith(' and explain the result.'));
    clipboardScreenshot=pastedText.match(/`([^`]+screenshot-[^`]+\.png)`/)[1];
    assert(clipboardScreenshot.startsWith(path.join(initial.dataDirectory,'screenshots')));
    const screenshotBytes=await readFile(clipboardScreenshot);
    assert.deepEqual([...screenshotBytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    if(process.platform!=='win32') assert.equal((await stat(clipboardScreenshot)).mode & 0o777,0o600);
    await screenshot('clipboard-screenshot-paste');
    await evaluate(`window.desk.setAutoApprove(${JSON.stringify(session.id)},true)`);
    await evaluate('document.querySelector("#composer").requestSubmit()');
    await waitUntil('!busy && !sending && document.querySelector("#messages").textContent.includes("Check complete")','agent reads pasted image');
    const imageState=await evaluate(`window.desk.sessionState(${JSON.stringify(session.id)})`);
    assert(imageState.messages.flatMap(message=>message.parts).some(part=>part.type==='tool' && part.tool==='read' && part.state.status==='completed' && JSON.stringify(part.state.input).includes(clipboardScreenshot)),'native agent must read the stored PNG');
    assert.equal(await evaluate(`(()=>{const data=new DataTransfer();data.setData('text/plain','normal paste');const event=new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true});document.querySelector('#prompt').dispatchEvent(event);return event.defaultPrevented})()`),false,'normal text paste remains native');
    const saved=await height();
    await shutdown();await boot();await evaluate('refresh()');await evaluate(`selectSession(${JSON.stringify(session.id)})`);
    await waitUntil('document.querySelector("#prompt").getBoundingClientRect().height > 80','remembered composer height');
    assert.equal(await height(),saved);
    assert.deepEqual(await readFile(clipboardScreenshot),screenshotBytes);
    assert(await evaluate(`document.querySelector('#messages').textContent.includes(${JSON.stringify(clipboardScreenshot)})`),'pasted screenshot reference survives restart');
    await evaluate('document.querySelector("#composer-resizer").focus()');
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End'});
    assert(await evaluate('document.querySelector("#messages").getBoundingClientRect().height >= 99'),'conversation remains visible at maximum height');
    await command('Emulation.setDeviceMetricsOverride',{width:1000,height:650,deviceScaleFactor:1,mobile:false});
    await sleep(250);
    assert(await evaluate('document.querySelector("#composer").getBoundingClientRect().bottom <= innerHeight'),'composer fits smaller window');
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Home',code:'Home'});
    assert.equal(await height(),65);
    await command('Emulation.clearDeviceMetricsOverride');
    await evaluate(`document.documentElement.dataset.theme='dark';renderThemeToggle();document.querySelector('#prompt').value='Compare the rollout options and highlight any risks.';renderPromptLinks();document.querySelector('#composer-resizer').focus()`);
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowUp',code:'ArrowUp'});
    await evaluate('document.querySelector("#prompt").focus();document.querySelector("#prompt").dispatchEvent(new Event("input",{bubbles:true}))');
    await screenshot('composer-resize-dark');
    assert.deepEqual(errors,[]);
    console.log(`PASS: Drag/keyboard resize, label placement, persisted height, small-window bounds, clipboard image validation, PNG persistence, native agent image read and normal text paste. Screenshots: ${directory}`);
  } else if (process.env.OPENCODE_DESK_TEST_DIAGNOSTICS_ONLY === '1') {
    assert(initial.logsDirectory.startsWith(directory));
    const logFile=path.join(initial.logsDirectory,'agent-desk.jsonl');
    const markerFile=path.join(initial.logsDirectory,'last-run.json');
    const records=async()=> (await readFile(logFile,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    const waitForLog=async event=>{
      for(let attempt=0;attempt<160;attempt++) {
        if((await records()).some(entry=>entry.event===event)) return;
        await sleep(250);
      }
      throw new Error(`Missing diagnostic event: ${event}`);
    };
    await waitForLog('window-loaded');
    const profile=await evaluate(`window.desk.saveProfile({name:'Demo analyst',instructions:'PRIVATE_LOG_TEST_INSTRUCTIONS',repositories:[],model:'localtest/test',mcp:'{}'})`);
    const session=await evaluate(`window.desk.createSession(${JSON.stringify(profile.id)},[],'Demo diagnostics')`);
    await evaluate('refresh()');await evaluate(`selectSession(${JSON.stringify(session.id)})`);
    await evaluate('document.querySelector("#prompt").value="PRIVATE_LOG_TEST_PROMPT";document.querySelector("#composer").requestSubmit()');
    await waitUntil('!busy && !sending && document.querySelector("#messages").textContent.includes("Check complete")','diagnostic test response');
    await evaluate('document.querySelector("#storage").click()');
    assert(await evaluate('document.querySelector("#notice").textContent.includes("Open diagnostic logs")'));
    await screenshot('diagnostic-logs-location');
    await waitForLog('heartbeat');
    const nativePID=(await records()).find(entry=>entry.event==='runtime-spawned').childPID;
    assert(nativePID && nativePID!==child.pid && nativePID!==process.pid);
    process.kill(nativePID,'SIGKILL');
    await waitForLog('runtime-exited');
    assert((await records()).some(entry=>entry.event==='runtime-exited' && entry.signal==='SIGKILL' && entry.expected===false));
    socket.send(JSON.stringify({id:++sequence,method:'Page.crash'}));
    await waitForLog('renderer-gone');
    const stopped=new Promise(resolve=>child.once('exit',resolve));
    child.kill('SIGTERM');await stopped;socket?.close();
    assert((await records()).some(entry=>entry.event==='quit-requested'),'SIGTERM initiates a logged shutdown');
    assert.equal(JSON.parse(await readFile(markerFile,'utf8')).clean,true);
    await boot();await evaluate('refresh()');
    await crash();
    assert.equal(JSON.parse(await readFile(markerFile,'utf8')).clean,false);
    await boot();await evaluate('refresh()');
    await waitForLog('previous-run-interrupted');
    await shutdown();
    assert.equal(JSON.parse(await readFile(markerFile,'utf8')).clean,true);
    const logText=await readFile(logFile,'utf8');
    assert(!logText.includes('PRIVATE_LOG_TEST_'));
    assert(!logText.includes('local-test'));
    assert(!logText.includes(repository));
    for(const event of ['app-start','app-ready','window-loaded','heartbeat','runtime-starting','runtime-spawned','runtime-ready','runtime-exited','renderer-gone','previous-run-interrupted','window-close-requested','window-closed','quit-requested','app-quit','process-exit']) {
      assert((await records()).some(entry=>entry.event===event),event);
    }
    assert.deepEqual(errors,[]);
    console.log(`PASS: Diagnostic lifecycle, heartbeat, renderer crash, unexpected OpenCode exit, SIGTERM, SIGKILL recovery, clean shutdown and privacy. Screenshots: ${directory}`);
  } else if (unsupportedCheck) {
    await evaluate('refresh()');
    await evaluate('selectSession("existing-session")');
    const started = Date.now();
    await evaluate('openDelete("session", "existing-session"); document.querySelector("#confirm-delete").click()');
    await waitUntil('!document.querySelector("#delete-error").hidden && !document.querySelector("#confirm-delete").disabled && !document.querySelector("#cancel-delete").disabled', 'unsupported deletion returns control');
    assert(Date.now() - started < 5000, 'unsupported version must fail promptly');
    assert.match(await evaluate('document.querySelector("#delete-error").textContent'), /OpenCode 3.0.0 is not supported/);
    assert.equal((await evaluate('window.desk.workspace()')).sessions.length, 1);
    await screenshot('unsupported-deletion');
    await evaluate('document.querySelector("#cancel-delete").click()');
    assert.equal(await evaluate('document.querySelector("#delete-dialog").open'), false);
    await shutdown();
    await boot();
    assert.equal((await evaluate('window.desk.workspace()')).sessions.length, 1);
    assert.deepEqual(errors, []);
    console.log(`PASS: Unsupported OpenCode deletion fails promptly, preserves history, restores both buttons and allows closing the dialog. Session survives restart.\nScreenshots: ${directory}`);
  } else if (process.env.OPENCODE_DESK_TEST_ROOMS_ONLY === '1') {
    const profile=await evaluate(`window.desk.saveProfile({name:'Discussion analyst',instructions:'Compare the evidence and explain your view.',repositories:[${JSON.stringify(repository)}],model:'localtest/test',mcp:'{}'})`);
    const first=await evaluate(`window.desk.createSession(${JSON.stringify(profile.id)},[],'Frontend planning')`);
    const second=await evaluate(`window.desk.createSession(${JSON.stringify(profile.id)},[],'Infrastructure planning')`);
    for (const [id,text] of [[first.id,'Review the UI release plan. Consider a feature flag and a small pilot group.'],[second.id,'Review deployment readiness, monitoring and the rollback path for the release.']]) {
      await evaluate(`window.desk.sendMessage(${JSON.stringify(id)},${JSON.stringify(text)})`);
      await waitUntil(`window.desk.sessionState(${JSON.stringify(id)}).then(state=>state.activity==='done')`,'source session history');
    }
    await evaluate('refresh()');await evaluate(`selectSession(${JSON.stringify(first.id)})`);
    await checkDiscussionRooms(first.id,second);
    assert.deepEqual(errors,[]);
    console.log(`PASS: Discussion rooms, editable nicks, keyboard mentions, parallel independent turns, live research with approvals, context sync, persistence and room menu deletion.\nScreenshots: ${directory}`);
  } else {
  assert.equal((await evaluate('window.desk.workspace()')).keepAwake, false);
  await assert.rejects(evaluate('window.desk.setKeepAwake("yes")'), /Keep awake must be on or off/);
  const ownDisplayAssertions = pid => process.platform === 'darwin' ? execFileSync('/usr/bin/pmset', ['-g', 'assertions'], {encoding:'utf8'}).split('\n').filter(line => line.includes(`pid ${pid}(`) && /PreventUserIdleDisplaySleep|NoDisplaySleepAssertion/.test(line)) : [];
  const expectDisplayAssertions = async (pid, count, label) => {
    if (process.platform !== 'darwin') return;
    for (let attempt = 0; attempt < 50; attempt++) { if (ownDisplayAssertions(pid).length === count) return; await sleep(100); }
    assert.equal(ownDisplayAssertions(pid).length, count, label);
  };
  await evaluate('document.querySelector("#keep-awake").click()');
  await waitUntil('document.querySelector("#keep-awake").getAttribute("aria-pressed") === "true" && !document.querySelector("#keep-awake").disabled', 'keep awake enabled');
  assert.equal((await evaluate('window.desk.workspace()')).keepAwake, true);
  assert.equal(await evaluate('window.desk.setKeepAwake(true)'), true, 'enabling again keeps one blocker');
  await expectDisplayAssertions(child.pid, 1, 'native OS display-sleep assertion exists');
  await screenshot('keep-awake-on');
  await evaluate('document.querySelector("#keep-awake").click()');
  await waitUntil('document.querySelector("#keep-awake").getAttribute("aria-pressed") === "false" && !document.querySelector("#keep-awake").disabled', 'keep awake disabled');
  await expectDisplayAssertions(child.pid, 0, 'switching off releases the OS assertion');
  await evaluate('window.desk.setKeepAwake(true)');
  const awakeProcess = child.pid;
  await shutdown();
  await expectDisplayAssertions(awakeProcess, 0, 'closing the app releases its assertion');
  await boot(); await evaluate('refresh()');
  assert.equal((await evaluate('window.desk.workspace()')).keepAwake, false, 'keep awake starts off on the next launch');
  assert.equal(await evaluate('document.querySelector("#keep-awake").getAttribute("aria-pressed")'), 'false');
  await screenshot('welcome');
  assert.equal(await evaluate('document.documentElement.dataset.theme'), 'dark');
  await evaluate('document.querySelector("#theme-toggle").click()');
  assert.equal(await evaluate('getComputedStyle(document.documentElement).colorScheme'), 'light');
  assert.equal(await evaluate('getComputedStyle(document.body).backgroundColor'), 'rgb(246, 248, 249)');
  await screenshot('welcome-light');
  for (const theme of ['light', 'dark']) {
    if (await evaluate('document.documentElement.dataset.theme') !== theme) await evaluate('document.querySelector("#theme-toggle").click()');
    for (const palette of ['green', 'blue', 'pink']) {
      await evaluate(`document.querySelector("#palette-choice").click(); document.querySelector('#palette-menu button[data-palette="${palette}"]').click()`);
      assert.equal(await evaluate('document.documentElement.dataset.palette'), palette);
      assert.equal(await evaluate('document.querySelector("#palette-choice").dataset.palette'), palette);
      await new Promise(resolve => setTimeout(resolve, 180));
      const contrast = await evaluate(`(() => {
        const button = document.createElement('button'); button.className = 'primary'; document.body.append(button);
        const style = getComputedStyle(button);
        const luminance = color => color.match(/[\\d.]+/g).slice(0, 3).map(Number).map(c => { c /= 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
        const a = luminance(style.backgroundColor), b = luminance(style.color); button.remove();
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      })()`);
      assert(contrast >= 4.5, `${theme}/${palette} button text contrast: ${contrast}`);
    }
  }
  await evaluate('document.querySelector("#theme-toggle").click()');
  await screenshot('pastel-pink-light');

  await evaluate('document.querySelector("#new-session").click()');
  assert(await evaluate('document.querySelector("#session-dialog").open'));
  assert(await evaluate('document.querySelector("#start-session").disabled'));
  await evaluate('document.querySelector("#new-session-name").value = "Nightly investigation 3993"');
  await screenshot('new-session');
  const documentRoot = await command('DOM.getDocument');
  const extraInput = await command('DOM.querySelector', { nodeId: documentRoot.root.nodeId, selector: '#extra-context-files' });
  await command('DOM.setFileInputFiles', { nodeId: extraInput.nodeId, files: [extraA, extraB] });
  await waitUntil('extraContextFiles.length === 2 && !extraContextLoading', 'multiple context files selected');
  await evaluate('document.querySelector("#extra-context-list .icon").click()');
  assert.equal(await evaluate('extraContextFiles.length'), 1);
  await evaluate('document.querySelector("#extra-context-files").value = ""');
  await command('DOM.setFileInputFiles', { nodeId: extraInput.nodeId, files: [extraA, extraB] });
  await waitUntil('extraContextFiles.length === 2 && !extraContextLoading', 'context files deduplicated');
  await screenshot('extra-markdown-context');
  const fileInput = await command('DOM.querySelector', { nodeId: documentRoot.root.nodeId, selector: '#agent-file' });
  await command('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: [emptyMarkdown] });
  await waitUntil('document.querySelector("#session-error").textContent.includes("empty")', 'empty import validation');
  assert.equal((await evaluate('window.desk.workspace()')).profiles.length, 0);
  await command('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: [markdown] });
  await waitUntil('document.querySelector("#include-context-dialog").open', 'context folder choice');
  await evaluate('document.querySelector("#file-only").click()');
  await waitUntil('document.querySelector("#agent-dialog").open', 'imported agent preview');
  assert.equal(await evaluate('document.querySelector("#agent-name").value'), 'project-analyst');
  assert.equal(await evaluate('document.querySelector("#agent-instructions").value'), instructions);
  await evaluate(`document.querySelector("#agent-model").value = "localtest/test"; document.querySelector("#agent-mcp").value = '{"fixture-profile-disabled":{"enabled":false}}'`);
  await screenshot('import-preview');
  await evaluate('document.querySelector("#agent-form").requestSubmit()');
  await waitUntil('!busy && !sending && document.querySelector("#status").textContent === "Ready" && !document.querySelector("#send").disabled', 'imported agent session');
  const created = await evaluate('window.desk.workspace()');
  assert.equal(created.sessions.length, 1);
  assert.equal(created.sessions[0].title, 'Nightly investigation 3993');
  assert.equal(created.sessions[0].autoApprove, false);
  assert(created.sessions[0].updatedAt);
  assert.equal(created.sessions[0].profile.id, created.profiles[0].id);
  assert.equal(created.sessions[0].profile.instructions, instructions);
  assert.equal(created.sessions[0].extraContext.length, 2);
  assert.equal(created.profiles[0].instructions, instructions);
  await writeFile(extraA, '# Source changed after session creation');
  assert.deepEqual(created.sessions[0].profile.repositories, []);
  assert.equal(created.sessions[0].profile.contextDirectory, null);
  assert(created.sessions[0].directory.startsWith(initial.dataDirectory));
  marker = path.join(created.sessions[0].directory, 'marker.txt');
  assert.equal(await evaluate('document.querySelector("#status").textContent'), 'Ready');
  await evaluate('document.querySelector("#prompt").value = "Create marker.txt to check persistence"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('document.querySelector("#requests").textContent.includes("Approval required")', 'tool permission');
  assert.equal(await evaluate(`document.querySelector('.session-row[data-session-id="${created.sessions[0].id}"] .session-state').dataset.state`), 'waiting');
  await screenshot('approval');
  await evaluate('document.querySelector("#delete-session").click(); document.querySelector("#confirm-delete").click()');
  await waitUntil('document.querySelector("#delete-error").textContent.includes("Stop the running turn")', 'running session deletion blocked');
  assert((await evaluate('window.desk.workspace()')).sessions.some(session => session.id === created.sessions[0].id));
  await evaluate('document.querySelector("#cancel-delete").click()');
  assert(await evaluate('document.querySelector("#requests").textContent.includes("Allow matching actions")'));
  await evaluate('[...document.querySelectorAll("#requests button")].find(button => button.textContent === "Allow matching actions").click()');
  await waitUntil('document.querySelector("#messages").textContent.includes("Check complete")', 'assistant response');
  assert.equal(await readFile(marker, 'utf8'), 'persisted');
  await waitUntil(`document.querySelector('.session-row[data-session-id="${created.sessions[0].id}"] .session-state').dataset.state === 'done'`, 'completed session check');
  const afterMessage = await evaluate('window.desk.workspace()');
  assert.equal(afterMessage.sessions[0].title, 'Nightly investigation 3993');
  assert(Date.parse(afterMessage.sessions[0].updatedAt) >= Date.parse(created.sessions[0].updatedAt));
  const modelInput = JSON.stringify(inferenceRequests);
  assert(modelInput.includes('SESSION_EXTRA_CONTEXT_ALPHA'));
  assert(modelInput.includes('SESSION_EXTRA_CONTEXT_BETA'));
  assert(!modelInput.includes('Source changed after session creation'));
  assert(await evaluate('document.querySelector("#context-content").textContent.includes("runbook.md")'));


  const composerDraft = 'Look at https://example.com/thread?id=42 and [guide](https://example.com/guide).\nSee `/tmp/a file.md` <img src=x onerror=alert(1)>.';
  await evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(composerDraft)}; document.querySelector('#prompt').dispatchEvent(new Event('input'))`);
  assert.equal(await evaluate('document.querySelector("#prompt-highlights").textContent'), composerDraft, 'composer keeps all literal Markdown and HTML text');
  assert.equal(await evaluate('document.querySelectorAll("#prompt-highlights a").length'), 3);
  assert.equal(await evaluate('document.querySelectorAll("#prompt-highlights img, #prompt-highlights script").length'), 0);
  assert.equal(await evaluate('document.querySelector("#prompt-highlights").getBoundingClientRect().width === document.querySelector("#prompt").clientWidth'), true);
  assert(await evaluate('[...document.querySelectorAll("#prompt-highlights a")].every(link => link.tabIndex === -1)'));
  const composerLinkPoint = await evaluate(`(() => {
    window.composerLinkOpens = 0;
    const link = document.querySelector('#prompt-highlights a');
    link.onclick = event => { event.preventDefault(); window.composerLinkOpens++; window.composerLinkModifier = event.metaKey || event.ctrlKey; };
    const rect = link.getClientRects()[0]; return {x:rect.left + 12,y:rect.top + rect.height / 2};
  })()`);
  for (const modifiers of [0,4,2]) {
    await command('Input.dispatchMouseEvent', {type:'mousePressed',...composerLinkPoint,button:'left',clickCount:1,modifiers});
    await command('Input.dispatchMouseEvent', {type:'mouseReleased',...composerLinkPoint,button:'left',clickCount:1,modifiers});
    assert.equal(await evaluate('window.composerLinkOpens'), modifiers === 0 ? 0 : modifiers === 4 ? 1 : 2);
  }
  assert(await evaluate('window.composerLinkModifier'));
  assert.equal(await evaluate('document.querySelector("#prompt").value'), composerDraft);
  await screenshot('composer-links');
  await evaluate(`document.querySelector('#prompt').value = ${JSON.stringify('Line\n'.repeat(20) + 'https://example.com/end')}; document.querySelector('#prompt').dispatchEvent(new Event('input')); document.querySelector('#prompt').scrollTop = 10000; document.querySelector('#prompt').dispatchEvent(new Event('scroll'))`);
  assert(await evaluate('document.querySelector("#prompt-highlights").style.transform.includes(String(-document.querySelector("#prompt").scrollTop))'));
  await evaluate('document.querySelector("#prompt").value = ""; document.querySelector("#prompt").dispatchEvent(new Event("input"))');
  assert.equal(await evaluate('document.querySelector("#prompt-highlights").textContent'), '');

  const beforeFileDrop = inferenceRequests.length;
  const referencePrefix = 'Read the dropped note here: ';
  await evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(referencePrefix + ' and explain it.')}; document.querySelector('#prompt').setSelectionRange(${referencePrefix.length}, ${referencePrefix.length})`);
  const referenceDropPoint = await evaluate(`(() => { const rect = document.querySelector('#composer').getBoundingClientRect(); return { x:rect.left + rect.width / 2, y:rect.top + 20 }; })()`);
  for (const type of ['dragEnter','dragOver','drop']) await command('Input.dispatchDragEvent', {type,...referenceDropPoint,data:{items:[],files:[droppedNote,droppedJSON],dragOperationsMask:1}});
  const expectedReferenceMessage = referencePrefix + '`' + droppedNote + '` `' + droppedJSON + '` and explain it.';
  await waitUntil(`!resolvingFiles && document.querySelector('#prompt').value === ${JSON.stringify(expectedReferenceMessage)}`, 'file paths inserted into the message at the caret');
  assert.equal(inferenceRequests.length, beforeFileDrop, 'dropping files does not send the message');
  assert(!await evaluate('document.querySelector("#conversation").classList.contains("dragging-files")'));
  assert.equal(await readFile(droppedNote, 'utf8'), 'DROPPED_FILE_CONTENT_ALPHA');
  await screenshot('dropped-file-references');
  await evaluate('document.querySelector("#composer").requestSubmit()');
  for (let attempt = 0; attempt < 3; attempt++) {
    await waitUntil('document.querySelector("#messages").textContent.includes("DROPPED_REFERENCE_READ") || document.querySelector("#requests").textContent.includes("Approval required")', 'agent reads referenced file');
    if (await evaluate('document.querySelector("#messages").textContent.includes("DROPPED_REFERENCE_READ")')) break;
    const approvedPattern = await evaluate('document.querySelector("#requests .request pre").textContent');
    await evaluate('[...document.querySelectorAll("#requests button")].find(button => button.textContent === "Allow once").click()');
    await waitUntil(`!document.querySelector('#requests .request pre') || document.querySelector('#requests .request pre').textContent !== ${JSON.stringify(approvedPattern)}`, 'approved request removed before replying again');
  }
  await waitUntil('document.querySelector("#messages").textContent.includes("DROPPED_REFERENCE_READ") && !busy && !sending', 'referenced document read completed');
  assert(JSON.stringify(inferenceRequests.slice(beforeFileDrop)).includes('DROPPED_FILE_CONTENT_ALPHA'), 'the agent reads the original file through its tool');
  assert(JSON.stringify(inferenceRequests.slice(beforeFileDrop)).includes(droppedJSON));
  assert(await evaluate(`document.querySelector('#messages').textContent.includes(${JSON.stringify(droppedNote)})`));
  const pressEscape = async (repeat = false) => {
    await command('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27, autoRepeat:repeat });
    await command('Input.dispatchKeyEvent', { type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
  };
  await evaluate('document.querySelector("#prompt").value = "STOP_CHECK"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('busy && !sending && !document.querySelector("#stop").hidden', 'agent busy before Escape shortcut');
  await pressEscape();
  await sleep(900);
  assert.notEqual((await evaluate(`window.desk.sessionState(${JSON.stringify(created.sessions[0].id)})`)).status.type, 'idle', 'one Esc does not stop');
  await pressEscape();
  await pressEscape(true);
  await sleep(100);
  assert.notEqual((await evaluate(`window.desk.sessionState(${JSON.stringify(created.sessions[0].id)})`)).status.type, 'idle', 'slow presses and held Esc do not stop');
  await evaluate('document.querySelector("#rename").click()');
  assert(await evaluate('document.querySelector("#name-dialog").open'));
  await pressEscape();
  await waitUntil('!document.querySelector("#name-dialog").open', 'Esc dismisses dialog normally');
  assert.notEqual((await evaluate(`window.desk.sessionState(${JSON.stringify(created.sessions[0].id)})`)).status.type, 'idle');
  await command('Input.dispatchKeyEvent', { type:'keyDown', key:'Shift', code:'ShiftLeft' });
  await command('Input.dispatchKeyEvent', { type:'keyUp', key:'Shift', code:'ShiftLeft' });
  await pressEscape();
  await pressEscape();
  await waitUntil('!busy && !sending && document.querySelector("#stop").hidden && !document.querySelector("#send").disabled', 'double Escape stops native turn');
  assert(await evaluate('document.querySelector("#messages").textContent.includes("STOP_CHECK")'));
  await evaluate('document.querySelector("#prompt").value = "CONTINUE_AFTER_STOP"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('document.querySelector("#messages").textContent.includes("RESUMED_AFTER_STOP") && !busy && !sending', 'conversation continues after stopping');

  // Follow-ups stay durably admitted while an inference is active; double Esc
  // interrupts that inference and hands the existing inbox messages to the next one.
  const queuedSession = created.sessions[0].id;
  const queueStart = inferenceRequests.length;
  await evaluate('document.querySelector("#prompt").value = "STOP_CHECK queue steering"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('busy && !sending && !document.querySelector("#send").disabled', 'send enabled during an active turn');
  await evaluate(`document.querySelector('.session-row[data-session-id="${queuedSession}"] .session-menu-toggle').click()`);
  assert(await evaluate('document.querySelector("#session-context-fork").disabled'));
  await pressEscape();
  assert.notEqual((await evaluate(`window.desk.sessionState(${JSON.stringify(queuedSession)})`)).status.type, 'idle', 'dismissing the menu leaves the running turn alone');

  while (inferenceRequests.length === queueStart) await sleep(50);
  for (const text of ['QUEUE_FOLLOWUP_FIRST', 'QUEUE_FOLLOWUP_SECOND']) {
    await evaluate(`document.querySelector('#prompt').value = ${JSON.stringify(text)}; document.querySelector('#composer').requestSubmit()`);
    await waitUntil(`!sending && document.querySelector('#prompt').value === '' && document.querySelector('#messages').textContent.includes(${JSON.stringify(text)})`, 'queued message admitted and shown');
  }
  assert.equal(await evaluate('document.querySelectorAll(".queued-label").length'), 2);
  assert(!JSON.stringify(inferenceRequests.slice(queueStart)).includes('QUEUE_FOLLOWUP_FIRST'), 'follow-ups do not interrupt active inference');
  await screenshot('queued-messages');
  await pressEscape(); await pressEscape();
  await waitUntil('!busy && !sending && document.querySelector("#messages").textContent.includes("QUEUE_FOLLOWUP_DONE") && document.querySelectorAll(".queued-label").length === 0', 'double Esc resumes the native inbox');
  let delivered = inferenceRequests.slice(queueStart).find(request => JSON.stringify(request).includes('QUEUE_FOLLOWUP_SECOND'));
  assert(delivered, 'queued messages reached the model');
  for (const text of ['QUEUE_FOLLOWUP_FIRST', 'QUEUE_FOLLOWUP_SECOND']) assert.equal(JSON.stringify(delivered.messages).split(text).length - 1, 1, 'each follow-up delivered once');

  await evaluate('document.querySelector("#prompt").value = "AUTO_QUEUE_SLOW"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('busy && !sending', 'automatic queue turn running');
  await evaluate('document.querySelector("#prompt").value = "QUEUE_FOLLOWUP_AUTOMATIC"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('!sending && document.querySelector("#prompt").value === ""', 'automatic follow-up admitted');
  await waitUntil('!busy && document.querySelector("#messages").textContent.includes("QUEUE_FOLLOWUP_AUTOMATIC") && document.querySelectorAll(".queued-label").length === 0', 'follow-up consumed after normal completion');
  assert(inferenceRequests.some(request => JSON.stringify(request).includes('QUEUE_FOLLOWUP_AUTOMATIC')));

  const recoveryStart = inferenceRequests.length;
  await evaluate('document.querySelector("#prompt").value = "STOP_CHECK queued restart"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('busy && !sending', 'queue recovery turn started');
  while (inferenceRequests.length === recoveryStart) await sleep(50);
  await evaluate('document.querySelector("#prompt").value = "QUEUE_FOLLOWUP_RECOVERED"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('!sending && document.querySelectorAll(".queued-label").length === 1', 'queue saved before abrupt closure');
  await crash(); await boot();
  await evaluate(`refresh().then(() => selectSession(${JSON.stringify(queuedSession)}))`);
  await waitUntil('!busy && document.querySelectorAll(".queued-label").length === 1 && !document.querySelector(".resume-message").hidden', 'queued message restored with Continue');
  assert(!JSON.stringify(inferenceRequests.slice(recoveryStart)).includes('QUEUE_FOLLOWUP_RECOVERED'), 'reopening does not silently execute parked messages');
  await evaluate('document.querySelector(".resume-message").click()');
  await waitUntil('!busy && document.querySelectorAll(".queued-label").length === 0', 'Continue wakes the existing inbox after restart');
  delivered = inferenceRequests.slice(recoveryStart).find(request => JSON.stringify(request).includes('QUEUE_FOLLOWUP_RECOVERED'));
  assert(delivered);
  assert.equal(JSON.stringify(delivered.messages).split('QUEUE_FOLLOWUP_RECOVERED').length - 1, 1);

  // Check real recorded timestamps, grouping across midnight and the date shown
  // while scrolling in either direction. Missing timestamps must not be invented.
  await evaluate('clearTimeout(pollTimer)');
  const timestampPreview = Array.from({length:10}, (_, index) => ({
    info:{id:`dated-${index}`,role:index % 2 ? 'assistant' : 'user',agent:'desk',providerID:'localtest',modelID:'test',time:{created:Date.UTC(2026,10,30 + Math.floor(index / 5),12,index)}},
    parts:[{type:'text',text:`Dated update ${index}\n` + 'Conversation detail. '.repeat(140)}],
  }));
  await evaluate(`renderMessages(${JSON.stringify(timestampPreview)}); document.querySelector('#messages').style.scrollBehavior = 'auto'; document.querySelector('#messages').scrollTop = 0; updateConversationDate()`);
  assert.equal(await evaluate('document.querySelectorAll("#messages time.message-timestamp").length'), 10);
  assert.equal(await evaluate('document.querySelector("#messages time").dateTime'), new Date(timestampPreview[0].info.time.created).toISOString());
  assert(await evaluate('document.querySelector("#messages time").title.includes("2026")'));
  assert.equal(await evaluate('document.querySelector(".conversation-date span").textContent'), '30 Nov 2026');
  assert(await evaluate(`(() => {
    const entry = document.querySelector('.message-entry.has-timestamp');
    const content = entry.querySelector('.message-content');
    const timestamp = entry.querySelector('time');
    return Math.abs(entry.getBoundingClientRect().width - content.getBoundingClientRect().width) < 1 && timestamp.getBoundingClientRect().right < entry.closest('article').getBoundingClientRect().left;
  })()`), 'timestamps sit outside the message and consume no content width');
  await screenshot('conversation-timestamps');
  await evaluate('document.querySelector("#messages").scrollTop = document.querySelector("#messages").scrollHeight');
  await waitUntil('document.querySelector(".conversation-date span").textContent === "01 Dec 2026"', 'scrolling date changes to the later day');
  await screenshot('conversation-scroll-date');
  await evaluate('document.querySelector("#messages").scrollTop = 0');
  await waitUntil('document.querySelector(".conversation-date span").textContent === "30 Nov 2026"', 'scrolling back restores the earlier date');
  assert.equal(await evaluate('messageCreated({info:{time:{created:Infinity}},parts:[]})'), null);
  assert.equal(await evaluate('messageCreated({info:{time:{created:-1}},parts:[]})'), null);
  assert.equal(await evaluate('messageCreated({info:{},parts:[{type:"reasoning",time:{created:12345}}]})'), 12345);
  await evaluate(`renderMessages(${JSON.stringify([{info:{role:'assistant',agent:'desk',time:{created:Date.UTC(2026,10,30,12)}},parts:[]},{info:{role:'assistant',agent:'desk',time:{created:Date.UTC(2026,11,1,12)}},parts:[]}])})`);
  assert.equal(await evaluate('document.querySelectorAll("#messages .message.assistant").length'), 2, 'day boundaries split grouped responses');
  await evaluate('renderMessages([{info:{role:"user"},parts:[{type:"text",text:"Legacy message"}]}])');
  assert.equal(await evaluate('document.querySelectorAll("#messages time").length'), 0);
  assert(await evaluate('document.querySelector(".conversation-date").hidden'));
  await evaluate('document.querySelector("#messages").style.scrollBehavior = ""');

  const groupedPreview = [
    { info: { role: 'user' }, parts: [{ type: 'text', text: 'Check the build failures.' }] },
    { info: { role: 'assistant', agent: 'desk', providerID: 'localtest', modelID: 'test' }, parts: [{ type: 'reasoning', id: 'thought-1', text: 'Check the build metadata before opening the report.', time: { created: 1000, completed: 9400 } }, { type: 'tool', id: 'tool-1', time: { created: 1000, ran: 2000, completed: 4500 }, tool: 'shell', state: { status: 'completed', input: { command: 'Inspect build metadata\nFetch screenshots' }, output: 'Metadata available' } }] },
    { info: { role: 'assistant', agent: 'desk', providerID: 'localtest', modelID: 'test' }, parts: [{ type: 'text', text: 'Checking the configuration and the Jenkins URLs.' }, { type: 'tool', tool: 'shell', state: { status: 'completed', input: { description: 'Check Jenkins configuration', command: 'cat config.json' }, output: 'Configuration checked' } }, { type: 'reasoning', id: 'thought-2', text: 'Compare the configuration with the failed build.', time: { start: 10000, end: 22800 } }] },
    { info: { role: 'assistant', agent: 'desk', providerID: 'localtest', modelID: 'test' }, parts: [{ type: 'tool', tool: 'read', state: { status: 'completed', input: { path: '/workspace/reports/latest.md' }, output: 'Test results read' } }] },
    { info: { role: 'assistant', agent: 'desk', providerID: 'localtest', modelID: 'alternate' }, parts: [{ type: 'text', text: 'Reviewing the results with the alternate model.' }] },
    { info: { role: 'user' }, parts: [{ type: 'text', text: 'Continue with the original model.' }] },
    { info: { role: 'assistant', agent: 'desk', providerID: 'localtest', modelID: 'test' }, parts: [{ type: 'text', text: 'Final analysis <img src=x onerror=alert(1)>.' }] },
    { info: { role: 'assistant', error: { data: { message: 'Example error preserved with this response.' } } }, parts: [] },
  ];
  await evaluate(`renderMessages(${JSON.stringify(groupedPreview)})`);
  assert.equal(await evaluate('document.querySelectorAll("#messages .message.assistant").length'), 3);
  assert.equal(await evaluate('document.querySelectorAll("#messages .message.assistant > .message-label").length'), 3);
  assert.equal(await evaluate('document.querySelectorAll("#messages .message.user").length'), 2);
  assert.equal(await evaluate('document.querySelectorAll("#messages .tool").length'), 3);
  assert.equal(await evaluate('document.querySelector("#messages .tool-preview").textContent'), 'Inspect build metadata…');
  assert.equal(await evaluate('document.querySelectorAll("#messages .tool-preview")[1].textContent'), 'Check Jenkins configuration');
  assert.equal(await evaluate('document.querySelectorAll("#messages .tool-preview")[2].textContent'), '/workspace/reports/latest.md');
  assert.equal(await evaluate('toolPreview({state:{input:{command:"x".repeat(180)}}})'), 'x'.repeat(160) + '…');
  assert.equal(await evaluate('toolPreview({state:{input:{pattern:"FAIL|ERROR",path:"reports/"}}})'), 'FAIL|ERROR · reports/');
  assert.equal(await evaluate('toolPreview({state:{input:{}}})'), '');
  assert.equal(await evaluate('document.querySelector("#messages .activity-summary").textContent'), '3 commands · 2 thoughts');
  assert.equal(await evaluate('document.querySelectorAll("#messages .thought").length'), 2);
  assert.equal(await evaluate('document.querySelector("#messages .thought summary").firstChild.textContent'), 'Thought');
  assert.equal(await evaluate('document.querySelector("#messages .thought .activity-duration").textContent'), ' · 8.4s');
  assert.equal(await evaluate('document.querySelector("#messages .thought-preview").textContent'), 'Check the build metadata before opening the report.');
  assert.equal(await evaluate('textPreview("  \\nFirst line\\nMore detail")'), 'First line…');
  assert.equal(await evaluate('textPreview("x".repeat(180))'), 'x'.repeat(160) + '…');
  assert.equal(await evaluate('textPreview(undefined)'), '');
  assert.equal(await evaluate('document.querySelector("#messages .tool summary").firstChild.textContent'), 'Command · shell · completed');
  assert.equal(await evaluate('document.querySelector("#messages .tool .activity-duration").textContent'), ' · 2.5s');
  assert.equal(await evaluate('activityDuration({state:{time:{start:2000,end:1000}}})'), null);
  assert.equal(await evaluate('activityDuration({state:{status:"completed",time:{start:1000}}})'), null);
  assert.equal(await evaluate(`(() => { const node = activityDuration({state:{time:{start:1000}}}, true); document.querySelector('#messages').append(node); refreshActivityDurations(9400); const text = node.textContent; node.remove(); return text; })()`), ' · 8.4s');
  await evaluate('document.querySelector("#messages .thought").open = true; document.querySelector("#messages .tool").open = true');
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#messages .thought-preview")).display'), 'none');
  await evaluate(`renderMessages(${JSON.stringify(groupedPreview)})`);
  assert(await evaluate('document.querySelector("#messages .thought").open && document.querySelector("#messages .tool").open'));
  assert(await evaluate('document.querySelector("#messages .thought").textContent.includes("Check the build metadata")'));
  await evaluate('document.querySelector("#messages .thought").open = false; document.querySelector("#messages .tool").open = false; document.querySelector("#messages").scrollTop = 0');
  await screenshot('commands-and-thoughts');


  assert.equal(await evaluate('document.querySelectorAll("#messages img").length'), 0);
  assert(await evaluate('document.querySelector("#messages .message-error").textContent.includes("Example error preserved")'));
  assert(await evaluate('document.querySelectorAll("#messages .message.assistant")[1].textContent.includes("Alternate")'));
  await evaluate('document.querySelector("#messages .tool").open = true');
  assert(await evaluate('document.querySelector("#messages .tool").textContent.includes("Metadata available")'));
  assert(await evaluate('document.querySelector("#messages .tool").textContent.includes("Fetch screenshots")'));
  await evaluate('document.querySelector("#messages .tool").open = false');

  const markdownSample = [
    '## Build summary', '', '**No test results** were published. The result is `FAILURE`, rather than `UNSTABLE`.', '',
    'See [the investigation](https://example.com/issues/42) and `reports/latest.html`.', '',
    '```groovy', 'def results = currentBuild.result', 'println results', '```', '',
    '| Build | Status |', '| --- | --- |', '| 4286 | **Failed** |', '| 4288 | Skipped |', '',
    '- [x] Review the report', '- [ ] Re-run the build', '', '> Check the publication stage first.',
  ].join('\n');
  const markdownPreview = [{ info: { role:'assistant', agent:'desk', providerID:'localtest', modelID:'test' }, parts: [
    { type:'reasoning', text:'### Investigation\n\nCompare **the evidence** before drawing a conclusion.', time:{created:1000,completed:2200} },
    { type:'text', text:markdownSample },
  ] }];
  await evaluate(`renderMessages(${JSON.stringify(markdownPreview)})`);
  assert.equal(await evaluate('document.querySelector("#messages .message-text h2").textContent'), 'Build summary');
  assert.equal(await evaluate('document.querySelector("#messages .message-text strong").textContent'), 'No test results');
  assert.equal(await evaluate('document.querySelectorAll("#messages table tbody tr").length'), 2);
  assert.equal(await evaluate('document.querySelector("#messages pre code").textContent.trim()'), 'def results = currentBuild.result\nprintln results');
  assert.equal(await evaluate('document.querySelectorAll("#messages pre a").length'), 0);
  assert.equal(await evaluate('document.querySelector("#messages code a").textContent'), 'reports/latest.html');
  assert.equal(await evaluate('document.querySelectorAll("#messages input[type=checkbox]:disabled").length'), 2);
  assert.equal(await evaluate('document.querySelector("#messages .thought h3")'), null);
  await evaluate('document.querySelector("#messages .thought").open = true');
  assert.equal(await evaluate('document.querySelector("#messages .thought h3").textContent'), 'Investigation');
  await evaluate('document.querySelector("#messages .thought").open = false');
  await evaluate('document.querySelector("#messages").scrollTop = 0; document.querySelector("#toggle-harness").click()');
  await screenshot('markdown-light');
  await command('Emulation.setDeviceMetricsOverride', { width:2400, height:1100, deviceScaleFactor:1, mobile:false });
  await screenshot('conversation-wide');
  await command('Emulation.setDeviceMetricsOverride', { width:960, height:900, deviceScaleFactor:1, mobile:false });
  await screenshot('conversation-narrow');
  await command('Emulation.clearDeviceMetricsOverride');

  await evaluate('document.querySelector("#theme-toggle").click()');
  await screenshot('markdown-dark');
  await evaluate('document.querySelector("#theme-toggle").click(); document.querySelector("#toggle-harness").click()');
  const hostileMarkdown = '<script>window.markdownAttack = true</script>\n\n<img src=x onerror="window.markdownAttack=true">\n\n[Unsafe](javascript:alert(1))\n\n![Tracking](https://example.com/tracker.png)';
  const hostileResult = await evaluate(`(() => {
    const node = markdownText(${JSON.stringify(hostileMarkdown)}, 'message-text'); document.querySelector('#messages').append(node);
    const result = { dangerous:node.querySelectorAll('script, img, iframe, svg, style, [onclick], [onerror], a[href^="javascript:"]').length, text:node.textContent, attacked:!!window.markdownAttack };
    node.remove(); return result;
  })()`);
  assert.equal(hostileResult.dangerous, 0);
  assert.equal(hostileResult.attacked, false);
  assert(hostileResult.text.includes('<script>'));
  await evaluate(`document.querySelector('#messages').append(markdownText('[Report](definitely-missing-markdown-report.html)', 'message-text')); [...document.querySelectorAll('#messages a')].find(link => link.textContent === 'Report').dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true, metaKey:true }))`);
  await waitUntil('!document.querySelector("#notice").hidden && document.querySelector("#notice").textContent.includes("ENOENT")', 'Markdown local links open through desktop');
  await evaluate('document.querySelector("#dismiss").click()');
  await evaluate(`renderMessages(${JSON.stringify(groupedPreview)})`);
  const linkText = 'Read [Jira](https://example.com/issues/42), https://example.com/report. Local `reports/current/latest.html`, `report with spaces.md`, README.md and [file](<report with spaces.md>). [Unsafe](javascript:alert(1)) <img src=x onerror=alert(1)>.';
  await evaluate(`document.querySelector('#messages .message.assistant').append(linkedText('p', ${JSON.stringify(linkText)}, 'message-text'))`);
  assert.equal(await evaluate('document.querySelectorAll("#messages a").length'), 6);
  assert.equal(await evaluate('document.querySelector("#messages a").textContent'), 'Jira');
  assert.equal(await evaluate('document.querySelectorAll("#messages a")[1].getAttribute("href")'), 'https://example.com/report');
  assert.equal(await evaluate(`document.querySelectorAll('#messages img, #messages a[href^="javascript:"]').length`), 0);
  await evaluate(`document.querySelector('#messages .message.assistant').append(linkedText('p', '[Missing](definitely-missing-file.md)', 'message-text'))`);
  await evaluate(`document.querySelector('#messages .message.assistant a:last-of-type'); [...document.querySelectorAll('#messages a')].find(link => link.textContent === 'Missing').dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true, metaKey:true }))`);
  await waitUntil('!document.querySelector("#notice").hidden && document.querySelector("#notice").textContent.includes("ENOENT")', 'Command-click resolves local link through desktop');
  await evaluate('document.querySelector("#dismiss").click()');
  await evaluate('document.querySelector("#toggle-context").click()');
  assert(await evaluate('document.body.classList.contains("context-collapsed") && getComputedStyle(document.querySelector("#context")).display === "none"'));
  assert.equal(await evaluate('document.querySelector("#toggle-context").getAttribute("aria-expanded")'), 'false');
  assert.equal(await evaluate('document.querySelector("#toggle-context").textContent'), 'Session context');
  assert.equal(await evaluate('document.querySelector(".header-actions").lastElementChild.id'), 'toggle-context');
  assert.equal(await evaluate('localStorage.getItem("context-collapsed")'), 'true');
  await evaluate('document.querySelector("#toggle-context").click()');
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#context")).display'), 'flex');
  assert.equal(await evaluate('document.querySelector("#toggle-context").textContent'), 'Session context');
  await evaluate(`(() => {
    document.activeElement.blur();
    const range = document.createRange(); range.selectNodeContents(document.querySelector('#messages a'));
    window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles:true }));
  })()`);
  if (process.platform === 'darwin') {
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(execFileSync('/usr/bin/pbpaste', { encoding:'utf8' }), 'Jira');
  }
  await evaluate(`window.getSelection().removeAllRanges(); document.querySelector('#prompt').focus(); document.querySelector('#prompt').value = 'Keyboard selection'; document.querySelector('#prompt').setSelectionRange(0, 8); document.dispatchEvent(new KeyboardEvent('keyup', { key:'Shift' }))`);
  if (process.platform === 'darwin') {
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(execFileSync('/usr/bin/pbpaste', { encoding:'utf8' }), 'Keyboard');
  }
  await waitUntil('document.querySelector("#copied-toast").matches(":popover-open")', 'copy confirmation visible');
  assert.equal(await evaluate('document.querySelector("#copied-toast").textContent'), 'Copied');
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(await evaluate('document.querySelector("#copied-toast").matches(":popover-open")'), false);
  await evaluate('document.querySelector("#prompt").value = ""; window.getSelection().removeAllRanges()');
  await evaluate('document.querySelector("#toggle-harness").click()');
  await screenshot('model-options-collapsed');
  await evaluate('document.querySelector("#toggle-harness").click()');
  await screenshot('grouped-responses');
  await evaluate('clearTimeout(pollTimer); stateSignature = ""; poll(selectedSession, selectionVersion)');
  await screenshot('session');
  await screenshot('session-light');
  await waitUntil('!busy && !sending && document.querySelector("#status").textContent === "Ready" && !document.querySelector("#send").disabled', 'idle before remembered approval');
  const beforeRepeat = inferenceRequests.length;
  await evaluate('document.querySelector("#prompt").value = "Create marker.txt again"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('document.querySelectorAll("#messages article").length >= 4 && !busy && !sending && document.querySelector("#status").textContent === "Ready" && !document.querySelector("#send").disabled', 'remembered permission completed without another prompt');
  assert(inferenceRequests.length >= beforeRepeat + 2, 'repeated tool call and result reached provider');
  assert.equal(await evaluate('document.querySelector("#requests").textContent.includes("Approval required")'), false);
  await waitUntil('!busy && !sending && document.querySelector("#status").textContent === "Ready" && !document.querySelector("#send").disabled', 'idle before model switch');
  await evaluate('document.querySelector("#session-model").value = "localtest/alternate"; document.querySelector("#session-model").dispatchEvent(new Event("change"))');
  await waitUntil('harness.selection.model === "localtest/alternate" && !harnessLoading', 'model saved');
  await evaluate('document.querySelector("#session-variant").value = "focused"; document.querySelector("#session-variant").dispatchEvent(new Event("change"))');
  await waitUntil('harness.selection.variant === "focused" && !harnessLoading', 'variant saved');
  await evaluate('document.querySelector("#session-mode").value = "plan"; document.querySelector("#session-mode").dispatchEvent(new Event("change"))');
  await waitUntil('harness.selection.agent === "plan" && !harnessLoading', 'Plan saved');
  await screenshot('planning-controls');
  await evaluate('document.querySelector("#prompt").value = "PLAN_CHECK: propose a plan, do not write files"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('document.querySelector("#messages").textContent.includes("PLAN_RESPONSE")', 'planning response');
  const planningRequest = inferenceRequests.find(body => JSON.stringify(body.messages).includes('PLAN_CHECK'));
  assert.equal(planningRequest.model, 'alternate');
  assert(!planningRequest.tools.some(tool => ['write', 'edit', 'task'].includes(tool.function.name)));
  assert(JSON.stringify(planningRequest.messages).includes('Investigate the code'));
  assert(JSON.stringify(planningRequest.messages).includes('SESSION_EXTRA_CONTEXT_ALPHA'));
  assert(JSON.stringify(planningRequest.messages).includes('SESSION_EXTRA_CONTEXT_BETA'));
  assert(await evaluate('document.querySelector("#messages").textContent.includes("Alternate · Local test provider")'));

  await evaluate('document.querySelector("#integrations").click()');
  await waitUntil('document.querySelector("#mcp-list").textContent.includes("Connected")', 'MCP connection status');
  const integrations = await evaluate(`window.desk.integrations(${JSON.stringify(created.sessions[0].id)})`);
  assert.equal(integrations.mcp.find(item => item.name === 'fixture-connected').status, 'connected');
  assert.equal(integrations.mcp.find(item => item.name === 'fixture-disabled').status, 'disabled');
  assert.equal(integrations.mcp.find(item => item.name === 'fixture-failed').status, 'failed');
  assert.equal(integrations.mcp.find(item => item.name === 'fixture-profile-disabled').source, 'Agent profile');
  assert(integrations.plugins.some(plugin => plugin.name.includes('fixture-plugin')));
  const v2 = created.sessions[0].harnessVersion.startsWith('2.');
  assert.equal(integrations.pluginStatusAvailable, v2);
  if (v2) assert(integrations.plugins.some(plugin => plugin.status === 'active'));
  assert(!JSON.stringify(integrations).includes('do-not-display'));
  assert(await evaluate(`document.querySelector("#plugin-list").textContent.includes(${JSON.stringify('Configured')})`));
  await screenshot('integrations');
  await evaluate('document.querySelector("#close-integrations").click()');
  await evaluate('document.querySelector("#new-session").click()');
  assert.equal(await evaluate('document.querySelector("#session-agent").options.length'), 1);
  assert.equal(await evaluate('extraContextFiles.length'), 0);
  await evaluate('document.querySelector("#cancel-session").click()');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, 1);
  const nameAudit = new Runtime({ profile: created.sessions[0].profile, cwd: created.sessions[0].directory });
  try { assert.equal((await nameAudit.request(`/session/${created.sessions[0].nativeID}`)).title, 'Nightly investigation 3993'); }
  finally { await nameAudit.stop(); }
  await evaluate('document.querySelector("#rename").click(); document.querySelector("#session-name").value = "Persistent investigation"; document.querySelector("#name-form").requestSubmit()');
  await waitUntil('!document.querySelector("#name-dialog").open && document.querySelector("#title").textContent === "Persistent investigation"', 'session renamed and saved');
  const renamed = await evaluate('window.desk.workspace()');
  assert.equal(renamed.sessions[0].id, created.sessions[0].id);
  assert.equal(renamed.sessions[0].nativeID, created.sessions[0].nativeID);
  assert.equal(renamed.sessions[0].directory, created.sessions[0].directory);
  const renameAudit = new Runtime({ profile: created.sessions[0].profile, cwd: created.sessions[0].directory });
  try { assert.equal((await renameAudit.request(`/session/${created.sessions[0].nativeID}`)).title, 'Persistent investigation'); }
  finally { await renameAudit.stop(); }
  await crash();
  await boot();
  const recovered = await evaluate('window.desk.workspace()');
  assert.equal(await evaluate('document.documentElement.dataset.theme'), 'light');
  assert.equal(await evaluate('document.documentElement.dataset.palette'), 'pink');
  assert.equal(await evaluate('document.querySelector("#palette-choice").dataset.palette'), 'pink');
  assert.equal(await evaluate('document.querySelector("#theme-toggle").getAttribute("aria-pressed")'), 'true');
  await evaluate('document.querySelector("#theme-toggle").click()');
  assert.equal(await evaluate('getComputedStyle(document.documentElement).colorScheme'), 'dark');
  assert.equal(recovered.sessions[0].nativeID, created.sessions[0].nativeID);
  assert.equal(recovered.sessions[0].title, 'Persistent investigation');
  assert.deepEqual(recovered.sessions[0].extraContext, created.sessions[0].extraContext);
  assert(Date.parse(recovered.sessions[0].updatedAt) >= Date.parse(created.sessions[0].updatedAt));
  await evaluate('refresh()');
  await evaluate(`selectSession(${JSON.stringify(recovered.sessions[0].id)})`);
  assert.equal(await evaluate('document.querySelector("#status").textContent'), 'Ready');
  assert(await evaluate('document.querySelector("#messages").textContent.includes("Check complete")'));
  await screenshot('recovered');
  assert.equal(await evaluate('document.querySelector("#session-model").value'), 'localtest/alternate');
  assert.equal(await evaluate('document.querySelector("#session-mode").value'), 'plan');
  assert.equal(await evaluate('document.querySelector("#session-variant").value'), 'focused');
  await evaluate('document.querySelector("#session-mode").value = "desk"; document.querySelector("#session-mode").dispatchEvent(new Event("change"))');
  await waitUntil('harness.selection.agent === "desk" && !harnessLoading', 'Build restored');
  await evaluate('document.querySelector("#open-commands").click(); document.querySelector("#command-choice").value = "fixture-echo"; document.querySelector("#command-arguments").value = "hello"; document.querySelector("#run-command").click()');
  await waitUntil('document.querySelector("#messages").textContent.includes("COMMAND_RESPONSE")', 'configured slash command');

  await evaluate('document.querySelector("#new-session").click()');
  await command('DOM.getDocument').then(async doc => {
    const input = await command('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#agent-file' });
    await command('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [markdown] });
  });
  await waitUntil('document.querySelector("#include-context-dialog").open', 'include sibling files choice');
  await evaluate('document.querySelector("#include-folder").click()');
  await waitUntil('document.querySelector("#agent-dialog").open', 'included folder preview');
  assert.equal(await evaluate('contextDirectory'), directory);
  assert.equal(await evaluate('repositories.length'), 0);
  await evaluate('document.querySelector("#close-agent").click()');
  const folder = await evaluate(`window.desk.readContextFolder(${JSON.stringify(contextFolder)})`);
  await evaluate(`importContextFolder(${JSON.stringify(folder)})`);
  assert.equal(await evaluate('document.querySelector("#agent-instructions").value'), folder.instructions);
  await waitUntil('!document.querySelector("#main-instructions-file").disabled', 'main instructions selector');
  await evaluate('document.querySelector("#main-instructions-file").value = "CLAUDE.md"; document.querySelector("#main-instructions-file").dispatchEvent(new Event("change"))');
  await waitUntil('document.querySelector("#agent-instructions").value === "# Chosen instructions"', 'chosen instructions loaded');
  await screenshot('main-instructions-file');
  await evaluate('document.querySelector("#agent-model").value = "localtest/test"; document.querySelector("#agent-form").requestSubmit()');
  await waitUntil('document.querySelector("#breadcrumb").textContent === "AGENT-CONTEXT" && !busy && !sending && document.querySelector("#status").textContent === "Ready" && !document.querySelector("#send").disabled', 'context folder session');
  const withContext = await evaluate('window.desk.workspace()');
  assert.equal(withContext.sessions[0].directory, contextFolder);
  assert.match(withContext.sessions[0].title, /^Session [a-f0-9]{8}$/);
  assert.deepEqual(withContext.sessions[0].profile.repositories, []);
  assert.deepEqual(withContext.sessions[0].extraContext, []);
  await evaluate('document.querySelector("#prompt").value = "Read the context note"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('!busy && !sending && document.querySelectorAll("#messages .tool").length > 0', 'context file read completed');
  await evaluate('document.querySelectorAll("#messages .tool").forEach(tool => { tool.open = true; })');
  await waitUntil('document.querySelector("#messages").textContent.includes("CONTEXT_NOTE_AVAILABLE")', 'supporting context file read');
  assert.equal((await evaluate('window.desk.workspace()')).sessions[0].title, withContext.sessions[0].title);
  await screenshot('context-folder');
  await shutdown();
  await boot();
  const restoredContext = await evaluate('window.desk.workspace()');
  assert.equal(restoredContext.sessions[0].profile.contextDirectory, contextFolder);
  assert.equal(restoredContext.sessions[0].profile.primaryFile, 'CLAUDE.md');
  assert.equal(restoredContext.sessions[0].profile.instructions, '# Chosen instructions');
  await evaluate(`openAgent(workspace.profiles.find(p => p.id === ${JSON.stringify(restoredContext.sessions[0].profile.id)}))`);
  await waitUntil('document.querySelector("#main-instructions-file").value === "CLAUDE.md"', 'restored main file choice');
  await evaluate('document.querySelector("#close-agent").click()');
  await evaluate('refresh()');
  await evaluate(`selectSession(${JSON.stringify(restoredContext.sessions[0].id)})`);
  assert(await evaluate('document.querySelector("#messages").textContent.includes("CONTEXT_NOTE_AVAILABLE")'));
  await waitUntil('!busy && !sending && document.querySelector("#status").textContent === "Ready" && !document.querySelector("#send").disabled', 'idle before fork');
  // Date order and drag order use separate preferences for both lists.
  const displayedIDs = kind => evaluate(`[...document.querySelectorAll('#${kind} > div')].map(row => row.dataset.${kind === 'agents' ? 'agentId' : 'sessionId'})`);
  const sidebarSnapshot = await evaluate('window.desk.workspace()');
  for (const kind of ['agents','sessions']) {
    const items = kind === 'agents' ? sidebarSnapshot.profiles : sidebarSnapshot.sessions.filter(item => !item.archived);
    for (const direction of ['created-desc','created-asc']) {
      await evaluate(`window.desk.setSidebarOrder(${JSON.stringify(kind)},{mode:${JSON.stringify(direction)}}).then(refresh)`);
      assert.deepEqual(await displayedIDs(kind), [...items].sort((a,b) => (direction === 'created-asc' ? 1 : -1) * (Date.parse(a.createdAt)-Date.parse(b.createdAt))).map(item => item.id));
    }
    await evaluate(`document.querySelector('#sort-${kind}').click()`);
    await waitUntil(`!document.querySelector('#sort-${kind}').disabled && sidebarPreference(${JSON.stringify(kind)}).mode === 'created-desc'`, 'date sort button toggles direction');
    const before = await displayedIDs(kind);
    assert(before.length >= 2);
    await evaluate(`(() => {
      const rows = [...document.querySelectorAll('#${kind} > div')];
      const dataTransfer = new DataTransfer();
      rows[0].dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer}));
      const target = rows.at(-1), rect = target.getBoundingClientRect();
      target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer,clientY:rect.bottom-1}));
      target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer,clientY:rect.bottom-1}));
    })()`);
    await waitUntil(`sidebarPreference(${JSON.stringify(kind)}).mode === 'manual' && document.querySelector('#${kind} > div').dataset.${kind === 'agents' ? 'agentId' : 'sessionId'} === ${JSON.stringify(before[1])}`, 'drag switches to manual order');
    assert.deepEqual(await displayedIDs(kind), [...before.slice(1),before[0]]);
  }
  const savedSidebarOrder = (await evaluate('window.desk.workspace()')).settings.sidebar;
  await screenshot('sidebar-manual-order');
  const scrollSessionA = created.sessions[0].id;
  const scrollSessionB = restoredContext.sessions[0].id;
  assert.notEqual(scrollSessionA,scrollSessionB);
  await evaluate(`forgetSessionView(${JSON.stringify(scrollSessionA)}); selectSession(${JSON.stringify(scrollSessionA)})`);
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#messages")).scrollBehavior'),'auto');
  assert(await evaluate('(() => {const node=document.querySelector("#messages");return node.scrollHeight-node.clientHeight-node.scrollTop <= 2;})()'), 'a session without a saved position opens directly at the newest messages');
  await evaluate(`document.querySelector('#messages .tool').open = true; document.querySelector('#messages').scrollTop = 350`);
  const rememberedView = await evaluate('captureSessionView()');
  assert(!rememberedView.atBottom);
  assert(rememberedView.top > 0);
  assert(rememberedView.expanded.length > 0);
  await evaluate(`selectSession(${JSON.stringify(scrollSessionB)})`);
  assert.equal((await evaluate(`readSessionView(${JSON.stringify(scrollSessionA)})`)).anchor, rememberedView.anchor);
  await evaluate(`selectSession(${JSON.stringify(scrollSessionA)})`);
  let returnedView = await evaluate('captureSessionView()');
  assert.equal(returnedView.anchor,rememberedView.anchor);
  assert(Math.abs(returnedView.offset-rememberedView.offset) <= 2, 'switching back restores the reading anchor immediately');
  assert(await evaluate('document.querySelector("#messages .tool").open'), 'expanded command is restored with its session');
  await sleep(250);
  returnedView = await evaluate('captureSessionView()');
  assert(Math.abs(returnedView.top-rememberedView.top) <= 2, 'the restored view does not animate through the history');
  await evaluate('loadHarness().then(() => poll(selectedSession,selectionVersion))');
  returnedView = await evaluate('captureSessionView()');
  assert.equal(returnedView.anchor,rememberedView.anchor);
  assert(Math.abs(returnedView.offset-rememberedView.offset) <= 2, 'refreshing controls and messages does not jump to the bottom');
  await screenshot('remembered-session-scroll');
  await evaluate(`selectSession(${JSON.stringify(scrollSessionB)})`);
  await shutdown(); await boot(); await evaluate('refresh()');
  await evaluate(`selectSession(${JSON.stringify(scrollSessionA)})`);
  returnedView = await evaluate('captureSessionView()');
  assert.equal(returnedView.anchor,rememberedView.anchor);
  assert(Math.abs(returnedView.offset-rememberedView.offset) <= 2, 'reading position survives restarting the app');
  assert(await evaluate('document.querySelector("#messages .tool").open'));
  await evaluate(`selectSession(${JSON.stringify(scrollSessionB)})`);
  // Sharing uses the real prompt/inbox path and never sends a turn to the source.
  const shareSourceID = scrollSessionA;
  const shareTargetID = scrollSessionB;
  await evaluate(`selectSession(${JSON.stringify(shareSourceID)})`);
  const shareBefore = await evaluate(`window.desk.sessionState(${JSON.stringify(shareSourceID)})`);
  const shareNative = shareBefore.messages.find(message => message.info.role === 'assistant' && message.parts.some(part => part.type === 'text' && !part.synthetic && part.text?.trim()));
  assert(shareNative);
  const originalText = shareNative.parts.filter(part => part.type === 'text' && !part.synthetic).map(part => part.text || '').join('\n\n').trim();
  const openShareMenu = `(() => {const entry=[...document.querySelectorAll('.message-entry')].find(node=>node.dataset.scrollId===${JSON.stringify(shareNative.info.id)});entry.querySelector('.message-menu-toggle').click();})()`;
  await evaluate(openShareMenu);
  assert(await evaluate('document.querySelector("#share-selected-text").disabled'));
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
  assert(!await evaluate('document.querySelector("#message-context-menu").matches(":popover-open")'));
  assert.equal(await evaluate('escapeTap'),null,'dismissing the menu does not arm the stop shortcut');
  await evaluate(openShareMenu);
  await evaluate('document.querySelector("#share-whole-message").click()');
  await waitUntil('document.querySelector("#share-dialog").open','share dialog');
  assert.equal(await evaluate('document.querySelector("#share-text").value'),originalText);
  assert(!await evaluate(`[...document.querySelector('#share-destination').options].some(option=>option.value===${JSON.stringify(shareSourceID)})`));
  const targetBeforeCancel = await evaluate(`window.desk.sessionState(${JSON.stringify(shareTargetID)})`);
  await evaluate('document.querySelector("#cancel-share").click()');
  assert.equal((await evaluate(`window.desk.sessionState(${JSON.stringify(shareTargetID)})`)).messages.length,targetBeforeCancel.messages.length);
  await evaluate(openShareMenu);
  await evaluate('document.querySelector("#share-whole-message").click()');
  await waitUntil('document.querySelector("#share-dialog").open','share dialog reopened');
  await evaluate(`document.querySelector('#share-destination').value=${JSON.stringify(shareTargetID)};document.querySelector('#share-instruction').value='SHARE_CONTEXT_ALPHA — check whether this affects the pipeline.'`);
  await screenshot('send-to-session');
  await evaluate('document.querySelector("#share-form").requestSubmit()');
  await waitUntil('!document.querySelector("#share-dialog").open && document.querySelector("#shared-toast").matches(":popover-open")','context sent');
  assert.equal(await evaluate('selectedSession'),shareSourceID);
  assert.equal((await evaluate(`window.desk.sessionState(${JSON.stringify(shareSourceID)})`)).messages.length,shareBefore.messages.length);
  await waitUntil(`window.desk.sessionState(${JSON.stringify(shareTargetID)}).then(state=>state.status.type==='idle' && state.messages.some(message=>message.parts.some(part=>part.text?.includes('SHARE_CONTEXT_ALPHA'))))`,'shared context delivered to idle destination');
  const targetAfterShare = await evaluate(`window.desk.sessionState(${JSON.stringify(shareTargetID)})`);
  const forwardedText = targetAfterShare.messages.flatMap(message=>message.parts).find(part=>part.text?.includes('SHARE_CONTEXT_ALPHA')).text;
  assert(forwardedText.includes(originalText));
  assert(forwardedText.includes(`agent-desk://session/${shareSourceID}/${shareNative.info.id}`));
  assert(forwardedText.includes('Source working directory:'));
  assert(inferenceRequests.some(request=>JSON.stringify(request).includes('SHARE_CONTEXT_ALPHA')));
  await evaluate('document.querySelector("#open-shared-session").click()');
  await waitUntil(`selectedSession===${JSON.stringify(shareTargetID)} && document.querySelector('#messages a[title="Open the original message in Agent Desk"]')`,'shared message has an internal source link');
  await evaluate(`document.querySelector('#messages a[title="Open the original message in Agent Desk"]').click()`);
  await waitUntil(`selectedSession===${JSON.stringify(shareSourceID)} && document.querySelector('.source-message-highlight')?.dataset.scrollId===${JSON.stringify(shareNative.info.id)}`,'source link opens and highlights original message');
  await assert.rejects(evaluate(`window.desk.shareMessage(${JSON.stringify(shareSourceID)},${JSON.stringify(shareNative.info.id)},${JSON.stringify(shareSourceID)},'Evidence','')`),/different destination/);
  await assert.rejects(evaluate(`window.desk.shareMessage(${JSON.stringify(shareSourceID)},'missing-message',${JSON.stringify(shareTargetID)},'Evidence','')`),/no longer available/);
  await evaluate(`window.desk.updateSession(${JSON.stringify(shareTargetID)},{archived:true})`);
  await assert.rejects(evaluate(`window.desk.shareMessage(${JSON.stringify(shareSourceID)},${JSON.stringify(shareNative.info.id)},${JSON.stringify(shareTargetID)},'Evidence','')`),/Restore/);
  await evaluate(openShareMenu); await evaluate('document.querySelector("#share-whole-message").click()');
  await waitUntil('document.querySelector("#share-dialog").open','share dialog without a destination');
  assert.equal(await evaluate('document.querySelector("#share-destination").options.length'),0);
  assert(await evaluate('document.querySelector("#send-share").disabled && !document.querySelector("#share-error").hidden'));
  await evaluate('document.querySelector("#cancel-share").click()');
  await evaluate(`window.desk.updateSession(${JSON.stringify(shareTargetID)},{archived:false})`);
  await evaluate(`window.desk.sendMessage(${JSON.stringify(shareTargetID)},'STOP_CHECK SHARE_BUSY')`);
  await waitUntil(`window.desk.sessionState(${JSON.stringify(shareTargetID)}).then(state=>state.status.type!=='idle')`,'destination working before sharing');
  const selectedShareText = await evaluate(`(() => {
    const entry=[...document.querySelectorAll('.message-entry')].find(node=>node.dataset.scrollId===${JSON.stringify(shareNative.info.id)});
    const node=document.createTreeWalker(entry.querySelector('.message-text'),NodeFilter.SHOW_TEXT).nextNode();
    const range=document.createRange();range.setStart(node,0);range.setEnd(node,Math.min(node.textContent.length,10));
    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    const result=selection.toString();entry.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:500,clientY:300}));return result;
  })()`);
  assert(selectedShareText.length>0);
  assert(!await evaluate('document.querySelector("#share-selected-text").disabled'));
  await evaluate('document.querySelector("#share-selected-text").click()');
  await waitUntil('document.querySelector("#share-dialog").open','share selection dialog');
  assert.equal(await evaluate('document.querySelector("#share-text").value'),selectedShareText);
  await evaluate(`document.querySelector('#share-destination').value=${JSON.stringify(shareTargetID)};document.querySelector('#share-instruction').value='SHARE_QUEUED_ALPHA';document.querySelector('#share-form').requestSubmit()`);
  await waitUntil('!document.querySelector("#share-dialog").open && document.querySelector("#shared-toast span").textContent.startsWith("Queued for")','sharing queues while destination is working');
  const sharedQueue = await evaluate(`window.desk.sessionState(${JSON.stringify(shareTargetID)})`);
  assert(sharedQueue.messages.some(message=>message.info.queued && message.parts.some(part=>part.text?.includes('SHARE_QUEUED_ALPHA'))));
  await evaluate(`window.desk.abort(${JSON.stringify(shareTargetID)})`);
  await waitUntil(`window.desk.sessionState(${JSON.stringify(shareTargetID)}).then(state=>state.status.type==='idle' && !state.messages.some(message=>message.info.queued) && state.messages.some(message=>message.parts.some(part=>part.text?.includes('SHARE_QUEUED_ALPHA'))))`,'queued shared message resumes after stop');
  await evaluate(`selectSession(${JSON.stringify(shareTargetID)})`);
  await shutdown();await boot();await evaluate('refresh()');
  await evaluate(`selectSession(${JSON.stringify(shareTargetID)})`);
  assert(await evaluate(`!!document.querySelector('#messages a[title="Open the original message in Agent Desk"]')`),'source links survive restarting the app');
  assert(await evaluate('document.querySelector("#messages").textContent.includes("SHARE_QUEUED_ALPHA")'));
  const beforeFork = await evaluate('window.desk.workspace()');
  const sourceSession = beforeFork.sessions[0];
  const sourceBeforeFork = await evaluate(`window.desk.sessionState(${JSON.stringify(sourceSession.id)})`);
  assert.equal(await evaluate('document.querySelectorAll("#sessions .session-delete").length'), 0);
  assert.equal(await evaluate('document.querySelectorAll("#sessions .session-menu-toggle").length'), beforeFork.sessions.filter(session => !session.archived).length);
  await evaluate(`document.querySelector('.session-row[data-session-id="${sourceSession.id}"] .session-menu-toggle').click()`);
  await waitUntil('document.querySelector("#session-context-menu").matches(":popover-open")', 'session menu opened from three dots');
  assert(await evaluate('document.querySelector("#session-context-fork svg") !== null'));
  assert(await evaluate('document.querySelector("#session-context-delete").textContent.includes("Delete")'));
  await screenshot('session-options-menu');
  await command('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowDown',code:'ArrowDown'});
  assert.equal(await evaluate('document.activeElement.id'), 'session-context-delete');
  await command('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape'});
  assert(!await evaluate('document.querySelector("#session-context-menu").matches(":popover-open")'));
  assert(await evaluate('document.activeElement.classList.contains("session-menu-toggle")'));
  await evaluate(`document.querySelector('.session-row[data-session-id="${sourceSession.id}"] .session-menu-toggle').click(); document.querySelector('#session-context-delete').click()`);
  assert(await evaluate(`document.querySelector('#delete-title').textContent.includes(${JSON.stringify(sourceSession.title)})`));
  await evaluate('document.querySelector("#cancel-delete").click()');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, beforeFork.sessions.length, 'cancel leaves all sessions intact');
  await evaluate(`document.querySelector('.session-row[data-session-id="${sourceSession.id}"] .session-menu-toggle').click(); document.querySelector('#session-context-fork').click()`);
  assert(await evaluate('document.querySelector("#fork-dialog").open'));
  assert.equal(await evaluate('document.querySelector("#fork-name").value'), `${sourceSession.title} (fork)`);
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, beforeFork.sessions.length, 'opening the name prompt does not create a fork');
  await screenshot('fork-name-dialog');
  await evaluate('document.querySelector("#cancel-fork").click()');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, beforeFork.sessions.length, 'cancel creates nothing');
  await assert.rejects(evaluate(`window.desk.harnessAction(${JSON.stringify(sourceSession.id)}, 'fork', ${JSON.stringify('a'.repeat(121))})`), /120 characters/);
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, beforeFork.sessions.length, 'invalid names create nothing');
  await evaluate('document.querySelector("#fork-session").click()');
  assert.equal(await evaluate('document.querySelector("#fork-name").value'), `${sourceSession.title} (fork)`);
  await evaluate('document.querySelector("#fork-name").value = ""; document.querySelector("#fork-form").requestSubmit()');
  assert(await evaluate('document.querySelector("#fork-dialog").open'));
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, beforeFork.sessions.length);
  const chosenForkTitle = 'Alternate investigation branch';
  await evaluate(`document.querySelector('#fork-name').value = ${JSON.stringify(chosenForkTitle)}; document.querySelector('#fork-form').requestSubmit()`);
  await waitUntil(`!document.querySelector('#fork-dialog').open && document.querySelector('#title').textContent === ${JSON.stringify(chosenForkTitle)} && !sending && !harnessLoading`, 'named fork opened');
  const afterFork = await evaluate('window.desk.workspace()');
  const forkSession = afterFork.sessions[0];
  assert.equal(forkSession.title, chosenForkTitle);
  assert.equal(afterFork.sessions.length, beforeFork.sessions.length + 1);
  assert.notEqual(forkSession.nativeID, sourceSession.nativeID);
  assert.deepEqual(forkSession.profile, sourceSession.profile);
  assert.deepEqual(forkSession.controls, sourceSession.controls);
  assert.deepEqual(forkSession.extraContext, sourceSession.extraContext);
  assert.equal(forkSession.directory, sourceSession.directory, 'repositories remain shared');
  const transcript = state => state.messages.map(message => [message.info.role, message.parts.filter(part => part.type === 'text').map(part => part.text)]);
  const forkInitial = await evaluate(`window.desk.sessionState(${JSON.stringify(forkSession.id)})`);
  assert.deepEqual(transcript(forkInitial), transcript(sourceBeforeFork), 'fork begins with the same conversation');
  await evaluate('document.querySelector("#prompt").value = "FORK_ONLY_CONTEXT_OMEGA"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('!busy && !sending && document.querySelector("#messages").textContent.includes("FORK_ONLY_CONTEXT_OMEGA")', 'fork accepts its own new messages');
  const originalAfterForkMessage = await evaluate(`window.desk.sessionState(${JSON.stringify(sourceSession.id)})`);
  assert.deepEqual(transcript(originalAfterForkMessage), transcript(sourceBeforeFork), 'new fork messages do not modify the source history');
  await evaluate(`selectSession(${JSON.stringify(sourceSession.id)})`);
  await evaluate('document.querySelector("#prompt").value = "ORIGINAL_ONLY_CONTEXT_SIGMA"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('!busy && !sending && document.querySelector("#messages").textContent.includes("ORIGINAL_ONLY_CONTEXT_SIGMA")', 'original continues independently');
  assert(!JSON.stringify(await evaluate(`window.desk.sessionState(${JSON.stringify(forkSession.id)})`)).includes('ORIGINAL_ONLY_CONTEXT_SIGMA'));
  await evaluate(`selectSession(${JSON.stringify(forkSession.id)})`);
  await evaluate('document.querySelector("#search").value = "agent-context"; document.querySelector("#search").dispatchEvent(new Event("input"))');
  const visibleContext = await displayedIDs('sessions');
  assert.equal(visibleContext.length,2);
  const allBeforeFilteredMove = await evaluate("orderedSidebarItems('sessions').map(item=>item.id)");
  const hiddenContext = allBeforeFilteredMove.filter(id=>!visibleContext.includes(id));
  await evaluate(`moveSidebarItem('sessions',${JSON.stringify(visibleContext[1])},${JSON.stringify(visibleContext[0])},false)`);
  assert.deepEqual(await displayedIDs('sessions'),[visibleContext[1],visibleContext[0]]);
  const allAfterFilteredMove = await evaluate("orderedSidebarItems('sessions').map(item=>item.id)");
  assert.deepEqual(allAfterFilteredMove.filter(id=>hiddenContext.includes(id)),hiddenContext);
  assert.equal(allAfterFilteredMove.length,allBeforeFilteredMove.length);
  await evaluate('document.querySelector("#search").value = ""; document.querySelector("#search").dispatchEvent(new Event("input"))');
  const finalSidebarOrder = (await evaluate('window.desk.workspace()')).settings.sidebar;
  const beforeCompact = inferenceRequests.length;
  const beforeCompactCount = (await evaluate(`window.desk.sessionState(${JSON.stringify(forkSession.id)})`)).messages.length;
  await evaluate('document.querySelector("#compact-session").click()');
  await waitUntil(`window.desk.sessionState(${JSON.stringify(forkSession.id)}).then(state => state.messages.length > ${beforeCompactCount} && state.status.type === 'idle' && !['working','waiting'].includes(state.activity))`, 'native compaction settled');
  await evaluate('poll(selectedSession, selectionVersion)');
  await waitUntil('!busy && !sending', 'context compaction');
  assert(inferenceRequests.length > beforeCompact);
  assert(!await evaluate('!document.querySelector("#notice").hidden'));
  await evaluate(`workspace.configSources.push({path:${JSON.stringify(customConfig)},label:'EnMaaS test configuration'}); document.querySelector("#global-config").click(); document.querySelector("#configuration-source").value = ${JSON.stringify(customConfig)}; document.querySelector("#apply-configuration").click()`);
  await waitUntil(`!document.querySelector("#configuration-dialog").open && !harnessLoading && harness.configuration.file === ${JSON.stringify(customConfig)}`, 'global custom configuration');
  assert.equal(await evaluate('document.querySelector("#session-model").value'), 'enmaas/rits/zai-org/glm-5-3');
  assert(await evaluate('document.querySelector("#session-model").selectedOptions[0].textContent.includes("EnMaaS")'));
  await evaluate('document.querySelector("#prompt").value = "Check the configured provider"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('document.querySelector("#messages").textContent.includes("GLM 5.3 · EnMaaS")', 'actual EnMaaS reply label');
  assert(inferenceRequests.some(request => request.model === 'rits/zai-org/glm-5-3'));
  await waitUntil('!busy && !sending && document.querySelector("#status").textContent === "Ready" && !document.querySelector("#send").disabled', 'idle custom provider');
  const override = await evaluate(`window.desk.saveProfile(${JSON.stringify({name:'Agent config override',instructions:'Explain the code.',repositories:[],mcp:'{}',configFile:agentConfigFile})})`);
  await evaluate(`selectedProfile = ${JSON.stringify(override.id)}; refresh()`);
  await evaluate('createSession()');
  assert.equal(await evaluate('harness.configuration.source'), 'Agent override');
  assert.equal(await evaluate('harness.selection.model'), 'custom/vendor/model');
  await evaluate(`workspace.configSources.push({path:${JSON.stringify(customConfig)},label:'EnMaaS test configuration'}); document.querySelector("#session-config").click(); document.querySelector("#configuration-source").value = ${JSON.stringify(customConfig)}; document.querySelector("#apply-configuration").click()`);
  await waitUntil('!document.querySelector("#configuration-dialog").open && !harnessLoading && harness.configuration.source === "Session override"', 'session custom override');
  assert.equal(await evaluate('harness.selection.model'), 'enmaas/rits/zai-org/glm-5-3');
  await evaluate('document.querySelector("#session-config").click(); document.querySelector("#configuration-source").value = "__inherit__"; document.querySelector("#apply-configuration").click()');
  await waitUntil('!document.querySelector("#configuration-dialog").open && !harnessLoading && harness.configuration.source === "Agent override"', 'inherit agent configuration');
  assert.equal(await evaluate('harness.selection.model'), 'custom/vendor/model');
  const savedSettings = await evaluate('window.desk.workspace()');
  assert.equal(savedSettings.settings.configFile, customConfig);
  assert(!JSON.stringify(savedSettings).includes('private-test-key'));
  await screenshot('custom-configurations');
  await shutdown();
  await boot();
  const restoredSettings = await evaluate('window.desk.workspace()');
  assert.deepEqual(restoredSettings.settings.sidebar, finalSidebarOrder);
  assert.equal(restoredSettings.settings.configFile, customConfig);
  assert.equal(restoredSettings.sessions[0].profile.configFile, agentConfigFile);
  await evaluate('refresh()');
  await evaluate(`selectSession(${JSON.stringify(restoredSettings.sessions[0].id)})`);
  assert.equal(await evaluate('harness.configuration.source'), 'Agent override');
  assert.equal(await evaluate('harness.selection.model'), 'custom/vendor/model');
  const originalSelected = await evaluate('selectedSession');
  await evaluate('document.querySelector("#new-session").click()');
  await evaluate(`document.querySelector("#session-agent").value = ${JSON.stringify(created.profiles[0].id)}; document.querySelector("#new-session-name").value = "Automatic background session"; document.querySelector("#new-session-auto-approve").checked = true; document.querySelector("#session-form").requestSubmit()`);
  await waitUntil('document.querySelector("#title").textContent === "Automatic background session" && !document.querySelector("#send").disabled', 'auto approval session created');
  const automatic = (await evaluate('window.desk.workspace()')).sessions.find(session => session.title === 'Automatic background session');
  assert.equal(automatic.autoApprove, true);
  assert(await evaluate('document.querySelector("#session-auto-approve").checked'));
  await evaluate(`selectSession(${JSON.stringify(originalSelected)})`);
  await evaluate(`window.desk.sendMessage(${JSON.stringify(automatic.id)}, "Create marker.txt BACKGROUND_DELAY")`);
  await waitUntil(`document.querySelector('.session-row[data-session-id="${automatic.id}"] .session-state').dataset.state === 'working'`, 'background spinner');
  await screenshot('background-working');
  assert.equal(await evaluate('selectedSession'), originalSelected);
  await waitUntil(`document.querySelector('.session-row[data-session-id="${automatic.id}"] .session-state').dataset.state === 'done'`, 'automatic tool approval completed in background');
  assert.equal(await readFile(marker, 'utf8'), 'persisted');
  const unreadDot = `document.querySelector('.session-row[data-session-id="${automatic.id}"] .session-unread')`;
  await waitUntil(`!${unreadDot}.hidden`, 'unread dot beside background completion');
  await evaluate(`window.desk.sessionState(${JSON.stringify(automatic.id)})`);
  assert.equal((await evaluate('window.desk.workspace()')).sessions.find(s => s.id === automatic.id).unread, true);
  await screenshot('unread-background-completion');
  await shutdown();
  await boot();
  await evaluate('refresh()');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.find(s => s.id === automatic.id).unread, true);
  assert.equal(await evaluate(`${unreadDot}.hidden`), false);
  await evaluate(`selectSession(${JSON.stringify(automatic.id)})`);
  await focusTestWindow();
  await waitUntil(`!workspace.sessions.find(s => s.id === ${JSON.stringify(automatic.id)}).unread`, 'opening a completed conversation clears unread');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.find(s => s.id === automatic.id).unread, false);
  const readFork = await evaluate(`window.desk.harnessAction(${JSON.stringify(automatic.id)}, 'fork', 'Read completion fork')`);
  assert.equal((await evaluate('window.desk.workspace()')).sessions.find(s => s.id === readFork.sessionID).unread, false);
  await evaluate('refresh()');
  await evaluate(`selectSession(${JSON.stringify(originalSelected)})`);

  const manual = await evaluate(`window.desk.createSession(${JSON.stringify(created.profiles[0].id)}, [], 'Enable auto approval while waiting')`);
  await evaluate('refresh()');
  await evaluate(`window.desk.sendMessage(${JSON.stringify(manual.id)}, 'MANUAL_AUTO_TOGGLE')`);
  await waitUntil(`document.querySelector('.session-row[data-session-id="${manual.id}"] .session-state').dataset.state === 'waiting'`, 'background user intervention warning');
  await evaluate(`selectSession(${JSON.stringify(manual.id)})`);
  assert(await evaluate('document.querySelector("#requests").textContent.includes("Approval required")'));
  await evaluate('document.querySelector("#session-auto-approve").checked = true; document.querySelector("#session-auto-approve").dispatchEvent(new Event("change"))');
  await waitUntil(`document.querySelector('.session-row[data-session-id="${manual.id}"] .session-state').dataset.state === 'done' && !document.querySelector('#session-auto-approve').disabled`, 'enabling auto approvals resolves pending request');
  assert(!await evaluate('document.querySelector("#requests").textContent.includes("Approval required")'));
  await focusTestWindow();
  await waitUntil(`!workspace.sessions.find(s => s.id === ${JSON.stringify(manual.id)}).unread`, 'completion in the visible session is already read');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.find(s => s.id === manual.id).unread, false);
  const savedModes = JSON.parse(await readFile(path.join(initial.dataDirectory, 'workspace.json'), 'utf8'));
  assert.equal(savedModes.sessions.find(session => session.id === manual.id).autoApprove, true);
  await waitUntil('!document.querySelector("#session-mode").disabled', 'idle after automatic shell');
  await evaluate('document.querySelector("#session-mode").value = "plan"; document.querySelector("#session-mode").dispatchEvent(new Event("change"))');
  await waitUntil('harness.selection.agent === "plan" && !harnessLoading', 'Plan with auto approvals');
  const beforeAutoPlan = inferenceRequests.length;
  await evaluate('document.querySelector("#prompt").value = "PLAN_CHECK automatic session"; document.querySelector("#composer").requestSubmit()');
  await waitUntil('document.querySelector("#messages").textContent.includes("PLAN_RESPONSE")', 'automatic session respects Plan');
  const autoPlan = inferenceRequests.slice(beforeAutoPlan).find(body => JSON.stringify(body.messages).includes('PLAN_CHECK'));
  assert(!autoPlan.tools.some(tool => ['write', 'edit', 'task'].includes(tool.function.name)));
  await evaluate('document.querySelector("#session-auto-approve").checked = false; document.querySelector("#session-auto-approve").dispatchEvent(new Event("change"))');
  await waitUntil('!document.querySelector("#session-auto-approve").disabled', 'automatic mode disabled');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.find(session => session.id === manual.id).autoApprove, false);

  const failed = await evaluate(`window.desk.createSession(${JSON.stringify(created.profiles[0].id)}, [], 'Background error session')`);
  await evaluate('refresh()');
  await evaluate(`selectSession(${JSON.stringify(originalSelected)})`);
  await evaluate(`window.desk.sendMessage(${JSON.stringify(failed.id)}, 'SIMULATED_MODEL_ERROR')`);
  await waitUntil(`document.querySelector('.session-row[data-session-id="${failed.id}"] .session-state').dataset.state === 'error'`, 'background provider error');
  await screenshot('session-status-markers');
  assert.equal(await evaluate('selectedSession'), originalSelected);
  await checkDiscussionRooms(originalSelected,automatic);
  const longAgent = await evaluate('window.desk.saveProfile({ name: "Agent with a very long name that must fit inside the sidebar without scrolling", instructions: "Read only.", mcp: "{}" })');
  await evaluate('refresh()');
  assert.equal(await evaluate('document.querySelectorAll("#agents .icon").length'), 0);
  assert(await evaluate('document.querySelector("#agents").scrollWidth <= document.querySelector("#agents").clientWidth'));
  await openAgentContext(longAgent.id);
  await screenshot('agent-context-menu');
  assert.equal(await evaluate('document.activeElement.id'), 'agent-context-edit');
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown' });
  assert.equal(await evaluate('document.activeElement.id'), 'agent-context-delete');
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  assert.equal(await evaluate('document.querySelector("#agent-context-menu").matches(":popover-open")'), false);
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F10', code: 'F10', modifiers: 8 });
  assert(await evaluate('document.querySelector("#agent-context-menu").matches(":popover-open")'));
  await evaluate('document.querySelector("#agent-context-edit").click()');
  assert.equal(await evaluate('document.querySelector("#agent-name").value'), longAgent.name);
  await evaluate('document.querySelector("#close-agent").click()');
  const deletionState = await evaluate('window.desk.workspace()');
  const originalAgent = deletionState.profiles.find(profile => profile.id === created.profiles[0].id);
  await openAgentContext(originalAgent.id);
  await evaluate('document.querySelector("#agent-context-delete").click()');
  assert(await evaluate('document.querySelector("#delete-dialog").open'));
  await evaluate('document.querySelector("#cancel-delete").click()');
  assert.equal((await evaluate('window.desk.workspace()')).profiles.length, deletionState.profiles.length);
  await evaluate(`openAgent(${JSON.stringify(originalAgent)}); document.querySelector("#delete-agent").click()`);
  await screenshot('delete-agent-confirmation');
  await evaluate('document.querySelector("#confirm-delete").click()');
  await waitUntil('!document.querySelector("#delete-dialog").open', 'agent deleted');
  const withoutAgent = await evaluate('window.desk.workspace()');
  assert(!withoutAgent.profiles.some(profile => profile.id === originalAgent.id));
  assert(withoutAgent.sessions.some(session => session.profile.id === originalAgent.id));
  assert.equal(await readFile(markdown, 'utf8'), instructions);
  await assert.rejects(readFile(path.join(initial.dataDirectory, 'agents', `${originalAgent.id}.md`)), { code: 'ENOENT' });
  for (const profile of withoutAgent.profiles) {
    await openAgentContext(profile.id);
    await evaluate('document.querySelector("#agent-context-delete").click(); document.querySelector("#confirm-delete").click()');
    await waitUntil('!document.querySelector("#delete-dialog").open', 'sidebar agent deleted');
  }
  const emptyAgents = await evaluate('window.desk.workspace()');
  assert.equal(emptyAgents.profiles.length, 0);
  assert.equal(emptyAgents.sessions.length, withoutAgent.sessions.length);
  assert.equal(await evaluate('document.querySelectorAll("#agents .agent-row").length'), 0);
  assert.equal(await evaluate('selectedProfile'), null);
  await screenshot('empty-agent-list');
  await evaluate('document.querySelector("#new-session").click()');
  assert(await evaluate('document.querySelector("#start-session").disabled'));
  await evaluate('document.querySelector("#session-dialog").close()');
  const selectedLeafID = await evaluate('selectedSession');
  const leaf = withoutAgent.sessions.find(session => session.id === selectedLeafID);
  await evaluate('document.querySelector("#delete-session").click(); document.querySelector("#cancel-delete").click()');
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, withoutAgent.sessions.length);
  await evaluate('document.querySelector("#delete-session").click(); document.querySelector("#confirm-delete").click()');
  await waitUntil('!document.querySelector("#delete-dialog").open', 'selected leaf deleted');
  assert(!(await evaluate('window.desk.workspace()')).sessions.some(session => session.id === leaf.id));
  const audit = new Runtime({ profile: leaf.profile, cwd: leaf.directory });
  try { await assert.rejects(audit.request(`/session/${leaf.nativeID}`), error => error.status === 404); }
  finally { await audit.stop(); }
  const parent = beforeFork.sessions[0];
  const forked = afterFork.sessions[0];
  await evaluate(`selectSession(${JSON.stringify(parent.id)})`);
  await evaluate('document.querySelector("#delete-session").click(); document.querySelector("#confirm-delete").click()');
  await waitUntil('!document.querySelector("#delete-dialog").open', 'parent deleted');
  const afterParentDelete = await evaluate('window.desk.workspace()');
  assert(!afterParentDelete.sessions.some(session => session.id === parent.id));
  assert(afterParentDelete.sessions.some(session => session.id === forked.id));
  const forkAudit = new Runtime({ profile: forked.profile, cwd: forked.directory });
  try { assert.equal((await forkAudit.request(`/session/${forked.nativeID}`)).id, forked.nativeID); }
  finally { await forkAudit.stop(); }
  await evaluate(`openDelete('session', ${JSON.stringify(forked.id)}); document.querySelector("#confirm-delete").click()`);
  await waitUntil('!document.querySelector("#delete-dialog").open', 'independent fork deleted');
  for (const remaining of (await evaluate('window.desk.workspace()')).sessions) {
    await evaluate(`openDelete('session', ${JSON.stringify(remaining.id)}); document.querySelector("#confirm-delete").click()`);
    await waitUntil('!document.querySelector("#delete-dialog").open', 'remaining session deleted');
  }
  assert.equal((await evaluate('window.desk.workspace()')).sessions.length, 0);
  assert(await evaluate('!document.querySelector("#welcome").hidden'));
  assert.equal(await readFile(path.join(contextFolder, 'notes.txt'), 'utf8'), 'CONTEXT_NOTE_AVAILABLE');
  assert.equal(await readFile(marker, 'utf8'), 'persisted');
  await shutdown();
  await boot();
  const afterDeletionRestart = await evaluate('window.desk.workspace()');
  assert.equal(afterDeletionRestart.sessions.length, 0);
  assert.equal(afterDeletionRestart.profiles.length, 0);
  await evaluate('refresh()');
  assert.equal(await evaluate('document.querySelectorAll("#agents .agent-row").length'), 0);
  assert(!afterDeletionRestart.profiles.some(profile => profile.id === originalAgent.id));
  assert.deepEqual(errors, []);
  console.log(`PASS: Auto approvals, pending approval toggling, Plan denies, background status markers and persisted unread completions, named sessions and abrupt-close recovery passed; agent/session deletion, context attachments and existing harness flows also passed. Local test provider; no paid inference.\nScreenshots: ${directory}`);
  }
} catch (error) {
  try {
    if (child?.exitCode !== null || child?.signalCode) throw error;
    console.log('Desktop failure:', await evaluate('JSON.stringify({dialogs:[...document.querySelectorAll("dialog")].map(d=>({id:d.id,open:d.open})),roomError:document.querySelector("#room-create-error").textContent,roomSyncError:document.querySelector("#room-sync-error").textContent,room:typeof activeRoom!=="undefined"?activeRoom:null,sessionError:document.querySelector("#session-error").textContent,formError:document.querySelector("#form-error").textContent,notice:document.querySelector("#notice").textContent,title:document.querySelector("#title").textContent,sending,harnessLoading})'));
    await screenshot('failure');
    console.log(`Failure screenshot: ${directory}/failure.png`);
  } catch {}
  throw error;
} finally { await shutdown(); await new Promise(resolve => provider.close(resolve)); }
