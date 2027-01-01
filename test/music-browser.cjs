const assert = require("node:assert/strict");
const { chromium, devices } = require("playwright-core");
const { createServer } = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const site = path.join(__dirname,"..","public");
const originalCsp = fs.readFileSync(path.join(site,"_headers"),"utf8")
  .split(/\r?\n/).find(line => line.trimStart().toLowerCase().startsWith("content-security-policy:")).split(": ").slice(1).join(": ");
const contentTypes = { ".html":"text/html; charset=utf-8", ".js":"application/javascript", ".css":"text/css", ".svg":"image/svg+xml", ".txt":"text/plain; charset=utf-8", ".json":"application/json", ".woff2":"font/woff2" };
const server = createServer((req,res)=>{
  const name = new URL(req.url,"http://localhost").pathname.slice(1) || "index.html";
  const type = contentTypes[path.extname(name)];
  const file = path.resolve(site,name);
  if (!type || !file.startsWith(site+path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200,{"Content-Type":type,"Content-Security-Policy":originalCsp});
  fs.createReadStream(file).pipe(res);
});

function wav(duration) {
  const rate = 16000;
  const length = Math.round(duration * rate);
  const bytes = Buffer.alloc(44 + length * 2);
  bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8,4); bytes.write("WAVEfmt ",8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(1,22); bytes.writeUInt32LE(rate,24);
  bytes.writeUInt32LE(rate*2,28); bytes.writeUInt16LE(2,32); bytes.writeUInt16LE(16,34); bytes.write("data",36);
  bytes.writeUInt32LE(length*2,40);
  for(let i=0;i<length;i++) bytes.writeInt16LE(Math.round(4000*Math.sin(2*Math.PI*330*i/rate)),44+2*i);
  return bytes;
}

const tracks = [
  ["a","焦點甲 龘麤驫","A 第一輯"], ["b","焦點乙","A 第一輯"], ["c","另外一首","B 另外一輯"],
  ["d","第四首","B 另外一輯"],["e","第五首","B 另外一輯"], ["f","第六首","B 另外一輯"]
].map(([id,title,folder],i)=>({id,name:title+".wav",title,artist:"測試歌手 "+(i%3),album:folder,folder,trackNo:i+1,size:384044,duration:12,ext:"WAV",streamUrl:"/api/music/stream/"+id,addedAt:Date.now()}));

// 假的 YouTube 嵌入框：照官方嵌入框的訊息格式回話。影片長 12 秒（long 開頭 40 秒）；bad 開頭的不給嵌入，tap 開頭的要點一下影片才播
const fakeYoutube = `<!doctype html><body style="background:#224"><script>
let id=location.pathname.split("/").pop(), state=-1, t=Number(new URLSearchParams(location.search).get("start")||0), hello=false;
window.calls=[];
const len=()=>id.startsWith("long")?40:12;
const tell=(event,info)=>parent.postMessage(JSON.stringify({event,info,id:"nf-mv",channel:"widget"}),"*");
const info=(extra)=>tell("infoDelivery",{currentTime:t,duration:len(),playerState:state,videoData:{video_id:id},...extra});
const go=()=>{ if(id.startsWith("bad")) { tell("onError",150); return; } if(id.startsWith("tap")&&!window.clicks) return; state=3; info(); setTimeout(()=>{state=1;tell("onStateChange",1);info();},120); };
addEventListener("message",e=>{ const m=JSON.parse(e.data);
  if(m.event==="listening"){ if(!hello){hello=true; tell("initialDelivery",{playerState:-1,videoData:{video_id:id}}); setTimeout(go,60);} return; }
  window.calls.push([m.func,m.args]);
  if(m.func==="pauseVideo"){state=2;tell("onStateChange",2);} if(m.func==="playVideo"&&(window.clicks||!id.startsWith("tap"))){state=1;tell("onStateChange",1);}
  if(m.func==="seekTo"){t=m.args[0];info();}
  if(m.func==="loadVideoById"){ id=m.args[0]; t=m.args[1]||0; state=-1; go(); } });
window.finish=()=>{t=12;state=0;tell("onStateChange",0);};
addEventListener('click',()=>{window.clicks=(window.clicks||0)+1; if(id.startsWith("tap")&&state<0) go();});
setInterval(()=>{ if(state===1&&!window.stuck){t=Math.min(len(),t+.1);info();} },100);
<\/script>`;

async function fixture(browser, { options = {}, songs = tracks, start = [], overrides = {}, prefs, expiredStatus = false, mv = {}, mvAlt = {}, mvOffline = false } = {}) {
  const ctx=await browser.newContext(options);
  const media=[];
  const embeds=[];
  const mvSaved=[];
  const fonts=[];
  const errors=[];
  const libraryReplies=[...start];
  await ctx.route("https://fonts.googleapis.com/**", route => {
    const text = new URL(route.request().url()).searchParams.get("text");
    if(text) fonts.push(text);
    return route.fulfill({status:200,contentType:"text/css",body:""});
  });
  await ctx.route("http://127.0.0.1:*/api/**",async route=>{
    const u=new URL(route.request().url());
    const urlPath=u.pathname;
    const privateTool = { id:"private-fixture", name:"虪虨龖私人測試工具", type:"下載" };
    const ok = { status:200, json:{tools:[privateTool],unlocked:true,music:true} };
    if(urlPath==="/api/private/login"||urlPath==="/api/private/list") return route.fulfill(ok);
    if(urlPath==="/api/private/logout") return route.fulfill({status:200,json:{}});
    if (urlPath === "/api/music/status") return route.fulfill({status:expiredStatus ? 401 : 200, json:{}});
    if(urlPath==="/api/music/library"){
      const reply=libraryReplies.shift();
      if(reply==="abort") return route.abort("internetdisconnected");
      if(reply==="502") return route.fulfill({status:502,body:"Bad Gateway"});
      if(reply==="401") return route.fulfill({status:401,json:{error:"locked"}});
      return route.fulfill({status:200,json:{configured:true,region:"au",provider:"pcloud",tracks:Array.isArray(reply) ? reply : songs}});
    }
    if(urlPath.startsWith("/api/music/stream/")){
      const id=urlPath.split("/").at(-1);
      const cfg=overrides[id]||{};
      const attempt = media.filter(req => req.id === id && req.kind === "media").length + 1;
      if (cfg.failMediaUntil && route.request().resourceType() === "media" && attempt <= cfg.failMediaUntil) {
        media.push({id,kind:"media",range:"",status:502});
        return route.fulfill({status:502,body:"fixture upstream rejected"});
      }
      if (cfg.delay) await new Promise(resolve => setTimeout(resolve, cfg.delay));
      const headers=route.request().headers();
      media.push({id,kind:route.request().resourceType(),range:headers.range||"",status:cfg.status||200});
      if(cfg.status) return route.fulfill({status:cfg.status,body:"fixture stream unavailable"});
      const content=wav(cfg.duration||12);
      const range=/bytes=(\d+)-(\d*)/.exec(headers.range||"");
      if(range){
        const start=Number(range[1]),end=Math.min(range[2]?Number(range[2]):content.length-1,content.length-1);
        if(start>=content.length) return route.fulfill({status:416,headers:{"Content-Range":"bytes */"+content.length}});
        return route.fulfill({status:206,contentType:"audio/wav",headers:{"Accept-Ranges":"bytes","Content-Range":`bytes ${start}-${end}/${content.length}`},body:content.subarray(start,end+1)});
      }
      return route.fulfill({status:200,contentType:"audio/wav",headers:{"Accept-Ranges":"bytes"},body:content});
    }
    if(urlPath==="/api/music/mv"&&route.request().method()==="POST"){ mvSaved.push(route.request().postDataJSON()); return route.fulfill({status:200,json:{ok:true}}); }
    if(urlPath==="/api/music/mv") return route.fulfill({status:200,json:mv});
    if(urlPath.startsWith("/api/music/mv/alt-")) return route.fulfill({status:200,json:mvAlt});
    return route.fulfill({status:200,json:{}});
  });
  await ctx.route("https://www.youtube.com/**", route => {
    if(mvOffline) return route.abort("internetdisconnected");
    embeds.push(new URL(route.request().url()));
    return route.fulfill({status:200,contentType:"text/html",body:fakeYoutube});
  });
  const p=await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(()=>{
    window.fixtureDecks=[];
    window.Audio=new Proxy(window.Audio,{
      construct(target,args,newTarget) {
        const audio=Reflect.construct(target,args,newTarget);
        window.fixtureDecks.push(audio);
        return audio;
      },
    });
  });
  if(prefs) await p.addInitScript(prefs=>{if(!localStorage.getItem("nf-music-prefs-v1"))localStorage.setItem("nf-music-prefs-v1",JSON.stringify(prefs));},prefs);
  const origin="http://127.0.0.1:"+server.address().port;
  await p.goto(origin);
  await p.locator("#rack .slot").first().waitFor();
  await p.locator("#lock").click();
  await p.locator("#unlock-pw").fill("local-fixture");
  await p.locator("#unlock-ok").click();
  await p.locator("#tab-music").click();
  await p.waitForFunction(() => {
    const status = document.querySelector(".mz-st-label")?.textContent;
    return status && !status.includes("同步雲端歌單中");
  });
  return {p,ctx,origin,media,fonts,errors,embeds,mvSaved};
}

const row = (page, id) => page.locator(`.mz-row[data-track-id="${id}"]`);
const phone = { viewport:{ width:390, height:844 }, isMobile:true, hasTouch:true };
const dockPlay = page => page.locator(".mz-dock .mz-play-btn");

async function waitForPlaying(page, id) {
  await page.waitForFunction(id => document.querySelector(".mz-row.playing")?.dataset.trackId === id
    && navigator.mediaSession.playbackState === "playing", id);
}

async function pause(page) {
  await dockPlay(page).click();
  await page.waitForFunction(() => navigator.mediaSession.playbackState === "paused");
}

async function lock(page) {
  await page.locator("#lock").click();
  await page.locator("#unlock-ok").click();
  await page.locator("#music-zone").waitFor({ state:"hidden" });
}

const mvFrame = async page => (await page.locator(".mz-mv iframe").elementHandle()).contentFrame();
const mvChip = page => page.locator(".mz-dock .mz-mv-chip");
const mvState = (page, state) => page.waitForFunction(state => document.querySelector("#music-zone").dataset.mv === state, state);
const box = locator => locator.evaluate(el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); });
const audioPaused = page => page.evaluate(() => window.fixtureDecks.every(d => d.paused));
const mvSongs = Object.fromEntries(tracks.map(t => [`${t.title}|${t.artist}`.toLowerCase(), { a:["videoAAAAAA","videoAAAAA2"], b:"videoBBBBBB", d:["bad__DDDDDD","videoDDDDDD"], e:"bad__EEEEEE" }[t.id]]).filter(([, v]) => v));

const longMv = { "焦點甲 龘麤驫|測試歌手 0":["longAAAAAAA","longAAAAAA2"], "焦點乙|測試歌手 1":"longBBBBBBB" };
const longSongs = { a:{ duration:40 }, b:{ duration:40 } };
const musicAt = (page, from, to) => page.waitForFunction(([from, to]) => window.fixtureDecks.some(d => !d.paused && d.currentTime >= from && d.currentTime < to), [from, to]);
const lastLoad = (frame, id, from) => frame.waitForFunction(([id, from]) => { const c = window.calls.filter(c => c[0] === "loadVideoById").at(-1); return c?.[1][0] === id && c[1][1] >= from; }, [id, from]);
const setHidden = (page, hidden) => page.evaluate(hidden => {
  Object.defineProperty(document, "visibilityState", { configurable:true, get:() => hidden ? "hidden" : "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);
async function phoneMv(p) { // 手機：放第一首、打開「正在播放」、開 MV，播到第 5 秒
  await row(p,"a").click();
  await waitForPlaying(p,"a");
  await p.locator(".mz-dock-info").click();
  await p.locator(".mz-sheet-head .mz-mv-chip").click();
  await mvState(p,"phone");
  await p.waitForFunction(() => document.querySelector(".mz-mctrl .mz-time").textContent === "0:05");
  return mvFrame(p);
}

const cases = [
  ["手機的夜光頻譜跟電腦一樣；橫拿播放列縮成一排、進度照樣能拉", { options:phone }, async ({p}) => {
    await row(p,"a").tap();
    await waitForPlaying(p,"a");
    await p.locator(".mz-dock-info").tap();
    await p.waitForTimeout(700);
    assert.equal(await p.locator(".mz-lcd-top").isVisible(), true);
    const green = await p.evaluate(() => { const c = document.querySelector(".mz-spectrum"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i+3] > 200 && d[i+1] > 180 && d[i] < 110) n++; return n; });
    assert.ok(green > 200, "手機也要是綠色光柱："+green);
    assert.notEqual(await p.locator(".mz-sheet-head .mz-mv-chip").evaluate(el => { const all = [...document.styleSheets].filter(s => s.href?.includes("styles.css")).flatMap(s => [...s.cssRules]); return all.some(r => r.selectorText === ".mz-mix-chip:hover:not(:disabled)"); }), true, "點過的鍵不可以留著淺色底");
    await p.locator(".mz-sheet-close").tap();
    await p.setViewportSize({ width:932, height:400 });
    await p.waitForTimeout(400);
    const [l, t, r, b] = await box(p.locator(".mz-dock"));
    assert.ok(b - t < 80, "橫拿播放列要是一排："+(b - t));
    await p.touchscreen.tap(l + (r - l) * .75, t + 3);
    await p.waitForFunction(() => window.fixtureDecks.some(d => !d.paused && d.currentTime > 8.5));
  }],
  ["夜光頻譜：跟著聲音的高低跳，混音時紫色從左邊接過來，暫停後落下來就停", { prefs:{ crossfade:true, crossfadeSec:4, repeat:"all" } }, async ({p}) => {
    // 每條亮幾格（看畫面上的顏色）：[綠金紅, 紫]
    const read = () => p.evaluate(() => {
      const c = document.querySelector(".mz-spectrum"), g = c.getContext("2d"), n = 36, floor = Math.round(c.clientHeight * .76), k = c.height / c.clientHeight;
      return Array.from({ length:n }, (_, i) => {
        const x = Math.round((i + .5) * c.width / n); let now = 0, next = 0;
        for (let y = 2; y < floor; y += 4) { const [r, gr, b, al] = g.getImageData(x, Math.round((floor - y) * k), 1, 1).data; if (al < 128) continue; if (b > 180 && r > 120) next++; else now++; }
        return [now, next];
      });
    });
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.waitForTimeout(700);
    const bars = await read(); // 測試音是 330 赫茲：只有第 12、13 條附近高，兩邊都低
    const tall = Math.max(...bars.slice(11, 15).map(b => b[0]));
    assert.ok(tall >= 8 && bars[2][0] <= 3 && bars[30][0] <= 3, "光柱要跟著聲音的高低："+bars.map(b => b[0]));
    assert.ok(bars.every(b => !b[1] && b[0]), "平常不可以有紫色，也不可以整條不亮");
    await p.locator(".mz-dock .mz-prog-input").evaluate(el => { el.value = "660"; el.dispatchEvent(new Event("input")); el.dispatchEvent(new Event("change")); });
    await p.waitForFunction(() => /(MIXING|BEATMATCH) [4-7]\d%/.test(document.querySelector(".mz-lcd-mix").textContent));
    const mix = await read();
    assert.ok(mix[1][1] && !mix[1][0] && mix[34][0] && !mix[34][1], "混音到一半：左邊紫、右邊綠："+JSON.stringify(mix));
    await p.waitForFunction(() => /AUTOMIX/.test(document.querySelector(".mz-lcd-mix").textContent));
    await p.waitForTimeout(1000);
    assert.ok((await read()).every(b => !b[1]), "接完要變回綠色");
    await pause(p);
    await p.waitForTimeout(2600);
    assert.ok((await read()).every(b => b[0] === 1), "暫停後只留最底一格");
    assert.equal(await p.evaluate(async () => { let n = 0; const c = document.querySelector(".mz-spectrum").getContext("2d"), old = c.clearRect; c.clearRect = function (...a) { n++; return old.apply(this, a); }; await new Promise(r => setTimeout(r, 400)); delete c.clearRect; return n; }), 0, "停下來後不可以一直重畫");
  }],
  ["自動混音一張卡：關掉收起秒數並整首播完，打開才重疊接歌；待播清單直接看得到", { prefs:{ crossfade:true, crossfadeSec:3 } }, async ({p}) => {
    const card = p.locator(".mz-mix-card"), sec = card.locator(".mz-mix-sec"), sw = card.locator(".mz-switch");
    assert.equal(await sec.isVisible(), true);
    assert.equal(await card.locator(".mz-toggle-desc").isVisible(), false);
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    assert.equal(await p.locator(".mz-q-item").first().isVisible(), true);
    await card.locator(".mz-range").evaluate(el => { el.value = "4"; el.dispatchEvent(new Event("input")); });
    assert.equal(await sec.locator("b").textContent(), "4 秒");
    assert.match(await p.locator(".mz-lcd-mix").textContent(), /4s/);
    await sw.click();
    assert.equal(await sec.isVisible(), false);
    assert.equal(await card.locator(".mz-toggle-desc").isVisible(), true);
    const seek = v => p.locator(".mz-dock .mz-prog-input").evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event("input")); el.dispatchEvent(new Event("change")); }, v);
    await seek("800"); // 9.6 秒：開著混音的話早就該換歌
    await p.waitForTimeout(900);
    assert.equal(await p.locator(".mz-dock-title").textContent(), tracks[0].title, "關掉混音要整首播完");
    await sw.click();
    await waitForPlaying(p,"b");
    assert.deepEqual(await p.evaluate(() => { const s = JSON.parse(localStorage.getItem("nf-music-prefs-v1")); return [s.crossfade, s.crossfadeSec]; }), [true, 4]);
  }],
  ["沒有音量條，以前記住的小聲和靜音也不再有作用", { prefs:{ volume:.2, muted:true } }, async ({p}) => {
    await p.evaluate(() => { window.gains = []; const set = AudioParam.prototype.setTargetAtTime; AudioParam.prototype.setTargetAtTime = function(v, ...rest) { window.gains.push(v); return set.call(this, v, ...rest); }; });
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    assert.equal(await p.locator('.mz-dock input[aria-label="音量"], .mz-dock [title^="靜音"]').count(), 0);
    await p.keyboard.press("m");
    const gains = await p.evaluate(() => window.gains);
    assert.ok(gains.length && gains.every(v => v === 1), "音量固定 100%："+gains);
  }],
  ["電腦開 MV：先在中間，放大變整頁，都不重新載入；播完接下一首、沒影片的播音樂", { mv:mvSongs }, async ({p,embeds}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    await mvState(p,"mid");
    const frame = await mvFrame(p);
    await frame.waitForFunction(() => window.calls.some(c => c[0] === "setVolume" && c[1][0] === 100));
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-time").textContent !== "0:00");
    assert.equal(await audioPaused(p), true, "影片出聲時音樂要停");
    const main = await box(p.locator(".mz-main")), stage = await box(p.locator(".mz-mv"));
    assert.ok(stage.every((v,i) => Math.abs(v-main[i]) <= 1), `影片要剛好蓋住歌單：${stage}｜${main}`);
    await p.locator(".mz-mv-grow").click();
    await mvState(p,"big");
    const size = p.viewportSize(), dock = await box(p.locator(".mz-dock"));
    assert.deepEqual(await box(p.locator(".mz-mv")), [0, 0, size.width, dock[1]]);
    assert.deepEqual([dock[0], dock[2], dock[3]], [0, size.width, size.height]);
    await p.keyboard.press("Escape");
    await mvState(p,"mid");
    await p.locator(".mz-folder-btn").first().click(); // 看影片時要挑歌：影片縮到右邊，歌單出來
    await mvState(p,"side");
    assert.equal(await row(p,"c").isVisible() || await row(p,"b").isVisible(), true);
    await p.locator(".mz-mv-grow").click();
    await mvState(p,"mid");
    await frame.evaluate(() => window.finish()); // 播完自動接下一首影片
    await frame.waitForFunction(() => window.calls.some(c => c[0] === "loadVideoById" && c[1][0] === "videoBBBBBB"));
    await p.waitForFunction(() => document.querySelector(".mz-dock-title").textContent === "焦點乙");
    assert.equal(embeds.length, 1, "整段只載入一次嵌入框");
    assert.equal(embeds[0].searchParams.get("enablejsapi"), "1");
    await p.waitForTimeout(400);
    await frame.evaluate(() => window.finish()); // 下一首沒有影片：播音樂，畫面留著顯示封面
    await p.waitForFunction(() => document.querySelector(".mz-dock-title").textContent === "另外一首" && window.fixtureDecks.some(d => !d.paused));
    assert.equal(await p.locator(".mz-mv-none").isVisible(), true);
    assert.equal(await mvChip(p).textContent(), "沒有 MV");
    await p.locator('.mz-dock [title^="下一首"]').click(); // 第一支不給嵌入，自動換第二支
    await frame.waitForFunction(() => window.calls.some(c => c[1][0] === "videoDDDDDD"));
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-time").textContent !== "0:00");
    assert.equal(await audioPaused(p), true);
    await p.locator('.mz-dock [title^="下一首"]').click(); // 唯一一支也打不開：退回音樂
    await p.waitForFunction(() => document.querySelector(".mz-dock-title").textContent === "第五首" && window.fixtureDecks.some(d => !d.paused));
    await mvChip(p).click();
    await mvState(p,"");
    assert.equal(await p.locator(".mz-mv iframe").count(), 0);
  }],
  ["影片畫面鎖住點了沒反應；卡住（廣告、被擋）才放行，一動就鎖回；播放框排成 4K 再縮小", { mv:mvSongs }, async ({p,embeds}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    const mvUrl = await p.evaluate(() => performance.getEntriesByType("resource").map(r => r.name).find(n => n.includes("music-mv.js")));
    await p.evaluate(async url => { (await import(url)).MvPlayer.blockedMs = 900; }, mvUrl);
    await mvChip(p).click();
    const frame = await mvFrame(p);
    for (const [k, v] of [["controls","0"],["disablekb","1"],["fs","0"]]) assert.equal(embeds[0].searchParams.get(k), v);
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-time").textContent !== "0:00");
    const tap = async () => { const [l,t,r,b] = await box(p.locator(".mz-mv")); await p.mouse.click((l+r)/2, (t+b)/2); await p.waitForTimeout(80); return frame.evaluate(() => window.clicks || 0); };
    const wide = () => frame.evaluate(() => innerWidth * devicePixelRatio);
    const fits = async () => { const a = await box(p.locator(".mz-mv iframe")), [l,t,r,b] = await box(p.locator(".mz-mv")); assert.ok(a[2]-a[0] <= r-l+1 && a[3]-a[1] <= b-t+1 && r-l-(a[2]-a[0]) < 7, `影片要剛好填滿：${a}｜${[l,t,r,b]}`); };
    assert.equal(await tap(), 0, "中間的影片點了不可以有反應");
    assert.ok(await wide() >= 3830, "中間也要排成 4K："+await wide());
    await fits();
    await p.locator(".mz-mv-grow").click();
    await mvState(p,"big");
    assert.equal(await tap(), 0, "放大後點了也不可以有反應");
    await p.waitForTimeout(100);
    assert.ok(await wide() >= 3830, "放大後也要排成 4K："+await wide());
    await fits();
    await frame.evaluate(() => { window.stuck = true; });
    await p.waitForFunction(() => document.querySelector(".mz-mv").classList.contains("free"));
    await p.waitForTimeout(300); // 瀏覽器要一點時間才會把點擊改送進嵌入框
    assert.equal(await tap(), 1, "卡住時要按得到 YouTube 的按鈕");
    assert.ok(await wide() < 3000, "放行時照原本大小，按鈕才看得到");
    await frame.evaluate(() => { window.stuck = false; });
    await p.waitForFunction(() => !document.querySelector(".mz-mv").classList.contains("free"));
    await p.waitForTimeout(300);
    assert.equal(await tap(), 1, "一動就要鎖回去");
    await dockPlay(p).click(); // 自己按暫停不算卡住
    await p.waitForTimeout(1300);
    assert.equal(await p.locator(".mz-mv.free").count(), 0);
  }],
  ["MV 的播放鍵、拉進度、關掉後接回音樂的同一秒", { mv:mvSongs }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    const frame = await mvFrame(p);
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-time").textContent !== "0:00");
    await dockPlay(p).click();
    await frame.waitForFunction(() => window.calls.some(c => c[0] === "pauseVideo"));
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-play-btn use").getAttribute("href").includes("ic-play"));
    await dockPlay(p).click();
    await frame.waitForFunction(() => window.calls.some(c => c[0] === "playVideo"));
    await p.locator(".mz-dock .mz-prog-input").evaluate(el => { el.value = "600"; el.dispatchEvent(new Event("input")); el.dispatchEvent(new Event("change")); });
    await frame.waitForFunction(() => window.calls.some(c => c[0] === "seekTo" && Math.abs(c[1][0] - 7.2) < .1));
    await mvChip(p).click();
    await p.waitForFunction(() => window.fixtureDecks.some(d => !d.paused && d.currentTime > 7 && d.currentTime < 11));
  }],
  ["MV 播到一半被 YouTube 停掉：同一支接回，再不行換下一支、回音樂，都接著原本的進度", { mv:{ "焦點甲 龘麤驫|測試歌手 0":["longAAAAAAA","longBBBBBBB"] } }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    const frame = await mvFrame(p);
    const at = text => p.waitForFunction(text => document.querySelector(".mz-dock .mz-time").textContent === text, text);
    const stopped = (id, from) => frame.waitForFunction(([id, from]) => { const c = window.calls.filter(c => c[0] === "loadVideoById").at(-1); return c?.[1][0] === id && c[1][1] >= from; }, [id, from]);
    const halt = () => frame.evaluate(() => { window.calls.length = 0; tell("onError", 150); });
    await at("0:04");
    await halt();
    await stopped("longAAAAAAA", 4);
    await at("0:05");
    await halt();
    await stopped("longBBBBBBB", 5);
    await at("0:06");
    await halt();
    await p.waitForFunction(() => window.fixtureDecks.some(d => !d.paused && d.currentTime >= 5 && d.currentTime < 9));
  }],
  ["MV 和歌不一樣長，切出去再切回來也接著原本的進度，不重播", { mv:{ "焦點甲 龘麤驫|測試歌手 0":"longAAAAAAA" } }, async ({p,embeds}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    const seek = v => p.locator(".mz-dock .mz-prog-input").evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event("input")); el.dispatchEvent(new Event("change")); }, v);
    const music = (from, to) => p.waitForFunction(([from, to]) => window.fixtureDecks.some(d => !d.paused && d.currentTime >= from && d.currentTime < to), [from, to]);
    await seek("400"); // 12 秒的歌拉到 4.8 秒
    await music(4.7, 7);
    await p.evaluate(() => { window.seen = []; setInterval(() => window.seen.push(document.querySelector(".mz-dock .mz-time").textContent), 20); });
    await mvChip(p).click(); // 音樂 → MV
    await mvFrame(p);
    assert.ok(Number(embeds.at(-1).searchParams.get("start")) >= 4, "MV 要從原本的秒數開始："+embeds.at(-1).search);
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-time").textContent === "0:06");
    await mvChip(p).click(); // MV → 音樂
    await music(5.9, 8);
    await mvChip(p).click(); // 再切回 MV
    await mvFrame(p);
    assert.ok(Number(embeds.at(-1).searchParams.get("start")) >= 5, "再切回 MV 不可以重播："+embeds.at(-1).search);
    assert.equal(embeds.length, 2);
    await mvChip(p).click(); // 影片還沒跑出來就關掉
    await music(5.9, 9);
    const seen = await p.evaluate(() => window.seen);
    assert.ok(seen.every(t => t >= "0:04"), "進度條不可以閃回開頭："+[...new Set(seen)].join(" "));
  }],
  ["換一支：選其他影片、貼網址、不要 MV 都會存起來", { mv:mvSongs, mvAlt:{ "焦點甲 龘麤驫|測試歌手 0":[["videoAAAAAA","第一支","頻道甲",200],["videoAAAAA2","第二支","頻道乙",215]] } }, async ({p,mvSaved}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    const frame = await mvFrame(p);
    await p.locator(".mz-dock-vol .mz-mv-link", { hasText:"換一支" }).click();
    await p.locator(".mz-mv-dlg .mz-q-item").nth(1).click();
    await frame.waitForFunction(() => window.calls.some(c => c[0] === "loadVideoById" && c[1][0] === "videoAAAAA2"));
    await p.locator(".mz-dock-vol .mz-mv-link", { hasText:"換一支" }).click();
    await p.locator(".mz-mv-paste input").fill("https://example.com/");
    await p.locator(".mz-mv-paste button").click();
    assert.match(await p.locator(".mz-mv-dlg .gdlg-note").textContent(), /不是 YouTube/);
    await p.locator(".mz-mv-paste input").fill("https://youtu.be/pastedVideo?si=x");
    await p.locator(".mz-mv-paste button").click();
    await frame.waitForFunction(() => window.calls.some(c => c[1][0] === "pastedVideo"));
    await p.locator(".mz-dock-vol .mz-mv-link", { hasText:"換一支" }).click();
    await p.locator(".mz-mv-dlg", { hasText:"第一支" }).getByText("這首不要 MV").click();
    await p.waitForFunction(() => window.fixtureDecks.some(d => !d.paused));
    assert.deepEqual(mvSaved.map(s => s.id), ["videoAAAAA2","pastedVideo",""]);
    assert.equal(mvSaved[0].key, "焦點甲 龘麤驫|測試歌手 0");
  }],
  ["手機開 MV：封面變影片，橫放變整頁、轉回來還在，都不重新載入", { options:phone, mv:mvSongs }, async ({p,embeds}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator(".mz-dock-info").click();
    await p.locator(".mz-sheet-head .mz-mv-chip").click();
    await mvState(p,"phone");
    await p.waitForFunction(() => document.querySelector(".mz-mctrl .mz-time").textContent !== "0:00");
    const [l, , r] = await box(p.locator(".mz-mv"));
    assert.deepEqual([l, r], [0, 390]);
    assert.equal(await p.locator(".mz-cover-box").isVisible(), false);
    await p.setViewportSize({ width:844, height:390 });
    await mvState(p,"big");
    await p.waitForTimeout(250);
    const stage = await box(p.locator(".mz-mv"));
    assert.deepEqual([stage[0], stage[1], stage[2]], [0, 0, 844]);
    assert.ok(stage[3] >= 320, "橫放時影片要夠高："+stage);
    await p.setViewportSize({ width:390, height:844 });
    await mvState(p,"phone");
    await p.waitForFunction(() => document.body.classList.contains("mz-sheet-open"));
    assert.equal(embeds.length, 1);
  }],
  ["換一支、這首不要 MV：都接著原本的進度；影片自己帶的字幕會關掉", { mv:longMv, overrides:longSongs, mvAlt:{ "焦點甲 龘麤驫|測試歌手 0":[["longAAAAAAA","第一支","頻道甲",200],["longAAAAAA2","第二支","頻道乙",215]] } }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    const frame = await mvFrame(p);
    const at = text => p.waitForFunction(text => document.querySelector(".mz-dock .mz-time").textContent === text, text);
    const captionsOff = () => frame.waitForFunction(() => window.calls.some(c => c[0] === "unloadModule" && c[1][0] === "captions"));
    await at("0:05");
    await captionsOff();
    await p.locator(".mz-dock-vol .mz-mv-link", { hasText:"換一支" }).click();
    await frame.evaluate(() => { window.calls.length = 0; });
    await p.locator(".mz-mv-dlg .mz-q-item").nth(1).click();
    await lastLoad(frame, "longAAAAAA2", 5);
    await captionsOff();
    await at("0:07");
    await p.locator(".mz-dock-vol .mz-mv-link", { hasText:"換一支" }).click();
    await p.locator(".mz-mv-dlg", { hasText:"第一支" }).getByText("這首不要 MV").click();
    await musicAt(p, 6.9, 11);
  }],
  ["手機看 MV 收起面板就改播音樂，換歌不會自己彈出來，打開再接回 MV", { options:phone, mv:longMv, overrides:longSongs }, async ({p,embeds}) => {
    const frame = await phoneMv(p);
    const sheetOpen = () => p.evaluate(() => document.body.classList.contains("mz-sheet-open"));
    const sheetPlay = p.locator(".mz-mctrl .mz-play-btn");
    await p.locator(".mz-sheet-close").click();
    await musicAt(p, 4.9, 9);
    assert.equal(await frame.evaluate(() => window.calls.at(-1)[0]), "pauseVideo", "收起後影片要停，不可以繼續吃流量");
    await frame.evaluate(() => { window.calls.length = 0; });
    await p.waitForTimeout(450); // 面板滑走
    await row(p,"b").click(); // 收著面板換一首有 MV 的歌
    await waitForPlaying(p,"b");
    await musicAt(p, .3, 6);
    assert.equal(await sheetOpen(), false, "面板不可以自己彈出來");
    assert.deepEqual(await frame.evaluate(() => window.calls.map(c => c[0])), [], "收著面板時不可以去載影片");
    await musicAt(p, 3.6, 9);
    await p.locator(".mz-dock-info").click();
    await mvState(p,"phone");
    await lastLoad(frame, "longBBBBBBB", 3.1);
    assert.equal(await audioPaused(p), true);
    await p.waitForFunction(() => document.querySelector(".mz-mctrl .mz-time").textContent === "0:06");
    await sheetPlay.click(); // 暫停後收起：不會自己響起來，按播放才接著放音樂
    await p.locator(".mz-sheet-close").click();
    await p.waitForTimeout(600);
    assert.equal(await audioPaused(p), true, "暫停中收起面板不可以自己開始播");
    await dockPlay(p).click();
    await musicAt(p, 5.9, 9);
    await dockPlay(p).click(); // 音樂暫停後打開：也不會自己播，按播放才接回 MV
    await p.waitForFunction(() => window.fixtureDecks.every(d => d.paused));
    await frame.evaluate(() => { window.calls.length = 0; });
    await p.locator(".mz-dock-info").click();
    await p.waitForTimeout(500);
    assert.deepEqual(await frame.evaluate(() => window.calls.map(c => c[0])), []);
    await sheetPlay.click();
    await mvState(p,"phone");
    await lastLoad(frame, "longBBBBBBB", 5.9);
    assert.equal(embeds.length, 1);
  }],
  ["手機鎖螢幕或切走時 MV 改播音樂接著放，回來再接回 MV", { options:phone, mv:longMv, overrides:longSongs }, async ({p}) => {
    const frame = await phoneMv(p);
    await setHidden(p, true);
    await musicAt(p, 4.9, 8);
    await p.waitForTimeout(500);
    await setHidden(p, false);
    await lastLoad(frame, "longAAAAAAA", 5.3);
    await mvState(p,"phone");
    await p.waitForFunction(() => document.querySelector(".mz-mctrl .mz-time").textContent === "0:07");
    await frame.evaluate(() => { state = 2; tell("onStateChange", 2); }); // 系統搶先一步停掉影片
    await p.waitForFunction(() => document.querySelector(".mz-mctrl .mz-play-btn use").getAttribute("href").includes("ic-play"));
    await setHidden(p, true);
    await musicAt(p, 6.9, 10);
    await setHidden(p, false);
    await mvState(p,"phone");
    await p.waitForFunction(() => document.querySelector(".mz-mctrl .mz-time").textContent === "0:09");
    await p.locator(".mz-mctrl .mz-play-btn").click(); // 自己暫停的就不會響
    await setHidden(p, true);
    await p.waitForTimeout(500);
    assert.equal(await audioPaused(p), true, "自己按暫停後鎖螢幕，不可以又響起來");
  }],
  ["電腦切到別的分頁，MV 照放不換", { mv:longMv, overrides:longSongs }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    const frame = await mvFrame(p);
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-time").textContent === "0:03");
    await setHidden(p, true);
    await p.waitForTimeout(400);
    assert.equal(await audioPaused(p), true);
    assert.equal(await frame.evaluate(() => window.calls.some(c => c[0] === "pauseVideo")), false);
  }],
  (() => { const mv = {}; return ["按同步時 MV 清單一起更新；沒抓到就留著原本的", { mv }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    assert.equal(await mvChip(p).textContent(), "沒有 MV");
    Object.assign(mv, longMv);
    await p.locator(".mz-st-actions button").click();
    await p.waitForFunction(() => document.querySelector(".mz-dock .mz-mv-chip").textContent === "MV");
    await p.route("**/api/music/mv", route => route.fulfill({ status:502, body:"" }));
    const failed = p.waitForResponse(r => r.url().endsWith("/api/music/mv"));
    await p.locator(".mz-st-actions button").click();
    await failed;
    await p.waitForTimeout(200);
    assert.equal(await mvChip(p).textContent(), "MV");
  }]; })(),
  ["瀏覽器擋住自動播放時說「請點一下影片」，點了就播", { options:phone, mv:{ "焦點甲 龘麤驫|測試歌手 0":"tapAAAAAAAA" } }, async ({p}) => {
    const mvUrl = await p.evaluate(() => performance.getEntriesByType("resource").map(r => r.name).find(n => n.includes("music-mv.js")));
    await p.evaluate(async url => { (await import(url)).MvPlayer.blockedMs = 700; }, mvUrl);
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator(".mz-dock-info").click();
    await p.locator(".mz-sheet-head .mz-mv-chip").click();
    const hint = () => p.waitForFunction(() => document.querySelector(".mz-now-artist").textContent === "請點一下影片");
    await hint();
    await p.locator(".mz-mctrl .mz-play-btn").click(); // 按播放鍵沒用時要再提醒一次
    await p.waitForFunction(() => document.querySelector(".mz-now-artist").textContent !== "請點一下影片");
    await hint();
    await p.waitForTimeout(300);
    const [l,t,r,b] = await box(p.locator(".mz-mv"));
    await p.mouse.click((l+r)/2, (t+b)/2);
    await p.waitForFunction(() => document.querySelector(".mz-mctrl .mz-time").textContent === "0:01" && document.querySelector(".mz-now-artist").textContent.startsWith("測試歌手"));
  }],
  ["連不上 YouTube 時自己退回聽音樂", { mv:mvSongs, mvOffline:true }, async ({p}) => {
    const url = await p.evaluate(() => performance.getEntriesByType("resource").map(r => r.name).find(n => n.includes("music-mv.js")));
    await p.evaluate(async url => { (await import(url)).MvPlayer.answerMs = 700; }, url);
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    await mvState(p,"");
    await p.waitForFunction(() => window.fixtureDecks.some(d => !d.paused));
  }],
  ["從未排序的雲端資料還原曲序、歌名數字與資料夾順序", {
    songs:[
      { ...tracks[0], id:"ten", name:"歌10.wav", title:"歌10", trackNo:0, folder:"B" },
      { ...tracks[1], id:"other", folder:"未分類" },
      { ...tracks[2], id:"two", name:"歌2.wav", title:"歌2", trackNo:0, folder:"B" },
      { ...tracks[1], id:"next", trackNo:2, folder:"A" },
      { ...tracks[0], id:"first", trackNo:1, folder:"A" },
    ],
  }, async ({p}) => {
    assert.deepEqual(await p.locator(".mz-row").evaluateAll(rows => rows.map(row => row.dataset.trackId)),
      ["first","next","two","ten","other"]);
  }],
  ["首次斷線可重試", {start:["abort"]}, async ({p}) => {
    assert.match(await p.locator(".mz-status").innerText(), /網路連線中斷/);
    await p.locator(".mz-st-actions button").click();
    await row(p,"a").waitFor();
  }],
  ["手機同步錯誤仍可重試", {start:["ok","502"], options:devices["iPhone 13"]}, async ({p}) => {
    const sync = p.locator(".mz-msync-btn");
    await sync.click();
    await p.getByText("暫時無法連線到 pCloud 雲端資料夾", {exact:true}).waitFor();
    assert.equal(await sync.isVisible(), true);
    assert.equal(await p.locator(".mz-row").count(), tracks.length);
    await sync.click();
    await p.waitForFunction(() => document.querySelector(".mz-st-label")?.textContent.includes("已連線"));
  }],
  ["401 直接解鎖並回原分區", {start:["ok","401"]}, async ({p}) => {
    await p.locator(".mz-st-actions button").click();
    await p.locator("#unlock-pw").waitFor();
    assert.equal(await p.locator("#unlock-ok").textContent(), "解鎖");
    assert.match(await p.locator("#unlock-err").textContent(), /已過期/);
    await p.locator("#unlock-pw").fill("local-fixture");
    await p.locator("#unlock-ok").click();
    await row(p,"a").waitFor();
  }],
  ["預載遇到串流 401 時停止跳歌並開啟解鎖", {
    songs:tracks.slice(0,4), prefs:{crossfade:false}, overrides:{b:{status:401,delay:450},c:{status:401}},
  }, async ({p,media}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator("#unlock-pw").waitFor();
    assert.match(await p.locator("#unlock-err").textContent(), /已過期/);
    assert.equal(await p.locator("#music-zone").isVisible(), false);
    assert.deepEqual(media.filter(r => r.status===401).map(r => r.id), ["b"]);
  }],
  ["原生 audio 串流失敗時確認驗證已過期", {
    options:devices["iPhone 13"], expiredStatus:true, overrides:{a:{status:401}},
  }, async ({p}) => {
    await row(p,"a").tap();
    await p.locator("#unlock-pw").waitFor();
    assert.match(await p.locator("#unlock-err").textContent(), /已過期/);
  }],
  ["同步會清掉待播中已移除的歌曲", {
    songs:tracks.slice(0,3), start:["ok",[tracks[0],tracks[2]]], prefs:{crossfade:false},
  }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    assert.equal(await p.locator(".mz-q-item").count(),3);
    await p.locator(".mz-st-actions button").click();
    await row(p,"b").waitFor({state:"detached"});
    assert.deepEqual(await p.locator(".mz-q-title").allTextContents(),[tracks[0].title,tracks[2].title]);
    await p.locator(".mz-dock button[title^='下一首']").click();
    await waitForPlaying(p,"c");
  }],
  ["同步移除當前曲目後會播完，單曲循環也能繼續", {
    songs:tracks.slice(0,3), start:["ok",tracks.slice(1,3)],
    prefs:{repeat:"one",crossfade:false}, overrides:{a:{duration:4}},
  }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator(".mz-st-actions button").click();
    await row(p,"a").waitFor({state:"detached"});
    assert.equal(await p.locator(".mz-now-title").textContent(),tracks[0].title);
    await waitForPlaying(p,"b");
  }],
  ["桌面混音暫停畫面更新時仍會完成淡入", {
    songs:tracks.slice(0,3), prefs:{crossfade:false}, overrides:{a:{duration:4.5}},
  }, async ({p}) => {
    await p.evaluate(() => {
      const createGain = AudioContext.prototype.createGain;
      const gains = [];
      AudioContext.prototype.createGain = function () {
        const node = createGain.call(this);
        gains.push(node.gain);
        return node;
      };
      const requestFrame = window.requestAnimationFrame.bind(window);
      let suspendUpdates = false;
      document.querySelector('button[title="立刻混音切到下一首"]')
        .addEventListener("click", () => { suspendUpdates = true; }, {capture:true,once:true});
      window.requestAnimationFrame = callback => requestFrame(time => {
        if (!suspendUpdates) callback(time);
      });
      window.fixtureGains = gains;
    });
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.getByText("下一首已預載", {exact:true}).waitFor();
    await p.locator('button[title="立刻混音切到下一首"]').click();
    await p.waitForFunction(() => window.fixtureDecks[1].currentTime > 0.9, null, {polling:50});
    const state = await p.evaluate(() => ({
      outgoingStillPlaying:!window.fixtureDecks[0].paused,
      gain:window.fixtureGains[2].value,
    }));
    assert.equal(state.outgoingStillPlaying,true);
    assert.ok(state.gain > 0.1, "淡入應在畫面停止更新時繼續");
    await p.waitForFunction(() => window.fixtureDecks[0].paused && !window.fixtureDecks[1].paused, null, {polling:50});
  }],
  ["背景分頁可透過音訊進度啟動自動混音", {
    songs:tracks.slice(0,3), prefs:{crossfade:true,trimSilence:false},
  }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.getByText("下一首已預載", {exact:true}).waitFor();
    await p.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable:true, get:() => true });
      const requestFrame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = () => requestFrame(() => {});
    });
    // 等先前已排程的畫面更新執行完，後續只讓原生 audio 的進度事件觸發。
    await p.evaluate(() => new Promise(resolve => setTimeout(resolve, 80)));
    await p.evaluate(() => { window.fixtureDecks[0].currentTime = 8.5; });
    await p.waitForFunction(() => !window.fixtureDecks[1].paused && window.fixtureDecks[1].currentTime > 0.5,
      null, {polling:50});
    assert.equal(await p.locator(".mz-now-title").textContent(),tracks[1].title);
  }],
  ["壞歌不假報預載，連播可跳過", {
    songs:tracks.slice(0,3), prefs:{crossfade:false}, overrides:{a:{duration:3.5},b:{status:503}},
  }, async ({p,media}) => {
    const failedRequest = p.waitForResponse(res => res.url().includes("/api/music/stream/b") && res.status()===503);
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await failedRequest;
    assert.doesNotMatch(await p.locator(".mz-now-badges").textContent(), /下一首已預載/);
    await waitForPlaying(p,"c");
    assert.ok(media.some(req => req.id==="b" && req.status===503));
  }],
  ["連續三次跳過後遇到壞歌會停止", {
    prefs:{crossfade:false}, overrides:{a:{duration:1.2},b:{status:503},c:{status:503},d:{status:503},e:{status:503}},
  }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.waitForFunction(() => document.querySelector(".mz-row.playing")?.dataset.trackId === "e"
      && document.querySelector(".mz-dock").dataset.link === "failed", null, {timeout:20000});
    assert.equal(await p.locator(".mz-dock-sub").textContent(), "連不上，按紅色鍵重試");
    assert.equal(await p.locator(".mz-st-err").count(), 0, "左邊的紅字不再出現");
    assert.equal(await p.evaluate(() => navigator.mediaSession.playbackState), "paused");
  }],
  ["起播被拒絕會自動重試，等待時顯示載入中，不出現失敗", {
    songs:tracks.slice(0,2), prefs:{crossfade:false}, overrides:{a:{failMediaUntil:2}},
  }, async ({p,media}) => {
    await p.evaluate(() => {
      window.seenLinks = [];
      new MutationObserver(() => window.seenLinks.push(document.querySelector(".mz-dock").dataset.link))
        .observe(document.querySelector(".mz-dock"), {attributes:true, attributeFilter:["data-link"]});
    });
    await row(p,"a").click();
    await p.waitForFunction(() => document.querySelector(".mz-dock-sub").textContent === "載入中…");
    await p.waitForFunction(() => window.fixtureDecks.some(audio => audio.currentTime > 0.3));
    assert.equal(await p.locator(".mz-dock").getAttribute("data-link"), "");
    assert.equal(await p.locator(".mz-dock-sub").textContent(), tracks[0].artist);
    assert.deepEqual(await p.evaluate(() => window.seenLinks.filter((kind, i, all) => kind !== all[i - 1])), ["", "loading", ""]);
    assert.equal(media.filter(req => req.id === "a" && req.status === 502).length, 2);
  }],
  ["真的連不上：播放鍵變重試，連線恢復後按一下就播", {
    songs:tracks.slice(0,2), prefs:{crossfade:false}, overrides:{a:{failMediaUntil:3}},
  }, async ({p}) => {
    await row(p,"a").click();
    await p.waitForFunction(() => document.querySelector(".mz-dock").dataset.link === "failed", null, {timeout:15000});
    assert.equal(await dockPlay(p).getAttribute("aria-label"), "重試");
    assert.equal(await dockPlay(p).locator("use").getAttribute("href"), "#ic-sync");
    assert.equal(await dockPlay(p).evaluate(el => getComputedStyle(el).backgroundColor), "rgb(201, 58, 16)");
    await dockPlay(p).click();
    await p.waitForFunction(() => window.fixtureDecks.some(audio => audio.currentTime > 0.3));
    assert.equal(await dockPlay(p).getAttribute("aria-label"), "播放或暫停");
    assert.equal(await p.locator(".mz-dock").getAttribute("data-link"), "");
  }],
  ["播到一半斷線：自動從原來的秒數接回去", {
    options:phone, songs:tracks.slice(0,2), prefs:{crossfade:false},
  }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.evaluate(() => { window.fixtureDecks[0].currentTime = 6; });
    await p.waitForFunction(() => window.fixtureDecks[0].currentTime > 6.3);
    // 把來源換成壞的，等同播放途中連線中斷；秒數由播放器記住
    await p.evaluate(() => {
      const audio = window.fixtureDecks[0];
      const broken = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
      Object.defineProperty(audio, "currentTime", { configurable:true, get:() => 6.4, set:v => broken.set.call(audio, v) });
      audio.dispatchEvent(new Event("error"));
      delete audio.currentTime;
    });
    await p.waitForFunction(() => window.fixtureDecks[0].getAttribute("src").includes("r=")
      || window.fixtureDecks[0].getAttribute("src").startsWith("blob:"));
    await p.waitForFunction(() => window.fixtureDecks[0].currentTime > 0.2 && !window.fixtureDecks[0].paused);
    const state = await p.evaluate(() => ({ time:window.fixtureDecks[0].currentTime, link:document.querySelector(".mz-dock").dataset.link }));
    assert.ok(state.time > 6 && state.time < 9, "要從原秒數附近接，不是從頭或跳到別處：" + state.time);
    assert.equal(state.link, "");
  }],
  ["播到一半卡住：太久沒有新資料就自動重接", {
    songs:tracks.slice(0,2), prefs:{crossfade:false},
  }, async ({p}) => {
    // 「每秒看一次」加快成每 0.1 秒，不用真的等十幾秒
    await p.evaluate(() => {
      const every = window.setInterval.bind(window);
      window.setInterval = (run, ms, ...rest) => every(run, ms === 1000 ? 100 : ms, ...rest);
    });
    await row(p,"a").click();
    await p.waitForFunction(() => window.fixtureDecks[0].currentTime > 0.3);
    await p.evaluate(() => {
      const audio = window.fixtureDecks[0];
      window.oldSrc = audio.getAttribute("src");
      const frozen = audio.currentTime;
      const native = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
      const stop = () => audio.getAttribute("src") === window.oldSrc;
      Object.defineProperty(audio, "currentTime", { configurable:true, get:() => stop() ? 4.2 : native.get.call(audio), set:v => native.set.call(audio, v) });
      Object.defineProperty(audio, "readyState", { configurable:true, get:() => stop() ? 2 : 4 });
      audio.dispatchEvent(new Event("waiting"));
    });
    await p.waitForFunction(() => document.querySelector(".mz-dock").dataset.link === "loading");
    await p.waitForFunction(() => window.fixtureDecks[0].getAttribute("src") !== window.oldSrc);
    await p.waitForFunction(() => window.fixtureDecks[0].currentTime > 4.3 && document.querySelector(".mz-dock").dataset.link === "");
  }],
  ["重新連線時按暫停就停，不會自己又響起來", {
    songs:tracks.slice(0,2), prefs:{crossfade:false}, overrides:{a:{failMediaUntil:9}},
  }, async ({p}) => {
    await row(p,"a").click();
    await p.waitForFunction(() => document.querySelector(".mz-dock").dataset.link === "loading");
    await dockPlay(p).click();
    await p.waitForTimeout(3000);
    assert.deepEqual(await p.evaluate(() => [document.querySelector(".mz-dock").dataset.link,
      window.fixtureDecks.every(audio => audio.paused), navigator.mediaSession.playbackState]), ["", true, "paused"]);
  }],
  ["網頁開著時雲端換過歌：自動更新歌單改播新的那首", {
    songs:tracks.slice(0,3), start:["ok",[{ ...tracks[0], id:"a2", streamUrl:"/api/music/stream/a2" }, tracks[1], tracks[2]]],
    prefs:{crossfade:false}, overrides:{a:{status:404}},
  }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a2");
    assert.equal(await p.locator(".mz-dock-title").textContent(), tracks[0].title);
    assert.deepEqual(await p.locator(".mz-q-title").allTextContents(), tracks.slice(0,3).map(track => track.title), "待播順序不變");
  }],
  ["雲端已經移除的歌：說清楚，不叫人重試", {
    songs:tracks.slice(0,3), start:["ok",tracks.slice(1,3)], prefs:{crossfade:false}, overrides:{a:{status:404}},
  }, async ({p}) => {
    await row(p,"a").click();
    await p.waitForFunction(() => document.querySelector(".mz-dock").dataset.link === "gone");
    assert.equal(await p.locator(".mz-dock-sub").textContent(), "雲端已經沒有這首歌");
    assert.equal(await dockPlay(p).getAttribute("aria-label"), "播放或暫停");
  }],
  ["兩首搜尋結果原樣還原，不預載，補字不傳私人名稱", {}, async ({p,media,fonts}) => {
    await p.locator(".mz-search").fill("焦點");
    await p.waitForFunction(() => document.querySelectorAll(".mz-row").length === 2);
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.getByText("下一首已預載", {exact:true}).waitFor();
    await p.locator(".mz-dock .mz-prog-input").evaluate(el => { el.value = "430"; el.dispatchEvent(new Event("input")); el.dispatchEvent(new Event("change")); });
    await pause(p);
    const beforeReload = media.length;
    await p.reload();
    await row(p,"a").waitFor();
    assert.equal(await p.locator(".mz-q-item").count(), 2);
    assert.match(await p.locator(".mz-dock .mz-time").first().textContent(), /^0:05$/);
    assert.equal(media.length, beforeReload);
    assert.doesNotMatch(fonts.join(""), /[龘麤驫虪虨龖]/);
  }],
  ["舊分頁不覆蓋最新續播", {}, async ({p,ctx,origin}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await pause(p);
    const oldTab = await ctx.newPage();
    await oldTab.goto(origin+"/#music");
    await oldTab.waitForFunction(() => document.querySelector(".mz-now-title")?.textContent.includes("焦點甲"));
    await row(p,"c").click();
    await waitForPlaying(p,"c");
    await pause(p);
    await oldTab.reload();
    await oldTab.waitForFunction(() => navigator.mediaSession.metadata);
    assert.equal(await oldTab.locator(".mz-now-title").textContent(), tracks[2].title);
  }],
  ["鍵盤按鈕正常，鎖上後清除搜尋與媒體資訊", {}, async ({p}) => {
    await p.locator(".mz-nav-btn").filter({hasText:"依專輯"}).press("Space");
    assert.equal(await p.locator(".mz-title").textContent(), "依專輯瀏覽");
    await p.locator(".mz-nav-btn").filter({hasText:"全部歌曲"}).click();
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator(".mz-search").fill("沒有這首測試曲");
    await p.getByText("找不到符合關鍵字的歌曲", {exact:true}).waitFor();
    await lock(p);
    const state = await p.evaluate(() => ({
      metadata:navigator.mediaSession.metadata,
      playback:navigator.mediaSession.playbackState,
      stopped:window.fixtureDecks.every(audio => audio.paused && !audio.hasAttribute("src")),
    }));
    assert.deepEqual(state,{metadata:null,playback:"none",stopped:true});
    await p.locator("#lock").click();
    await p.locator("#unlock-pw").fill("local-fixture");
    await p.locator("#unlock-ok").click();
    await p.locator("#tab-music").click();
    await row(p,"a").waitFor();
    assert.equal(await p.locator(".mz-search").inputValue(),"");
    assert.equal(await p.locator(".mz-row").count(),tracks.length);
  }],
  ["「剩 N 天」只在最近新歌，MP3 不標格式，沒專輯留空，更新紀錄頁不顯示播放與搜尋", {
    songs:[
      { ...tracks[0], id:"new1", ext:"MP3", addedAt:Date.now() - 2 * 864e5 },
      { ...tracks[1], id:"old1", ext:"MP3", addedAt:0, album:"" },
      { ...tracks[2], id:"flac", ext:"FLAC", addedAt:0 },
    ],
  }, async ({p}) => {
    assert.equal(await p.locator(".mz-new-days").count(), 0);
    assert.equal(await row(p,"old1").locator(".mz-ext").count(), 0);
    assert.equal(await row(p,"old1").locator(".mz-col-album").textContent(), "");
    assert.equal(await row(p,"flac").locator(".mz-ext").textContent(), "FLAC");
    await p.locator(".mz-nav-btn").filter({hasText:"最近新歌"}).click();
    assert.equal(await p.locator(".mz-row").count(), 1);
    assert.equal(await row(p,"new1").locator(".mz-new-days").textContent(), "剩28天");
    await p.locator(".mz-folder-btn").filter({hasText:tracks[0].folder}).click();
    await row(p,"new1").waitFor();
    assert.equal(await p.locator(".mz-new-days").count(), 0);
    await p.locator(".mz-nav-btn").filter({hasText:"更新紀錄"}).click();
    assert.equal(await p.locator(".mz-tb-actions").isVisible(), false);
    assert.equal(await p.locator(".mz-filter").isVisible(), false);
    await p.locator(".mz-nav-btn").filter({hasText:"全部歌曲"}).click();
    assert.equal(await p.locator(".mz-tb-actions").isVisible(), true);
    assert.equal(await p.locator(".mz-filter").isVisible(), true);
    assert.equal(await p.locator(".mz-st-head .mz-st-actions button").count(), 1);
  }],
  ["手機正在播放顯示資料夾與剩餘時間", {options:{viewport:{width:390,height:844}, isMobile:true, hasTouch:true}}, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator(".mz-dock-info").click();
    await p.waitForFunction(() => document.body.classList.contains("mz-sheet-open"));
    assert.equal(await p.locator(".mz-sheet-title").textContent(), "正在播放 · " + tracks[0].folder);
    await p.waitForFunction(() => /^-0:\d\d$/.test(document.querySelector(".mz-mctrl .mz-time:last-child")?.textContent || ""));
    // 面板滑出的動畫有 0.28 秒，等它出來再看
    await p.locator(".mz-q-title-row .mz-mix-chip").waitFor({ state:"visible", timeout:3000 });
    assert.equal(await p.locator(".mz-tb-actions .mz-btn-primary").getAttribute("aria-label"), "全部播放");
  }],
  ["手機正在播放：任何地方往下拖都能收合，拖一點點會彈回，拖進度條不算", {options:phone}, async ({p,ctx}) => {
    const cdp = await ctx.newCDPSession(p);
    const drag = async (x, from, to) => {
      await cdp.send("Input.dispatchTouchEvent", { type:"touchStart", touchPoints:[{x, y:from}] });
      for (let y = from + 10; y <= to; y += 20) await cdp.send("Input.dispatchTouchEvent", { type:"touchMove", touchPoints:[{x, y}] });
      await cdp.send("Input.dispatchTouchEvent", { type:"touchEnd", touchPoints:[] });
    };
    const isOpen = () => p.evaluate(() => document.body.classList.contains("mz-sheet-open"));
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator(".mz-dock-info").click();
    await p.locator(".mz-cover-box").waitFor({ state:"visible" });
    await p.waitForTimeout(400);
    const cover = await p.locator(".mz-cover-box").boundingBox();
    await drag(cover.x + cover.width / 2, cover.y + 40, cover.y + 70);
    await p.waitForTimeout(400);
    assert.equal(await isOpen(), true, "拖一點點不該收合");
    const bar = await p.locator(".mz-mctrl .mz-prog").boundingBox();
    await drag(bar.x + bar.width / 2, bar.y + bar.height / 2, bar.y + 320);
    await p.waitForTimeout(400);
    assert.equal(await isOpen(), true, "拖進度條不該收合");
    await drag(cover.x + cover.width / 2, cover.y + 40, cover.y + 400);
    await p.waitForFunction(() => !document.body.classList.contains("mz-sheet-open"));
  }],
  ["手機長清單：快速捲動把手、回到最上面、正在播放，手機不顯示容量", {
    options:phone,
    songs:Array.from({length:60}, (_, i) => ({ ...tracks[i % tracks.length], id:"s"+i, name:"s"+i+".wav", title:"長清單 "+(i+1), trackNo:i+1, folder:"A 第一輯" })),
  }, async ({p}) => {
    await row(p,"s1").click();
    await waitForPlaying(p,"s1");
    await p.mouse.wheel(0, 2600);
    await p.locator(".mz-aid-btn").filter({hasText:"回到最上面"}).waitFor({ state:"visible" });
    await p.waitForFunction(() => document.querySelector(".mz-fs")?.classList.contains("show"));
    // 按住把手拖到最下面：最後一首要出現在畫面上
    const fs = await p.locator(".mz-fs").boundingBox();
    await p.mouse.move(fs.x + fs.width / 2, fs.y + 10);
    await p.mouse.down();
    await p.mouse.move(fs.x + fs.width / 2, fs.y + fs.height + 40, { steps:6 });
    assert.match(await p.locator(".mz-fs-bubble").innerText(), /第 60 首/);
    await p.mouse.up();
    const last = await row(p,"s59").boundingBox();
    assert.ok(last && last.y < 844 && last.y + last.height > 0, "拖到底後最後一首應該在畫面上");
    await p.locator(".mz-aid-btn").filter({hasText:"回到最上面"}).click();
    await p.waitForFunction(() => document.querySelector("#music-zone").getBoundingClientRect().top >= -20);
    // 等「回到最上面」的平滑捲動停下來再往下捲
    await p.waitForFunction(() => new Promise(done => { const y = scrollY; setTimeout(() => done(scrollY === y), 200); }));
    await p.mouse.wheel(0, 2600);
    await p.locator(".mz-aid-now").click();
    await p.waitForFunction(() => { const r = document.querySelector('.mz-row[data-track-id="s1"]')?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; });
    // 正在聽的那首在畫面上、也不在深處時，兩顆按鈕都收起來
    await p.locator(".mz-list-aids").waitFor({ state:"hidden" });
    await p.locator(".mz-nav-btn").filter({hasText:"更新紀錄"}).click();
    assert.doesNotMatch(await p.locator(".mz-meta").textContent(), /MB|GB|KB/);
  }],
  ["長清單：換到還沒載入的歌，按「正在播放」那一列也要變綠", {
    options:phone,
    songs:Array.from({length:150}, (_, i) => ({ ...tracks[i % tracks.length], id:"s"+i, name:"s"+i+".wav", title:"長清單 "+(i+1), trackNo:i+1, folder:"A 第一輯" })),
  }, async ({p}) => {
    await row(p,"s0").click();
    await waitForPlaying(p,"s0");
    // 清單只先載入前 100 首：一直按隨機播放，直到換到還沒載入的那段（每次約三分之一機會）
    let title = "長清單 1", id = "s0";
    for (let k = 0; k < 40 && await row(p,id).count() > 0; k++) {
      await p.locator('button[aria-label="隨機播放"]').first().click();
      await p.waitForFunction(prev => navigator.mediaSession.metadata?.title && navigator.mediaSession.metadata.title !== prev, title);
      title = await p.evaluate(() => navigator.mediaSession.metadata.title);
      id = "s" + (Number(title.replace("長清單 ", "")) - 1);
    }
    assert.equal(await row(p,id).count(), 0, "前提：正在播放的歌還沒載入（" + title + "）");
    await p.locator(".mz-aid-now").click();
    await p.waitForFunction(id => { const r = document.querySelector(`.mz-row[data-track-id="${id}"]`)?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; }, id);
    assert.equal(await row(p,id).evaluate(el => el.classList.contains("playing")), true, "跳過去的那首要變綠");
    assert.equal(await p.locator(".mz-row.playing").count(), 1, "只有一列是綠的");
  }],
  ["手機開著「正在播放」按返回鍵：只收起面板，不退出官網、歌繼續播", { options:phone }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.locator(".mz-dock-info").tap();
    await p.waitForFunction(() => document.body.classList.contains("mz-sheet-open"));
    await p.waitForTimeout(400);
    await p.evaluate(() => history.back());
    await p.waitForFunction(() => !document.body.classList.contains("mz-sheet-open"));
    assert.equal(await p.locator("#music-zone").isVisible(), true, "還在音樂區，沒有退出網站");
    assert.equal(await audioPaused(p), false, "收起面板後音樂繼續播");
  }],
  ["MV 載入中切到沒 MV 的歌：隱藏的影片框載好後立即停住，不會跟純音樂疊音", { mv:mvSongs }, async ({p}) => {
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await mvChip(p).click();
    await p.waitForTimeout(20); // 影片剛建框、還沒開始播就立刻從待播清單切到沒 MV 的第三首
    await p.locator(".mz-q-item").nth(2).click();
    await waitForPlaying(p,"c");
    await p.waitForTimeout(400);
    assert.equal(await audioPaused(p), false, "沒 MV 的歌照常播純音樂");
    const frame = await mvFrame(p);
    assert.ok(await frame.evaluate(() => window.calls.some(c => c[0] === "pauseVideo")), "切離 MV 後必須叫停隱藏的影片框");
    assert.notEqual(await frame.evaluate(() => state), 1, "隱藏的影片框不可處於播放狀態造成疊音");
    // 再模擬隱藏 iframe 遲來開始播放（緩衝完自動播）：收到 PLAYING 必須馬上再次叫停
    const beforePause = await frame.evaluate(() => window.calls.filter(c => c[0] === "pauseVideo").length);
    await frame.evaluate(() => { state = 1; tell("onStateChange", 1); });
    await frame.waitForFunction(n => window.calls.filter(c => c[0] === "pauseVideo").length > n && state !== 1, beforePause);
    assert.equal(await audioPaused(p), false, "叫停隱藏影片框不影響純音樂播放");
  }],
];

module.exports = async function testMusicBrowser() {
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  let browser;
  try {
    browser = await chromium.launch({channel:"chrome"}).catch(() => chromium.launch({channel:"msedge"}))
      .catch(() => chromium.launch());
    for (const [name, options, run] of cases) {
      let browserFixture;
      try {
        browserFixture = await fixture(browser, options);
        await run(browserFixture);
        assert.deepEqual(browserFixture.errors, []);
      } catch (error) {
        throw new Error("音樂區瀏覽器測試失敗："+name, {cause:error});
      } finally {
        await browserFixture?.ctx.close();
      }
    }
    console.log("PASS 私人音樂區瀏覽器回歸");
  } finally {
    await browser?.close();
    server.close();
  }
};
