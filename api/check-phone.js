// Kasi Boardroom duplicate-number check, called from the landing page before it submits.
// Normalizes the number the same way the intake Make scenario does, then asks GoHighLevel's
// own duplicate-contact lookup whether a contact with that number already exists.
// Only contacts that already APPLIED (tag kb-applied / kasi-boardroom) count; WhatsApp enquiries do not.
// Never returns the existing contact's data — only a yes/no.
// Environment variable (set in Vercel, production): GHL_TOKEN
const LOCATION = 'r3PJKBVM272MjoeJpS1b';

function normalize(raw) {
  // Numbers now come from six countries and arrive in international form (+27..., +263...).
  // Older pages sent local South African numbers (082...), so a leading 0 still means 27.
  let d = String(raw || '').replace(/\D/g, '');
  d = d.replace(/^00/, '');
  d = d.replace(/^0/, '27');
  d = d.replace(/^270/, '27');
  return d;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const token = process.env.GHL_TOKEN;
  if (!token) return res.status(200).json({ duplicate: false, checked: false });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  const msisdn = normalize((body || {}).phone);
  if (msisdn.length < 10 || msisdn.length > 13) return res.status(200).json({ duplicate: false, checked: false });

  try { await require('../lib/watchdog').check(); } catch (e) { /* never block a sign-up */ }
  try { await require('../lib/nudge').sweep(); } catch (e) { /* never block a sign-up */ }

  try {
    const q = new URLSearchParams({ locationId: LOCATION, number: '+' + msisdn });
    const r = await fetch('https://services.leadconnectorhq.com/contacts/search/duplicate?' + q, {
      headers: { Authorization: 'Bearer ' + token, Version: '2021-07-28', Accept: 'application/json' }
    });
    if (!r.ok) return res.status(200).json({ duplicate: false, checked: false });
    const j = await r.json();
    return res.status(200).json({ duplicate: !!(j && j.contact && ((j.contact.tags || []).indexOf('kb-applied') > -1 || (j.contact.tags || []).indexOf('kasi-boardroom') > -1)), checked: true });
  } catch (e) {
    return res.status(200).json({ duplicate: false, checked: false });
  }
};
