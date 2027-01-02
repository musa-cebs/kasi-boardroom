// Daily report for Lerato: what the assistant handled in the last 24 hours. Built from kb_ai_log.
const db = require('./db');

async function build() {
  const rows = await db.query(`SELECT l.phone, l.q, l.topic, l.hot, l.unknown, c.display_name AS name
    FROM kb_ai_log l LEFT JOIN kb_conversations c ON c.phone = l.phone
    WHERE l.created_at > now() - interval '24 hours' ORDER BY l.created_at ASC`);
  const who = r => (r.name ? r.name + ' ' : '') + '(0' + String(r.phone).slice(-9) + ')';
  const q = r => '"' + String(r.q || '').replace(/\s+/g, ' ').slice(0, 120) + '"';
  const seen = {}; const hot = rows.filter(r => r.hot && !seen[r.phone] && (seen[r.phone] = 1));
  const unknown = rows.filter(r => r.unknown);
  const topics = {}; rows.forEach(r => { topics[r.topic || 'other'] = (topics[r.topic || 'other'] || 0) + 1; });
  const people = new Set(rows.map(r => r.phone)).size;
  const lines = ['Daily report', rows.length + ' questions answered from ' + people + ' people.'];
  lines.push('', 'Hot leads (' + hot.length + '):');
  hot.slice(0, 15).forEach(r => lines.push('• ' + who(r) + ' ' + q(r)));
  if (!hot.length) lines.push('• none today');
  lines.push('', 'Could not answer (' + unknown.length + '):');
  unknown.slice(0, 15).forEach(r => lines.push('• ' + q(r)));
  if (!unknown.length) lines.push('• none today');
  const tp = Object.keys(topics).sort((a, b) => topics[b] - topics[a]).map(k => k + ' ' + topics[k]).join(' · ');
  if (tp) lines.push('', 'Topics: ' + tp);
  return { text: lines.join('\n'), hot: hot.length, unknown: unknown.length, total: rows.length, at: new Date().toISOString() };
}

async function run() {
  const d = await build();
  await db.query(`INSERT INTO kb_health (key, value, updated_at) VALUES ('ai-digest', $1, now()) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`, [JSON.stringify(d)]);
  let pushed = 0;
  try {
    pushed = await require('../api/app').notifyTeam('Daily report', d.hot + ' hot leads, ' + d.unknown + ' unanswered, ' + d.total + ' questions. Open the Live page to read it.');
  } catch (e) { console.error('digest push failed:', e && e.message); }
  return Object.assign({}, d, { pushed });
}
async function latest() {
  try { const r = await db.query(`SELECT value FROM kb_health WHERE key = 'ai-digest'`); return r[0] ? JSON.parse(r[0].value) : null; } catch (e) { return null; }
}
module.exports = { build, run, latest };
