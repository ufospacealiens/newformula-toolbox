// 遊戲區帳號（登入、金幣、每日禮包、救濟金）。程式在 lib/game-server.js；第一次登入取名在 lib/first-name.js
import { handleGame } from '../../../lib/game-server.js';
import { firstName } from '../../../lib/first-name.js';

export function onRequest({ request, env, params }) {
  const path = [].concat(params.path || []).join('/');
  return path === 'first-name' ? firstName(request, env) : handleGame(request, env, path);
}
