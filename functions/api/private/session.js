import { json, readAuth } from '../../../lib/private-auth.js';

export async function onRequestGet({ request, env }) {
  const { ok } = await readAuth(request, env);
  return json({ unlocked: ok }, ok ? 200 : 401, { 'Cache-Control': 'private, no-store', Vary: 'Cookie' });
}
