// Kasi Boardroom member app API: SMS-code sign-in for registered members, and the Community feed.
// Members sign in once (code sent by SMS to the number they registered with); the phone then keeps a long-lived token.
// Staff use the same passwords as the inbox (x-agent-key). Community can be switched on/off by the Admin.
const crypto = require('crypto');
const db = require('../lib/db');
const survey = require('../lib/survey');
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
async function flag(key, dflt) {
  const r = await db.query(`SELECT value FROM kb_health WHERE key = $1`, [key]);
  return r[0] ? r[0].value === '1' : dflt;
}
async function repliesOn() { return flag('replies-enabled', false); }
// Tidy free-text names and towns before they are shown to other members.
const JUNK = /^(name|first ?name|surname|test|testing|none|null|na|n\/a|n a|unknown|town|city|area|my name|-+|\.+)$/i;
function cleanName(v) {
  const w = String(v || '').trim().split(/\s+/)[0].replace(/[^A-Za-z\u00C0-\u024F'’-]/g, '');
  return w.length < 2 || w.length > 24 || JUNK.test(w) ? '' : w;
}
function cleanTown(v) {
  let t = String(v || '').replace(/[^A-Za-z\u00C0-\u024F'’ .-]/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(i['’]?\s?m|i am|im|we are|staying|living|based|stay|live)\s+/i, '').replace(/^(in|at|from|near|around|stay in|live in)\s+/i, '').trim();
  if (t.length < 2 || t.length > 30 || JUNK.test(t)) return '';
  return t;
}
async function notifyPhone(tail, title, text) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return 0;
  const wp = require('web-push');
  wp.setVapidDetails('https://kasi-boardroom.vercel.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const subs = await db.query(`SELECT endpoint, p256dh, auth, mode FROM kb_push WHERE mode <> 'off' AND phone = $1`, [tail]);
  let sent = 0, gone = [];
  await Promise.all(subs.map(async function (s) {
    try {
      await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title, body: text.slice(0, 140), quiet: s.mode === 'quiet', url: '/app/#chat', tag: 'kb-chat' }), { TTL: 86400 });
      sent++;
    } catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) gone.push(s.endpoint); }
  }));
  if (gone.length) await db.query(`DELETE FROM kb_push WHERE endpoint = ANY($1)`, [gone]);
  return sent;
}
async function notifyAll(title, text, exceptPhone) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return { sent: 0, skipped: 'not configured' };
  const wp = require('web-push');
  wp.setVapidDetails('https://kasi-boardroom.vercel.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const subs = await db.query(`SELECT endpoint, p256dh, auth, mode FROM kb_push WHERE mode <> 'off' AND phone <> $1 AND phone NOT LIKE 'team:%'`, [exceptPhone || '']);
  let sent = 0, gone = [], codes = {};
  for (let i = 0; i < subs.length; i += 40) {
    await Promise.all(subs.slice(i, i + 40).map(async function (s) {
      try {
        await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify({ title, body: text.slice(0, 140), quiet: s.mode === 'quiet', url: '/app/' }), { TTL: 86400 });
        sent++;
      } catch (e) { const c = e && e.statusCode || 0; codes[c] = (codes[c] || 0) + 1; if (c === 404 || c === 410) gone.push(s.endpoint); }
    }));
  }
  if (gone.length) await db.query(`DELETE FROM kb_push WHERE endpoint = ANY($1)`, [gone]);
  console.log('notifyAll', JSON.stringify({ subs: subs.length, sent, removed: gone.length, failed: codes }));
  return { sent, removed: gone.length, failed: codes };
}
// Private alert to the team (Admin phones that turned alerts on) when someone signs in for the first time.
async function notifyTeam(title, text) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return 0;
  const wp = require('web-push');
  wp.setVapidDetails('https://kasi-boardroom.vercel.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const subs = await db.query(`SELECT endpoint, p256dh, auth FROM kb_push WHERE mode <> 'off' AND phone LIKE 'team:%'`);
  let sent = 0, gone = [];
  await Promise.all(subs.map(async function (s) {
    try { await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify({ title, body: text.slice(0, 140), url: '/app/', tag: 'kb-team-join' }), { TTL: 86400 }); sent++; }
    catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) gone.push(s.endpoint); }
  }));
  if (gone.length) await db.query(`DELETE FROM kb_push WHERE endpoint = ANY($1)`, [gone]);
  return sent;
}
// The Community is always on. Only the replies switch (Admin only) is adjustable.
async function communityOn() { return true; }
async function member(req) {
  const t = req.headers['x-member-token'] || '';
  if (!t) return null;
  const r = await db.query(`UPDATE kb_sessions SET last_seen = now() WHERE token_hash = $1 RETURNING phone, name`, [sha(t)]);
  return r[0] || null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!db.isConfigured()) return res.status(503).json({ error: 'Not ready yet.' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const action = (req.query && req.query.action) || body.action;
  try {
    // Called by Make when BulkSMS refuses a message or the balance is low. Alerts the team's phones (at most once per 30 minutes per reason).
    if (action === 'sms-alert') {
      const sec = process.env.WA_HOOK_SECRET || '';
      const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!sec || !given || !safeEqual(given, sec)) return res.status(401).json({ error: 'Not allowed.' });
      const low = body.reason === 'low';
      const key = low ? 'sms-alert-low' : 'sms-alert-fail';
      const r = await db.query(`SELECT value FROM kb_health WHERE key = $1 AND updated_at > now() - interval '${low ? 720 : 30} minutes'`, [key]).catch(function () { return []; });
      if (r.length) return res.status(200).json({ ok: true, alerted: false, reason: 'recently alerted' });
      await db.query(`INSERT INTO kb_health (key, value) VALUES ($1, '1') ON CONFLICT (key) DO UPDATE SET value = '1', updated_at = now()`, [key]);
      const n = await notifyTeam(low ? 'SMS credits are low' : 'Sign-in codes are not sending',
        low ? 'BulkSMS has about ' + (parseInt(body.balance, 10) || 'few') + ' credits left. Top up so sign-in codes keep working.' : 'BulkSMS refused a sign-in code (' + String(body.detail || 'no credits?').slice(0, 60) + '). Check the BulkSMS balance.');
      return res.status(200).json({ ok: true, alerted: true, devices: n });
    }

    if (action === 'survey-status' || action === 'survey-submit') {
      const me = await member(req);
      if (!me) return res.status(401).json({ error: 'Please sign in.' });
      const tail = String(me.phone).slice(-9);
      const on = await flag('survey-on', false);
      const done = (await db.query(`SELECT 1 FROM kb_survey WHERE phone = $1`, [tail])).length > 0;
      if (action === 'survey-status') {
        return res.status(200).json(on && !done ? { ok: true, on: true, done: false, questions: survey.QUESTIONS, opening: survey.OPENING.replace('{name}', cleanName(me.name) || 'there'), closing: survey.CLOSING } : { ok: true, on, done });
      }
      if (!on) return res.status(400).json({ error: 'Not open yet.' });
      const ans = survey.clean(body.answers);
      if (!ans) return res.status(400).json({ error: 'Please answer every question.' });
      await db.query(`INSERT INTO kb_survey (phone, answers) VALUES ($1, $2) ON CONFLICT (phone) DO UPDATE SET answers = $2, created_at = now()`, [tail, JSON.stringify(ans)]);
      return res.status(200).json({ ok: true });
    }
    if (action === 'survey-switch') {
      if (staffRole(req) !== 'owner') return res.status(403).json({ error: 'Owner only.' });
      if (typeof body.on === 'boolean') await db.query(`INSERT INTO kb_health (key, value) VALUES ('survey-on', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`, [body.on ? '1' : '0']);
      const put = function (k, v) { return db.query(`INSERT INTO kb_health (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()`, [k, v]); };
      if (typeof body.waOn === 'boolean') await put('survey-wa-on', body.waOn ? '1' : '0');
      if (body.addTester) {
        const tl = String(body.addTester).replace(/\D/g, '').slice(-9);
        const cur = ((await db.query(`SELECT value FROM kb_health WHERE key = 'survey-wa-testers'`))[0] || { value: '' }).value.split(',').filter(Boolean);
        if (tl.length === 9 && cur.indexOf(tl) < 0) cur.push(tl);
        await put('survey-wa-testers', cur.join(','));
      }
      if (body.resetPhone) { const rl = String(body.resetPhone).replace(/\D/g, '').slice(-9); await db.query(`DELETE FROM kb_survey WHERE phone = $1`, [rl]); await db.query(`DELETE FROM kb_survey_wa WHERE phone = $1`, [rl]); }
      const n = (await db.query(`SELECT count(*)::int AS n FROM kb_survey`))[0].n;
      const tst = ((await db.query(`SELECT value FROM kb_health WHERE key = 'survey-wa-testers'`))[0] || { value: '' }).value.split(',').filter(Boolean).length;
      return res.status(200).json({ ok: true, on: await flag('survey-on', false), waOn: await flag('survey-wa-on', false), waTesters: tst, answered: n });
    }
    if (action === 'staff-login') {
      const role = staffRole(req);
      if (!role) return res.status(401).json({ error: 'Wrong password.' });
      return res.status(200).json({ ok: true, role, community: await communityOn(), replies: await repliesOn() });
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
      let town = '';
      try { const c2 = await getContacts(token, 60 * 1000); const h2 = c2.people.find(function (p) { return normPhone(p.phone).slice(-9) === tail; }); town = h2 ? String(h2.town || '').trim() : ''; } catch (e) { /* optional */ }
      const ins = await db.query(`INSERT INTO kb_joined (phone, name, town) VALUES ($1, $2, $3) ON CONFLICT (phone) DO NOTHING RETURNING id`, [tail, name, town]);
      if (ins[0]) { try { await notifyTeam('New member signed in', (name || 'Someone') + (town ? ' from ' + town : '') + ' (0' + tail + ') just signed in for the first time.'); } catch (e) { /* optional */ } }
      return res.status(200).json({ ok: true, token: t, name, first: !!ins[0], joinedId: ins[0] ? ins[0].id : 0 });
    }

    const staff = staffRole(req);
    const m = staff ? null : await member(req);
    if (!staff && !m) return res.status(401).json({ error: 'signed-out' });

    if (action === 'joined') {
      const cnt = (await db.query(`SELECT count(*)::int AS n, coalesce(max(id), 0)::int AS maxid FROM kb_joined`))[0];
      const recent = await db.query(`SELECT id, phone, name, town, joined_at FROM kb_joined WHERE fresh ORDER BY id DESC LIMIT 8`);
      const team = staff === 'owner';
      return res.status(200).json({ ok: true, team, count: cnt.n, maxId: cnt.maxid, recent: recent.map(function (x) { const o = { id: x.id, name: cleanName(x.name), town: cleanTown(x.town), at: x.joined_at }; if (team) o.phone = '0' + x.phone; return o; }) });
    }
    if (action === 'team-push-subscribe' || action === 'team-push-status') {
      if (staff !== 'owner') return res.status(403).json({ error: 'Admin only.' });
      if (action === 'team-push-status') { const r = await db.query(`SELECT count(*)::int AS n FROM kb_push WHERE phone LIKE 'team:%'`); return res.status(200).json({ ok: true, subscribed: r[0].n > 0 }); }
      const sub = body.subscription || {}, k = sub.keys || {};
      if (!sub.endpoint || !k.p256dh || !k.auth) return res.status(400).json({ error: 'Bad subscription.' });
      await db.query(`INSERT INTO kb_push (endpoint, phone, p256dh, auth, mode) VALUES ($1, 'team:owner', $2, $3, 'on') ON CONFLICT (endpoint) DO UPDATE SET phone = 'team:owner', p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, mode = 'on'`, [sub.endpoint, k.p256dh, k.auth]);
      return res.status(200).json({ ok: true });
    }

    if (action === 'me') return res.status(200).json({ ok: true, name: m ? m.name : 'Team', role: staff || 'member', community: await communityOn(), replies: await repliesOn(), pushKey: process.env.VAPID_PUBLIC_KEY || '' });

    if (action === 'feed') {
      const on = await communityOn();
      if (!on && !staff) return res.status(200).json({ ok: true, enabled: false, posts: [] });
      const posts = await db.query(`SELECT id, body, author, author_phone, created_at FROM kb_posts ORDER BY created_at DESC LIMIT 60`);
      const ids = posts.map(function (p) { return p.id; });
      const rx = ids.length ? await db.query(`SELECT post_id, emoji, count(*)::int AS n FROM kb_reactions WHERE post_id = ANY($1) GROUP BY post_id, emoji`, [ids]) : [];
      const rid = m ? m.phone : 'team:' + staff;
      const mine = ids.length ? await db.query(`SELECT post_id, emoji FROM kb_reactions WHERE phone = $1 AND post_id = ANY($2)`, [rid, ids]) : [];
      const out = posts.map(function (p) {
        const counts = {}; rx.forEach(function (x) { if (x.post_id === p.id) counts[x.emoji] = x.n; });
        const my = mine.filter(function (x) { return x.post_id === p.id; })[0];
        return { id: p.id, body: p.body, author: p.author, at: p.created_at, counts, mine: my ? my.emoji : null, member: !!p.author_phone, own: !!(m && p.author_phone && p.author_phone === m.phone) };
      });
      return res.status(200).json({ ok: true, enabled: on, replies: await repliesOn(), emojis: EMOJIS, posts: out });
    }

    if (action === 'library') {
      const rows = await db.query(`SELECT id, title, descr, url, len, poster, created_at FROM kb_library ORDER BY id DESC LIMIT 100`);
      return res.status(200).json({ ok: true, items: rows.map(function (r) { return { id: r.id, title: r.title, desc: r.descr, src: r.url, len: r.len, poster: r.poster || '', at: r.created_at }; }) });
    }

    if (action === 'chat' || action === 'chat-send') {
      if (!m) return res.status(403).json({ error: 'Members only.' });
      const tail = m.phone;
      // The conversation is keyed by the full number the person registered with; find it, or work it out from the contact list.
      let conv = (await db.query(`SELECT phone, display_name FROM kb_conversations WHERE right(phone, 9) = $1 LIMIT 1`, [tail]))[0];
      if (action === 'chat') {
        const rows = conv ? await db.query(`SELECT m.id, m.sender, m.body, m.created_at, a.name AS agent FROM kb_messages m LEFT JOIN kb_agents a ON a.id = m.agent_id WHERE m.phone = $1 AND m.channel = 'app' ORDER BY m.id DESC LIMIT 100`, [conv.phone]) : [];
        rows.reverse();
        return res.status(200).json({ ok: true, messages: rows.map(function (x) { return { id: x.id, from: x.sender === 'customer' ? 'me' : x.sender, who: x.sender === 'agent' ? (x.agent || 'Lerato\u2019s team') : 'Assistant', body: x.body, at: x.created_at }; }) });
      }
      const text = String(body.body || '').trim().slice(0, 1000);
      if (!text) return res.status(400).json({ error: 'Type a message first.' });
      if (!conv) {
        let full = '27' + tail, nm = m.name || '';
        try { const c = await getContacts(process.env.GHL_TOKEN, 60 * 1000); const h = c.people.find(function (p) { return normPhone(p.phone).slice(-9) === tail; }); if (h) { full = normPhone(h.phone); nm = h.name || nm; } } catch (e) { /* fall back to the sign-in details */ }
        await db.query(`INSERT INTO kb_conversations (phone, display_name, needs_reply, bot_state) VALUES ($1, $2, FALSE, 'done') ON CONFLICT (phone) DO NOTHING`, [full, nm]);
        conv = { phone: full, display_name: nm };
      }
      const burst = await db.query(`SELECT 1 FROM kb_messages WHERE phone = $1 AND channel = 'app' AND sender = 'customer' AND created_at > now() - interval '3 seconds'`, [conv.phone]);
      const hour = await db.query(`SELECT count(*)::int AS n FROM kb_messages WHERE phone = $1 AND channel = 'app' AND sender = 'customer' AND created_at > now() - interval '1 hour'`, [conv.phone]);
      if (burst.length || hour[0].n >= 40) return res.status(429).json({ error: 'Slow down a little.' });
      const triage = require('../lib/triage');
      await db.query(`INSERT INTO kb_messages (phone, sender, body, channel) VALUES ($1, 'customer', $2, 'app')`, [conv.phone, text]);
      await db.query(`UPDATE kb_conversations SET last_inbound_at = now(), last_message_preview = $2 WHERE phone = $1`, [conv.phone, text.slice(0, 200)]);
      const d = await require('../lib/appbot').decide(conv.phone, conv.display_name || m.name, text);
      if (d.unsubscribe) { try { await require('../lib/ghlcontact').markUnsubscribed(process.env.GHL_TOKEN, conv.phone, conv.display_name); } catch (e) { console.error('unsubscribe', e && e.message); } }
      if (d.flag && !triage.isTrivial(text)) await db.query(`UPDATE kb_conversations SET needs_reply = TRUE WHERE phone = $1`, [conv.phone]);
      if (d.reply) await db.query(`INSERT INTO kb_messages (phone, sender, body, channel) VALUES ($1, 'bot', $2, 'app')`, [conv.phone, d.reply]);
      return res.status(200).json({ ok: true });
    }

    if (action === 'react') {
      const rid = m ? m.phone : 'team:' + staff;
      if (!(await communityOn()) && !staff) return res.status(403).json({ error: 'The Community is paused.' });
      const id = parseInt(body.postId, 10), e = String(body.emoji || '');
      if (!id || EMOJIS.indexOf(e) < 0) return res.status(400).json({ error: 'Bad reaction.' });
      const cur = await db.query(`SELECT emoji FROM kb_reactions WHERE post_id = $1 AND phone = $2`, [id, rid]);
      if (cur[0] && cur[0].emoji === e) await db.query(`DELETE FROM kb_reactions WHERE post_id = $1 AND phone = $2`, [id, rid]);
      else await db.query(`INSERT INTO kb_reactions (post_id, phone, emoji) VALUES ($1, $2, $3) ON CONFLICT (post_id, phone) DO UPDATE SET emoji = EXCLUDED.emoji`, [id, rid, e]);
      return res.status(200).json({ ok: true });
    }

    if (action === 'reply') {
      if (!m) return res.status(403).json({ error: 'Members only.' });
      if (!(await communityOn())) return res.status(403).json({ error: 'The Community is paused.' });
      if (!(await repliesOn())) return res.status(403).json({ error: 'Replies are switched off right now. You can still react.' });
      const text = String(body.body || '').replace(/\r/g, '').trim();
      if (!text) return res.status(400).json({ error: 'Write something first.' });
      if (text.length > 500) return res.status(400).json({ error: 'Too long. Keep it under 500 characters.' });
      const rc = await db.query(`SELECT count(*) FILTER (WHERE created_at > now() - interval '8 seconds')::int AS burst, count(*)::int AS hour FROM kb_posts WHERE author_phone = $1 AND created_at > now() - interval '1 hour'`, [m.phone]);
      if (rc[0].burst > 0) return res.status(429).json({ error: 'Slow down a little, then send again.' });
      if (rc[0].hour >= 30) return res.status(429).json({ error: 'You have sent a lot of messages. Try again later.' });
      await db.query(`INSERT INTO kb_posts (body, author, author_phone) VALUES ($1, $2, $3)`, [text, m.name || 'Member', m.phone]);
      // Like a WhatsApp group: while replies are on, other members are alerted. At most one alert every 30 seconds so 600 phones are not flooded.
      const lastP = await db.query(`UPDATE kb_health SET value = $1, updated_at = now() WHERE key = 'last-member-push' AND updated_at < now() - interval '30 seconds' RETURNING key`, [String(Date.now())]);
      const firstEver = !lastP[0] && !(await db.query(`SELECT 1 FROM kb_health WHERE key = 'last-member-push'`))[0];
      if (firstEver) await db.query(`INSERT INTO kb_health (key, value) VALUES ('last-member-push', $1) ON CONFLICT (key) DO NOTHING`, [String(Date.now())]);
      if (lastP[0] || firstEver) {
        const job = notifyAll('Kasi Boardroom Community', (m.name || 'Member') + ': ' + text, m.phone).catch(function (e) { console.error('push', e && e.message); });
        try { require('@vercel/functions').waitUntil(job); } catch (e) { await job; }
      }
      return res.status(200).json({ ok: true });
    }
    if (action === 'push-subscribe') {
      if (!m) return res.status(403).json({ error: 'Members only.' });
      const sub = body.subscription || {}, k = sub.keys || {};
      if (!sub.endpoint || !k.p256dh || !k.auth) return res.status(400).json({ error: 'Bad subscription.' });
      await db.query(`INSERT INTO kb_push (endpoint, phone, p256dh, auth, mode) VALUES ($1, $2, $3, $4, 'on')
        ON CONFLICT (endpoint) DO UPDATE SET phone = EXCLUDED.phone, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, mode = 'on'`, [sub.endpoint, m.phone, k.p256dh, k.auth]);
      return res.status(200).json({ ok: true, mode: 'on' });
    }
    if (action === 'push-mode') {
      if (!m) return res.status(403).json({ error: 'Members only.' });
      const mode = ['on', 'quiet', 'off'].indexOf(body.mode) > -1 ? body.mode : 'on';
      await db.query(`UPDATE kb_push SET mode = $1 WHERE phone = $2`, [mode, m.phone]);
      return res.status(200).json({ ok: true, mode });
    }
    if (action === 'push-status') {
      if (!m) return res.status(403).json({ error: 'Members only.' });
      const r = await db.query(`SELECT mode FROM kb_push WHERE phone = $1 ORDER BY created_at DESC LIMIT 1`, [m.phone]);
      return res.status(200).json({ ok: true, subscribed: !!r[0], mode: r[0] ? r[0].mode : 'on' });
    }

    if (!staff) return res.status(403).json({ error: 'Team only.' });

    if (action === 'call-log') {
      if (staff !== 'owner') return res.status(403).json({ error: 'Admin only.' });
      const DAY = `(date_trunc('day', now() AT TIME ZONE 'Africa/Johannesburg') AT TIME ZONE 'Africa/Johannesburg')`;
      const cnt = async function (where) { const r = await db.query(`SELECT COUNT(*) FILTER (WHERE outcome = '')::int AS dialed, COUNT(*) FILTER (WHERE outcome = 'spoke')::int AS spoke, COUNT(*) FILTER (WHERE outcome = 'none')::int AS none, COUNT(*) FILTER (WHERE outcome = 'back')::int AS back, COUNT(*) FILTER (WHERE outcome = 'no')::int AS no FROM kb_calls ${where}`); return r[0]; };
      const today = await cnt(`WHERE created_at >= ${DAY}`), total = await cnt('');
      const reached = (await db.query(`SELECT COUNT(*)::int AS n FROM (SELECT DISTINCT ON (phone) phone, outcome FROM kb_calls ORDER BY phone, id DESC) x WHERE outcome = 'spoke'`))[0].n;
      // Results check: people marked "Spoke" who signed in / turned on notifications after that call
      const rc = (await db.query(`SELECT COUNT(*)::int AS spoke,
          COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM kb_joined j WHERE j.phone = right(x.phone, 9) AND j.joined_at > x.created_at))::int AS joined,
          COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM kb_push p WHERE p.phone = right(x.phone, 9) AND p.mode <> 'off' AND p.created_at > x.created_at))::int AS notif
        FROM (SELECT DISTINCT ON (phone) phone, created_at FROM kb_calls WHERE outcome = 'spoke' ORDER BY phone, id DESC) x`))[0];
      // Call length and warning flags, worked out in code from the last 3 days of rows
      const rows = await db.query(`SELECT id, phone, person, outcome, note, agent, created_at FROM kb_calls WHERE created_at > now() - interval '3 days' ORDER BY id ASC LIMIT 5000`);
      const lastDial = {}, agg = {}, out = [];
      const todayStart = (await db.query(`SELECT ${DAY} AS d`))[0].d.getTime();
      rows.forEach(function (r) {
        const t = new Date(r.created_at).getTime(), ag = r.agent || 'Unnamed';
        const a = agg[ag] || (agg[ag] = { agent: ag, dialed: 0, spoke: 0, fast: 0, spokeSecs: 0, spokeN: 0, times: [], last: 0 });
        if (r.outcome === '') { lastDial[r.phone] = t; if (t >= todayStart) { a.dialed++; a.times.push(t); } if (t > a.last) a.last = t; return; }
        if (r.outcome === 'undo') return;
        const dt = lastDial[r.phone], secs = dt && t - dt < 2 * 3600 * 1000 ? Math.round((t - dt) / 1000) : null;
        const flags = [];
        if (secs === null) flags.push('No call was started first');
        else if ((r.outcome === 'spoke' || r.outcome === 'back') && secs < 15) flags.push('Result logged ' + secs + 's after dialling');
        if (t >= todayStart) { if (r.outcome === 'spoke') { a.spoke++; if (secs !== null) { a.spokeSecs += secs; a.spokeN++; } if (secs !== null && secs < 15) a.fast++; } if (t > a.last) a.last = t; }
        out.push({ person: r.person, tail: String(r.phone).slice(-4), outcome: r.outcome, note: r.note, agent: ag, at: r.created_at, secs: secs, flags: flags });
      });
      const agents = Object.keys(agg).map(function (k) {
        const a = agg[k], flags = []; if (!a.dialed && !a.spoke) return null;
        let peak = 0; a.times.sort(function (x, y) { return x - y; }); for (let i = 0, j = 0; i < a.times.length; i++) { while (a.times[i] - a.times[j] > 3600 * 1000) j++; peak = Math.max(peak, i - j + 1); }
        if (peak > 40) flags.push(peak + ' calls in one hour is faster than anyone can phone');
        if (a.fast >= 3) flags.push(a.fast + ' "Spoke" results logged within 15 seconds');
        if (a.spoke > a.dialed) flags.push('More results than calls started');
        return { agent: a.agent, dialed: a.dialed, spoke: a.spoke, avgSpokeSecs: a.spokeN ? Math.round(a.spokeSecs / a.spokeN) : null, peakHour: peak, flags: flags, last: a.last ? new Date(a.last) : null };
      }).filter(Boolean).sort(function (x, y) { return y.dialed - x.dialed; });
      return res.status(200).json({ ok: true, today, total, reached, results: rc, agents, recent: out.slice(-40).reverse() });
    }
    if (action === 'lib-upload-token') {
      if (!process.env.BLOB_READ_WRITE_TOKEN) return res.status(503).json({ error: 'Video storage is not connected yet.' });
      const size = parseInt(body.size, 10) || 0, type = String(body.type || '');
      if (!/^video\//.test(type)) return res.status(400).json({ error: 'Please choose a video file.' });
      if (size < 1 || size > 500 * 1024 * 1024) return res.status(400).json({ error: 'The video must be under 500 MB.' });
      const ext = (String(body.name || '').match(/\.([A-Za-z0-9]{2,5})$/) || [, 'mp4'])[1].toLowerCase();
      const pathname = 'library/' + Date.now() + '.' + ext;
      const { generateClientTokenFromReadWriteToken } = require('@vercel/blob/client');
      const clientToken = await generateClientTokenFromReadWriteToken({ token: process.env.BLOB_READ_WRITE_TOKEN, pathname, maximumSizeInBytes: 500 * 1024 * 1024, allowedContentTypes: ['video/*'], validUntil: Date.now() + 3 * 60 * 60 * 1000 });
      return res.status(200).json({ ok: true, pathname, clientToken });
    }
    if (action === 'lib-add') {
      const title = String(body.title || '').trim().slice(0, 120), desc = String(body.desc || '').trim().slice(0, 500);
      const url = String(body.url || ''), len = String(body.len || '').slice(0, 12);
      const poster = /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(String(body.poster || '')) && String(body.poster).length < 160000 ? String(body.poster) : '';
      if (!title) return res.status(400).json({ error: 'Give the video a title.' });
      if (!/^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(url)) return res.status(400).json({ error: 'That video link is not valid.' });
      const r = await db.query(`INSERT INTO kb_library (title, descr, url, len, added_by, poster) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [title, desc, url, len, staff, poster]);
      return res.status(200).json({ ok: true, id: r[0].id });
    }
    if (action === 'lib-delete') {
      const id = parseInt(body.id, 10) || 0;
      const r = await db.query(`DELETE FROM kb_library WHERE id = $1 RETURNING url`, [id]);
      if (r[0]) { try { await require('@vercel/blob').del(r[0].url, { token: process.env.BLOB_READ_WRITE_TOKEN }); } catch (e) { console.error('blob del', e && e.message); } }
      return res.status(200).json({ ok: !!r[0] });
    }
    if (action === 'push-stats') {
      if (staff !== 'owner') return res.status(403).json({ error: 'Admin only.' });
      const s = (await db.query(`SELECT count(*) FILTER (WHERE phone NOT LIKE 'team:%')::int AS devices, count(DISTINCT phone) FILTER (WHERE phone NOT LIKE 'team:%')::int AS people, count(*) FILTER (WHERE phone NOT LIKE 'team:%' AND mode = 'off')::int AS muted, count(*) FILTER (WHERE phone LIKE 'team:%')::int AS team FROM kb_push`))[0];
      const mem = (await db.query(`SELECT count(*)::int AS n FROM kb_joined`))[0];
      return res.status(200).json({ ok: true, blob: !!process.env.BLOB_READ_WRITE_TOKEN, configured: !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY), devices: s.devices, people: s.people, muted: s.muted, team: s.team, signedIn: mem.n });
    }
    if (action === 'push-test') {
      if (staff !== 'owner') return res.status(403).json({ error: 'Admin only.' });
      const tail = String(body.phone || '').replace(/\D/g, '').slice(-9);
      if (tail.length < 9) return res.status(400).json({ error: 'Give a full number.' });
      const wp = require('web-push');
      wp.setVapidDetails('https://kasi-boardroom.vercel.app', process.env.VAPID_PUBLIC_KEY || '', process.env.VAPID_PRIVATE_KEY || '');
      const subs = await db.query(`SELECT endpoint, p256dh, auth FROM kb_push WHERE phone = $1 AND mode <> 'off'`, [tail]);
      const out = [];
      for (const x of subs) {
        let host = ''; try { host = new URL(x.endpoint).host; } catch (e) { /* ignore */ }
        try { const r = await wp.sendNotification({ endpoint: x.endpoint, keys: { p256dh: x.p256dh, auth: x.auth } }, JSON.stringify({ title: 'Kasi Boardroom', body: 'Test: notifications are working.', url: '/app/' }), { TTL: 600 }); out.push({ host, status: r.statusCode }); }
        catch (e) { out.push({ host, status: e && e.statusCode || 0, error: String(e && (e.body || e.message) || '').slice(0, 160) }); }
      }
      return res.status(200).json({ ok: true, subscriptions: subs.length, results: out });
    }
    if (action === 'post') {
      const text = String(body.body || '').replace(/\r/g, '').trim();
      if (!text) return res.status(400).json({ error: 'Write something first.' });
      if (text.length > 2000) return res.status(400).json({ error: 'Too long. Keep it under 2000 characters.' });
      await db.query(`INSERT INTO kb_posts (body, author) VALUES ($1, $2)`, [text, 'Lerato Sennelo']);
      let pushed = { sent: 0 };
      if (await communityOn()) { try { pushed = await notifyAll('Lerato Sennelo', text); } catch (e) { console.error('push', e && e.message); } }
      return res.status(200).json({ ok: true, notified: pushed.sent });
    }
    if (action === 'edit-post') {
      const text = String(body.body || '').replace(/\r/g, '').trim();
      if (!text || text.length > 2000) return res.status(400).json({ error: 'Text must be 1 to 2000 characters.' });
      const r = await db.query(`UPDATE kb_posts SET body = $2 WHERE id = $1 RETURNING id`, [parseInt(body.id, 10) || 0, text]);
      return res.status(200).json({ ok: !!r[0] });
    }
    if (action === 'delete-post') {
      await db.query(`DELETE FROM kb_posts WHERE id = $1`, [parseInt(body.id, 10) || 0]);
      return res.status(200).json({ ok: true });
    }
    if (action === 'replies-toggle') {
      if (staff !== 'owner') return res.status(403).json({ error: 'Admin only.' });
      const on = body.enabled ? '1' : '0';
      await db.query(`INSERT INTO kb_health (key, value, updated_at) VALUES ('replies-enabled', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [on]);
      return res.status(200).json({ ok: true, enabled: on === '1' });
    }
    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    console.error('app api', action, e && e.message);
    return res.status(502).json({ error: 'Something went wrong. Please try again.' });
  }
};
module.exports.notifyPhone = notifyPhone;
module.exports.notifyTeam = notifyTeam;
