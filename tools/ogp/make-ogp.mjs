// OGP 画像（public/ogp.png、1200×630）を作る: npm run ogp
//  1. ビルド済みの index.html を ?debug で開き、window.__game でゲーム内時間を止めて場面を作って撮る
//     A: SA 入口ランプのスタート（白い矢印がこちらを向いている）
//     B: 本線で対向車がパッシングしながら迫ってくる場面
//     Math.random は固定の種にするので、毎回同じ絵になる
//  2. ポップな地（黄色・斜めの縞・水玉）にタイトル・一言の遊び方・公開URL・2枚の画面を重ねて撮る
// ブラウザは tests/pw.js と同じ（環境変数 PW_CHROME_PATH、無ければインストール済みの Google Chrome）
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { chromium } = require(path.join(ROOT, 'tests', 'pw.js'));
const OUT = path.join(ROOT, 'public', 'ogp.png');
const URL = 'file://' + path.join(ROOT, 'index.html') + '?debug';
const SEED_SCRIPT = `(() => { let a = 12345; Math.random = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();`;
// 撮影時に隠す HUD（距離・速度・車体・音・操作の案内）。電光掲示板（逆走車あり 注意）は残す
const HIDE_HUD = '#hudTop, #hint, #nodeChip, #banner, #toast { visibility: hidden !important; }';

const step = (page, sec, dt = 1 / 30) => page.evaluate(([s, d]) => { for (let t = 0; t < s; t += d) window.__game.step(d); return window.__game.state(); }, [sec, dt]);

async function openGame(browser) {
  const page = await browser.newPage({ viewport: { width: 405, height: 720 }, deviceScaleFactor: 2 });
  await page.addInitScript(SEED_SCRIPT);
  await page.goto(URL);
  await page.waitForFunction(() => !!window.__game);
  await page.evaluate(() => window.__game.manual(true));
  await page.click('#startBtn');
  await page.addStyleTag({ content: HIDE_HUD });
  return page;
}

// 画面の一部（#wrap の幅に対する割合で左端 x0・幅 w、高さに対する割合で上端 y0）を縦横比 3:4 で撮る
async function shotRoad(page, x0, w, y0) {
  const r = await page.evaluate(() => { const b = document.getElementById('wrap').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  return page.screenshot({ clip: { x: r.x + r.w * x0, y: r.y + r.h * y0, width: r.w * w, height: r.w * w * 4 / 3 } });
}

async function shotRamp(browser) {
  const page = await openGame(browser);
  await page.evaluate(() => window.__game.debug.startAt('中井PA'));
  await step(page, 1 / 30); // スタート直後（大きな矢印が自車のすぐ前）
  const buf = await shotRoad(page, 0.14, 0.74, 0.36); // こちらを向いた矢印・SA の看板・自車の周り
  await page.close();
  return buf;
}

async function shotOncoming(browser) {
  const page = await openGame(browser);
  await page.evaluate(() => { const g = window.__game.debug; g.skipRamp(); g.noSpawn(true); g.clearCars(); g.setSteer(0);
    g.spawn('early', 0.0, 105); g.spawn('truck', -3.6, 125); g.spawn('late', 3.6, 80); g.spawn('early', 3.6, 175); });
  // 2台以上がパッシング中で、パニック車がすぐ近く（12〜17m）で光っているコマ
  let ok = false, s = null;
  for (let i = 0; i < 240 && !ok; i++) {
    s = await step(page, 1 / 60, 1 / 60);
    const on = s.cars.filter((c) => c.flashOn);
    ok = on.length >= 2 && on.some((c) => c.type === 'late' && c.z < 17 && c.z > 12);
  }
  console.log('oncoming scene cars:', s.cars.map((c) => `${c.type} x${c.x.toFixed(1)} z${c.z.toFixed(0)}${c.flashOn ? ' (flash)' : ''}`).join(', '));
  if (!ok) throw new Error('oncoming scene: no frame with 2 flashing cars');
  const buf = await shotRoad(page, 0.27, 0.73, 0.32); // 自車と、右の車線で迫るパニック車の周り
  await page.close();
  return buf;
}

const dataUrl = (buf, type) => `data:${type};base64,${buf.toString('base64')}`;

function template({ ramp, oncoming, favicon }) {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
  body { position: relative; font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans CJK JP", sans-serif; color: #1b1b3a;
    background:
      radial-gradient(circle, rgba(255,255,255,.55) 3px, transparent 3.5px) 0 0 / 22px 22px,
      repeating-linear-gradient(-28deg, #ffd43b 0 38px, #ffc928 38px 76px); }
  /* 右下に流れる速度線 */
  .speed { position: absolute; height: 10px; border-radius: 5px; background: #fff; opacity: .7; transform: rotate(-28deg); }
  /* ゲーム画面のカード */
  .card { position: absolute; border-radius: 26px; overflow: hidden; border: 7px solid #1b1b3a; box-shadow: 14px 14px 0 #1b1b3a; background: #8cc0ee; }
  .card img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .cardA { left: 690px; top: 186px; width: 255px; height: 340px; transform: rotate(-7deg); }
  .cardB { left: 892px; top: 96px; width: 282px; height: 376px; transform: rotate(5deg); }
  .cap { position: absolute; font-weight: 900; font-size: 25px; padding: 6px 16px; border-radius: 999px; border: 4px solid #1b1b3a; background: #fff; white-space: nowrap; box-shadow: 4px 4px 0 #1b1b3a; }
  .capA { left: 680px; top: 528px; transform: rotate(-7deg); }
  .capB { left: 950px; top: 490px; transform: rotate(5deg); background: #ff3d7f; color: #fff; }
  /* 左の文字 */
  .tag { position: absolute; left: 56px; top: 50px; transform: rotate(-4deg); background: #ff3d7f; color: #fff; font-weight: 900; font-size: 40px;
    padding: 8px 26px; border-radius: 999px; border: 5px solid #1b1b3a; box-shadow: 6px 6px 0 #1b1b3a; }
  h1 { position: absolute; left: 50px; top: 142px; margin: 0; font-weight: 900; line-height: 1; letter-spacing: -.02em; }
  h1 span { display: block; -webkit-text-stroke: 16px #1b1b3a; paint-order: stroke fill; text-shadow: 8px 8px 0 #1b1b3a; }
  h1 .l1 { font-size: 116px; color: #fff; }
  h1 .l2 { font-size: 116px; color: #ff3d7f; margin-left: 34px; }
  .how { position: absolute; left: 56px; top: 404px; background: #fff; border: 5px solid #1b1b3a; border-radius: 22px; box-shadow: 7px 7px 0 #1b1b3a;
    padding: 12px 24px; font-weight: 800; font-size: 30px; line-height: 1.4; white-space: nowrap; }
  .how b { color: #ff3d7f; font-weight: 900; }
  .url { position: absolute; left: 56px; top: 548px; display: flex; align-items: center; gap: 12px; background: #1b1b3a; color: #fff; font-weight: 800; font-size: 27px;
    padding: 8px 22px 8px 10px; border-radius: 999px; letter-spacing: .01em; }
  .url img { width: 42px; height: 42px; }
  /* 「止まれない！」の星形ステッカー */
  .burst { position: absolute; left: 570px; top: 12px; width: 190px; height: 190px; transform: rotate(10deg); }
  .burst svg { position: absolute; inset: 0; }
  .burst div { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center;
    font-weight: 900; font-size: 30px; line-height: 1.1; color: #1b1b3a; }
</style></head><body>
  <div class="speed" style="left:620px;top:600px;width:160px"></div>
  <div class="speed" style="left:-30px;top:380px;width:120px"></div>
  <div class="speed" style="left:420px;top:40px;width:110px"></div>
  <div class="card cardA"><img src="${ramp}"></div>
  <div class="card cardB"><img src="${oncoming}"></div>
  <div class="cap capA">入口を逆走して…</div>
  <div class="cap capB">パッシング！</div>
  <div class="tag">SAで出口間違えた！</div>
  <h1><span class="l1">逆走</span><span class="l2">ハイウェイ</span></h1>
  <div class="how">よけてくれる対向車の<b>逃げ先を読んで</b>、<br><b>ドラッグ</b>でかわせ！ 3回ぶつかったら終わり</div>
  <div class="url"><img src="${favicon}">game.chozo.net/gyakuso-highway</div>
  <div class="burst"><svg viewBox="0 0 100 100"><polygon fill="#fff" stroke="#1b1b3a" stroke-width="4" stroke-linejoin="round"
    points="${Array.from({ length: 28 }, (_, i) => { const a = (i / 28) * Math.PI * 2, r = i % 2 ? 37 : 48; return `${(50 + r * Math.cos(a)).toFixed(1)},${(50 + r * Math.sin(a)).toFixed(1)}`; }).join(' ')}"/></svg>
    <div>止まれ<br>ない！</div></div>
</body></html>`;
}

const browser = await chromium.launch();
try {
  const ramp = await shotRamp(browser);
  const oncoming = await shotOncoming(browser);
  const favicon = fs.readFileSync(path.join(ROOT, 'public', 'favicon.svg'));
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(template({ ramp: dataUrl(ramp, 'image/png'), oncoming: dataUrl(oncoming, 'image/png'), favicon: dataUrl(favicon, 'image/svg+xml') }));
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await page.screenshot({ path: OUT });
  console.log(`${path.relative(ROOT, OUT)} written (1200x630, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
} finally {
  await browser.close();
}
