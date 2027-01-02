// Shared reader for Kasi Boardroom sign-ups held in GoHighLevel (contacts tagged "kasi-boardroom").
// Used by /api/live (Lerato's live page) and /api/chats (the WhatsApp inbox "Registered" tag).
const LOCATION = 'r3PJKBVM272MjoeJpS1b';
const F_TOWN = 'W2wUYbl5j9iKcy3aLog8';
const F_STORY = 'Pd1EmcTKQGvBpCfc8zut';
const REGION_PREFIX = 'kb-region-';
const PROVINCES = require('../data/countries.js').slugToDisplay; // every province/district in the six countries, keyed by tag slug
let cache = null;

async function load(token) {
  const people = [];
  let after = '', afterId = '', pages = 0;
  while (pages < 80) {
    const q = new URLSearchParams({ locationId: LOCATION, limit: '100' });
    if (afterId) { q.set('startAfter', after); q.set('startAfterId', afterId); }
    let r;
    for (let attempt = 0; attempt < 4; attempt++) {
      r = await fetch('https://services.leadconnectorhq.com/contacts/?' + q, {
        headers: { Authorization: 'Bearer ' + token, Version: '2021-07-28', Accept: 'application/json' }
      });
      if (r.ok || (r.status < 500 && r.status !== 429)) break;
      await new Promise(function (ok) { setTimeout(ok, 600 * (attempt + 1)); });
    }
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
        added: c.dateAdded || '',
        tags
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
  if (!cache || Date.now() - cache.at > ttlMs) {
    try { cache = { at: Date.now(), people: await load(token) }; }
    catch (e) { if (!cache) throw e; /* GoHighLevel is briefly down: keep showing the last list we read */ }
  }
  return cache;
}

module.exports = { load, getContacts };
