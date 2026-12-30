-- 維護開關打開後的 D1 對帳候選數。唯讀，不排除過期持有紀錄。
-- 舊版可能沒有結清標記或持有紀錄，仍須搭配房間狀態及舊帳本核對。
SELECT 'liar-dice' AS game, COUNT(DISTINCT h.round_id) AS pending
FROM liar_dice_holds h
WHERE NOT EXISTS (
  SELECT 1 FROM liar_dice_closures c WHERE c.round_id = h.round_id
)
UNION ALL
SELECT 'chinese-chess', COUNT(DISTINCT e.match_id)
FROM chess_ledger e
WHERE e.action_type = 'entry'
  AND NOT EXISTS (
    SELECT 1 FROM chess_ledger s WHERE s.match_id = e.match_id AND s.action_type = 'settled'
  )
  AND NOT EXISTS (
    SELECT 1 FROM chess_ledger r WHERE r.match_id = e.match_id AND r.player_id = e.player_id
      AND r.action_type = 'refund' AND r.delta = -e.delta
  )
UNION ALL
SELECT 'texas-holdem', COUNT(*)
FROM poker_holdings
WHERE closed = 0 AND (amount > 0 OR in_hand = 1)
UNION ALL
SELECT 'werewolf', COUNT(DISTINCT e.match_id)
FROM werewolf_ledger e
WHERE e.action_type = 'entry'
  AND NOT EXISTS (
    SELECT 1 FROM werewolf_ledger s WHERE s.match_id = e.match_id AND s.action_type = 'settled'
  )
  AND NOT EXISTS (
    SELECT 1 FROM werewolf_ledger r WHERE r.match_id = e.match_id AND r.player_id = e.player_id
      AND r.action_type = 'refund' AND r.delta = -e.delta
  )
UNION ALL
SELECT 'avalon', COUNT(DISTINCT e.match_id)
FROM avalon_ledger e
WHERE e.action_type = 'entry'
  AND NOT EXISTS (
    SELECT 1 FROM avalon_ledger s WHERE s.match_id = e.match_id AND s.action_type = 'settled'
  )
  AND NOT EXISTS (
    SELECT 1 FROM avalon_ledger r WHERE r.match_id = e.match_id AND r.player_id = e.player_id
      AND r.action_type = 'refund' AND r.delta = -e.delta
  );
