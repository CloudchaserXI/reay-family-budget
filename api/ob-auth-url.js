import crypto from 'crypto';
import { appUrl, eb, createSupabase, verifyUser } from './_enablebanking.js';

// Starts an Enable Banking authorization (bank-consent flow) and returns its URL.
// GET /api/ob-auth-url?institution=<aspsp name>[&country=GB]
// Authorization: Bearer <supabase token> (the signed-in user is the one connecting).
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const sb = await createSupabase();
    const userId = await verifyUser(sb, req);
    if (!userId) return res.status(401).json({ error: 'Missing or invalid authorization token' });
    const { institution } = req.query;
    const country = (req.query.country || 'GB').toUpperCase();
    if (!institution) return res.status(400).json({ error: 'institution (bank) required' });

    const redirect = `${appUrl()}/api/ob-callback`;
    // Ask for ~90 days of access (UK maximum); the granted window is read back in the callback.
    const validUntil = new Date(Date.now() + 89 * 24 * 60 * 60 * 1000).toISOString();
    // A random state the callback looks the connection up by; the user id never travels in the URL.
    const state = crypto.randomBytes(24).toString('hex');

    const auth = await eb('/auth', {
      method: 'POST',
      body: JSON.stringify({ access: { valid_until: validUntil }, aspsp: { name: institution, country }, state, redirect_url: redirect, psu_type: 'personal' }),
    });
    if (!auth.ok || !auth.body?.url) throw new Error(`Auth start failed: ${auth.status} ${JSON.stringify(auth.body)}`);

    const { error: upsertError } = await sb.from('ob_connections').upsert(
      { user_id: userId, institution_id: institution, authorization_id: auth.body.authorization_id || null, auth_state: state, status: 'pending', consent_expiry: validUntil, updated_at: new Date().toISOString() },
      { onConflict: 'user_id' }
    );
    if (upsertError) throw new Error(`DB error: ${upsertError.message}`);
    res.json({ url: auth.body.url });
  } catch (err) {
    console.error('Auth URL generation error:', err);
    res.status(500).json({ error: err.message });
  }
}
