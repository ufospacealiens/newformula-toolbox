// 聊天大廳通行證的舊網址：已經打開著的舊網頁還會來拿。新的在 /api/game/chat/…（lib/game-server.js）
import { handleGame } from '../../../lib/game-server.js';

export const onRequestPost = ({ request, env, params }) => handleGame(request, env, 'chat/' + params.kind);
