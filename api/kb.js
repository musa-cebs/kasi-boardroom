// Kasi Boardroom back-office data feed.
// Reads contacts from GoHighLevel and returns applicant counts per town and region, plus a pipeline list.
// Never returns phone numbers, email addresses or story text.
// Environment variables (set in Vercel, production):
//   TEAM_KEY  - the team password for the back office
//   GHL_TOKEN - GoHighLevel private integration token with read access to contacts
// Pipeline stages are read from GHL contact TAGS (the team applies them in GHL), so this function is read-only.
const crypto = require('crypto');

const LOCATION = 'r3PJKBVM272MjoeJpS1b';
const F_TOWN = 'W2wUYbl5j9iKcy3aLog8';
const ROOT_TAG = 'kasi-boardroom';
const STAGES = [
  ['kb-applied', 'Applied'], ['kb-contacted', 'Contacted'], ['kb-shortlisted', 'Shortlisted'], ['kb-interviewed', 'Interviewed'],
  ['kb-chosen', 'Chosen'], ['kb-waitlist', 'Waitlist'], ['kb-joined-aplgo', 'Joined APLGO'], ['kb-mentoring', 'In mentoring']
];
const REGION_PREFIX = 'kb-region-';
// The intake tag kb-region-<slug> now carries the applicant's PROVINCE (national tour).
// The old Gauteng sub-regions stay listed so earlier applicants still show correctly.
const REGION_NAMES = {
  gauteng: 'Gauteng', 'western-cape': 'Western Cape', 'kwazulu-natal': 'KwaZulu-Natal', 'eastern-cape': 'Eastern Cape', 'free-state': 'Free State',
  'north-west': 'North West', mpumalanga: 'Mpumalanga', limpopo: 'Limpopo', 'northern-cape': 'Northern Cape',
  johannesburg: 'Johannesburg', tshwane: 'Tshwane', ekurhuleni: 'Ekurhuleni', 'west-rand': 'West Rand', sedibeng: 'Sedibeng', 'outside-gauteng': 'Outside Gauteng'
};
Object.assign(REGION_NAMES, require('../data/countries.js').slugToDisplay); // Mozambique, Zimbabwe, Lesotho, Eswatini, Botswana

let cache = null; // { at, data }
const TTL_MS = 60 * 1000;

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function load(token) {
  const towns = {}, regions = {}, sources = {}, stageCounts = {}, people = [];
  STAGES.forEach(s => { stageCounts[s[0]] = 0; });
  let total = 0, existing = 0, after = '', afterId = '', pages = 0;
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
      if (!tags.includes(ROOT_TAG)) continue;
      total++;
      const cf = {}; (c.customFields || []).forEach(x => { cf[x.id] = x.value; });
      const town = String(cf[F_TOWN] || '').trim();
      const regTag = tags.find(t => t.startsWith(REGION_PREFIX));
      const regionId = regTag ? regTag.slice(REGION_PREFIX.length) : '';
      const region = REGION_NAMES[regionId] || '';
      let stage = 'kb-applied';
      STAGES.forEach(s => { if (tags.includes(s[0])) stage = s[0]; }); // highest stage present wins
      stageCounts[stage]++;
      if (tags.includes('kb-aplgo-yes')) existing++;
      // kb-src-<platform> is added by the intake scenario; applicants from before tracking began have none
      const srcTag = tags.find(t => t.startsWith('kb-src-'));
      const source = srcTag ? srcTag.slice(7) : 'untracked';
      sources[source] = (sources[source] || 0) + 1;
      if (town) towns[town] = (towns[town] || 0) + 1;
      if (region) regions[region] = (regions[region] || 0) + 1;
      people.push({
        id: c.id,
        name: c.contactName || [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Unnamed',
        town, region, source, stage, existingAplgo: tags.includes('kb-aplgo-yes'), added: c.dateAdded || ''
      });
    }
    const m = j.meta || {};
    if (!list.length || !m.startAfterId) break;
    after = m.startAfter; afterId = m.startAfterId; pages++;
  }
  people.sort((a, b) => String(b.added).localeCompare(String(a.added)));
  return { total, existing, towns, regions, sources, stageCounts, stages: STAGES, people };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const key = process.env.TEAM_KEY, ownerKey = process.env.OWNER_KEY;
  if (!key && !ownerKey) return res.status(503).json({ error: 'TEAM_KEY is not set on this project.' });
  const sent = req.headers['x-team-key'] || '';
  // The Admin password used in the app also opens the back office, so there is one sign-in.
  if (!sent || !((key && safeEqual(sent, key)) || (ownerKey && safeEqual(sent, ownerKey)))) return res.status(401).json({ error: 'Wrong password.' });
  const token = process.env.GHL_TOKEN;
  if (!token) return res.status(200).json({ ghl: false, message: 'GHL_TOKEN is not set, so the back office is showing sample numbers.' });
  try {
    if (!cache || Date.now() - cache.at > TTL_MS) cache = { at: Date.now(), data: await load(token) };
    return res.status(200).json(Object.assign({ ghl: true, updated: new Date(cache.at).toISOString() }, cache.data));
  } catch (e) {
    return res.status(502).json({ ghl: false, error: 'Could not read GoHighLevel: ' + e.message });
  }
};
