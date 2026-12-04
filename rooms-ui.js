let selectedRoom = null;
let activeRoom = null;
let roomPollTimer;
let roomSignature = '';
let roomSubmitting = false;
let roomSyncDirection = null;
let roomSyncIDs;
let roomSyncVersion = 0;
let roomEscapeTap = 0;
let roomRequestSignature = '';
let roomMenuTarget = null;
let roomDeleteTarget = null;
const roomSelections = new Map();
const nickDefaults = ['alice', 'bob', 'charlie', 'dave', 'eve', 'frank', 'grace', 'heidi'];
function participantLabel(member) { return `${member.name} - ${member.sourceTitle}`; }
function roomError(id, error) { $(id).textContent = errorText(error); $(id).hidden = false; }
function renderRoomList() {
  $('#rooms').replaceChildren();
  for (const room of workspace.rooms || []) {
    const row = element('div', undefined, 'room-row'); row.dataset.roomId = room.id;
    const choice = button('', () => selectRoom(room.id), `room-choice quiet${selectedRoom === room.id ? ' active' : ''}`);
    const state = element('span', room.needsResponse ? '⚠' : room.status === 'working' ? '◌' : room.status === 'error' ? '!' : '◈', 'room-list-state');
    if (room.status === 'working' && !room.needsResponse) state.classList.add('room-spinning');
    state.setAttribute('aria-label', room.needsResponse ? 'Needs your response' : room.status);
    choice.append(state, element('span', room.title)); choice.title = room.title;
    const menuButton = button('⋮', () => {
      if (roomMenuTarget?.id === room.id) { closeRoomMenu(true); return; }
      const bounds = menuButton.getBoundingClientRect(); openRoomMenu(room.id, menuButton, bounds.right, bounds.bottom);
    }, 'room-menu-toggle icon');
    menuButton.setAttribute('aria-label', `Room options for ${room.title}`);
    menuButton.setAttribute('aria-haspopup', 'menu'); menuButton.setAttribute('aria-controls', 'room-context-menu');
    menuButton.setAttribute('aria-expanded', String(roomMenuTarget?.id === room.id));
    if (roomMenuTarget?.id === room.id) roomMenuTarget.trigger = menuButton;
    choice.oncontextmenu = event => { event.preventDefault(); openRoomMenu(room.id, menuButton, event.clientX, event.clientY); };
    choice.onkeydown = event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault(); const bounds = menuButton.getBoundingClientRect(); openRoomMenu(room.id, menuButton, bounds.right, bounds.bottom);
      }
    };
    row.append(choice, menuButton); $('#rooms').append(row);
  }
  if (!workspace.rooms?.length) $('#rooms').append(element('p', 'Bring sessions together', 'room-empty muted'));
  updateRoomMenu();
}
function closeRoomMenu(restoreFocus = false) {
  const target = roomMenuTarget; roomMenuTarget = null;
  if ($('#room-context-menu').matches(':popover-open')) $('#room-context-menu').hidePopover();
  target?.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && target?.trigger.isConnected) target.trigger.focus();
}
function updateRoomMenu() {
  if (!roomMenuTarget) return;
  const room = workspace.rooms?.find(room => room.id === roomMenuTarget.id);
  if (!room) { closeRoomMenu(); return; }
  $('#room-context-delete').disabled = room.status === 'working';
  $('#room-context-delete').title = room.status === 'working' ? 'Stop the round before deleting the room.' : 'Delete this room and its participant copies.';
}
function openRoomMenu(id, trigger, x, y) {
  closeSessionMenu(); closeAgentMenu(); closeRoomMenu();
  roomMenuTarget = {id, trigger}; updateRoomMenu();
  const menu = $('#room-context-menu'); menu.style.left = '0px'; menu.style.top = '0px'; menu.showPopover();
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x - bounds.width, window.innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
  trigger.setAttribute('aria-expanded', 'true'); menu.tabIndex = -1;
  (menu.querySelector('button:not(:disabled)') || menu).focus();
}
$('#room-context-menu').addEventListener('toggle', event => { if (event.newState === 'closed') closeRoomMenu(); });
$('#room-context-menu').onkeydown = event => {
  if (['Escape', 'Tab'].includes(event.key)) { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); } closeRoomMenu(true); }
  else if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) { event.preventDefault(); $('#room-context-menu button:not(:disabled)')?.focus(); }
};
$('#room-context-delete').onclick = () => { const id = roomMenuTarget?.id; closeRoomMenu(); if (id) openRoomDelete(id); };
function exitRoomView() {
  clearTimeout(roomPollTimer); selectedRoom = null; activeRoom = null;
  $('#discussion').hidden = true; document.body.classList.remove('discussion-open');
  renderRoomList();
}
async function selectRoom(id) {
  clearConversation(); renderSidebar(); clearTimeout(roomPollTimer);
  selectedRoom = id; activeRoom = null; roomSignature = ''; roomEscapeTap = 0; roomRequestSignature = '';
  $('#room-requests').replaceChildren();
  document.body.classList.add('discussion-open');
  $('#welcome').hidden = true; $('#discussion').hidden = false;
  $('#room-title').textContent = 'Opening discussion…';
  $('#room-messages').replaceChildren(); $('#room-members').replaceChildren();
  $('#room-prompt').value = ''; hideRoomMentions();
  renderRoomList(); await pollRoom(id);
  $('#room-prompt').focus();
}
async function pollRoom(id) {
  clearTimeout(roomPollTimer);
  try {
    const room = await api.roomState(id);
    if (selectedRoom !== id) return;
    activeRoom = room;
    const {messages, requests, ...summary} = room;
    workspace.rooms = (workspace.rooms || []).map(item => item.id === id ? summary : item);
    renderRoomList();
    const signature = JSON.stringify(room);
    if (signature !== roomSignature) { renderRoom(room); roomSignature = signature; }
  } catch (error) { if (selectedRoom === id) notice(error); }
  if (selectedRoom === id) roomPollTimer = setTimeout(() => pollRoom(id), 800);
}
function renderRoom(room) {
  $('#room-title').textContent = room.title;
  $('#room-status').textContent = room.requests?.some(request => request.permissions.length || request.questions.length) ? 'Needs your response' : ({idle:'Ready', working:'Discussing', done:'Round finished', interrupted:'Stopped', error:'Needs attention'})[room.status] || room.status;
  $('#room-members').replaceChildren();
  const previous = $('#room-target').value;
  $('#room-target').replaceChildren(new Option('Everyone', 'all'));
  for (const member of room.members) {
    const chip = element('div', undefined, 'room-member'); chip.dataset.color = member.color;
    const mention = button(participantLabel(member), () => {
      $('#room-target').value = 'all';
      const prompt = $('#room-prompt'); prompt.value += `${prompt.value && !/\s$/.test(prompt.value) ? ' ' : ''}@${member.handle} `; prompt.focus();
    }, 'quiet room-nick');
    const original = button('↗', async () => { await refresh(); if (!workspace.sessions.some(session => session.id === member.sourceID)) throw new Error('The original session is no longer available.'); await selectSession(member.sourceID); }, 'quiet room-source');
    original.setAttribute('aria-label', `Open original session: ${member.sourceTitle}`);
    mention.title = `Mention @${member.handle}`;
    original.title = `Open original session. Context last imported ${new Date(member.lastImportedAt).toLocaleString()}`;
    original.disabled = !workspace.sessions.some(session => session.id === member.sourceID);
    chip.append(mention, original); $('#room-members').append(chip);
    $('#room-target').add(new Option(participantLabel(member), member.id));
  }
  if ([...$('#room-target').options].some(option => option.value === previous)) $('#room-target').value = previous;
  const scroller = $('#room-messages'), top = scroller.scrollTop;
  const atBottom = scroller.scrollHeight - top - scroller.clientHeight < 40;
  const openTools = new Set([...scroller.querySelectorAll('details.room-tool[open]')].map(node => node.dataset.roomToolId));
  scroller.replaceChildren();
  const selected = roomSelections.get(room.id) || new Set(); roomSelections.set(room.id, selected);
  if (!room.messages.length) scroller.append(element('p', 'Ask everyone, or mention a participant by nick to hear their view.', 'room-empty-state muted'));
  for (const entry of room.messages) {
    const member = room.members.find(member => member.id === entry.memberID);
    const article = element('article', undefined, `room-message room-role-${entry.role}`); article.dataset.entryId = entry.id;
    if (member) article.dataset.color = member.color;
    const heading = element('div', undefined, 'room-message-heading');
    const check = document.createElement('input'); check.type = 'checkbox'; check.className = 'room-message-select'; check.checked = selected.has(entry.id);
    check.setAttribute('aria-label', 'Select message to share');
    check.onchange = () => { if (check.checked) selected.add(entry.id); else selected.delete(entry.id); };
    const name = entry.role === 'user' ? 'You' : participantLabel(member);
    heading.append(check, element('strong', entry.role === 'context' ? `Context from ${name}` : name), element('time', new Date(entry.createdAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}), 'muted'));
    article.append(heading);
    if (entry.text) {
      roomLinkSession = member?.sessionID || room.members[0].sessionID;
      try { article.append(markdownText(entry.text, 'room-message-text')); } finally { roomLinkSession = null; }
    }
    for (const [toolIndex, tool] of (entry.tools || []).entries()) {
      const details = element('details', undefined, 'room-tool');
      details.dataset.roomToolId = `${entry.id}:${tool.id || toolIndex}`; details.open = openTools.has(details.dataset.roomToolId);
      details.append(element('summary', `${tool.tool} · ${tool.status}`), element('pre', tool.input));
      if (tool.output) details.append(element('pre', tool.output));
      article.append(details);
    }
    if (entry.status === 'waiting') article.append(element('p', 'Waiting for your response below…', 'muted'));
    else if (entry.status === 'working') article.append(element('p', entry.tools?.length ? 'Researching…' : 'Preparing a response…', 'muted'));
    if (entry.status === 'interrupted') article.append(element('p', 'Response stopped.', 'muted'));
    if (entry.error) article.append(element('p', entry.error, 'danger'));
    scroller.append(article);
  }
  if (room.error) scroller.append(element('p', room.error, 'danger'));
  scroller.scrollTop = atBottom ? scroller.scrollHeight : top;
  renderRoomRequests(room);
  roomControls();
}
function renderRoomRequests(room) {
  const signature = JSON.stringify([room.id, room.requests]);
  if (signature === roomRequestSignature) return;
  roomRequestSignature = signature;
  const container = $('#room-requests'); container.replaceChildren();
  for (const request of room.requests || []) {
    if (!request.permissions.length && !request.questions.length) continue;
    const member = room.members.find(member => member.id === request.memberID);
    const group = element('section', undefined, 'room-participant-requests'); group.dataset.color = member.color; group.dataset.memberId = member.id;
    group.append(element('strong', participantLabel(member), 'room-request-name'));
    const cards = element('div');
    renderRequests(request.permissions, request.questions, request.sessionID, cards, () => { roomRequestSignature = ''; run(() => pollRoom(room.id)); }, false);
    group.append(cards); container.append(group);
  }
}
function roomControls() {
  const working = activeRoom?.status === 'working';
  $('#room-send').disabled = roomSubmitting || working || !activeRoom;
  $('#room-stop').hidden = !working; $('#room-delete').disabled = working;
  $('#room-import').disabled = !activeRoom;
  $('#room-export').disabled = !activeRoom?.messages.some(entry => entry.text);
}
$('#new-room').onclick = () => run(async () => {
  await refresh(); $('#room-name').value = ''; $('#room-create-error').hidden = true;
  $('#room-candidates').replaceChildren();
  workspace.sessions.filter(session => !session.archived).forEach((session, index) => {
    const row = element('div', undefined, 'room-candidate'); row.dataset.sourceId = session.id;
    const label = element('label'); const check = document.createElement('input'); check.type = 'checkbox'; check.className = 'room-candidate-check';
    label.append(check, document.createTextNode(session.title));
    const nick = document.createElement('input'); nick.className = 'room-candidate-nick'; nick.value = nickDefaults[index % nickDefaults.length] + (index >= nickDefaults.length ? `-${Math.floor(index / nickDefaults.length) + 1}` : ''); nick.maxLength = 32;
    nick.setAttribute('aria-label', `Nick for ${session.title}`); nick.placeholder = 'Nick';
    row.append(label, nick); $('#room-candidates').append(row);
  });
  $('#room-dialog').showModal(); $('#room-name').focus();
});
for (const id of ['close-room', 'cancel-room']) $('#' + id).onclick = () => $('#room-dialog').close();
$('#room-form').onsubmit = async event => {
  event.preventDefault(); const submit = $('#create-room'); if (submit.disabled) return;
  submit.disabled = true; $('#room-create-error').hidden = true;
  try {
    const members = [...document.querySelectorAll('#room-candidates .room-candidate')].filter(row => row.querySelector('input[type="checkbox"]').checked)
      .map(row => ({sourceID:row.dataset.sourceId, name:row.querySelector('.room-candidate-nick').value}));
    const room = await api.createRoom($('#room-name').value, members);
    $('#room-dialog').close(); await refresh(); await selectRoom(room.id);
  } catch (error) { roomError('#room-create-error', error); }
  finally { submit.disabled = false; }
};
$('#room-composer').onsubmit = async event => {
  event.preventDefault(); if (!activeRoom || roomSubmitting || activeRoom.status === 'working') return;
  const id = selectedRoom, text = $('#room-prompt').value, target = $('#room-target').value;
  roomSubmitting = true; roomControls(); hideRoomMentions();
  try { await api.askRoom(id, text, target); if (selectedRoom === id) { $('#room-prompt').value = ''; await pollRoom(id); } }
  catch (error) { notice(error); }
  finally { roomSubmitting = false; roomControls(); }
};
$('#room-stop').onclick = () => run(async () => { const id = selectedRoom; await api.stopRoom(id); if (selectedRoom === id) await pollRoom(id); });
let roomMentionMatch = null;
let roomMentionIndex = 0;
function hideRoomMentions() { $('#room-mentions').hidden = true; $('#room-prompt').setAttribute('aria-expanded', 'false'); $('#room-prompt').removeAttribute('aria-activedescendant'); roomMentionMatch = null; }
function chooseRoomMention(handle) {
  if (!roomMentionMatch) return;
  const prompt = $('#room-prompt'), end = prompt.selectionStart, start = end - roomMentionMatch[0].length + roomMentionMatch[1].length;
  prompt.setRangeText(`@${handle} `, start, end, 'end'); hideRoomMentions(); prompt.focus();
}
function renderRoomMentions() {
  const prompt = $('#room-prompt');
  roomMentionMatch = prompt.value.slice(0, prompt.selectionStart).match(/(^|\s)@([a-z0-9-]*)$/i);
  if (!roomMentionMatch || !activeRoom) { hideRoomMentions(); return; }
  const matches = activeRoom.members.filter(member => member.handle.startsWith(roomMentionMatch[2].toLowerCase()));
  if (!matches.length) { hideRoomMentions(); return; }
  roomMentionIndex = Math.min(roomMentionIndex, matches.length - 1);
  const list = $('#room-mentions'); list.replaceChildren();
  matches.forEach((member, index) => {
    const option = button(`@${member.handle} - ${member.sourceTitle}`, () => chooseRoomMention(member.handle), 'room-mention quiet');
    option.id = `room-mention-${index}`; option.dataset.color = member.color; option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(index === roomMentionIndex));
    option.onmousedown = event => event.preventDefault(); list.append(option);
  });
  list.hidden = false; prompt.setAttribute('aria-expanded', 'true'); prompt.setAttribute('aria-activedescendant', `room-mention-${roomMentionIndex}`);
}
$('#room-prompt').addEventListener('input', () => { roomMentionIndex = 0; renderRoomMentions(); });
$('#room-prompt').addEventListener('click', renderRoomMentions);
$('#room-prompt').addEventListener('blur', hideRoomMentions);
$('#room-prompt').addEventListener('keydown', event => {
  const options = [...$('#room-mentions').children];
  if (!$('#room-mentions').hidden && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
    event.preventDefault(); event.stopPropagation();
    if (event.key === 'Escape') hideRoomMentions();
    else if (['Enter', 'Tab'].includes(event.key)) options[roomMentionIndex].click();
    else { roomMentionIndex = (roomMentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length; renderRoomMentions(); }
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('#room-composer').requestSubmit(); }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') { roomEscapeTap = 0; return; }
  if (event.repeat) return;
  if (!selectedRoom || event.defaultPrevented || event.key !== 'Escape' || $('dialog[open], [popover="auto"]:popover-open') || activeRoom?.status !== 'working') return;
  event.preventDefault();
  if (Date.now() - roomEscapeTap < 800) { roomEscapeTap = 0; $('#room-stop').click(); }
  else roomEscapeTap = Date.now();
});
async function openRoomSync(direction) {
  roomSyncDirection = direction; roomSyncIDs = [...(roomSelections.get(selectedRoom) || [])];
  $('#room-sync-member').replaceChildren(...activeRoom.members.map(member => new Option(participantLabel(member), member.id)));
  $('#room-sync-title').textContent = direction === 'import' ? 'Refresh from original session' : 'Send to original session';
  $('#room-sync-help').textContent = direction === 'import'
    ? 'Review a recent snapshot of the original conversation. It is added to the room for all participants to use in their next answers. No model is run by importing.'
    : `${roomSyncIDs.length ? 'Selected messages' : 'The discussion'} will be sent as a new message. Edit this text to share only an excerpt. This runs the original agent, or joins its queue if it is busy.`;
  $('#confirm-room-sync').textContent = direction === 'import' ? 'Add context to room' : 'Send to original';
  $('#room-sync-dialog').dataset.roomId = selectedRoom;
  $('#room-sync-dialog').showModal(); await previewRoomSync();
}
async function previewRoomSync() {
  const version = ++roomSyncVersion;
  $('#confirm-room-sync').disabled = true; $('#room-sync-error').hidden = true; $('#room-sync-text').value = '';
  try {
    const text = await api.previewRoomSync($('#room-sync-dialog').dataset.roomId, $('#room-sync-member').value, roomSyncDirection, roomSyncIDs.length ? roomSyncIDs : undefined);
    if (version !== roomSyncVersion) return;
    $('#room-sync-text').value = text; $('#confirm-room-sync').disabled = false;
  } catch (error) { if (version === roomSyncVersion) roomError('#room-sync-error', error); }
}
$('#room-export').onclick = () => run(() => openRoomSync('export'));
$('#room-import').onclick = () => run(() => openRoomSync('import'));
$('#room-sync-member').onchange = () => run(previewRoomSync);
for (const id of ['close-room-sync', 'cancel-room-sync']) $('#' + id).onclick = () => { roomSyncVersion++; $('#room-sync-dialog').close(); };
$('#room-sync-form').onsubmit = async event => {
  event.preventDefault(); if ($('#confirm-room-sync').disabled) return;
  $('#confirm-room-sync').disabled = true;
  const id = $('#room-sync-dialog').dataset.roomId;
  try {
    const result = await api.syncRoom(id, $('#room-sync-member').value, roomSyncDirection, $('#room-sync-text').value);
    $('#room-sync-dialog').close(); if (selectedRoom === id) await pollRoom(id);
    if (roomSyncDirection === 'export') notice(result.queued ? 'Context queued in the original session.' : 'Context sent to the original session.');
  } catch (error) { roomError('#room-sync-error', error); }
  finally { $('#confirm-room-sync').disabled = false; }
};
function openRoomDelete(id) {
  const room = workspace.rooms?.find(room => room.id === id);
  if (!room) return;
  roomDeleteTarget = id; $('#room-delete-title').textContent = `Delete room “${room.title}”?`;
  $('#room-delete-dialog').showModal();
}
$('#room-delete').onclick = () => openRoomDelete(selectedRoom);
$('#cancel-room-delete').onclick = () => $('#room-delete-dialog').close();
$('#room-delete-dialog').addEventListener('close', () => { roomDeleteTarget = null; });
$('#confirm-room-delete').onclick = () => run(async () => {
  const submit = $('#confirm-room-delete'), id = roomDeleteTarget; if (submit.disabled || !id) return; submit.disabled = true;
  try {
    await api.deleteRoom(id); $('#room-delete-dialog').close(); roomSelections.delete(id);
    if (selectedRoom === id) { exitRoomView(); clearConversation(); }
    await refresh();
  } finally { submit.disabled = false; }
});
