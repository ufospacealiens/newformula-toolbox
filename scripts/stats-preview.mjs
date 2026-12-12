// 只用於固定預覽網址。執行後從專案根目錄部署產生的資料夾：
// npx wrangler pages deploy .wrangler/stats-preview --project-name newformula --branch private-stats-preview
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';

const out = new URL('../.wrangler/stats-preview/', import.meta.url);
await mkdir(out, { recursive: true });
await cp(new URL('../public/', import.meta.url), out, { recursive: true });
// Pages 自動插入的 defer 腳本只接受正式網址。先換成預覽站的公開網站代碼，不再載入第二份統計。
await writeFile(new URL('preview-analytics.js', out), `
if (location.hostname === 'private-stats-preview.newformula.pages.dev') {
  const beacon = document.querySelector('script[data-cf-beacon][src="https://static.cloudflareinsights.com/beacon.min.js"]');
  if (beacon) beacon.dataset.cfBeacon = JSON.stringify({ token: '5e7e25d54a27454b8b839405f0402a15' });
}
`);
for (const name of ['index.html', 'privacy.html', 'login.html']) {
  const file = new URL(name, out);
  const html = await readFile(file, 'utf8');
  await writeFile(file, html.replace('</body>', '<script defer src="/preview-analytics.js"></script>\n</body>'));
}
