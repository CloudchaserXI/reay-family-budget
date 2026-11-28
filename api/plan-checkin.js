import { createSupabase, verifyUser } from './_enablebanking.js';
import { generateCheckin } from './_plan.js';

// "How are we doing?": a short mid-month read on the month in progress. Not stored.
// POST { monthId }  Authorization: Bearer <supabase token>
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });
    const { monthId } = req.body || {};
    if (!monthId) return res.status(400).json({ error: 'monthId required' });
    res.json(await generateCheckin(sb, monthId));
  } catch (err) {
    console.error('Check-in error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
