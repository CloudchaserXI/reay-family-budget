import { createSupabase, adjustActual, monthIdFor } from './_enablebanking.js';

// Asks Claude to match a batch of bank transactions to budget lines, stores the
// result as mappings, and rolls high-confidence matches straight into
// month_actuals. Lower-confidence matches wait for review in the Banking tab.
// Called by ob-pull (server to server). POST { transactions, items, months, userId }
const AUTO_CONFIRM = 0.9;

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
    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured' });
    }

    // Accept either the sorted month list (preferred, one month per transaction
    // date) or the legacy single `month` object.
    const monthList = Array.isArray(months) && months.length ? months : month ? [month] : [];
    if (monthList.length === 0) return res.status(400).json({ error: 'No budget months provided' });

    const itemList = items.map((item) => `- ${item.name} (ID: ${item.id})`).join('\n');
    const txList = transactions
      .map(
        (tx, i) =>
          `${i}. ${tx.transaction_date}: ${tx.description} (${tx.currency || 'GBP'} ${Math.abs(tx.amount).toFixed(2)}, ${
            tx.amount < 0 ? 'debit' : 'credit'
          })`
      )
      .join('\n');

    const prompt = `Match each UK bank transaction to the budget line it belongs to.

Budget lines:
${itemList}

Transactions (index. date: description (amount, debit/credit)):
${txList}

Respond with only a JSON array, one entry per transaction in the same order:
[{ "index": 0, "itemId": <line ID or null>, "confidence": <0.0 to 1.0> }, ...]

Rules:
- itemId null when no line fits or you are unsure.
- confidence ${AUTO_CONFIRM} or above only when the match is clear from the description (e.g. a direct debit named after the payee).
- Debits are spending; credits are income (salary lines) or transfers.
- Transfers to savings count against the Savings lines.`;

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
      },
      body: JSON.stringify({
        model: 'claude-opus-5-5',
        max_tokens: 8000,
        output_config: { effort: 'low' },
        fallbacks: 'default',
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Anthropic API error: ${response.status} - ${error}`);
    }

    const data = await response.json();
    if (data.stop_reason === 'refusal') {
      throw new Error(`Categorisation refused: ${data.stop_details?.category || 'unknown'}`);
    }
    const text = (data.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    const jsonText = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const categorizations = JSON.parse(jsonText);
    if (!Array.isArray(categorizations)) throw new Error('Categoriser did not return an array');

    const sb = await createSupabase();
    const validItemIds = new Set(items.map((i) => i.id));

    const mappings = [];
    for (const cat of categorizations) {
      const tx = transactions[cat.index];
      if (!tx) continue;
      const itemId = validItemIds.has(cat.itemId) ? cat.itemId : null;
      const confidence = Math.max(0, Math.min(1, parseFloat(cat.confidence) || 0));
      const autoConfirmed = Boolean(itemId) && confidence >= AUTO_CONFIRM;
      const monthId = monthIdFor(monthList, tx.transaction_date);

      const { data: saved, error: insertError } = await sb
        .from('ob_transaction_mappings')
        .upsert(
          {
            transaction_id: tx.id,
            user_id: userId,
            item_id: itemId,
            month_id: monthId,
            confidence,
            source: 'ai',
            confirmed: autoConfirmed,
            ignored: false,
          },
          { onConflict: 'transaction_id' }
        )
        .select('id')
        .single();
      if (insertError) throw insertError;

      // Only brand-new auto-confirmed mappings add to actuals here; re-runs
      // over already-mapped transactions never reach this function.
      if (autoConfirmed) {
        await adjustActual(sb, monthId, itemId, Math.abs(parseFloat(tx.amount) || 0));
      }

      mappings.push({ mappingId: saved?.id, transactionId: tx.id, itemId, monthId, confidence, autoConfirmed });
    }

    res.json({
      success: true,
      mapped: mappings.length,
      autoConfirmed: mappings.filter((m) => m.autoConfirmed).length,
      mappings,
    });
  } catch (err) {
    console.error('Categorize error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
