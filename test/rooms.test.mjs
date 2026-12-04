import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store, agentConfig} from '../core.mjs';
import {roomMembers, roomRecipients, roomTranscript, roomPrompt, conversationText, recentContext, DiscussionRooms} from '../rooms.mjs';

const sources = [{id:'s1',title:'Frontend'}, {id:'s2',title:'Infrastructure'}, {id:'archived',title:'Old',archived:true}];
function members() { return roomMembers([{sourceID:'s1'}, {sourceID:'s2'}], sources); }

test('participants default to alice and bob, preserve source names and validate custom nicks', () => {
  const result = members();
  assert.deepEqual(result.map(member => [member.name, member.handle, member.sourceTitle]), [['alice','alice','Frontend'], ['bob','bob','Infrastructure']]);
  assert.notEqual(result[0].color, result[1].color);
  assert.equal(roomMembers([{sourceID:'s1',name:'QA'}, {sourceID:'s2',name:'infra'}], sources)[0].handle,'qa');
  for (const input of [[],[{sourceID:'s1'}],[{sourceID:'s1'},{sourceID:'s1'}],[{sourceID:'s1'},{sourceID:'archived'}]]) assert.throws(()=>roomMembers(input,sources));
  for (const nick of ['all','bob','invalid nick','<script>',7]) assert.throws(()=>roomMembers([{sourceID:'s1',name:nick},{sourceID:'s2'}],sources));
});

test('mentions address only requested participants and unknown names cannot accidentally broadcast', () => {
  const room = {members:members()};
  assert.deepEqual(roomRecipients(room,'What do you think?'),room.members);
  assert.deepEqual(roomRecipients(room,'@bob please review this'),[room.members[1]]);
  assert.deepEqual(roomRecipients(room,'@alice and @BOB please compare'),room.members);
  assert.deepEqual(roomRecipients(room,'@all please compare'),room.members);
  assert.deepEqual(roomRecipients(room,'Review this',room.members[0].id),[room.members[0]]);
  assert.throws(()=>roomRecipients(room,'@missing answer'),/Unknown/);
  assert.throws(()=>roomRecipients(room,'@bob answer',room.members[0].id),/matching/);
  assert.throws(()=>roomRecipients(room,'x'.repeat(12001)),/12,000/);
});

test('shared transcripts include only selected public text, never reasoning or tool output', () => {
  const room = {members:members(),messages:[{id:'one',role:'user',text:'Question',createdAt:'today'},{id:'two',role:'assistant',memberID:'missing',text:'Answer',createdAt:'today'}]};
  assert.equal(roomTranscript(room,['two']).includes('Question'),false);
  assert.throws(()=>roomTranscript(room,['unknown']),/existing/);
  const messages = [{info:{role:'assistant'},parts:[{type:'reasoning',text:'SECRET'},{type:'tool',text:'SECRET'},{type:'text',text:'Public answer'}]}, {info:{role:'user',queued:true},parts:[{type:'text',text:'Queued'}]}];
  assert.equal(conversationText(messages),'Agent: Public answer');
  assert.match(recentContext('a'.repeat(70000)),/Earlier context omitted/);
  const research=agentConfig({discussion:true,instructions:'Context',repositories:['/research-repo'],mcp:{jira:{type:'remote',url:'https://example.test/mcp'}}});
  assert.equal(research.agent.discussion.steps,undefined);
  assert.equal(research.agent.discussion.permission.webfetch,'allow');
  assert.equal(research.agent.discussion.permission.read['*.env'],'ask');
  assert.equal(research.agent.discussion.permission['*'],'ask');
  assert.equal(research.agent.discussion.permission.edit,'deny');
  assert.equal(research.agent.discussion.permission.task,'deny');
  assert(research.mcp.jira);
  assert.match(research.agent.discussion.prompt,/research-repo/);
  assert.equal(research.agent.discussion.permission.external_directory['/research-repo/*'],'allow');
});

async function fixture() {
  const store = new Store(await mkdtemp(path.join(os.tmpdir(),'desk-room-'))); await store.load();
  store.data.sessions = structuredClone(sources);
  const states = new Map(), prompts = [], sent = [], removed = [];
  const actions = {
    async fork(source,roomID) { const session = {id:`copy-${source.id}`,nativeID:`native-${source.id}`,discussionRoomID:roomID}; states.set(session.id,{activity:'idle',messages:[]}); return session; },
    async state(session) { return states.get(session.id) || {activity:'done',messages:[{info:{id:'fresh',role:'user'},parts:[{type:'text',text:'Fresh source context'}]}]}; },
    async send(session,text) { prompts.push({id:session.id,text}); const old=states.get(session.id); states.set(session.id,{activity:'done',messages:[...old.messages,{info:{id:`reply-${prompts.length}`,role:'assistant'},parts:[{type:'text',text:`Opinion ${session.id}`}]}]}); },
    async deliver(source,text) { sent.push({id:source.id,text}); return {queued:true}; },
    async stop() {}, async remove(session) { removed.push(session.id); }
  };
  return {store,states,prompts,sent,removed,actions,rooms:new DiscussionRooms(store,actions)};
}

test('a parallel round uses an independent snapshot and originals change only on explicit export', async () => {
  const f=await fixture(); const room=await f.rooms.create('Release planning',[{sourceID:'s1'},{sourceID:'s2'}]);
  assert.equal(f.store.data.sessions.filter(s=>s.discussionRoomID).length,2);
  await f.rooms.ask(room.id,'Compare the options'); await f.rooms.running.get(room.id)?.promise;
  assert.equal(room.status,'done'); assert.equal(f.prompts.length,2);
  assert(!f.prompts[1].text.includes('Opinion copy-s1')); assert.equal(f.sent.length,0);
  const selected=room.messages.find(entry=>entry.role==='assistant');
  const preview=await f.rooms.preview(room.id,room.members[0].id,'export',[selected.id]);
  assert(!preview.includes('Compare the options'));
  const result=await f.rooms.sync(room.id,room.members[0].id,'export',preview);
  assert.equal(result.queued,true); assert.equal(f.sent[0].id,'s1'); assert.match(f.sent[0].text,/Release planning/);
  const imported=await f.rooms.preview(room.id,room.members[1].id,'import');
  await f.rooms.sync(room.id,room.members[1].id,'import',imported);
  assert.equal(room.messages.at(-1).role,'context');
  await f.rooms.ask(room.id,'@bob what changed?'); await f.rooms.running.get(room.id)?.promise;
  assert.equal(f.prompts.length,3); assert.match(f.prompts.at(-1).text,/Fresh source context/); assert.match(f.prompts.at(-1).text,/Opinion copy-s1/);
  await f.rooms.ask(room.id,'@bob summarize the decision'); await f.rooms.running.get(room.id)?.promise;
  assert.equal(f.prompts.at(-1).text.includes('Compare the options'),false);
  const reopened=new Store(f.store.directory); await reopened.load(); assert.equal(reopened.data.rooms[0].members[0].name,'alice');
  await f.rooms.remove(room.id); assert.equal(f.store.data.rooms.length,0); assert.deepEqual(f.removed,['copy-s1','copy-s2']);
  assert.equal(f.store.data.sessions.filter(s=>!s.discussionRoomID).length,3);
});

test('failure in one participant does not suppress the other; stop interrupts every active participant', async () => {
  const f=await fixture(); const room=await f.rooms.create('Failure handling',[{sourceID:'s1'},{sourceID:'s2'}]);
  const original=f.actions.send; f.actions.send=async(session,text)=>{if(session.id==='copy-s1')throw new Error('Provider failed');return original(session,text);};
  await f.rooms.ask(room.id,'Compare'); await f.rooms.running.get(room.id)?.promise;
  assert.equal(room.status,'error'); assert.equal(room.messages[1].error,'Provider failed'); assert.equal(room.messages[2].status,'done');
  const releases=new Map(), stopped=[];
  let ready; const allStarted=new Promise(resolve=>ready=resolve);
  f.actions.send=async session=>{await new Promise(resolve=>{releases.set(session.id,resolve);if(releases.size===2)ready();});};
  f.actions.stop=async session=>{stopped.push(session.id);releases.get(session.id)?.();};
  await f.rooms.ask(room.id,'Another round'); await allStarted;
  await assert.rejects(f.rooms.ask(room.id,'Concurrent round'),/finish/);
  await assert.rejects(f.rooms.remove(room.id),/Stop/);
  await f.rooms.stop(room.id); assert.equal(room.status,'interrupted');
  assert(stopped.includes('copy-s1') && stopped.includes('copy-s2'));
  assert(room.messages.slice(-2).every(entry=>entry.status==='interrupted'));

});

test('startup interrupts unfinished rooms and creation failure cleans up private copies', async () => {
  const f=await fixture(); const room=await f.rooms.create('Recovery',[{sourceID:'s1'},{sourceID:'s2'}]);
  room.status='working'; room.messages.push({role:'assistant',status:'working'}); await f.store.save();
  const reopened=new Store(f.store.directory); await reopened.load(); assert.equal(reopened.data.rooms[0].status,'interrupted'); assert.equal(reopened.data.rooms[0].messages[0].status,'interrupted');
  const original=f.actions.fork; f.actions.fork=async(source,...args)=>{if(source.id==='s2')throw new Error('Busy');return original(source,...args);};
  await assert.rejects(f.rooms.create('Not created',[{sourceID:'s1'},{sourceID:'s2'}]),/Busy/);
  assert.equal(f.store.data.rooms.length,1); assert.equal(f.removed.length,1);
});


test('an unsuccessful context save does not leave an imported message or sync timestamp behind', async () => {
  const f=await fixture(); const room=await f.rooms.create('Save protection',[{sourceID:'s1'},{sourceID:'s2'}]);
  const before=room.members[0].lastImportedAt;
  f.store.save=async()=>{throw new Error('Disk unavailable');};
  await assert.rejects(f.rooms.sync(room.id,room.members[0].id,'import','New context'),/Disk unavailable/);
  assert.equal(room.messages.length,0); assert.equal(room.members[0].lastImportedAt,before);
});


test('large imported context cannot push the current question out of a participant prompt', () => {
  const room={title:'Large context',members:members(),messages:[{id:'q',role:'user',text:'What should we release?',createdAt:'today'},{id:'context',role:'context',text:'x'.repeat(90000),createdAt:'today'}]};
  const prompt=roomPrompt(room,room.members[0]);
  assert.match(prompt,/Current room question: What should we release\?/);
  assert.match(prompt,/Earlier context omitted/);
  assert(prompt.length<100000);
});


test('all participants start before any reply completes and use the exact same pre-round snapshot', {timeout:3000}, async () => {
  const f=await fixture(); const room=await f.rooms.create('Parallel proof',[{sourceID:'s1'},{sourceID:'s2'}]);
  const releases=new Map();let ready;const started=new Promise(resolve=>ready=resolve);
  const send=f.actions.send;
  f.actions.send=async(session,text)=>{await new Promise(resolve=>{releases.set(session.id,resolve);if(releases.size===2)ready();});await send(session,text);};
  await f.rooms.ask(room.id,'Independent opinions');await started;
  assert.equal(room.messages.filter(entry=>entry.status==='working').length,2);
  await f.rooms.sync(room.id,room.members[0].id,'import','CONTEXT_ADDED_DURING_ROUND');
  for(const release of releases.values())release();
  await f.rooms.running.get(room.id)?.promise;
  assert(f.prompts.every(prompt=>!prompt.text.includes('CONTEXT_ADDED_DURING_ROUND') && !prompt.text.includes('Opinion copy-')));
  f.actions.send=send;
  await f.rooms.ask(room.id,'Compare the previous views');await f.rooms.running.get(room.id)?.promise;
  assert(f.prompts.slice(-2).every(prompt=>prompt.text.includes('CONTEXT_ADDED_DURING_ROUND') && prompt.text.includes('Opinion copy-s1') && prompt.text.includes('Opinion copy-s2')));
});

test('a tool approval stays attached to its participant while another finishes independently', {timeout:3000}, async t => {
  const f=await fixture();const room=await f.rooms.create('Research approval',[{sourceID:'s1'},{sourceID:'s2'}]);const send=f.actions.send;
  t.after(()=>f.rooms.stop(room.id));
  f.actions.send=async(session,text)=>{if(session.id==='copy-s1')f.states.set(session.id,{activity:'waiting',messages:[],permissions:[{id:'approval',sessionID:'native-s1',patterns:['curl https://example.test']}],questions:[]});else await send(session,text);};
  await f.rooms.ask(room.id,'Check live evidence');
  for(let n=0;n<100&&(!f.rooms.state(room.id).requests.length || room.messages[2]?.status!=='done');n++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(f.rooms.state(room.id).requests[0].memberID,room.members[0].id);
  assert.equal(room.messages[1].status,'waiting');assert.equal(room.messages[2].status,'done');assert.equal(f.rooms.summaries()[0].needsResponse,true);
  f.states.set('copy-s1',{activity:'done',messages:[{info:{id:'researched',role:'assistant'},parts:[{type:'text',text:'Live evidence checked'}]}],permissions:[],questions:[]});
  await f.rooms.running.get(room.id)?.promise;
  assert.equal(room.status,'done');assert.deepEqual(f.rooms.state(room.id).requests,[]);
});
