// WhatsApp registration bot for the Kasi Boardroom number.
// Registers people inside the chat (same questions as the web form), then sends the answers to the
// same Make intake webhook the web forms use, so GoHighLevel stays the single master record.
// State lives in kb_conversations (bot_state, bot_data). A human reply pauses the bot.
const db = require('./db');
const { isTrivial } = require('./triage');
const ghl = require('./ghlcontact');
const KBC = require('../data/countries.js');

const INTAKE = 'https://hook.eu1.make.com/gcbu9aed6n3muxiqze3qv5m9suogig53';
const FORM_URL = 'https://kasi-boardroom.vercel.app/chat/?utm_campaign=bot-reply';
const COUNTRY_NAMES = KBC.list.map(c => c.name);
const SITUATIONS = ['Employed', 'Self-employed', 'Unemployed', 'Student', 'Other'];

// WhatsApp formatting: *bold*, _italic_, and "•" bullets.
const INTRO = "I'm Lerato Sennelo, and I started Kasi Boardroom for people who are tired of waiting for an opportunity and ready to build their own.";
const WHAT_IS = "*What is Kasi Boardroom?*\n• A 6-month business mentorship and training drive\n• Open to people in South Africa, Mozambique, Zimbabwe, Lesotho, Eswatini and Botswana\n• I personally mentor the people I choose\n• You learn the same tried and tested system and tools that have worked for me\n• The goal: a real business of your own, built step by step";
const WHO_FOR = "*Who is it for?*\nYou don't need a big start. _You need drive and a willingness to learn._";
// People who message the 062 number cold may not know who Lerato is, so they also get a short "Who is Lerato?" section.
const WHO_IS_LERATO = [
  "*Who is Lerato Sennelo?*",
  "After matric, I made a decision to learn how to sell. I started selling perfumes at taxi ranks, secured a few tenders and became a millionaire before the age of 23.",
  "I lost everything and had to rebuild my life from scratch, going from an Uber driver to becoming a millionaire again.",
  "Today, I'm passionate about empowering others, building strategic partnerships within the company I currently work with, and teaching people how to generate income through online sales."
].join('\n\n'); // Lerato's own words, supplied by him: do not reword without asking
// Everyone gets the same introduction, with "Who is Lerato Sennelo?" as the first section: people who registered
// on the website or in WhatsApp, and people who message the number cold.
const EXPLAINER = [INTRO, WHO_IS_LERATO, WHAT_IS, WHO_FOR].join('\n\n');
const EXPLAINER_COLD = EXPLAINER;

// Fixed answer for "what happens now / what is the next step / when will I hear". The bot must never invent dates,
// timelines or reasons. The only date it may give is the 6 January update.
const NEXT_STEPS = "Thank you for your patience. Please wait for further instructions. I will update everyone on *6 January* about the next steps. You don't need to do anything else until then.";
const ASKS_NEXT = /what\s+(happens|is\s+happening|do\s+(i|we)\s+do|now|next)|what('?s|\s+is)\s+(the\s+)?(next|now)|next\s+step|what\s+now|moving\s+forward|going\s+forward|(when|how\s+soon|how\s+long)\b.{0,30}\b(hear|reply|respond|contact|start|begin|know|feedback|response|outcome|result|selected|chosen)|how\s+(long|soon)\b|any\s+(update|news)|(update|news)\s+(on|about)\s+(my|the)\s+application/i;

const CLOSING = [
  "✅ *Your application has been received*",
  "*What happens next*\n• I review every application myself\n• I will update everyone on *6 January* about the next steps\n• You will hear from me on WhatsApp or by SMS about the status of your application\n• Successful applicants will receive further instructions",
  "📱 *Get the Kasi Boardroom app* for community posts and updates from me. Open https://kasi-boardroom.vercel.app/app/ and sign in with this number.",
  "_Please wait for that message. You don't need to do anything else for now._"
].join('\n\n');

const SHARE = 'https://wa.me/?text=' + encodeURIComponent('I just registered for Kasi Boardroom with Lerato Sennelo. Register on WhatsApp here: https://wa.me/27620340837?text=' + encodeURIComponent('Hi Lerato I want to join Kasi Boardroom'));

function api(path) { return 'https://graph.facebook.com/v21.0/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/' + path; }
const hdr = () => ({ Authorization: 'Bearer ' + process.env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' });

async function post(phone, payload, logBody) {
  const r = await fetch(api('messages'), { method: 'POST', headers: hdr(), body: JSON.stringify(Object.assign({ messaging_product: 'whatsapp', to: phone }, payload)) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('wabot send failed:', (j.error && j.error.message) || r.status); return false; }
  await db.query(`INSERT INTO kb_messages (phone, sender, body, wa_message_id) VALUES ($1, 'bot', $2, $3) ON CONFLICT (wa_message_id) DO NOTHING`,
    [phone, logBody, (j.messages && j.messages[0] && j.messages[0].id) || null]);
  return true;
}
const text = (phone, body) => post(phone, { type: 'text', text: { body, preview_url: true } }, body);
const buttons = (phone, body, opts) => post(phone, { type: 'interactive', interactive: { type: 'button', body: { text: body }, action: { buttons: opts.map(o => ({ type: 'reply', reply: { id: o[0], title: o[1] } })) } } },
  body + '\n[Buttons: ' + opts.map(o => o[1]).join(' / ') + ']');
const list = (phone, body, label, rows) => post(phone, { type: 'interactive', interactive: { type: 'list', body: { text: body }, action: { button: label, sections: [{ title: 'Choose one', rows: rows.map(r => ({ id: r[0], title: r[1] })) }] } } },
  body + '\n[Options: ' + rows.map(r => r[1]).join(' / ') + ']');

async function setState(phone, state, data, needsReply) {
  await db.query('UPDATE kb_conversations SET bot_state = $2, bot_data = COALESCE($3::jsonb, bot_data), needs_reply = COALESCE($4, needs_reply) WHERE phone = $1',
    [phone, state, data ? JSON.stringify(data) : null, needsReply === undefined ? null : needsReply]);
}

const askName = p => text(p, "Great. First, what is your name? (first name and surname)");
const askGender = p => buttons(p, 'Are you male or female?', [['gen_m', 'Male'], ['gen_f', 'Female']]);
const askCountry = p => list(p, 'Which country are you in?', 'Choose country', COUNTRY_NAMES.map((n, i) => ['ctry_' + i, n]));
const regionNames = d => KBC.regionsFor((d && d.cc) || 'za').map(r => r[1]);
// WhatsApp lists hold 10 rows. Longer lists (Mozambique has 11) show 9 and a "More" row.
const askRegion = (p, d, page2) => {
  const c = KBC.get((d && d.cc) || 'za'), names = regionNames(d), label = 'Which ' + c.label + ' are you in?';
  if (names.length <= 10) return list(p, label, 'Choose ' + c.label, names.map((n, i) => ['prov_' + i, n]));
  if (page2) return list(p, label, 'Choose ' + c.label, names.slice(9).map((n, i) => ['prov_' + (i + 9), n]));
  return list(p, label, 'Choose ' + c.label, names.slice(0, 9).map((n, i) => ['prov_' + i, n]).concat([['prov_more', 'More...']]));
};
const askTown = p => text(p, 'And which town or area are you in?');
const askSituation = p => list(p, 'What best describes you right now?', 'Choose one', SITUATIONS.map((n, i) => ['sit_' + i, n]));
const askStory = p => text(p, "Now the important part: tell me who you are, what you want to build, and why I should choose to mentor you. A few real sentences are better than a long speech.");
const askConsentApp = p => buttons(p, 'Your permission: do you agree that Kasi Boardroom may use your details to consider your application and contact you about it? Our privacy notice is at kasi-boardroom.vercel.app/privacy', [['capp_yes', 'I agree'], ['capp_no', "I don't agree"]]);
const askConsentMkt = p => buttons(p, 'Optional: are you happy to get SMS and WhatsApp updates from Lerato about Kasi Boardroom and similar opportunities? You can reply STOP at any time.', [['cmkt_yes', 'Yes, I am happy'], ['cmkt_no', 'No thanks']]);
const offer = p => buttons(p, 'I can register you right here in WhatsApp. It takes about 3 minutes. Shall we start?', [['reg_yes', 'Start registration'], ['reg_no', 'Not now']]);

function pick(reply, textIn, prefix, names) {
  if (reply && reply.indexOf(prefix) === 0) { const n = names[parseInt(reply.slice(prefix.length), 10)]; if (n) return n; }
  const t = String(textIn || '').trim().toLowerCase();
  if (!t) return null;
  return names.find(n => n.toLowerCase() === t) || names.find(n => t.indexOf(n.toLowerCase()) > -1) || null;
}
const isYes = t => /^\s*(yes|y|yeah|yebo|ok|okay|sure|start|register|yes please|let'?s go)\b/i.test(t);
const isNo = t => /^\s*(no|nope|not now|later|no thanks)\b/i.test(t);

async function submit(phone, d, displayName) {
  const body = new URLSearchParams({
    form: 'kasi', name: d.name, whatsapp: '+' + phone, cc: d.cc || 'za', country: d.country || 'South Africa', region: d.region, town: d.town, situation: d.situation, gender: d.gender || '', story: d.story,
    channel: 'whatsapp-chat', campaign: 'bot', shared: 'no',
    consent_app: 'yes', consent_mkt: d.mkt ? 'yes' : 'no', consent_at: d.consent_at
  });
  const r = await fetch(INTAKE, { method: 'POST', body });
  return r.ok;
}

// The contact list (same source as the app's sign-in) is more reliable than GoHighLevel's duplicate lookup,
// which can land on an older enquiry record for the same number.
async function listRegistered(phone) {
  try {
    const c = await require('./kbcontacts').getContacts(process.env.GHL_TOKEN, 60 * 1000), tail = String(phone).slice(-9);
    return c.people.some(p => (p.tags || []).includes('kb-applied') && String(p.phone || '').replace(/\D/g, '').slice(-9) === tail);
  } catch (e) { return false; }
}

// Sends the "thank you for registering" message to someone who is registered in GoHighLevel.
async function registeredReply(phone, displayName) {
  let c = null;
  try { c = await ghl.findByPhone(process.env.GHL_TOKEN, phone); } catch (e) { return 'lookup_failed'; }
  const tags = (c && c.tags) || [];
  if (!(tags.includes('kb-applied') || tags.includes('kasi-boardroom'))) return 'not_registered';
  const first = String(displayName || '').trim().split(/\s+/)[0];
  await text(phone, (first ? 'Hi ' + first + ', and thank you for registering!' : 'Hi, and thank you for registering!') + ' \ud83d\udc4b\n\n' + EXPLAINER + '\n\n' + CLOSING);
  await setState(phone, 'done', {}, false);
  return 'sent';
}

// Anyone we already sent the "registration confirmed" WhatsApp message to is a registered applicant, even if the
// contact record is missing a tag. They must never get the cold "thank you for reaching out" script.
async function gotWelcome(phone) {
  try { return (await db.query("SELECT 1 FROM kb_wa_sent WHERE phone = $1 AND status = 'sent' LIMIT 1", [phone])).length > 0; } catch (e) { return false; }
}

// ctx: { phone, text, replyId, displayName, isNew }
async function run(ctx) {
  const { phone, replyId, displayName, isNew } = ctx;
  try { if (await require('./wasurvey').handle(ctx)) return; } catch (e) { console.error('wasurvey failed:', e && e.message); }
  const t = String(ctx.text || '').trim();
  const first = String(displayName || '').trim().split(/\s+/)[0];
  const hi = (w) => (first ? 'Hi ' + first + ', and ' + w : 'Hi, and ' + w) + ' \ud83d\udc4b';

  if (isNew) {
    let c = null;
    try { c = await ghl.findByPhone(process.env.GHL_TOKEN, phone); } catch (e) { console.error('ghl lookup failed:', e.message); }
    const tags = (c && c.tags) || [];
    // The confirmation SMS opens WhatsApp with "Hi Lerato I joined Kasi Boardroom" already typed.
    // Whoever sends that has registered on the website, even if the record is not visible yet.
    const claimsJoined = /joined\s+kasi\s*boardroom/i.test(t);
    if (tags.includes('kb-applied') || tags.includes('kasi-boardroom') || claimsJoined || await listRegistered(phone) || await gotWelcome(phone)) {
      await text(phone, hi('thank you for registering!') + '\n\n' + EXPLAINER + '\n\n' + CLOSING);
      return setState(phone, 'done', {}, false);
    }
    try { await ghl.ensureEnquiry(process.env.GHL_TOKEN, phone, displayName); } catch (e) { console.error('ghl enquiry failed:', e.message); }
    await text(phone, hi('thank you for reaching out!') + '\n\n' + EXPLAINER_COLD);
    await offer(phone);
    return setState(phone, 'offer', {}, false);
  }

  const rows = await db.query('SELECT bot_state, bot_data FROM kb_conversations WHERE phone = $1', [phone]);
  const state = rows[0] && rows[0].bot_state;
  const d = (rows[0] && rows[0].bot_data) || {};
  if (!state) {
    // Chats that began before the bot existed. If the person says they already registered, confirm it.
    if (/joined\s+kasi\s*boardroom|already\s+(filled|registered|applied|joined|signed)/i.test(t)) { await registeredReply(phone, displayName); return; }
    // We already sent them the registration-confirmed message: they are registered, so answer like a chat, not a script.
    if (await gotWelcome(phone)) { await setState(phone, 'done', {}, false); return afterDone(phone, t, {}, displayName); }
    // Otherwise, anyone who has not registered and has never had a person reply has not been told who Lerato is
    // or what Kasi Boardroom is. Give them the full introduction now, as a new direct chatter would get.
    const handled = await db.query("SELECT 1 FROM kb_messages WHERE phone = $1 AND sender = 'agent' LIMIT 1", [phone]);
    if (handled.length) return;
    const r = await registeredReply(phone, displayName);
    if (r !== 'not_registered') return;
    try { await ghl.ensureEnquiry(process.env.GHL_TOKEN, phone, displayName); } catch (e) { console.error('ghl enquiry failed:', e.message); }
    await text(phone, hi('thank you for reaching out!') + '\n\n' + EXPLAINER_COLD);
    await offer(phone);
    return setState(phone, 'offer', {}, false);
  }
  if (state === 'paused') return;
  if (state === 'done') return afterDone(phone, t, d, displayName);
  // Not mid-registration but actually registered (for example, an older enquiry record hid the registration): treat as registered.
  if ((state === 'offer' || state === 'declined') && await gotWelcome(phone)) { await setState(phone, 'done', {}, false); return afterDone(phone, t, {}, displayName); }
  if ((state === 'offer' || state === 'declined') && await listRegistered(phone)) {
    await text(phone, hi('thank you for registering!') + '\n\n' + EXPLAINER + '\n\n' + CLOSING);
    return setState(phone, 'done', {}, false);
  }
  // Mid-registration: answer "what happens next" with the fixed message, then carry on with the current step.
  if (!replyId && t.length > 3 && ASKS_NEXT.test(t) && !/^\s*(agent|human|help)\b/i.test(t)) {
    await text(phone, NEXT_STEPS);
    const askMap = { offer: offer, name: askName, gender: askGender, country: askCountry, region: (p) => askRegion(p, d), town: askTown, situation: askSituation, story: askStory, consent_app: askConsentApp, consent_mkt: askConsentMkt };
    if (askMap[state]) await askMap[state](phone);
    return;
  }

  // A person has replied in this chat: the bot steps back.
  const human = await db.query("SELECT 1 FROM kb_messages WHERE phone = $1 AND sender = 'agent' LIMIT 1", [phone]);
  if (human.length) return setState(phone, 'paused', null, true);

  if (/^\s*(agent|human|help|call me|speak to someone)\s*[.!?]?\s*$/i.test(t)) {
    await text(phone, 'No problem. A team member will reply to you here.');
    return setState(phone, 'paused', null, true);
  }
  if (/^\s*(restart|start over)\s*[.!?]?\s*$/i.test(t)) { await askName(phone); return setState(phone, 'name', {}, false); }

  // A question (not an answer) mid-flow: do not store it as a name or town. Tell them a person will answer,
  // flag the chat for the team, and put the current question back so they can carry on when ready.
  const REASK = { offer: offer, name: askName, gender: askGender, country: askCountry, region: (p) => askRegion(p, d), town: askTown, situation: askSituation, consent_app: askConsentApp, consent_mkt: askConsentMkt };
  if ((state in REASK || state === 'declined') && !replyId && /\?/.test(t) && t.length > 3) {
    await text(phone, "Good question. I've passed it to the team and a person will reply to you here. You can carry on with your registration whenever you are ready.");
    if (REASK[state]) await REASK[state](phone);
    return setState(phone, state, null, true);
  }

  switch (state) {
    case 'offer':
    case 'declined':
      if (replyId === 'reg_yes' || isYes(t)) { await askName(phone); return setState(phone, 'name', {}, false); }
      if (state === 'offer' && (replyId === 'reg_no' || isNo(t))) {
        await text(phone, 'No problem. Whenever you are ready, you can register here: ' + FORM_URL);
        return setState(phone, 'declined', null, false);
      }
      if (state === 'offer') { await offer(phone); return; }
      return;
    case 'name':
      if (t.length < 2 || t.length > 80 || t.split(/\s+/).length > 6 || /^\[/.test(t)) { await text(phone, 'Please type your name, for example: Thandi Mokoena.'); return; }
      d.name = t; await askGender(phone); return setState(phone, 'gender', d, false);
    case 'gender': {
      const g = replyId === 'gen_m' || /^\s*(male|man|boy|m)\s*[.!?]?\s*$/i.test(t) ? 'Male' : (replyId === 'gen_f' || /^\s*(female|woman|lady|girl|f)\s*[.!?]?\s*$/i.test(t) ? 'Female' : null);
      if (!g) { await text(phone, 'Please tap Male or Female.'); await askGender(phone); return; }
      d.gender = g; await askCountry(phone); return setState(phone, 'country', d, false);
    }
    case 'country': {
      const v = pick(replyId, t, 'ctry_', COUNTRY_NAMES) || (/^\s*(sa|rsa)\s*$/i.test(t) ? 'South Africa' : /swazi/i.test(t) ? COUNTRY_NAMES.find(n => /eswatini/i.test(n)) : null);
      if (!v) { await askCountry(phone); return; }
      const c = KBC.list.find(x => x.name === v);
      d.cc = c.cc; d.country = c.name; await askRegion(phone, d); return setState(phone, 'region', d, false);
    }
    case 'region': {
      if (replyId === 'prov_more') { await askRegion(phone, d, true); return; }
      const v = pick(replyId, t, 'prov_', regionNames(d));
      if (!v) { await askRegion(phone, d); return; }
      const c = KBC.get(d.cc || 'za');
      d.region = c.cc === 'za' ? v : v + ', ' + (c.short || c.name); await askTown(phone); return setState(phone, 'town', d, false);
    }
    case 'town':
      if (t.length < 2 || t.length > 80 || /^\[/.test(t)) { await text(phone, 'Please type your town or area, for example: Soweto.'); return; }
      d.town = t; await askSituation(phone); return setState(phone, 'situation', d, false);
    case 'situation': {
      const v = pick(replyId, t, 'sit_', SITUATIONS);
      if (!v) { await askSituation(phone); return; }
      d.situation = v; await askStory(phone); return setState(phone, 'story', d, false);
    }
    case 'story':
      if (t.length < 20 || /^\[/.test(t)) { await text(phone, 'Please write a few sentences. Even two is fine.'); return; }
      d.story = t.slice(0, 1500); await askConsentApp(phone); return setState(phone, 'consent_app', d, false);
    case 'consent_app':
      if (replyId === 'capp_yes' || isYes(t) || /^\s*i agree/i.test(t)) { d.consent_at = new Date().toISOString(); await askConsentMkt(phone); return setState(phone, 'consent_mkt', d, false); }
      if (replyId === 'capp_no' || isNo(t)) {
        await text(phone, "Understood. Without that permission I can't register you. If you change your mind, reply YES to start again.");
        return setState(phone, 'declined', {}, false);
      }
      await askConsentApp(phone); return;
    case 'consent_mkt': {
      let mkt;
      if (replyId === 'cmkt_yes' || isYes(t)) mkt = true; else if (replyId === 'cmkt_no' || isNo(t)) mkt = false; else { await askConsentMkt(phone); return; }
      d.mkt = mkt;
      let ok = false;
      try { ok = await submit(phone, d, displayName); } catch (e) { console.error('wabot submit failed:', e.message); }
      if (!ok) { await text(phone, "I couldn't save your registration just now. Please tap one of the buttons again, or a team member will follow up."); await askConsentMkt(phone); return setState(phone, 'consent_mkt', d, true); }
      const nm = String(d.name).split(/\s+/)[0];
      await text(phone, 'Thank you, ' + nm + '!\n\n' + CLOSING + '\n\nKnow someone with drive? Send them this link so they can register too: ' + SHARE);
      return setState(phone, 'done', {}, false);
    }
  }
}

// A registered person writes again after the closing note. Say so once (per 24 hours), keep the chat
// flagged for a person unless it is just a thank-you, and let "agent" hand the chat over.
// Registered people can write to the 062 number like a chat: the assistant answers what it can and flags the rest for the team.
async function afterDone(phone, t, d, displayName) {
  if (!/^\s*(agent|human|help|call me|speak to someone)\s*[.!?]?\s*$/i.test(t) && !/^\[/.test(t)) {
    const dec = await require('./appbot').decide(phone, displayName, t, 'wa');
    if (dec.flag && !isTrivial(t)) await db.query('UPDATE kb_conversations SET needs_reply = TRUE WHERE phone = $1', [phone]);
    if (dec.reply) await text(phone, dec.reply);
    return;
  }
  if (/^\s*(agent|human|help|call me|speak to someone)\s*[.!?]?\s*$/i.test(t)) {
    await text(phone, 'No problem. A team member will reply to you here.');
    return setState(phone, 'paused', null, true);
  }
  if (ASKS_NEXT.test(t)) { await text(phone, NEXT_STEPS); return; }
  if (isTrivial(t)) return;
  const last = d && d.acked_at ? new Date(d.acked_at).getTime() : 0;
  if (Date.now() - last < 24 * 3600 * 1000) return;
  const first = String(displayName || '').trim().split(/\s+/)[0];
  await text(phone, 'Thanks' + (first ? ', ' + first : '') + '. Your application is with me, and I will update everyone on 6 January about the next steps. If you have a question, reply "agent" and a team member will pick it up.');
  await db.query(`UPDATE kb_conversations SET bot_data = bot_data || $2::jsonb WHERE phone = $1`, [phone, JSON.stringify({ acked_at: new Date().toISOString() })]);
}

// Reminder for someone who stopped halfway: re-asks the question they were on.
async function nudge(phone, state, displayName) {
  const first = String(displayName || '').trim().split(/\s+/)[0];
  const hi = first ? 'Hi ' + first + ', ' : 'Hi, ';
  if (state === 'offer') {
    if (!await text(phone, hi + 'I would love to have you in Kasi Boardroom. Your registration takes about 3 minutes.')) return false;
    return offer(phone);
  }
  if (!await text(phone, hi + "you're nearly there with your Kasi Boardroom registration. Let's pick up where we stopped. (Type RESTART to begin again.)")) return false;
  const ask = { name: askName, gender: askGender, country: askCountry, region: (p) => askRegion(p, {}), town: askTown, situation: askSituation, story: askStory, consent_app: askConsentApp, consent_mkt: askConsentMkt }[state];
  return ask ? ask(phone) : true;
}

module.exports = { run, nudge, registeredReply, WHO_IS_LERATO, WHAT_IS, WHO_FOR, NEXT_STEPS, ASKS_NEXT };
