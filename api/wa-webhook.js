// Kasi Boardroom's own WhatsApp Business API webhook. Separate Meta app, separate
// phone number, separate database — nothing here touches the Health Sweets bot.
// Environment variables (set in Vercel, production):
//   WHATSAPP_VERIFY_TOKEN  - the string you chose when wiring up the webhook in Meta
//   WHATSAPP_APP_SECRET    - the Meta app's App Secret, for request-signature checks
const crypto = require('crypto');
const db = require('../lib/db');

const FORM_URL = 'https://kasi-boardroom.vercel.app/chat/?utm_campaign=bot-reply';
// The wording Musa approved for people who message Lerato's number (no income claims, no start date, no cost).
const APPLIED_BODY = [
  "I'm Lerato Sennelo, and I started Kasi Boardroom for people who are tired of waiting for an opportunity and ready to build their own.",
  "Kasi Boardroom is a 6-month business mentorship and training drive, open to people in any town in South Africa. For 6 months I personally mentor the people I choose, and walk you through the same tried and tested system and tools that have worked for me, so you can build a real business of your own, step by step.",
  "You don't need a big start. You need drive and a willingness to learn.",
  "Places are limited, and I read every application myself. You will be contacted about the outcome of your registration, and further instructions will be shared with successful applicants."
].join('\n\n');

const INTRO_BODY = [
  "I'm Lerato Sennelo, and I started Kasi Boardroom for people who are tired of waiting for an opportunity and ready to build their own.",
  "Kasi Boardroom is a 6-month business mentorship and training drive, open to people in any town in South Africa. For 6 months I personally mentor the people I choose, and walk you through the same tried and tested system and tools that have worked for me, so you can build a real business of your own, step by step.",
  "You don't need a big start. You need drive and a willingness to learn.",
  "Places are limited, and I read every application myself. If this is you, fill in this short form (about 3 minutes) and tell me who you are and why I should choose you:",
  "\ud83d\udc49 " + FORM_URL,
  "I'll message you here on WhatsApp."
].join("\n\n");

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

async function handleInbound(body) {
  if (!db.isConfigured()) return;
  {
    const value = body.entry && body.entry[0] && body.entry[0].changes
      && body.entry[0].changes[0] && body.entry[0].changes[0].value;
    const message = value && value.messages && value.messages[0];
    if (!message || !message.from) return;

    const phone = normalize(message.from);
    const text = (message.text && message.text.body)
      || (message.button && message.button.text)
      || (message.interactive && (message.interactive.button_reply || message.interactive.list_reply || {}).title)
      || ('[' + (message.type || 'message') + ']');
    const displayName = (value.contacts && value.contacts[0] && value.contacts[0].profile && value.contacts[0].profile.name) || null;

    const upserted = await db.query(
      `INSERT INTO kb_conversations (phone, display_name, last_inbound_at, last_message_preview, needs_reply)
       VALUES ($1, $2, now(), $3, TRUE)
       ON CONFLICT (phone) DO UPDATE SET
         display_name = COALESCE(kb_conversations.display_name, EXCLUDED.display_name),
         last_inbound_at = now(), last_message_preview = EXCLUDED.last_message_preview, needs_reply = TRUE
       RETURNING (xmax = 0) AS is_new`,
      [phone, displayName, text]
    );
    await db.query(
      `INSERT INTO kb_messages (phone, sender, body, wa_message_id) VALUES ($1, 'customer', $2, $3)
       ON CONFLICT (wa_message_id) DO NOTHING`,
      [phone, text, message.id || null]
    );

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

    // Is this person already an applicant? Then they must not be told to fill in the form again.
    let applied = false;
    if (upserted[0] && upserted[0].is_new) {
      try {
        const g = require('../lib/ghlcontact');
        const c = await g.findByPhone(process.env.GHL_TOKEN, phone);
        const tags = (c && c.tags) || [];
        applied = tags.includes('kb-applied') || tags.includes('kasi-boardroom');
        if (!applied) await g.ensureEnquiry(process.env.GHL_TOKEN, phone, displayName);
      } catch (e) { console.error('ghl enquiry failed:', e.message); }
    }

    // First-ever message from this person: send the short intro and the form link once.
    // A human still follows up (the chat stays marked "needs reply").
    if (upserted[0] && upserted[0].is_new && process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
      const first = String(displayName || '').trim().split(/\s+/)[0];
      const intro = applied
        ? (first ? 'Hi ' + first + ', and thank you for registering! \ud83d\udc4b' : 'Hi, and thank you for registering! \ud83d\udc4b') + '\n\n' + APPLIED_BODY
        : (first ? 'Hi ' + first + ', and thank you for reaching out! \ud83d\udc4b' : 'Hi, and thank you for reaching out! \ud83d\udc4b') + '\n\n' + INTRO_BODY;
      const r = await fetch('https://graph.facebook.com/v21.0/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/messages', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: intro, preview_url: true } })
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        await db.query(
          `INSERT INTO kb_messages (phone, sender, body, wa_message_id) VALUES ($1, 'bot', $2, $3) ON CONFLICT (wa_message_id) DO NOTHING`,
          [phone, intro, (j.messages && j.messages[0] && j.messages[0].id) || null]
        );
      } else {
        console.error('wa-webhook intro send failed:', j.error && j.error.message || r.status);
      }
    }
  }
}

module.exports.config = { api: { bodyParser: false } };
