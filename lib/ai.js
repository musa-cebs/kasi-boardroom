// AI replies for the Kasi Boardroom assistant (via the kasi-ai Cloudflare Worker). Uses ONLY the approved fact sheet. Off until KB_AI_URL + KB_AI_SECRET (or ANTHROPIC_API_KEY) are set on Vercel; with none (or on any error)
// on Vercel; with no key (or on any error) the caller falls back to the old rule-based replies.
const db = require('./db');
const FACTS = require('./factsheet');
const MODEL = process.env.KB_AI_MODEL || 'claude-haiku-5-5';
const DAILY_CAP = 25; // AI replies per person per day

const RULES = `
You are replying inside a WhatsApp chat. Use ONLY the fact sheet above. If the answer is not in it, say you will note it for Lerato and do not guess.
Never invent facts, dates, prices, names, places or results. Never promise or hint at income. Never give medical advice.
Keep it short: 1 to 4 short sentences, plain words, warm and direct. Do not repeat the long introduction unless they ask who Lerato is or what the programme is.
Do not tell people to type "agent" and do not promise that a person will reply. Lerato reads messages, and everyone is updated on 6 January.
Reply with ONLY a JSON object, no other text:
{"reply":"<the message to send>","topic":"<one of: who, programme, next_steps, cost, trust, app, questions, registration, smalltalk, other>","hot":<true if they are asking about buying, paying, the starter package, or are clearly ready to commit>,"unknown":<true if the fact sheet could not answer what they asked>}`;

// Replies that must never go out. Fall back to the safe fixed reply instead.
const BLOCK = /R\s?\d[\d\s,.]{2,}|\$\s?\d|(?<!not\s)(?<!no\s)(?<!n't\s)\bguarantee[ds]?\b|you\s+will\s+(earn|make|get\s+rich|be\s+a\s+millionaire)|\bpassive\s+income\b|\bget\s+rich\b/i;

async function history(phone, t) {
  const rows = await db.query(`SELECT sender, body FROM kb_messages WHERE phone = $1 AND body IS NOT NULL AND body <> '' ORDER BY created_at DESC LIMIT 10`, [phone]);
  const msgs = [];
  rows.reverse().forEach(function (r) {
    const role = r.sender === 'customer' ? 'user' : 'assistant';
    const body = String(r.body).replace(/\n\[(Buttons|Options):[^\]]*\]/g, '').slice(0, 600);
    if (msgs.length && msgs[msgs.length - 1].role === role) msgs[msgs.length - 1].content += '\n' + body; else msgs.push({ role, content: body });
  });
  // the newest message must be the user's current text
  if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  msgs.push({ role: 'user', content: String(t).slice(0, 1000) });
  return msgs;
}

// Returns { reply, flag, hot } or null (caller uses the rule-based reply).
async function answer(phone, name, t, channel, registered) {
  if (registered === undefined) registered = true;
  // Either a Cloudflare Worker that holds the key (KB_AI_URL + KB_AI_SECRET), or a direct ANTHROPIC_API_KEY.
  const viaWorker = !!(process.env.KB_AI_URL && process.env.KB_AI_SECRET);
  const key = process.env.ANTHROPIC_API_KEY;
  if (!viaWorker && !key) return null;
  try {
    const used = await db.query(`SELECT count(*)::int AS n FROM kb_ai_log WHERE phone = $1 AND created_at > now() - interval '24 hours'`, [phone]);
    if (used[0] && used[0].n >= DAILY_CAP) return null;
    const first = String(name || '').trim().split(/\s+/)[0];
    const system = FACTS + '\nTHE PERSON YOU ARE TALKING TO: ' + (first ? 'first name ' + first : 'name unknown') + (registered ? ' (a registered applicant)' : ' (NOT registered yet: answer their question, and when it fits, tell them they can register in this chat by replying YES, it is free and takes about 3 minutes)') + '. Channel: ' + (channel === 'wa' ? 'WhatsApp' : 'the Kasi Boardroom app') + '.\n' + RULES;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
    const r = await fetch(viaWorker ? process.env.KB_AI_URL : 'https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: viaWorker ? { authorization: 'Bearer ' + process.env.KB_AI_SECRET, 'content-type': 'application/json' } : { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 400, system, messages: await history(phone, t) })
    });
    clearTimeout(timer);
    const j = await r.json();
    if (!r.ok) { console.error('ai failed:', r.status, j && j.error && j.error.message); return null; }
    const raw = (j.content || []).map(c => c.text || '').join('').trim();
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const o = JSON.parse(m[0]);
    const reply = String(o.reply || '').trim();
    if (!reply || reply.length > 900 || BLOCK.test(reply)) { console.error('ai reply blocked or empty'); return null; }
    await db.query(`INSERT INTO kb_ai_log (phone, q, a, topic, hot, unknown) VALUES ($1, $2, $3, $4, $5, $6)`,
      [phone, String(t).slice(0, 500), reply, String(o.topic || 'other').slice(0, 30), !!o.hot, !!o.unknown]);
    return { reply, flag: !!(o.unknown || o.hot), hot: !!o.hot };
  } catch (e) { console.error('ai error:', e && e.message); return null; }
}
module.exports = { answer };
