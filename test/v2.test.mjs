import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMessages, normalizePermissions, normalizeForm, nativeConfig, nativeMcp, requestV2 } from '../v2.mjs';
import { agentConfig } from '../core.mjs';

test('V2 configuration preserves profile instructions, sensitive reads, external paths and Plan restrictions', () => {
  const config = nativeConfig(agentConfig({ name: 'Analyst', instructions: '# Investigate', repositories: ['/repo'], mcp: {} }));
  assert.match(config.agents.desk.system, /# Investigate/);
  assert(!Object.hasOwn(config, 'agent'));
  const rules = config.agents.plan.permissions;
  for (const action of ['edit', 'subagent']) assert.equal(rules.findLast(rule => rule.action === action).effect, 'deny');
  assert(rules.some(rule => rule.action === 'external_directory' && rule.resource === '*' && rule.effect === 'ask'));
  assert(rules.some(rule => rule.action === 'external_directory' && rule.resource === '/repo/*' && rule.effect === 'allow'));
  assert(rules.some(rule => rule.action === 'read' && rule.resource === '*.env' && rule.effect === 'ask'));
  assert.deepEqual(nativeMcp({ type: 'local', command: ['example'], enabled: false, timeout: 5000 }), {
    type: 'local', command: ['example'], disabled: true, timeout: { catalog: 5000, execution: 5000 },
  });
});

test('V2 messages retain model attribution, tool errors, compaction summaries and failed turns', () => {
  const messages = normalizeMessages([
    { id: 'u', type: 'user', text: 'Investigate' },
    { id: 'a', type: 'assistant', agent: 'desk', model: { providerID: 'enmaas', id: 'vendor/model' }, content: [
      { type: 'text', text: 'Working' }, { type: 'tool', name: 'shell', state: { status: 'error', input: { command: 'example' }, error: { message: 'Failed' } } },
    ] },
    { id: 'c', type: 'compaction', summary: 'Condensed history' },
    { id: 'i', type: 'idle', outcome: 'failed', error: { message: 'Unauthorized' } },
    { id: 'switch', type: 'model-switched' },
  ]);
  assert.equal(messages.length, 4);
  assert.equal(messages[1].info.modelID, 'vendor/model');
  assert.equal(messages[1].parts[1].state.error, 'Failed');
  assert.equal(messages[2].parts[0].text, 'Condensed history');
  assert.equal(messages[3].info.error.data.message, 'Unauthorized');
});

test('V2 permission and form identifiers preserve suggested approval scopes and answer keys', () => {
  const [request] = normalizePermissions([{ id: 'per', sessionID: 'ses', action: 'shell', resources: ['git status'], save: ['git status *'] }]);
  assert.equal(request.durable, true);
  assert.deepEqual(request.always, ['git status *']);
  const form = normalizeForm({ id: 'form', sessionID: 'ses', title: 'Choose', fields: [
    { key: 'choice', type: 'multiselect', options: [{ value: 'a', label: 'Option A' }] },
  ] });
  assert.equal(form.questions[0].key, 'choice');
  assert.equal(form.questions[0].options[0].label, 'a');
});

test('V2 permission replies use the owning session and decision field', async () => {
  const calls = [];
  const engine = { profile: { mcp: {} }, async http(route, options) {
    calls.push([route, options]);
    return route === '/api/permission/request' ? { data: [{ id: 'per_1', sessionID: 'ses_1' }] } : null;
  } };
  await requestV2(engine, '/permission/per_1/reply', { method: 'POST', body: { reply: 'always' } });
  assert.deepEqual(calls.at(-1), ['/api/session/ses_1/permission/per_1/reply', { method: 'POST', body: { decision: 'always' } }]);
});

test('V2 message pagination loads every page and retains queued user messages', async () => {
  const engine = { profile: { mcp: {} }, async http(route) {
    if (route.endsWith('/inbox')) return { data: [{ id: 'queued', type: 'user', payload: { text: 'Queued' } }] };
    if (route.includes('cursor=next')) return { data: [{ id: 'second', type: 'user', text: 'Second' }], cursor: {} };
    return { data: [{ id: 'first', type: 'user', text: 'First' }], cursor: { next: 'next' } };
  } };
  const messages = await requestV2(engine, '/session/ses/message');
  assert.deepEqual(messages.map(message => message.info.id), ['first', 'second', 'queued']);
  assert.equal(messages[2].info.queued, true);
  assert.equal(messages[0].info.queued, undefined);
});


test('V2 MCP status initializes the registry before querying servers', async () => {
  let initialized = false;
  const engine = { profile: { mcp: {} }, async http(route) {
    if (route === '/api/model') { initialized = true; return { data: [] }; }
    if (route === '/api/mcp') return { data: initialized ? [{ name: 'slack', status: { status: 'connected' } }] : [] };
    throw new Error(`Unexpected route: ${route}`);
  } };
  assert.deepEqual(await requestV2(engine, '/mcp'), { slack: { status: 'connected' } });
});


test('V2 retains tool and reasoning timestamps and native shell commands', () => {
  const toolTime = { created: 1000, ran: 2000, completed: 4500 };
  const thoughtTime = { created: 5000, completed: 13400 };
  const [assistant, shell] = normalizeMessages([
    { id: 'a', type: 'assistant', content: [
      { id: 'r', type: 'reasoning', text: 'Check the failure evidence.', time: thoughtTime },
      { id: 't', type: 'tool', name: 'shell', time: toolTime, state: { status: 'completed', input: { command: 'git status' }, content: [{ text: 'Clean' }] } },
    ] },
    { id: 's', type: 'shell', callID: 'call', command: 'pwd', output: '/repo', time: { created: 2000, completed: 3200 } },
  ]);
  assert.deepEqual(assistant.parts[0].time, thoughtTime);
  assert.equal(assistant.parts[0].type, 'reasoning');
  assert.deepEqual(assistant.parts[1].time, toolTime);
  assert.equal(assistant.parts[1].id, 't');
  assert.equal(assistant.parts[1].state.output, 'Clean');
  assert.equal(shell.parts[0].state.input.command, 'pwd');
  assert.equal(shell.parts[0].state.output, '/repo');
  assert.equal(shell.parts[0].state.status, 'completed');
  assert.deepEqual(shell.parts[0].time, { created: 2000, completed: 3200 });
});




test('V2 follow-ups use durable steering without changing the running configuration', async () => {
  const calls = [];
  const engine = { mcpSetup: Promise.resolve(), async http(route, options) { calls.push([route, options]); return { data: { id: 'queued' } }; } };
  await requestV2(engine, '/session/ses/prompt_async', { method: 'POST', body: {
    followUp: true, delivery: 'steer', agent: 'desk', model: { providerID: 'custom', modelID: 'model' }, parts: [{ type: 'text', text: 'Follow up' }],
  } });
  assert.deepEqual(calls, [['/api/session/ses/prompt', { method: 'POST', body: { text: 'Follow up', delivery: 'steer' } }]]);
  await requestV2(engine, '/session/ses/abort', { method: 'POST', body: { resume: true } });
  assert.deepEqual(calls.at(-1), ['/api/session/ses/interrupt?resume=true', { method: 'POST' }]);
  await requestV2(engine, '/session/ses/abort', { method: 'POST' });
  assert.deepEqual(calls.at(-1), ['/api/session/ses/interrupt', { method: 'POST' }]);
});
