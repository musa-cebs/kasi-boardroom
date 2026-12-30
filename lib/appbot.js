// In-app chat assistant for registered members. Rule-based, never invents dates, timelines or reasons.
// The only date it may give is the 6 January update. Anything it cannot answer goes to the team.
const db = require('./db');
const W = require('./wabot');

const plain = s => String(s).replace(/\*/g, '').replace(/(^|\s)_([^_]+)_(?=\s|[.,!?]|$)/g, '$1$2');
const FALLBACK = "Thank you. I have noted your message. I will update everyone on 6 January about the next steps.";
const FALLBACK_WA = FALLBACK;
const HELP = "I can tell you what Kasi Boardroom is, who Lerato is, and what happens next. Just ask.";

// Returns { reply, flag, unsubscribe } where reply may be null (stay quiet).
async function decide(phone, name, t, channel) {
  channel = channel || 'app';
  const first = String(name || '').split(/\s+/)[0];
  const s = String(t || '').trim();
  if (/^\s*(stop|unsubscribe|opt[\s-]?out)\s*[.!]?\s*$/i.test(s)) return { reply: "Done. You will not get any more Kasi Boardroom SMS or WhatsApp messages from us. You can still use this app.", flag: false, unsubscribe: true };
  if (W.ASKS_NEXT.test(s)) return { reply: plain(W.NEXT_STEPS), flag: false };
  if (channel === 'app' && /notif|alert|install|home\s*screen|sign\s*in|log\s*in|code|password/i.test(s) && !/\?\s*.{60,}/.test(s)) return { reply: "Notifications: open the Me tab and choose On, Quiet or Off. On iPhone the app must be added to your Home Screen first (Share, then Add to Home Screen). To sign in on a new phone, enter the number you registered with and we will SMS you a code.", flag: false };
  if (/^\s*(thanks|thank you|thx|ok|okay|great|nice|cool|lekker|ngiyabonga|enkosi|dankie)\b[\s\S]{0,20}$/i.test(s)) return { reply: "You are welcome" + (first ? ', ' + first : '') + ".", flag: false };
  if (/^\s*(hi|hello|hey|howzit|sawubona|molo|dumela|heita)\b[\s\S]{0,15}$/i.test(s)) return { reply: "Hi" + (first ? ' ' + first : '') + "! I am Lerato's assistant. " + HELP, flag: false };
  { const ai = await require('./ai').answer(phone, name, s, channel); if (ai) return { reply: ai.reply, flag: ai.flag }; }
  if (/who\s+(is|are)\s+(you|lerato)|about\s+lerato|tell\s+me\s+about\s+(you|lerato)/i.test(s)) return { reply: plain(W.WHO_IS_LERATO), flag: false };
  if (/what\s+(is|are)\s+(this|kasi|the\s+programme|the\s+program)|about\s+kasi|who\s+is\s+it\s+for|how\s+does\s+it\s+work|tell\s+me\s+more/i.test(s)) return { reply: plain(W.WHAT_IS + '\n\n' + W.WHO_FOR), flag: false };
  const fb = channel === 'wa' ? FALLBACK_WA : FALLBACK;
  // Everything else is for a person. Do not repeat the same hand-over line more than once in 10 minutes.
  const recent = await db.query(`SELECT 1 FROM kb_messages WHERE phone = $1 AND sender = 'bot' AND body = $2 AND created_at > now() - interval '10 minutes' LIMIT 1`, [phone, fb]);
  return { reply: recent.length ? null : fb, flag: true };
}
module.exports = { decide, FALLBACK };
