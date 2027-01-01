// 音樂區的 MV：用 YouTube 官方嵌入播放器播影片。
// 直接和嵌入框互傳訊息控制播放，不載入 YouTube 的程式，網站的安全規則只要放行「嵌入框」。
// 一定要用 www.youtube.com（不是 youtube-nocookie）：登入過 YouTube 的瀏覽器才認得 Premium，不放廣告。
// 影片畫面鎖住，點了沒反應（怕誤觸，2026-12-23）：播放、拉進度、放大都用我們自己的按鈕。

const YT = 'https://www.youtube.com';
export const YT_LOGIN_URL = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F';
const ENDED = 0;
const PLAYING = 1;
const PAUSED = 2;
const BUFFERING = 3;

// 從網址或影片代碼取出 11 碼影片編號，認不出來回空字串
export function videoIdOf(text) {
  const s = String(text || '').trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  return /(?:[?&]v=|youtu\.be\/|\/(?:shorts|embed|live)\/)([\w-]{11})(?![\w-])/.exec(s)?.[1] || '';
}

// 下載來的歌有時會把來源影片的網址寫在檔案標籤裡（可能是一般文字或兩個位元組一個字）
export function videoIdInTags(bytes) {
  const text = new TextDecoder('latin1').decode(bytes).replaceAll('\0', '');
  return /youtube\.com\/watch\?v=([\w-]{11})(?![\w-])/.exec(text)?.[1] || '';
}

export class MvPlayer {
  static answerMs = 12000; // 這麼久都沒回話，當作連不上 YouTube
  static blockedMs = 5000; // 載好了卻沒開始播：瀏覽器擋自動播放，要使用者自己按

  // cb：onState()、onTime()、onEnded()、onBlocked()、onError(原因)
  constructor(stage, cb) {
    this.stage = stage;
    this.cb = cb;
    this.frame = null;
    this.answered = false;
    this.free = false;
    this.reset('');
    this.sizer = new ResizeObserver(() => this.fit());
    this.sizer.observe(stage);
    this.onMessage = (e) => this.receive(e);
    window.addEventListener('message', this.onMessage);
  }

  reset(id) {
    this.id = id;
    this.state = -1;
    this.started = false;
    this.time = 0;
    this.duration = 0;
    this.movedTo = -1;
    this.captionTicks = 40; // 約前十秒
    clearTimeout(this.watchTimer);
    this.lock();
  }

  // 平常鎖住。超過 5 秒沒有前進（廣告、瀏覽器擋自動播放）才放行，讓人按得到「略過」或播放；畫面一動就鎖回去
  lock() {
    clearTimeout(this.freeTimer);
    this.setFree(false);
    if (this.id && !this.paused && this.state !== ENDED) this.freeTimer = setTimeout(() => this.setFree(true), MvPlayer.blockedMs);
  }

  setFree(free) {
    if (free === this.free) return;
    this.free = free;
    this.stage.classList.toggle('free', free);
    this.fit();
  }

  fit() {
    if (!this.frame) return;
    const { clientWidth: w, clientHeight: h } = this.stage;
    if (!w || !h) return;
    // YouTube 不讓網站指定畫質，只看播放框多大：先排成 4K 的大小再縮回畫面上，它就會給最高畫質。
    // 手機排到 1080p 就好，螢幕本來就這麼多點，再高只是多耗流量和發燙
    const wide = Math.min(screen.width, screen.height) < 600 ? 1920 : 3840;
    // 放行時照原本大小，不然 YouTube 的按鈕會縮到看不見
    const k = this.free ? 1 : Math.max(1, wide / devicePixelRatio / Math.min(w, h * 16 / 9));
    Object.assign(this.frame.style, { width: w * k + 'px', height: h * k + 'px', transform: k > 1 ? `scale(${1 / k})` : '' });
  }

  get playing() { return this.state === PLAYING || this.state === BUFFERING; }

  load(id, start = 0) {
    this.reset(id);
    this.startAt = this.time = start;
    if (this.frame && this.answered) {
      this.send('loadVideoById', [id, start]);
    } else {
      this.open();
    }
    this.watch();
  }

  // 重新打開嵌入框（第一次、或登入 YouTube 之後要讓它重新認人）
  open() {
    this.frame?.remove();
    clearInterval(this.helloTimer);
    this.answered = false;
    const url = new URL('/embed/' + this.id, YT);
    const params = { enablejsapi: 1, autoplay: 1, playsinline: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, iv_load_policy: 3, start: Math.floor(this.startAt || 0), origin: location.origin };
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const frame = document.createElement('iframe');
    frame.title = 'MV';
    frame.tabIndex = -1;
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.referrerPolicy = 'strict-origin-when-cross-origin'; // YouTube 要看得到是哪個網站嵌入的
    frame.src = url.toString();
    this.frame = frame;
    this.stage.prepend(frame);
    this.fit();
    const hello = () => this.post({ event: 'listening', id: 'nf-mv', channel: 'widget' });
    frame.onload = hello;
    this.helloTimer = setInterval(hello, 400);
  }

  reopen() {
    if (!this.id) return;
    const at = this.time;
    const id = this.id;
    this.reset(id);
    this.startAt = this.time = at;
    this.open();
    this.watch();
  }

  watch() {
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => {
      if (this.started) return;
      if (!this.answered) this.cb.onError('offline');
      else if (!this.playing) this.cb.onBlocked();
    }, this.answered ? MvPlayer.blockedMs : MvPlayer.answerMs);
  }

  post(message) { this.frame?.contentWindow?.postMessage(JSON.stringify(message), YT); }
  send(func, args = []) { this.post({ event: 'command', func, args, id: 'nf-mv', channel: 'widget' }); }

  play() {
    this.send('playVideo');
    if (!this.started) this.watch(); // 還是沒動的話，再提醒一次要點影片
  }
  pause() { this.send('pauseVideo'); }
  standby() {
    this.reset('');
    this.send('pauseVideo');
  }
  seek(sec) { this.time = sec; this.send('seekTo', [sec, true]); }

  close() {
    this.reset('');
    clearInterval(this.helloTimer);
    this.frame?.remove();
    this.frame = null;
    this.answered = false;
  }

  destroy() {
    this.close();
    this.sizer.disconnect();
    window.removeEventListener('message', this.onMessage);
  }

  receive(e) {
    if (e.origin !== YT || !this.frame || e.source !== this.frame.contentWindow) return;
    let data;
    try { data = JSON.parse(e.data); } catch { return; }
    if (!this.answered) {
      this.answered = true;
      clearInterval(this.helloTimer);
      for (const name of ['onStateChange', 'onError']) this.send('addEventListener', [name]);
      this.send('unMute');
      this.send('setVolume', [100]);
      if (!this.id) { this.send('pauseVideo'); return; }
      if (!this.started) this.watch();
    }
    if (!this.id) {
      const st = data.event === 'onStateChange' ? Number(data.info) : Number(data.info?.playerState);
      if (st === PLAYING || st === BUFFERING) this.send('pauseVideo');
      return;
    }
    if (data.event === 'onError') { this.cb.onError(Number(data.info) || 0); return; }
    if (data.event === 'onStateChange') { this.setState(Number(data.info)); return; }
    const info = data.info;
    if (!info || typeof info !== 'object') return;
    if (info.videoData?.video_id && info.videoData.video_id !== this.id) return; // 上一支影片晚到的訊息
    if (Number(info.duration) > 0) this.duration = Number(info.duration);
    // 從中間開始播時，YouTube 會先報一次 0 秒，不理它，進度條才不會閃回開頭
    if (Number.isFinite(info.currentTime) && this.started && (info.currentTime || !this.startAt)) this.time = info.currentTime;
    if (Number.isFinite(info.playerState)) this.setState(info.playerState);
    if (this.started && Number.isFinite(info.currentTime) && info.currentTime !== this.movedTo) {
      this.movedTo = info.currentTime;
      this.captionTicks--;
      this.lock();
    }
    // 有些影片會自己跑出字幕，畫面鎖住就關不掉：預設關閉。字幕開播後才載入、早晚不一定，所以剛開始多送幾次
    if (this.started && this.captionTicks > 0) this.send('unloadModule', ['captions']);
    if (this.started) this.cb.onTime();
  }

  setState(state) {
    if (state === this.state) return;
    // 換影片時，上一支的「播完」可能晚到：這支還沒開始播就不算
    if (state === ENDED && !this.started) return;
    this.state = state;
    if (state === PLAYING && !this.started) {
      this.started = true;
      clearTimeout(this.watchTimer);
    }
    if (!this.free) this.lock();
    this.cb.onState();
    if (state === ENDED) this.cb.onEnded();
  }

  get paused() { return this.state === PAUSED; }
  get buffering() { return this.state === BUFFERING; }
}
