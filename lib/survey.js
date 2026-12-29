// The applicant questions (draft approved by Lerato before it is switched on).
const OPENING = "Hi {name}, it's Lerato. Before 6 January I want to make sure the programme fits you. Please answer these 8 quick questions. There are no right or wrong answers.";
const CLOSING = 'Kasi Boardroom is a business opportunity selling APLGo products. Results depend on your effort and are not guaranteed. - Lerato Sennelo';
const QUESTIONS = [
  { id: 'phone', label: 'Phone', options: ['Smartphone with WhatsApp', 'Smartphone without data most days', 'Other'] },
  { id: 'data', label: 'Data', options: ['I have data every day', 'A few days a week', 'Rarely'] },
  { id: 'time', label: 'How much time can you give each day?', options: ['Under 1 hour', '1 to 2 hours', '3 hours or more'] },
  { id: 'work', label: 'Current situation', options: ['Employed full-time', 'Part-time or casual work', 'I run my own small business', 'Not working'] },
  { id: 'selling', label: 'Selling experience', options: ['None', 'Informal (friends and family)', 'I have sold in a business or shop'] },
  { id: 'reach', label: 'Who could you tell about this each week?', options: ['0 to 10 people', '10 to 50 people', '50 or more people'] },
  { id: 'cost', label: 'This is a business where you buy a starter package from APLGo, currently R2300. Could you afford this?', options: ['Yes, now', 'Within a month', 'Not sure', 'No'] },
  { id: 'need', label: 'What do you most need from me?', text: true }
];
function clean(answers) {
  const out = {};
  for (const q of QUESTIONS) {
    const v = answers && answers[q.id];
    if (q.text) { out[q.id] = String(v || '').trim().slice(0, 200); continue; }
    if (q.options.indexOf(v) < 0) return null;
    out[q.id] = v;
  }
  return out;
}
module.exports = { OPENING, CLOSING, QUESTIONS, clean };
