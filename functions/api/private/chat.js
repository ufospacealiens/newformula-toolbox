// 聊天大廳管理、用量：要先用私人區密碼解鎖才拿得到通行證
import { readAuth } from '../../../lib/private-auth.js';
import { currentPlayer } from '../../../lib/game-server.js';
import { chatJson, issueChatPass, ownSite } from '../../../lib/chat-pass.js';

export async function onRequestPost({ request, env }) {
  if (!ownSite(request)) return chatJson({ error: 'origin' }, 403);
  if (!(await readAuth(request, env)).ok) return chatJson({ error: 'unauthorized' }, 401);
  if (!env.GAME_DB) return chatJson({ error: 'not-ready' }, 503);
  // 順便寫明這個瀏覽器登入的是哪個帳號：設定「管理員」標籤時只能設成自己
  const now = Date.now(), me = await currentPlayer(request, env, now).catch(() => null);
  return chatJson(await issueChatPass(env.GAME_DB, 'chat-admin', me?.id || 'admin', now));
}
