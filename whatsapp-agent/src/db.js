import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.js';
import { DEFAULT_SETTINGS } from './defaults.js';

const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS chats (
    id TEXT PRIMARY KEY,
    name TEXT, phone TEXT,
    last_ts INTEGER DEFAULT 0, last_text TEXT DEFAULT '',
    unread INTEGER DEFAULT 0,
    ai_enabled INTEGER,               -- NULL = follow master switch, 1 = on, 0 = off
    needs_human INTEGER DEFAULT 0, human_reason TEXT,
    profile TEXT DEFAULT '{}',        -- JSON: details the agent collected
    is_sim INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT UNIQUE NOT NULL,
    chat_id TEXT NOT NULL,
    author TEXT NOT NULL,             -- customer | agent | human | system
    type TEXT NOT NULL DEFAULT 'text',-- text | image | other
    body TEXT DEFAULT '',
    media TEXT, mime TEXT,
    ts INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, ts);
`);

// ---- settings --------------------------------------------------------------
export function getSettings() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('settings');
  const saved = row ? JSON.parse(row.value) : {};
  return { ...DEFAULT_SETTINGS, ...saved, skills: { ...DEFAULT_SETTINGS.skills, ...(saved.skills || {}) } };
}
export function saveSettings(patch) {
  const allowed = Object.keys(DEFAULT_SETTINGS);
  const next = getSettings();
  for (const k of allowed) if (patch[k] !== undefined) next[k] = k === 'skills' ? { ...next.skills, ...patch.skills } : patch[k];
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('settings', JSON.stringify(next));
  return next;
}
export function getUsage() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('usage');
  return row ? JSON.parse(row.value) : { replies: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
}
export function addUsage(delta) {
  const u = getUsage();
  for (const k of Object.keys(delta)) u[k] = (u[k] || 0) + delta[k];
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('usage', JSON.stringify(u));
  return u;
}

// ---- chats -----------------------------------------------------------------
const shape = (c) => c && { ...c, profile: JSON.parse(c.profile || '{}') };

export const getChat = (id) => shape(db.prepare('SELECT * FROM chats WHERE id = ?').get(id));
export const listChats = () => db.prepare('SELECT * FROM chats ORDER BY last_ts DESC').all().map(shape);

export function upsertChat(id, { name, phone, isSim = false } = {}) {
  const existing = getChat(id);
  if (!existing) {
    db.prepare('INSERT INTO chats(id, name, phone, is_sim) VALUES(?, ?, ?, ?)').run(id, name || phone || id, phone || '', isSim ? 1 : 0);
  } else if (name && name !== existing.name && (!existing.name || existing.name === existing.phone || existing.name === id)) {
    db.prepare('UPDATE chats SET name = ? WHERE id = ?').run(name, id);
  }
  return getChat(id);
}

export function updateChat(id, patch) {
  const cols = { name: 'name', ai_enabled: 'ai_enabled', needs_human: 'needs_human', human_reason: 'human_reason', unread: 'unread' };
  for (const [k, col] of Object.entries(cols)) {
    if (patch[k] !== undefined) db.prepare(`UPDATE chats SET ${col} = ? WHERE id = ?`).run(patch[k], id);
  }
  if (patch.profile !== undefined) db.prepare('UPDATE chats SET profile = ? WHERE id = ?').run(JSON.stringify(patch.profile), id);
  return getChat(id);
}

export function deleteChat(id) {
  db.prepare('DELETE FROM messages WHERE chat_id = ?').run(id);
  db.prepare('DELETE FROM chats WHERE id = ?').run(id);
}

// ---- messages --------------------------------------------------------------
export function addMessage({ id, chatId, author, type = 'text', body = '', media = null, mime = null, ts = Date.now() }) {
  id = id || crypto.randomUUID();
  const res = db.prepare('INSERT OR IGNORE INTO messages(id, chat_id, author, type, body, media, mime, ts) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, chatId, author, type, body, media, mime, ts);
  if (!res.changes) return null; // duplicate
  if (author !== 'system') {
    const preview = type === 'image' ? `📷 ${body || 'Photo'}` : body;
    db.prepare(`UPDATE chats SET last_ts = ?, last_text = ?, unread = unread + ? WHERE id = ?`)
      .run(ts, preview.slice(0, 120), author === 'customer' ? 1 : 0, chatId);
  }
  return { id, chat_id: chatId, author, type, body, media, mime, ts };
}

export const listMessages = (chatId, limit = 300) =>
  db.prepare('SELECT * FROM (SELECT * FROM messages WHERE chat_id = ? ORDER BY ts DESC, seq DESC LIMIT ?) ORDER BY ts ASC, seq ASC').all(chatId, limit);

// ---- panel actions awaiting / after operator approval ----------------------
// Stored as a system message of type 'action'; the body is JSON:
//   { tool, input, status: pending | running | done | failed | rejected, result }
export const parseAction = (row) => { try { return { id: row.id, chatId: row.chat_id, ts: row.ts, ...JSON.parse(row.body) }; } catch { return null; } };
export const getMessage = (id) => db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
export const addAction = (chatId, tool, input) =>
  addMessage({ chatId, author: 'system', type: 'action', body: JSON.stringify({ tool, input, status: 'pending', result: null }) });
export const listActions = (chatId) =>
  db.prepare("SELECT * FROM messages WHERE chat_id = ? AND type = 'action' ORDER BY ts ASC, seq ASC").all(chatId).map(parseAction).filter(Boolean);

/** Move an action from one status to another. Returns the updated message row, or null if it was not in `from` (e.g. double click). */
export function setActionStatus(id, from, to, result = null) {
  const row = getMessage(id);
  const a = row && row.type === 'action' ? parseAction(row) : null;
  if (!a || a.status !== from) return null;
  const body = JSON.stringify({ tool: a.tool, input: a.input, status: to, result });
  const res = db.prepare('UPDATE messages SET body = ? WHERE id = ? AND body = ?').run(body, id, row.body);
  return res.changes ? getMessage(id) : null;
}

/** After a restart: anything still 'running' was interrupted mid-call; its outcome is unknown, so never re-run it automatically. */
export function failInterruptedActions() {
  for (const row of db.prepare("SELECT * FROM messages WHERE type = 'action'").all()) {
    if (parseAction(row)?.status === 'running') setActionStatus(row.id, 'running', 'failed', 'The server restarted while this was running. Check the panel before trying again.');
  }
}
