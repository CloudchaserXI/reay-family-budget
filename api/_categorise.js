// Shared transaction categoriser. Asks Claude to match bank transactions to
// budget lines, stores one mapping per transaction, and rolls auto-confirmed
// matches into month_actuals once. Used by ob-import (CSV) and ob-pull (API),
// and exposed over HTTP by ob-categorise.
import { adjustActual, monthIdFor, syncIncomeBudget } from './_enablebanking.js';

export const AUTO_CONFIRM = 0.9;
const BATCH = 20;

// transactions: [{ id, description, amount, currency, transaction_date }]
// items: [{ id, name }] (active budget lines)   months: sorted asc by month_date
// Returns { mapped, autoConfirmed, errors[] }. When Claude is unavailable the
// transactions still get a null mapping so they show up for manual review.
export async function categoriseTransactions(sb, { transactions, items, months, userId }) {
  const out = { mapped: 0, autoConfirmed: 0, errors: [] };
  if (!transactions?.length) return out;
  const validItemIds = new Set(items.map((i) => i.id));

  for (let i = 0; i < transactions.length; i += BATCH) {
    const batch = transactions.slice(i, i + BATCH);
    let decisions;
    let source = 'ai';
    try {
      decisions = await askClaude(batch, items);
    } catch (err) {
      out.errors.push(`Categorisation unavailable for ${batch.length} transactions: ${err.message}`);
      decisions = batch.map((_, index) => ({ index, itemId: null, confidence: 0 }));
      source = 'pending';
    }

    const byIndex = new Map(decisions.map((d) => [d.index, d]));
    for (let index = 0; index < batch.length; index++) {
      const tx = batch[index];
      const d = byIndex.get(index) || { itemId: null, confidence: 0 };
      const itemId = validItemIds.has(d.itemId) ? d.itemId : null;
      const confidence = Math.max(0, Math.min(1, parseFloat(d.confidence) || 0));
      const monthId = monthIdFor(months, tx.transaction_date);
      if (!monthId) continue; // before the first budget month: leave unmapped
      const autoConfirmed = Boolean(itemId) && confidence >= AUTO_CONFIRM;

      const { error } = await sb.from('ob_transaction_mappings').upsert(
        {
          transaction_id: tx.id,
          user_id: userId,
          item_id: itemId,
          month_id: monthId,
          confidence,
          source,
          confirmed: autoConfirmed,
          ignored: false,
        },
        { onConflict: 'transaction_id' }
      );
      if (error) {
        out.errors.push(`Could not save mapping for transaction ${tx.id}: ${error.message}`);
        continue;
      }
      // Callers only pass transactions that have no mapping yet, so this adds
      // each auto-confirmed amount exactly once.
      if (autoConfirmed) {
        await adjustActual(sb, monthId, itemId, Math.abs(parseFloat(tx.amount) || 0));
        await syncIncomeBudget(sb, monthId, itemId);
        out.autoConfirmed++;
      }
      out.mapped++;
    }
  }
  return out;
}

async function askClaude(batch, items) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not configured');

  const itemList = items.map((item) => `- ${item.name} (ID: ${item.id})`).join('\n');
  const txList = batch
    .map(
      (tx, i) =>
        `${i}. ${tx.transaction_date}: ${tx.description} (${tx.currency || 'GBP'} ${Math.abs(tx.amount).toFixed(2)}, ${
          tx.amount < 0 ? 'debit' : 'credit'
        })`
    )
    .join('\n');

  const prompt = `Match each UK bank transaction to the household budget line it belongs to.

Budget lines:
${itemList}

Transactions (index. date: description (amount, debit/credit)):
${txList}

Respond with only a JSON array, one entry per transaction in the same order:
[{ "index": 0, "itemId": <line ID or null>, "confidence": <0.0 to 1.0> }, ...]

Rules:
- itemId null when no line fits or you are unsure.
- confidence ${AUTO_CONFIRM} or above only when the match is clear from the description (for example a direct debit named after the payee of a line).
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
  if (!response.ok) throw new Error(`Anthropic API error ${response.status}: ${await response.text()}`);

  const data = await response.json();
  if (data.stop_reason === 'refusal') throw new Error(`Claude declined (${data.stop_details?.category || 'unknown'})`);
  const text = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
  const jsonText = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const parsed = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) throw new Error('Categoriser did not return an array');
  return parsed;
}
