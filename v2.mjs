export function nativeMcp(value) {
  const { enabled, timeout, oauth, ...rest } = value;
  return { ...rest, ...(enabled === undefined ? {} : { disabled: !enabled }),
    ...(timeout === undefined ? {} : { timeout: typeof timeout === 'number' ? { catalog: timeout, execution: timeout } : timeout }),
    ...(oauth === undefined ? {} : { oauth: oauth === false ? false : Object.fromEntries(Object.entries(oauth).map(([key, value]) => [{ clientId: 'client_id', clientSecret: 'client_secret', callbackPort: 'callback_port', redirectUri: 'redirect_uri' }[key] || key, value])) }) };
}

async function applyMcpOverrides(engine) {
  const overrides = engine.profile.mcp?.servers || engine.profile.mcp || {};
  if (!Object.keys(overrides).length) return;
  const entries = await engine.http('/api/config');
  const inherited = Object.assign({}, ...entries.map(entry => entry.info?.mcp?.servers || {}));
  for (const [name, value] of Object.entries(overrides)) {
    const config = nativeMcp({ ...inherited[name], ...value });
    if (!config.type && config.disabled) continue;
    if (!config.type) throw new Error(`MCP ${name}: configure a server type and command or URL before enabling it.`);
    await engine.http(`/api/experimental/mcp/${encodeURIComponent(name)}`, { method: 'PUT', body: { config }, timeout: 30000 });
  }
}

export function nativeConfig(config) {
  const { agent, mcp, ...rest } = config;
  const names = { bash: 'shell', task: 'subagent', write: 'edit', patch: 'edit' };
  return { ...rest, mcp: { servers: Object.fromEntries(Object.entries(mcp?.servers || mcp || {}).filter(([, value]) => value.type).map(([name, value]) => [name, nativeMcp(value)])) }, agents: Object.fromEntries(Object.entries(agent).map(([id, value]) => {
    const { prompt, permission, ...properties } = value;
    return [id, { ...properties, ...(prompt ? { system: prompt } : {}), permissions: Object.entries(permission).flatMap(([action, resources]) =>
      Object.entries(typeof resources === 'string' ? { '*': resources } : resources).map(([resource, effect]) => ({ action: names[action] || action, resource, effect }))) }];
  })) };
}

// Normalize OpenCode 2's API to the conversation format used by Desk's interface.
export function normalizeMessages(messages) {
  return messages.filter(message => ['user', 'assistant', 'idle', 'compaction', 'shell'].includes(message.type))
    .filter(message => message.type !== 'idle' || message.error)
    .map(message => ({ info: { id: message.id, time: message.time, role: message.type === 'user' ? 'user' : 'assistant',
      ...(message.queued ? { queued: true } : {}), agent: message.agent, providerID: message.model?.providerID, modelID: message.model?.id,
      ...(message.error ? { error: { data: { message: message.error.message } } } : {}) },
    parts: message.type === 'user' ? [{ type: 'text', text: message.text }] : message.type === 'shell' ? [{
      id: message.callID, type: 'tool', tool: 'shell', time: message.time,
      state: { status: message.time?.completed == null ? 'running' : 'completed', input: { command: message.command }, output: message.output },
    }] : message.type === 'compaction' ? [{ type: 'text', text: message.summary || 'Compacting conversation…' }] : (message.content || []).map(part => part.type !== 'tool' ? part : ({
      type: 'tool', id: part.id, time: part.time, tool: part.name, state: { ...part.state,
        output: (part.state.content || []).map(item => item.text || '').filter(Boolean).join('\n'),
        error: part.state.error?.message },
    })) }));
}

export function normalizePermissions(requests) {
  return requests.map(request => ({ id: request.id, sessionID: request.sessionID, permission: request.action,
    patterns: request.resources, always: request.save || [], durable: true, metadata: request.metadata }));
}

export function normalizeForm(form) {
  return { id: form.id, sessionID: form.sessionID, questions: form.fields.filter(field => !field.hidden).map(field => ({
    header: field.title || form.title, question: field.description || field.title || field.key,
    multiple: field.type === 'multiselect', key: field.key, valueType: field.type,
    options: field.type === 'boolean' ? [{ label: 'true' }, { label: 'false' }]
      : (field.options || []).map(option => ({ label: option.value, description: option.label || option.description || '' })),
  })) };
}

async function pages(engine, route, query = {}) {
  const data = [];
  let cursor;
  do {
    const params = new URLSearchParams(cursor ? { cursor } : { ...query, order: 'asc', limit: '100' });
    const page = await engine.http(`${route}?${params}`);
    data.push(...page.data);
    cursor = page.cursor?.next;
  } while (cursor);
  return data;
}

async function configureSession(engine, id, body) {
  const native = (await engine.http(`/api/session/${id}`)).data;
  if (body.agent && body.agent !== native.agent) await engine.http(`/api/session/${id}/agent`, { method: 'POST', body: { agent: body.agent } });
  const model = typeof body.model === 'string' ? (() => {
    const separator = body.model.indexOf('/');
    return { providerID: body.model.slice(0, separator), id: body.model.slice(separator + 1) };
  })() : body.model ? { providerID: body.model.providerID, id: body.model.modelID } : null;
  if (model) {
    if (body.variant) model.variant = body.variant;
    if (JSON.stringify(model) !== JSON.stringify(native.model)) await engine.http(`/api/session/${id}/model`, { method: 'POST', body: { model } });
  }
  if (body.system) await engine.http(`/api/experimental/session/${id}/instructions/entries/agent-desk-profile`, { method: 'PUT', body: { value: body.system } });
  else await engine.http(`/api/experimental/session/${id}/instructions/entries/agent-desk-profile`, { method: 'DELETE' });
}

export async function requestV2(engine, route, options = {}) {
  const { method = 'GET', body = {} } = options;
  if (route.startsWith('/api/')) return engine.http(route, options);
  if (route === '/global/health') return engine.http('/api/info');
  if (!engine.mcpSetup) engine.mcpSetup = applyMcpOverrides(engine).catch(error => { engine.mcpSetup = null; throw error; });
  await engine.mcpSetup;
  if (route === '/session/status') return (await engine.http('/api/session/active')).data;
  if (route === '/agent') {
    // V2 materializes configured agents when the model registry is initialized.
    await engine.http('/api/model');
    return (await engine.http('/api/agent')).data.map(agent => ({ ...agent, name: agent.id,
      model: agent.model ? { providerID: agent.model.providerID, modelID: agent.model.id } : undefined }));
  }
  if (route === '/command') {
    await engine.http('/api/model');
    return (await engine.http('/api/command')).data;
  }
  if (route === '/config/providers') {
    const [providers, models, selected] = await Promise.all([engine.http('/api/provider'), engine.http('/api/model'), engine.http('/api/model/default')]);
    return { providers: providers.data.map(provider => ({ id: provider.id, name: provider.name,
      models: Object.fromEntries(models.data.filter(model => model.providerID === provider.id && model.enabled).map(model => [model.id, {
        id: model.id, name: model.name, limit: model.limit, variants: Object.fromEntries(model.variants.filter(variant => variant.id !== 'default').map(variant => [variant.id, {}])),
      }])) })), default: selected.data ? { [selected.data.providerID]: selected.data.id } : {} };
  }
  if (route === '/config') {
    await engine.http('/api/model');
    const [entries, plugins] = await Promise.all([engine.http('/api/config'), engine.http('/api/plugin')]);
    const config = { mcp: {}, plugin: [], _plugins: plugins.data.map(plugin => ({ name: plugin.source.target || plugin.source.path || plugin.id || 'Unknown plugin',
      status: plugin.state.status, error: plugin.state.error || null })) };
    for (const entry of entries) {
      const info = entry.info;
      if (!info) continue;
      if (info.model) config.model = typeof info.model === 'string' ? info.model.split('#')[0] : `${info.model.providerID}/${info.model.model}`;
      Object.assign(config.mcp, info.mcp?.servers || info.mcp || {});
      for (const plugin of info.plugins || []) {
        const name = typeof plugin === 'string' ? plugin : plugin.package;
        if (name && !config._plugins.some(plugin => plugin.name === name || name === `file://${plugin.name}`)) config._plugins.push({
          name, status: 'configured', error: 'Configured but not reported as loaded by OpenCode 2. Legacy V1 plugins may need migration.',
        });
      }
    }
    return config;
  }
  if (route === '/mcp') {
    await engine.http('/api/model');
    return Object.fromEntries((await engine.http('/api/mcp', options)).data.map(server => [server.name, server.status]));
  }
  if (route === '/permission') return normalizePermissions((await engine.http('/api/permission/request')).data);
  if (route === '/question') return (await engine.http('/api/form')).data.map(normalizeForm);
  let match = route.match(/^\/permission\/([^/]+)\/reply$/);
  if (match) {
    const permission = (await engine.http('/api/permission/request')).data.find(request => request.id === decodeURIComponent(match[1]));
    if (!permission) throw new Error('Permission request is no longer pending.');
    return engine.http(`/api/session/${encodeURIComponent(permission.sessionID)}/permission/${match[1]}/reply`, { method: 'POST', body: { decision: body.reply } });
  }
  match = route.match(/^\/question\/([^/]+)\/reply$/);
  if (match) {
    const form = (await engine.http('/api/form')).data.find(form => form.id === decodeURIComponent(match[1]));
    if (!form) throw new Error('Question is no longer pending.');
    const fields = form.fields.filter(field => !field.hidden);
    const answer = Object.fromEntries(fields.map((field, index) => {
      const values = body.answers[index] || [];
      const value = field.type === 'multiselect' ? values : field.type === 'boolean' ? values[0] === 'true'
        : ['number', 'integer'].includes(field.type) ? Number(values[0]) : values[0];
      if (['number', 'integer'].includes(field.type) && (!Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value)))) throw new Error('Enter a valid number.');
      return [field.key, value];
    }));
    return engine.http(`/api/session/${encodeURIComponent(form.sessionID)}/form/${match[1]}/reply`, { method: 'POST', body: { answer } });
  }
  if (route === '/session' && method === 'POST') {
    await requestV2(engine, '/agent');
    const model = engine.profile.model;
    const separator = model?.indexOf('/');
    return (await engine.http('/api/session', { ...options, body: { title: body.title, location: { directory: engine.cwd }, agent: 'desk',
      ...(model ? { model: { providerID: model.slice(0, separator), id: model.slice(separator + 1) } } : {}) } })).data;
  }
  match = route.match(/^\/session\/([^/]+)(?:\/(.*))?$/);
  if (!match) throw new Error(`Unsupported OpenCode 2 operation: ${route}`);
  const [, id, action] = match;
  if (!action) {
    const result = await engine.http(`/api/session/${id}`, options);
    if (method === 'GET' && result.data.model?.variant === 'default') result.data.model.variant = '';
    return method === 'GET' ? result.data : result;
  }
  if (action === 'message' && method === 'GET') {
    const messages = await pages(engine, `/api/session/${id}/message`);
    const inbox = (await engine.http(`/api/session/${id}/inbox`)).data;
    const ids = new Set(messages.map(message => message.id));
    return normalizeMessages([...messages, ...inbox.filter(item => item.type === 'user' && !ids.has(item.id)).map(item => ({ ...item, queued: true, text: item.payload.text }))]);
  }
  if (action === 'children') return pages(engine, '/api/session', { parentID: decodeURIComponent(id) });
  if (action === 'fork') return (await engine.http(`/api/session/${id}/fork`, options)).data;
  if (action === 'abort') return engine.http(`/api/session/${id}/interrupt${body.resume ? '?resume=true' : ''}`, { method: 'POST' });
  if (['prompt_async', 'command', 'summarize', 'message'].includes(action) && method === 'POST') {
    if (!body.followUp) await configureSession(engine, id, action === 'summarize' ? { model: body } : body);
    const target = action === 'summarize' ? 'compact' : action === 'command' ? 'command' : 'prompt';
    const input = target === 'compact' ? {} : target === 'command' ? { name: body.command, text: body.arguments || '' }
      : { text: (body.parts || []).filter(part => part.type === 'text').map(part => part.text).join('\n'), ...(body.delivery ? { delivery: body.delivery } : {}), ...(body.noReply ? { resume: false } : {}) };
    return engine.http(`/api/session/${id}/${target}`, { ...options, body: input });
  }
  throw new Error(`Unsupported OpenCode 2 operation: ${route}`);
}
