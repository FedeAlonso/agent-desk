import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, realpath, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sharedMessage, droppedFilePaths, resolveMessageLink, Store, agentConfig, integrationSummary, readAgentFile, readContextFolder, readContextInstructions, assertSupportedOpenCodeVersion, Runtime, readExtraContextFiles, sessionProfile, sessionTitle, binaryCandidates } from '../core.mjs';

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-desk-test-'));
  const repo = path.join(directory, 'repo');
  await mkdir(repo);
  const store = new Store(path.join(directory, 'data'));
  await store.load();
  return { directory, repo, store };
}

test('sessions and their original instructions survive reopening and profile changes', async () => {
  const { repo, store } = await fixture();
  const original = await store.saveProfile({ name: 'Analyst', instructions: '# Original', repositories: [repo], model: '', mcp: '{}' });
  store.data.sessions.push({ id: 'local-session', nativeID: 'ses_native', profile: structuredClone(original) });
  await store.save();
  await store.saveProfile({ ...original, instructions: '# Modified', mcp: '{}' });
  const reopened = new Store(store.directory);
  await reopened.load();
  assert.equal(reopened.profile(original.id).instructions, '# Modified');
  assert.equal(reopened.session('local-session').profile.instructions, '# Original');
  assert.equal(reopened.session('local-session').nativeID, 'ses_native');
  assert.equal(await readFile(path.join(store.directory, 'agents', `${original.id}.md`), 'utf8'), '# Modified');
});

test('invalid profiles are rejected before persistence', async () => {
  const { repo, store } = await fixture();
  const input = { name: 'Agent', instructions: 'Help', repositories: [repo], mcp: '{}' };
  await assert.rejects(store.saveProfile({ ...input, repositories: ['relative'] }), /absolute/);
  await assert.rejects(store.saveProfile({ ...input, mcp: '[]' }), /JSON object/);
  await assert.rejects(store.saveProfile({ ...input, model: 'missing-provider' }), /provider/);
  await assert.rejects(store.saveProfile({ ...input, id: '../outside' }), /not found/);
  assert.equal(store.data.profiles.length, 0);
});

test('corrupted storage is reported without overwriting the file', async () => {
  const { store } = await fixture();
  await writeFile(store.file, '{broken');
  const reopened = new Store(store.directory);
  await assert.rejects(reopened.load(), SyntaxError);
  assert.equal(await readFile(store.file, 'utf8'), '{broken');
});

test('ordered writes keep the latest state on disk', async () => {
  const { store } = await fixture();
  store.data.sessions.push({ id: 'one' });
  const first = store.save();
  store.data.sessions.push({ id: 'two' });
  const second = store.save();
  await Promise.all([first, second]);
  assert.equal(JSON.parse(await readFile(store.file, 'utf8')).sessions.length, 2);
});

test('agent configuration requests action approval and lists explicit repository boundaries', () => {
  const config = agentConfig({ name: 'Agent', instructions: 'Investigate', model: '', mcp: {}, repositories: ['/tmp/repo-a', '/tmp/repo-b'] });
  assert.equal(config.agent.desk.permission['*'], 'ask');
  assert.equal(config.agent.desk.permission.read['*.env'], 'ask');
  assert.equal(config.agent.desk.permission.external_directory['*'], 'ask');
  assert.equal(config.agent.desk.permission.external_directory['/tmp/repo-b/*'], 'allow');
  assert.match(config.agent.desk.prompt, /\/tmp\/repo-a/);
  assert.match(config.agent.desk.prompt, /\/tmp\/repo-b/);
});


test('integration summaries preserve status and never return MCP credentials or plugin options', () => {
  const config = { mcp: { inherited: { type: 'remote', headers: { Authorization: 'secret-value' } },
    disabled: { type: 'local', enabled: false, environment: { TOKEN: 'secret-value' } } },
    plugin: ['example-plugin', ['local-plugin', { token: 'secret-value' }], 'example-plugin'] };
  const summary = integrationSummary(config, { inherited: { status: 'needs_auth' },
    failed: { status: 'failed', error: 'Connection closed' } }, { mcp: { disabled: { enabled: false } } });
  assert.equal(summary.mcp.find(item => item.name === 'inherited').status, 'needs_auth');
  assert.equal(summary.mcp.find(item => item.name === 'disabled').status, 'disabled');
  assert.equal(summary.mcp.find(item => item.name === 'disabled').source, 'Agent profile');
  assert.equal(summary.mcp.find(item => item.name === 'failed').error, 'Connection closed');
  assert.equal(summary.plugins.length, 2);
  assert.equal(summary.pluginStatusAvailable, false);
  assert(summary.plugins.every(plugin => plugin.status === 'configured'));
  assert(!JSON.stringify(summary).includes('secret-value'));
});

test('unavailable integration APIs produce unknown status, not healthy or empty configuration', () => {
  const summary = integrationSummary({ mcp: { server: { type: 'remote' } } }, null, { mcp: {} });
  assert.equal(summary.mcp[0].status, 'unknown');
  assert.equal(summary.mcpStatusAvailable, false);
  const unavailable = integrationSummary(null, { existing: { status: 'connected' } }, { mcp: {} });
  assert.equal(unavailable.configurationAvailable, false);
  assert.equal(unavailable.mcp[0].status, 'connected');
});


test('profiles without repositories persist, and external paths can be approved later', async () => {
  const { store } = await fixture();
  const profile = await store.saveProfile({ name: 'Standalone', instructions: 'Ask where the repositories are.' });
  assert.deepEqual(profile.repositories, []);
  assert.equal(profile.contextDirectory, null);
  const reopened = new Store(store.directory);
  await reopened.load();
  assert.deepEqual(reopened.profile(profile.id).repositories, []);
  const config = agentConfig(profile);
  assert.equal(config.agent.desk.permission.external_directory['*'], 'ask');
  assert.match(config.agent.desk.prompt, /ask the user where they are/);
});

test('context folders select AGENTS.md while keeping supporting files linked', async () => {
  const { repo, store } = await fixture();
  await writeFile(path.join(repo, 'README.md'), 'Supplementary notes');
  await writeFile(path.join(repo, 'AGENTS.md'), '# My agent');
  await writeFile(path.join(repo, 'notes.txt'), 'Supporting context');
  const folder = await readContextFolder(repo);
  assert.equal(folder.primaryFile, 'AGENTS.md');
  assert.equal(folder.instructions, '# My agent');
  assert.equal(folder.directory, await realpath(repo));
  const profile = await store.saveProfile({ name: folder.name, instructions: folder.instructions, contextDirectory: folder.directory });
  assert.deepEqual(profile.repositories, []);
  assert.equal(profile.contextDirectory, folder.directory);
  assert.equal(agentConfig(profile).agent.desk.permission.external_directory[`${folder.directory}/*`], 'allow');
  const imported = await readAgentFile(path.join(repo, 'AGENTS.md'));
  assert.equal(imported.directory, folder.directory);
  assert.equal(imported.instructions, '# My agent');
});

test('folders without a root Markdown file can be used as context', async () => {
  const { repo } = await fixture();
  await writeFile(path.join(repo, 'notes.txt'), 'Supporting context');
  const folder = await readContextFolder(repo);
  assert.equal(folder.primaryFile, null);
  assert.match(folder.instructions, /Ask the user/);
});


test('OpenCode discovery covers GUI app paths on macOS, Linux and Windows', () => {
  assert(binaryCandidates({ platform: 'darwin', home: '/Users/test', env: { PATH: '/usr/bin' } }).includes('/opt/homebrew/bin/opencode'));
  assert(binaryCandidates({ platform: 'linux', home: '/home/test', env: {} }).includes('/home/test/.local/bin/opencode'));
  const windows = binaryCandidates({ platform: 'win32', home: 'C:\\Users\\test', env: { Path: 'C:\\Tools;C:\\Other' } });
  assert(windows.includes('C:\\Tools\\opencode.exe'));
  assert(windows.includes('C:\\Users\\test\\scoop\\shims\\opencode.exe'));
});


test('deleting an agent removes only its managed copy and preserves session snapshots and source files', async () => {
  const { repo, store } = await fixture();
  const source = path.join(repo, 'original.md');
  await writeFile(source, '# Agent instructions');
  const profile = await store.saveProfile({ name: 'Disposable agent', instructions: await readFile(source, 'utf8'), contextDirectory: repo });
  store.data.sessions.push({ id: 'existing', profile: structuredClone(profile), nativeID: 'ses_existing', directory: repo });
  await store.save();
  await store.deleteProfile(profile.id);
  assert.equal(store.data.profiles.length, 0);
  assert.equal(store.session('existing').profile.instructions, '# Agent instructions');
  assert.equal(await readFile(source, 'utf8'), '# Agent instructions');
  await assert.rejects(readFile(path.join(store.directory, 'agents', `${profile.id}.md`)), { code: 'ENOENT' });
  const reopened = new Store(store.directory);
  await reopened.load();
  assert.equal(reopened.data.profiles.length, 0);
  assert.equal(reopened.data.sessions.length, 1);
  await assert.rejects(store.deleteProfile('../original'), /not found/);
});

test('deleting a session preserves other records and workspace files and rolls back failed saves', async () => {
  const { repo, store } = await fixture();
  const file = path.join(repo, 'work.txt');
  await writeFile(file, 'keep this work');
  store.data.sessions.push({ id: 'one', directory: repo }, { id: 'two', directory: repo });
  await store.save();
  const save = store.save.bind(store);
  store.save = async () => { throw new Error('Disk failure'); };
  await assert.rejects(store.deleteSession('one'), /Disk failure/);
  assert.equal(store.data.sessions.length, 2);
  store.save = save;
  await store.deleteSession('one');
  assert.deepEqual(store.data.sessions.map(session => session.id), ['two']);
  assert.equal(await readFile(file, 'utf8'), 'keep this work');
  const reopened = new Store(store.directory);
  await reopened.load();
  assert.deepEqual(reopened.data.sessions.map(session => session.id), ['two']);
});


test('main instructions choice supports nested Markdown and persists without reloading edits', async () => {
  const { repo, store } = await fixture();
  await mkdir(path.join(repo, 'docs'));
  await writeFile(path.join(repo, 'AGENTS.md'), '# Default');
  await writeFile(path.join(repo, 'docs', 'CLAUDE.md'), '# Alternative');
  const folder = await readContextFolder(repo);
  assert.deepEqual(folder.markdownFiles, ['AGENTS.md', 'docs/CLAUDE.md']);
  assert.equal((await readContextInstructions(repo, 'docs/CLAUDE.md')).instructions, '# Alternative');
  const profile = await store.saveProfile({ name: 'Chosen', instructions: '# Edited locally', contextDirectory: repo, primaryFile: 'docs/CLAUDE.md' });
  const reopened = new Store(store.directory);
  await reopened.load();
  assert.equal(reopened.profile(profile.id).primaryFile, 'docs/CLAUDE.md');
  assert.equal(reopened.profile(profile.id).instructions, '# Edited locally');
  await writeFile(path.join(repo, '..', 'outside.md'), '# Outside');
  await assert.rejects(readContextInstructions(repo, '../outside.md'), /inside the context folder/);
  await symlink(path.join(repo, '..', 'outside.md'), path.join(repo, 'linked.md'));
  await assert.rejects(readContextInstructions(repo, 'linked.md'), /inside the context folder/);
  await writeFile(path.join(repo, 'AGENTS.md'), '');
  assert((await readContextFolder(repo, false)).markdownFiles.includes('docs/CLAUDE.md'));
  await assert.rejects(store.saveProfile({ name: 'Invalid', instructions: 'x', primaryFile: 'AGENTS.md' }), /inside the context folder/);
});


test('runtime rejects unsupported OpenCode before starting a session server', async () => {
  for (const output of ['1.19.5', 'v1.19.5', 'opencode v1.19.5']) assert.equal(assertSupportedOpenCodeVersion(output), '1.19.5');
  assert.throws(() => assertSupportedOpenCodeVersion('opencode v3.0.0'), /OpenCode 3.0.0 is not supported/);
  assert.equal(assertSupportedOpenCodeVersion('opencode v2.3.0'), '2.3.0');
  assert.throws(() => assertSupportedOpenCodeVersion('invalid'), /Could not determine/);
  const { repo } = await fixture();
  const runtime = new Runtime({ binary: process.execPath, profile: { instructions: 'Test', repositories: [repo], mcp: {} } });
  await assert.rejects(runtime.start(), /not supported/);
  assert.equal(runtime.child, null);
  assert.equal(runtime.starting, null);
  await runtime.stop();
});


test('extra Markdown context is deduplicated, snapshotted and scoped to one session', async () => {
  const { repo, store } = await fixture();
  const filename = path.join(repo, 'extra.md');
  await writeFile(filename, '# Extra reference');
  const extraContext = await readExtraContextFiles([filename, filename]);
  assert.equal(extraContext.length, 1);
  const profile = await store.saveProfile({ name: 'Base agent', instructions: '# Main instructions' });
  const session = { id: 'extra-session', profile: structuredClone(profile), extraContext };
  store.data.sessions.push(session);
  await store.save();
  await writeFile(filename, '# Changed source');
  const reopened = new Store(store.directory);
  await reopened.load();
  const restored = reopened.session(session.id);
  const composed = sessionProfile(restored);
  assert.match(composed.instructions, /# Extra reference/);
  assert.doesNotMatch(composed.instructions, /# Changed source/);
  assert.equal(reopened.profile(profile.id).instructions, '# Main instructions');
  assert.equal(restored.profile.instructions, '# Main instructions');
  assert.equal(sessionProfile({ profile }).instructions, '# Main instructions');
  assert.equal(sessionProfile(restored).instructions, composed.instructions);
  assert.equal(restored.extraContext[0].name, 'extra.md');
});

test('extra Markdown files enforce type, count and total size before session creation', async () => {
  const { repo } = await fixture();
  await assert.rejects(readExtraContextFiles(null), /up to 16/);
  await assert.rejects(readExtraContextFiles(Array(17).fill('/unused.md')), /up to 16/);
  const text = path.join(repo, 'notes.txt');
  await writeFile(text, 'Not Markdown');
  await assert.rejects(readExtraContextFiles([text]), /Markdown/);
  const large = path.join(repo, 'large.md');
  await writeFile(large, 'a'.repeat(64001));
  await assert.rejects(readExtraContextFiles([large]), /64 KB/);
  const files = [];
  for (let index = 0; index < 5; index++) {
    const filename = path.join(repo, `${index}.md`);
    await writeFile(filename, 'a'.repeat(60000));
    files.push(filename);
  }
  await assert.rejects(readExtraContextFiles(files), /256 KB/);
});


test('session names preserve user text and generate random names only when omitted', () => {
  assert.equal(sessionTitle('  Nightly analysis 3993  '), 'Nightly analysis 3993');
  assert.equal(sessionTitle('Investigación — sesión 1'), 'Investigación — sesión 1');
  assert.match(sessionTitle(), /^Session [a-f0-9]{8}$/);
  assert.match(sessionTitle('   '), /^Session [a-f0-9]{8}$/);
  assert.notEqual(sessionTitle(), sessionTitle());
  assert.throws(() => sessionTitle({}), /must be text/);
  assert.throws(() => sessionTitle('a'.repeat(121)), /120 characters/);
  assert.throws(() => sessionTitle('first\nsecond'), /single line/);
});

test('named sessions and timestamps persist without name collisions or workspace changes', async () => {
  const { repo, store } = await fixture();
  store.data.sessions = [
    { id: 'first', nativeID: 'ses_first', title: sessionTitle('Investigation'), directory: repo, updatedAt: '2026-11-29T10:00:00.000Z' },
    { id: 'second', nativeID: 'ses_second', title: sessionTitle('Investigation'), directory: repo },
  ];
  await store.save();
  store.session('first').title = sessionTitle('Renamed investigation');
  store.session('first').updatedAt = '2026-11-29T11:00:00.000Z';
  await store.save();
  const reopened = new Store(store.directory);
  await reopened.load();
  assert.equal(reopened.session('first').title, 'Renamed investigation');
  assert.equal(reopened.session('first').nativeID, 'ses_first');
  assert.equal(reopened.session('first').directory, repo);
  assert.equal(reopened.session('first').updatedAt, '2026-11-29T11:00:00.000Z');
  assert.equal(reopened.session('second').title, 'Investigation');
});


test('conversation links resolve relative files, file URLs and web URLs without launching executables', async () => {
  const { repo } = await fixture();
  const filename = path.join(repo, 'report with spaces.html');
  await writeFile(filename, '<html>Report</html>');
  const resolved = await realpath(filename);
  assert.deepEqual(await resolveMessageLink('report with spaces.html', repo), { file: resolved });
  assert.deepEqual(await resolveMessageLink(filename + ':12:3', repo), { file: resolved });
  assert.deepEqual(await resolveMessageLink(new URL('file://' + filename.replaceAll(' ', '%20')).href, repo), { file: resolved });
  assert.deepEqual(await resolveMessageLink(repo, repo), { file: await realpath(repo) });
  assert.deepEqual(await resolveMessageLink('https://example.com/report?q=a#results', repo), { url: 'https://example.com/report?q=a#results' });
  for (const target of ['javascript:alert(1)', 'data:text/html,test', 'https://user:secret@example.com/', '', 'file://other-host/tmp/report.html']) {
    await assert.rejects(resolveMessageLink(target, repo));
  }
  const executable = path.join(repo, 'run.sh');
  await writeFile(executable, 'echo test');
  await assert.rejects(resolveMessageLink(executable, repo), /Executable/);
  const alias = path.join(repo, 'disguised.txt');
  await symlink(executable, alias);
  await assert.rejects(resolveMessageLink(alias, repo), /Executable/);
  await assert.rejects(resolveMessageLink('missing.md', repo), /ENOENT/);
});


test('dropped file references preserve original absolute paths without copying or reading contents', async () => {
  const { directory } = await fixture();
  const filename = path.join(directory, 'document with spaces.doc');
  await writeFile(filename, Buffer.from([0,255,42]));
  assert.deepEqual(await droppedFilePaths([filename, filename]), [filename]);
  const linked = path.join(directory, 'document-link.doc'); await symlink(filename, linked);
  assert.deepEqual(await droppedFilePaths([linked]), [linked]);
  assert.deepEqual([...await readFile(filename)], [0,255,42]);
  await assert.rejects(droppedFilePaths([directory]), /not folders/);
  await assert.rejects(droppedFilePaths(['relative.doc']), /local files/);
  await assert.rejects(droppedFilePaths([filename + '\n']), /single-line/);
  await assert.rejects(droppedFilePaths([]), /64/);
});


test('agent creation dates survive editing and legacy files recover recorded dates', async () => {
  const {store} = await fixture();
  const profile = await store.saveProfile({name:'First', instructions:'# First', mcp:'{}'});
  assert(Number.isFinite(Date.parse(profile.createdAt)));
  const edited = await store.saveProfile({...profile, name:'Renamed', createdAt:'1900-01-01', mcp:'{}'});
  assert.equal(edited.createdAt, profile.createdAt);
  delete edited.createdAt;
  store.data.profiles.push({id:'legacy-without-file',name:'Legacy',updatedAt:'2020-02-01T00:00:00.000Z'});
  store.data.sessions.push({id:'older-session',createdAt:'2019-01-01T00:00:00.000Z',profile:{id:'legacy-without-file'}});
  await store.save();
  const reopened = new Store(store.directory); await reopened.load();
  assert(Number.isFinite(Date.parse(reopened.profile(profile.id).createdAt)));
  assert.equal(reopened.profile('legacy-without-file').createdAt, '2019-01-01T00:00:00.000Z');
});

test('sidebar preferences persist independently, validate IDs, and preserve other settings', async () => {
  const {store} = await fixture();
  const first = await store.saveProfile({name:'First',instructions:'# First',mcp:'{}'});
  const second = await store.saveProfile({name:'Second',instructions:'# Second',mcp:'{}'});
  store.data.settings = {configFile:'/custom/config.json'};
  store.data.sessions = [{id:'visible'},{id:'hidden'}];
  await store.setSidebarOrder('agents',{mode:'manual',order:[second.id,first.id]});
  await store.setSidebarOrder('sessions',{mode:'created-asc'});
  await store.setSidebarOrder('sessions',{mode:'manual',order:['hidden','visible']});
  const before = structuredClone(store.data.settings);
  for (const [kind,input] of [['bad',{mode:'manual',order:[]}],['agents',{mode:'bad'}],['sessions',{mode:'manual',order:['visible','visible']}],['sessions',{mode:'manual',order:['unknown']}]]) {
    await assert.rejects(store.setSidebarOrder(kind,input));
    assert.deepEqual(store.data.settings,before);
  }
  const reopened = new Store(store.directory); await reopened.load();
  assert.deepEqual(reopened.data.settings,before);
  assert.equal(reopened.data.settings.configFile,'/custom/config.json');
  assert.deepEqual(reopened.data.sessions.map(item=>item.id),['visible','hidden'], 'ordering changes do not replace session data');
});

test('shared context includes a stable source link and optional instruction within message limits', () => {
  const source = {id:'source session',title:'Investigation',directory:'/workspace/source'};
  const text = sharedMessage(source,'msg/one','  Evidence from the source.  ','  Check the pipeline.  ');
  assert(text.includes('Shared from session: Investigation'));
  assert(text.includes('[Open original message](agent-desk://session/source%20session/msg%2Fone)'));
  assert(text.includes('Source working directory: /workspace/source'));
  assert(text.endsWith('Evidence from the source.\n\nYour instruction:\nCheck the pipeline.'));
  assert(!sharedMessage(source,'msg1','Evidence').includes('Your instruction:'));
  assert.throws(() => sharedMessage(source,'','Evidence'), /source message/);
  assert.throws(() => sharedMessage(source,'msg1','   '), /text to share/);
  assert.throws(() => sharedMessage(source,'msg1','Evidence','x'.repeat(10001)), /10,000/);
  assert.throws(() => sharedMessage(source,'msg1','x'.repeat(100000)), /too long/);
});
