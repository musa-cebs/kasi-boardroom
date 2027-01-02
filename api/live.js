// Kasi Boardroom live sign-up feed for Lerato.
// Own password (LIVE_KEY) so it can be shared without exposing the team back office.
// Returns newest sign-ups first, including phone and story, so protect the link. Read-only.
// Environment variables: LIVE_KEY, GHL_TOKEN
const crypto = require('crypto');
const { getContacts } = require('../lib/kbcontacts');
const { annotate } = require('../lib/wastatus');
const TTL_MS = 20 * 1000;

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const key = process.env.LIVE_KEY;
  if (!key) return res.status(503).json({ error: 'LIVE_KEY is not set on this project.' });
  const sent = req.headers['x-live-key'] || '';
  if (!sent || !safeEqual(sent, key)) return res.status(401).json({ error: 'Wrong key.' });
  const token = process.env.GHL_TOKEN;
  if (!token) return res.status(503).json({ error: 'GHL_TOKEN is not set.' });
  const db = require('../lib/db');
  const OUTS = ['', 'spoke', 'none', 'back', 'no', 'undo'];
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const action = String((req.query && req.query.action) || '');
      let phone = String(body.phone || '').replace(/\D/g, ''); if (phone.charAt(0) === '0') phone = '27' + phone.slice(1);
      if (phone.length < 9 || phone.length > 15) return res.status(400).json({ error: 'Bad number.' });
      if (action === 'call') {
        const outcome = String(body.outcome || '');
        if (OUTS.indexOf(outcome) < 0) return res.status(400).json({ error: 'Bad outcome.' });
        await db.query(`INSERT INTO kb_calls (phone, person, outcome, agent) VALUES ($1, $2, $3, $4)`, [phone, String(body.person || '').slice(0, 80), outcome, String(body.agent || '').trim().slice(0, 40)]);
        return res.status(200).json({ ok: true });
      }
      if (action === 'call-note') {
        await db.query(`UPDATE kb_calls SET note = $2 WHERE id = (SELECT id FROM kb_calls WHERE phone = $1 ORDER BY id DESC LIMIT 1)`, [phone, String(body.note || '').trim().slice(0, 300)]);
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ error: 'Unknown action.' });
    } catch (e) { return res.status(500).json({ error: 'Could not save.' }); }
  }
  try {
    const cache = await getContacts(token, TTL_MS);
    let people = cache.people.slice(0, 2000);
    try { people = await annotate(people); } catch (e) { /* status columns are optional */ }
    let digest = null; try { digest = await require('../lib/digest').latest(); } catch (e) { /* optional */ }
    let calls = {}, callsToday = 0;
    try {
      (await db.query(`SELECT DISTINCT ON (phone) phone, outcome, note, agent, created_at FROM kb_calls ORDER BY phone, id DESC`)).forEach(function (r) { calls[r.phone] = { o: r.outcome, n: r.note, by: r.agent, t: new Date(r.created_at).getTime() }; });
      callsToday = (await db.query(`SELECT COUNT(*)::int AS n FROM kb_calls WHERE outcome = '' AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Johannesburg') AT TIME ZONE 'Africa/Johannesburg')`))[0].n;
    } catch (e) { /* call log is optional */ }
    return res.status(200).json({ updated: new Date(cache.at).toISOString(), total: cache.people.length, people, digest, calls, callsToday });
  } catch (e) {
    return res.status(502).json({ error: 'Could not read GoHighLevel: ' + e.message });
  }
};
