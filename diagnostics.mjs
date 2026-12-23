import { mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function diagnosticError(error) {
  const types = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'AbortError', 'TimeoutError'];
  const codes = ['ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ABORT_ERR', 'ERR_ABORTED', 'ERR_INVALID_URL'];
  const files = ['main.mjs', 'core.mjs', 'renderer.js', 'harness.mjs', 'v2.mjs', 'rooms.mjs', 'rooms-ui.js', 'preload.cjs', 'diagnostics.mjs'];
  return {
    errorType:types.includes(error?.name) ? error.name : 'Error',
    ...(codes.includes(error?.code) ? {errorCode:error.code} : {}),
    ...(Number.isInteger(error?.status) ? {httpStatus:error.status} : {}),
    frames:String(error?.stack || '').split('\n').slice(1, 9).flatMap(line => {
      const match = line.match(/([^/\\():]+):(\d+):(\d+)\)?$/);
      return match && files.includes(match[1]) ? [{file:match[1], line:Number(match[2]), column:Number(match[3])}] : [];
    }),
  };
}

export class Diagnostics {
  constructor(directory, {maxBytes = 2 * 1024 * 1024, archives = 2} = {}) {
    this.directory = directory;
    this.file = path.join(directory, 'agent-desk.jsonl');
    this.marker = path.join(directory, 'last-run.json');
    this.maxBytes = maxBytes;
    this.archives = archives;
    this.runID = randomUUID();
    this.started = Date.now();
    this.state = {runID:this.runID, pid:process.pid, startedAt:new Date(this.started).toISOString(), clean:false};
    try {
      mkdirSync(directory, {recursive:true, mode:0o700});
      try {
        const previous = JSON.parse(readFileSync(this.marker, 'utf8'));
        if (previous.clean === false) this.record('previous-run-interrupted', {
          previousRunID:/^[a-f0-9-]{36}$/.test(previous.runID) ? previous.runID : null,
          lastSeenAt:typeof previous.lastSeenAt === 'string' && !isNaN(Date.parse(previous.lastSeenAt)) ? new Date(previous.lastSeenAt).toISOString() : null,
        });
      } catch (error) { if (error.code !== 'ENOENT') this.record('previous-run-marker-unreadable'); }
      this.checkpoint();
    } catch { this.warn(); }
  }
  warn() {
    if (!this.warned) console.error('Agent Desk diagnostic logging is unavailable.');
    this.warned = true;
  }
  record(event, details = {}) {
    try {
      if (existsSync(this.file) && statSync(this.file).size >= this.maxBytes) {
        for (let index = this.archives; index >= 1; index--) {
          const source = index === 1 ? this.file : `${this.file}.${index - 1}`;
          if (existsSync(source)) renameSync(source, `${this.file}.${index}`);
        }
      }
      appendFileSync(this.file, JSON.stringify({time:new Date().toISOString(), runID:this.runID, pid:process.pid,
        uptimeMs:Date.now() - this.started, event, ...details}) + '\n', {mode:0o600});
    } catch { this.warn(); }
  }
  checkpoint(clean = false) {
    this.state.lastSeenAt = new Date().toISOString();
    this.state.clean = clean;
    try {
      writeFileSync(this.marker + '.tmp', JSON.stringify(this.state), {mode:0o600});
      renameSync(this.marker + '.tmp', this.marker);
    } catch { this.warn(); }
  }
  finish(exitCode) {
    this.record('app-quit', {exitCode});
    this.checkpoint(true);
  }
}
