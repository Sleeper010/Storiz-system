# WhatsApp Support Desk

A self-hosted customer-support desk for WhatsApp:

- **Relay** — [OpenWA](https://github.com/open-wa/wa-automate-nodejs) (v5) links your WhatsApp number by QR code.
- **Agent** — Claude answers customers in their own language, reads screenshots, looks things up online, remembers customer details, handles renewals and upsells, and hands over to you when needed.
- **Inbox** — a WhatsApp-style web app (installable on phone/desktop) to read every chat, reply yourself, switch the agent on/off, and edit the agent's instructions in one place.

![Inbox](docs/inbox.png)

## Install on a Hostinger VPS

You need a VPS with Docker (Hostinger's "Ubuntu with Docker" template works; 2 GB RAM or more) and a Claude API key from <https://platform.claude.com>.

```bash
ssh root@YOUR_VPS_IP
```

```bash
git clone -b claude/eager-fermat-qmcpmu https://github.com/sleeper010/storiz-system.git && cd storiz-system/whatsapp-agent
```

```bash
cp .env.example .env && nano .env
```

Set `ADMIN_PASSWORD` (long and private) and `ANTHROPIC_API_KEY`, save, then:

```bash
docker compose up -d --build
```

### Open the inbox

The app is private by default (only reachable from the VPS). From your own computer:

```bash
ssh -N -L 3100:localhost:3100 root@YOUR_VPS_IP
```

Then open <http://localhost:3100> and sign in.

To reach it from your phone instead, point a domain at the VPS, set `DOMAIN=inbox.yourdomain.com` in `.env`, and run:

```bash
docker compose --profile https up -d
```

It is then at `https://inbox.yourdomain.com` with automatic HTTPS. Use "Add to Home Screen" / "Install app" in the browser to use it like an app.

## First run

1. **Instructions** (document icon) — replace the template with your real products, prices, renewal/payment links and troubleshooting steps. Save.
2. **Chats → Test chat** — write as a customer (text or screenshot) and check the agent's answers. Nothing is sent to WhatsApp from here.
3. **Connection** (QR icon) — scan the QR code with WhatsApp → Linked devices → Link a device.
4. Turn on **Agent** at the top of Chats when you are happy.

## How it behaves

- The master switch turns the agent on for all chats; each chat has its own switch to override it.
- When you reply yourself (from the inbox or from the phone), the agent does not talk over you.
- When the agent hands a chat over (refund, complaint, payment to activate, anything not in your instructions), the chat is marked **Needs you** and the agent stays quiet there until you press **Give back to agent**.
- The agent re-reads the last 40 messages plus the saved customer profile on every reply, so it keeps full context.
- Voice notes, videos and documents are shown as placeholders; the agent asks the customer to type or send a screenshot.
- Group chats are ignored unless you enable them.

## Subscription panel (optional)

Set `PANEL_API_URL` and `PANEL_API_KEY` in `.env` to connect the agent to your subscription backend (every call is `GET ${PANEL_API_URL}?action=...&api_key=${PANEL_API_KEY}`), then restart.

- **Runs on its own (read-only):** `check_account`, `list_packages`, `check_reseller_credits`.
- **Waits for you:** `create_account`, `renew_account`, `set_account_status`. The agent's request appears as a card in the chat with **Approve** / **Reject**, the chat is marked **Needs you**, and the agent stays quiet there until you decide. It then tells the customer the outcome.

Switch the whole thing off under Instructions → Skills → **Subscription panel**.

## Cost

The default model is Claude Haiku 5.5 (the cheapest). A typical reply costs a small fraction of a cent; the Instructions screen shows a running estimate. You can switch to Sonnet or Opus there for harder support work. Web searches are billed separately by Anthropic per search.

## Good to know

- This uses WhatsApp Web automation, not the official WhatsApp Business API. WhatsApp can restrict numbers that behave like spam. Reply to people who message you, avoid bulk outbound messages, and consider using a dedicated business number.
- OpenWA is free for this use under its own licence (see its repository). Some extra OpenWA features need a paid key (`OPENWA_LICENSE_KEY`).
- All data (chats, images, WhatsApp session) lives in `./data`. Back it up; delete it to start fresh.

## Useful commands

```bash
docker compose logs -f app
```

```bash
git pull && docker compose up -d --build
```

## Run without Docker

Needs Node 22.21+, Chrome/Chromium and `zstd` installed.

```bash
npm ci && CHROME_PATH=/usr/bin/chromium npm start
```

`RELAY=off npm start` runs the inbox with only the Test chat (no WhatsApp).
