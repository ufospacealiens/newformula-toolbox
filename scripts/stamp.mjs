// 在程式和樣式的網址後面加上內容代碼（?v=…），瀏覽器就能放心快取，內容一改就抓新的。
// 改過 api-credit.js、app.js、account.js、nf-ui.js、shop-*.js、chat*.js、nf-chat.js、levels.js、styles.css、shop.css、chat.css、heal.js、tools-core.js、font-chars.js 之後執行：node scripts/stamp.mjs
// 只檢查：node scripts/stamp.mjs --check
import fs from 'node:fs';
import { createHash } from 'node:crypto';

const PUB = new URL('../public/', import.meta.url), check = process.argv.includes('--check');
const load = (f) => fs.readFileSync(new URL(f, PUB), 'utf8');
// 維持既有 Windows 版代碼，並讓 LF 與 CRLF 的 checkout 算出同樣結果。
const ver = (text) => createHash('sha256').update(text.replace(/\r?\n/g, '\r\n')).digest('hex').slice(0, 8);
const stamp = (text, file, v) => text.replace(new RegExp('(?<![\\w-])' + file.replaceAll('.', '\\.') + '(\\?v=[0-9a-f]+)?(?=["\'])', 'g'), file + '?v=' + v);

let app = load('app.js'), html = load('index.html'), loginHtml = load('login.html'), music = load('music.js'), acct = load('account.js'), nfui = load('nf-ui.js'), shopFx = load('shop-fx.js'), nfBgm = load('nf-bgm.js');
let chat = load('chat.js'), chatAdmin = load('chat-admin.js'), stats = load('private-stats.js');
const all = () => app + html + loginHtml + music + acct + nfui + shopFx + nfBgm + chat + chatAdmin + stats;
const before = all();

const levelsVer = ver(load('levels.js'));
const shopItemsVer = ver(load('shop-items.js'));
const shopAudioVer = ver(load('shop-audio.js'));

shopFx = stamp(shopFx, 'shop-items.js', shopItemsVer);
shopFx = stamp(shopFx, 'shop-audio.js', shopAudioVer);
nfBgm = stamp(nfBgm, 'shop-audio.js', shopAudioVer);
const shopFxVer = ver(shopFx);

nfui = stamp(nfui, 'levels.js', levelsVer);
nfui = stamp(nfui, 'shop-items.js', shopItemsVer);
nfui = stamp(nfui, 'shop-audio.js', shopAudioVer);
nfui = stamp(nfui, 'shop-fx.js', shopFxVer);

acct = stamp(acct, 'levels.js', levelsVer);
acct = stamp(acct, 'shop-audio.js', shopAudioVer);
html = stamp(html, 'levels.js', levelsVer);
html = stamp(html, 'shop-items.js', shopItemsVer);
html = stamp(html, 'shop-audio.js', shopAudioVer);
html = stamp(html, 'shop-fx.js', shopFxVer);

const nfuiVer = ver(nfui);
acct = stamp(acct, 'nf-ui.js', nfuiVer);
html = stamp(html, 'nf-ui.js', nfuiVer);
const acctVer = ver(acct);
app = stamp(app, 'account.js', acctVer);
app = stamp(app, 'nf-ui.js', nfuiVer);
app = stamp(app, 'shop-audio.js', shopAudioVer);
html = stamp(html, 'account.js', acctVer);

const nfChatVer = ver(load('nf-chat.js'));
chat = stamp(stamp(stamp(chat, 'account.js', acctVer), 'nf-ui.js', nfuiVer), 'nf-chat.js', nfChatVer);
html = stamp(html, 'nf-chat.js', nfChatVer);
const chatVer = ver(chat);
chatAdmin = stamp(chatAdmin, 'chat.js', chatVer);
const chatAdminVer = ver(chatAdmin);
app = stamp(app, 'chat-admin.js', chatAdminVer);
stats = stamp(stats, 'chat-admin.js', chatAdminVer);
const creditVer = ver(load('api-credit.js'));
stats = stamp(stats, 'api-credit.js', creditVer);
const statsVer = ver(stats);
app = stamp(stamp(app, 'chat.js', chatVer), 'private-stats.js', statsVer);
html = stamp(html, 'chat.js', chatVer);

const engineVer = ver(load('music-engine.js'));
music = stamp(music, 'music-engine.js', engineVer);
music = stamp(music, 'music-mv.js', ver(load('music-mv.js')));
music = stamp(music, 'shop-audio.js', shopAudioVer);
for (const f of ['tools-core.js', 'font-chars.js']) { const v = ver(load(f)); app = stamp(app, f, v); html = stamp(html, f, v); }
app = stamp(app, 'home-guide.js', ver(load('home-guide.js')));
const musicVer = ver(music);
app = stamp(app, 'music.js', musicVer);
html = stamp(html, 'app.js', ver(app));
html = stamp(html, 'heal.js', ver(load('heal.js')));
const stylesVer = ver(load('styles.css'));
for (const css of ['styles.css', 'level-frame.css', 'shop-button.css', 'nf-chat.css', 'chat.css', 'shop.css']) {
  html = stamp(html, css, css === 'styles.css' ? stylesVer : ver(load(css)));
}
loginHtml = stamp(stamp(stamp(loginHtml, 'styles.css', stylesVer), 'login.css', ver(load('login.css'))), 'login.js', ver(load('login.js')));
const same = before === all();
// 上面漏列一個檔案，來過的人就會拿到自己留著的舊檔、整頁跑不起來（2026-12-23 首頁 nf-ui.js）：全部再核對一次。
const wrong = [...new Set([...all().matchAll(/(?<=["'\/])([\w-]+\.(?:js|css))\?v=([0-9a-f]+)/g)]
  .filter(([, file, v]) => v !== ver({ 'app.js': app, 'music.js': music, 'account.js': acct, 'nf-ui.js': nfui, 'shop-fx.js': shopFx, 'nf-bgm.js': nfBgm, 'chat.js': chat, 'chat-admin.js': chatAdmin, 'private-stats.js': stats }[file] ?? load(file))).map(([ref]) => ref))];
if (wrong.length) { console.log('FAIL 網址代碼不對，scripts/stamp.mjs 漏了：' + wrong.join('、')); process.exit(1); }
if (check) { console.log(same ? 'PASS 網址代碼正確' : 'FAIL 請執行 node scripts/stamp.mjs'); process.exit(same ? 0 : 1); }
fs.writeFileSync(new URL('shop-fx.js', PUB), shopFx);
fs.writeFileSync(new URL('nf-bgm.js', PUB), nfBgm);
fs.writeFileSync(new URL('nf-ui.js', PUB), nfui);
fs.writeFileSync(new URL('account.js', PUB), acct);
fs.writeFileSync(new URL('music.js', PUB), music);
fs.writeFileSync(new URL('chat.js', PUB), chat);
fs.writeFileSync(new URL('chat-admin.js', PUB), chatAdmin);
fs.writeFileSync(new URL('private-stats.js', PUB), stats);
fs.writeFileSync(new URL('app.js', PUB), app);
fs.writeFileSync(new URL('index.html', PUB), html);
fs.writeFileSync(new URL('login.html', PUB), loginHtml);
console.log(same ? '沒有變動' : '已更新網址代碼');
