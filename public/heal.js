// 打開官網後自己核對檔案（2026-12-23 主意大師同意）。
// 剛發布的十幾秒，有機會拿到「新首頁配舊檔案」：整頁空白，瀏覽器還會把舊檔記一天。
// 檔名後面的 ?v= 就是內容代碼（scripts/stamp.mjs 算的），對不上就跳過記住的舊檔重抓，再自動重開一次。每一版只核對一次。
// 不用模組寫：其他檔案壞掉時，這支還是要能跑。
(() => {
  const KEY = 'nf-files', began = Date.now(), PAUSE = [0, 0, 3000, 6000, 12000, 20000]; // 第一次看手上的，之後都重抓；一直不對就越等越久
  const read = (s) => { try { return window[s].getItem(KEY); } catch { return null; } };
  const save = (s, v) => { try { window[s].setItem(KEY, v); return true; } catch { return false; } };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  let touched = false;
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { touched = true; }, { capture: true, once: true, passive: true });
  async function right(url, cache) {
    const res = await fetch(url, { cache });
    if (!res.ok) return false;
    const text = (await res.text()).replace(/\r?\n/g, '\r\n');
    const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    return [...sum.subarray(0, 4)].map((n) => n.toString(16).padStart(2, '0')).join('') === new URL(url).searchParams.get('v');
  }
  addEventListener('load', async () => {
    const files = [...new Set([...document.querySelectorAll('link[href*="?v="], script[src*="?v="]')].map((e) => e.href || e.src))]
      .filter((u) => u.startsWith(location.origin + '/') && /\.(js|css)\?v=[0-9a-f]{8}$/.test(u));
    const version = files.join(' ');
    if (window.nfUp && read('localStorage') === version) return;
    let bad = files, fixed = false;
    for (let i = 0; i < PAUSE.length && bad.length; i++) {
      await wait(PAUSE[i]);
      const ok = await Promise.all(bad.map((u) => right(u, i ? 'reload' : 'default').catch(() => false)));
      if (i && ok.includes(true)) fixed = true;
      bad = bad.filter((u, n) => !ok[n]);
    }
    if (bad.length) return; // 沒網路、或還沒傳到：下次打開再核對
    save('localStorage', version);
    // 開得起來、檔案也都對：什麼都不用做。開得起來但剛換掉舊檔：剛打開、還沒碰畫面才重開，不打斷人
    if (window.nfUp && (!fixed || touched || Date.now() - began > 4000)) return;
    if (read('sessionStorage') === version || !save('sessionStorage', version)) return; // 同一版最多重開一次，不會一直轉圈
    location.reload();
  });
})();
