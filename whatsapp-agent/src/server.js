import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT, ADMIN_PASSWORD, SECRET, MEDIA_DIR, RELAY_ENABLED } from './config.js';
import { MODELS } from './defaults.js';
import * as db from './db.js';
import { generateReply, hasApiKey } from './agent.js';
import { panelConfigured, runPanelTool, PANEL_TOOLS } from './panel.js';
import { createOpenWaRelay, createOfflineRelay } from './relay/openwa.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SIM_CHAT = 'sim:test';
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

// ---- live updates to the browser (Server-Sent Events) ----------------------
const streams = new Set();
function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of streams) res.write(frame);
}
const pushChat = (id) => broadcast('chat', db.getChat(id));
const pushMessage = (m) => m && broadcast('message', m);

function saveImage(buffer, mime) {
  const name = `${crypto.randomUUID()}.${EXT[mime] || 'bin'}`;
  fs.writeFileSync(path.join(MEDIA_DIR, name), buffer);
  return name;
}

// ---- WhatsApp relay --------------------------------------------------------
const relay = RELAY_ENABLED
  ? createOpenWaRelay({ onMessage: onRelayMessage, onStatus: (s) => broadcast('relay', s) })
  : createOfflineRelay();

async function onRelayMessage(m) {
  const settings = db.getSettings();
  if (m.isGroup && !settings.replyToGroups) return;
  db.upsertChat(m.chatId, { name: m.fromMe ? '' : m.name, phone: m.phone });
  const media = m.image ? saveImage(m.image.data, m.image.mime) : null;
  const saved = db.addMessage({
    id: m.id, chatId: m.chatId, ts: m.ts,
    author: m.fromMe ? 'human' : 'customer', // fromMe here = typed on the phone itself
    type: m.kind, body: m.body, media, mime: m.image?.mime || null,
  });
  if (!saved) return;
  pushMessage(saved); pushChat(m.chatId);
  if (m.fromMe) cancelReply(m.chatId); // a human answered from the phone: don't talk over them
  else scheduleReply(m.chatId);
}

const APPROVAL_REASON = 'Approval needed';

// ---- agent scheduling ------------------------------------------------------
// One reply at a time per chat. New customer messages restart a short timer so
// several quick messages are answered together.
const pending = new Map(); // chatId -> { timer, running, dirty }

function agentActive(chat, settings) {
  if (chat.needs_human) return false;
  if (chat.ai_enabled === 1) return true;
  if (chat.ai_enabled === 0) return false;
  return Boolean(settings.agentEnabled) || Boolean(chat.is_sim);
}

function cancelReply(chatId) {
  const p = pending.get(chatId);
  if (p) { clearTimeout(p.timer); p.dirty = false; p.cancelled = true; }
}

function scheduleReply(chatId) {
  const settings = db.getSettings();
  const chat = db.getChat(chatId);
  if (!chat || !agentActive(chat, settings)) return;
  const p = pending.get(chatId) || { timer: null, running: false, dirty: false };
  pending.set(chatId, p);
  p.cancelled = false;
  if (p.running) { p.dirty = true; return; }
  clearTimeout(p.timer);
  const delay = chat.is_sim ? 800 : Math.max(0, Number(settings.replyDelaySec) || 0) * 1000;
  p.timer = setTimeout(() => runReply(chatId, p), delay);
}

async function runReply(chatId, p) {
  p.running = true; p.dirty = false;
  broadcast('typing', { chatId, on: true });
  try {
    const chat = db.getChat(chatId);
    if (!chat || !agentActive(chat, db.getSettings())) return;
    const { text, escalated, approvals = [], error } = await generateReply(chatId);
    if (p.cancelled) return; // a human stepped in while the agent was thinking
    if (error) {
      console.error(`[agent] ${chatId}: ${error}`);
      db.updateChat(chatId, { needs_human: 1, human_reason: `Agent error: ${error}` });
      pushMessage(db.addMessage({ chatId, author: 'system', body: `Agent could not reply: ${error}` }));
    } else {
      if (p.dirty) return; // customer wrote again meanwhile: answer everything in the next run
      if (text) {
        if (!chat.is_sim) await relay.sendText(chatId, text);
        pushMessage(db.addMessage({ chatId, author: 'agent', body: text }));
      }
      // Write actions wait for the operator: queue them and pause the agent in this chat.
      for (const a of approvals) pushMessage(db.addAction(chatId, a.tool, a.input));
      if (approvals.length && !escalated) {
        db.updateChat(chatId, { needs_human: 1, human_reason: `${APPROVAL_REASON}: ${approvals.map((a) => PANEL_TOOLS[a.tool].label).join(', ')}` });
      }
      if (escalated) {
        db.updateChat(chatId, { needs_human: 1, human_reason: escalated.reason });
        pushMessage(db.addMessage({ chatId, author: 'system', body: `Handed over to a human — ${escalated.reason}${escalated.summary ? `\n${escalated.summary}` : ''}` }));
      }
    }
  } catch (err) {
    console.error(`[agent] ${chatId}:`, err);
    pushMessage(db.addMessage({ chatId, author: 'system', body: `Reply was not sent: ${err.message}` }));
  } finally {
    p.running = false;
    broadcast('typing', { chatId, on: false });
    pushChat(chatId);
    broadcast('usage', db.getUsage());
    if (p.dirty && !p.cancelled) scheduleReply(chatId);
  }
}

// ---- HTTP ------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '12mb' }));

const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
const TOKEN = `v1.${sign('admin-session')}`;
const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=').map(decodeURIComponent)).filter((p) => p.length === 2));
const safeEqual = (a, b) => { const x = Buffer.from(sign(String(a))), y = Buffer.from(sign(String(b))); return crypto.timingSafeEqual(x, y); };
const authed = (req) => safeEqual(cookieOf(req).session || '', TOKEN);

const attempts = new Map(); // ip -> { n, until }
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { n: 0, until: 0 };
  if (Date.now() < a.until) return res.status(429).json({ error: 'Too many attempts. Wait a minute.' });
  if (!safeEqual(req.body?.password || '', ADMIN_PASSWORD)) {
    a.n += 1; if (a.n >= 5) { a.until = Date.now() + 60_000; a.n = 0; }
    attempts.set(ip, a);
    return res.status(401).json({ error: 'Wrong password' });
  }
  attempts.delete(ip);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `session=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`);
  res.json({ ok: true });
});
app.post('/api/logout', (_req, res) => { res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true }); });

app.use(express.static(path.join(here, '..', 'public')));
app.use((req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'Not signed in' })));
app.use('/media', express.static(MEDIA_DIR, { maxAge: '30d' }));

const fullState = () => ({
  settings: db.getSettings(), models: MODELS, usage: db.getUsage(),
  relay: relay.state(), apiKey: hasApiKey(), panel: panelConfigured(), simChat: SIM_CHAT,
});
app.get('/api/state', (_req, res) => res.json(fullState()));

app.get('/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`event: relay\ndata: ${JSON.stringify(relay.state())}\n\n`);
  streams.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(ping); streams.delete(res); });
});

app.put('/api/settings', (req, res) => {
  const s = db.saveSettings(req.body || {});
  broadcast('settings', s);
  res.json(s);
});

app.get('/api/chats', (_req, res) => { ensureSimChat(); res.json(db.listChats()); });
app.get('/api/chats/:id/messages', (req, res) => {
  db.updateChat(req.params.id, { unread: 0 });
  res.json(db.listMessages(req.params.id));
});

app.patch('/api/chats/:id', (req, res) => {
  const id = req.params.id;
  if (!db.getChat(id)) return res.status(404).json({ error: 'Chat not found' });
  const b = req.body || {};
  const patch = {};
  if ('ai_enabled' in b) patch.ai_enabled = b.ai_enabled === null ? null : b.ai_enabled ? 1 : 0;
  if ('needs_human' in b) { patch.needs_human = b.needs_human ? 1 : 0; if (!b.needs_human) patch.human_reason = null; }
  if (typeof b.name === 'string') patch.name = b.name.slice(0, 80);
  if (b.profile && typeof b.profile === 'object') patch.profile = b.profile;
  if ('unread' in b) patch.unread = 0;
  const chat = db.updateChat(id, patch);
  if (patch.ai_enabled === 0 || patch.needs_human === 1) cancelReply(id);
  pushChat(id);
  res.json(chat);
});

app.delete('/api/chats/:id', (req, res) => {
  cancelReply(req.params.id);
  db.deleteChat(req.params.id);
  broadcast('chat-deleted', { id: req.params.id });
  res.json({ ok: true });
});

function parseImage(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/s.exec(dataUrl || '');
  return m ? { mime: m[1], data: Buffer.from(m[2], 'base64') } : null;
}

// Send a message. In a real chat this is you (the human) writing to the
// customer. In the test chat it plays the customer so you can try the agent.
app.post('/api/chats/:id/send', async (req, res) => {
  const id = req.params.id;
  const chat = db.getChat(id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  const text = String(req.body?.text || '').trim();
  const image = parseImage(req.body?.image);
  if (!text && !image) return res.status(400).json({ error: 'Nothing to send' });
  try {
    if (chat.is_sim) {
      const saved = db.addMessage({ chatId: id, author: 'customer', type: image ? 'image' : 'text', body: text, media: image && saveImage(image.data, image.mime), mime: image?.mime });
      db.updateChat(id, { unread: 0 });
      pushMessage(saved); pushChat(id);
      scheduleReply(id);
      return res.json(saved);
    }
    cancelReply(id);
    if (image) await relay.sendImage(id, req.body.image, `image.${EXT[image.mime]}`, text);
    else await relay.sendText(id, text);
    const saved = db.addMessage({ chatId: id, author: 'human', type: image ? 'image' : 'text', body: text, media: image && saveImage(image.data, image.mime), mime: image?.mime });
    pushMessage(saved); pushChat(id);
    res.json(saved);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// Ask the agent to answer the latest customer message now (e.g. after switching it on).
app.post('/api/chats/:id/reply-now', (req, res) => {
  const chat = db.getChat(req.params.id);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });
  if (!agentActive(chat, db.getSettings())) return res.status(409).json({ error: 'The agent is off for this chat.' });
  scheduleReply(chat.id);
  res.json({ ok: true });
});

// ---- approvals for panel write actions ---------------------------------------
// Once nothing is waiting, un-pause the chat (if it was paused only for approval)
// and let the agent tell the customer the outcome.
function afterDecision(chatId) {
  const chat = db.getChat(chatId);
  const open = db.listActions(chatId).some((a) => a.status === 'pending' || a.status === 'running');
  if (chat && !open) {
    if (chat.needs_human && String(chat.human_reason || '').startsWith(APPROVAL_REASON)) db.updateChat(chatId, { needs_human: 0, human_reason: null });
    scheduleReply(chatId);
  }
  pushChat(chatId);
}

app.post('/api/actions/:id/approve', async (req, res) => {
  // pending → running first, so a double click can never run the action twice.
  const row = db.setActionStatus(req.params.id, 'pending', 'running');
  if (!row) return res.status(409).json({ error: 'This action is no longer waiting for approval.' });
  broadcast('message-updated', row);
  const a = db.parseAction(row);
  let done;
  try {
    done = db.setActionStatus(a.id, 'running', 'done', await runPanelTool(a.tool, a.input));
  } catch (err) {
    done = db.setActionStatus(a.id, 'running', 'failed', err.message);
  }
  broadcast('message-updated', done);
  afterDecision(a.chatId);
  res.json(done);
});

app.post('/api/actions/:id/reject', (req, res) => {
  const row = db.setActionStatus(req.params.id, 'pending', 'rejected');
  if (!row) return res.status(409).json({ error: 'This action is no longer waiting for approval.' });
  broadcast('message-updated', row);
  afterDecision(row.chat_id);
  res.json(row);
});

app.post('/api/relay/restart', (_req, res) => { relay.restart(); res.json({ ok: true }); });
app.post('/api/relay/logout', async (_req, res) => {
  try { await relay.logout(); res.json({ ok: true }); } catch (err) { res.status(409).json({ error: err.message }); }
});

app.use((err, _req, res, _next) => { console.error('[http]', err); res.status(500).json({ error: 'Something went wrong on the server.' }); });

function ensureSimChat() {
  if (!db.getChat(SIM_CHAT)) db.upsertChat(SIM_CHAT, { name: 'Test chat', isSim: true });
}

db.failInterruptedActions();
ensureSimChat();
app.listen(PORT, () => {
  console.log(`[app] inbox running on http://localhost:${PORT}`);
  if (!hasApiKey()) console.log('[app] ANTHROPIC_API_KEY is not set: the agent cannot reply until it is.');
  relay.start();
});
