// Kasi Boardroom duplicate-number check, called from the landing page before it submits.
// Normalizes the number the same way the intake Make scenario does, then asks GoHighLevel's
// own duplicate-contact lookup whether a contact with that number already exists.
// Never returns the existing contact's data — only a yes/no.
// Environment variable (set in Vercel, production): GHL_TOKEN
const LOCATION = 'r3PJKBVM272MjoeJpS1b';

function normalize(raw) {
  // Same rule as the Make scenario's msisdn SetVariables: strip non-digits,
  // turn a leading 0 into 27, and fix an accidental double country code.
  let d = String(raw || '').replace(/\D/g, '');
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
  if (msisdn.length !== 11) return res.status(200).json({ duplicate: false, checked: false });

  try {
    const q = new URLSearchParams({ locationId: LOCATION, number: '+' + msisdn });
    const r = await fetch('https://services.leadconnectorhq.com/contacts/search/duplicate?' + q, {
      headers: { Authorization: 'Bearer ' + token, Version: '2021-07-28', Accept: 'application/json' }
    });
    if (!r.ok) return res.status(200).json({ duplicate: false, checked: false });
    const j = await r.json();
    return res.status(200).json({ duplicate: !!(j && j.contact), checked: true });
  } catch (e) {
    return res.status(200).json({ duplicate: false, checked: false });
  }
};
