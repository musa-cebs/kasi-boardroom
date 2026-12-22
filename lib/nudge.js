// Gentle reminder for people who stopped halfway through the WhatsApp registration.
// Sent once, 2 to 22 hours after their last message (inside WhatsApp's free 24-hour reply window).
// There is no scheduler on this plan, so this runs opportunistically (a webhook, a form check or the
// owner's inbox), at most once every 5 minutes.
const db = require('./db');

async function sweep() {
  if (!db.isConfigured() || !process.env.WHATSAPP_ACCESS_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) return 0;
  const gate = await db.query(
    `INSERT INTO kb_health (key, value, updated_at) VALUES ('nudge_sweep', 'ok', now())
     ON CONFLICT (key) DO UPDATE SET updated_at = now() WHERE kb_health.updated_at < now() - interval '5 minutes'
     RETURNING 1`
  );
  if (!gate.length) return 0;
  const rows = await db.query(
    `SELECT phone, display_name, bot_state, bot_data FROM kb_conversations c
     WHERE bot_state IN ('offer','name','gender','country','region','town','situation','story','consent_app','consent_mkt')
       AND last_inbound_at < now() - interval '2 hours' AND last_inbound_at > now() - interval '22 hours'
       AND NOT (bot_data ? 'nudged_at')
       AND NOT EXISTS (SELECT 1 FROM kb_messages m WHERE m.phone = c.phone AND m.sender = 'agent')
     ORDER BY last_inbound_at DESC LIMIT 15`
  );
  const bot = require('./wabot');
  let sent = 0;
  for (const r of rows) {
    // Claim first so two servers never send the same reminder.
    const claim = await db.query(
      `UPDATE kb_conversations SET bot_data = bot_data || $2::jsonb WHERE phone = $1 AND NOT (bot_data ? 'nudged_at') RETURNING 1`,
      [r.phone, JSON.stringify({ nudged_at: new Date().toISOString() })]
    );
    if (!claim.length) continue;
    try { if (await bot.nudge(r.phone, r.bot_state, r.display_name)) sent++; }
    catch (e) { console.error('nudge failed:', e && e.message); }
  }
  return sent;
}
module.exports = { sweep };
