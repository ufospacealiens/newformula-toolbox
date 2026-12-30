-- 遊戲區帳號與金幣（Cloudflare D1 資料庫 newformula-game）
-- 第一次建立：npx wrangler d1 execute newformula-game --remote --file schema/game.sql
-- 可以重複執行，不會清掉資料。

-- 四款遊戲共用的維護開關。重跑 schema 不覆寫操作員切換的狀態。
CREATE TABLE IF NOT EXISTS game_controls (
  name TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
INSERT OR IGNORE INTO game_controls (name, enabled) VALUES ('pause_coin_rounds', 0);

-- 玩家：只存 Google 帳號的編號和名字，不存 email
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,                 -- 'g:' + Google 帳號編號
  name TEXT NOT NULL,
  coins INTEGER NOT NULL CHECK (coins >= 0),
  gift_pos INTEGER NOT NULL DEFAULT 0, -- 下一次領第幾天（0～6）
  gift_count INTEGER NOT NULL DEFAULT 0,
  gift_day TEXT,                       -- 最後一次領禮包的日期（台灣時間 YYYY-MM-DD）
  relief_day TEXT,                     -- 領過救濟金的日期（NULL 代表這輩子還沒領過；每個帳號一生限領一次）
  name_changed_at INTEGER,             -- 最後一次修改共用名稱的時間（毫秒）
  created_at INTEGER NOT NULL
);

-- 登入狀態：瀏覽器只拿到一串隨機碼，這裡只存它的雜湊
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_player ON sessions(player_id);

-- 金幣進出紀錄：查問題用
CREATE TABLE IF NOT EXISTS coin_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  reason TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coin_log_player ON coin_log(player_id, at);

-- 跨遊戲救濟金使用的桌上籌碼與底注。主帳本仍由各遊戲維護。
CREATE TABLE IF NOT EXISTS wallet_hold_leases (
  game TEXT NOT NULL,
  hold_id TEXT NOT NULL,
  touched_at INTEGER NOT NULL,
  PRIMARY KEY (game, hold_id)
);

CREATE TABLE IF NOT EXISTS poker_holdings (
  holding_id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  in_hand INTEGER NOT NULL DEFAULT 0,
  closed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS poker_holdings_player ON poker_holdings (player_id);

CREATE TABLE IF NOT EXISTS liar_dice_holds (
  round_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  PRIMARY KEY (round_id, player_id)
);
CREATE INDEX IF NOT EXISTS liar_dice_holds_player ON liar_dice_holds (player_id);
CREATE TABLE IF NOT EXISTS liar_dice_closures (
  round_id TEXT PRIMARY KEY,
  winner_id TEXT,
  loser_id TEXT
);

-- 已有桌採用同一個切換基準。重跑不會延長已存在的紀錄。
INSERT OR IGNORE INTO wallet_hold_leases
SELECT 'poker', holding_id, unixepoch() * 1000 FROM poker_holdings WHERE closed = 0;
INSERT OR IGNORE INTO wallet_hold_leases
SELECT 'dice', h.round_id, unixepoch() * 1000 FROM liar_dice_holds h
WHERE NOT EXISTS (SELECT 1 FROM liar_dice_closures c WHERE c.round_id = h.round_id);

CREATE TABLE IF NOT EXISTS chess_ledger (
  match_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  delta INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (match_id, player_id, action_type)
);
CREATE INDEX IF NOT EXISTS chess_ledger_player ON chess_ledger (player_id, action_type);
CREATE TABLE IF NOT EXISTS werewolf_ledger (
  match_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  delta INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (match_id, player_id, action_type)
);
CREATE INDEX IF NOT EXISTS werewolf_ledger_player ON werewolf_ledger (player_id, action_type);
CREATE TABLE IF NOT EXISTS avalon_ledger (
  match_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  delta INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (match_id, player_id, action_type)
);
CREATE INDEX IF NOT EXISTS avalon_ledger_player ON avalon_ledger (player_id, action_type);

-- 通行證：官網登入後點進遊戲，帶過去一次就作廢（1 分鐘內有效）
CREATE TABLE IF NOT EXISTS tickets (
  token_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- 玩家等級、每日積分與大頭貼公開代號（每人一列；avatar_slug 用來當照片網址，絕不曝光玩家編號）
CREATE TABLE IF NOT EXISTS player_levels (
  player_id TEXT PRIMARY KEY,
  points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  daily_day TEXT,
  daily_points INTEGER NOT NULL DEFAULT 0 CHECK (daily_points >= 0),
  avatar_slug TEXT UNIQUE NOT NULL,
  avatar_v INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- 玩家大頭貼圖檔（每人最多一列，上傳新的直接覆蓋舊的，不留歷史）
CREATE TABLE IF NOT EXISTS player_avatars (
  player_id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS player_avatars_slug ON player_avatars(slug);

-- 遊戲完成給分紀錄（主鍵 match_key + player_id 確保同一局同一玩家絕不重複給分）
CREATE TABLE IF NOT EXISTS xp_log (
  match_key TEXT NOT NULL,
  player_id TEXT NOT NULL,
  game TEXT NOT NULL,
  awarded INTEGER NOT NULL CHECK (awarded >= 0),
  day TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (match_key, player_id)
);
CREATE INDEX IF NOT EXISTS xp_log_player_at ON xp_log(player_id, at);

-- 玩家商店狀態：改名卡張數、首次免費改名是否已用、目前穿戴的名牌底色／登場動畫／稱號
CREATE TABLE IF NOT EXISTS player_shop (
  player_id TEXT PRIMARY KEY,
  rename_cards INTEGER NOT NULL DEFAULT 0 CHECK (rename_cards >= 0),
  free_rename_used INTEGER NOT NULL DEFAULT 0 CHECK (free_rename_used IN (0, 1)),
  eq_nameplate TEXT,
  eq_entrance TEXT,
  eq_title TEXT,
  updated_at INTEGER NOT NULL
);

-- 玩家永久擁有的商店商品（名牌底色、登場動畫、稱號；主鍵防止重複購買）
CREATE TABLE IF NOT EXISTS player_items (
  player_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  bought_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, item_id)
);
CREATE INDEX IF NOT EXISTS player_items_player ON player_items(player_id, bought_at);

-- 商店購買訂單紀錄（主鍵 player_id + order_id 確保網路斷線重送或連點兩次絕不重複扣款）
CREATE TABLE IF NOT EXISTS shop_orders (
  order_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  at INTEGER NOT NULL,
  PRIMARY KEY (player_id, order_id)
);
CREATE INDEX IF NOT EXISTS shop_orders_player_at ON shop_orders(player_id, at);

-- 遊戲內丟互動道具扣款紀錄（主鍵 tx_id 防重，與 players 扣款及 coin_log 在同一筆交易完成）
CREATE TABLE IF NOT EXISTS prop_ledger (
  tx_id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  game TEXT NOT NULL,
  prop_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS prop_ledger_player_at ON prop_ledger(player_id, at);
