import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionActivity, approveSessionPermissions, activitySnapshot, updateActivity, acknowledgeCompletion } from '../activity.mjs';

test('session indicators prioritize user intervention over a running agent', () => {
  assert.equal(sessionActivity({ status: { type: 'running' }, permissions: [{}] }), 'waiting');
  assert.equal(sessionActivity({ status: { type: 'running' }, questions: [{}] }), 'waiting');
  assert.equal(sessionActivity({ status: { type: 'running' } }), 'working');
  assert.equal(sessionActivity({ status: { type: 'retry' } }), 'working');
});

test('session indicators distinguish idle, completed, failed and interrupted turns', () => {
  assert.equal(sessionActivity({}), 'idle');
  assert.equal(sessionActivity({ messages: [{ info: { role: 'assistant' }, parts: [{ type: 'text', text: 'Done' }] }] }), 'done');
  assert.equal(sessionActivity({ native: { outcome: 'succeeded' } }), 'done');
  assert.equal(sessionActivity({ native: { outcome: 'failed' } }), 'error');
  assert.equal(sessionActivity({ native: { outcome: 'interrupted' } }), 'interrupted');
  assert.equal(sessionActivity({ messages: [{ info: { role: 'assistant', error: { data: { message: 'Provider failed' } } }, parts: [] }] }), 'error');
});

test('queued prompts do not inherit an earlier turn completion or error', () => {
  const oldTurn = { native: { outcome: 'failed', time: { idle: 100 } }, messages: [{ info: { role: 'user', time: { created: 200 } }, parts: [] }] };
  assert.equal(sessionActivity(oldTurn, 150), 'working');
  assert.equal(sessionActivity(oldTurn), 'interrupted');
  assert.equal(sessionActivity({ ...oldTurn, native: { outcome: 'succeeded', time: { idle: 300 } } }, 150), 'done');
});

test('recovered tool errors do not leave a successful session marked as failed', () => {
  const messages = [{ info: { role: 'assistant', error: { data: { message: 'Old error' } } }, parts: [] },
    { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'Recovered' }] }];
  assert.equal(sessionActivity({ messages }), 'done');
  assert.equal(sessionActivity({ messages, native: { outcome: 'succeeded' } }), 'done');
});

test('auto approval is opt-in, limited to the owning session and never saves allow rules', async () => {
  const calls = [];
  const engine = { async request(...args) { calls.push(args); } };
  const own = { id: 'per_own', sessionID: 'ses_own' };
  const other = { id: 'per_other', sessionID: 'ses_other' };
  const session = { nativeID: 'ses_own', autoApprove: false };
  assert.deepEqual(await approveSessionPermissions(engine, session, [own, other]), [own, other]);
  assert.equal(calls.length, 0);
  session.autoApprove = 'false';
  assert.deepEqual(await approveSessionPermissions(engine, session, [own]), [own]);
  assert.equal(calls.length, 0);
  session.autoApprove = true;
  assert.deepEqual(await approveSessionPermissions(engine, session, [own, other]), [other]);
  assert.deepEqual(calls, [['/permission/per_own/reply', { method: 'POST', body: { reply: 'once' } }]]);
});

test('disabling auto approval stops subsequent grants, and vanished requests are harmless', async () => {
  const session = { nativeID: 'ses', autoApprove: true };
  let count = 0;
  const engine = { async request() { count++; session.autoApprove = false; } };
  const requests = [{ id: 'a', sessionID: 'ses' }, { id: 'b', sessionID: 'ses' }];
  assert.deepEqual(await approveSessionPermissions(engine, session, requests), [requests[1]]);
  assert.equal(count, 1);
  session.autoApprove = true;
  assert.deepEqual(await approveSessionPermissions({ async request() { const error = new Error('Gone'); error.status = 404; throw error; } }, session, [requests[0]]), []);
  await assert.rejects(approveSessionPermissions({ async request() { throw new Error('Connection failed'); } }, session, [requests[0]]), /Connection failed/);
});


test('completed turns stay unread until acknowledged, without repeated polls re-marking them', () => {
  const session = {activity:'working'};
  assert.equal(updateActivity(session, 'done'), true);
  assert.deepEqual(activitySnapshot(session), {activity:'done', unread:true, completionVersion:1});
  assert.equal(acknowledgeCompletion(session, 1), true);
  assert.equal(updateActivity(session, 'done'), false);
  assert.equal(activitySnapshot(session).unread, false);
  assert.equal(acknowledgeCompletion(session, 1), false);
});

test('a stale read acknowledgment cannot clear a newer completion', () => {
  const session = {activity:'working'};
  updateActivity(session, 'done');
  updateActivity(session, 'working');
  updateActivity(session, 'done');
  assert.equal(acknowledgeCompletion(session, 1), false);
  assert.deepEqual(activitySnapshot(session), {activity:'done', unread:true, completionVersion:2});
  assert.equal(acknowledgeCompletion(session, 2), true);
  assert.throws(() => acknowledgeCompletion(session, -1), /Invalid completion/);
  assert.throws(() => acknowledgeCompletion(session, '2'), /Invalid completion/);
});

test('legacy completions remain read and other activity statuses do not carry unread markers', () => {
  const session = {activity:'done'};
  assert.equal(updateActivity(session, 'done'), false);
  assert.equal(activitySnapshot(session).unread, false);
  for (const activity of ['working', 'waiting', 'error', 'interrupted', 'idle']) {
    updateActivity(session, 'done');
    updateActivity(session, activity);
    assert.equal(activitySnapshot(session).unread, false);
  }
});
