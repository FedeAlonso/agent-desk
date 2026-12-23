import { mkdir, readFile, writeFile, rename, stat, realpath, open, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { diagnosticError } from './diagnostics.mjs';
import { requestV2, nativeConfig } from './v2.mjs';

export function sharedMessage(source, messageID, text, instruction = '') {
  if (typeof messageID !== 'string' || !messageID || messageID.length > 200) throw new Error('Choose a source message.');
  if (typeof text !== 'string' || !text.trim()) throw new Error('Choose some text to share.');
  if (typeof instruction !== 'string' || instruction.length > 10000) throw new Error('Keep the instruction under 10,000 characters.');
  const link = `agent-desk://session/${encodeURIComponent(source.id)}/${encodeURIComponent(messageID)}`;
  const message = [`Shared from session: ${source.title}`, `[Open original message](${link})`,
    `Source working directory: ${source.directory}`, '', text.trim(),
    ...(instruction.trim() ? ['', 'Your instruction:', instruction.trim()] : [])].join('\n');
  if (message.length > 100000) throw new Error('The shared message is too long. Select a smaller excerpt.');
  return message;
}

export class Store {
  constructor(directory) {
    this.directory = directory;
    this.file = path.join(directory, 'workspace.json');
    this.data = { version: 1, profiles: [], sessions: [], rooms: [] };
    this.queue = Promise.resolve();
  }
  async load() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.profiles) || !Array.isArray(data.sessions)) {
        throw new Error('Unsupported session file format.');
      }
      data.rooms ??= [];
      if (!Array.isArray(data.rooms)) throw new Error('Unsupported discussion room format.');
      for (const room of data.rooms) if (room.status === 'working') {
        room.status = 'interrupted';
        for (const entry of room.messages) if (['working','waiting'].includes(entry.status)) entry.status = 'interrupted';
      }
      this.data = data;
      for (const profile of data.profiles) if (!profile.createdAt) {
        let birth = 0;
        if (typeof profile.id === 'string' && path.basename(profile.id) === profile.id) {
          try { birth = (await stat(path.join(this.directory, 'agents', `${profile.id}.md`))).birthtimeMs; } catch {}
        }
        const recorded = [profile.updatedAt, ...data.sessions.filter(session => session.profile?.id === profile.id).map(session => session.createdAt)]
          .map(value => Date.parse(value)).filter(Number.isFinite);
        const created = birth > 0 ? birth : recorded.length ? Math.min(...recorded) : null;
        profile.createdAt = created ? new Date(created).toISOString() : null;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return this.data;
  }
  save() {
    const snapshot = JSON.stringify(this.data, null, 2);
    const write = this.queue.then(async () => {
      const temporary = `${this.file}.tmp`;
      const file = await open(temporary, 'w', 0o600);
      try { await file.writeFile(snapshot); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, this.file);
    });
    this.queue = write.catch(() => {});
    return write;
  }
  profile(id) {
    const profile = this.data.profiles.find(item => item.id === id);
    if (!profile) throw new Error('Agent not found.');
    return profile;
  }
  session(id) {
    const session = this.data.sessions.find(item => item.id === id);
    if (!session) throw new Error('Session not found.');
    return session;
  }
  async deleteProfile(id) {
    const profile = this.profile(id);
    if (typeof profile.id !== 'string' || path.basename(profile.id) !== profile.id) throw new Error('Invalid agent ID.');
    const filename = path.join(this.directory, 'agents', `${profile.id}.md`);
    try { await unlink(filename); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const previous = this.data.profiles;
    this.data.profiles = previous.filter(item => item.id !== id);
    try { await this.save(); }
    catch (error) {
      this.data.profiles = previous;
      await writeFile(filename, profile.instructions, { mode: 0o600 });
      throw error;
    }
  }
  async deleteSession(id) {
    this.session(id);
    const previous = this.data.sessions;
    this.data.sessions = previous.filter(item => item.id !== id);
    try { await this.save(); }
    catch (error) { this.data.sessions = previous; throw error; }
  }
  async setSidebarOrder(kind, input) {
    if (!['agents', 'sessions'].includes(kind)) throw new Error('Unknown sidebar list.');
    if (!input || !['created-asc', 'created-desc', 'manual'].includes(input.mode)) throw new Error('Choose a valid sidebar order.');
    const items = kind === 'agents' ? this.data.profiles : this.data.sessions;
    if (input.mode === 'manual' && (!Array.isArray(input.order) || input.order.length > items.length || new Set(input.order).size !== input.order.length
      || input.order.some(id => typeof id !== 'string' || !items.some(item => item.id === id)))) throw new Error('Sidebar order contains invalid items. Refresh the list and try again.');
    const previous = this.data.settings;
    const next = { ...previous, sidebar: { ...previous?.sidebar, [kind]: { mode:input.mode,
      order:input.mode === 'manual' ? [...input.order] : previous?.sidebar?.[kind]?.order || [] } } };
    this.data.settings = next;
    try { await this.save(); } catch (error) { if (this.data.settings === next) this.data.settings = previous; throw error; }
    return next.sidebar[kind];
  }
  async saveProfile(input) {
    if (!input || typeof input.name !== 'string' || !input.name.trim()) throw new Error('Enter a name.');
    if (typeof input.instructions !== 'string' || !input.instructions.trim()) throw new Error('Add instructions in Markdown.');
    if (Buffer.byteLength(input.instructions) > 64000) throw new Error('Instructions must be smaller than 64 KB.');
    if (input.mcp && (typeof input.mcp !== 'string' || Buffer.byteLength(input.mcp) > 32000)) throw new Error('MCP configuration must be JSON text smaller than 32 KB.');
    if (input.repositories !== undefined && !Array.isArray(input.repositories)) throw new Error('Repositories must be a list.');
    const repositories = [];
    for (const directory of input.repositories || []) {
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('Use absolute paths.');
      const resolved = await realpath(directory);
      if (!(await stat(resolved)).isDirectory()) throw new Error(`${directory} is not a directory.`);
      if (!repositories.includes(resolved)) repositories.push(resolved);
    }
    let contextDirectory = null;
    if (input.contextDirectory) {
      if (typeof input.contextDirectory !== 'string' || !path.isAbsolute(input.contextDirectory)) throw new Error('Use an absolute context folder path.');
      contextDirectory = await realpath(input.contextDirectory);
      if (!(await stat(contextDirectory)).isDirectory()) throw new Error('Context folder must be a directory.');
    }
    const primaryFile = input.primaryFile || null;
    if (primaryFile) await readContextInstructions(contextDirectory, primaryFile);
    const mcp = input.mcp?.trim() ? JSON.parse(input.mcp) : {};
    if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) throw new Error('MCP must be a JSON object.');
    const model = String(input.model || '').trim();
    if (model && !/^[^/\s]+\/.+/.test(model)) throw new Error('Model: provider/model.');
    const previous = input.id ? this.profile(input.id) : null;
    const configFile = input.configFile === undefined ? undefined : await validateConfigFile(input.configFile);
    const profile = { ...(configFile === undefined ? {} : { configFile }), id: input.id || randomUUID(), name: input.name.trim(), instructions: input.instructions,
      repositories, contextDirectory, primaryFile, model, mcp, createdAt: previous?.createdAt || previous?.updatedAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    await mkdir(path.join(this.directory, 'agents'), { recursive: true, mode: 0o700 });
    await writeFile(path.join(this.directory, 'agents', `${profile.id}.md`), profile.instructions, { mode: 0o600 });
    this.data.profiles = [...this.data.profiles.filter(item => item.id !== profile.id), profile];
    await this.save();
    return profile;
  }
}

export function agentConfig(profile) {
  const repositories = profile.repositories || [];
  const external = { '*': 'ask' };
  for (const directory of [...repositories, profile.contextDirectory].filter(Boolean)) external[`${directory}/*`] = 'allow';
  const config = {
    ...(profile.model ? { model: profile.model } : {}),
    default_agent: 'desk',
    mcp: profile.mcp,
    agent: { desk: {
      description: profile.name, mode: 'primary',
      prompt: `${profile.instructions}\n\nAvailable repositories (absolute paths):\n${repositories.length ? repositories.map(p => `- ${p}`).join('\n') : 'No repositories selected. Use paths described in the agent instructions, or ask the user where they are.'}\n${profile.contextDirectory ? `Context folder: ${profile.contextDirectory}\nRead relevant supporting files in this folder as needed.\n` : ''}Read each repository’s instructions before working in it. Ask the user for missing paths; external access requires approval.`,
      permission: { '*': 'ask', read: { '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow' }, glob: 'allow', grep: 'allow',
        question: 'allow', external_directory: external },
    },
    build: { permission: { '*': 'ask', read: { '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow' }, glob: 'allow', grep: 'allow', question: 'allow', external_directory: external } },
    plan: { permission: { '*': 'ask', read: { '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow' }, glob: 'allow', grep: 'allow', question: 'allow', edit: 'deny', task: 'deny', external_directory: external } },
    },
  };
  if (profile.discussion) {
    config.default_agent = 'discussion';
    config.agent = {discussion:{description:'Discussion researcher', mode:'primary',
      prompt:config.agent.desk.prompt + '\n\nResearch the user’s question using available evidence and tools. Report current findings with sources. Do not edit files, delegate, or make external changes. Ask for approval when a tool requires it.',
      permission:{...config.agent.plan.permission, webfetch:'allow', websearch:'allow', skill:'allow'}}};
  }
  return config;
}

export async function readAgentFile(filename) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename) || !/\.md$/i.test(filename)) throw new Error('Choose a Markdown (.md) file.');
  const resolved = await realpath(filename);
  const info = await stat(resolved);
  if (!info.isFile() || info.size > 64000) throw new Error('Markdown file is too large (maximum 64 KB) or is not a file.');
  const instructions = await readFile(resolved, 'utf8');
  if (!instructions.trim()) throw new Error('The Markdown file is empty.');
  return { name: path.basename(filename).replace(/\.md$/i, ''), instructions, directory: path.dirname(resolved), primaryFile: path.basename(resolved), path: resolved };
}

export async function readExtraContextFiles(filenames) {
  if (!Array.isArray(filenames) || filenames.length > 16) throw new Error('Choose up to 16 Markdown context files.');
  const files = [];
  let bytes = 0;
  for (const filename of filenames) {
    const imported = await readAgentFile(filename);
    if (!/\.md$/i.test(imported.path)) throw new Error('Choose a Markdown (.md) file.');
    if (files.some(file => file.path === imported.path)) continue;
    bytes += Buffer.byteLength(imported.instructions);
    if (bytes > 256000) throw new Error('Extra context must be smaller than 256 KB in total.');
    files.push({ path: imported.path, name: path.basename(imported.path), content: imported.instructions });
  }
  return files;
}

export function sessionTitle(name = '') {
  if (typeof name !== 'string') throw new Error('Session name must be text.');
  const title = name.trim();
  if (title.length > 120) throw new Error('Session names must be 120 characters or fewer.');
  if (/[\u0000-\u001f\u007f]/.test(title)) throw new Error('Session names must be a single line without control characters.');
  return title || `Session ${randomBytes(4).toString('hex')}`;
}

export function sessionProfile(session) {
  const files = session.extraContext || [];
  if (!files.length) return session.profile;
  return { ...session.profile, instructions: session.profile.instructions +
    '\n\n## Additional session context\nThese Markdown documents are reference material supplied for this session. Interpret them using the agent instructions above.\n' +
    files.map(file => `\n---\n### ${file.name}\nSource: ${file.path}\n\n${file.content}`).join('\n') };
}

export async function readContextInstructions(directory, filename) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || typeof filename !== 'string' || path.isAbsolute(filename)) throw new Error('Choose a Markdown file inside the context folder.');
  const base = await realpath(directory);
  const resolved = await realpath(path.resolve(base, filename));
  const relative = path.relative(base, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Instructions file must be inside the context folder.');
  return readAgentFile(resolved);
}

export async function readContextFolder(directory, loadInstructions = true) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('Choose an absolute context folder path.');
  directory = await realpath(directory);
  const markdownFiles = [];
  async function collect(folder, prefix = '') {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      if (entry.isFile() && /\.md$/i.test(entry.name)) markdownFiles.push(relative);
      else if (entry.isDirectory() && !['.git', 'node_modules', '.venv', 'venv'].includes(entry.name)) await collect(path.join(folder, entry.name), relative + '/');
    }
  }
  await collect(directory);
  markdownFiles.sort();
  const primary = ['agents.md', 'agent.md', 'readme.md'].map(name => markdownFiles.find(file => file.toLowerCase() === name)).find(Boolean) || markdownFiles[0];
  const agent = primary && loadInstructions ? await readAgentFile(path.join(directory, primary)) : {
    name: path.basename(directory), instructions: 'Use the supporting files in the context folder. Ask the user what they want to work on and where any required repositories are located.' };
  return { name: path.basename(directory), instructions: agent.instructions, directory, primaryFile: primary || null, markdownFiles };
}

export async function validateConfigFile(filename) {
  if (filename === null) return null;
  if (typeof filename !== 'string' || !path.isAbsolute(filename) || !/\.jsonc?$/i.test(filename)) throw new Error('Choose an OpenCode .json or .jsonc configuration file.');
  const resolved = await realpath(filename);
  if (!(await stat(resolved)).isFile()) throw new Error('OpenCode configuration must be a file.');
  return resolved;
}

export function effectiveConfiguration(session, settings = {}) {
  if (Object.hasOwn(session, 'configFile')) return { file: session.configFile, source: 'Session override' };
  if (Object.hasOwn(session.profile, 'configFile')) return { file: session.profile.configFile, source: 'Agent override' };
  return { file: settings.configFile || null, source: settings.configFile ? 'Global default' : 'System default' };
}

export async function discoverConfigFiles(settings = {}, profiles = [], sessions = []) {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  const roots = new Set([path.join(configHome, 'opencode'), path.join(homedir(), '.config', 'opencode')]);
  try {
    for (const entry of await readdir(path.join(homedir(), '.config'), { withFileTypes: true })) {
      if (entry.isDirectory()) roots.add(path.join(homedir(), '.config', entry.name, 'opencode'));
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const candidates = [...roots].flatMap(root => ['opencode.json', 'opencode.jsonc', 'config.json'].map(name => path.join(root, name)));
  candidates.push(process.env.OPENCODE_CONFIG, settings.configFile, ...profiles.map(profile => profile.configFile), ...sessions.map(session => session.configFile));
  const files = [];
  for (const filename of new Set(candidates.filter(Boolean))) {
    try { if ((await stat(filename)).isFile()) files.push({ path: filename, label: filename.replace(homedir(), '~') }); }
    catch (error) { if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error; }
  }
  return files.sort((a, b) => a.label.localeCompare(b.label));
}

export function integrationSummary(config, statuses, profile) {
  const profileServers = profile.mcp?.servers || profile.mcp || {};
  const names = new Set([...Object.keys(config?.mcp || {}), ...Object.keys(statuses || {}), ...Object.keys(profileServers)]);
  const mcp = [...names].sort().map(name => {
    const settings = config?.mcp?.[name] || profileServers[name];
    const state = statuses?.[name];
    return { name, type: settings?.type || 'unknown',
      source: Object.hasOwn(profileServers, name) ? 'Agent profile' : 'Inherited from OpenCode',
      status: state?.status || ((settings?.enabled === false || settings?.disabled === true) ? 'disabled' : 'unknown'),
      error: typeof state?.error === 'string' ? state.error : null };
  });
  const plugins = [...new Set((config?.plugin || []).map(entry => Array.isArray(entry) ? entry[0] : entry))]
    .filter(name => typeof name === 'string').map(name => ({ name, status: 'configured' }));
  return { mcp, plugins: config?._plugins || plugins, configurationAvailable: config !== null, mcpStatusAvailable: statuses !== null,
    pluginStatusAvailable: Array.isArray(config?._plugins), checkedAt: new Date().toISOString() };
}

export function binaryCandidates({ platform = process.platform, home = homedir(), env = process.env } = {}) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const executable = platform === 'win32' ? 'opencode.exe' : 'opencode';
  const candidates = [paths.join(home, '.opencode', 'bin', executable), paths.join(home, '.local', 'bin', executable)];
  if (platform === 'darwin') candidates.push('/opt/homebrew/bin/opencode', '/usr/local/bin/opencode');
  if (platform === 'linux') candidates.push('/usr/local/bin/opencode', '/usr/bin/opencode');
  if (platform === 'win32') {
    candidates.push(paths.join(home, 'scoop', 'shims', executable));
    if (env.APPDATA) candidates.push(paths.join(env.APPDATA, 'npm', 'node_modules', 'opencode-ai', 'node_modules',
      `opencode-windows-${process.arch}`, 'bin', executable));
  }
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path');
  for (const directory of (env[pathKey] || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    candidates.push(paths.join(directory, executable));
  }
  return [...new Set(candidates)];
}
export function findBinary() {
  if (process.env.OPENCODE_BINARY) return process.env.OPENCODE_BINARY;
  return binaryCandidates().find(candidate => existsSync(candidate)) || 'opencode';
}

export function assertSupportedOpenCodeVersion(output) {
  const version = String(output).trim().match(/^(?:opencode\s+)?v?(\d+\.\d+\.\d+)(?:[-+][^\s]+)?$/i)?.[1];
  if (!version) throw new Error('Could not determine the OpenCode version. Set OPENCODE_BINARY to an OpenCode 1.x or 2.x executable.');
  if (!/^[12]\./.test(version)) throw new Error(`OpenCode ${version} is not supported. Agent Desk supports OpenCode 1.x and 2.x. No session data was deleted.`);
  return version;
}

export class Runtime {
  constructor({ binary = findBinary(), profile, cwd = profile.contextDirectory || profile.repositories?.[0], diagnostic = () => {} }) {
    if (!cwd) throw new Error('A session working directory is required.');
    this.binary = binary;
    this.diagnostic = diagnostic;
    this.stopping = false;
    this.profile = profile;
    this.cwd = cwd;
    this.password = randomBytes(24).toString('hex');
    this.child = null;
    this.url = null;
    this.starting = null;
  }
  async start() {
    if (this.url) return;
    if (this.starting) return this.starting;
    this.stopping = false;
    this.diagnostic('runtime-starting');
    this.starting = this.launch().catch(error => { this.diagnostic('runtime-start-failed', diagnosticError(error)); throw error; });
    try { await this.starting; } finally { this.starting = null; }
  }
  async launch() {
    this.cwd = await realpath(this.cwd);
    this.mcpSetup = null;
    let stdout;
    try {
      ({ stdout } = await execFileAsync(this.binary, ['--version'], { timeout: 5000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 8192 }));
    } catch {
      throw new Error('Could not check the OpenCode version within 5 seconds. Check OPENCODE_BINARY and restart Agent Desk.');
    }
    this.version = assertSupportedOpenCodeVersion(stdout);
    this.major = Number(this.version.split('.')[0]);
    await new Promise((resolve, reject) => {
      const child = spawn(this.binary, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
        cwd: this.cwd, windowsHide: true,
        env: { ...process.env, ...(this.profile.configFile ? { OPENCODE_CONFIG: this.profile.configFile } : {}), OPENCODE_SERVER_USERNAME: 'opencode', OPENCODE_SERVER_PASSWORD: this.password, OPENCODE_PASSWORD: this.password,
          OPENCODE_CONFIG_CONTENT: JSON.stringify(this.major === 2 ? nativeConfig(agentConfig(this.profile)) : agentConfig(this.profile)) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.child = child;
      this.diagnostic('runtime-spawned', {childPID:child.pid, version:this.version});
      let output = '';
      const timer = setTimeout(() => {
        child.kill(); reject(new Error('OpenCode took too long to start. Check its configuration and providers.'));
      }, 30000);
      const fail = error => { clearTimeout(timer); reject(error); };
      child.once('error', () => fail(new Error(`Could not run OpenCode at ${this.binary}. Set OPENCODE_BINARY or install OpenCode.`)));
      child.once('exit', (code, signal) => {
        this.diagnostic('runtime-exited', {childPID:child.pid, exitCode:code, signal, expected:this.stopping});
        if (this.child === child) { this.url = null; this.child = null; }
        fail(new Error(`OpenCode exited (${code}). ${output.slice(-1600)}`));
      });
      const receive = chunk => {
        output = (output + chunk.toString()).slice(-12000);
        const match = output.match(/(?:opencode )?server listening on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match && !this.url) { clearTimeout(timer); this.url = match[1]; this.diagnostic('runtime-ready', {childPID:child.pid}); resolve(); }
      };
      child.stdout.on('data', receive);
      child.stderr.on('data', receive);
    });
  }
  async request(route, options = {}) {
    await this.start();
    return this.major === 2 ? requestV2(this, route, options) : this.http(route, options);
  }
  async http(route, { method = 'GET', body, timeout = 15000 } = {}) {
    await this.start();
    const url = new URL(route, this.url);
    url.searchParams.set(this.major === 2 ? 'location[directory]' : 'directory', this.cwd);
    const response = await fetch(url, {
      method, signal: AbortSignal.timeout(timeout),
      headers: { Authorization: `Basic ${Buffer.from(`opencode:${this.password}`).toString('base64')}`,
        'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const error = new Error(`OpenCode ${response.status}: ${(await response.text()).slice(0, 1000)}`);
      error.status = response.status;
      this.diagnostic('runtime-http-error', {httpStatus:response.status, method});
      throw error;
    }
    if (response.status === 204) return null;
    return response.json();
  }
  async stop() {
    this.stopping = true;
    const child = this.child;
    this.url = null;
    if (!child || child.exitCode !== null) return;
    await new Promise(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill();
    });
  }
}

export async function resolveMessageLink(target, directory) {
  if (typeof target !== 'string' || !target.trim() || target.length > 8192 || /[\x00-\x1f]/.test(target)) throw new Error('Invalid link.');
  if (/^https?:\/\//i.test(target)) {
    const url = new URL(target);
    if (url.username || url.password) throw new Error('Links with embedded credentials are not supported.');
    return { url: url.href };
  }
  let filename = target;
  if (/^file:/i.test(target)) filename = fileURLToPath(target);
  else if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) throw new Error('Unsupported link type.');
  filename = filename.replace(/:\d+(?::\d+)?$/, '');
  if (/^~[\\/]/.test(filename)) filename = path.join(homedir(), filename.slice(2));
  const resolved = await realpath(path.resolve(directory, filename));
  if (/\.(?:app|exe|com|bat|cmd|sh|ps1|command|msi|desktop|lnk|url|webloc|workflow|scpt|jar)$/i.test(resolved)) throw new Error('Executable files cannot be opened from conversation links.');
  const info = await stat(resolved);
  if (!info.isDirectory() && !info.isFile()) throw new Error('This link is not a regular file or folder.');
  if (info.isFile() && !path.extname(resolved) && (info.mode & 0o111)) throw new Error('Executable files cannot be opened from conversation links.');
  return { file: resolved };
}

export async function droppedFilePaths(filenames) {
  if (!Array.isArray(filenames) || !filenames.length || filenames.length > 64) throw new Error('Choose between 1 and 64 local files.');
  const files = [];
  for (const filename of filenames) {
    if (typeof filename !== 'string' || !path.isAbsolute(filename) || /[\x00-\x1f]/.test(filename)) throw new Error('Choose local files with single-line paths.');
    const fullPath = path.normalize(filename);
    if (!(await stat(fullPath)).isFile()) throw new Error('Drop files, not folders.');
    if (!files.includes(fullPath)) files.push(fullPath);
  }
  return files;
}
