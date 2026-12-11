-- 遊戲區「等級＋大頭貼」新增資料表（Cloudflare D1 資料庫 newformula-game）
-- 只新增表與索引，絕不改動或重建原本的 players / sessions / coin_log / tickets 表。
-- 可以重複執行，不會清掉任何既有資料。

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
