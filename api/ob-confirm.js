import { createSupabase, verifyUser } from './_enablebanking.js';
import { decide, splitLine } from './_decide.js';

// One bank line at a time, from the Banking review (the logic is in _decide.js, shared with the pull and the import).
// POST { mappingId, itemId?, oneoffId?, goalId?, month?, confirmed?, ignored?, learn? }  confirms, re-assigns or skips a
// line. month: 'own' or 'next', which budget month a pay credit counts for (left out, early pay is spotted by itself).
// POST { action: 'split', mappingId, parts: [pounds, …] }  splits a line into parts that each wait in review.
// Authorization: Bearer <supabase access token>
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const sb = await createSupabase();
    const body = req.body || {};
    const mappingId = body.mappingId ?? body.mapping_id;
    if (!mappingId) return res.status(400).json({ error: 'mappingId required' });

    // Token check and the mapping (with its transaction) in parallel.
    const [userId, { data: mapping }] = await Promise.all([
      verifyUser(sb, req),
      sb.from('ob_transaction_mappings').select('*, ob_transactions(id, transaction_date, amount, description, split_total, split_of)').eq('id', mappingId).maybeSingle(),
    ]);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });
    if (!mapping || mapping.user_id !== userId) return res.status(404).json({ error: 'Mapping not found' });

    if (body.action === 'split') {
      const ids = await splitLine(sb, userId, mappingId, body.parts);
      return res.json({ success: true, mappingIds: ids });
    }

    await decide(sb, mapping, body);
    res.json({ success: true });
  } catch (err) {
    console.error('Confirm error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
}
