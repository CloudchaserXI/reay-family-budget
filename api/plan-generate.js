import { createSupabase, verifyUser } from './_enablebanking.js';
import { generatePlan } from './_plan.js';

// Generates (or regenerates) the draft plan for a budget month.
// POST { monthId }  Authorization: Bearer <supabase token>
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    const { monthId } = req.body || {};
    if (!monthId) return res.status(400).json({ error: 'monthId required' });

    const { data: existing } = await sb.from('month_plans').select('status').eq('month_id', monthId).maybeSingle();
    if (existing?.status === 'confirmed') {
      return res.status(409).json({ error: 'This month\'s plan is already confirmed. It cannot be regenerated.' });
    }

    const result = await generatePlan(sb, monthId);
    res.json(result);
  } catch (err) {
    console.error('Plan generate error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
