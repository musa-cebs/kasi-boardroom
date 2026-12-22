// Kasi Boardroom agent API: clock in/out, list chats, read one conversation, send a
// reply. Password-gated (x-agent-key), used only by /team/chats. Separate database
// and separate WhatsApp number from the Health Sweets bot — nothing shared.
// Environment variables (set in Vercel, production):
//   AGENT_KEY                 - shared password for this page
//   DATABASE_URL               - set by the Storage tab (Postgres/Neon)
//   WHATSAPP_ACCESS_TOKEN       - Meta permanent access token
//   WHATSAPP_PHONE_NUMBER_ID    - Meta's phone number id for 0820944507 (or the real number later)
const crypto = require('crypto');
const db = require('../lib/db');
const { getContacts } = require('../lib/kbcontacts');
const { autoAssign } = require('../lib/assign');

// Same number written differently (0821234567, +27 82 123 4567, 27821234567) must match.
function normPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  d = d.replace(/^00/, '').replace(/^0/, '27').replace(/^270/, '27');
  return d;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function sendWhatsapp(phone, body) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) throw new Error('WhatsApp sending is not configured yet.');
  const r = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body } })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('WhatsApp send failed: ' + (j.error && j.error.message || r.status));
  return j.messages && j.messages[0] && j.messages[0].id;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const key = process.env.AGENT_KEY;
  if (!key) return res.status(503).json({ error: 'AGENT_KEY is not set on this project.' });
  const sent = req.headers['x-agent-key'] || '';
  const ownerKey = process.env.OWNER_KEY || '';
  // Two passwords: OWNER_KEY (Lerato: sees everything) and AGENT_KEY (agents: only their own leads).
  // Until OWNER_KEY is set, the agent password keeps full access so nothing breaks.
  let role = null;
  if (sent && ownerKey && safeEqual(sent, ownerKey)) role = 'owner';
  else if (sent && safeEqual(sent, key)) role = ownerKey ? 'agent' : 'owner';
  if (!role) return res.status(401).json({ error: 'Wrong password.' });
  if (!db.isConfigured()) return res.status(200).json({ ready: false, message: 'Database is not connected yet.' });
  const me = String(req.headers['x-agent-name'] || '').trim();

  const body = typeof req.body === 'string' ? (JSON.parse(req.body || '{}')) : (req.body || {});
  const action = (req.query && req.query.action) || body.action;

  const OWNER_ONLY = ['people', 'audit', 'triage', 'ack-registered', 'remove-agent', 'backfill-enquiries', 'purge-chat', 'assign', 'claim'];
  if (role !== 'owner' && OWNER_ONLY.indexOf(action) > -1) return res.status(403).json({ error: 'Owner only.' });

  try {
    const meRow = me ? (await db.query(`SELECT id FROM kb_agents WHERE name = $1`, [me]))[0] : null;
    const myId = meRow ? meRow.id : -1;
    // An agent may only touch chats assigned to them.
    async function mayUse(phone) {
      if (role === 'owner') return true;
      const r = await db.query(`SELECT 1 FROM kb_conversations WHERE phone = $1 AND assigned_agent_id = $2`, [phone, myId]);
      return r.length > 0;
    }

    if (action === 'state') {
      const agents = await db.query(
        `SELECT id, name, online, clocked_in_at, last_active_at FROM kb_agents ORDER BY name`
      );
      const conversations = await db.query(
        `SELECT phone, display_name, assigned_agent_id, last_inbound_at, last_message_preview,
                needs_reply, first_message_at
         FROM kb_conversations ORDER BY last_inbound_at DESC NULLS LAST LIMIT 200`
      );
      if (role !== 'owner') {
        return res.status(200).json({
          ready: true, role,
          agents: agents.filter(a => a.id === myId),
          conversations: conversations.filter(c => c.assigned_agent_id === myId)
        });
      }
      try { await require('../lib/nudge').sweep(); } catch (e) { /* optional */ }
      const nowMs = Date.now(), H = 3600 * 1000;
      const att = { waiting: 0, overdue: 0, closing: 0, expired: 0, agentsOnline: agents.filter(a => a.online).length };
      conversations.forEach(c => {
        if (!c.needs_reply || !c.last_inbound_at) return;
        const age = nowMs - new Date(c.last_inbound_at).getTime();
        att.waiting++;
        if (age >= 24 * H) att.expired++;
        else if (age >= 20 * H) att.closing++;
        else if (age >= 2 * H) att.overdue++;
      });
      let health = null;
      try { health = await require('../lib/watchdog').status(); } catch (e) { /* optional */ }
      return res.status(200).json({ ready: true, role, agents, conversations, health, attention: att });
    }

    if (action === 'leads') {
      // Everyone registered, for follow-up by phone or SMS. Agents and the owner can both read it.
      // People who sent STOP are left out. Each row says who contacted the person last.
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(200).json({ ok: false, people: [] });
      let cache;
      try { cache = await getContacts(token, 60 * 1000); }
      catch (e) { return res.status(200).json({ ok: false, people: [], error: 'Could not read registrations.' }); }
      const chats = await db.query(`SELECT phone FROM kb_conversations`);
      const chatSet = {};
      chats.forEach(function (r) { const n = normPhone(r.phone); chatSet[n] = true; chatSet[n.slice(-9)] = true; });
      const last = await db.query(`SELECT DISTINCT ON (phone) phone, agent_name, method, created_at FROM kb_lead_contacts ORDER BY phone, created_at DESC`);
      const lastBy = {};
      last.forEach(function (r) { lastBy[r.phone] = { by: r.agent_name, method: r.method, at: r.created_at }; });
      const people = cache.people.filter(function (p) { return !p.unsub && normPhone(p.phone); }).map(function (p) {
        const n = normPhone(p.phone);
        return { name: p.name, phone: n, town: p.town, province: p.province, source: p.source, added: p.added,
                 consent: p.consent, chat: !!(chatSet[n] || chatSet[n.slice(-9)]), contacted: lastBy[n] || null };
      });
      return res.status(200).json({ ok: true, total: people.length, people });
    }

    if (action === 'lead-contact' && req.method === 'POST') {
      const ph = normPhone(String(body.phone || ''));
      const method = String(body.method || '');
      if (!/^\d{9,15}$/.test(ph) || ['call', 'sms', 'done'].indexOf(method) < 0) return res.status(400).json({ error: 'phone and method required' });
      await db.query(`INSERT INTO kb_lead_contacts (phone, agent_name, method) VALUES ($1, $2, $3)`, [ph, me || (role === 'owner' ? 'Admin' : 'Agent'), method]);
      return res.status(200).json({ ok: true });
    }

    if (action === 'people') {
      // Every registration in GoHighLevel (the master list), newest first, flagged if they also have a WhatsApp chat.
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(200).json({ ok: false, people: [] });
      let cache;
      try { cache = await getContacts(token, 60 * 1000); }
      catch (e) { return res.status(200).json({ ok: false, people: [], error: 'Could not read registrations.' }); }
      const rows = await db.query(`SELECT phone FROM kb_conversations`);
      const chatBy = {};
      rows.forEach(function (r) { const n = normPhone(r.phone); chatBy[n] = r.phone; chatBy[n.slice(-9)] = r.phone; });
      const people = cache.people.map(function (p) {
        const n = normPhone(p.phone);
        return { name: p.name, phone: n, town: p.town, province: p.province, source: p.source, added: p.added, chat: chatBy[n] || chatBy[n.slice(-9)] || null };
      }).sort(function (a, b) { return String(b.added || '').localeCompare(String(a.added || '')); });
      return res.status(200).json({ ok: true, total: people.length, people });
    }

    if (action === 'registered') {
      // Which chats belong to someone who has already registered for the tour (matched by phone number).
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(200).json({ ok: false, matches: {} });
      let cache;
      try { cache = await getContacts(token, 60 * 1000); }
      catch (e) { return res.status(200).json({ ok: false, matches: {}, error: 'Could not read registrations.' }); }
      const byFull = {}, byTail = {};
      cache.people.forEach(function (p) {
        const n = normPhone(p.phone);
        if (n.length < 8) return;
        if (!byFull[n]) byFull[n] = p;
        if (!byTail[n.slice(-9)]) byTail[n.slice(-9)] = p;
      });
      const rows = role === 'owner' ? await db.query(`SELECT phone FROM kb_conversations`) : await db.query(`SELECT phone FROM kb_conversations WHERE assigned_agent_id = $1`, [myId]);
      const matches = {};
      rows.forEach(function (r) {
        const n = normPhone(r.phone);
        const p = byFull[n] || byTail[n.slice(-9)];
        if (p) matches[r.phone] = { name: p.name, town: p.town, province: p.province, source: p.source, added: p.added };
      });
      return res.status(200).json({ ok: true, total: cache.people.length, matches });
    }

    if (action === 'remove-agent') {
      // Test clean-up: removes an agent from the roster (their chats go back to the pool).
      const nm = String(req.query.name || '').trim();
      if (!nm) return res.status(400).json({ error: 'name required' });
      const r = await db.query('DELETE FROM kb_agents WHERE name = $1 RETURNING 1', [nm]);
      return res.status(200).json({ ok: true, removed: r.length });
    }

    if (action === 'ack-registered') {
      // Sends the registered-applicant message to one chat, only if GoHighLevel confirms they applied.
      const ph = normPhone(String(req.query.phone || ''));
      const c = await db.query('SELECT display_name FROM kb_conversations WHERE phone = $1', [ph]);
      if (!c.length) return res.status(404).json({ error: 'no such chat' });
      const result = await require('../lib/wabot').registeredReply(ph, c[0].display_name);
      return res.status(200).json({ ok: true, result });
    }

    if (action === 'triage') {
      // One-off tidy: chats whose latest message from the customer is only a thank-you, reaction or "ok"
      // no longer count as waiting for a reply.
      const { isTrivial } = require('../lib/triage');
      const rows = await db.query(
        `SELECT c.phone, (SELECT body FROM kb_messages m WHERE m.phone = c.phone AND m.sender = 'customer' ORDER BY m.id DESC LIMIT 1) AS last_body
         FROM kb_conversations c WHERE c.needs_reply`
      );
      let cleared = 0;
      for (const r of rows) {
        if (isTrivial(r.last_body)) { await db.query('UPDATE kb_conversations SET needs_reply = FALSE WHERE phone = $1', [r.phone]); cleared++; }
      }
      return res.status(200).json({ ok: true, checked: rows.length, cleared });
    }

    if (action === 'purge-chat') {
      // Test clean-up: removes one conversation and its messages. Needs the agent key and an exact phone.
      const ph = normPhone(String(req.query.phone || ''));
      if (!/^\d{9,15}$/.test(ph)) return res.status(400).json({ error: 'phone required' });
      const m = await db.query('DELETE FROM kb_messages WHERE phone = $1 RETURNING 1', [ph]);
      const c = await db.query('DELETE FROM kb_conversations WHERE phone = $1 RETURNING 1', [ph]);
      let ghl = 'skipped';
      if (String(req.query.ghl || '') === '1') {
        try { ghl = await require('../lib/ghlcontact').deleteByPhone(process.env.GHL_TOKEN, ph); } catch (e) { ghl = 'failed: ' + e.message; }
      }
      return res.status(200).json({ ok: true, messages: m.length, conversations: c.length, ghl });
    }

    if (action === 'backfill-enquiries') {
      // Idempotent: puts every WhatsApp chatter into GHL as an enquiry (tags only, never overwrites).
      const rows = await db.query('SELECT phone, display_name FROM kb_conversations');
      const out = { created: 0, tagged: 0, exists: 0, skipped: 0, failed: 0 };
      for (const r of rows) {
        try { out[await require('../lib/ghlcontact').ensureEnquiry(process.env.GHL_TOKEN, normPhone(r.phone), r.display_name)]++; }
        catch (e) { out.failed++; (out.errors = out.errors || []).push(e.message); }
      }
      return res.status(200).json({ ok: true, total: rows.length, ...out });
    }

    if (action === 'audit') {
      // Read-only data-quality check of the registrations held in GoHighLevel. Changes nothing.
      const token = process.env.GHL_TOKEN;
      if (!token) return res.status(503).json({ error: 'GHL_TOKEN is not set.' });
      const cache = await getContacts(token, 0);
      const people = cache.people;
      const out = { total: people.length, missingPhone: 0, notSouthAfrican: {}, badLength: [], duplicates: [], sameNameDifferentPhone: [], missingTown: 0, missingProvince: 0, bySource: {} };
      const byPhone = {}, byName = {};
      people.forEach(function (p) {
        out.bySource[p.source || 'none'] = (out.bySource[p.source || 'none'] || 0) + 1;
        if (!p.town) out.missingTown++;
        if (!p.province) out.missingProvince++;
        const n = normPhone(p.phone);
        if (!n) { out.missingPhone++; return; }
        if (!n.startsWith('27')) { const cc = n.slice(0, 3); out.notSouthAfrican[cc] = (out.notSouthAfrican[cc] || 0) + 1; }
        else if (n.length !== 11) out.badLength.push(p.name + ' ' + p.phone);
        (byPhone[n] = byPhone[n] || []).push(p.name);
        const nm = String(p.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (nm) (byName[nm] = byName[nm] || []).push(n);
      });
      Object.keys(byPhone).forEach(function (n) { if (byPhone[n].length > 1) out.duplicates.push({ phone: n, names: byPhone[n] }); });
      Object.keys(byName).forEach(function (nm) { const set = Array.from(new Set(byName[nm])); if (set.length > 1) out.sameNameDifferentPhone.push({ name: nm, phones: set }); });
      return res.status(200).json(out);
    }

    if (action === 'add-agent' && req.method === 'POST') {
      const name = String(body.name || '').trim();
      if (!name) return res.status(400).json({ error: 'Name required.' });
      await db.query(`INSERT INTO kb_agents (name, receives_leads) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`, [name, role !== 'owner']);
      return res.status(200).json({ ok: true });
    }

    if (action === 'clock' && req.method === 'POST') {
      const name = String(body.agent || '').trim();
      const online = !!body.online;
      if (!name) return res.status(400).json({ error: 'Agent required.' });
      await db.query(`INSERT INTO kb_agents (name, receives_leads) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`, [name, role !== 'owner']);
      await db.query(
        `UPDATE kb_agents SET online = $2, last_active_at = now(),
                clocked_in_at = CASE WHEN $2 THEN COALESCE(clocked_in_at, now()) ELSE NULL END
         WHERE name = $1`,
        [name, online]
      );
      if (!online) {
        // Clocking out hands this person's open chats back to the pool.
        await db.query(`UPDATE kb_conversations SET assigned_agent_id = NULL WHERE needs_reply AND assigned_agent_id = (SELECT id FROM kb_agents WHERE name = $1)`, [name]);
      }
      try { await autoAssign(); } catch (e) { console.error('auto-assign failed:', e.message); }
      return res.status(200).json({ ok: true });
    }

    if (action === 'touch' && req.method === 'POST') {
      const name = String(body.agent || '').trim();
      await db.query(`UPDATE kb_agents SET last_active_at = now() WHERE name = $1 AND online`, [name]);
      return res.status(200).json({ ok: true });
    }

    if (action === 'assign' && req.method === 'POST') {
      const phone = String(body.phone || '').trim();
      const aid = body.agentId ? Number(body.agentId) : null;
      await db.query(`UPDATE kb_conversations SET assigned_agent_id = $2, assigned_at = CASE WHEN $2::int IS NULL THEN NULL ELSE now() END WHERE phone = $1`, [phone, aid]);
      return res.status(200).json({ ok: true });
    }

    if (action === 'claim' && req.method === 'POST') {
      const phone = String(body.phone || '').trim();
      const name = String(body.agent || '').trim();
      if (name) await db.query(`INSERT INTO kb_agents (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`, [name]);
      const agent = (await db.query(`SELECT id FROM kb_agents WHERE name = $1`, [name]))[0];
      if (!agent) return res.status(400).json({ error: 'Unknown agent.' });
      await db.query(
        `UPDATE kb_conversations SET assigned_agent_id = $2, assigned_at = now() WHERE phone = $1`,
        [phone, agent.id]
      );
      return res.status(200).json({ ok: true });
    }

    if (action === 'messages') {
      const phone = String((req.query && req.query.phone) || '').trim();
      if (!phone) return res.status(400).json({ error: 'phone required.' });
      if (!(await mayUse(phone))) return res.status(403).json({ error: 'Not your chat.' });
      const messages = await db.query(
        `SELECT m.id, m.sender, m.body, m.created_at, a.name AS agent_name
         FROM kb_messages m LEFT JOIN kb_agents a ON a.id = m.agent_id
         WHERE m.phone = $1 ORDER BY m.created_at ASC LIMIT 500`,
        [phone]
      );
      return res.status(200).json({ messages });
    }

    if (action === 'send' && req.method === 'POST') {
      const phone = String(body.phone || '').trim();
      const name = String(body.agent || '').trim();
      const text = String(body.body || '').trim();
      if (!phone || !text) return res.status(400).json({ error: 'phone and body required.' });
      if (!(await mayUse(phone))) return res.status(403).json({ error: 'Not your chat.' });
      const agent = (await db.query(`SELECT id FROM kb_agents WHERE name = $1`, [name]))[0];
      const waId = await sendWhatsapp(phone, text);
      await db.query(
        `INSERT INTO kb_messages (phone, sender, agent_id, body, wa_message_id) VALUES ($1, 'agent', $2, $3, $4)`,
        [phone, agent ? agent.id : null, text, waId || null]
      );
      await db.query(
        `UPDATE kb_conversations SET needs_reply = FALSE WHERE phone = $1`,
        [phone]
      );
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
