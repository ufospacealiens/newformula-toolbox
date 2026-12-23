// 大廳管理用的通行證（functions/api/private/chat.js）。發通行證的程式和遊戲共用，在 game-server.js
export { issueChatPass } from './game-server.js';

export const chatJson = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Cookie' },
});
// 只接受自己網站送出的要求
export function ownSite(request) {
  const origin = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  return (!origin || origin === new URL(request.url).origin) && (!site || site === 'same-origin' || site === 'none');
}
