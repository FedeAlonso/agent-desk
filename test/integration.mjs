// Run explicitly: node test/integration.mjs. Uses isolated OpenCode data and no model inference.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Runtime, Store } from '../core.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-desk-integration-'));
for (const [key, folder] of Object.entries({ XDG_DATA_HOME: 'data', XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state' })) {
  process.env[key] = path.join(directory, folder);
}
const repo = path.join(directory, 'repo');
await mkdir(repo);
const store = new Store(path.join(directory, 'desk'));
await store.load();
const profile = await store.saveProfile({ name: 'Persistence check', instructions: 'Do not run tools.', repositories: [repo], mcp: '{}' });
let runtime = new Runtime({ profile });
try {
  const health = await runtime.request('/global/health');
  assert.match(health.version, /^[12]\./);
  const agents = await runtime.request('/agent');
  assert(agents.some(agent => agent.name === 'desk'), 'Custom profile must load in OpenCode');
  const session = await runtime.request('/session', { method: 'POST', body: { title: 'Persistence integration check' } });
  const providers = await runtime.request('/config/providers');
  const provider = providers.providers.find(p => Object.keys(p.models).length);
  assert(provider, 'OpenCode needs at least one known model definition (no inference is requested)');
  const modelID = Object.keys(provider.models)[0];
  await runtime.request(`/session/${session.id}/message`, { method: 'POST', timeout: 30000, body: {
    noReply: true, agent: 'desk', model: { providerID: provider.id, modelID },
    parts: [{ type: 'text', text: 'Persistence marker: restart me.' }],
  } });
  store.data.sessions.push({ id: 'test-session', nativeID: session.id, profile, directory: repo });
  await store.save();
  const child = runtime.child;
  const stopped = new Promise(resolve => child.once('exit', resolve));
  await runtime.stop();
  await stopped;
  const reopened = new Store(store.directory);
  await reopened.load();
  const saved = reopened.session('test-session');
  runtime = new Runtime({ profile: saved.profile, cwd: saved.directory });
  const restored = await runtime.request(`/session/${saved.nativeID}`);
  assert.equal(restored.title, 'Persistence integration check');
  const messages = await runtime.request(`/session/${saved.nativeID}/message`);
  assert(messages.some(message => message.parts.some(part => part.text === 'Persistence marker: restart me.')));
  console.log(`PASS: OpenCode ${health.version}; custom agent and conversation recovered after server restart.\nIsolated data: ${directory}`);
} finally {
  await runtime.stop();
}
