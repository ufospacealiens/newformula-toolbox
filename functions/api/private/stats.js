import { json, readAuth } from '../../../lib/private-auth.js';
import { makeStatsLoader } from '../../../lib/private-stats.js';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export function makeStatsHandler(load = makeStatsLoader()) {
  return async ({ request, env }) => {
    if (!(await readAuth(request, env)).ok) return json({ error: 'unauthorized' }, 401, headers);
    const host = new URL(request.url).hostname;
    const preview = host.endsWith('.newformula.pages.dev');
    return json(await load(env, preview), 200, headers);
  };
}

export const onRequestGet = makeStatsHandler();
