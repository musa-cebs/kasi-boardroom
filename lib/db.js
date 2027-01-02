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
ALTER TABLE kb_messages ADD COLUMN IF NOT EXISTS channel TEXT;
CREATE TABLE IF NOT EXISTS kb_sms_sent (phone TEXT NOT NULL, msg_hash TEXT NOT NULL, sent_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (phone, msg_hash));
CREATE TABLE IF NOT EXISTS kb_wa_sent (phone TEXT PRIMARY KEY, template TEXT NOT NULL, status TEXT NOT NULL, wa_id TEXT, error TEXT, sent_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_survey_wa (phone TEXT PRIMARY KEY, idx INT NOT NULL DEFAULT 0, answers JSONB NOT NULL DEFAULT '{}', updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_ai_log (id SERIAL PRIMARY KEY, phone TEXT NOT NULL, q TEXT, a TEXT, topic TEXT, hot BOOLEAN NOT NULL DEFAULT FALSE, unknown BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_survey (phone TEXT PRIMARY KEY, answers JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_wa_remind (phone TEXT PRIMARY KEY, status TEXT NOT NULL, wa_id TEXT, error TEXT, sent_at TIMESTAMPTZ NOT NULL DEFAULT now(), delivered_at TIMESTAMPTZ, read_at TIMESTAMPTZ);
ALTER TABLE kb_wa_sent ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE kb_wa_sent ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS kb_health (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS kb_otp (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kb_joined (
  id SERIAL PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  name TEXT,
  town TEXT,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  fresh BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO kb_joined (phone, name, joined_at, fresh) SELECT phone, max(name), min(created_at), false FROM kb_sessions GROUP BY phone ON CONFLICT (phone) DO NOTHING;
CREATE TABLE IF NOT EXISTS kb_otp_log (id SERIAL PRIMARY KEY, phone TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS kb_sessions (
  token_hash TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS kb_posts (
  id SERIAL PRIMARY KEY,
  body TEXT NOT NULL,
  author TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS kb_library (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  descr TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  len TEXT NOT NULL DEFAULT '',
  added_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE kb_library ADD COLUMN IF NOT EXISTS poster TEXT;
CREATE TABLE IF NOT EXISTS kb_calls (
  id SERIAL PRIMARY KEY,
  phone TEXT NOT NULL,
  person TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  agent TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kb_calls_phone_idx ON kb_calls (phone, id DESC);
CREATE TABLE IF NOT EXISTS kb_reactions (
  post_id INT NOT NULL REFERENCES kb_posts(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  emoji TEXT NOT NULL,
  PRIMARY KEY (post_id, phone)
);
ALTER TABLE kb_posts ADD COLUMN IF NOT EXISTS author_phone TEXT;
CREATE TABLE IF NOT EXISTS kb_push (
  endpoint TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'on',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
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
