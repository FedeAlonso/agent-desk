import { randomUUID } from 'node:crypto';
import { sessionTitle } from './core.mjs';

export const defaultNicks = ['alice', 'bob', 'charlie', 'dave', 'eve', 'frank', 'grace', 'heidi'];
export const roomColors = ['blue', 'pink', 'green', 'amber', 'violet', 'cyan', 'orange', 'rose'];
export function roomMembers(input, sessions) {
  if (!Array.isArray(input) || input.length < 2 || input.length > 8) throw new Error('Choose between 2 and 8 different sessions.');
  const seen = new Set(), handles = new Set();
  return input.map((item, index) => {
    const source = sessions.find(session => session.id === item?.sourceID && !session.discussionRoomID && !session.archived);
    if (!source || seen.has(source.id)) throw new Error('Choose different active sessions.');
    seen.add(source.id);
    if (item.name !== undefined && typeof item.name !== 'string') throw new Error('Participant nicks must be text.');
    const name = (item.name || defaultNicks[index]).trim();
    if (!/^[a-z][a-z0-9-]{0,31}$/i.test(name)) throw new Error('Nicks must start with a letter and use up to 32 letters, numbers or hyphens.');
    const handle = name.toLowerCase();
    if (handle === 'all' || handles.has(handle)) throw new Error('Choose unique nicks; all is reserved.');
    handles.add(handle);
    return {id:randomUUID(), sourceID:source.id, name, handle, color:roomColors[index], sourceTitle:source.title};
  });
}
export function roomRecipients(room, text, target = 'all') {
  if (typeof text !== 'string' || !text.trim() || text.length > 12000) throw new Error('Write a question of up to 12,000 characters.');
  const mentions = [...text.matchAll(/(?:^|\s)@([a-z0-9-]+)\b/gi)].map(match => match[1].toLowerCase());
  if (mentions.some(handle => handle !== 'all' && !room.members.some(member => member.handle === handle))) throw new Error('Unknown participant mention. Use the handles shown above.');
  if (target !== 'all') {
    const member = room.members.find(member => member.id === target);
    if (!member || mentions.some(handle => handle !== member.handle)) throw new Error('Choose a matching participant or ask everyone.');
    return [member];
  }
  return !mentions.length || mentions.includes('all') ? room.members : room.members.filter(member => mentions.includes(member.handle));
}
export function conversationText(messages) {
  return messages.filter(message => !message.info.queued).map(message => {
    const text = message.parts.filter(part => part.type === 'text').map(part => part.text || '').join('\n').trim();
    return text ? `${message.info.role === 'user' ? 'User' : 'Agent'}: ${text}` : '';
  }).filter(Boolean).join('\n\n');
}
export function roomTranscript(room, ids) {
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some(id => !room.messages.some(entry => entry.id === id)))) throw new Error('Choose existing discussion messages.');
  return room.messages.filter(entry => (!ids || ids.includes(entry.id)) && entry.text).map(entry => {
    const member = room.members.find(member => member.id === entry.memberID);
    return `[${entry.createdAt}] ${entry.role === 'user' ? 'You' : member?.name || 'Context'}${entry.role === 'context' ? ' (imported context)' : entry.role === 'assistant' && entry.status && entry.status !== 'done' ? ` (${entry.status} response)` : ''}:\n${entry.text}`;
  }).join('\n\n');
}
export function recentContext(text, limit = 60000) {
  return text.length > limit ? '[Earlier context omitted to fit this round.]\n' + text.slice(-limit) : text;
}
export function roomPrompt(room, member) {
  const previous = room.messages.findIndex(entry => entry.id === member.lastContextMessageID);
  const fresh = {...room, messages:room.messages.slice(previous + 1)};
  return `Discussion room: ${room.title}\nYou are ${member.name} (@${member.handle}).\nParticipants: ${room.members.map(item => `${item.name} (@${item.handle})`).join(', ')}\nUse your original session history and the discussion below. Give one response to the latest user question, including your own assessment and any disagreement. Other participants may have already answered this round. Do not impersonate them. This is a discussion only: do not execute commands, edit files, delegate, or make external changes.\n\nCurrent room question: ${room.messages.findLast(entry => entry.role === 'user')?.text || ''}\n\n${recentContext(roomTranscript(fresh))}`;
}

export class DiscussionRooms {
  constructor(store, actions) { this.store = store; this.actions = actions; this.running = new Map(); }
  room(id) {
    const room = this.store.data.rooms.find(room => room.id === id);
    if (!room) throw new Error('Discussion room not found.');
    return room;
  }
  summaries() { return this.store.data.rooms.map(({messages, ...room}) => room); }
  async create(title, input) {
    const members = roomMembers(input, this.store.data.sessions);
    const room = {id:randomUUID(), title:sessionTitle(title), members, messages:[], status:'idle', createdAt:new Date().toISOString()};
    const copies = [];
    try {
      for (const member of members) {
        const source = this.store.session(member.sourceID);
        const copy = await this.actions.fork(source, room.id, member);
        copies.push(copy);
        member.sessionID = copy.id;
        member.lastImportedAt = room.createdAt;
      }
      this.store.data.sessions.push(...copies);
      this.store.data.rooms.unshift(room);
      await this.store.save();
      return room;
    } catch (error) {
      this.store.data.rooms = this.store.data.rooms.filter(item => item !== room);
      this.store.data.sessions = this.store.data.sessions.filter(item => !copies.includes(item));
      await Promise.allSettled(copies.map(copy => this.actions.remove(copy)));
      throw error;
    }
  }
  async ask(id, text, target = 'all') {
    const room = this.room(id);
    if (this.running.has(id)) throw new Error('Wait for this round to finish, or stop it first.');
    const recipients = roomRecipients(room, text, target);
    const job = {cancelled:false, current:null};
    this.running.set(id, job);
    room.messages.push({id:randomUUID(), role:'user', text:text.trim(), recipients:recipients.map(member => member.id), createdAt:new Date().toISOString()});
    const previousError = room.error;
    delete room.error;
    room.status = 'working';
    try { await this.store.save(); }
    catch (error) { this.running.delete(id); room.messages.pop(); room.status = 'error'; room.error = previousError || error.message; throw error; }
    job.promise = this.round(room, recipients, job).finally(() => this.running.delete(id));
    return room;
  }
  async round(room, recipients, job) {
    let failed = false;
    try {
      for (const member of recipients) {
        if (job.cancelled) break;
        const session = this.store.session(member.sessionID);
        job.current = session;
        const prompt = roomPrompt(room, member);
        const contextThrough = room.messages.at(-1)?.id;
        const entry = {id:randomUUID(), role:'assistant', memberID:member.id, text:'', status:'working', createdAt:new Date().toISOString()};
        room.messages.push(entry);
        try {
          await this.store.save();
          const before = new Set((await this.actions.state(session)).messages.map(message => message.info.id));
          if (job.cancelled) { entry.status = 'interrupted'; break; }
          await this.actions.send(session, prompt);
          member.lastContextMessageID = contextThrough;
          await this.store.save();
          if (job.cancelled) await this.actions.stop(session);
          while (!job.cancelled) {
            const state = await this.actions.state(session);
            const fresh = state.messages.filter(message => !before.has(message.info.id) && message.info.role === 'assistant');
            const text = fresh.flatMap(message => message.parts.filter(part => part.type === 'text').map(part => part.text || '')).join('\n\n');
            if (text !== entry.text) { entry.text = text; await this.store.save(); }
            if (state.activity === 'waiting') throw new Error('This participant requested an action. Discussion rooms only support text responses.');
            if (!['working', 'waiting'].includes(state.activity)) {
              if (state.activity !== 'done' || !entry.text.trim()) throw new Error(fresh.find(message => message.info.error)?.info.error.data?.message || 'The participant did not complete a response.');
              entry.status = 'done'; break;
            }
            await new Promise(resolve => setTimeout(resolve, 300));
          }
          if (job.cancelled) entry.status = 'interrupted';
        } catch (error) {
          failed = true; entry.status = job.cancelled ? 'interrupted' : 'error'; entry.error = error.message;
          await this.actions.stop(session).catch(() => {});
        }
        await this.store.save();
      }
      room.status = job.cancelled ? 'interrupted' : failed ? 'error' : 'done';
    } catch (error) { room.status = 'error'; room.error = error.message; }
    finally {
      job.current = null;
      room.updatedAt = new Date().toISOString();
      await this.store.save().catch(error => { room.status = 'error'; room.error = error.message; });
    }
  }
  async stop(id) {
    const room = this.room(id), job = this.running.get(id);
    if (job) {
      job.cancelled = true;
      if (job.current) await this.actions.stop(job.current);
      await job.promise;
    }
    return room;
  }
  async preview(id, memberID, direction, ids) {
    const room = this.room(id), member = room.members.find(member => member.id === memberID);
    if (!member) throw new Error('Choose a participant.');
    if (direction === 'export') return roomTranscript(room, ids);
    if (direction !== 'import') throw new Error('Choose a sync direction.');
    const source = this.store.session(member.sourceID);
    const state = await this.actions.state(source);
    const text = conversationText(state.messages);
    if (!text.trim()) throw new Error('The original session has no messages to import yet.');
    return recentContext(text);
  }
  async sync(id, memberID, direction, text) {
    const room = this.room(id), member = room.members.find(member => member.id === memberID);
    if (!member) throw new Error('Choose a participant.');
    if (typeof text !== 'string' || !text.trim() || text.length > 90000) throw new Error('Choose context of up to 90,000 characters.');
    const time = new Date().toISOString();
    if (direction === 'export') {
      const source = this.store.session(member.sourceID);
      const result = await this.actions.deliver(source, `Context shared from discussion room: ${room.title}\n[Open discussion room](agent-desk://room/${encodeURIComponent(room.id)})\nSaved: ${time}\nParticipants: ${room.members.map(member => member.name).join(', ')}\nOriginal session: ${member.sourceTitle}\n\n${text.trim()}\n\nUse this as discussion context for your work. Distinguish proposals from confirmed decisions.`);
      member.lastExportedAt = time;
      await this.store.save();
      return {queued:result.queued, room};
    }
    if (direction !== 'import') throw new Error('Choose a sync direction.');
    this.store.session(member.sourceID);
    const entry = {id:randomUUID(), role:'context', memberID:member.id, text:`From original session: ${member.sourceTitle}\nSnapshot: ${time}\n\n${text.trim()}`, createdAt:time};
    const previous = member.lastImportedAt;
    room.messages.push(entry);
    member.lastImportedAt = time;
    try { await this.store.save(); }
    catch (error) { room.messages = room.messages.filter(item => item !== entry); member.lastImportedAt = previous; throw error; }
    return {room};
  }
  async remove(id) {
    const room = this.room(id);
    if (this.running.has(id)) throw new Error('Stop the discussion before deleting it.');
    for (const member of room.members) {
      const session = this.store.data.sessions.find(session => session.id === member.sessionID);
      if (session) { await this.actions.remove(session); this.store.data.sessions = this.store.data.sessions.filter(item => item !== session); }
    }
    this.store.data.rooms = this.store.data.rooms.filter(item => item !== room);
    await this.store.save();
  }
}
