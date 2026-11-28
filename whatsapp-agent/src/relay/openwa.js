// WhatsApp relay built on OpenWA (github.com/open-wa/wa-automate-nodejs, v5).
// Runs a headless Chrome logged in to WhatsApp Web via QR code.
import path from 'node:path';
import fs from 'node:fs';
import QRCode from 'qrcode';
import { DATA_DIR } from '../config.js';

const SESSION_ID = 'support';
const SESSION_DIR = path.join(DATA_DIR, 'wa-session');

export function createOpenWaRelay({ onMessage, onStatus }) {
  let client = null;
  let stopping = false;
  let retry = 0;
  let listening = false;
  const state = { status: 'starting', qr: null, me: null, detail: '' };
  const recentlySent = new Map(); // chatId -> [{ body, at }] to recognise our own echoes

  const set = (patch) => { Object.assign(state, patch); onStatus({ ...state }); };

  async function toDataUrl(qr) {
    if (!qr) return null;
    if (qr.startsWith('data:image')) return qr;
    return QRCode.toDataURL(qr, { margin: 1, width: 320 });
  }

  function normalise(msg) {
    const chatId = String(msg.chatId || (msg.fromMe ? msg.to : msg.from) || '');
    const sender = msg.sender || {};
    return {
      id: typeof msg.id === 'string' ? msg.id : msg.id?._serialized || `${chatId}:${msg.t || Date.now()}`,
      chatId,
      phone: chatId.endsWith('@c.us') ? chatId.split('@')[0] : '',
      name: msg.notifyName || sender.pushname || sender.name || sender.formattedName || '',
      fromMe: Boolean(msg.fromMe),
      isGroup: Boolean(msg.isGroupMsg) || chatId.endsWith('@g.us'),
      isStatus: chatId === 'status@broadcast' || Boolean(msg.broadcast),
      type: msg.type,
      body: msg.type === 'chat' ? (msg.body || '') : (msg.caption || ''),
      mime: msg.mimetype || null,
      ts: msg.timestamp ? msg.timestamp * 1000 : msg.t ? msg.t * 1000 : Date.now(),
      raw: msg,
    };
  }

  async function handle(raw) {
    try {
      const m = normalise(raw);
      if (!m.chatId || m.isStatus || raw.isNotification) return;
      if (m.fromMe) {
        // Echo of something this app sent? Skip. Otherwise it was typed on the phone.
        const list = recentlySent.get(m.chatId) || [];
        const i = list.findIndex((x) => x.body === m.body && Date.now() - x.at < 30_000);
        if (i >= 0) { list.splice(i, 1); return; }
      }
      let image = null;
      if (m.type === 'image') {
        try {
          const dataUrl = await client.decryptMedia(raw);
          const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
          if (match) image = { mime: match[1], data: Buffer.from(match[2], 'base64') };
        } catch (err) { console.warn('[relay] could not download image:', err.message); }
      }
      const kind = m.type === 'chat' ? 'text' : m.type === 'image' ? 'image' : 'other';
      const label = { ptt: 'voice message', audio: 'audio file', video: 'video', document: 'document', sticker: 'sticker', location: 'location', vcard: 'contact card' }[m.type] || m.type;
      await onMessage({ ...m, kind, image, body: kind === 'other' ? label : m.body });
    } catch (err) { console.error('[relay] message handler failed:', err); }
  }

  async function start() {
    stopping = false;
    set({ status: 'starting', qr: null, detail: '' });
    try {
      const { create, ev } = (await import('@open-wa/wa-automate')).default;
      if (!listening) { listening = true; ev.onAny(async (name, payload) => {
        if (name === 'launch.auth.qr.generated') set({ status: 'qr', qr: await toDataUrl(payload?.details?.qr) });
        else if (name === 'launch.auth.qr.scanned') set({ status: 'starting', qr: null, detail: 'QR scanned, loading chats…' });
        else if (name === 'session.connection.disconnected' && state.status === 'connected') set({ status: 'disconnected', detail: payload?.details?.reason || '' });
      }); }
      client = await create({
        sessionId: SESSION_ID,
        sessionDataPath: SESSION_DIR,
        userDataDir: path.join(SESSION_DIR, 'profile'),
        headless: true,
        inDocker: true,
        chromiumArgs: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        allowDangerousBrowserArgs: true,
        ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { useChrome: true }),
        ...(process.env.OPENWA_LICENSE_KEY ? { licenseKey: process.env.OPENWA_LICENSE_KEY } : {}),
        qrTimeout: 0, authTimeout: 0,
        qrLogSkip: true, disableSpins: true, skipUpdateCheck: true,
        killProcessOnBrowserClose: false, killClientOnLogout: false,
      });
      let me = null;
      try { me = await client.getHostNumber(); } catch { /* optional */ }
      retry = 0;
      set({ status: 'connected', qr: null, me, detail: '' });
      client.onAnyMessage(handle);
      client.onLogout(() => { set({ status: 'disconnected', me: null, detail: 'Logged out from the phone' }); restart(3000); });
      client.onStateChanged((st) => {
        if (['CONFLICT', 'UNPAIRED', 'UNLAUNCHED', 'DISCONNECTED'].includes(String(st))) set({ status: 'disconnected', detail: String(st) });
        else if (String(st) === 'CONNECTED') set({ status: 'connected', detail: '' });
      });
    } catch (err) {
      console.error('[relay] failed to start:', err?.message || err);
      client = null;
      if (stopping) return;
      set({ status: 'error', qr: null, detail: String(err?.message || err).slice(0, 300) });
      restart(Math.min(60_000, 5000 * 2 ** retry++));
    }
  }

  async function stop() {
    stopping = true;
    const c = client; client = null;
    try { await c?.stop(); } catch { /* already gone */ }
  }

  function restart(delay = 0) { setTimeout(async () => { await stop(); start(); }, delay); }

  function remember(chatId, body) {
    const list = recentlySent.get(chatId) || [];
    list.push({ body, at: Date.now() });
    recentlySent.set(chatId, list.slice(-20));
  }

  return {
    state: () => ({ ...state }),
    start,
    restart,
    async logout() { // forget the linked phone and show a fresh QR code
      await stop();
      fs.rmSync(SESSION_DIR, { recursive: true, force: true });
      set({ status: 'starting', qr: null, me: null, detail: '' });
      start();
    },
    async sendText(chatId, text) {
      if (!client || state.status !== 'connected') throw new Error('WhatsApp is not connected');
      remember(chatId, text);
      await client.sendText(chatId, text);
      client.sendSeen(chatId).catch(() => {});
    },
    async sendImage(chatId, dataUrl, filename, caption) {
      if (!client || state.status !== 'connected') throw new Error('WhatsApp is not connected');
      remember(chatId, caption || '');
      await client.sendImage(chatId, dataUrl, filename || 'image.jpg', caption ? { caption } : undefined);
    },
  };
}

// Used when RELAY=off: the app runs with the built-in test chat only.
export function createOfflineRelay() {
  const state = { status: 'off', qr: null, me: null, detail: 'WhatsApp relay is switched off (RELAY=off)' };
  const fail = async () => { throw new Error('WhatsApp relay is switched off'); };
  return { state: () => state, start() {}, restart() {}, logout: fail, sendText: fail, sendImage: fail };
}
