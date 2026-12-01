import { eb, createSupabase, verifyUser } from './_enablebanking.js';

// Removes the user's bank feed connection (and revokes the Enable Banking session when it was made that way).
// Nothing already imported is deleted.
// POST (Authorization: Bearer <supabase access token>)
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    const { data: connection } = await sb
      .from('ob_connections')
      .select('session_id, institution_id, accounts')
      .eq('user_id', userId)
      .maybeSingle();

    // Cards stop taking their balance from the feed (the last balance read stays, as a typed one would).
    const uids = (Array.isArray(connection?.accounts) ? connection.accounts : []).map((a) => a.uid).filter(Boolean);
    if (uids.length) await sb.from('budget_debts').update({ ob_account_uid: null }).in('ob_account_uid', uids);

    // Lunch Flow has nothing to revoke from here: the banks are disconnected on its own site.
    // Best-effort revoke at Enable Banking; never block local disconnect on it.
    if (connection?.session_id && connection.institution_id !== 'lunchflow') {
      try {
        await eb(`/sessions/${connection.session_id}`, { method: 'DELETE' });
      } catch (err) {
        console.warn('Enable Banking session revoke failed:', err.message);
      }
    }

    await sb.from('ob_connections').delete().eq('user_id', userId);

    res.json({ success: true });
  } catch (err) {
    console.error('Disconnect error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
