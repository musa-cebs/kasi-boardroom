// Kasi Boardroom's own Postgres connection — entirely separate from the Health
// Sweets / VendorAI database. Nothing here is shared with that system.
// Inert until DATABASE_URL is set (Vercel Postgres/Neon via the Storage tab).
const { Pool } = require('pg');

function isConfigured() {
  return !!process.env.DATABASE_URL;
}

let pool;
function getPool() {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set.');
    pool = new Pool({
      connectionString: url,
      max: 3,
      idleTimeoutMillis: 10_000,
      ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false }
    });
  }
  return pool;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kb_agents (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  online BOOLEAN NOT NULL DEFAULT FALSE,
  clocked_in_at TIMESTAMPTZ,
  last_active_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS kb_conversations (
  phone TEXT PRIMARY KEY,
  display_name TEXT,
  assigned_agent_id INT REFERENCES kb_agents(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ,
  first_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_inbound_at TIMESTAMPTZ,
  last_message_preview TEXT,
  needs_reply BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS kb_messages (
  id SERIAL PRIMARY KEY,
  phone TEXT NOT NULL,
  sender TEXT NOT NULL, -- 'customer' | 'agent'
  agent_id INT REFERENCES kb_agents(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  wa_message_id TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS kb_lead_contacts (
  id SERIAL PRIMARY KEY,
  phone TEXT NOT NULL,
  agent_name TEXT,
  method TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kb_lead_contacts_phone ON kb_lead_contacts (phone, created_at DESC);
CREATE TABLE IF NOT EXISTS kb_health (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE kb_agents ADD COLUMN IF NOT EXISTS receives_leads BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE kb_conversations ADD COLUMN IF NOT EXISTS bot_state TEXT;
ALTER TABLE kb_conversations ADD COLUMN IF NOT EXISTS bot_data JSONB NOT NULL DEFAULT '{}'::jsonb;
`;

let ensured;
async function ensureSchema() {
  if (!ensured) {
    // Don't cache a failure: a dropped connection on a cold start must not poison this instance.
    ensured = getPool().query(SCHEMA).catch((e) => { ensured = null; throw e; });
  }
  await ensured;
}

async function query(text, params) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await ensureSchema();
      const r = await getPool().query(text, params);
      return r.rows;
    } catch (e) {
      lastErr = e;
      const transient = /ECONNRESET|ETIMEDOUT|socket disconnected|Connection terminated|EPIPE/i.test(String(e && (e.code || e.message)));
      if (!transient) throw e;
    }
  }
  throw lastErr;
}

module.exports = { isConfigured, query };
