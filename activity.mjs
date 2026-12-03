export function activitySnapshot(session) {
  return { activity:session.activity || 'idle', unread:session.activity === 'done' && session.unread === true,
    completionVersion:session.completionVersion || 0 };
}

export function updateActivity(session, activity) {
  if (session.activity === activity) return false;
  if (activity === 'done') session.completionVersion = (session.completionVersion || 0) + 1;
  session.unread = activity === 'done';
  session.activity = activity;
  return true;
}

export function acknowledgeCompletion(session, version) {
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid completion version.');
  if (!session.unread || version !== (session.completionVersion || 0)) return false;
  session.unread = false;
  return true;
}

export function sessionActivity({ messages = [], status = { type: 'idle' }, permissions = [], questions = [], native = {} }, pendingAt = 0) {
  if (permissions.length || questions.length) return 'waiting';
  if (status.type !== 'idle') return 'working';
  const last = messages.at(-1);
  const ended = native.time?.idle || last?.info?.time?.completed || (last?.info?.error ? last.info.time?.created : 0) || 0;
  if (pendingAt && ended < pendingAt) return 'working';
  const user = messages.findLast(message => message.info.role === 'user');
  const staleOutcome = native.time?.idle && (user?.info.time?.created || 0) > native.time.idle;
  if (staleOutcome) return 'interrupted';
  if (native.outcome === 'failed' || last?.info.error) return 'error';
  if (native.outcome === 'interrupted') return 'interrupted';
  if (native.outcome === 'succeeded') return 'done';
  if (last?.info.role === 'user' || last?.parts.some(part => part.type === 'tool' && ['pending', 'running'].includes(part.state?.status))) return 'interrupted';
  if (last?.parts.some(part => part.type === 'tool' && part.state?.status === 'error')) return 'error';
  return last ? 'done' : 'idle';
}

export async function approveSessionPermissions(engine, session, permissions) {
  const remaining = [];
  for (const request of permissions) {
    if (session.autoApprove !== true || request.sessionID !== session.nativeID) { remaining.push(request); continue; }
    try {
      // Approval is for this request only; do not save broad project permission rules.
      await engine.request(`/permission/${encodeURIComponent(request.id)}/reply`, { method: 'POST', body: { reply: 'once' } });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  return remaining;
}
