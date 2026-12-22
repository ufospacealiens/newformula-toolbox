// 遊戲區共用商店商品目錄與互動道具表（官網與四款遊戲共用同一份正本，價格與名稱不可自行更改）

export const RENAME_CARD_ID = 'rename_card';
export const EQUIP_CATEGORIES = ['nameplate', 'entrance', 'title'];

export const SHOP_TABS = [
  { id: 'nameplate', label: '名牌底色' },
  { id: 'entrance', label: '登場動畫' },
  { id: 'title', label: '稱號' }, // 改名改在帳號視窗直接付金幣，不佔一格（2026-12-22 主意大師）
];

export const COLLECTION_TABS = [
  { id: 'nameplate', label: '名牌底色', emptyText: '還沒有買過名牌底色' },
  { id: 'entrance', label: '登場動畫', emptyText: '還沒有買過登場動畫' },
  { id: 'title', label: '稱號', emptyText: '還沒有買過稱號' },
];

export const SHOP_ITEMS = [
  // 3-3 名牌底色（6 款）
  { id: 'np_gold', category: 'nameplate', name: '純金名牌', price: 3000, dynamic: false, desc: '金色金屬質感' },
  { id: 'np_neon', category: 'nameplate', name: '霓虹名牌', price: 3000, dynamic: false, desc: '紫粉漸層霓虹光暈' },
  { id: 'np_sakura', category: 'nameplate', name: '櫻花名牌', price: 3000, dynamic: false, desc: '淡粉底配角落櫻花' },
  { id: 'np_starry', category: 'nameplate', name: '星空名牌', price: 3000, dynamic: false, desc: '深藍紫夜空星點' },
  { id: 'np_flame', category: 'nameplate', name: '火焰名牌', price: 6000, dynamic: true, desc: '動態・下緣火焰跳動' },
  { id: 'np_casino', category: 'nameplate', name: '賭桌名牌', price: 6000, dynamic: true, desc: '動態・綠絨金邊滑牌' },

  // 3-4 登場動畫（6 個）
  { id: 'ent_carpet', category: 'entrance', name: '巨星紅毯', price: 5000, sfx: 'ent-carpet', desc: '紅毯鋪開與雙聚光燈' },
  { id: 'ent_firework', category: 'entrance', name: '煙火登場', price: 6000, sfx: 'ent-firework', desc: '座位上方綻放彩色煙火' },
  { id: 'ent_coinrain', category: 'entrance', name: '金幣雨', price: 7000, sfx: 'ent-coinrain', desc: '金幣落下在名牌上彈跳' },
  { id: 'ent_cardspin', category: 'entrance', name: '撲克牌旋風', price: 7000, sfx: 'ent-cardspin', desc: '撲克牌繞頭貼旋轉散開' },
  { id: 'ent_thunder', category: 'entrance', name: '雷電降臨', price: 8000, sfx: 'ent-thunder', desc: '雙道藍白閃電劈落閃光' },
  { id: 'ent_wealthgod', category: 'entrance', name: '財神駕到', price: 10000, sfx: 'ent-wealthgod', desc: '元寶紅燈籠與大元寶閃耀' },

  // 3-2 稱號（6 個，統一 3,000）
  { id: 'title_win_again', category: 'title', name: '不好意思又贏了', price: 3000 },
  { id: 'title_too_strong', category: 'title', name: '實力不允許低調', price: 3000 },
  { id: 'title_serious_lose', category: 'title', name: '認真就輸了', price: 3000 },
  { id: 'title_destined', category: 'title', name: '輸贏早已注定', price: 3000 },
  { id: 'title_all_losers', category: 'title', name: '在座都是輸家', price: 3000 },
  { id: 'title_never_afraid', category: 'title', name: '有輸過沒怕過', price: 3000 },

  // 3-1 改名卡
  { id: 'rename_card', category: 'rename', name: '改名卡', price: 5000, stackable: true, desc: '買了可以改名一次，改完就用掉' },
];

// 新品：之後上架的商品加 added: 'YYYY-MM-DD'（台灣日期），上架後 30 天標 NEW、排在最前面；
// 開張時的商品不寫 added，照上面的順序排（2026-12-21 主意大師：「新東西…標註 New 並放在前面，舊的往後放」）
export const NEW_ITEM_DAYS = 30;
export const SHOP_PAGE_SIZE = 6;

export function isNewShopItem(item, now = Date.now()) {
  const added = Date.parse(String(item?.added || '') + 'T00:00:00+08:00');
  return Number.isFinite(added) && now >= added && now - added < NEW_ITEM_DAYS * 86400000;
}

// 新品在前（越新越前面），其他維持原本順序
export function sortShopItems(items, now = Date.now()) {
  const fresh = items.filter((it) => isNewShopItem(it, now))
    .sort((a, b) => String(b.added).localeCompare(String(a.added)));
  return [...fresh, ...items.filter((it) => !isNewShopItem(it, now))];
}

export const SHOP_ITEM_BY_ID = Object.freeze(
  Object.fromEntries(SHOP_ITEMS.map((item) => [item.id, Object.freeze(item)])),
);

// 3-5 互動道具（在遊戲裡直接丟，不放商店賣）
export const PROPS = [
  { id: 'tomato', name: '番茄', price: 20, img: '/shop-img/prop-tomato.webp', sfx: 'prop-tomato' },
  { id: 'egg', name: '雞蛋', price: 20, img: '/shop-img/prop-egg.webp', sfx: 'prop-egg' },
  { id: 'slipper', name: '藍白拖', price: 50, img: '/shop-img/prop-slipper.webp', sfx: 'prop-slipper' },
  { id: 'beer', name: '請喝啤酒', price: 50, img: '/shop-img/prop-beer.webp', sfx: 'prop-beer' },
  { id: 'cake', name: '蛋糕砸臉', price: 80, img: '/shop-img/prop-cake.webp', sfx: 'prop-cake' },
  { id: 'bomb', name: '炸彈', price: 100, img: '/shop-img/prop-bomb.webp', sfx: 'prop-bomb' },
];

export const PROP_BY_ID = Object.freeze(
  Object.fromEntries(PROPS.map((prop) => [prop.id, Object.freeze(prop)])),
);

export const PROP_COOLDOWN_MS = 1000;
export const PROP_ROUND_LIMIT = 5;

export function validEquippedId(category, itemId) {
  const id = String(itemId || '').trim();
  if (!id) return '';
  const item = SHOP_ITEM_BY_ID[id];
  return item && item.category === category ? id : '';
}

export function titleTextOf(titleId) {
  const id = validEquippedId('title', titleId);
  return id ? SHOP_ITEM_BY_ID[id].name : '';
}
