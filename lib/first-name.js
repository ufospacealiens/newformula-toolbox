// 第一次登入先問要叫什麼名字（2026-12-24 主意大師同意）：Google 的名字只會切前 6 個字，Christine 會變 Christ。
// 只有官網的登入頁會用到，所以不放進四款遊戲共用的 game-server.js；不算「第一次免費改名」那一次。
import { currentPlayer, nameTaken, validateRenameInput } from './game-server.js';

const WINDOW = 30 * 60e3; // 帳號剛開好的 30 分鐘內才能用，之後照一般改名
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function firstName(request, env, now = Date.now()) {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  // 只接受從自己網站送出的要求
  const origin = request.headers.get('Origin'), from = request.headers.get('Sec-Fetch-Site');
  if ((origin && origin !== new URL(request.url).origin) || (from && from !== 'same-origin' && from !== 'none')) return json({ error: 'origin' }, 403);
  const db = env.GAME_DB, p = db && await currentPlayer(request, env, now);
  if (!p) return json({ error: 'login' }, 401);
  const check = validateRenameInput((await request.json().catch(() => null))?.name);
  if (!check.ok) return json({ error: check.error }, 400);
  if (check.name === p.name) return json({ ok: true, name: p.name });
  if (await nameTaken(db, check.name, p.id)) return json({ error: 'taken' }, 409);
  const row = await db.prepare('UPDATE players SET name = ?1 WHERE id = ?2 AND created_at > ?3 AND name_changed_at IS NULL RETURNING name')
    .bind(check.name, p.id, now - WINDOW).first();
  if (!row) return json({ error: 'late' }, 409);
  // 剛好有人同一瞬間取一樣的：改回原本的，請他再取一個
  if (await nameTaken(db, check.name, p.id)) {
    await db.prepare('UPDATE players SET name = ?1 WHERE id = ?2').bind(p.name, p.id).run();
    return json({ error: 'taken' }, 409);
  }
  return json({ ok: true, name: check.name });
}
