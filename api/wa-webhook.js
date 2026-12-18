// Kasi Boardroom's own WhatsApp Business API webhook. Separate Meta app, separate
// phone number, separate database — nothing here touches the Health Sweets bot.
// Environment variables (set in Vercel, production):
//   WHATSAPP_VERIFY_TOKEN  - the string you chose when wiring up the webhook in Meta
//   WHATSAPP_APP_SECRET    - the Meta app's App Secret, for request-signature checks
const crypto = require('crypto');
const db = require('../lib/db');

function normalize(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  d = d.replace(/^0/, '27');
  d = d.replace(/^270/, '27');
  return d;
}

function validSignature(req, secret) {
  const sig = req.headers['x-hub-signature-256'];
  if (!sig) return false;
  // Vercel has already parsed req.body to JSON by the time we see it, so this
  // re-serializes it rather than hashing Meta's original bytes — usually matches,
  // not guaranteed to (same imperfect tradeoff noted in health-sweets-whatsapp-bot).
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(JSON.stringify(req.body)).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch (e) {
    return false;
  }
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

  const secret = process.env.WHATSAPP_APP_SECRET;
  if (secret && !validSignature(req, secret)) return res.status(401).json({ error: 'Bad signature' });

  // Always ack fast — Meta retries aggressively on anything but a quick 200.
  res.status(200).json({ ok: true });

  if (!db.isConfigured()) return;
  try {
    const value = req.body && req.body.entry && req.body.entry[0] && req.body.entry[0].changes
      && req.body.entry[0].changes[0] && req.body.entry[0].changes[0].value;
    const message = value && value.messages && value.messages[0];
    if (!message || !message.from) return;

    const phone = normalize(message.from);
    const text = (message.text && message.text.body)
      || (message.button && message.button.text)
      || (message.interactive && (message.interactive.button_reply || message.interactive.list_reply || {}).title)
      || ('[' + (message.type || 'message') + ']');
    const displayName = (value.contacts && value.contacts[0] && value.contacts[0].profile && value.contacts[0].profile.name) || null;

    await db.query(
      `INSERT INTO kb_conversations (phone, display_name, last_inbound_at, last_message_preview, needs_reply)
       VALUES ($1, $2, now(), $3, TRUE)
       ON CONFLICT (phone) DO UPDATE SET
         display_name = COALESCE(kb_conversations.display_name, EXCLUDED.display_name),
         last_inbound_at = now(), last_message_preview = EXCLUDED.last_message_preview, needs_reply = TRUE`,
      [phone, displayName, text]
    );
    await db.query(
      `INSERT INTO kb_messages (phone, sender, body, wa_message_id) VALUES ($1, 'customer', $2, $3)
       ON CONFLICT (wa_message_id) DO NOTHING`,
      [phone, text, message.id || null]
    );
  } catch (e) {
    console.error('wa-webhook inbound handling failed:', e);
  }
};
