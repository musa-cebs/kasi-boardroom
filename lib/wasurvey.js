// WhatsApp tap-flow for the applicant questions. One question per message (tap buttons or a tap list).
// Only runs for test numbers until the owner switches it on for everyone (kb_health 'survey-wa-on').
const db = require('./db');
const survey = require('./survey');

const TOTAL = survey.QUESTIONS.length;
const START = /^\s*(start|begin)\s+(the\s+)?questions?\s*[.!]?\s*$/i;
const api = () => 'https://graph.facebook.com/v21.0/' + process.env.WHATSAPP_PHONE_NUMBER_ID + '/messages';
const hdr = () => ({ Authorization: 'Bearer ' + process.env.WHATSAPP_ACCESS_TOKEN, 'Content-Type': 'application/json' });
const tailOf = p => String(p).replace(/\D/g, '').slice(-9);

async function post(phone, payload, logBody) {
  const r = await fetch(api(), { method: 'POST', headers: hdr(), body: JSON.stringify(Object.assign({ messaging_product: 'whatsapp', to: phone }, payload)) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('wasurvey send failed:', (j.error && j.error.message) || r.status); return false; }
  await db.query(`INSERT INTO kb_messages (phone, sender, body, wa_message_id) VALUES ($1, 'bot', $2, $3) ON CONFLICT (wa_message_id) DO NOTHING`, [phone, logBody, (j.messages && j.messages[0] && j.messages[0].id) || null]);
  return true;
}
const text = (phone, body) => post(phone, { type: 'text', text: { body } }, body);

async function allowed(phone) {
  const on = await db.query(`SELECT value FROM kb_health WHERE key = 'survey-wa-on'`);
  if (on[0] && on[0].value === '1') return 'all';
  const t = await db.query(`SELECT value FROM kb_health WHERE key = 'survey-wa-testers'`);
  return t[0] && String(t[0].value).split(',').indexOf(tailOf(phone)) > -1 ? 'tester' : false;
}
async function isRegistered(phone) {
  try {
    const c = await require('./kbcontacts').getContacts(process.env.GHL_TOKEN, 60 * 1000);
    return c.people.some(p => (p.tags || []).includes('kb-applied') && tailOf(p.phone) === tailOf(phone));
  } catch (e) { return false; }
}

function askQuestion(phone, idx) {
  const q = survey.QUESTIONS[idx], head = 'Question ' + (idx + 1) + ' of ' + TOTAL + '\n\n' + q.label;
  if (q.text) return text(phone, head + '\n\nType one line and send it.');
  const opts = q.options;
  if (opts.length <= 3 && opts.every(o => o.length <= 20)) {
    return post(phone, { type: 'interactive', interactive: { type: 'button', body: { text: head }, action: { buttons: opts.map((o, i) => ({ type: 'reply', reply: { id: 'sv_' + idx + '_' + i, title: o } })) } } }, head + '\n[Buttons: ' + opts.join(' / ') + ']');
  }
  return post(phone, { type: 'interactive', interactive: { type: 'list', body: { text: head }, action: { button: 'Choose one', sections: [{ title: 'Choose one', rows: opts.map((o, i) => { const r = { id: 'sv_' + idx + '_' + i, title: o.slice(0, 24) }; if (o.length > 24) r.description = o.slice(0, 72); return r; }) }] } } }, head + '\n[Options: ' + opts.join(' / ') + ']');
}

async function finish(phone, answers) {
  const clean = survey.clean(answers);
  if (!clean) return false;
  await db.query(`INSERT INTO kb_survey (phone, answers) VALUES ($1, $2) ON CONFLICT (phone) DO UPDATE SET answers = $2, created_at = now()`, [tailOf(phone), JSON.stringify(clean)]);
  await db.query(`DELETE FROM kb_survey_wa WHERE phone = $1`, [tailOf(phone)]);
  await text(phone, 'Thank you. Lerato will see your answers before 6 January. ' + survey.CLOSING);
  return true;
}

// Returns true when the message was handled here.
async function handle(ctx) {
  const phone = ctx.phone, t = String(ctx.text || '').trim(), tail = tailOf(phone);
  const st = (await db.query(`SELECT idx, answers FROM kb_survey_wa WHERE phone = $1`, [tail]))[0];
  const starting = START.test(t);
  if (!st && !starting) return false;
  const gate = await allowed(phone);
  if (!gate) return false;

  if (starting) {
    if (gate !== 'tester' && !(await isRegistered(phone))) { await text(phone, "I can't find an application for this number yet. Please register first, then send \"Start questions\" again."); return true; }
    if ((await db.query(`SELECT 1 FROM kb_survey WHERE phone = $1`, [tail])).length) { await text(phone, "You've already answered these questions. Thank you! Lerato will share the next step on 6 January."); return true; }
    await db.query(`INSERT INTO kb_survey_wa (phone, idx, answers) VALUES ($1, 0, '{}') ON CONFLICT (phone) DO UPDATE SET idx = 0, answers = '{}', updated_at = now()`, [tail]);
    await text(phone, survey.OPENING.replace('{name}', String(ctx.displayName || '').trim().split(/\s+/)[0] || 'there'));
    await askQuestion(phone, 0);
    return true;
  }

  const idx = st.idx, answers = st.answers || {}, q = survey.QUESTIONS[idx];
  if (/^\s*(cancel|quit|stop questions)\s*$/i.test(t)) { await db.query(`DELETE FROM kb_survey_wa WHERE phone = $1`, [tail]); await text(phone, 'No problem. Send "Start questions" whenever you want to continue.'); return true; }
  let val = null;
  if (q.text) val = t.slice(0, 200);
  else {
    const m = /^sv_(\d+)_(\d+)$/.exec(ctx.replyId || '');
    if (m && Number(m[1]) === idx && q.options[Number(m[2])]) val = q.options[Number(m[2])];
    else val = q.options.find(o => o.toLowerCase() === t.toLowerCase()) || null;
  }
  if (!val) { await text(phone, 'Please tap one of the options.'); await askQuestion(phone, idx); return true; }
  answers[q.id] = val;
  if (idx + 1 >= TOTAL) { await finish(phone, answers); return true; }
  await db.query(`UPDATE kb_survey_wa SET idx = $2, answers = $3, updated_at = now() WHERE phone = $1`, [tail, idx + 1, JSON.stringify(answers)]);
  await askQuestion(phone, idx + 1);
  return true;
}
module.exports = { handle, tailOf };
