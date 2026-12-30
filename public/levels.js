// 等級表：官網和四款遊戲用同一份數字
export const LEVELS = [
  { at: 0, name: '路過看看' }, { at: 60, name: '菜雞起飛' }, { at: 200, name: '手感來了' }, { at: 600, name: '桌上常客' }, { at: 1400, name: '有兩把刷子' },
  { at: 2800, name: '老司機' }, { at: 5000, name: '深藏不露' }, { at: 8000, name: '這不是人吧' }, { at: 12000, name: '神一般存在' }, { at: 18000, name: '遊戲區傳說' },
];
export const DAILY_CAP = 150;
export const POINTS = { 'liar-dice': 2, 'texas-holdem': 2, 'chinese-chess': 12, werewolf: 25, avalon: 25 };
// 回傳 { lv, name, at, next }；next 是下一級要的分數，滿級是 null
export function levelOf(points) {
  let i = 0;
  while (i + 1 < LEVELS.length && points >= LEVELS[i + 1].at) i++;
  return { lv: i + 1, name: LEVELS[i].name, at: LEVELS[i].at, next: LEVELS[i + 1]?.at ?? null };
}
