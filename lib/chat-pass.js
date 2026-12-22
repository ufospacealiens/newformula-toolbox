// 聊天大廳的通行證：聊天服務（newformula-chat）在另一個網址，看不到官網的登入，所以由官網發一次性的通行證帶過去。
// 通行證和遊戲的共用同一張 tickets 表，但前面多加了用途，聊天的不能拿去登入遊戲，遊戲的也不能拿來進聊天。
const TTL = { chat: 60e3, 'chat-admin': 60e3, 'chat-peek': 7 * 86400e3 };
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function issueChatPass(db, kind, playerId, now = Date.now()) {
  if (!Object.hasOwn(TTL, kind)) throw new Error('kind');
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const hash = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${kind}:${token}`)));
  await db.batch([
    db.prepare('DELETE FROM tickets WHERE expires_at < ?1').bind(now),
    db.prepare('INSERT INTO tickets (token_hash, player_id, expires_at) VALUES (?1, ?2, ?3)').bind(hash, playerId, now + TTL[kind]),
  ]);
  return { t: token, until: now + TTL[kind] };
}

export const chatJson = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Cookie' },
});
// 只接受自己網站送出的要求
export function ownSite(request) {
  const origin = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  return (!origin || origin === new URL(request.url).origin) && (!site || site === 'same-origin' || site === 'none');
}
