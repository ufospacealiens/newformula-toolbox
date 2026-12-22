// 聊天大廳：登入的人才拿得到通行證。/api/chat/enter 進大廳用（一次性）；/api/chat/peek 看卡片上最新兩句用（7 天）
import { currentPlayer } from '../../../lib/game-server.js';
import { chatJson, issueChatPass, ownSite } from '../../../lib/chat-pass.js';

const KINDS = { enter: 'chat', peek: 'chat-peek' };
export async function onRequestPost({ request, env, params }) {
  const kind = Object.hasOwn(KINDS, params.kind) ? KINDS[params.kind] : '';
  if (!kind) return chatJson({ error: 'not-found' }, 404);
  if (!ownSite(request)) return chatJson({ error: 'origin' }, 403);
  if (!env.GAME_DB) return chatJson({ error: 'not-ready' }, 503);
  const now = Date.now(), me = await currentPlayer(request, env, now);
  if (!me) return chatJson({ error: 'login' }, 401);
  return chatJson(await issueChatPass(env.GAME_DB, kind, me.id, now));
}
