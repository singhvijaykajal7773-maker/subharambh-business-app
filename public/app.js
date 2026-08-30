// ===================== STATE =====================
let TOKEN = localStorage.getItem('sai_token') || null;
let ME = null;
let socket = null;
let CHATS = [];
let ACTIVE_CHAT_ID = null;
let ONLINE_IDS = new Set();
let TYPING_TIMEOUT = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

function api(path, options = {}) {
  const headers = options.headers || {};
  if (TOKEN) headers['Authorization'] = `Bearer ${TOKEN}`;
  if (!(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  return fetch(`/api${path}`, { ...options, headers })
    .then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Request failed');
      return data;
    });
}

function initials(name) {
  if (!name) return '?';
  return name.trim().split(/\s+/).slice(0, 2).map(w => w[0].toUpperCase()).join('');
}

function fmtTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function showError(msg) {
  const el = $('#auth-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}
function clearError() { $('#auth-error').classList.add('hidden'); }

// ===================== AUTH FLOW =====================
let currentPhone = null;

$('#btn-request-otp').addEventListener('click', async () => {
  clearError();
  const phone = $('#input-phone').value.trim();
  if (!phone) return showError('Enter your phone number');
  try {
    const res = await api('/auth/request-otp', { method: 'POST', body: JSON.stringify({ phone }) });
    currentPhone = phone;
    $('#step-phone').classList.add('hidden');
    $('#step-otp').classList.remove('hidden');
    $('#demo-otp-hint').textContent = res.demoOtp
      ? `Demo mode: your OTP is ${res.demoOtp} (no SMS sent)`
      : 'OTP sent to your phone';
  } catch (e) { showError(e.message); }
});

$('#link-back-phone').addEventListener('click', (e) => {
  e.preventDefault();
  $('#step-otp').classList.add('hidden');
  $('#step-phone').classList.remove('hidden');
  clearError();
});

$('#btn-verify-otp').addEventListener('click', async () => {
  clearError();
  const otp = $('#input-otp').value.trim();
  if (!otp) return showError('Enter the OTP');
  try {
    const res = await api('/auth/verify-otp', { method: 'POST', body: JSON.stringify({ phone: currentPhone, otp }) });
    if (res.status === 'login') {
      loginSuccess(res.token, res.user);
    } else {
      $('#step-otp').classList.add('hidden');
      $('#step-profile').classList.remove('hidden');
      $('#step-profile').dataset.tempToken = res.tempToken;
    }
  } catch (e) { showError(e.message); }
});

$('#btn-complete-profile').addEventListener('click', async () => {
  clearError();
  const tempToken = $('#step-profile').dataset.tempToken;
  const name = $('#input-name').value.trim();
  const username = $('#input-username').value.trim();
  const password = $('#input-password').value;
  if (!name || !username || !password) return showError('All fields are required');
  try {
    const res = await api('/auth/complete-profile', { method: 'POST', body: JSON.stringify({ tempToken, name, username, password }) });
    loginSuccess(res.token, res.user);
  } catch (e) { showError(e.message); }
});

$('#link-password-login').addEventListener('click', (e) => {
  e.preventDefault();
  $('#step-phone').classList.add('hidden');
  $('#step-password').classList.remove('hidden');
  clearError();
});
$('#link-back-phone-2').addEventListener('click', (e) => {
  e.preventDefault();
  $('#step-password').classList.add('hidden');
  $('#step-phone').classList.remove('hidden');
  clearError();
});
$('#btn-login-password').addEventListener('click', async () => {
  clearError();
  const username = $('#input-login-username').value.trim();
  const password = $('#input-login-password').value;
  if (!username || !password) return showError('Enter username and password');
  try {
    const res = await api('/auth/login-password', { method: 'POST', body: JSON.stringify({ username, password }) });
    loginSuccess(res.token, res.user);
  } catch (e) { showError(e.message); }
});

function loginSuccess(token, user) {
  TOKEN = token;
  ME = user;
  localStorage.setItem('sai_token', token);
  $('#auth-screen').classList.add('hidden');
  $('#app-screen').classList.remove('hidden');
  connectSocket();
  loadChats();
  hydrateSettings();
}

$('#btn-logout').addEventListener('click', () => {
  localStorage.removeItem('sai_token');
  if (socket) socket.disconnect();
  location.reload();
});

// ===================== BOOTSTRAP (existing session) =====================
async function bootstrap() {
  if (!TOKEN) return;
  try {
    const res = await api('/auth/me');
    ME = res.user;
    $('#auth-screen').classList.add('hidden');
    $('#app-screen').classList.remove('hidden');
    connectSocket();
    loadChats();
    hydrateSettings();
  } catch (e) {
    localStorage.removeItem('sai_token');
    TOKEN = null;
  }
}
bootstrap();

// ===================== SOCKET =====================
function connectSocket() {
  socket = io({ auth: { token: TOKEN } });

  socket.on('message:new', (msg) => {
    if (msg.chatId === ACTIVE_CHAT_ID) {
      renderMessage(msg);
      scrollMessagesToBottom();
      socket.emit('message:read', { chatId: msg.chatId, messageIds: [msg.id] });
    }
    loadChats();
  });

  socket.on('message:typing', ({ chatId, userId }) => {
    if (chatId === ACTIVE_CHAT_ID && userId !== ME.id) {
      $('#typing-indicator').textContent = 'typing…';
      $('#typing-indicator').classList.remove('hidden');
      clearTimeout(TYPING_TIMEOUT);
      TYPING_TIMEOUT = setTimeout(() => $('#typing-indicator').classList.add('hidden'), 2000);
    }
  });

  socket.on('message:reacted', ({ messageId, reactions }) => {
    const el = document.querySelector(`[data-msg-id="${messageId}"] .reactions`);
    if (el) el.textContent = formatReactions(reactions);
  });

  socket.on('message:edited', ({ messageId, text }) => {
    const el = document.querySelector(`[data-msg-id="${messageId}"] .msg-text`);
    if (el) el.textContent = text;
  });

  socket.on('message:deletedForEveryone', ({ messageId }) => {
    const el = document.querySelector(`[data-msg-id="${messageId}"]`);
    if (el) el.querySelector('.msg-text')?.replaceWith(Object.assign(document.createElement('span'), { className: 'msg-text', textContent: '🚫 This message was deleted' }));
  });

  socket.on('presence:online', ({ userId }) => { ONLINE_IDS.add(userId); updateSubtitle(); });
  socket.on('presence:offline', ({ userId }) => { ONLINE_IDS.delete(userId); updateSubtitle(); });

  socket.on('chat:new', () => loadChats());
  socket.on('chat:updated', () => { loadChats(); if (ACTIVE_CHAT_ID) openChat(ACTIVE_CHAT_ID); });
  socket.on('chat:removed', ({ chatId }) => {
    if (chatId === ACTIVE_CHAT_ID) {
      ACTIVE_CHAT_ID = null;
      $('#chat-active').classList.add('hidden');
      $('#chat-empty').classList.remove('hidden');
    }
    loadChats();
  });

  socket.on('status:new', () => loadStatuses());

  socket.on('error:message', (e) => alert(e.error));
}

// ===================== TABS =====================
$$('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.tab-btn').forEach(b => b.classList.remove('active'));
    $$('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    $(`#tab-${btn.dataset.tab}`).classList.add('active');
    if (btn.dataset.tab === 'status') loadStatuses();
    if (btn.dataset.tab === 'contacts') loadContacts();
  });
});

// ===================== CHATS LIST =====================
async function loadChats() {
  const res = await api('/chats');
  CHATS = res.chats;
  renderChatList();
}

function renderChatList() {
  const list = $('#chat-list');
  list.innerHTML = '';
  if (CHATS.length === 0) {
    list.innerHTML = '<p style="padding:16px;color:#6b7280;font-size:13px;">No chats yet. Go to Contacts to start one.</p>';
    return;
  }
  CHATS.forEach(chat => {
    const item = document.createElement('div');
    item.className = 'list-item' + (chat.id === ACTIVE_CHAT_ID ? ' active' : '');
    const lastText = chat.lastMessage
      ? (chat.lastMessage.mediaUrl ? '📎 Attachment' : chat.lastMessage.text)
      : (chat.type === 'group' ? 'Group created' : 'Say hello 👋');
    item.innerHTML = `
      <div class="avatar-sm">${initials(chat.name)}</div>
      <div class="list-item-text">
        <div class="list-item-name">${escapeHtml(chat.name || 'Unnamed')}</div>
        <div class="list-item-sub">${escapeHtml(lastText || '')}</div>
      </div>
      ${chat.unreadCount > 0 ? `<div class="unread-badge">${chat.unreadCount}</div>` : ''}
    `;
    item.addEventListener('click', () => openChat(chat.id));
    list.appendChild(item);
  });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}

// ===================== ACTIVE CHAT =====================
async function openChat(chatId) {
  ACTIVE_CHAT_ID = chatId;
  renderChatList();
  const res = await api(`/chats/${chatId}`);
  const chat = res.chat;

  $('#chat-empty').classList.add('hidden');
  $('#chat-active').classList.remove('hidden');
  $('#chat-window').classList.add('mobile-open');
  $('#chat-title').textContent = chat.name || 'Unnamed';
  $('#chat-avatar').textContent = initials(chat.name);
  $('#btn-group-info').classList.toggle('hidden', chat.type !== 'group');
  $('#btn-group-info').onclick = () => showGroupInfo(chat);
  updateSubtitle(chat);

  const msgsRes = await api(`/chats/${chatId}/messages?limit=100`);
  const container = $('#messages');
  container.innerHTML = '';
  msgsRes.messages.forEach(renderMessage);
  scrollMessagesToBottom();

  const unread = msgsRes.messages.filter(m => m.senderId !== ME.id && !m.readBy.includes(ME.id)).map(m => m.id);
  if (unread.length) socket.emit('message:read', { chatId, messageIds: unread });

  window.__currentChat = chat;
}

$('#btn-mobile-back').addEventListener('click', () => {
  $('#chat-window').classList.remove('mobile-open');
  $('#chat-active').classList.add('hidden');
  $('#chat-empty').classList.remove('hidden');
  ACTIVE_CHAT_ID = null;
  renderChatList();
});

function updateSubtitle(chat) {
  chat = chat || window.__currentChat;
  if (!chat || chat.id !== ACTIVE_CHAT_ID) return;
  if (chat.type === 'group') {
    $('#chat-subtitle').textContent = `${chat.memberIds.length} members`;
  } else {
    const otherId = chat.memberIds.find(id => id !== ME.id);
    $('#chat-subtitle').textContent = ONLINE_IDS.has(otherId) ? 'Online' : 'Offline';
  }
}

function renderMessage(msg) {
  const mine = msg.senderId === ME.id;
  const row = document.createElement('div');
  row.className = 'msg-row ' + (mine ? 'mine' : 'theirs');
  row.dataset.msgId = msg.id;

  let mediaHtml = '';
  if (msg.mediaUrl) {
    if (msg.mediaType === 'image') mediaHtml = `<img src="${msg.mediaUrl}" />`;
    else if (msg.mediaType === 'video') mediaHtml = `<video src="${msg.mediaUrl}" controls></video>`;
    else if (msg.mediaType === 'audio') mediaHtml = `<audio src="${msg.mediaUrl}" controls></audio>`;
    else mediaHtml = `<a class="doc-link" href="${msg.mediaUrl}" target="_blank">📄 Download file</a>`;
  }

  const sender = window.__currentChat?.type === 'group' && !mine
    ? `<span class="sender-name">${escapeHtml(getUserName(msg.senderId))}</span>` : '';

  row.innerHTML = `
    <div class="bubble">
      ${sender}
      <span class="msg-text">${escapeHtml(msg.text)}</span>
      ${mediaHtml}
      <span class="reactions">${formatReactions(msg.reactions)}</span>
      <div class="meta">${fmtTime(msg.createdAt)}${mine ? (msg.readBy.length > 1 ? ' ✓✓' : ' ✓') : ''}</div>
    </div>
  `;
  row.addEventListener('dblclick', () => {
    socket.emit('message:react', { messageId: msg.id, emoji: '❤️' });
  });
  $('#messages').appendChild(row);
}

function formatReactions(reactions) {
  if (!reactions) return '';
  const parts = Object.entries(reactions).filter(([, users]) => users.length > 0).map(([emoji, users]) => `${emoji}${users.length}`);
  return parts.join(' ');
}

function getUserName(userId) {
  if (userId === ME.id) return 'You';
  const chat = window.__currentChat;
  const member = chat?.members?.find(m => m.id === userId);
  return member ? member.name : 'Unknown';
}

function scrollMessagesToBottom() {
  const c = $('#messages');
  c.scrollTop = c.scrollHeight;
}

// ===================== COMPOSER =====================
$('#message-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendMessage();
  else if (ACTIVE_CHAT_ID) socket.emit('message:typing', { chatId: ACTIVE_CHAT_ID });
});
$('#btn-send').addEventListener('click', sendMessage);

function sendMessage() {
  const input = $('#message-input');
  const text = input.value.trim();
  if (!text || !ACTIVE_CHAT_ID) return;
  socket.emit('message:send', { chatId: ACTIVE_CHAT_ID, text });
  input.value = '';
}

$('#file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file || !ACTIVE_CHAT_ID) return;
  const form = new FormData();
  form.append('file', file);
  try {
    const res = await api('/upload', { method: 'POST', body: form });
    socket.emit('message:send', { chatId: ACTIVE_CHAT_ID, text: '', mediaUrl: res.url, mediaType: res.mediaType });
  } catch (err) {
    alert('Upload failed: ' + err.message);
  }
  e.target.value = '';
});

// ===================== CONTACTS =====================
async function loadContacts(q = '') {
  const res = await api(`/users?q=${encodeURIComponent(q)}`);
  const list = $('#contact-list');
  list.innerHTML = '';
  res.users.forEach(u => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="avatar-sm">${initials(u.name)}</div>
      <div class="list-item-text">
        <div class="list-item-name">${escapeHtml(u.name)}</div>
        <div class="list-item-sub">@${escapeHtml(u.username)}</div>
      </div>
    `;
    item.addEventListener('click', async () => {
      const res = await api('/chats/direct', { method: 'POST', body: JSON.stringify({ otherUserId: u.id }) });
      await loadChats();
      $$('.tab-btn')[0].click();
      openChat(res.chat.id);
    });
    list.appendChild(item);
  });
}
$('#contact-search').addEventListener('input', (e) => loadContacts(e.target.value));

// ===================== GROUPS =====================
$('#btn-new-group').addEventListener('click', async () => {
  const res = await api('/users');
  openModal(`
    <h3>New Group</h3>
    <input id="modal-group-name" type="text" placeholder="Group name" />
    <div id="modal-member-list">
      ${res.users.map(u => `
        <div class="checkbox-row">
          <input type="checkbox" value="${u.id}" id="member-${u.id}" />
          <label for="member-${u.id}">${escapeHtml(u.name)} (@${escapeHtml(u.username)})</label>
        </div>
      `).join('')}
    </div>
    <button id="modal-create-group" class="btn-primary" style="margin-top:14px;">Create Group</button>
  `);
  $('#modal-create-group').addEventListener('click', async () => {
    const name = $('#modal-group-name').value.trim();
    if (!name) return alert('Group name required');
    const memberIds = Array.from($('#modal-member-list').querySelectorAll('input:checked')).map(i => i.value);
    const cres = await api('/chats/group', { method: 'POST', body: JSON.stringify({ name, memberIds }) });
    closeModal();
    await loadChats();
    $$('.tab-btn')[0].click();
    openChat(cres.chat.id);
  });
});

function showGroupInfo(chat) {
  const isAdmin = chat.adminIds.includes(ME.id);
  const otherMembers = chat.members.filter(m => m.id !== ME.id);
  const memberRows = chat.members.map(m => `
    <div class="group-member-row">
      <div class="avatar-sm">${initials(m.name)}</div>
      <div class="list-item-text">
        <div class="list-item-name">${escapeHtml(m.name)}${m.id === ME.id ? ' (You)' : ''} ${chat.adminIds.includes(m.id) ? '<span class="admin-badge">ADMIN</span>' : ''}</div>
        <div class="list-item-sub">@${escapeHtml(m.username)}</div>
      </div>
      ${isAdmin && m.id !== ME.id ? `<div class="member-actions"><button class="btn-small btn-remove-member" data-user-id="${m.id}">Remove</button>${!chat.adminIds.includes(m.id) ? `<button class="btn-small btn-make-admin" data-user-id="${m.id}">Make Admin</button>` : ''}</div>` : ''}
    </div>
  `).join('');

  openModal(`
    <h3>${escapeHtml(chat.name)}</h3>
    <p class="modal-muted">${escapeHtml(chat.description || 'No description')}</p>
    <div class="group-info-head"><h4>Members (${chat.members.length})</h4>${isAdmin ? '<button id="modal-add-members" class="btn-secondary">+ Add Member</button>' : ''}</div>
    <div class="group-members-list">${memberRows || '<p class="modal-muted">No members</p>'}</div>
    <button id="modal-leave-group" class="btn-danger">Leave Group</button>
  `);

  if (isAdmin) {
    $('#modal-add-members').addEventListener('click', async () => {
      try {
        const res = await api('/users');
        const available = res.users.filter(u => !chat.memberIds.includes(u.id));
        openModal(`
          <h3>Add Members</h3>
          <p class="modal-muted">Select people to add to this group.</p>
          <div id="modal-add-member-list">${available.length ? available.map(u => `
            <label class="checkbox-row"><input type="checkbox" value="${u.id}" /> <span><b>${escapeHtml(u.name)}</b><small>@${escapeHtml(u.username)}</small></span></label>
          `).join('') : '<p class="modal-muted">No new contacts available.</p>'}</div>
          <button id="modal-confirm-add-members" class="btn-primary">Add Selected Members</button>
        `);
        $('#modal-confirm-add-members').addEventListener('click', async () => {
          const userIds = [...$('#modal-add-member-list').querySelectorAll('input:checked')].map(i => i.value);
          if (!userIds.length) return alert('Select at least one member.');
          try {
            await api(`/chats/${chat.id}/members`, { method: 'POST', body: JSON.stringify({ userIds }) });
            const fresh = await api(`/chats/${chat.id}`);
            window.__currentChat = fresh.chat;
            closeModal();
            showGroupInfo(fresh.chat);
            updateSubtitle(fresh.chat);
            await loadChats();
          } catch (e) { alert(e.message); }
        });
      } catch (e) { alert(e.message); }
    });

    $$('.btn-remove-member').forEach(btn => btn.addEventListener('click', async () => {
      const userId = btn.dataset.userId;
      const member = chat.members.find(m => m.id === userId);
      if (!member || !confirm(`Remove ${member.name} from this group?`)) return;
      try {
        await api(`/chats/${chat.id}/members/${userId}`, { method: 'DELETE' });
        const fresh = await api(`/chats/${chat.id}`);
        window.__currentChat = fresh.chat;
        closeModal();
        showGroupInfo(fresh.chat);
        updateSubtitle(fresh.chat);
        await loadChats();
      } catch (e) { alert(e.message); }
    }));

    $$('.btn-make-admin').forEach(btn => btn.addEventListener('click', async () => {
      const userId = btn.dataset.userId;
      const member = chat.members.find(m => m.id === userId);
      if (!member || !confirm(`Make ${member.name} an admin?`)) return;
      try {
        await api(`/chats/${chat.id}/admins/${userId}`, { method: 'POST' });
        const fresh = await api(`/chats/${chat.id}`);
        window.__currentChat = fresh.chat;
        closeModal();
        showGroupInfo(fresh.chat);
        await loadChats();
      } catch (e) { alert(e.message); }
    }));
  }

  $('#modal-leave-group').addEventListener('click', async () => {
    if (!confirm('Leave this group?')) return;
    try {
      await api(`/chats/${chat.id}/members/${ME.id}`, { method: 'DELETE' });
      closeModal();
      ACTIVE_CHAT_ID = null;
      $('#chat-active').classList.add('hidden');
      $('#chat-empty').classList.remove('hidden');
      $('#chat-window').classList.remove('mobile-open');
      loadChats();
    } catch (e) { alert(e.message); }
  });
}
// ===================== STATUS =====================
async function loadStatuses() {
  const res = await api('/status');
  const list = $('#status-list');
  list.innerHTML = '';
  if (res.statusFeed.length === 0) {
    list.innerHTML = '<p style="padding:16px;color:#6b7280;font-size:13px;">No active statuses. Statuses disappear after 24 hours.</p>';
    return;
  }
  res.statusFeed.forEach(({ user, statuses }) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <div class="avatar-sm">${initials(user.name)}</div>
      <div class="list-item-text">
        <div class="list-item-name">${escapeHtml(user.name)}${user.id === ME.id ? ' (You)' : ''}</div>
        <div class="list-item-sub">${statuses.length} update${statuses.length > 1 ? 's' : ''}</div>
      </div>
    `;
    item.addEventListener('click', () => viewStatuses(user, statuses));
    list.appendChild(item);
  });
}

function viewStatuses(user, statuses) {
  let idx = 0;
  function render() {
    const s = statuses[idx];
    if (s.userId !== ME.id) api(`/status/${s.id}/view`, { method: 'POST' }).catch(() => {});
    openModal(`
      <h3>${escapeHtml(user.name)}</h3>
      <p style="color:#6b7280;font-size:12px;">${new Date(s.createdAt).toLocaleString()}</p>
      ${s.mediaUrl ? `<img class="status-viewer-media" src="${s.mediaUrl}" />` : ''}
      <p>${escapeHtml(s.content)}</p>
      ${s.userId === ME.id ? `<p style="font-size:12px;color:#6b7280;">👁 Viewed by ${s.viewers.length}</p>` : ''}
      <div style="display:flex;gap:8px;">
        ${idx > 0 ? '<button id="status-prev" class="btn-secondary">‹ Prev</button>' : ''}
        ${idx < statuses.length - 1 ? '<button id="status-next" class="btn-secondary">Next ›</button>' : ''}
        ${s.userId === ME.id ? '<button id="status-delete" class="btn-danger">Delete</button>' : ''}
      </div>
    `);
    $('#status-prev')?.addEventListener('click', () => { idx--; render(); });
    $('#status-next')?.addEventListener('click', () => { idx++; render(); });
    $('#status-delete')?.addEventListener('click', async () => {
      await api(`/status/${s.id}`, { method: 'DELETE' });
      closeModal();
      loadStatuses();
    });
  }
  render();
}

$('#btn-add-status').addEventListener('click', () => {
  openModal(`
    <h3>Add Status</h3>
    <textarea id="status-text" placeholder="What's on your mind?"></textarea>
    <label class="attach-btn">📎 Attach photo<input type="file" id="status-file" accept="image/*" hidden /></label>
    <button id="status-post" class="btn-primary" style="margin-top:14px;">Post Status</button>
  `);
  $('#status-post').addEventListener('click', async () => {
    const content = $('#status-text').value.trim();
    const file = $('#status-file').files[0];
    let mediaUrl = null, type = 'text';
    if (file) {
      const form = new FormData();
      form.append('file', file);
      const ures = await api('/upload', { method: 'POST', body: form });
      mediaUrl = ures.url;
      type = 'photo';
    }
    if (!content && !mediaUrl) return alert('Add text or a photo');
    await api('/status', { method: 'POST', body: JSON.stringify({ type, content, mediaUrl }) });
    closeModal();
    loadStatuses();
  });
});

// ===================== SETTINGS =====================
function hydrateSettings() {
  $('#settings-name').value = ME.name;
  $('#settings-about').value = ME.about || '';
  $('#my-avatar').textContent = initials(ME.name);
}
$('#btn-save-profile').addEventListener('click', async () => {
  const name = $('#settings-name').value.trim();
  const about = $('#settings-about').value.trim();
  const res = await api('/users/me', { method: 'PATCH', body: JSON.stringify({ name, about }) });
  ME = res.user;
  hydrateSettings();
  loadChats();
  alert('Profile saved');
});

// ===================== MODAL HELPERS =====================
function openModal(html) {
  $('#modal-content').innerHTML = `<span id="modal-close" style="float:right;cursor:pointer;font-size:20px;">&times;</span>` + html;
  $('#modal-overlay').classList.remove('hidden');
  $('#modal-close').addEventListener('click', closeModal);
}
function closeModal() {
  $('#modal-overlay').classList.add('hidden');
  $('#modal-content').innerHTML = '';
}
$('#modal-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'modal-overlay') closeModal();
});

// ===================== BUSINESS MARKETING / CRM =====================
let MARKETING_TIMER = null;
async function loadMarketing(){
  if(!ME) return;
  try{
    const [dash, campaigns, contacts] = await Promise.all([api('/marketing/dashboard'), api('/marketing/campaigns'), api('/marketing/contacts')]);
    ['contacts','campaigns','sent','delivered','read'].forEach(k=>{ const a=$(`#m-${k}`), b=$(`#md-${k}`); if(a)a.textContent=dash[k]??0; if(b)b.textContent=dash[k]??0; });
    renderCampaigns(campaigns.campaigns||[]); renderMarketingContacts(contacts.contacts||[]);
  }catch(e){ console.error(e); }
}
function renderCampaigns(items){
  const targets=[$('#campaign-list'),$('#campaign-list-main')].filter(Boolean); const html=items.length?items.map(c=>`<div class="campaign-row"><div class="campaign-row-head"><strong>${escapeHtml(c.name)}</strong><span class="campaign-status">${escapeHtml(c.status)}</span></div><div class="campaign-stats">${c.stats.total||0} recipients · ${c.stats.sent||0} sent · ${c.stats.delivered||0} delivered · ${c.stats.read||0} read</div>${c.status==='draft'||c.status==='paused'?`<button class="btn-secondary campaign-start" data-id="${c.id}" style="margin-top:8px">${c.status==='paused'?'Resume':'Start Demo Campaign'}</button>`:''}</div>`).join(''):'<p style="color:#6b7280;font-size:13px">No campaigns yet.</p>';targets.forEach(t=>t.innerHTML=html);$$('.campaign-start').forEach(b=>b.onclick=async()=>{await api(`/marketing/campaigns/${b.dataset.id}/start`,{method:'POST'});loadMarketing();});}
function renderMarketingContacts(items){
  const targets=[$('#marketing-contact-list'),$('#marketing-contact-list-main')].filter(Boolean);const html=items.length?items.map(c=>`<div class="customer-row"><div class="avatar-sm">${initials(c.name)}</div><div><b>${escapeHtml(c.name)}</b><small>${escapeHtml(c.phone)} · ${escapeHtml(c.group)}</small></div><span class="optin ${c.optIn?'':'optout'}">${c.optIn?'OPT-IN':'OPT-OUT'}</span></div>`).join(''):'<p style="padding:10px;color:#6b7280;font-size:13px">No marketing contacts. Add one or load demo data.</p>';targets.forEach(t=>t.innerHTML=html);}
$('#btn-add-contact')?.addEventListener('click',()=>{openModal(`<h3>Add Customer</h3><input id="mc-name" placeholder="Customer name"/><input id="mc-phone" placeholder="Phone e.g. +919876543210"/><input id="mc-group" placeholder="Group e.g. Leads" value="General"/><label style="display:block;font-size:13px;margin:6px 0"><input id="mc-opt" type="checkbox" checked style="width:auto;margin-right:6px"> Customer has opted in</label><button id="mc-save" class="btn-primary">Save Customer</button>`);$('#mc-save').onclick=async()=>{try{await api('/marketing/contacts',{method:'POST',body:JSON.stringify({name:$('#mc-name').value,phone:$('#mc-phone').value,group:$('#mc-group').value,optIn:$('#mc-opt').checked})});closeModal();loadMarketing();}catch(e){alert(e.message)}};});
$('#btn-demo-contacts')?.addEventListener('click',async()=>{const names=['Aarav Sharma','Priya Verma','Rohan Singh','Neha Gupta','Kavya Mehta','Aman Jain','Riya Kapoor','Vikram Joshi','Pooja Saini','Rahul Khan'];const contacts=names.map((name,i)=>({name,phone:`+9198765${String(10000+i).slice(-5)}`,group:i%2?'Customers':'Leads',optIn:true}));try{const r=await api('/marketing/contacts/import',{method:'POST',body:JSON.stringify({contacts})});alert(`Demo data: ${r.added} contacts added, ${r.skipped} skipped.`);loadMarketing();}catch(e){alert(e.message)}});
$('#btn-new-campaign')?.addEventListener('click',async()=>{try{const c=await api('/marketing/contacts');const groups=[...new Set(c.contacts.map(x=>x.group).filter(Boolean))];openModal(`<h3>Create Marketing Campaign</h3><p class="demo-hint">DEMO MODE: this campaign simulates sending and never sends a real WhatsApp message.</p><input id="camp-name" placeholder="Campaign name"/><select id="camp-group" style="width:100%;padding:10px;margin-bottom:12px;border:1px solid #e5e7eb;border-radius:8px"><option>All</option>${groups.map(g=>`<option>${escapeHtml(g)}</option>`).join('')}</select><textarea id="camp-message" placeholder="Write your marketing message..." rows="6"></textarea><button id="camp-save" class="btn-primary">Create Campaign</button>`);$('#camp-save').onclick=async()=>{try{await api('/marketing/campaigns',{method:'POST',body:JSON.stringify({name:$('#camp-name').value,message:$('#camp-message').value,group:$('#camp-group').value})});closeModal();loadMarketing();}catch(e){alert(e.message)}};}catch(e){alert(e.message)}});
$('#marketing-contact-search')?.addEventListener('input',async e=>{try{const r=await api(`/marketing/contacts?q=${encodeURIComponent(e.target.value)}`);renderMarketingContacts(r.contacts||[]);}catch{}});
// Extend existing tab behaviour without replacing the original chat logic.
const originalTabButtons = $$('.tab-btn');
originalTabButtons.forEach(btn=>btn.addEventListener('click',()=>{const marketing=btn.dataset.tab==='marketing';$('#chat-window')?.classList.toggle('hidden',marketing);$('#marketing-window')?.classList.toggle('hidden',!marketing);if(marketing){loadMarketing();clearInterval(MARKETING_TIMER);MARKETING_TIMER=setInterval(loadMarketing,1500);}else clearInterval(MARKETING_TIMER);}));
