import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Diagnostics, diagnosticError} from '../diagnostics.mjs';

const fixture = options => new Diagnostics(mkdtempSync(path.join(os.tmpdir(), 'ad-diagnostics-')), options);
const entries = logger => readFileSync(logger.file, 'utf8').trim().split('\n').map(line => JSON.parse(line));

test('unclean termination is detected on the next launch; graceful shutdown stays clean', () => {
  const first = fixture();
  first.record('app-start', {version:'0.1.1'});
  first.checkpoint();
  const second = new Diagnostics(first.directory);
  const interrupted = entries(second).find(entry => entry.event === 'previous-run-interrupted');
  assert.equal(interrupted.previousRunID, first.runID);
  assert(interrupted.lastSeenAt);
  second.finish(0);
  assert.equal(JSON.parse(readFileSync(second.marker)).clean, true);
  const third = new Diagnostics(first.directory);
  assert.equal(entries(third).filter(entry => entry.runID === third.runID && entry.event === 'previous-run-interrupted').length, 0);
});

test('log rotation keeps a bounded number of readable files with private permissions', () => {
  const logger = fixture({maxBytes:400, archives:2});
  for (let count = 0; count < 30; count++) logger.record('heartbeat', {rssBytes:1000, runtimes:1});
  const files = readdirSync(logger.directory).filter(file => file.startsWith('agent-desk.jsonl'));
  assert.equal(files.length, 3);
  for (const file of files) {
    const filename = path.join(logger.directory, file);
    assert(statSync(filename).size < 800);
    for (const line of readFileSync(filename, 'utf8').trim().split('\n')) assert.doesNotThrow(() => JSON.parse(line));
    if (process.platform !== 'win32') assert.equal(statSync(filename).mode & 0o777, 0o600);
  }
  assert.equal(entries(logger).at(-1).event, 'heartbeat');
});

test('errors retain useful codes and source positions without messages, credentials or paths', () => {
  const logger = fixture();
  const error = new TypeError('secret-token and PRIVATE_CONVERSATION');
  error.code = 'ECONNRESET'; error.status = 404;
  error.stack = 'TypeError: secret-token\n    at request (file:///private/username/core.mjs:390:12)\n    at /private/secret-token.js:20:3';
  logger.record('ipc-error', {operation:'session-state', ...diagnosticError(error)});
  const text = readFileSync(logger.file, 'utf8');
  assert(!text.includes('secret-token')); assert(!text.includes('PRIVATE_CONVERSATION')); assert(!text.includes('/private/'));
  assert.deepEqual(entries(logger)[0].frames, [{file:'core.mjs',line:390,column:12}]);
  assert.equal(entries(logger)[0].errorCode, 'ECONNRESET');
  assert.equal(entries(logger)[0].httpStatus, 404);
});

test('damaged markers and unavailable log storage do not prevent app startup', () => {
  const logger = fixture();
  writeFileSync(logger.marker, '{incomplete');
  const next = new Diagnostics(logger.directory);
  assert(entries(next).some(entry => entry.event === 'previous-run-marker-unreadable'));
  const blocked = path.join(logger.directory,'not-a-directory');
  writeFileSync(blocked,'file');
  const error = console.error;
  console.error = () => {};
  try {
    const unavailable = new Diagnostics(blocked);
    assert.doesNotThrow(() => unavailable.record('app-start'));
    assert.doesNotThrow(() => unavailable.finish(0));
  } finally { console.error = error; }
});
