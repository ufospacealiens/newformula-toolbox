// 私人音樂庫雲端通道（對接 pCloud）。程式在 lib/music-server.js
import { handleMusic } from '../../../lib/music-server.js';

export function onRequest({ request, env, params, waitUntil }) {
  return handleMusic(request, env, [].concat(params.path || []).join('/'), Date.now(), (job) => waitUntil(job));
}
