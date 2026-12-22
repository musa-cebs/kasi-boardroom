// Shares every unassigned WhatsApp chat (everyone who has messaged the bot) among the agents who are clocked in and active.
// Fewest open chats first, so the load stays even. The owner (Lerato) never receives leads.
const db = require('./db');

async function autoAssign() {
  const agents = await db.query(
    `SELECT a.id,
            (SELECT COUNT(*) FROM kb_conversations c WHERE c.assigned_agent_id = a.id) AS open
     FROM kb_agents a
     WHERE a.online AND a.receives_leads AND a.last_active_at > now() - interval '30 minutes'`
  );
  if (!agents.length) return 0;
  const load = {};
  agents.forEach(a => { load[a.id] = Number(a.open); });
  const waiting = await db.query(
    `SELECT phone FROM kb_conversations WHERE assigned_agent_id IS NULL ORDER BY last_inbound_at ASC NULLS LAST LIMIT 200`
  );
  for (const c of waiting) {
    const id = Object.keys(load).sort((x, y) => load[x] - load[y])[0];
    await db.query(`UPDATE kb_conversations SET assigned_agent_id = $2, assigned_at = now() WHERE phone = $1 AND assigned_agent_id IS NULL`, [c.phone, id]);
    load[id]++;
  }
  return waiting.length;
}
module.exports = { autoAssign };
