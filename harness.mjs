export function parseModel(value) {
  if (!value || typeof value !== 'string') return null;
  const separator = value.indexOf('/');
  return separator > 0 && separator < value.length - 1
    ? { providerID: value.slice(0, separator), modelID: value.slice(separator + 1) } : null;
}

export function summarizeHarness(providers, config, agents, commands, session, native = {}) {
  const models = providers.providers.flatMap(provider => Object.values(provider.models).map(model => ({
    key: `${provider.id}/${model.id}`, providerID: provider.id, modelID: model.id,
    name: model.name || model.id, provider: provider.name || provider.id,
    variants: Object.keys(model.variants || {}), contextLimit: model.limit?.context || null,
  }))).sort((a, b) => a.key.localeCompare(b.key));
  const modes = agents.filter(agent => agent.mode !== 'subagent' && !agent.hidden).map(agent => ({
    name: agent.name, label: agent.name === 'desk' ? `Build · ${session.profile.name}`
      : agent.name === 'plan' ? 'Plan' : agent.name === 'build' ? 'Build · OpenCode' : agent.name,
    description: agent.description || '', model: agent.model || null,
  }));
  const mode = session.controls?.agent || native.agent || 'desk';
  const configuredAgent = modes.find(agent => agent.name === mode);
  const model = session.controls?.model || (!session.resetModel && native.model ? `${native.model.providerID}/${native.model.id}` : null)
    || (!session.resetModel ? session.profile.model : null) || (configuredAgent?.model ? `${configuredAgent.model.providerID}/${configuredAgent.model.modelID}` : null)
    || config.model || models.find(model => providers.default[model.providerID] === model.modelID)?.key || models[0]?.key || '';
  return { models, modes, commands: commands.map(command => ({ name: command.name,
    description: command.description || '', hints: command.hints || [], source: command.source || 'command' })),
    selection: { agent: mode, model, variant: session.controls?.variant ?? native.model?.variant ?? '' } };
}

export function validateSelection(selection, options) {
  if (!selection || !options.modes.some(mode => mode.name === selection.agent)) throw new Error('Choose an available mode.');
  const model = options.models.find(model => model.key === selection.model);
  if (!model) throw new Error('Choose a model from your configured OpenCode providers.');
  const variant = selection.variant || '';
  if (typeof variant !== 'string' || (variant && !model.variants.includes(variant))) throw new Error('Choose a variant supported by this model.');
  return { agent: selection.agent, model: model.key, variant };
}

export async function getHarnessOptions(engine, session) {
  const [providers, config, agents, commands, native] = await Promise.all([
    engine.request('/config/providers'), engine.request('/config'), engine.request('/agent'),
    engine.request('/command'), engine.request(`/session/${encodeURIComponent(session.nativeID)}`),
  ]);
  return summarizeHarness(providers, config, agents, commands, session, native);
}
