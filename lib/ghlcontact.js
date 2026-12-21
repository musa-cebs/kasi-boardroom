// Shared GHL helper: make sure a WhatsApp chatter exists in GoHighLevel as an enquiry.
// Never overwrites an existing contact; only adds tags. Never adds `kasi-boardroom`
// (that tag means "applied" and drives the live count).
const LOCATION = 'r3PJKBVM272MjoeJpS1b';
const BASE = 'https://services.leadconnectorhq.com';
const H = t => ({ Authorization: 'Bearer ' + t, Version: '2021-07-28', Accept: 'application/json', 'Content-Type': 'application/json' });
const TAGS = ['kb-enquiry', 'kb-src-whatsapp-inbound'];

async function findByPhone(token, msisdn) {
  const q = new URLSearchParams({ locationId: LOCATION, number: '+' + msisdn });
  const r = await fetch(BASE + '/contacts/search/duplicate?' + q, { headers: H(token) });
  if (!r.ok) throw new Error('GHL lookup ' + r.status);
  const j = await r.json();
  return (j && j.contact) || null;
}

// returns 'created' | 'tagged' | 'exists'
async function ensureEnquiry(token, msisdn, name) {
  if (!token || !/^\d{11,12}$/.test(msisdn)) return 'skipped';
  const c = await findByPhone(token, msisdn);
  if (c) {
    const have = c.tags || [];
    if (have.includes('kb-applied') || have.includes('kasi-boardroom') || have.includes('kb-enquiry')) return 'exists';
    const r = await fetch(BASE + '/contacts/' + c.id + '/tags', { method: 'POST', headers: H(token), body: JSON.stringify({ tags: TAGS }) });
    if (!r.ok) throw new Error('GHL tag ' + r.status);
    return 'tagged';
  }
  const body = { locationId: LOCATION, phone: '+' + msisdn, tags: TAGS, source: 'Kasi Boardroom WhatsApp' };
  const n = String(name || '').trim();
  if (n) body.firstName = n.split(/\s+/)[0];
  if (n.split(/\s+/).length > 1) body.lastName = n.split(/\s+/).slice(1).join(' ');
  const r = await fetch(BASE + '/contacts/', { method: 'POST', headers: H(token), body: JSON.stringify(body) });
  if (!r.ok) throw new Error('GHL create ' + r.status);
  return 'created';
}
// Opt-out: tag the contact `kb-unsubscribed` (creating an enquiry record first if needed).
async function markUnsubscribed(token, msisdn, name) {
  if (!token) return 'skipped';
  await ensureEnquiry(token, msisdn, name);
  const c = await findByPhone(token, msisdn);
  if (!c) return 'missing';
  if ((c.tags || []).includes('kb-unsubscribed')) return 'already';
  const r = await fetch(BASE + '/contacts/' + c.id + '/tags', { method: 'POST', headers: H(token), body: JSON.stringify({ tags: ['kb-unsubscribed'] }) });
  if (!r.ok) throw new Error('GHL unsub ' + r.status);
  return 'done';
}
// Test clean-up only: removes the GHL contact that has exactly this number.
async function deleteByPhone(token, msisdn) {
  const c = await findByPhone(token, msisdn);
  if (!c) return 'none';
  const r = await fetch(BASE + '/contacts/' + c.id, { method: 'DELETE', headers: H(token) });
  if (!r.ok) throw new Error('GHL delete ' + r.status);
  return 'deleted';
}
module.exports = { ensureEnquiry, findByPhone, markUnsubscribed, deleteByPhone };
