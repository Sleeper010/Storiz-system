const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

const state = { settings: null, models: {}, usage: {}, relay: {}, apiKey: false, simChat: '', chats: new Map(), current: null, messages: [], filter: 'all', typing: new Set(), attach: null };

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: opts.body ? { 'Content-Type': 'application/json' } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (res.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Not signed in'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500); }

// ---- sign in ---------------------------------------------------------------
function showLogin() { $('app').hidden = true; $('login').hidden = false; $('login-pass').focus(); }
$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/api/login', { method: 'POST', body: { password: $('login-pass').value } }); $('login-pass').value = ''; $('login-err').textContent = ''; boot(); }
  catch (err) { $('login-err').textContent = err.message; }
});
$('signout').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.reload(); };

// ---- boot ------------------------------------------------------------------
let events;
async function boot() {
  let s;
  try { s = await api('/api/state'); } catch { return; }
  Object.assign(state, s);
  $('login').hidden = true; $('app').hidden = false;
  const chats = await api('/api/chats');
  state.chats = new Map(chats.map((c) => [c.id, c]));
  fillSettings(); renderAll();
  events?.close();
  events = new EventSource('/api/events');
  const on = (name, fn) => events.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  on('relay', (r) => { state.relay = r; renderRelay(); renderBanner(); });
  on('settings', (v) => { state.settings = v; renderMaster(); renderList(); renderHeader(); renderRelay(); });
  on('usage', (u) => { state.usage = u; renderUsage(); });
  on('chat', (c) => { if (!c) return; if (c.id === state.current) c.unread = 0; state.chats.set(c.id, c); renderList(); if (c.id === state.current) { renderHeader(); if (!$('info').hidden && !profileDirty) renderInfo(); } });
  on('chat-deleted', ({ id }) => { state.chats.delete(id); if (state.current === id) closeChat(); renderList(); });
  on('message', (m) => {
    if (m.chat_id !== state.current) return;
    if (state.messages.some((x) => x.id === m.id)) return;
    state.messages.push(m); renderMessages(true);
    if (m.author === 'customer') api(`/api/chats/${encodeURIComponent(m.chat_id)}`, { method: 'PATCH', body: { unread: 0 } }).catch(() => {});
  });
  on('message-updated', (m) => {
    const i = state.messages.findIndex((x) => x.id === m.id);
    if (i >= 0) { state.messages[i] = m; renderMessages(false); }
  });
  on('typing', ({ chatId, on: isOn }) => { isOn ? state.typing.add(chatId) : state.typing.delete(chatId); $('typing').hidden = !state.typing.has(state.current); });
}

function renderAll() { renderMaster(); renderList(); renderRelay(); renderBanner(); renderUsage(); }

// ---- navigation ------------------------------------------------------------
document.querySelectorAll('.rail [data-view]').forEach((b) => b.onclick = () => showView(b.dataset.view));
function showView(name) {
  document.querySelectorAll('.rail [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  for (const v of ['chats', 'instructions', 'connection']) $(`view-${v}`).hidden = v !== name;
}

// ---- chat list -------------------------------------------------------------
const COLORS = ['#00a884', '#53bdeb', '#ff8a8c', '#a695e7', '#e9a23b', '#7fc15e', '#f178b6'];
function paintAvatar(node, chat) {
  const name = chat.name || chat.phone || '?';
  node.textContent = chat.is_sim ? '🧪' : name.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1).toUpperCase() || '#';
  let h = 0; for (const ch of chat.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  node.style.background = COLORS[h % COLORS.length];
}
const aiOn = (c) => !c.needs_human && (c.ai_enabled === 1 || (c.ai_enabled === null && (state.settings.agentEnabled || c.is_sim)));
function when(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString();
}

function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const list = $('chat-list'); list.replaceChildren();
  const chats = [...state.chats.values()].sort((a, b) => (b.needs_human - a.needs_human) || (b.last_ts - a.last_ts));
  let needs = 0;
  for (const c of chats) {
    if (c.needs_human) needs++;
    if (q && !`${c.name} ${c.phone}`.toLowerCase().includes(q)) continue;
    if (state.filter === 'human' && !c.needs_human) continue;
    if (state.filter === 'unread' && !c.unread) continue;
    const li = el('li', `${c.id === state.current ? 'active' : ''} ${c.unread ? 'unread' : ''}`);
    const av = el('div', 'avatar'); paintAvatar(av, c);
    const meta = el('div', 'meta'), top = el('div', 'top'), bottom = el('div', 'bottom');
    top.append(el('span', 'name', c.name || c.phone || c.id), el('span', 'time', when(c.last_ts)));
    bottom.append(el('span', 'preview', c.last_text || (c.is_sim ? 'Try your agent here' : '')));
    if (c.needs_human) bottom.append(el('span', 'tag human', 'Needs you'));
    else bottom.append(el('span', `tag ${aiOn(c) ? 'ai' : 'off'}`, aiOn(c) ? 'Agent' : 'Manual'));
    if (c.unread) bottom.append(el('span', 'badge', String(c.unread)));
    meta.append(top, bottom); li.append(av, meta);
    li.onclick = () => openChat(c.id);
    list.append(li);
  }
  if (!list.children.length) list.append(el('li', 'muted', q || state.filter !== 'all' ? 'No chats match.' : 'No chats yet. Customer messages will appear here.')).style.padding = '20px';
  $('rail-badge').hidden = !needs; $('rail-badge').textContent = needs;
  document.title = needs ? `(${needs}) Support Inbox` : 'Support Inbox';
}
$('search').oninput = renderList;
document.querySelectorAll('.filters .chip').forEach((b) => b.onclick = () => {
  state.filter = b.dataset.filter;
  document.querySelectorAll('.filters .chip').forEach((x) => x.classList.toggle('active', x === b));
  renderList();
});

function renderMaster() {
  $('master').checked = !!state.settings.agentEnabled;
  $('master-label').textContent = state.settings.agentEnabled ? 'Agent on' : 'Agent off';
}
$('master').onchange = async (e) => {
  try { state.settings = await api('/api/settings', { method: 'PUT', body: { agentEnabled: e.target.checked } }); toast(e.target.checked ? 'Agent is now answering customers' : 'Agent paused for all chats'); }
  catch (err) { toast(err.message); }
  renderMaster(); renderList(); renderRelay();
};

function renderBanner() {
  const b = $('banner'); let msg = '';
  if (!state.apiKey) msg = 'Claude API key is missing. Add ANTHROPIC_API_KEY on the server so the agent can reply.';
  else if (state.relay.status === 'qr') msg = 'WhatsApp is waiting for you to scan the QR code. Tap to open.';
  else if (['error', 'disconnected'].includes(state.relay.status)) msg = 'WhatsApp is not connected. Tap to fix.';
  b.hidden = !msg; b.textContent = msg; b.onclick = () => showView('connection');
}

// ---- conversation ----------------------------------------------------------
async function openChat(id) {
  state.current = id;
  const c = state.chats.get(id); if (c) c.unread = 0;
  $('conv-empty').hidden = true; $('conv-open').hidden = false; $('view-chats').classList.add('open');
  renderList(); renderHeader(); if (!$('info').hidden) renderInfo();
  $('messages').replaceChildren();
  state.messages = await api(`/api/chats/${encodeURIComponent(id)}/messages`);
  if (state.current !== id) return;
  renderMessages(true);
  $('typing').hidden = !state.typing.has(id);
  if (matchMedia('(min-width: 761px)').matches) $('text').focus();
}
function closeChat() { state.current = null; $('conv-open').hidden = true; $('conv-empty').hidden = false; $('info').hidden = true; $('view-chats').classList.remove('open'); renderList(); }
$('back').onclick = closeChat;

function renderHeader() {
  const c = state.chats.get(state.current); if (!c) return;
  paintAvatar($('conv-avatar'), c);
  $('conv-name').textContent = c.name || c.phone || c.id;
  $('conv-sub').textContent = c.is_sim ? 'You write as the customer. The agent answers.' : (c.phone ? `+${c.phone}` : 'Tap for customer info');
  $('chat-ai').checked = aiOn(c);
  $('handoff').hidden = !c.needs_human;
  $('handoff-text').textContent = `Waiting for you: ${c.human_reason || 'the agent handed this chat over'}. The agent is paused here.`;
  $('text').placeholder = c.is_sim ? 'Write as a customer…' : 'Type a message';
}
$('chat-ai').onchange = (e) => patchChat({ ai_enabled: e.target.checked, needs_human: false });
$('handoff-done').onclick = () => patchChat({ needs_human: false });
async function patchChat(body) {
  try { const c = await api(`/api/chats/${encodeURIComponent(state.current)}`, { method: 'PATCH', body }); state.chats.set(c.id, c); }
  catch (err) { toast(err.message); }
  renderHeader(); renderList();
}

function renderMessages(stick) {
  const box = $('messages'); box.replaceChildren();
  let lastDay = '', lastSide = '';
  for (const m of state.messages) {
    const d = new Date(m.ts), day = d.toDateString();
    if (day !== lastDay) { box.append(el('div', 'day', day === new Date().toDateString() ? 'Today' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }))); lastDay = day; lastSide = ''; }
    if (m.type === 'action') { box.append(actionCard(m)); lastSide = ''; continue; }
    if (m.author === 'system') { box.append(el('div', 'sys', m.body)); lastSide = ''; continue; }
    const side = m.author === 'customer' ? 'in' : 'out';
    const b = el('div', `msg ${side} ${m.author} ${side !== lastSide ? 'first' : ''}`);
    if (m.type === 'image' && m.media) {
      const img = el('img'); img.src = `/media/${m.media}`; img.loading = 'lazy'; img.alt = 'Image';
      img.onclick = () => { $('lightbox').firstElementChild.src = img.src; $('lightbox').hidden = false; };
      b.append(img);
    }
    // WhatsApp-style *bold*
    (m.type === 'other' ? `📎 ${m.body}` : m.body || '').split(/(\*[^*\n]+\*)/).forEach((part) => {
      if (/^\*[^*\n]+\*$/.test(part)) b.append(el('b', '', part.slice(1, -1))); else if (part) b.append(document.createTextNode(part));
    });
    const foot = el('span', 'foot');
    if (side === 'out') foot.append(el('span', 'by', m.author === 'agent' ? 'Agent' : 'You'));
    foot.append(el('span', '', d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
    b.append(foot); box.append(b); lastSide = side;
  }
  if (stick) box.scrollTop = box.scrollHeight;
}
// A panel change the agent asked for: waits for Approve / Reject.
const ACTIONS = { create_account: 'Create account', renew_account: 'Renew account', set_account_status: 'Enable / disable account' };
const STATUS = { pending: 'Waiting for your approval', running: 'Running…', done: 'Approved and done', failed: 'Approved, but it failed', rejected: 'Rejected' };
function actionCard(m) {
  let a; try { a = JSON.parse(m.body); } catch { return el('div', 'sys', 'Unreadable action'); }
  const card = el('div', `action ${a.status}`);
  const head = el('div', 'action-head');
  head.append(el('strong', '', ACTIONS[a.tool] || a.tool), el('span', 'action-status', STATUS[a.status] || a.status));
  const dl = el('dl');
  for (const [k, v] of Object.entries(a.input || {})) dl.append(el('dt', '', k), el('dd', '', String(v)));
  card.append(head, el('p', 'muted small', 'The agent wants to make this change in the subscription panel.'), dl);
  if (a.result) card.append(el('pre', 'action-result', a.result));
  if (a.status === 'pending') {
    const row = el('div', 'action-buttons'), yes = el('button', 'btn primary small', 'Approve'), no = el('button', 'btn small danger', 'Reject');
    const decide = (what) => async () => {
      yes.disabled = no.disabled = true;
      try { await api(`/api/actions/${encodeURIComponent(m.id)}/${what}`, { method: 'POST' }); }
      catch (err) { toast(err.message); yes.disabled = no.disabled = false; }
    };
    yes.onclick = decide('approve'); no.onclick = decide('reject');
    row.append(yes, no); card.append(row);
  }
  return card;
}
$('lightbox').onclick = () => { $('lightbox').hidden = true; };

// composer
const text = $('text');
text.addEventListener('input', () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 130)}px`; });
text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(min-width: 761px)').matches) { e.preventDefault(); $('composer').requestSubmit(); } });
function setAttach(dataUrl) { state.attach = dataUrl; $('attach').hidden = !dataUrl; $('attach-img').src = dataUrl || ''; $('file').value = ''; }
function readImage(file) {
  if (!file) return;
  if (file.size > 8e6) return toast('Image is too large (max 8 MB).');
  const r = new FileReader(); r.onload = () => setAttach(r.result); r.readAsDataURL(file);
}
$('file').onchange = (e) => readImage(e.target.files[0]);
$('attach-x').onclick = () => setAttach(null);
text.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); readImage(f); } });
$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { text: text.value.trim(), image: state.attach };
  if (!body.text && !body.image) return;
  const draft = text.value; text.value = ''; text.style.height = 'auto'; const img = state.attach; setAttach(null);
  try { await api(`/api/chats/${encodeURIComponent(state.current)}/send`, { method: 'POST', body }); }
  catch (err) { toast(`Not sent: ${err.message}`); text.value = draft; setAttach(img); }
});

// ---- customer info ---------------------------------------------------------
let profileDirty = false;
$('open-info').onclick = () => { $('info').hidden = !$('info').hidden; if (!$('info').hidden) renderInfo(); };
$('close-info').onclick = () => { $('info').hidden = true; };
function kvRow(k = '', v = '') {
  const row = el('div', 'kv'), a = el('input'), b = el('input'), x = el('button', '', '✕');
  a.value = k; a.placeholder = 'label'; b.value = v; b.placeholder = 'value'; x.type = 'button'; x.title = 'Remove';
  x.onclick = () => { row.remove(); profileDirty = true; };
  a.oninput = b.oninput = () => { profileDirty = true; };
  row.append(a, b, x); return row;
}
function renderInfo() {
  const c = state.chats.get(state.current); if (!c) return;
  profileDirty = false;
  paintAvatar($('info-avatar'), c);
  $('info-name').value = c.name || '';
  $('info-phone').textContent = c.is_sim ? 'Test chat' : (c.phone ? `+${c.phone}` : c.id);
  const p = $('profile'); p.replaceChildren();
  const entries = Object.entries(c.profile || {});
  if (!entries.length) p.append(el('p', 'muted small', 'Nothing saved yet.'));
  for (const [k, v] of entries) p.append(kvRow(k, v));
}
$('profile-add').onclick = () => { $('profile').querySelector('p')?.remove(); $('profile').append(kvRow()); profileDirty = true; };
$('info-name').oninput = () => { profileDirty = true; };
$('profile-save').onclick = async () => {
  const profile = {};
  $('profile').querySelectorAll('.kv').forEach((r) => { const [k, v] = r.querySelectorAll('input'); if (k.value.trim()) profile[k.value.trim()] = v.value.trim(); });
  await patchChat({ profile, name: $('info-name').value.trim() });
  profileDirty = false; toast('Saved');
};
$('reply-now').onclick = async () => { try { await api(`/api/chats/${encodeURIComponent(state.current)}/reply-now`, { method: 'POST' }); toast('Agent is preparing a reply'); } catch (err) { toast(err.message); } };
$('chat-delete').onclick = async () => {
  if (!confirm('Delete this chat and its history from the inbox? (It stays on WhatsApp.)')) return;
  await api(`/api/chats/${encodeURIComponent(state.current)}`, { method: 'DELETE' });
};

// ---- instructions / settings ----------------------------------------------
const TEXT_FIELDS = ['instructions', 'businessName', 'agentName', 'defaultLanguage', 'model', 'effort'];
const NUM_FIELDS = ['replyDelaySec', 'historyMessages'];
const BOOL_FIELDS = ['handoffNotice', 'replyToGroups'];
const SKILLS = ['vision', 'webSearch', 'collectInfo', 'renewals', 'upsell', 'panel'];
function fillSettings() {
  const s = state.settings;
  const sel = $('s-model'); sel.replaceChildren();
  for (const [id, m] of Object.entries(state.models)) { const o = el('option', '', m.label); o.value = id; sel.append(o); }
  for (const f of [...TEXT_FIELDS, ...NUM_FIELDS]) $(`s-${f}`).value = s[f];
  for (const f of BOOL_FIELDS) $(`s-${f}`).checked = !!s[f];
  for (const k of SKILLS) $(`k-${k}`).checked = !!s.skills[k];
  $('save-state').textContent = '';
}
$('view-instructions').addEventListener('input', () => { $('save-state').textContent = 'Unsaved changes'; });
$('save').onclick = async () => {
  const body = { skills: {} };
  for (const f of TEXT_FIELDS) body[f] = $(`s-${f}`).value;
  for (const f of NUM_FIELDS) body[f] = Number($(`s-${f}`).value);
  for (const f of BOOL_FIELDS) body[f] = $(`s-${f}`).checked;
  for (const k of SKILLS) body.skills[k] = $(`k-${k}`).checked;
  try { state.settings = await api('/api/settings', { method: 'PUT', body }); $('save-state').textContent = 'Saved'; toast('Instructions saved. The agent uses them from the next reply.'); }
  catch (err) { toast(err.message); }
};
addEventListener('beforeunload', (e) => { if ($('save-state').textContent === 'Unsaved changes') e.preventDefault(); });
function renderUsage() {
  const u = state.usage || {};
  $('usage').textContent = `So far: ${u.replies || 0} agent replies, about $${(u.costUsd || 0).toFixed(4)} in Claude usage (estimate, excludes web-search fees).`;
}

// ---- connection ------------------------------------------------------------
function renderRelay() {
  const r = state.relay || {};
  const titles = { starting: 'Starting WhatsApp…', qr: 'Scan to link your WhatsApp', connected: 'WhatsApp is connected', disconnected: 'WhatsApp is disconnected', error: 'Could not start WhatsApp', off: 'WhatsApp relay is switched off' };
  $('relay-title').textContent = titles[r.status] || 'Starting…';
  $('relay-detail').textContent = r.status === 'connected' ? (r.me ? `Linked number: +${String(r.me).replace(/@.*/, '')}` : 'Messages from customers will appear in Chats.')
    : r.status === 'starting' ? (r.detail || 'This can take up to a minute.') : r.status === 'error' ? `${r.detail || ''} Retrying automatically.` : (r.detail || '');
  $('relay-steps').hidden = r.status !== 'qr';
  $('qr-box').hidden = !(r.status === 'qr' && r.qr); if (r.qr) $('qr').src = r.qr;
  $('relay-logout').hidden = r.status !== 'connected';
  $('rail-dot').className = `dot ${r.status === 'connected' ? 'ok' : r.status === 'qr' || r.status === 'starting' ? 'wait' : r.status === 'off' ? '' : 'bad'}`;
  const chk = (id, ok, yes, no) => { $(id).className = ok ? 'ok' : ''; $(id).textContent = ok ? yes : no; };
  chk('chk-key', state.apiKey, 'Claude API key is set', 'Claude API key is missing (set ANTHROPIC_API_KEY on the server and restart)');
  chk('chk-panel', state.panel, 'Subscription panel is connected', 'Subscription panel is not set up (optional: set PANEL_API_URL and PANEL_API_KEY on the server and restart)');
  chk('chk-wa', r.status === 'connected', 'WhatsApp is linked', 'WhatsApp is not linked yet');
  chk('chk-agent', !!state.settings?.agentEnabled, 'Agent is switched on for all chats', 'Agent is switched off (turn it on at the top of Chats when you are ready)');
}
$('relay-restart').onclick = async () => { await api('/api/relay/restart', { method: 'POST' }); toast('Restarting WhatsApp connection…'); };
$('relay-logout').onclick = async () => {
  if (!confirm('Unlink this phone? You will need to scan a new QR code.')) return;
  try { await api('/api/relay/logout', { method: 'POST' }); } catch (err) { toast(err.message); }
};

boot();
