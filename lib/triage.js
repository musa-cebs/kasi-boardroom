// Decides whether an incoming WhatsApp message needs a person to answer it.
// Thanks, "ok", "done", reactions, stickers and bare emoji do not. Anything with a question mark,
// images, voice notes, and longer messages do.
function isTrivial(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return true;
  if (s === '[reaction]' || s === '[sticker]') return true;
  if (/^\[/.test(s)) return false;                 // [image], [audio], [document] ... a person should look
  if (s.indexOf('?') > -1) return false;
  if (!/[a-z0-9]/.test(s)) return true;            // only emoji or punctuation
  if (s.length > 45) return false;
  const ok = new Set(('ok okay k thanks thank thx ty done noted cool great nice amen alright sharp cheers will do i ill i\'ll wait waiting you so much very lerato sir ma bro for your the a lot help time god bless it is understood got yes yebo ewe molo hi hello sure happy am').split(' '));
  const words = s.replace(/[^a-z0-9' ]/g, ' ').split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every(w => ok.has(w)) && /\b(ok|okay|k|thanks?|thank|thx|ty|done|noted|cool|great|nice|amen|alright|sharp|cheers|wait|do|understood|got|yes|yebo|sure|happy)\b/.test(s);
}
module.exports = { isTrivial };
