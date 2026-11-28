import { createSupabase, verifyUser } from './_enablebanking.js';

// Reports whether the calling user has a live bank connection.
// GET (Authorization: Bearer <supabase access token>)
export default async function handler(req, res) {
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });

    const { data: connection, error: queryError } = await sb
      .from('ob_connections')
      .select('status, consent_expiry, last_pull_at, institution_id')
      .eq('user_id', userId)
      .maybeSingle();
    if (queryError) throw queryError;

    if (!connection) return res.json({ connected: false });

    const daysUntilExpiry = connection.consent_expiry
      ? Math.ceil((new Date(connection.consent_expiry) - new Date()) / (1000 * 60 * 60 * 24))
      : null;

    return res.json({
      connected: connection.status === 'connected',
      status: connection.status,
      institution: connection.institution_id,
      daysUntilExpiry,
      lastPullAt: connection.last_pull_at,
    });
  } catch (err) {
    console.error('Status error:', err.message);
    res.status(500).json({ error: err.message });
  }
}
