// Adds "message status" and "signed in" to a list of registered people (used by the Live page).
// Message status: waiting | sent (WhatsApp accepted) | sms | undelivered | retrying.
const db = require('./db');
const WA_TEMPLATE = 'kasi_registration_confirmed';
const SMS_FROM = Date.parse('2026-12-24T21:00:00Z'); // registration SMS switched on
const SMS_TO = Date.parse('2026-12-26T10:21:00Z');   // registrations switched to WhatsApp

function norm(p) { let d = String(p || '').replace(/\D/g, ''); if (d.charAt(0) === '0') d = '27' + d.slice(1); return d; }

async function annotate(people) {
  if (!db.isConfigured()) return people;
  const wa = {}; (await db.query(`SELECT phone, status, delivered_at, read_at FROM kb_wa_sent WHERE template = $1`, [WA_TEMPLATE])).forEach(function (x) { wa[x.phone] = x; });
  const sms = {}; (await db.query(`SELECT DISTINCT phone FROM kb_sms_sent`)).forEach(function (x) { sms[x.phone] = 1; });
  const pushed = {}; try { (await db.query(`SELECT DISTINCT phone FROM kb_push WHERE mode <> 'off' AND phone NOT LIKE 'team:%'`)).forEach(function (x) { pushed[x.phone] = 1; }); } catch (e) { /* optional */ }
  const joined = {}; (await db.query(`SELECT phone FROM kb_joined`)).forEach(function (x) { joined[x.phone] = 1; });
  const sv = {}; try { (await db.query(`SELECT phone, answers FROM kb_survey`)).forEach(function (x) { sv[x.phone] = x.answers; }); } catch (e) { /* optional */ }
  return people.map(function (p) {
    const n = norm(p.phone), t = Date.parse(p.added), row = wa[n], w = row && row.status;
    let msg = 'waiting';
    if (w === 'sent') msg = 'sent'; else if (w === 'undelivered') msg = 'undelivered'; else if (w === 'failed') msg = 'retrying';
    else if (sms[n] || (!isNaN(t) && t >= SMS_FROM && t < SMS_TO)) msg = 'sms';
    return Object.assign({}, p, { msg, receipt: row && row.read_at ? 'read' : row && row.delivered_at ? 'delivered' : '', signedIn: !!joined[n.slice(-9)], push: !!pushed[n.slice(-9)], survey: sv[n.slice(-9)] || null });
  });
}
module.exports = { annotate };
