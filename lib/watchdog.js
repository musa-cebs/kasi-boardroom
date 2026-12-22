// Intake watchdog. The Make scenario that turns sign-ups into GoHighLevel contacts can switch itself
// off, and Make keeps accepting (and queueing) sign-ups while it is off, so nothing else notices.
// This checks the scenario, and switches it back on if it is off. It runs whenever the system is
// already busy (a form checks a phone number, or the bot registers someone), at most once a minute.
// Needs MAKE_API_TOKEN (scopes: scenarios:read, scenarios:write). Inert without it.
const db = require('./db');

const SCENARIO = 8918571;
const BASE = 'https://eu1.make.com/api/v2';

async function check() {
  const token = process.env.MAKE_API_TOKEN;
  if (!token || !db.isConfigured()) return null;
  // Cross-instance throttle: only one check per minute.
  const gate = await db.query(
    `INSERT INTO kb_health (key, value, updated_at) VALUES ('intake_check', 'ok', now())
     ON CONFLICT (key) DO UPDATE SET updated_at = now() WHERE kb_health.updated_at < now() - interval '60 seconds'
     RETURNING 1`
  );
  if (!gate.length) return null;
  const h = { Authorization: 'Token ' + token, 'Content-Type': 'application/json' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const r = await fetch(BASE + '/scenarios/' + SCENARIO, { headers: h, signal: ctl.signal });
    if (!r.ok) { await note('check_failed', 'Make API answered ' + r.status); return 'check_failed'; }
    const j = await r.json();
    const sc = j.scenario || j;
    if (sc.isActive) return 'ok';
    const s = await fetch(BASE + '/scenarios/' + SCENARIO + '/start', { method: 'POST', headers: h, signal: ctl.signal });
    await note(s.ok ? 'restarted' : 'restart_failed', s.ok ? 'Found switched off and restarted' : 'Found switched off; restart answered ' + s.status);
    return s.ok ? 'restarted' : 'restart_failed';
  } catch (e) {
    return 'error';
  } finally { clearTimeout(timer); }
}

async function note(kind, detail) {
  await db.query(
    `INSERT INTO kb_health (key, value, updated_at) VALUES ('intake_event', $1, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [kind + '|' + detail]
  );
}

async function status() {
  const rows = await db.query(`SELECT value, updated_at FROM kb_health WHERE key = 'intake_event'`);
  const t = await db.query(`SELECT updated_at FROM kb_health WHERE key = 'intake_check'`);
  const [kind, detail] = rows[0] ? String(rows[0].value).split('|') : [null, null];
  return {
    configured: !!process.env.MAKE_API_TOKEN,
    lastEvent: kind ? { kind, detail, at: rows[0].updated_at } : null,
    lastCheckAt: t[0] ? t[0].updated_at : null
  };
}
module.exports = { check, status };
