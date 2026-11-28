// Default settings. Everything here is editable from the "Instructions" screen.

export const DEFAULT_INSTRUCTIONS = `# About the business
(Describe your business in 2-3 lines: what you sell, who your customers are.)

# Products and prices
- Plan A — 1 month — €00
- Plan B — 12 months — €00
(List every plan, what is included, and the price.)

# How customers pay / renew
- Renewal link: https://example.com/renew
- Payment methods: card, PayPal, bank transfer (IBAN: ...)
- After payment, ask the customer for a screenshot of the receipt, then hand over to a human to activate.

# Technical support guide
- Step-by-step fixes for the most common problems (installation, login, connection, device setup...).
- What information to collect before troubleshooting (device, app version, error message, screenshot).

# Upsell rules
- When a customer on a monthly plan renews, offer the 12-month plan and explain the saving.
- Offer add-ons only when they solve the customer's actual problem.

# When to hand over to a human
- Refund requests, angry customers, payment received and waiting for activation, anything not covered above.

# Tone
Friendly, professional, short messages. Never invent prices, links or policies that are not written here.`;

export const DEFAULT_SETTINGS = {
  agentEnabled: false,          // master switch
  businessName: 'Support',
  agentName: 'Alex',
  instructions: DEFAULT_INSTRUCTIONS,
  model: 'claude-haiku-5-5',
  effort: 'medium',
  defaultLanguage: 'English',
  replyDelaySec: 6,             // wait for the customer to finish typing
  historyMessages: 40,          // how many past messages the agent re-reads
  skills: {
    webSearch: true,            // look things up online
    vision: true,               // read screenshots / photos
    collectInfo: true,          // save customer details to the profile
    upsell: true,
    renewals: true,
    panel: true,                // subscription panel tools (needs PANEL_API_URL / PANEL_API_KEY)
  },
  replyToGroups: false,
  handoffNotice: true,          // agent tells the customer a human is taking over
};

// USD per million tokens, used only for the cost estimate shown in the app.
export const MODELS = {
  'claude-haiku-5-5': { label: 'Haiku 5.5 — cheapest, fast', in: 0.1, out: 0.5 },
  'claude-sonnet-5-5': { label: 'Sonnet 5.5 — smarter, mid price', in: 2, out: 10 },
  'claude-opus-5-5': { label: 'Opus 5.5 — most capable, highest price', in: 4, out: 20 },
};
