import { adjustActual, monthIdFor, syncIncomeBudget, settleFixedPeriods, earlyPayMonth, allRows } from './_enablebanking.js';

// Trips: a paying-off goal with trip dates. Day-to-day spending while away goes on the holiday line (budget_items
// .is_holiday) instead of Food, Outings and the rest, so a holiday month does not distort the usual lines. Regular
// payments carry on as normal: a payee filed on the same line in two or more of the months before the trip (the gym,
// the cleaner, an instalment plan). Money in, Fixed lines and Savings & debt are never moved.
export async function tripFiling(sb, items) {
  const { data: trips } = await sb.from('budget_goals').select('id, name, trip_from, trip_to, is_active').not('trip_from', 'is', null);
  const active = (trips || []).filter((t) => t.is_active !== false && t.trip_from && t.trip_to);
  const holiday = (items || []).find((i) => i.is_holiday && i.is_active !== false);
  if (!active.length || !holiday) return null;
  const { data: cats } = await sb.from('budget_categories').select('id, name');
  const kind = (it) => { const n = ((cats || []).find((c) => c.id === it.category_id)?.name || '').toLowerCase(); return n === 'income' ? 'income' : n.startsWith('fixed') ? 'fixed' : (n.includes('saving') || n.includes('debt')) ? 'commit' : 'variable'; };
  const dayToDay = new Set((items || []).filter((it) => kind(it) === 'variable' && !it.is_holiday).map((it) => it.id));
  const past = await allRows(() => sb.from('ob_transaction_mappings').select('item_id, month_id, ob_transactions(description, transaction_date)').eq('confirmed', true).eq('ignored', false).not('item_id', 'is', null).order('id'));
  const tripOf = (tx) => (parseFloat(tx.amount) < 0 ? active.find((t) => tx.transaction_date >= t.trip_from && tx.transaction_date <= t.trip_to) : null);
  const regular = (trip, description, itemId) => {
    const pattern = normaliseDescription(description);
    const from = new Date(Date.parse(trip.trip_from + 'T00:00:00Z') - 100 * 864e5).toISOString().slice(0, 10);
    const ms = new Set((past || []).filter((p) => p.item_id === itemId && p.ob_transactions && p.ob_transactions.transaction_date < trip.trip_from && p.ob_transactions.transaction_date >= from && normaliseDescription(p.ob_transactions.description) === pattern).map((p) => p.month_id));
    return ms.size >= 2;
  };
  return {
    holidayId: holiday.id,
    trips: active,
    // The line a transaction should go on, given where it would otherwise go.
    lineFor(tx, itemId) { const t = tripOf(tx); return t && dayToDay.has(itemId) && !regular(t, tx.description, itemId) ? holiday.id : itemId; },
  };
}

// Shared transaction categoriser. Applies the household's learned rules first
// (description -> budget line, or ignore), then asks Claude about whatever is
// left, stores one mapping per transaction, and rolls confirmed matches into
// month_actuals once. Used by ob-import (CSV) and ob-pull (API).

export const AUTO_CONFIRM = 0.9;
export const HISTORY_CONFIDENCE = 0.5; // older history: a fair match will do for a small line
export const HISTORY_SMALL = 10; // pounds: below this a line in an older month is never worth a review
const BATCH = 20;

// Bank descriptions vary by reference numbers and store codes
// ("AMAZON* BB6R95HY4", "Amazon Prime*BB8RX", "C REAY 14NOV26"). Split on
// punctuation, drop any token that contains a digit, upper-case, collapse.
// "Amazon Prime*BB8RX" → "AMAZON PRIME", "PAYPAL *SPOTIFY*P4" → "PAYPAL SPOTIFY".
export function normaliseDescription(desc) {
  return String(desc || '')
    .toUpperCase()
    .replace(/[^A-Z0-9&]+/g, ' ')
    .split(' ')
    .filter((t) => t && !/\d/.test(t))
    .join(' ')
    .trim();
}

// Records (or refreshes) a rule from a user decision. item_id null + action
// 'ignore' means "this is not spending: skip it next time".
// What a rule is filed under. Usually the payee. Two descriptions do not say what the money was for:
// - a cash machine (LNK ...): never a rule (null), one withdrawal says nothing about the next;
// - PayPal with no shop named: a set instalment or a one-off purchase. The exact amount tells them apart, so its rule is
//   for that amount only, and never for a multiple of £5, which a one-off could easily share.
export function ruleKey(description, amount) {
  const pattern = normaliseDescription(description);
  if (/^LNK /.test(pattern)) return null;
  if (pattern !== 'PAYPAL PAYMENT') return pattern;
  const pence = Math.round((parseFloat(amount) || 0) * 100);
  return pence < 0 && pence % 500 !== 0 ? `${pattern} £${(-pence / 100).toFixed(2)}` : null;
}

export async function learnRule(sb, { description, amount, itemId, action = 'map', source = 'confirm' }) {
  const pattern = ruleKey(description, amount);
  if (!pattern || pattern.length < 3) return;
  if (action === 'map' && !itemId) return;
  await sb.from('ob_descriptor_rules').upsert(
    { pattern, example: String(description).slice(0, 120), action, item_id: action === 'map' ? itemId : null, source, updated_at: new Date().toISOString() },
    { onConflict: 'pattern' }
  );
}

// transactions: [{ id, description, amount, currency, transaction_date, account_id }] (account_id says which lines are from a card)
// items: [{ id, name, category_id }] (active budget lines)   months: sorted asc by month_date
// options.maxBatches caps the Claude calls per invocation; unprocessed rows are
// reported in `remaining` so the caller can continue in a later request.
// Returns { mapped, autoConfirmed, byRule, ignored, remaining, errors[] }.
export async function categoriseTransactions(sb, { transactions, items, months, userId }, options = {}) {
  const out = { mapped: 0, autoConfirmed: 0, byRule: 0, ignored: 0, remaining: 0, errors: [] };
  if (!transactions?.length) return out;
  const validItemIds = new Set(items.map((i) => i.id));
  const itemName = (id) => items.find((i) => i.id === id)?.name || '?';
  const { data: incomeCat } = await sb.from('budget_categories').select('id').eq('name', 'Income').maybeSingle();
  const incomeItemIds = new Set(items.filter((i) => i.category_id && i.category_id === incomeCat?.id).map((i) => i.id));
  const { data: fixedCat } = await sb.from('budget_categories').select('id').ilike('name', 'fixed%').maybeSingle();
  const fixedItemIds = new Set(items.filter((i) => i.category_id && i.category_id === fixedCat?.id).map((i) => i.id));

  // Which feed accounts are cards, by the name the household gave the card on the Plan tab.
  const { data: debtRows } = await sb.from('budget_debts').select('name, ob_account_uid');
  const cardName = new Map((debtRows || []).filter((d) => d.ob_account_uid != null).map((d) => [String(d.ob_account_uid), d.name]));

  const { data: ruleRows } = await sb.from('ob_descriptor_rules').select('id, pattern, action, item_id, review_credits');
  const rules = new Map((ruleRows || []).map((r) => [r.pattern, r]));
  const trip = await tripFiling(sb, items);
  // Older bank history (budget_months.history_only) is there for the averages. Clear matches count by themselves as in any
  // month. Lines under HISTORY_SMALL never wait: a fair match counts, anything else is set aside. The rest is reviewed.
  const { data: histRows } = await sb.from('budget_months').select('id').eq('history_only', true);
  const historyIds = new Set((histRows || []).map((m) => m.id));
  const isHistory = (tx) => historyIds.has(monthIdFor(months, tx.transaction_date));
  const placeFor = (tx, itemId) => (trip && itemId ? trip.lineFor(tx, itemId) : itemId);

  const saveMapping = async (tx, { itemId, confidence, source, confirmed, ignored }) => {
    let monthId = monthIdFor(months, tx.transaction_date);
    if (!monthId) return false; // before the first budget month: leave unmapped
    // Pay that lands before its payday (Christmas) counts for the month it is meant for.
    if (itemId && incomeItemIds.has(itemId) && !ignored) monthId = (await earlyPayMonth(sb, { transactionId: tx.id, itemId, amount: tx.amount, date: tx.transaction_date })) || monthId;
    const { error } = await sb.from('ob_transaction_mappings').upsert(
      { transaction_id: tx.id, user_id: userId, item_id: itemId, month_id: monthId, confidence, source, confirmed, ignored },
      { onConflict: 'transaction_id' }
    );
    if (error) {
      out.errors.push(`Could not save mapping for transaction ${tx.id}: ${error.message}`);
      return false;
    }
    if (confirmed && !ignored && itemId) {
      // Callers only pass transactions that have no mapping yet, so each
      // confirmed amount is added exactly once.
      await adjustActual(sb, monthId, itemId, Math.abs(parseFloat(tx.amount) || 0));
      await syncIncomeBudget(sb, monthId, itemId);
      if (fixedItemIds.has(itemId)) await settleFixedPeriods(sb, itemId, monthId);
    }
    out.mapped++;
    return true;
  };

  // 1. Learned rules first.
  const forClaude = [];
  const hitRuleIds = [];
  for (const tx of transactions) {
    const rule = rules.get(ruleKey(tx.description, tx.amount));
    // Money in from a payee marked review_credits (e.g. Charlie: savings back or a Vinted sale) is suggested, never confirmed.
    if (rule && rule.review_credits && parseFloat(tx.amount) > 0 && rule.action !== 'ignore') {
      await saveMapping(tx, { itemId: validItemIds.has(rule.item_id) ? rule.item_id : null, confidence: 0.5, source: 'rule-review', confirmed: false, ignored: false });
      continue;
    }
    if (rule && (rule.action === 'ignore' || validItemIds.has(rule.item_id))) {
      const ignored = rule.action === 'ignore';
      const ok = await saveMapping(tx, { itemId: ignored ? null : placeFor(tx, rule.item_id), confidence: 1, source: 'rule', confirmed: !ignored, ignored });
      if (ok) {
        hitRuleIds.push(rule.id);
        if (ignored) out.ignored++;
        else {
          out.byRule++;
          out.autoConfirmed++;
        }
      }
    } else {
      forClaude.push(tx);
    }
  }
  if (hitRuleIds.length) {
    const counts = hitRuleIds.reduce((acc, id) => ((acc[id] = (acc[id] || 0) + 1), acc), {});
    for (const [id, n] of Object.entries(counts)) {
      const { data: r } = await sb.from('ob_descriptor_rules').select('hits').eq('id', id).maybeSingle();
      await sb.from('ob_descriptor_rules').update({ hits: (r?.hits || 0) + n }).eq('id', id);
    }
  }

  // 2. Claude for the rest, in batches, up to the cap.
  const knownPayees = (ruleRows || [])
    .filter((r) => r.action === 'map' && validItemIds.has(r.item_id))
    .slice(0, 80)
    .map((r) => `- "${r.pattern}" → ${itemName(r.item_id)}`)
    .join('\n');
  const maxBatches = options.maxBatches ?? Infinity;
  let processed = 0;
  for (let i = 0; i < forClaude.length && i / BATCH < maxBatches; i += BATCH) {
    const batch = forClaude.slice(i, i + BATCH);
    let decisions;
    let source = 'ai';
    try {
      decisions = await askClaude(batch, items, knownPayees, cardName, trip);
    } catch (err) {
      out.errors.push(`Categorisation unavailable for ${batch.length} transactions: ${err.message}`);
      decisions = batch.map((_, index) => ({ index, itemId: null, confidence: 0 }));
      source = 'pending';
    }
    const byIndex = new Map(decisions.map((d) => [d.index, d]));
    for (let index = 0; index < batch.length; index++) {
      const tx = batch[index];
      const d = byIndex.get(index) || { itemId: null, confidence: 0 };
      const itemId = placeFor(tx, validItemIds.has(d.itemId) ? d.itemId : null);
      const confidence = Math.max(0, Math.min(1, parseFloat(d.confidence) || 0));
      // Income is never auto-confirmed: a salary, a bonus and a transfer from a
      // family member look alike on a statement, and a wrong income figure
      // would also rewrite the month's income budget.
      const autoConfirmed = Boolean(itemId) && confidence >= AUTO_CONFIRM && !incomeItemIds.has(itemId);
      if (isHistory(tx)) {
        if (source === 'pending') continue; // Claude unavailable: left unmapped, tried again next time
        const small = Math.abs(parseFloat(tx.amount) || 0) < HISTORY_SMALL;
        const counts = autoConfirmed || (small && Boolean(itemId) && confidence >= HISTORY_CONFIDENCE && !incomeItemIds.has(itemId));
        const aside = small && !counts;
        const ok = await saveMapping(tx, { itemId, confidence, source: aside ? 'history-skip' : 'history', confirmed: counts, ignored: aside });
        if (ok && counts) out.autoConfirmed++;
        if (ok && aside) out.ignored++;
        if (ok && autoConfirmed && (!trip || itemId !== trip.holidayId)) await learnRule(sb, { description: tx.description, amount: tx.amount, itemId, action: 'map', source: 'ai' });
        continue;
      }
      const ok = await saveMapping(tx, { itemId, confidence, source, confirmed: autoConfirmed, ignored: false });
      if (ok && autoConfirmed) {
        out.autoConfirmed++;
        // A purchase on holiday teaches no rule: the same shop at home belongs on its usual line.
        if (!trip || itemId !== trip.holidayId) await learnRule(sb, { description: tx.description, amount: tx.amount, itemId, action: 'map', source: 'ai' });
      }
    }
    processed += batch.length;
  }
  out.remaining = forClaude.length - processed;
  return out;
}

async function askClaude(batch, items, knownPayees, cardName = new Map(), trip = null) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not configured');

  const itemList = items.map((item) => `- ${item.name} (ID: ${item.id})`).join('\n');
  const txList = batch
    .map(
      (tx, i) =>
        `${i}. ${tx.transaction_date}: ${tx.description} (${tx.currency || 'GBP'} ${Math.abs(tx.amount).toFixed(2)}, ${
          tx.amount < 0 ? 'debit' : 'credit'
        }${cardName.has(String(tx.account_id)) ? ', on credit card ' + cardName.get(String(tx.account_id)) : ''})`
    )
    .join('\n');

  const prompt = `Match each UK bank transaction from the Reay family's Lloyds current account and credit cards to the household budget line it belongs to.

Budget lines:
${itemList}
${knownPayees ? `\nPayees the family has already matched (treat similar descriptions the same way):\n${knownPayees}\n` : ''}
Transactions (index. date: description (amount, debit/credit)):
${txList}

Respond with only a JSON array, one entry per transaction in the same order:
[{ "index": 0, "itemId": <line ID or null>, "confidence": <0.0 to 1.0> }, ...]

Rules:
- itemId null when no line fits or you are unsure.
- "PAYPAL PAYMENT" with no shop named can be a set instalment or any one-off purchase, and a cash machine withdrawal (LNK ...) can be for anything: itemId null, confidence 0, whatever the payees above suggest.
- confidence ${AUTO_CONFIRM} or above only when the match is clear from the description (for example a direct debit named after the payee of a line, or a payee from the list above).
- Debits are spending; credits are income or transfers.
- A line marked "on credit card" was bought with that card: match it to the line for what was bought, exactly as if it had been paid from the current account. A credit on a credit card is a refund: match it to the line the purchase belongs to, with confidence below ${AUTO_CONFIRM}. Interest and fees charged by a card: itemId null unless a line is plainly for card interest.
- Income: Charlie is paid around the 25th (credits labelled SALARIES on or near the 25th are hers → "Charlie"); Jarryd is paid on the last working day of the month → "Jarryd". Small credits from family members, refunds and marketplace sales are "Other Income" at low confidence.
- Transfers between the family's own accounts (type TFR or FPO to or from REAY, C REAY, J REAY, JG REAY and the like) are not spending or income: itemId null, confidence 0.
- Payments to credit cards (HALIFAX CREDIT CARD, HALIFAX CLARITY, AMERICAN EXPRESS and similar) are "Credit Card Payments".
- Transfers to savings count against the Savings lines.${trip ? trip.trips.map((t) => `\n- The family is away (${t.name}) from ${t.trip_from} to ${t.trip_to}. Spending in those days, often abroad or in another currency, is holiday spending: match it to the line for what was bought as usual (food, eating out, travel, outings), with high confidence when the kind of purchase is clear; the app moves it to the holiday line.`).join('') : ''}`;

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
