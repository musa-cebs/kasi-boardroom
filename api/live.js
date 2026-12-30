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
  try {
    const cache = await getContacts(token, TTL_MS);
    let people = cache.people.slice(0, 2000);
    try { people = await annotate(people); } catch (e) { /* status columns are optional */ }
    let digest = null; try { digest = await require('../lib/digest').latest(); } catch (e) { /* optional */ }
    return res.status(200).json({ updated: new Date(cache.at).toISOString(), total: cache.people.length, people, digest });
  } catch (e) {
    return res.status(502).json({ error: 'Could not read GoHighLevel: ' + e.message });
  }
};
