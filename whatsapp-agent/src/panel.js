// Subscription panel: a generic REST backend. Every call is
//   GET ${PANEL_API_URL}?action=...&api_key=${PANEL_API_KEY}&...
// and answers with a JSON array. URL and key come from the environment only.
import './config.js'; // loads .env

const TIMEOUT_MS = 20_000;
const MAX_RESULT_CHARS = 6000;

export const panelConfigured = () => Boolean(process.env.PANEL_API_URL && process.env.PANEL_API_KEY);

async function request(action, params = {}) {
  if (!panelConfigured()) throw new Error('Panel is not configured (set PANEL_API_URL and PANEL_API_KEY).');
  const key = process.env.PANEL_API_KEY;
  const url = new URL(process.env.PANEL_API_URL);
  url.searchParams.set('action', action);
  url.searchParams.set('api_key', key);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));

  let res, body;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } });
    body = await res.text();
  } catch (err) {
    // Never surface the URL (it carries the key) in an error.
    throw new Error(err.name === 'TimeoutError' ? 'Panel did not answer in time.' : 'Could not reach the panel.');
  }
  if (!res.ok) throw new Error(`Panel answered HTTP ${res.status}.`);
  try { return JSON.parse(body); } catch { throw new Error('Panel answer was not valid JSON.'); }
}

// ---- input checks ----------------------------------------------------------
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const oneOf = (name, v, allowed) => {
  const s = str(v);
  if (!allowed.includes(s)) throw new Error(`"${name}" must be one of: ${allowed.join(', ')}.`);
  return s;
};
const TYPES = ['m3u', 'mag'];
const SUBS = ['1', '3', '6', '12'];

/** Each tool: validate(input) → clean query params (throws on bad input). */
export const PANEL_TOOLS = {
  check_account: {
    write: false, action: 'device_info', label: 'Check account',
    validate(i) {
      const username = str(i.username), password = str(i.password), mac = str(i.mac);
      if (mac) return { mac };
      if (username && password) return { username, password };
      throw new Error('Give either "username" and "password", or "mac".');
    },
  },
  list_packages: { write: false, action: 'bouquet', label: 'List packages', validate: () => ({}) },
  check_reseller_credits: { write: false, action: 'reseller', label: 'Check reseller credits', validate: () => ({}) },

  create_account: {
    write: true, action: 'new', label: 'Create account',
    validate(i) {
      const type = oneOf('type', i.type, TYPES);
      const out = { type, sub: oneOf('sub', i.sub, SUBS), pack: str(i.pack) };
      if (!out.pack) throw new Error('"pack" (package id) is required. Use list_packages to find it.');
      if (str(i.user)) {
        if (type !== 'mag') throw new Error('"user" is only for type "mag".');
        out.user = str(i.user);
      }
      if (str(i.country)) out.country = str(i.country);
      if (str(i.notes)) out.notes = str(i.notes).slice(0, 300);
      return out;
    },
  },
  renew_account: {
    write: true, action: 'renew', label: 'Renew account',
    validate(i) {
      const type = oneOf('type', i.type, TYPES);
      const out = { type, sub: oneOf('sub', i.sub, SUBS) };
      if (type === 'm3u') {
        out.username = str(i.username); out.password = str(i.password);
        if (!out.username || !out.password) throw new Error('Type "m3u" needs "username" and "password".');
      } else {
        out.mac = str(i.mac);
        if (!out.mac) throw new Error('Type "mag" needs "mac".');
      }
      return out;
    },
  },
  set_account_status: {
    write: true, action: 'device_status', label: 'Enable / disable account',
    validate(i) {
      const id = str(i.id);
      if (!id) throw new Error('"id" (the account\'s user_id from check_account) is required.');
      return { id, status: oneOf('status', i.status, ['enable', 'disable']) };
    },
  },
};

export const isPanelTool = (name) => Object.hasOwn(PANEL_TOOLS, name);
export const isWriteTool = (name) => Boolean(PANEL_TOOLS[name]?.write);
export const validatePanelInput = (name, input) => PANEL_TOOLS[name].validate(input && typeof input === 'object' ? input : {});

/** Run a panel tool. Returns the panel's JSON as a (size-capped) string. */
export async function runPanelTool(name, input) {
  const tool = PANEL_TOOLS[name];
  if (!tool) throw new Error(`Unknown panel tool: ${name}`);
  const data = await request(tool.action, tool.validate(input && typeof input === 'object' ? input : {}));
  const text = JSON.stringify(data);
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}… (truncated)` : text;
}
