// Google 登入完回到這裡：網址後面帶著身分證明（#id_token=…），交給伺服器確認後回到遊戲區
const p = new URLSearchParams(location.hash.slice(1));
try { history.replaceState(null, '', location.pathname); } catch { /* 把身分證明從網址拿掉 */ }
const msg = document.getElementById('msg'), back = document.getElementById('back');
const show = (text) => { msg.textContent = text; back.hidden = false; };

// 第一次登入：先問要叫什麼名字，直接按就用 Google 上的（2026-12-24 主意大師同意）
function askName(d, next) {
  const inp = document.getElementById('name-inp'), ok = document.getElementById('name-ok'), tip = document.getElementById('name-msg');
  document.getElementById('title').textContent = '你要叫什麼名字？';
  msg.hidden = true;
  inp.value = d.name;
  document.getElementById('name-box').hidden = false;
  const say = (text) => { tip.textContent = text; tip.className = 'err'; ok.disabled = false; };
  const submit = async () => {
    const name = inp.value.trim();
    if (!name) return say('請輸入名字');
    ok.disabled = true;
    if (name === d.name) return location.replace(next);
    let error = '';
    try {
      const r = await fetch('/api/game/first-name', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      if (r.ok) return location.replace(next);
      error = (await r.json().catch(() => ({}))).error;
    } catch { /* 連不上 */ }
    const why = { taken: '這個名字有人取過了', reserved: '這個名字不能用', invalid: '名字不能有特殊符號', empty: '請輸入名字' }[error];
    if (why) return say(why);
    // 不是名字的問題：不要把人卡在這一頁
    say('名字沒改成，請再按一次');
    back.href = next; back.textContent = '先用原本的名字進去'; back.hidden = false;
  };
  ok.onclick = submit;
  inp.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) submit(); };
}

async function run() {
  if (p.get('error')) return show(p.get('error') === 'access_denied' ? '你取消了登入。' : '登入沒有成功，請回到遊戲區再試一次。');
  if (!p.get('id_token')) return show('登入沒有成功，請回到遊戲區再試一次。');
  try {
    const r = await fetch('/api/game/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id_token: p.get('id_token'), state: p.get('state') }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return show(r.status === 400 ? '登入等太久了，請回到遊戲區再按一次登入。' : '登入沒有成功，請回到遊戲區再試一次。');
    const next = d.next || '/#games'; // 從遊戲來登入的，登完帶著登入回去
    if (!d.isNew) return location.replace(next);
    try { sessionStorage.setItem('nf-game-new', String(d.coins)); } catch { /* 無痕模式 */ } // 送了多少，回官網時的見面禮要寫這個數字
    askName(d, next);
  } catch {
    show('連不上網站，請檢查網路後再試一次。');
  }
}
run();
