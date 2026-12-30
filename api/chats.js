// Kasi Boardroom agent API: clock in/out, list chats, read one conversation, send a
// reply. Password-gated (x-agent-key), used only by /team/chats. Separate database
// and separate WhatsApp number from the Health Sweets bot — nothing shared.
// Environment variables (set in Vercel, production):
//   AGENT_KEY                 - shared password for this page
//   DATABASE_URL               - set by the Storage tab (Postgres/Neon)
//   WHATSAPP_ACCESS_TOKEN       - Meta permanent access token
//   WHATSAPP_PHONE_NUMBER_ID    - Meta's phone number id for 0820944507 (or the real number later)
const crypto = require('crypto');
const db = require('../lib/db');
const { getContacts } = require('../lib/kbcontacts');
const { autoAssign } = require('../lib/assign');

// Same number written differently (0821234567, +27 82 123 4567, 27821234567) must match.
function normPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  d = d.replace(/^00/, '').replace(/^0/, '27').replace(/^270/, '27');
  return d;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function sendWhatsapp(phone, body) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) throw new Error('WhatsApp sending is not configured yet.');
  const r = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body } })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('WhatsApp send failed: ' + (j.error && j.error.message || r.status));
  return j.messages && j.messages[0] && j.messages[0].id;
}


// ---- Broadcast SMS (anyone signed in to the app): Lerato writes one message and sends it to everyone registered. ----
const GSM = /^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-.\/:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\\[~\]|€]*$/;
function plainSms(t) { return String(t).replace(/[\u2013\u2014]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u2026/g, '...').replace(/\u00A0/g, ' '); }
function smsParts(t) {
  const len = [...t].length;
  if (!len) return 0;
  if (GSM.test(t)) return len <= 160 ? 1 : Math.ceil(len / 153);
  return len <= 70 ? 1 : Math.ceil(len / 67);
}
// ---- WhatsApp template send (first message with the app link), sent by Lerato from the WhatsApp page ----
const WA_TEMPLATE = 'kasi_registration_confirmed';
const WA_REMIND = 'kasi_app_reminder';
const WA_DAILY = parseInt(process.env.WA_DAILY || '250', 10);
const WA_SMS_CUTOFF = '2026-12-24T21:00:00Z';
const WA_SMS_ERA_END = '2026-12-26T10:21:00Z'; // set to the moment registrations switch to WhatsApp
function waFirst(name) {
  const f = String(name || '').trim().split(/\s+/)[0] || '';
  return /^[A-Za-z\u00C0-\u024F'’-]{2,30}$/.test(f) ? f : 'there';
}
async function sendTemplate(to, first, tname) {
  const r = await fetch('https://graph.facebook.com/v21.0/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/messages', {
    method: 'POST', headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: tname || WA_TEMPLATE, language: { code: 'en' },
      components: [{ type: 'body', parameters: [{ type: 'text', parameter_name: 'first_name', text: first }] }] } })
  });
  const j = await r.json().catch(function () { return {}; });
  if (!r.ok) return { ok: false, code: j.error && j.error.code, error: (j.error && (j.error.error_data && j.error.error_data.details || j.error.message)) || ('HTTP ' + r.status) };
  return { ok: true, id: j.messages && j.messages[0] && j.messages[0].id };
}
async function waSendBatch(batch) {
  let okN = 0, failN = 0, abort = '';
  for (let i = 0; i < batch.length && !abort; i += 8) {
    await Promise.all(batch.slice(i, i + 8).map(async function (p) {
      const claim = await db.query(`INSERT INTO kb_wa_sent (phone, template, status) VALUES ($1, $2, 'sending') ON CONFLICT (phone) DO UPDATE SET status = 'sending', sent_at = now() WHERE kb_wa_sent.status = 'failed' RETURNING 1`, [p.n, WA_TEMPLATE]);
      if (!claim.length) return; // someone else already claimed this person
      const r = await sendTemplate(p.n, waFirst(p.name));
      if (r.ok) {
        okN++;
        await db.query(`UPDATE kb_wa_sent SET status = 'sent', wa_id = $2, sent_at = now() WHERE phone = $1`, [p.n, r.id || null]);
      } else if (r.code === 132001 || r.code === 132000 || r.code === 190 || r.code === 100) {
        abort = r.error; await db.query(`DELETE FROM kb_wa_sent WHERE phone = $1`, [p.n]);
      } else { failN++; await db.query(`UPDATE kb_wa_sent SET status = 'failed', error = $2 WHERE phone = $1`, [p.n, String(r.error).slice(0, 300)]); }
    }));
  }
  return { okN, failN, abort };
}
async function waAutoGet() {
  const r = await db.query(`SELECT value FROM kb_health WHERE key = 'wa-auto'`);
  try { return r[0] ? JSON.parse(r[0].value) : { on: false }; } catch (e) { return { on: false }; }
}
async function waAutoSave(o) {
  await db.query(`INSERT INTO kb_health (key, value) VALUES ('wa-auto', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(o)]);
}
// Daily automatic send: only when switched on, up to the daily limit, oldest registrations first.
async function waRunDaily(token, budgetMs, maxSend) {
  const auto = await waAutoGet();
  if (!auto.on) return { ran: false, reason: 'automatic sending is off' };
  const sastMin = ((new Date().getUTCHours() + 2) % 24) * 60 + new Date().getUTCMinutes();
  if (sastMin < 450 || sastMin >= 1080) return { ran: false, reason: 'outside sending hours (07:30 to 18:00 South African time)' };
  maxSend = Math.max(1, Math.min(250, maxSend || 15));
  const cd = await db.query(`SELECT value FROM kb_health WHERE key = 'wa-cooldown'`);
  if (cd[0] && Date.parse(cd[0].value) > Date.now()) return { ran: false, reason: 'paused after a WhatsApp rate limit, until ' + cd[0].value };
  let probe = !!cd[0]; // recently rate limited: try a few first and check they are accepted
  const t0 = Date.now(); let sent = 0, failed = 0, error = '';
  for (;;) {
    const st = await waState(token, []);
    const take = Math.min(probe ? 5 : 40, st.remaining, st.pending.length, maxSend - sent);
    if (take <= 0) {
      if (sent >= maxSend && st.pending.length && st.remaining > 0) return { ran: true, sent, failed, left: st.pending.length };
      if (!st.pending.length) { auto.on = false; auto.finishedAt = new Date().toISOString(); await waAutoSave(auto); }
      return { ran: true, sent, failed, left: st.pending.length, finished: !st.pending.length };
    }
    if (Date.now() - t0 > budgetMs) return { ran: true, sent, failed, left: st.pending.length, timeBudget: true };
    const grp = st.pending.slice(0, take);
    const r = await waSendBatch(grp);
    sent += r.okN; failed += r.failN;
    if (probe && !r.abort) {
      await new Promise(function (ok) { setTimeout(ok, 20000); });
      const bad = await db.query(`SELECT 1 FROM kb_wa_sent WHERE phone = ANY($1) AND status = 'failed' AND error LIKE '131048%'`, [grp.map(function (x) { return x.n; })]);
      if (bad.length) return { ran: true, sent, failed, left: st.pending.length - sent, stillLimited: true };
      probe = false; await db.query(`DELETE FROM kb_health WHERE key = 'wa-cooldown'`);
    }
    if (r.abort) { auto.on = false; auto.stoppedBy = 'Meta error: ' + r.abort; await waAutoSave(auto); return { ran: true, sent, failed, error: r.abort }; }
  }
}
// Reminder to people who were messaged but have not signed in. Own switch (kb_health 'wa-remind'), own record table, never twice per person.
async function remindEligible(token) {
  const a = await broadcastAudience(token, 'all');
  const wa = {}; (await db.query(`SELECT phone, status, sent_at FROM kb_wa_sent WHERE template = $1`, [WA_TEMPLATE])).forEach(function (x) { wa[x.phone] = x; });
  const sms = {}; (await db.query(`SELECT DISTINCT phone FROM kb_sms_sent`)).forEach(function (x) { sms[x.phone] = 1; });
  const joined = {}; (await db.query(`SELECT phone FROM kb_joined`)).forEach(function (x) { joined[x.phone] = 1; });
  const rem = {}; (await db.query(`SELECT phone, status FROM kb_wa_remind`)).forEach(function (x) { rem[x.phone] = x.status; });
  const c0 = Date.parse(WA_SMS_CUTOFF), c1 = Date.parse(WA_SMS_ERA_END);
  return a.list.filter(function (x) {
    const n = x.n, w = wa[n], t = Date.parse(x.added);
    if (joined[n.slice(-9)]) return false;
    if (rem[n] && rem[n] !== 'failed') return false;
    if (w && w.status === 'sent') return Date.now() - Date.parse(w.sent_at) > 24 * 3600e3; // first message at least a day old
    if (w) return false; // waiting / undelivered / retrying
    return !!(sms[n] || (!isNaN(t) && t >= c0 && t < c1));
  }).sort(function (x, y) { return String(x.added).localeCompare(String(y.added)); });
}
async function waRemindRun(token, maxSend) {
  const sw = await db.query(`SELECT value FROM kb_health WHERE key = 'wa-remind'`);
  if (!sw[0] || sw[0].value !== '1') return { ran: false, reason: 'reminders are off' };
  const sastMin = ((new Date().getUTCHours() + 2) % 24) * 60 + new Date().getUTCMinutes();
  if (sastMin < 450 || sastMin >= 1080) return { ran: false, reason: 'outside sending hours' };
  const cd = await db.query(`SELECT value FROM kb_health WHERE key = 'wa-cooldown'`);
  if (cd[0] && Date.parse(cd[0].value) > Date.now()) return { ran: false, reason: 'paused after a WhatsApp rate limit' };
  const used = (await db.query(`SELECT (SELECT count(*) FROM kb_wa_sent WHERE template = $1 AND status IN ('sent','undelivered') AND sent_at > now() - interval '24 hours') + (SELECT count(*) FROM kb_wa_remind WHERE status IN ('sent','undelivered') AND sent_at > now() - interval '24 hours') AS n`, [WA_TEMPLATE]))[0].n;
  const elig = await remindEligible(token);
  const take = Math.min(maxSend, Math.max(0, WA_DAILY - Number(used)), elig.length);
  if (take <= 0) return { ran: true, sent: 0, left: elig.length, reason: elig.length ? 'daily limit reached' : 'nobody left to remind' };
  let okN = 0, failN = 0, stop = '';
  const batch = elig.slice(0, take);
  for (let i = 0; i < batch.length && !stop; i += 8) {
    await Promise.all(batch.slice(i, i + 8).map(async function (p) {
      const claim = await db.query(`INSERT INTO kb_wa_remind (phone, status) VALUES ($1, 'sending') ON CONFLICT (phone) DO UPDATE SET status = 'sending', sent_at = now() WHERE kb_wa_remind.status = 'failed' RETURNING phone`, [p.n]);
      if (!claim.length) return;
      const r = await sendTemplate(p.n, waFirst(p.name), WA_REMIND);
      if (r.ok) { okN++; await db.query(`UPDATE kb_wa_remind SET status = 'sent', wa_id = $2, sent_at = now() WHERE phone = $1`, [p.n, r.id || null]); }
      else if (r.code === 132001 || r.code === 132000) { stop = 'template not approved yet'; await db.query(`DELETE FROM kb_wa_remind WHERE phone = $1`, [p.n]); }
      else if (r.code === 190 || r.code === 100) { stop = 'Meta error: ' + r.error; await db.query(`DELETE FROM kb_wa_remind WHERE phone = $1`, [p.n]); await db.query(`UPDATE kb_health SET value = '0' WHERE key = 'wa-remind'`); }
      else { failN++; await db.query(`UPDATE kb_wa_remind SET status = 'failed', error = $2 WHERE phone = $1`, [p.n, String(r.error).slice(0, 300)]); }
    }));
  }
  return { ran: true, sent: okN, failed: failN, left: elig.length - okN, stopped: stop || undefined };
}
async function waState(token, extraRaw) {
  const a = await broadcastAudience(token, 'all');
  const sent = await db.query(`SELECT phone, status FROM kb_wa_sent WHERE template = $1`, [WA_TEMPLATE]);
  const done = {}; sent.forEach(function (x) { if (x.status !== 'failed') done[x.phone] = 1; });
  // People who already got the app link by SMS are left out, so nobody gets it twice.
  (await db.query(`SELECT DISTINCT phone FROM kb_sms_sent`)).forEach(function (x) { done[x.phone] = 1; });
  const extras = [];
  (Array.isArray(extraRaw) ? extraRaw : []).slice(0, 10).forEach(function (raw) { const n = normPhone(raw); if (n.length >= 10 && n.length <= 15 && extras.indexOf(n) < 0) extras.push(n); });
  const wasSent = {}; sent.forEach(function (x) { if (x.status !== 'failed') wasSent[x.phone] = 1; });
  const failed = sent.filter(function (x) { return x.status === 'failed'; }).length;
  const undelivered = sent.filter(function (x) { return x.status === 'undelivered'; }).length;
  const extraTodo = extras.filter(function (n) { return !wasSent[n]; });
  // People who registered after the registration SMS was switched back on (24 Dec, 21:00 UTC) already got the app link by SMS.
  const cutoff = Date.parse(WA_SMS_CUTOFF);
  const afterCutoff = function (x) { const t = Date.parse(x.added); return !isNaN(t) && t >= cutoff && t < Date.parse(WA_SMS_ERA_END); };
  const pending = a.list.filter(function (x) { return !done[x.n] && extras.indexOf(x.n) < 0 && !afterCutoff(x); }).sort(function (x, y) { return String(x.added).localeCompare(String(y.added)); }); // oldest registrations first
  const today = (await db.query(`SELECT count(*)::int AS n FROM kb_wa_sent WHERE template = $1 AND status IN ('sent','undelivered') AND sent_at > now() - interval '24 hours'`, [WA_TEMPLATE]))[0].n;
  return { a, pending, extraTodo, failed, undelivered, alreadySent: sent.filter(function (x) { return x.status !== 'failed'; }).length, today, remaining: Math.max(0, WA_DAILY - today) };
}

async function broadcastAudience(token, audience) {
  const cache = await getContacts(token, 30 * 1000);
  const seen = {}, list = []; let skippedStop = 0, skippedNoMarketing = 0, skippedBad = 0;
  cache.people.forEach(function (p) {
    const tags = p.tags || [];
    if (tags.indexOf('kb-applied') < 0) return;
    if (tags.indexOf('kb-unsubscribed') > -1) { skippedStop++; return; }
    if (audience === 'marketing' && tags.indexOf('kb-consent-all') < 0) { skippedNoMarketing++; return; }
    const n = normPhone(p.phone);
    if (n.length < 10 || n.length > 15) { skippedBad++; return; }
    if (seen[n]) return; seen[n] = 1;
    list.push({ n, name: p.name, added: p.added || '' });
  });
  return { list, skippedStop, skippedNoMarketing, skippedBad };
}
async function postHook(to, body) {
  const hook = process.env.BROADCAST_HOOK, k = process.env.BROADCAST_KEY;
  if (!hook || !k) throw new Error('Broadcast is not connected yet.');
  const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: k, payload: JSON.stringify({ to: to.map(function (x) { return '+' + x; }), body }) }) });
  if (!r.ok) throw new Error('The sending service refused the batch (' + r.status + ').');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (req.query && req.query.action === 'wa-register') {
    // Called by Make for each new application: send the WhatsApp welcome straight away.
    const hs = process.env.WA_HOOK_SECRET || '';
    if (!hs || !safeEqual(String(req.headers.authorization || ''), 'Bearer ' + hs)) return res.status(401).json({ error: 'Not allowed.' });
    try {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const n = normPhone(b.phone);
      if (n.length < 10 || n.length > 15) return res.status(200).json({ ok: false, reason: 'bad number' });
      if (!db.isConfigured() || !process.env.WHATSAPP_ACCESS_TOKEN) return res.status(200).json({ ok: false, reason: 'not connected' });
      const prior = await db.query(`SELECT 1 FROM kb_wa_sent WHERE phone = $1 AND status <> 'failed' UNION ALL SELECT 1 FROM kb_sms_sent WHERE phone = $1`, [n]);
      if (prior.length) return res.status(200).json({ ok: true, sent: false, reason: 'already messaged' });
      const cdw = await db.query(`SELECT value FROM kb_health WHERE key = 'wa-cooldown'`);
      if (cdw[0] && Date.parse(cdw[0].value) > Date.now()) return res.status(200).json({ ok: true, sent: false, reason: 'paused after a WhatsApp rate limit, the daily run will send it' });
      const today = (await db.query(`SELECT count(*)::int AS n FROM kb_wa_sent WHERE template = $1 AND status IN ('sent','undelivered') AND sent_at > now() - interval '24 hours'`, [WA_TEMPLATE]))[0].n;
      if (today >= WA_DAILY) return res.status(200).json({ ok: true, sent: false, reason: 'daily limit, the daily run will send it' });
      const r = await waSendBatch([{ n, name: String(b.name || '') }]);
      return res.status(200).json({ ok: !r.abort, sent: r.okN === 1, failed: r.failN, error: r.abort || undefined });
    } catch (e) { return res.status(200).json({ ok: false, error: String(e.message || e).slice(0, 200) }); }
  }
  if (req.query && req.query.action === 'wa-cron') {
    const cs = process.env.CRON_SECRET || '';
    if (!cs || !safeEqual(String(req.headers.authorization || ''), 'Bearer ' + cs)) return res.status(401).json({ error: 'Not allowed.' });
    if (!db.isConfigured() || !process.env.GHL_TOKEN || !process.env.WHATSAPP_ACCESS_TOKEN) return res.status(200).json({ ran: false, reason: 'not connected' });
    if (new Date().getUTCHours() === 16) { try { await require('../lib/digest').run(); } catch (e) { console.error('digest failed:', e && e.message); } }
    try { const mx = parseInt(req.query.max, 10) || 15; const r1 = await waRunDaily(process.env.GHL_TOKEN, 45000, Math.ceil(mx / 2)); /* first messages get half of each run; reminders get the rest */ const left = mx - ((r1 && r1.sent) || 0); const r2 = left > 0 ? await waRemindRun(process.env.GHL_TOKEN, left) : { ran: false, reason: 'first messages used this run' }; return res.status(200).json(Object.assign({}, r1, { remind: r2 })); } catch (e) { return res.status(500).json({ error: String(e.message || e).slice(0, 200) }); }
  }
  const key = process.env.AGENT_KEY;
  if (!key) return res.status(503).json({ error: 'AGENT_KEY is not set on this project.' });
  const sent = req.headers['x-agent-key'] || '';
  const ownerKey = process.env.OWNER_KEY || '';
  // Two passwords: OWNER_KEY (Lerato: sees everything) and AGENT_KEY (agents: only their own leads).
  // Until OWNER_KEY is set, the agent password keeps full access so nothing breaks.
  let role = null;
  if (sent && ownerKey && safeEqual(sent, ownerKey)) role = 'owner';
  else if (sent && safeEqual(sent, key)) role = ownerKey ? 'agent' : 'owner';
  if (!role) return res.status(401).json({ error: 'Wrong password.' });
  if (!db.isConfigured()) return res.status(200).json({ ready: false, message: 'Database is not connected yet.' });
  const me = String(req.headers['x-agent-name'] || '').trim();

  const body = typeof req.body === 'string' ? (JSON.parse(req.body || '{}')) : (req.body || {});
  const action = (req.query && req.query.action) || body.action;

  const OWNER_ONLY = ['people', 'audit', 'triage', 'ack-registered', 'remove-agent', 'backfill-enquiries', 'purge-chat', 'assign', 'claim'];
  if (role !== 'owner' && OWNER_ONLY.indexOf(action) > -1) return res.status(403).json({ error: 'Owner only.' });

  try {
    const meRow = me ? (await db.query(`SELECT id FROM kb_agents WHERE name = $1`, [me]))[0] : null;
    const myId = meRow ? meRow.id : -1;
    // An agent may only touch chats assigned to them.
    async function mayUse(phone) {
      if (role === 'owner') return true;
      const r = await db.query(`SELECT 1 FROM kb_conversations WHERE phone = $1 AND assigned_agent_id = $2`, [phone, myId]);
      return r.length > 0;
    }

    if (action === 'state') {
      const agents = await db.query(
        `SELECT id, name, online, clocked_in_at, last_active_at FROM kb_agents ORDER BY name`
      );
      const conversations = await db.query(
        `SELECT phone, display_name, assigned_agent_id, last_inbound_at, last_message_preview,
                needs_reply, first_message_at
         FROM kb_conversations ORDER BY last_inbound_at DESC NULLS LAST LIMIT 200`
      );
      if (role !== 'owner') {
        return res.status(200).json({
          ready: true, role,
          agents: agents.filter(a => a.id === myId),
          conversations: conversations.filter(c => c.assigned_agent_id === myId)
        });
      }
      try { await require('../lib/nudge').sweep(); } catch (e) { /* optional */ }
      const nowMs = Date.now(), H = 3600 * 1000;
      const att = { waiting: 0, overdue: 0, closing: 0, expired: 0, agentsOnline: agents.filter(a => a.online).length };
      conversations.forEach(c => {
        if (!c.needs_reply || !c.last_inbound_at) return;
        const age = nowMs - new Date(c.last_inbound_at).getTime();
        att.waiting++;
        if (age >= 24 * H) att.expired++;
        else if (age >= 20 * H) att.closing++;
        else if (age >= 2 * H) att.overdue++;
      });
      let health = null;
      try { health = await require('../lib/watchdog').status(); } catch (e) { /* optional */ }
      return res.status(200).json({ ready: true, role, agents, conversations, health, attention: att });
    }


    if (action === 'wa-reset-test') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      const n = normPhone(body.phone);
      if (n.length < 10) return res.status(400).json({ error: 'Enter a number.' });
      const r = await db.query(`DELETE FROM kb_wa_sent WHERE phone = $1 RETURNING 1`, [n]);
      return res.status(200).json({ ok: true, cleared: r.length });
    }
    if (action === 'ai-digest') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      const d = body.run ? await require('../lib/digest').run() : await require('../lib/digest').latest();
      return res.status(200).json({ ok: true, digest: d });
    }
    if (action === 'bot-resume') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      const n = normPhone(body.phone);
      if (n.length < 10) return res.status(400).json({ error: 'Enter a number.' });
      const r = await db.query(`UPDATE kb_conversations SET bot_state = 'done', needs_reply = FALSE WHERE phone = $1 AND bot_state = 'paused' RETURNING 1`, [n]);
      return res.status(200).json({ ok: true, resumed: r.length });
    }
    if (action === 'wa-undelivered') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      const rows = await db.query(`SELECT phone, status, error, sent_at FROM kb_wa_sent WHERE status IN ('undelivered','failed') OR phone = ANY($1) ORDER BY sent_at DESC LIMIT 50`, [(Array.isArray(body.phones) ? body.phones : []).map(normPhone)]);
      return res.status(200).json({ ok: true, rows: rows.map(function (r) { return { phone: r.phone.slice(0, 4) + '****' + r.phone.slice(-3), status: r.status, error: r.error, at: r.sent_at }; }) });
    }
    if (action === 'sms-fallback') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      if (body.on === true || body.on === false) await db.query(`INSERT INTO kb_health (key, value) VALUES ('sms-fallback', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [body.on ? '1' : '0']);
      const v = await db.query(`SELECT value FROM kb_health WHERE key = 'sms-fallback'`);
      return res.status(200).json({ ok: true, on: !v[0] || v[0].value === '1' });
    }
    if (action === 'wa-people') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(503).json({ error: 'Registrations are not connected.' });
      const aud = await broadcastAudience(token, 'all');
      const wa = {}; (await db.query(`SELECT phone, status, sent_at FROM kb_wa_sent WHERE template = $1`, [WA_TEMPLATE])).forEach(function (x) { wa[x.phone] = x; });
      const sms = {}; (await db.query(`SELECT DISTINCT phone FROM kb_sms_sent`)).forEach(function (x) { sms[x.phone] = 1; });
      const joined = {}; (await db.query(`SELECT phone, joined_at FROM kb_joined`)).forEach(function (x) { joined[x.phone] = x.joined_at; });
      const c0 = Date.parse(WA_SMS_CUTOFF), c1 = Date.parse(WA_SMS_ERA_END);
      const people = aud.list.map(function (x) {
        const t = Date.parse(x.added), w = wa[x.n];
        let msg = 'waiting';
        if (w && w.status === 'sent') msg = 'sent'; else if (w && w.status === 'undelivered') msg = 'undelivered'; else if (w && w.status === 'failed') msg = 'retrying';
        else if (sms[x.n] || (!isNaN(t) && t >= c0 && t < c1)) msg = 'sms';
        const sentOk = msg === 'sent' || msg === 'sms';
        return { n: x.n, name: x.name, added: x.added, msg, signedIn: !!joined[x.n.slice(-9)], at: w ? w.sent_at : null, messaged: sentOk };
      }).sort(function (a, b) { return String(a.added).localeCompare(String(b.added)); });
      const c = { total: people.length, waiting: 0, sent: 0, sms: 0, undelivered: 0, retrying: 0, signedIn: 0, notSignedIn: 0 };
      people.forEach(function (p) { c[p.msg]++; if (p.signedIn) c.signedIn++; else if (p.messaged) c.notSignedIn++; });
      return res.status(200).json({ ok: true, counts: c, people });
    }
    if (action === 'wa-remind') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      if (typeof body.on === 'boolean') await db.query(`INSERT INTO kb_health (key, value) VALUES ('wa-remind', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`, [body.on ? '1' : '0']);
      const sw = await db.query(`SELECT value FROM kb_health WHERE key = 'wa-remind'`);
      const elig = await remindEligible(process.env.GHL_TOKEN);
      const rc = await db.query(`SELECT status, count(*)::int AS n FROM kb_wa_remind GROUP BY status`);
      const why = await db.query(`SELECT 'reminder' AS kind, status, left(coalesce(error, 'no reason recorded'), 140) AS error, count(*)::int AS n FROM kb_wa_remind WHERE status IN ('failed','undelivered') GROUP BY 1, 2, 3
        UNION ALL SELECT 'first message', status, left(coalesce(error, 'no reason recorded'), 140), count(*)::int FROM kb_wa_sent WHERE status IN ('failed','undelivered') GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC`);
      return res.status(200).json({ ok: true, on: !!(sw[0] && sw[0].value === '1'), toRemind: elig.length, sofar: rc, whyFailed: why });
    }
    if (action === 'wa-auto') {
      if (role !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      const cur = await waAutoGet();
      if (body.probeNext === true) await db.query(`INSERT INTO kb_health (key, value) VALUES ('wa-cooldown', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [new Date(Date.now() - 1000).toISOString()]);
      if (body.on === true) await waAutoSave({ on: true, since: new Date().toISOString(), by: me || 'Admin' });
      else if (body.on === false) await waAutoSave({ on: false, stoppedBy: me || 'Admin', stoppedAt: new Date().toISOString() });
      return res.status(200).json({ ok: true, auto: await waAutoGet(), before: cur });
    }
    if (action === 'wa-status' || action === 'wa-test' || action === 'wa-send') {
      if (!process.env.WHATSAPP_ACCESS_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) return res.status(503).json({ error: 'WhatsApp is not connected.' });
      if (action === 'wa-test') {
        const n = normPhone(body.phone);
        if (n.length < 10) return res.status(400).json({ error: 'Enter your own number first.' });
        const r = await sendTemplate(n, waFirst(body.name));
        if (!r.ok) return res.status(502).json({ error: r.code === 132001 ? 'Meta has not approved the template yet (or it is not on this WhatsApp account). ' + r.error : r.error });
        return res.status(200).json({ ok: true, sentTo: n });
      }
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(503).json({ error: 'Registrations are not connected.' });
      const st = await waState(token, body.extra);
      const plan = Math.min(st.pending.length + st.extraTodo.length, st.remaining);
      const summary = { ok: true, template: WA_TEMPLATE, registered: st.a.list.length, alreadySent: st.alreadySent, failed: st.failed, undelivered: st.undelivered, pending: st.pending.length, sentToday: st.today, dailyLimit: WA_DAILY, remainingToday: st.remaining, plan, skippedStop: st.a.skippedStop };
      if (action === 'wa-status') { summary.auto = await waAutoGet(); return res.status(200).json(summary); }
      const planned = parseInt(body.plan, 10), already = parseInt(body.already, 10) || 0;
      if (!planned || Number(body.confirm) !== planned || planned > WA_DAILY) return res.status(400).json({ error: 'Type the exact number of people to confirm.' });
      const take = Math.min(40, planned - already, st.remaining, st.pending.length + st.extraTodo.length);
      if (take <= 0) return res.status(200).json(Object.assign(summary, { batch: 0, finished: true }));
      const named = {}; (Array.isArray(body.extra) ? body.extra : []).forEach(function (r) { named[normPhone(r)] = String((body.extraNames && body.extraNames[r]) || ''); });
      const batch = st.extraTodo.map(function (n) { return { n, name: named[n] || '' }; }).concat(st.pending).slice(0, take);
      const { okN, failN, abort } = await waSendBatch(batch);
      if (abort) return res.status(502).json({ error: 'Stopped: ' + abort, sent: okN });
      return res.status(200).json(Object.assign(summary, { batch: take, sent: okN, failedNow: failN, finished: already + take >= planned }));
    }

    if (action === 'broadcast-preview' || action === 'broadcast-send' || action === 'broadcast-test' || action === 'broadcast-log') {
      const token = process.env.GHL_TOKEN;
      if (action === 'broadcast-log') {
        const r = await db.query(`SELECT value FROM kb_health WHERE key = 'broadcast-log'`);
        return res.status(200).json({ ok: true, log: (r[0] ? JSON.parse(r[0].value) : []).filter(function (l) { return l.ok; }) });
      }
      const text = plainSms(String(body.message || '').replace(/\r/g, '')).trim();
      if (!text) return res.status(400).json({ error: 'Write a message first.' });
      if (text.length > 600) return res.status(400).json({ error: 'That message is too long. Keep it under 600 characters.' });
      const parts = smsParts(text);
      if (parts > 3) return res.status(400).json({ error: 'Too long: the SMS service accepts at most 3 parts (about 459 characters, fewer if the message has emoji or special letters). Yours is ' + parts + ' parts. Shorten it.' });
      if (action === 'broadcast-test') {
        const n = normPhone(body.phone);
        if (n.length < 10) return res.status(400).json({ error: 'Enter your own number first.' });
        await postHook([n], text);
        return res.status(200).json({ ok: true, sentTo: n });
      }
      if (!token) return res.status(503).json({ error: 'Registrations are not connected.' });
      const aud0 = body.audience === 'marketing' ? 'marketing' : 'all';
      const a = await broadcastAudience(token, aud0);
      // Optional cap ("first N, oldest registrations first") plus extra numbers (e.g. Lerato's own phone), and never text the same person the same message twice.
      const msgHash = require('crypto').createHash('sha256').update(text).digest('hex').slice(0, 24);
      const limit = Math.max(0, Math.min(500, parseInt(body.limit, 10) || 0));
      const already = {}; (await db.query(`SELECT phone FROM kb_sms_sent WHERE msg_hash = $1`, [msgHash])).forEach(function (x) { already[x.phone] = 1; });
      const before = a.list.length;
      a.list = a.list.filter(function (x) { return !already[x.n]; });
      const alreadyTexted = before - a.list.length;
      if (limit) { a.list.sort(function (x, y) { return String(x.added).localeCompare(String(y.added)); }); a.list = a.list.slice(0, limit); }
      (Array.isArray(body.extra) ? body.extra : []).slice(0, 10).forEach(function (raw) {
        const n = normPhone(raw);
        if (n.length >= 10 && n.length <= 15 && (body.forceExtra || !already[n]) && !a.list.some(function (x) { return x.n === n; })) a.list.push({ n, name: 'Extra', added: '' });
      });
      const aud = limit ? aud0 + '-first-' + limit : aud0;
      const sa = a.list.filter(function (x) { return x.n.indexOf('27') === 0; }).length;
      const summary = { ok: true, recipients: a.list.length, southAfrica: sa, otherCountries: a.list.length - sa, parts, skippedStop: a.skippedStop, skippedNoMarketing: a.skippedNoMarketing, skippedBad: a.skippedBad, estimatedCredits: sa * parts, alreadyTexted, limit };
      if (action === 'broadcast-preview') return res.status(200).json(summary);
      if (Number(body.confirm) !== a.list.length || !a.list.length) return res.status(400).json({ error: 'Type the exact number of people to confirm.' });
      const prev = await db.query(`SELECT value FROM kb_health WHERE key = 'broadcast-log'`);
      const log = prev[0] ? JSON.parse(prev[0].value) : [];
      if (log.some(function (l) { return l.ok && l.message === text && l.audience === aud; })) return res.status(409).json({ error: 'This exact message was already sent to this audience. Change the wording to send another.' });
      const nums = a.list.map(function (x) { return x.n; });
      for (const n of nums) await db.query(`INSERT INTO kb_sms_sent (phone, msg_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [n, msgHash]);
      // Record first so a double tap can never send twice.
      log.unshift({ at: new Date().toISOString(), by: me || (role === 'owner' ? 'Admin' : 'Agent'), audience: aud, recipients: nums.length, parts, message: text });
      await db.query(`INSERT INTO kb_health (key, value, updated_at) VALUES ('broadcast-log', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(log.slice(0, 50))]);
      try { for (let i = 0; i < nums.length; i += 500) await postHook(nums.slice(i, i + 500), text); }
      catch (e) { log.shift(); await db.query(`UPDATE kb_health SET value = $1 WHERE key = 'broadcast-log'`, [JSON.stringify(log)]); await db.query(`DELETE FROM kb_sms_sent WHERE msg_hash = $1 AND phone = ANY($2)`, [msgHash, nums]); throw e; }
      log[0].ok = true;
      await db.query(`UPDATE kb_health SET value = $1 WHERE key = 'broadcast-log'`, [JSON.stringify(log.slice(0, 50))]);
      return res.status(200).json(Object.assign(summary, { sent: true }));
    }

    if (action === 'people') {
      // Every registration in GoHighLevel (the master list), newest first, flagged if they also have a WhatsApp chat.
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(200).json({ ok: false, people: [] });
      let cache;
      try { cache = await getContacts(token, 60 * 1000); }
      catch (e) { return res.status(200).json({ ok: false, people: [], error: 'Could not read registrations.' }); }
      const rows = await db.query(`SELECT phone FROM kb_conversations`);
      const chatBy = {};
      rows.forEach(function (r) { const n = normPhone(r.phone); chatBy[n] = r.phone; chatBy[n.slice(-9)] = r.phone; });
      const people = cache.people.map(function (p) {
        const n = normPhone(p.phone);
        return { name: p.name, phone: n, town: p.town, province: p.province, source: p.source, added: p.added, chat: chatBy[n] || chatBy[n.slice(-9)] || null };
      }).sort(function (a, b) { return String(b.added || '').localeCompare(String(a.added || '')); });
      return res.status(200).json({ ok: true, total: people.length, people });
    }

    if (action === 'registered') {
      // Which chats belong to someone who has already registered for the tour (matched by phone number).
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(200).json({ ok: false, matches: {} });
      let cache;
      try { cache = await getContacts(token, 60 * 1000); }
      catch (e) { return res.status(200).json({ ok: false, matches: {}, error: 'Could not read registrations.' }); }
      const byFull = {}, byTail = {};
      cache.people.forEach(function (p) {
        const n = normPhone(p.phone);
        if (n.length < 8) return;
        if (!byFull[n]) byFull[n] = p;
        if (!byTail[n.slice(-9)]) byTail[n.slice(-9)] = p;
      });
      const rows = role === 'owner' ? await db.query(`SELECT phone FROM kb_conversations`) : await db.query(`SELECT phone FROM kb_conversations WHERE assigned_agent_id = $1`, [myId]);
      const matches = {};
      rows.forEach(function (r) {
        const n = normPhone(r.phone);
        const p = byFull[n] || byTail[n.slice(-9)];
        if (p) matches[r.phone] = { name: p.name, town: p.town, province: p.province, source: p.source, added: p.added };
      });
      return res.status(200).json({ ok: true, total: cache.people.length, matches });
    }

    if (action === 'remove-agent') {
      // Test clean-up: removes an agent from the roster (their chats go back to the pool).
      const nm = String(req.query.name || '').trim();
      if (!nm) return res.status(400).json({ error: 'name required' });
      const r = await db.query('DELETE FROM kb_agents WHERE name = $1 RETURNING 1', [nm]);
      return res.status(200).json({ ok: true, removed: r.length });
    }

    if (action === 'ack-registered') {
      // Sends the registered-applicant message to one chat, only if GoHighLevel confirms they applied.
      const ph = normPhone(String(req.query.phone || ''));
      const c = await db.query('SELECT display_name FROM kb_conversations WHERE phone = $1', [ph]);
      if (!c.length) return res.status(404).json({ error: 'no such chat' });
      const result = await require('../lib/wabot').registeredReply(ph, c[0].display_name);
      return res.status(200).json({ ok: true, result });
    }

    if (action === 'triage') {
      // One-off tidy: chats whose latest message from the customer is only a thank-you, reaction or "ok"
      // no longer count as waiting for a reply.
      const { isTrivial } = require('../lib/triage');
      const rows = await db.query(
        `SELECT c.phone, (SELECT body FROM kb_messages m WHERE m.phone = c.phone AND m.sender = 'customer' ORDER BY m.id DESC LIMIT 1) AS last_body
         FROM kb_conversations c WHERE c.needs_reply`
      );
      let cleared = 0;
      for (const r of rows) {
        if (isTrivial(r.last_body)) { await db.query('UPDATE kb_conversations SET needs_reply = FALSE WHERE phone = $1', [r.phone]); cleared++; }
      }
      return res.status(200).json({ ok: true, checked: rows.length, cleared });
    }

    if (action === 'purge-chat') {
      // Test clean-up: removes one conversation and its messages. Needs the agent key and an exact phone.
      const ph = normPhone(String(req.query.phone || ''));
      if (!/^\d{9,15}$/.test(ph)) return res.status(400).json({ error: 'phone required' });
      const m = await db.query('DELETE FROM kb_messages WHERE phone = $1 RETURNING 1', [ph]);
      const c = await db.query('DELETE FROM kb_conversations WHERE phone = $1 RETURNING 1', [ph]);
      let ghl = 'skipped';
      if (String(req.query.ghl || '') === '1') {
        try { ghl = await require('../lib/ghlcontact').deleteByPhone(process.env.GHL_TOKEN, ph); } catch (e) { ghl = 'failed: ' + e.message; }
      }
      let appData = 'skipped';
      if (String(req.query.app || '') === '1') {
        const tail = ph.slice(-9); const n = {};
        n.sessions = (await db.query(`DELETE FROM kb_sessions WHERE phone = $1 RETURNING 1`, [tail])).length;
        n.joined = (await db.query(`DELETE FROM kb_joined WHERE phone = $1 RETURNING 1`, [tail])).length;
        n.codes = (await db.query(`DELETE FROM kb_otp WHERE phone = $1 RETURNING 1`, [tail])).length;
        n.whatsapp = (await db.query(`DELETE FROM kb_wa_sent WHERE phone = $1 RETURNING 1`, [ph])).length;
        n.sms = (await db.query(`DELETE FROM kb_sms_sent WHERE phone = $1 RETURNING 1`, [ph])).length;
        appData = n;
      }
      return res.status(200).json({ ok: true, messages: m.length, conversations: c.length, ghl, appData });
    }

    if (action === 'backfill-enquiries') {
      // Idempotent: puts every WhatsApp chatter into GHL as an enquiry (tags only, never overwrites).
      const rows = await db.query('SELECT phone, display_name FROM kb_conversations');
      const out = { created: 0, tagged: 0, exists: 0, skipped: 0, failed: 0 };
      for (const r of rows) {
        try { out[await require('../lib/ghlcontact').ensureEnquiry(process.env.GHL_TOKEN, normPhone(r.phone), r.display_name)]++; }
        catch (e) { out.failed++; (out.errors = out.errors || []).push(e.message); }
      }
      return res.status(200).json({ ok: true, total: rows.length, ...out });
    }

    if (action === 'audit') {
      // Read-only data-quality check of the registrations held in GoHighLevel. Changes nothing.
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(503).json({ error: 'GHL_TOKEN is not set.' });
      const cache = await getContacts(token, 0);
      const people = cache.people;
      const out = { total: people.length, missingPhone: 0, notSouthAfrican: {}, badLength: [], duplicates: [], sameNameDifferentPhone: [], missingTown: 0, missingProvince: 0, bySource: {} };
      const byPhone = {}, byName = {};
      people.forEach(function (p) {
        out.bySource[p.source || 'none'] = (out.bySource[p.source || 'none'] || 0) + 1;
        if (!p.town) out.missingTown++;
        if (!p.province) out.missingProvince++;
        const n = normPhone(p.phone);
        if (!n) { out.missingPhone++; return; }
        if (!n.startsWith('27')) { const cc = n.slice(0, 3); out.notSouthAfrican[cc] = (out.notSouthAfrican[cc] || 0) + 1; }
        else if (n.length !== 11) out.badLength.push(p.name + ' ' + p.phone);
        (byPhone[n] = byPhone[n] || []).push(p.name);
        const nm = String(p.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (nm) (byName[nm] = byName[nm] || []).push(n);
      });
      Object.keys(byPhone).forEach(function (n) { if (byPhone[n].length > 1) out.duplicates.push({ phone: n, names: byPhone[n] }); });
      Object.keys(byName).forEach(function (nm) { const set = Array.from(new Set(byName[nm])); if (set.length > 1) out.sameNameDifferentPhone.push({ name: nm, phones: set }); });
      return res.status(200).json(out);
    }

    // Team is capped at MAX_AGENTS. An existing name always passes (a returning agent on a new phone); a new name needs a free spot.
    const MAX_AGENTS = 5;
    async function joinTeam(name) {
      const have = await db.query(`SELECT 1 FROM kb_agents WHERE name = $1`, [name]);
      if (have.length) return true;
      const n = await db.query(`SELECT COUNT(*)::int AS n FROM kb_agents WHERE receives_leads`);
      if (n[0].n >= MAX_AGENTS) return false;
      await db.query(`INSERT INTO kb_agents (name, receives_leads) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`, [name, role !== 'owner']);
      return true;
    }

    if (action === 'add-agent' && req.method === 'POST') {
      const name = String(body.name || '').trim();
      if (!name) return res.status(400).json({ error: 'Name required.' });
      if (role === 'owner') return res.status(403).json({ error: 'Admin does not join the agent team.' });
      if (!(await joinTeam(name))) return res.status(409).json({ error: 'full', message: 'The team already has ' + MAX_AGENTS + ' agents. Ask the Admin to free a spot.' });
      return res.status(200).json({ ok: true });
    }

    if (action === 'clock' && req.method === 'POST') {
      const name = String(body.agent || '').trim();
      const online = !!body.online;
      if (!name) return res.status(400).json({ error: 'Agent required.' });
      if (!(await joinTeam(name))) return res.status(409).json({ error: 'full', message: 'The team already has ' + MAX_AGENTS + ' agents. Ask the Admin to free a spot.' });
      await db.query(
        `UPDATE kb_agents SET online = $2, last_active_at = now(),
                clocked_in_at = CASE WHEN $2 THEN COALESCE(clocked_in_at, now()) ELSE NULL END
         WHERE name = $1`,
        [name, online]
      );
      if (!online) {
        // Clocking out hands all of this person's chats back to the pool.
        await db.query(`UPDATE kb_conversations SET assigned_agent_id = NULL WHERE assigned_agent_id = (SELECT id FROM kb_agents WHERE name = $1)`, [name]);
      }
      try { await autoAssign(); } catch (e) { console.error('auto-assign failed:', e.message); }
      return res.status(200).json({ ok: true });
    }

    if (action === 'touch' && req.method === 'POST') {
      const name = String(body.agent || '').trim();
      await db.query(`UPDATE kb_agents SET last_active_at = now() WHERE name = $1 AND online`, [name]);
      try { await autoAssign(); } catch (e) { /* next beat retries */ }
      return res.status(200).json({ ok: true });
    }

    if (action === 'assign' && req.method === 'POST') {
      const phone = String(body.phone || '').trim();
      const aid = body.agentId ? Number(body.agentId) : null;
      await db.query(`UPDATE kb_conversations SET assigned_agent_id = $2, assigned_at = CASE WHEN $2::int IS NULL THEN NULL ELSE now() END WHERE phone = $1`, [phone, aid]);
      return res.status(200).json({ ok: true });
    }

    if (action === 'claim' && req.method === 'POST') {
      const phone = String(body.phone || '').trim();
      const name = String(body.agent || '').trim();
      if (name) await db.query(`INSERT INTO kb_agents (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`, [name]);
      const agent = (await db.query(`SELECT id FROM kb_agents WHERE name = $1`, [name]))[0];
      if (!agent) return res.status(400).json({ error: 'Unknown agent.' });
      await db.query(
        `UPDATE kb_conversations SET assigned_agent_id = $2, assigned_at = now() WHERE phone = $1`,
        [phone, agent.id]
      );
      return res.status(200).json({ ok: true });
    }

    if (action === 'messages') {
      const phone = String((req.query && req.query.phone) || '').trim();
      if (!phone) return res.status(400).json({ error: 'phone required.' });
      if (!(await mayUse(phone))) return res.status(403).json({ error: 'Not your chat.' });
      const messages = await db.query(
        `SELECT m.id, m.sender, m.body, m.created_at, m.channel, a.name AS agent_name
         FROM kb_messages m LEFT JOIN kb_agents a ON a.id = m.agent_id
         WHERE m.phone = $1 ORDER BY m.created_at ASC LIMIT 500`,
        [phone]
      );
      return res.status(200).json({ messages });
    }

    if (action === 'send' && req.method === 'POST') {
      const phone = String(body.phone || '').trim();
      const name = String(body.agent || '').trim();
      const text = String(body.body || '').trim();
      if (!phone || !text) return res.status(400).json({ error: 'phone and body required.' });
      if (!(await mayUse(phone))) return res.status(403).json({ error: 'Not your chat.' });
      const agent = (await db.query(`SELECT id FROM kb_agents WHERE name = $1`, [name]))[0];
      // If the person's latest message came from the app, answer in the app (no 24-hour WhatsApp window, and they get a notification).
      const last = (await db.query(`SELECT channel FROM kb_messages WHERE phone = $1 AND sender = 'customer' ORDER BY id DESC LIMIT 1`, [phone]))[0];
      const viaApp = body.channel === 'app' || (body.channel !== 'wa' && last && last.channel === 'app');
      const waId = viaApp ? null : await sendWhatsapp(phone, text);
      await db.query(
        `INSERT INTO kb_messages (phone, sender, agent_id, body, wa_message_id, channel) VALUES ($1, 'agent', $2, $3, $4, $5)`,
        [phone, agent ? agent.id : null, text, waId || null, viaApp ? 'app' : null]
      );
      if (viaApp) { try { await require('./app').notifyPhone(phone.slice(-9), 'Kasi Boardroom', 'New message from the team'); } catch (e) { console.error('chat push', e && e.message); } }
      await db.query(
        `UPDATE kb_conversations SET needs_reply = FALSE WHERE phone = $1`,
        [phone]
      );
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
