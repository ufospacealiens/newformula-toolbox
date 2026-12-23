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
].map(([id,title,folder],i)=>({id,name:title+".wav",title,artist:"測試歌手 "+(i%3),album:folder,folder,trackNo:i+1,size:384044,duration:12,ext:"WAV",streamUrl:"/api/music/stream/"+id,lyricsUrl:id==="a"?"/api/music/lyrics/a":"",addedAt:Date.now()}));

async function fixture(browser, { options = {}, songs = tracks, start = [], overrides = {}, prefs, expiredStatus = false } = {}) {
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
    if (urlPath === "/api/music/status") return route.fulfill({status:expiredStatus ? 401 : 200, json:{}});
    if(urlPath==="/api/music/library"){
      const reply=libraryReplies.shift();
      if(reply==="abort") return route.abort("internetdisconnected");
      if(reply==="502") return route.fulfill({status:502,body:"Bad Gateway"});
      if(reply==="401") return route.fulfill({status:401,json:{error:"locked"}});
      return route.fulfill({status:200,json:{configured:true,region:"au",provider:"pcloud",tracks:Array.isArray(reply) ? reply : songs}});
    }
    if(urlPath==="/api/music/lyrics/a") return route.fulfill({status:200,contentType:"text/plain; charset=utf-8",body:"[00:00.00]測試歌詞甲\n[00:05.00]第二行"});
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

const cases = [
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
    await p.locator(".mz-rtab-queue").click();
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
    await p.locator(".mz-rtab-queue").click();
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
    await p.locator(".mz-rtab-row .mz-mix-chip").waitFor({ state:"visible", timeout:3000 });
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
