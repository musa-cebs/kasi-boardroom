// Kasi Boardroom's own WhatsApp Business API webhook. Separate Meta app, separate
// phone number, separate database — nothing here touches the Health Sweets bot.
// Environment variables (set in Vercel, production):
//   WHATSAPP_VERIFY_TOKEN  - the string you chose when wiring up the webhook in Meta
//   WHATSAPP_APP_SECRET    - the Meta app's App Secret, for request-signature checks
const crypto = require('crypto');
const db = require('../lib/db');

const FORM_URL = 'https://kasi-boardroom.vercel.app/chat/?utm_campaign=bot-reply';
// The wording Musa approved for people who message Lerato's number (no income claims, no start date, no cost).
function normalize(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  d = d.replace(/^0/, '27');
  d = d.replace(/^270/, '27');
  return d;
}

// Meta signs the exact bytes it sends, so hash those. bodyParser is switched off below so we
// can read the raw stream; if the platform parsed the body anyway, fall back to re-serializing.
function readRaw(req) {
  return new Promise((resolve) => {
    // Vercel defines req.body as a lazy getter that reads the stream on first access, so look at the
    // property descriptor instead of touching req.body. If it is already a plain value, it was parsed.
    const d = Object.getOwnPropertyDescriptor(req, 'body');
    if (d && !d.get && d.value !== undefined) return resolve(null);
    const chunks = [];
    const timer = setTimeout(() => resolve(null), 2000);
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
    req.on('error', () => { clearTimeout(timer); resolve(null); });
  });
}

function validSignature(req, secret, raw, parsed) {
  const sig = req.headers['x-hub-signature-256'];
  if (!sig) return false;
  const candidates = [];
  if (raw) {
    candidates.push(raw);
  } else {
    const plain = JSON.stringify(parsed);
    const esc = plain.replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    candidates.push(plain, esc, plain.replace(/\//g, '\\/'), esc.replace(/\//g, '\\/'));
  }
  for (const body of candidates) {
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
    try {
      if (crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return true;
    } catch (e) { /* length mismatch: try next form */ }
  }
  return false;
}

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    const q = req.query || {};
    const token = process.env.WHATSAPP_VERIFY_TOKEN;
    if (token && q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === token) {
      res.status(200).send(String(q['hub.challenge'] || ''));
      return;
    }
    res.status(403).send('Forbidden');
    return;
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'GET/POST only' });

  const raw = await readRaw(req);
  let body;
  if (raw) {
    try { body = JSON.parse(raw.toString('utf8')); } catch (e) { body = {}; }
  } else {
    body = req.body || {};
  }
  const secret = (process.env.WHATSAPP_APP_SECRET || '').trim();
  if (secret && !validSignature(req, secret, raw, body)) {
    const h = String(req.headers['x-hub-signature-256'] || '');
    console.error('wa-webhook rejected: bad signature; rawMode=' + !!raw + ' rawLen=' + (raw ? raw.length : -1)
      + ' jsonLen=' + JSON.stringify(body).length + ' sigLen=' + h.length + ' secretLen=' + secret.length
      + ' ctype=' + (req.headers['content-type'] || ''));
    return res.status(401).json({ error: 'Bad signature' });
  }

  // Do the work BEFORE replying: on Vercel the function can be frozen as soon as the response is
  // sent, which would cut the database save short. It is still well inside Meta's timeout.
  try {
    await handleInbound(body);
  } catch (e) {
    console.error('wa-webhook inbound handling failed:', e);
  }
  return res.status(200).json({ ok: true });
};


// SMS fallback. It fires only when ALL of these hold: the switch is on, WhatsApp reports this exact message as
// undeliverable (codes below), the person has never had any SMS from us, we are under the daily cap, and the
// message was sent in the last 3 days. Each person can be texted once, ever.
const FALLBACK_CODES = [131026, 131049];
const FALLBACK_DAILY_MAX = 30;
const FALLBACK_TEXT = 'Hi, welcome to Kasi Boardroom! Get the app: https://kasi-boardroom.vercel.app/app/ and sign in with this number. - Lerato Sennelo';
async function onUndelivered(waId, err) {
  const msg = String(err ? ((err.code || '') + ' ' + (err.title || err.message || '')) : 'failed').slice(0, 300);
  const rr = await db.query(`UPDATE kb_wa_remind SET status = $3, error = $2 WHERE wa_id = $1 AND status = 'sent' RETURNING phone`, [waId, msg, err && Number(err.code) === 131048 ? 'failed' : 'undelivered']);
  if (rr[0]) {
    if (err && Number(err.code) === 131048) await db.query(`INSERT INTO kb_health (key, value) VALUES ('wa-cooldown', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [new Date(Date.now() + 20 * 3600e3).toISOString()]);
    return; // reminders never trigger the SMS fallback
  }
  if (err && Number(err.code) === 131048) {
    // Meta's spam rate limit on our number: not the person's fault. Make them eligible again later and pause automatic sending for 20 hours.
    await db.query(`UPDATE kb_wa_sent SET status = 'failed', error = $2 WHERE wa_id = $1 AND status IN ('sent','undelivered')`, [waId, msg]);
    const until = new Date(Date.now() + 20 * 3600e3).toISOString();
    await db.query(`INSERT INTO kb_health (key, value) VALUES ('wa-cooldown', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [until]);
    return;
  }
  const row = await db.query(`UPDATE kb_wa_sent SET status = 'undelivered', error = $2 WHERE wa_id = $1 AND status = 'sent' RETURNING phone, sent_at`, [waId, msg]);
  if (!row[0]) return; // not ours, or already handled (receipts can repeat)
  const sw = await db.query(`SELECT value FROM kb_health WHERE key = 'sms-fallback'`);
  if (sw[0] && sw[0].value !== '1') return; // switched off
  if (!err || FALLBACK_CODES.indexOf(Number(err.code)) < 0) return;
  if (Date.now() - new Date(row[0].sent_at).getTime() > 3 * 864e5) return;
  const hook = process.env.BROADCAST_HOOK, k = process.env.BROADCAST_KEY;
  if (!hook || !k) return;
  const hash = crypto.createHash('sha256').update(FALLBACK_TEXT).digest('hex').slice(0, 24);
  const phone = row[0].phone;
  const other = await db.query(`SELECT 1 FROM kb_sms_sent WHERE phone = $1`, [phone]);
  if (other.length) return; // already had an SMS from us
  const cnt = await db.query(`SELECT count(*)::int AS n FROM kb_sms_sent WHERE msg_hash = $1 AND sent_at > now() - interval '24 hours'`, [hash]);
  if (cnt[0].n >= FALLBACK_DAILY_MAX) { await db.query(`UPDATE kb_wa_sent SET error = error || ' | SMS fallback skipped: daily cap' WHERE phone = $1`, [phone]); return; }
  const claim = await db.query(`INSERT INTO kb_sms_sent (phone, msg_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING phone`, [phone, hash]);
  if (!claim[0]) return;
  try {
    const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: k, payload: JSON.stringify({ to: ['+' + phone], body: FALLBACK_TEXT }) }) });
    if (!r.ok) throw new Error('hook ' + r.status);
    await db.query(`UPDATE kb_wa_sent SET error = error || ' | SMS fallback sent' WHERE phone = $1`, [phone]);
  } catch (e) {
    await db.query(`DELETE FROM kb_sms_sent WHERE phone = $1 AND msg_hash = $2`, [phone, hash]);
    console.error('sms fallback failed', e);
  }
}
async function handleInbound(body) {
  if (!db.isConfigured()) return;
  {
    const value = body.entry && body.entry[0] && body.entry[0].changes
      && body.entry[0].changes[0] && body.entry[0].changes[0].value;
    // Delivery receipts: remember messages WhatsApp could not deliver (for example, the number is not on WhatsApp).
    const sts = (value && value.statuses) || [];
    for (let i = 0; i < sts.length; i++) {
      const st = sts[i];
      if (st && (st.status === 'delivered' || st.status === 'read') && st.id) {
        const ts = parseInt(st.timestamp, 10) || Math.floor(Date.now() / 1000);
        try {
          if (st.status === 'read') await db.query(`UPDATE kb_wa_sent SET read_at = COALESCE(read_at, to_timestamp($2)), delivered_at = COALESCE(delivered_at, to_timestamp($2)) WHERE wa_id = $1`, [st.id, ts]);
          else await db.query(`UPDATE kb_wa_sent SET delivered_at = COALESCE(delivered_at, to_timestamp($2)) WHERE wa_id = $1`, [st.id, ts]);
          if (st.status === 'read') await db.query(`UPDATE kb_wa_remind SET read_at = COALESCE(read_at, to_timestamp($2)), delivered_at = COALESCE(delivered_at, to_timestamp($2)) WHERE wa_id = $1`, [st.id, ts]);
          else await db.query(`UPDATE kb_wa_remind SET delivered_at = COALESCE(delivered_at, to_timestamp($2)) WHERE wa_id = $1`, [st.id, ts]);
        } catch (e) { console.error('wa receipt save failed', e); }
      }
      if (st && st.status === 'failed' && st.id) {
        const err = st.errors && st.errors[0];
        try { await onUndelivered(st.id, err); } catch (e) { console.error('wa status save failed', e); }
      }
    }
    const message = value && value.messages && value.messages[0];
    if (!message || !message.from) return;

    const phone = normalize(message.from);
    const text = (message.text && message.text.body)
      || (message.button && message.button.text)
      || (message.interactive && (message.interactive.button_reply || message.interactive.list_reply || {}).title)
      || ('[' + (message.type || 'message') + ']');
    const replyId = (message.interactive && (message.interactive.button_reply || message.interactive.list_reply || {}).id) || null;
    const displayName = (value.contacts && value.contacts[0] && value.contacts[0].profile && value.contacts[0].profile.name) || null;

    const upserted = await db.query(
      `INSERT INTO kb_conversations (phone, display_name, last_inbound_at, last_message_preview, needs_reply)
       VALUES ($1, $2, now(), $3, $4)
       ON CONFLICT (phone) DO UPDATE SET
         display_name = COALESCE(kb_conversations.display_name, EXCLUDED.display_name),
         last_inbound_at = now(), last_message_preview = EXCLUDED.last_message_preview,
         needs_reply = CASE WHEN $4 THEN TRUE ELSE kb_conversations.needs_reply END
       RETURNING (xmax = 0) AS is_new`,
      [phone, displayName, text, !require('../lib/triage').isTrivial(text)]
    );
    const saved = await db.query(
      `INSERT INTO kb_messages (phone, sender, body, wa_message_id) VALUES ($1, 'customer', $2, $3)
       ON CONFLICT (wa_message_id) DO NOTHING RETURNING 1`,
      [phone, text, message.id || null]
    );
    if (message.id && !saved.length) return; // Meta retry of a message we already handled

    // Opt-out: a bare STOP / UNSUBSCRIBE tags the contact so broadcasts skip them, and confirms once.
    if (/^\s*(stop|unsubscribe|opt[\s-]?out)\s*[.!]?\s*$/i.test(text)) {
      try { await require('../lib/ghlcontact').markUnsubscribed(process.env.GHL_TOKEN, phone, displayName); }
      catch (e) { console.error('ghl unsubscribe failed:', e.message); }
      if (process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
        const msg = "Done. You won't get any more Kasi Boardroom messages from us. If you change your mind, just message me here.";
        const r2 = await fetch('https://graph.facebook.com/v21.0/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/messages', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: msg } })
        });
        const j2 = await r2.json().catch(() => ({}));
        if (r2.ok) await db.query(`INSERT INTO kb_messages (phone, sender, body, wa_message_id) VALUES ($1, 'bot', $2, $3) ON CONFLICT (wa_message_id) DO NOTHING`, [phone, msg, (j2.messages && j2.messages[0] && j2.messages[0].id) || null]);
      }
      await db.query('UPDATE kb_conversations SET needs_reply = FALSE WHERE phone = $1', [phone]);
      return;
    }

    // Registration bot: greets, verifies against GoHighLevel, and registers people inside the chat.
    if (process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
      try {
        await require('../lib/wabot').run({ phone, text, replyId, displayName, isNew: !!(upserted[0] && upserted[0].is_new) });
      } catch (e) { console.error('wabot failed:', e && e.message); }
    }
    try { await require('../lib/watchdog').check(); } catch (e) { console.error('watchdog failed:', e && e.message); }
    try { await require('../lib/nudge').sweep(); } catch (e) { console.error('nudge sweep failed:', e && e.message); }
    try { await require('../lib/assign').autoAssign(); } catch (e) { console.error('auto-assign failed:', e && e.message); }
  }
}

module.exports.config = { api: { bodyParser: false } };
