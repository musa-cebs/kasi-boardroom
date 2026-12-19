// Public town leaderboard for the thank-you screen. Counts only: no names, no numbers.
// Environment variable: GHL_TOKEN
const LOCATION = 'r3PJKBVM272MjoeJpS1b';
const F_TOWN = 'W2wUYbl5j9iKcy3aLog8';
let cache = null;
const TTL_MS = 5 * 60 * 1000;

function nice(t) {
  return String(t || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}

async function load(token) {
  const counts = {};
  let total = 0, after = '', afterId = '', pages = 0;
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
      total++;
      const f = (c.customFields || []).find(x => x.id === F_TOWN);
      const t = nice(f && f.value);
      if (t && t !== '__other') counts[t] = (counts[t] || 0) + 1;
    }
    const m = j.meta || {};
    if (!list.length || !m.startAfterId) break;
    after = m.startAfter; afterId = m.startAfterId; pages++;
  }
  const top = Object.keys(counts).map(t => ({ town: t, n: counts[t] })).sort((a, b) => b.n - a.n).slice(0, 5);
  return { total, top };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'public, s-maxage=300');
  const token = process.env.GHL_TOKEN;
  if (!token) return res.status(503).json({ error: 'not configured' });
  try {
    if (!cache || Date.now() - cache.at > TTL_MS) cache = { at: Date.now(), data: await load(token) };
    return res.status(200).json(cache.data);
  } catch (e) {
    return res.status(502).json({ error: 'unavailable' });
  }
};
