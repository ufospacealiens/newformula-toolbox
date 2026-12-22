// 聊天大廳管理、用量：要先用私人區密碼解鎖才拿得到通行證
import { readAuth } from '../../../lib/private-auth.js';
import { chatJson, issueChatPass, ownSite } from '../../../lib/chat-pass.js';

export async function onRequestPost({ request, env }) {
  if (!ownSite(request)) return chatJson({ error: 'origin' }, 403);
  if (!(await readAuth(request, env)).ok) return chatJson({ error: 'unauthorized' }, 401);
  if (!env.GAME_DB) return chatJson({ error: 'not-ready' }, 503);
  return chatJson(await issueChatPass(env.GAME_DB, 'chat-admin', 'admin'));
}
