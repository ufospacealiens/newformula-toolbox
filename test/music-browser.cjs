const assert = require("node:assert/strict");
const { chromium, devices } = require("playwright-core");
const { createServer } = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const site = path.join(__dirname,"..","public");
const originalCsp = fs.readFileSync(path.join(site,"_headers"),"utf8")
  .split(/\r?\n/).find(line => line.trimStart().toLowerCase().startsWith("content-security-policy:")).split(": ").slice(1).join(": ");
const contentTypes = { ".html":"text/html; charset=utf-8", ".js":"application/javascript", ".css":"text/css", ".txt":"text/plain; charset=utf-8", ".json":"application/json", ".woff2":"font/woff2" };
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
  ["a","焦點甲 龘麤驫","第一輯"], ["b","焦點乙","第一輯"], ["c","另外一首","另外一輯"],
  ["d","第四首","另外一輯"],["e","第五首","另外一輯"], ["f","第六首","另外一輯"]
].map(([id,title,folder],i)=>({id,name:title+".wav",title,artist:"測試歌手 "+(i%3),album:folder,folder,size:384044,duration:12,ext:"WAV",streamUrl:"/api/music/stream/"+id,lyricsUrl:id==="a"?"/api/music/lyrics/a":"",addedAt:Date.now()}));

async function fixture(browser, { options = {}, songs = tracks, start = [], overrides = {}, prefs } = {}) {
  const ctx=await browser.newContext(options);
  const media=[];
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
    if(urlPath==="/api/music/library"){
      const reply=libraryReplies.shift();
      if(reply==="abort") return route.abort("internetdisconnected");
      if(reply==="502") return route.fulfill({status:502,body:"Bad Gateway"});
      if(reply==="401") return route.fulfill({status:401,json:{error:"locked"}});
      return route.fulfill({status:200,json:{configured:true,region:"au",provider:"pcloud",tracks:songs}});
    }
    if(urlPath==="/api/music/lyrics/a") return route.fulfill({status:200,contentType:"text/plain; charset=utf-8",body:"[00:00.00]測試歌詞甲\n[00:05.00]第二行"});
    if(urlPath.startsWith("/api/music/stream/")){
      const id=urlPath.split("/").at(-1);
      const cfg=overrides[id]||{};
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
    return route.fulfill({status:200,json:{}});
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
  return {p,ctx,origin,media,fonts,errors};
}

const row = (page, id) => page.locator(`.mz-row[data-track-id="${id}"]`);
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

const cases = [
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
      && document.querySelector(".mz-st-err")?.textContent.includes("換一首"), null, {timeout:15000});
    assert.equal(await p.evaluate(() => navigator.mediaSession.playbackState), "paused");
  }],
  ["兩首搜尋結果原樣還原，不預載，補字不傳私人名稱", {}, async ({p,media,fonts}) => {
    await p.locator(".mz-search").fill("焦點");
    await p.waitForFunction(() => document.querySelectorAll(".mz-row").length === 2);
    await row(p,"a").click();
    await waitForPlaying(p,"a");
    await p.getByText("下一首已預載", {exact:true}).waitFor();
    await p.locator(".mz-rtab-lyrics").click();
    await p.getByText("第二行", {exact:true}).click();
    await pause(p);
    const beforeReload = media.length;
    await p.reload();
    await row(p,"a").waitFor();
    await p.locator(".mz-rtab-queue").click();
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
