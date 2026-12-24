// Kasi Boardroom member app API: SMS-code sign-in for registered members, and the Community feed.
// Members sign in once (code sent by SMS to the number they registered with); the phone then keeps a long-lived token.
// Staff use the same passwords as the inbox (x-agent-key). Community can be switched on/off by the Admin.
const crypto = require('crypto');
const db = require('../lib/db');
const { getContacts } = require('../lib/kbcontacts');

const EMOJIS = ['👍', '❤️', '🔥', '👏', '🙌', '💪'];
const sha = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
function normPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  d = d.replace(/^00/, '').replace(/^0/, '27').replace(/^270/, '27');
  return d;
}
function safeEqual(a, b) {
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
}
function staffRole(req) {
  const sent = req.headers['x-agent-key'] || '';
  if (!sent) return null;
  const ownerKey = process.env.OWNER_KEY || '', key = process.env.AGENT_KEY || '';
  if (ownerKey && safeEqual(sent, ownerKey)) return 'owner';
  if (key && safeEqual(sent, key)) return ownerKey ? 'agent' : 'owner';
  return null;
}
async function sendSms(to, body) {
  const hook = process.env.BROADCAST_HOOK, k = process.env.BROADCAST_KEY;
  if (!hook || !k) throw new Error('SMS is not connected yet.');
  const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: k, payload: JSON.stringify({ to: ['+' + to], body }) }) });
  if (!r.ok) throw new Error('Could not send the code.');
}
async function communityOn() {
  const r = await db.query(`SELECT value FROM kb_health WHERE key = 'community-enabled'`);
  return !r[0] || r[0].value !== '0';
}
async function member(req) {
  const t = req.headers['x-member-token'] || '';
  if (!t) return null;
  const r = await db.query(`UPDATE kb_sessions SET last_seen = now() WHERE token_hash = $1 AND created_at > now() - interval '400 days' RETURNING phone, name`, [sha(t)]);
  return r[0] || null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!db.isConfigured()) return res.status(503).json({ error: 'Not ready yet.' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const action = (req.query && req.query.action) || body.action;
  try {
    if (action === 'staff-login') {
      const role = staffRole(req);
      if (!role) return res.status(401).json({ error: 'Wrong password.' });
      return res.status(200).json({ ok: true, role, community: await communityOn() });
    }

    if (action === 'otp-request') {
      const phone = normPhone(body.phone);
      if (phone.length < 10 || phone.length > 15) return res.status(400).json({ error: 'Enter your full WhatsApp number.' });
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(503).json({ error: 'Not ready yet.' });
      const cache = await getContacts(token, 60 * 1000);
      const tail = phone.slice(-9);
      const hit = cache.people.find(function (p) { return (p.tags || []).indexOf('kb-applied') > -1 && normPhone(p.phone).slice(-9) === tail; });
      if (!hit) return res.status(404).json({ error: 'not-registered' });
      const recent = await db.query(`SELECT count(*)::int AS n FROM kb_otp_log WHERE phone = $1 AND at > now() - interval '15 minutes'`, [tail]);
      if (recent[0].n >= 3) return res.status(429).json({ error: 'Too many codes requested. Wait 15 minutes and try again.' });
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      await db.query(`INSERT INTO kb_otp (phone, code_hash, expires_at, attempts) VALUES ($1, $2, now() + interval '10 minutes', 0)
        ON CONFLICT (phone) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, attempts = 0`, [tail, sha(code + ':' + tail)]);
      await db.query(`INSERT INTO kb_otp_log (phone) VALUES ($1)`, [tail]);
      await sendSms(normPhone(hit.phone), 'Your Kasi Boardroom code is ' + code + '. It is valid for 10 minutes. Do not share it.');
      return res.status(200).json({ ok: true });
    }

    if (action === 'otp-verify') {
      const tail = normPhone(body.phone).slice(-9);
      const code = String(body.code || '').replace(/\D/g, '');
      const r = await db.query(`SELECT code_hash, expires_at, attempts FROM kb_otp WHERE phone = $1`, [tail]);
      if (!r[0] || new Date(r[0].expires_at) < new Date()) return res.status(400).json({ error: 'That code has expired. Request a new one.' });
      if (r[0].attempts >= 5) return res.status(429).json({ error: 'Too many wrong tries. Request a new code.' });
      if (r[0].code_hash !== sha(code + ':' + tail)) {
        await db.query(`UPDATE kb_otp SET attempts = attempts + 1 WHERE phone = $1`, [tail]);
        return res.status(400).json({ error: 'That code is not right.' });
      }
      await db.query(`DELETE FROM kb_otp WHERE phone = $1`, [tail]);
      const token = process.env.GHL_TOKEN;
      let name = '';
      try { const c = await getContacts(token, 60 * 1000); const h = c.people.find(function (p) { return normPhone(p.phone).slice(-9) === tail; }); name = h ? String(h.name || '').split(' ')[0] : ''; } catch (e) { /* optional */ }
      const t = crypto.randomBytes(32).toString('hex');
      await db.query(`INSERT INTO kb_sessions (token_hash, phone, name) VALUES ($1, $2, $3)`, [sha(t), tail, name]);
      return res.status(200).json({ ok: true, token: t, name });
    }

    const staff = staffRole(req);
    const m = staff ? null : await member(req);
    if (!staff && !m) return res.status(401).json({ error: 'signed-out' });

    if (action === 'me') return res.status(200).json({ ok: true, name: m ? m.name : 'Team', role: staff || 'member', community: await communityOn() });

    if (action === 'feed') {
      const on = await communityOn();
      if (!on && !staff) return res.status(200).json({ ok: true, enabled: false, posts: [] });
      const posts = await db.query(`SELECT id, body, author, created_at FROM kb_posts ORDER BY created_at DESC LIMIT 60`);
      const ids = posts.map(function (p) { return p.id; });
      const rx = ids.length ? await db.query(`SELECT post_id, emoji, count(*)::int AS n FROM kb_reactions WHERE post_id = ANY($1) GROUP BY post_id, emoji`, [ids]) : [];
      const mine = (m && ids.length) ? await db.query(`SELECT post_id, emoji FROM kb_reactions WHERE phone = $1 AND post_id = ANY($2)`, [m.phone, ids]) : [];
      const out = posts.map(function (p) {
        const counts = {}; rx.forEach(function (x) { if (x.post_id === p.id) counts[x.emoji] = x.n; });
        const my = mine.filter(function (x) { return x.post_id === p.id; })[0];
        return { id: p.id, body: p.body, author: p.author, at: p.created_at, counts, mine: my ? my.emoji : null };
      });
      return res.status(200).json({ ok: true, enabled: on, emojis: EMOJIS, posts: out });
    }

    if (action === 'react') {
      if (!m) return res.status(403).json({ error: 'Members only.' });
      if (!(await communityOn())) return res.status(403).json({ error: 'The Community is paused.' });
      const id = parseInt(body.postId, 10), e = String(body.emoji || '');
      if (!id || EMOJIS.indexOf(e) < 0) return res.status(400).json({ error: 'Bad reaction.' });
      const cur = await db.query(`SELECT emoji FROM kb_reactions WHERE post_id = $1 AND phone = $2`, [id, m.phone]);
      if (cur[0] && cur[0].emoji === e) await db.query(`DELETE FROM kb_reactions WHERE post_id = $1 AND phone = $2`, [id, m.phone]);
      else await db.query(`INSERT INTO kb_reactions (post_id, phone, emoji) VALUES ($1, $2, $3) ON CONFLICT (post_id, phone) DO UPDATE SET emoji = EXCLUDED.emoji`, [id, m.phone, e]);
      return res.status(200).json({ ok: true });
    }

    if (!staff) return res.status(403).json({ error: 'Team only.' });

    if (action === 'post') {
      const text = String(body.body || '').replace(/\r/g, '').trim();
      if (!text) return res.status(400).json({ error: 'Write something first.' });
      if (text.length > 2000) return res.status(400).json({ error: 'Too long. Keep it under 2000 characters.' });
      await db.query(`INSERT INTO kb_posts (body, author) VALUES ($1, $2)`, [text, 'Lerato Sennelo']);
      return res.status(200).json({ ok: true });
    }
    if (action === 'delete-post') {
      await db.query(`DELETE FROM kb_posts WHERE id = $1`, [parseInt(body.id, 10) || 0]);
      return res.status(200).json({ ok: true });
    }
    if (action === 'community-toggle') {
      if (staff !== 'owner') return res.status(403).json({ error: 'Admin only.' });
      const on = body.enabled ? '1' : '0';
      await db.query(`INSERT INTO kb_health (key, value, updated_at) VALUES ('community-enabled', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [on]);
      return res.status(200).json({ ok: true, enabled: on === '1' });
    }
    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    console.error('app api', action, e && e.message);
    return res.status(502).json({ error: 'Something went wrong. Please try again.' });
  }
};
