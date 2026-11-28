import { eb, createSupabase, verifyUser } from './_enablebanking.js';

// Removes the user's bank connection and revokes the Enable Banking session.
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
      .select('session_id')
      .eq('user_id', userId)
      .maybeSingle();

    // Best-effort revoke at Enable Banking; never block local disconnect on it.
    if (connection?.session_id) {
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
