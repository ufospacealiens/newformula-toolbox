// 遊戲在官網網址底下玩（轉接到各遊戲自己的伺服器）。程式在 lib/play.js
import { handlePlay } from '../../lib/play.js';

export const onRequest = ({ request, env }) => handlePlay(request, env);
