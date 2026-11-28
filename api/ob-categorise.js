import { createSupabase } from './_enablebanking.js';
import { categoriseTransactions } from './_categorise.js';

// HTTP wrapper around the shared categoriser (server-to-server use).
// POST { transactions, items, months, userId }
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const { transactions, items, months, month, userId } = req.body || {};
    if (!Array.isArray(transactions) || transactions.length === 0) {
      return res.status(400).json({ error: 'No transactions provided' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'No budget items provided' });
    }
    if (!userId) return res.status(400).json({ error: 'userId required' });
    const monthList = Array.isArray(months) && months.length ? months : month ? [month] : [];
    if (monthList.length === 0) return res.status(400).json({ error: 'No budget months provided' });

    const sb = await createSupabase();
    const result = await categoriseTransactions(sb, { transactions, items, months: monthList, userId });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Categorize error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
