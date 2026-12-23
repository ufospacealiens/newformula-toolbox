# 新配方的工具箱

官網：https://newformula.pages.dev/ （Cloudflare Pages，程式碼推到 main 就更新）

## 接力紀錄（最新在上）

- **2026-12-23｜Claude｜音樂區：MV 開關、拿掉音量條**
  - 音量條、喇叭鍵、M 靜音鍵都拿掉，音量固定 100%；讀設定時會丟掉以前記住的 `volume`、`muted`，不可再加回來，否則有人會卡在小聲。
  - MV 用 YouTube 官方嵌入框（`public/music-mv.js`），直接互傳訊息控制，不載入 YouTube 的程式；安全規則只放行 `frame-src https://www.youtube.com`。要用 www.youtube.com，不可換成 youtube-nocookie，否則登入過的 Premium 不算數。
  - 影片框固定放在右欄裡，位置和大小只靠 `#music-zone` 的 `data-mv`（`mid` 中間歌單、`side` 挑歌時縮到右邊、`big` 整頁、`phone` 手機面板）換樣式。**不可搬動 iframe**，一搬就重新載入。
  - 哪首配哪支影片存在私人儲存空間 `_music/mv/`：`map.json`（先配好的）、`alt-0～15.json`（換一支的清單）、`mine-*.json`（自己換過的，優先）。讀寫走 `/api/music/mv`，要登入音樂區。
  - 開著 MV 不混音；沒影片或影片打不開就播音樂；離開音樂區自動接回音樂。
  - 測真的 YouTube 要用正式網址的身分（本機網址一律回錯誤 150），而且要用一般瀏覽器身分，機器人身分跳秒數會一直轉圈。
- **2026-12-23｜Claude｜音樂區：改成直接下載、聽過的暫存 30 天**
  - `lib/music-direct.js`：請 pCloud 把檔案包成不壓縮的 zip 直接傳回來，只看檔頭，剩下交給 Cloudflare 自己搬進暫存區，再從暫存區分段播。只跟一台主機說話，沒有「位址對不上」的問題；下面那條「換新連結」的做法留著當備援。
  - **整首歌不可以用程式一段一段搬**：第一版這樣做，連續播幾十首就超過免費運算額度（錯誤 1102），上線後量到、當天退回重做。改這裡要在 Cloudflare 上連續量 200 首以上，本機測試看不出來。
  - 走哪條路看回應標頭 `X-Music-Source`：`cache`（暫存）、`direct`（剛下載）、`pass`（暫存不能用，直接送）、`link`（舊的連結備援）。
- **2026-12-23｜Claude｜音樂區：播放紅字修好、斷線自動接回**
  - 原因：pCloud 的播放連結只認來要連結的網路位址，Cloudflare 每次對外的位址不固定，對不上就回 410。`lib/music-server.js` 的 `openCloudFile` 改成被拒絕就換新連結，最多五輪，第二輪起同時要兩條，每條的幾台主機同時試；不同請求不共用等待中的連結。
  - 失敗原因看回應標頭 `X-Music-Retries`（重試次數）、`X-Music-Retry-Reason`（最後一次的原因）；真的失敗時內容有 `tries`。
  - `public/music.js`：播到一半斷線或卡住，從原秒數接回；歌在雲端換過編號會自動更新歌單改播新的；背景分析抓下來的整首歌留著當備援。
  - 畫面：等待時圈圈繞著播放鍵、失敗時播放鍵變紅色重試鍵（主意大師選 A），取代左邊的紅字。狀態寫在 `.mz-dock`、`.mz-right` 的 `data-link`。
- **2026-12-23｜Claude｜手機返回鍵、LINE、連不上的提示**
  - 返回鍵一次只退一層（`nf-ui.js` 的 `guardBack`，測試 `test/back-browser.mjs`）；從 LINE 打開自動換到手機的瀏覽器（`outsideLine`）。
  - 每次問完 `/api/game/me` 都要叫 `noteMe(回答, 再問一次)`：出錯時名字留著變淡、寫「連線中」、自己重試，不會叫已經登入的人再登入（測試 `test/offline-browser.mjs`，官網和四款一起測）。
  - 象棋、德州、狼人殺的字型由 `scripts/build-game-fonts.mjs` 產生；遊戲文字大改時重跑。
- **2026-12-23｜Claude｜禮包收進金幣框、四款挑桌子頁也有聊天**
  - 遊戲區的「每日禮包」只留圖案，收在金幣框右邊，還沒領就發光加紅點；帳號視窗多一列，七個點看領到第幾天，點了打開原本的禮包視窗。測試在 `test/gift-browser.mjs`。
- **2026-12-23｜Claude｜四款遊戲裡也能聊天、手機點工具上方不再閃**
  - 聊天視窗拆成共用的 `public/nf-chat.js`、`public/nf-chat.css`（官網是本尊，四款遊戲是複本，`scripts/check-shared.mjs` 核對）；`public/chat.js` 只剩官網的卡片和窄條。改了視窗要把遊戲 `nf-chat-game.js`、`index.html` 裡的 `?v=` 一起換。
  - 聊天通行證改由 `lib/game-server.js` 發（`/api/game/chat/enter`、`/api/game/chat/peek`），舊網址 `/api/chat/*` 照樣能用。
  - 狀態列閃一下：iOS 26 的 Safari 會拿最上面 4 像素的固定圖層去染狀態列，視窗背後的暗幕改從 6 像素開始（只在 iOS）。
- **2026-12-23｜Claude｜手機版修復、聊天大廳第二輪、商店招牌上線**
  - 手機點工具、遊戲看不到說明：聊天大廳第一次上線時，`chat.css` 的 `.side > .panel` 蓋掉手機版的設定，已限定只在寬度超過 720 才套用，並加了手機測試。
  - 聊天大廳：@ 標記線上的人、被標記亮紅點、官方認證盾牌、幾個人正在玩、大廳管理（拿掉大頭貼、重設名字、找人）、紀錄滿 30 天真的刪。
  - 名字全站不能重複（`lib/game-server.js`，四款遊戲同步）；商店招牌一亮一滅；四款遊戲版號更新。
- **2026-12-22｜Claude｜聊天大廳上線**
  - 遊戲區加「聊天大廳」：電腦在右欄最上面，手機是帳號列下面一條；要登入才能聊。伺服器是私人專案 `newformula-chat`，見下面「聊天大廳」。

- **2026-12-20｜Claude｜名字 6 個字＋測試對手**
  - 共用名稱最多 6 個字（中英數都算 1 個，超過的切掉、不用「…」）；以前取的長名字登入時跳出來免費改短，不算改名次數。
  - 測試入口加「測試對手」（見下面「測試入口」）；四款遊戲 0.10.3／0.4.5／0.4.4／0.5.4 同步上線。

- **2026-12-18｜Claude｜遊戲區修正上線＋測試資料庫**
  - 接手 ChatGPT 的 21 項遊戲區修正，接上最新官網後發布（四款遊戲 0.10.1／0.4.1／0.4.1／0.5.1）；正式 D1 先跑 `schema/game.sql` 才部署。
  - 新增測試資料庫 `newformula-game-test` 和預覽站專用的測試入口，用法見下面「測試入口」。

- **2026-12-18｜Claude｜下載說明上線**
  - 每個下載工具的說明牌下面加「下載時跳出警告？看這裡」，點開是三步驟圖解（Chrome「下載可疑檔案」／Edge「保留」→ Windows「其他資訊」→「仍要執行」）。使用者定為固定規則，見下面「給 AI 助手」。

- **2026-12-11｜ChatGPT｜遊戲區正式發布**
  - 四款遊戲同步升級，加入共用等級、大頭貼與商店入口。先完成正式 D1 新表，再依序部署遊戲，最後更新官網遊戲區。

- **2026-12-12｜ChatGPT｜等級、大頭貼與登入資料檢查**
  - 修正午夜前後補分的每日上限、大頭貼上傳容量與拍照資訊、並行換圖和版本快取。等級資料表由核准後的資料庫更新建立，登入和錢包可在該表缺少時繼續使用。
  - 驗證：本機資料庫與瀏覽器回歸通過。使用者已授權正式發布與推送本公開儲存庫。ChatGPT 於上線前建立並確認三張共用資料表，完成四款遊戲驗證後再發布官網。

- **2026-12-22｜Claude｜揪旅（JoTrip）上線，放在工具箱 01**
  - 主意大師要強推，排第一；其他工具順序不變，往後一格。程式在私人儲存庫 `trip-planner`，是另一個 Cloudflare Worker。
  - 揪旅用同一個 Google 帳號認人：`lib/game-server.js` 的 `GAMES` 加了兩個網址（四款遊戲的 `src/account.js` 已同步）。隱私權說明補上揪旅會記的資料。
  - 同一天換網址：`jotrip.pages.dev`（預覽 `preview.jotrip.pages.dev`），舊網址會自動轉。`GAMES`、`tools.txt` 已改。
  - 1.1.0：揪旅的照片存到主意大師的 Google 雲端硬碟，隱私權說明跟著改。

## 自己改文字、新增工具

打開 `public/tools.txt`，按鉛筆圖示編輯。一個工具一段，段落之間空一行，欄位說明寫在檔案最上面。
新工具的圖示放進 `public/icons/`，用 192×192 的 WebP 或 PNG（WebP 小很多，比較快）。
**換圖示要用新的檔名**（例如 `xxx-2.webp`），再改清單裡的「圖示」：瀏覽器會把圖片記住一天，同一個檔名換了內容，大家還是會看到舊圖。

## 上傳新版軟體

| 工具 | 怎麼更新 |
|---|---|
| 遊戲時光管理器 | 照平常一鍵發布。官網會讀它的線上更新清單，約 5 分鐘內跟上 |
| 其他公開的 PC 軟體 | 在 GitHub 的 Releases 新增一版，標籤填 `代號-版本`，例如 `app-1.0.0`，把 EXE 拖進去。發布後「更新下載檔」流程會自動改好 `public/releases.json` |
| 私人軟體 | 見下面「私人下載」 |

## 私人下載（有密碼才看得到）

還不想公開的軟體放這裡。外人只看到頁尾一個小鎖頭；輸入密碼後，私人軟體接在工具格最後面，標「私人」。
**私人軟體不能放進這個儲存庫或 GitHub Releases**（都是公開的），名稱也不能寫進公開的 `tools.txt`。

- 檔案和清單放在 Cloudflare R2 的私人儲存空間 `newformula-private`（不要開公開網址）：
  - `tools.txt`：私人軟體清單，格式和公開的一樣，多一個「檔案：檔名.exe」；大小會自動讀檔案
  - 各軟體的 EXE，直接放最上層，例如 `App.exe`
- Cloudflare → Workers & Pages → newformula → 設定（正式版和預覽版都要）：
  - 綁定 R2 儲存空間，變數名稱 `PRIVATE`
  - 機密變數 `PRIVATE_PASSWORD`：密碼，只有本人設定。換密碼後所有人都要重新輸入
- 換新版：R2 → `newformula-private` → 上傳新的 EXE 蓋掉舊的 → 下載 `tools.txt` 改版本和日期再上傳回去
- 要公開某個軟體：**EXE 不用搬**。把它那一段從私人 `tools.txt` 移到公開的 `tools.txt`（保留「檔案」那一行），就不用密碼也能下載；`test.mjs` 會自動放行（它是到私人 `tools.txt` 讀名單來檢查的，公開檔案裡不寫私人軟體的名字）
- 解鎖一次 30 天有效；同一個 IP 打錯 5 次要等 10 分鐘

## 遊戲區帳號（登入、金幣、每日禮包、救濟金）

只在「遊戲區」分頁出現。用 Google 帳號登入，只記名字，不記 email；不需要任何密碼或金鑰。

- 規則（使用者 2026-11-26 決定）：新帳號 1,000 金幣，所有遊戲共用；不能儲值、不能換錢、玩家之間不能送金幣。
  - 每日禮包 7 天一輪：100、150、200、250、300、400、1,000；漏領不會重來，台灣時間半夜 12 點換日。登入的人進到遊戲區（或打開吹牛骰子首頁）就自動領，不用按；見面禮也自動打開。
  - 救濟金平常看不到：金幣不到 100 才出現，補到 500，每個帳號一生只能領一次。
  - 改名：第一次免費，之後每次使用一張改名卡（無 7 天限制）。
- 金幣存在 Cloudflare D1 資料庫 `newformula-game`（表格見 `schema/game.sql`），每一筆進出都記在 `coin_log`。
- Cloudflare → Workers & Pages → newformula → 設定 → 繫結（正式版和預覽版都要）：D1 資料庫，變數名稱 `GAME_DB`。
- Google 登入的「用戶端 ID」寫在 `lib/game-server.js` 的 `CLIENT_ID`（會出現在登入網址裡，不是密碼）。Google Cloud 的 OAuth 用戶端「已授權的重新導向 URI」要加入每個網址的 `/login`，例如 `https://newformula.pages.dev/login`、`https://v1.newformula.pages.dev/login`（Cloudflare 會把 `/login.html` 自動改成 `/login`）。
- Google 登入設定在 Google Cloud 專案 `newformula-game` → Google Auth Platform（應用程式名稱「新配方的遊戲區」，用戶端「新配方官網」）。品牌頁的隱私權政策連結是 `https://newformula.pages.dev/privacy`（`public/privacy.html`），改登入要記的資料時要一起改這一頁。
- 還沒設定好資料庫或用戶端 ID 時，登入那一條不會顯示，網站其他部分照常。
- **帳號只登一次**：官網是登入中心。遊戲區的「開始遊玩」和遊戲裡的「登入」都經過 `/api/game/pass?to=遊戲代號`：官網已登入就發一張 1 分鐘、只能用一次的通行證（表格 `tickets`）帶到遊戲的 `/api/game/ticket`；還沒登入就先 Google 登入再帶過去。可以帶過去的遊戲網址寫在 `lib/game-server.js` 的 `GAMES`，遊戲代號也要加進 `public/account.js` 的 `PASS_GAMES`。登入狀態 60 天，剩不到 30 天時有回來就自動延長。
- 其他遊戲（例如吹牛骰子）要用同一個 `newformula-game` 資料庫，玩家用 `g:` 加 Google 帳號編號辨認，才會是同一個錢包。

## 聊天大廳

- 畫面：`public/chat.js`（卡片、聊天視窗、揪團）、`public/chat-admin.js`（管理、用量）、`public/chat.css`。伺服器和規則在私人專案 `newformula-chat`。
- 通行證：`functions/api/chat/[kind].js`（登入的人）、`functions/api/private/chat.js`（輸入過私人區密碼的人），共用 `lib/chat-pass.js`。
- 管理：先按頁尾鎖頭輸入密碼，聊天視窗右上角會出現「管理」，數據面板也有「打開大廳管理」。
- 揪團的遊戲或金幣選項要改時，`public/chat.js` 的 `CHAT_GAMES` 和 `newformula-chat/src/rules.js` 的 `GAMES` 一起改。
- 放聊天內容的地方都要有 `data-private-content`，不然字會被送去 Google 補字型。
- 大廳只接受正式站，預覽站看得到樣子但不能聊。聊天伺服器的網址寫在 `CHAT_HOST`，換網址時 `public/_headers` 的 `connect-src` 也要改。
- 測試：`node test/chat-browser.mjs`（隔壁要有 `newformula-chat`）。

## 換一台電腦或手機操作

什麼都不用安裝，用瀏覽器登入 GitHub 帳號 `ufospacealiens` 就可以。

1. **改文字、加工具**：打開 `public/tools.txt` → 鉛筆圖示 → 改好 → Commit changes。選 `main` 約一分鐘後正式網址就更新；想先看就改在 `v1` 分支，看 https://v1.newformula.pages.dev/ 。
2. **上傳公開 PC 軟體新版**：Releases → Draft a new release → 標籤填 `代號-版本` → 拖入 EXE → Publish release。官網會自動跟上。私人軟體見「私人下載」。
3. **遊戲時光管理器**：要在有「一鍵發布」的那台電腦操作。
4. **請 AI 修改**：在 claude.ai/code 選這個儲存庫（第一次要授權 GitHub），或把這個儲存庫的網址給其他 AI，請它先讀這份說明。
5. **改壞了要退回**：Cloudflare → Workers & Pages → newformula → Deployments → 選前一個正式版本 → Rollback。

需要的帳號：GitHub（改內容）、Cloudflare（只有退回或改設定時才需要）。密碼和驗證碼只由本人輸入。

## 測試入口（給 AI 測試員，2026-12-18 使用者同意）

- 四款遊戲的**預覽站**（`<遊戲>-preview.gametime-library-f5948618.workers.dev`）接的是**測試資料庫 `newformula-game-test`**，跟正式玩家的金幣完全分開，所以預覽站可以開下注桌、測金幣。
- 測試入口要兩道鎖都過才打得開：預覽站設定 `TEST_MODE=on`，而且資料庫裡有 `test_db_marker` 表。**正式站和正式資料庫都不能加這兩樣**（測試會檢查）。
- **最簡單：打開按鈕頁** `<遊戲預覽站>/api/game/test/panel`（例如 https://liar-dice-preview.gametime-library-f5948618.workers.dev/api/game/test/panel ），直接按「登入」「設定金幣」「重來」，不用打指令。每款遊戲網址不同、要各自登入一次。
- 也可以在遊戲預覽站的瀏覽器主控台執行（測試帳號 1～20，兩個瀏覽器用不同號碼就能一起玩）：
  - 登入：`await fetch('/api/game/test/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tester: 1 }) }); location.reload();`
  - 設定金幣：`await fetch('/api/game/test/coins', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ coins: 50 }) });`（0～10,000,000）
  - 重來：`await fetch('/api/game/test/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: true }) });`（救濟金、免費改名恢復；`items: true` 連買過的東西也清掉）
- **測試對手（2026-12-20）**：自己用測試員 1～10 坐進金幣桌（或開金幣房），在按鈕頁「4. 測試對手」輸入房號、選幾位，測試員 11～20 就會坐進來自己玩，真的扣底注、真的派彩（只在測試資料庫）。真人離開後它們也會離座。11～20 號留給測試對手用，自己不要登入這幾號。主控台寫法：`await fetch('/api/game/test/bot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '0101', count: 1 }) });`
- 官網的預覽站（Pages）目前還接正式資料庫，沒有測試入口；要測商店畫面，在遊戲預覽站裡測。
- 測試資料庫的表：正式資料庫的表結構＋商店 4 張表＋ `test_db_marker`。正式資料庫加了新表時，也要在測試資料庫跑一次（`npx wrangler d1 execute newformula-game-test --remote --file schema/game.sql`）。

## 給 AI 助手

- 有權限時，先讀私人儲存庫 `ufospacealiens/00-start-here`（所有專案的總覽和合作方式）。
- 使用者用繁體中文溝通，非工程背景，請用白話說明。
- 修改先開新分支給預覽網址看，使用者說「發布」才合併到 main。
- 第一次執行測試前先跑 `npm ci`。瀏覽器回歸使用本機 Chrome 或 Edge，也可用 `npx playwright-core install chromium` 安裝測試用 Chromium。
- 推送前執行 `node scripts/stamp.mjs`、`node scripts/stamp.mjs --check` 和 `node test.mjs`，測試必須通過。
- 速度：字型只帶用到的字（`public/fonts/`，文字大改時執行 `node scripts/build-fonts.mjs` 再 `stamp.mjs`）；新出現的字網頁會自動補。所有檔案一起下載，不要改回一個等一個，也不要在 `index.html` 加外部字型或外部程式。
- 這個儲存庫是公開的：不可放金鑰、個人資料、交易紀錄、任何軟體的原始碼，也不可放私人軟體的名稱或檔案（測試會檢查）。
- 外觀已定案：裝備欄、復古掌機配色、掌機工具箱標誌、思源黑體加像素編號、右上角螺帽球。要改外觀先問使用者。
- 下載工具一律標「PC 下載」（橘紅、電腦圖示，說明牌標「PC 版」），網頁工具標「網頁版」（藍、地球圖示）。手機看 PC 軟體時要提醒不能安裝。
- **固定規則（使用者 2026-12-18）：每一個能下載檔案的地方，下面都要有「下載時跳出警告？看這裡」說明**，教朋友 Chrome／Edge 和 Windows 跳警告時怎麼繼續（三步驟圖：`public/dl-step-1～3.svg`）。工具箱說明牌只要類型寫「下載」（公開、私人都一樣）就會自動出現，不用另外加；以後在別的地方放下載檔（新頁面、遊戲、私人區），也要接上同一個說明視窗（`index.html` 的 `dl-dlg`）。發布前 `test/download-help-browser.mjs` 會逐一檢查清單裡每個下載工具。
- 左下角作者連到 YouTube：https://www.youtube.com/@新配方
- 預設不選任何工具，右邊顯示介紹（`index.html` 的「介紹」那一段）；點空白處、按 Esc、點標誌都會回到介紹。手機的介紹放在工具格下面。
- 手機順暢：動畫只動位置和透明度；說明牌先準備內容再滑出，可往下拉關閉；不要加一直重畫的動畫，高度用 `svh` 不用 `dvh`。
- 說明牌不顯示「這一版更新了什麼」（使用者 2026-11-25 決定），不要加回。
- 遊戲區帳號（使用者 2026-12-10 決定）：右上角是「圓圈＋名字＋小箭頭」，名字太長顯示「…」，手機只留圓圈；帳號視窗平常只看名字，按「改名」才出現輸入框；說明寫「所有遊戲共用」，不寫幾款；領獎音效（領禮包、救濟金動畫的聲音）一定要有，不放開關。
- **2026-12-11｜等級、大頭貼與商店入口（整修中）（`feat/level-avatar` 分支，尚未發布）**：
  - 新增全區共用 1～10 級籌碼框（LV.9 桂葉、LV.10 皇冠＋桂葉）、帳號視窗經驗進度條與今日上限顯示（每日上限 150 分，四款遊戲共用，台灣時間半夜 12 點換日）、升級慶祝畫面（四款遊戲新局開始前自動收起不擋操作）。
  - 新增自訂大頭貼上傳（圓形裁切縮放、去除 EXIF／GPS，存於 D1 並以隨機網址提供，不暴露帳號編號；沒上傳時顯示首字固定色塊）。
  - 官網遊戲區與四款遊戲大廳新增「商店」霓虹按鈕（目前點開顯示「整修中」彈窗）。
  - 資料庫新增 `player_levels`、`xp_log`、`player_avatars` 三張表（定義見 `schema/level-avatar.sql`，使用者已同意新增這三張表，由 ChatGPT 在正式發布前新增並確認）。
  - 修改前先抓 main 最新的檔案再改，不要用舊檔案整份上傳，會蓋掉別人的修改。
- 不使用寶貝球或其他遊戲的圖案。
- 大型檔案放 Releases，不放進儲存庫（Cloudflare Pages 單檔上限 25 MB）。

| 檔案 | 用途 |
|---|---|
| `public/tools.txt` | 工具清單 |
| `public/tools-core.js` | 讀清單、合併版本（網頁、Function、測試共用） |
| `public/app.js`、`styles.css`、`index.html` | 畫面 |
| `scripts/build-fonts.mjs`、`scripts/stamp.mjs` | 產生精簡字型、更新快取代碼 |
| `functions/api/live.js` | 讀軟體的線上更新清單 |
| `functions/api/private/[[path]].js` | 私人下載：檢查密碼、給清單和檔案 |
| `lib/game-server.js`、`functions/api/game/[[path]].js` | 遊戲區帳號：Google 登入、金幣、每日禮包、救濟金 |
| `public/account.js`、`public/login.html`、`public/login.js` | 遊戲區帳號的畫面和動畫、Google 登入完回來的那一頁 |
| `public/levels.js`、`public/shop-items.js`、`public/shop-audio.js`、`public/shop-fx.js`、`public/nf-ui.js`、`public/level-frame.css`、`public/shop-button.css`、`public/shop.css` | 等級籌碼框、升級慶祝、大頭貼顯示、共用商店與我的收藏、名牌稱號、登場動畫與互動道具共用元件 |
| `scripts/check-shared.mjs` | 核對官網與各遊戲共用檔案是否完全一致 |
| `schema/game.sql`、`schema/level-avatar.sql` | 遊戲帳號、金幣、等級與大頭貼資料庫表格 |
| `.github/workflows/releases.yml` | Releases 有變動時更新 `releases.json` |

作者：新配方
