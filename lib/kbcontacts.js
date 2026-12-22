// Shared reader for Kasi Boardroom sign-ups held in GoHighLevel (contacts tagged "kasi-boardroom").
// Used by /api/live (Lerato's live page) and /api/chats (the WhatsApp inbox "Registered" tag).
const LOCATION = 'r3PJKBVM272MjoeJpS1b';
const F_TOWN = 'W2wUYbl5j9iKcy3aLog8';
const F_STORY = 'Pd1EmcTKQGvBpCfc8zut';
const REGION_PREFIX = 'kb-region-';
const PROVINCES = { gauteng: 'Gauteng', 'western-cape': 'Western Cape', 'kwazulu-natal': 'KwaZulu-Natal', 'eastern-cape': 'Eastern Cape', 'free-state': 'Free State', 'north-west': 'North West', mpumalanga: 'Mpumalanga', limpopo: 'Limpopo', 'northern-cape': 'Northern Cape' };
let cache = null;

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
        unsub: tags.includes('kb-unsubscribed'),
        consent: tags.includes('kb-consent-all') ? 'all' : (tags.includes('kb-consent-app') ? 'app' : ''),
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

async function getContacts(token, ttlMs) {
  if (!cache || Date.now() - cache.at > ttlMs) cache = { at: Date.now(), people: await load(token) };
  return cache;
}

module.exports = { load, getContacts };
