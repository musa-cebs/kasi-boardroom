// Kasi Boardroom live sign-up feed for Lerato.
// Own password (LIVE_KEY) so it can be shared without exposing the team back office.
// Returns newest sign-ups first, including phone and story, so protect the link. Read-only.
// Environment variables: LIVE_KEY, GHL_TOKEN
const crypto = require('crypto');
const LOCATION = 'r3PJKBVM272MjoeJpS1b';
const F_TOWN = 'W2wUYbl5j9iKcy3aLog8';
const F_STORY = 'Pd1EmcTKQGvBpCfc8zut';
const REGION_PREFIX = 'kb-region-';
const PROVINCES = { gauteng: 'Gauteng', 'western-cape': 'Western Cape', 'kwazulu-natal': 'KwaZulu-Natal', 'eastern-cape': 'Eastern Cape', 'free-state': 'Free State', 'north-west': 'North West', mpumalanga: 'Mpumalanga', limpopo: 'Limpopo', 'northern-cape': 'Northern Cape' };
let cache = null;
const TTL_MS = 20 * 1000;

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function load(token) {
  const people = [];
  let after = '', afterId = '', pages = 0;
  while (pages < 80) {
    const q = new URLSearchParams({ locationId: LOCATION, limit: '100' });
    if (afterId) { q.set('startAfter', after); q.set('startAfterId', afterId); }
    const r = await fetch('https://services.leadconnectorhq.com/contacts/?' + q, {
      headers: { Authorization: 'Bearer ' + token, Version: '2021-07-28', Accept: 'application/json' }
    });
    if (!r.ok) throw new Error('GHL ' + r.status);
    const j = await r.json();
    const list = j.contacts || [];
    for (const c of list) {
      const tags = (c.tags || []).map(t => String(t).toLowerCase());
      if (!tags.includes('kasi-boardroom')) continue;
      const cf = {}; (c.customFields || []).forEach(x => { cf[x.id] = x.value; });
      const regTag = tags.find(t => t.startsWith(REGION_PREFIX));
      const srcTag = tags.find(t => t.startsWith('kb-src-'));
      people.push({
        name: c.contactName || [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Unnamed',
        phone: c.phone || '',
        town: String(cf[F_TOWN] || '').trim(),
        province: regTag ? (PROVINCES[regTag.slice(REGION_PREFIX.length)] || '') : '',
        source: srcTag ? srcTag.slice(7) : '',
        story: String(cf[F_STORY] || '').trim().slice(0, 600),
        added: c.dateAdded || ''
      });
    }
    const m = j.meta || {};
    if (!list.length || !m.startAfterId) break;
    after = m.startAfter; afterId = m.startAfterId; pages++;
  }
  people.sort((a, b) => String(b.added).localeCompare(String(a.added)));
  return people;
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
    if (!cache || Date.now() - cache.at > TTL_MS) cache = { at: Date.now(), people: await load(token) };
    return res.status(200).json({ updated: new Date(cache.at).toISOString(), total: cache.people.length, people: cache.people.slice(0, 300) });
  } catch (e) {
    return res.status(502).json({ error: 'Could not read GoHighLevel: ' + e.message });
  }
};
