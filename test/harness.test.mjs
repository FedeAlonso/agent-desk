import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseModel, summarizeHarness, validateSelection } from '../harness.mjs';
import { agentConfig, effectiveConfiguration } from '../core.mjs';

const providers = { providers: [{ id: 'local', name: 'Local', options: { apiKey: 'secret' }, models: {
  first: { id: 'first', name: 'First', variants: { focused: { hiddenOption: 'secret' } } },
  second: { id: 'second', name: 'Second' },
} }], default: { local: 'first' } };
const agents = [{ name: 'desk', mode: 'primary' }, { name: 'plan', mode: 'primary' },
  { name: 'worker', mode: 'subagent' }, { name: 'hidden', mode: 'primary', hidden: true }];
const session = { profile: { name: 'Analyst', model: 'local/first', instructions: 'Inspect', repositories: [], mcp: {} } };

test('configured models and modes are returned without provider credentials or command templates', () => {
  const options = summarizeHarness(providers, {}, agents, [{ name: 'check', template: 'secret', hints: [] }], session);
  assert.equal(options.selection.model, 'local/first');
  assert.deepEqual(options.modes.map(mode => mode.name), ['desk', 'plan']);
  assert.deepEqual(options.models[0].variants, ['focused']);
  assert(!JSON.stringify(options).includes('secret'));
});

test('persisted choices override defaults and invalid modes, models and variants are rejected', () => {
  const selected = { ...session, controls: { agent: 'plan', model: 'local/second', variant: '' } };
  const options = summarizeHarness(providers, {}, agents, [], selected);
  assert.deepEqual(options.selection, selected.controls);
  assert.deepEqual(validateSelection(selected.controls, options), selected.controls);
  assert.throws(() => validateSelection({ agent: 'worker', model: 'local/first' }, options), /mode/);
  assert.throws(() => validateSelection({ agent: 'desk', model: 'unknown/first' }, options), /configured/);
  assert.throws(() => validateSelection({ agent: 'desk', model: 'local/second', variant: 'focused' }, options), /variant/);
  assert.deepEqual(parseModel('router/vendor/model'), { providerID: 'router', modelID: 'vendor/model' });
});

test('planning uses native Plan with edits and delegated tasks denied', () => {
  const config = agentConfig(session.profile);
  assert.equal(config.agent.plan.permission.edit, 'deny');
  assert.equal(config.agent.plan.permission.task, 'deny');
  assert.equal(config.agent.plan.prompt, undefined);
  assert.equal(config.agent.build.permission['*'], 'ask');
});


test('configuration precedence is session, agent, global, then system', () => {
  const settings = { configFile: '/global.jsonc' };
  assert.deepEqual(effectiveConfiguration({ profile: {} }, settings), { file: '/global.jsonc', source: 'Global default' });
  assert.deepEqual(effectiveConfiguration({ profile: { configFile: '/agent.json' } }, settings), { file: '/agent.json', source: 'Agent override' });
  assert.deepEqual(effectiveConfiguration({ configFile: '/session.json', profile: { configFile: '/agent.json' } }, settings), { file: '/session.json', source: 'Session override' });
  assert.deepEqual(effectiveConfiguration({ configFile: null, profile: { configFile: '/agent.json' } }, settings), { file: null, source: 'Session override' });
  assert.deepEqual(effectiveConfiguration({ profile: {} }), { file: null, source: 'System default' });
});

test('configuration changes reset stale model defaults but keep provider model IDs containing slashes', () => {
  const configured = { providers: [{ id: 'enmaas', name: 'EnMaaS', models: {
    glm: { id: 'rits/zai-org/glm-5-3', name: 'GLM 5.3' } } }], default: { enmaas: 'rits/zai-org/glm-5-3' } };
  const options = summarizeHarness(configured, { model: 'enmaas/rits/zai-org/glm-5-3' }, agents, [], { ...session, resetModel: true }, { model: { providerID: 'old', id: 'old-model' } });
  assert.equal(options.selection.model, 'enmaas/rits/zai-org/glm-5-3');
  assert.equal(options.models[0].provider, 'EnMaaS');
  assert.equal(options.models[0].name, 'GLM 5.3');
  assert.deepEqual(parseModel(options.selection.model), { providerID: 'enmaas', modelID: 'rits/zai-org/glm-5-3' });
});
