import { eb, createSupabase } from './_enablebanking.js';

// Enable Banking redirects back here after consent at the bank:
//   /api/ob-callback?code=<code>&state=<random state from ob-auth-url>   (or ?error=... on failure)
export default async function handler(req, res) {
  try {
    const { code, state, error } = req.query;
    if (error) {
      console.error('Callback error from Enable Banking:', error);
      return res.redirect('/?ob=error');
    }
    if (!code || !state) return res.redirect('/?ob=error');

    const sb = await createSupabase();
    // The state was generated and stored when this user started the consent; anything else is rejected.
    const { data: pending } = await sb.from('ob_connections').select('user_id').eq('auth_state', String(state)).maybeSingle();
    if (!pending) {
      console.error('Callback with unknown state');
      return res.redirect('/?ob=error');
    }

    // Exchange the one-time code for a session listing the linked accounts (their details are only shown here).
    const session = await eb('/sessions', { method: 'POST', body: JSON.stringify({ code }) });
    if (!session.ok || !session.body?.session_id) throw new Error(`Session creation failed: ${session.status} ${JSON.stringify(session.body)}`);

    const accounts = (session.body.accounts || []).map((a) => (typeof a === 'string'
      ? { uid: a }
      : { uid: a.uid || a.identification_hash, name: a.name || a.details || null, product: a.product || null, cash_account_type: a.cash_account_type || null, currency: a.currency || null, identification_hash: a.identification_hash || null }))
      .filter((a) => a.uid);
    const validUntil = session.body.access?.valid_until || null;
    const linked = accounts.length > 0;

    const update = {
      session_id: session.body.session_id,
      account_ids: accounts.map((a) => a.uid),
      accounts,
      auth_state: null,
      status: linked ? 'connected' : 'pending',
      updated_at: new Date().toISOString(),
    };
    if (validUntil) update.consent_expiry = validUntil;
    const { error: updateError } = await sb.from('ob_connections').update(update).eq('user_id', pending.user_id);
    if (updateError) throw new Error(`DB error: ${updateError.message}`);

    console.log('Connected ' + JSON.stringify(accounts.map((a) => ({ name: a.name, type: a.cash_account_type, product: a.product }))));
    res.redirect(linked ? '/?ob=connected' : '/?ob=error');
  } catch (err) {
    console.error('Callback error:', err.message);
    res.redirect('/?ob=error');
  }
}
