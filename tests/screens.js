// 画面テスト（Playwright）: node tests/screens.js   ※先に node build.js
// 単一ファイル index.html を ?debug で開き、window.__game でゲーム内時間を止めて進めながら撮る。
// スクリーンショットは shots/ に保存する。実時間には頼らない（manual(true) + step）。
const fs = require('fs');
const path = require('path');
const { chromium } = require('./pw');

const ROOT = path.join(__dirname, '..');
const SHOTS = path.join(ROOT, 'shots');
const URL = 'file://' + path.join(ROOT, 'index.html') + '?debug';
fs.mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
function check(name, ok, info) {
  if (ok) { pass++; console.log('  ✔ ' + name); }
  else { fail++; console.log('  ✖ ' + name + (info !== undefined ? '  ' + JSON.stringify(info) : '')); }
}

// Math.random を固定（ゲームは呼ぶたびに Math.random を参照する）
const SEED_SCRIPT = `(() => { let a = 12345; Math.random = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();`;

async function openPage(browser, viewport) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(SEED_SCRIPT);
  await page.goto(URL);
  await page.waitForFunction(() => !!window.__game);
  await page.evaluate(() => window.__game.manual(true));
  return { page, errors };
}
const step = (page, sec, dt = 1 / 30) => page.evaluate(([s, d]) => { for (let t = 0; t < s; t += d) window.__game.step(d); return window.__game.state(); }, [sec, dt]);
const st = (page) => page.evaluate(() => window.__game.state());
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + '.png') });
/** スクリーンショットの一部（#wrap 基準の割合 [x0,y0,x1,y1]）の平均色と明るさ。PNG はページ内の canvas で読む */
async function regionColor(page, buf, box, rect) {
  return page.evaluate(async ([b64, box, rect]) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const sx = window.devicePixelRatio || 1;
    const x0 = Math.round((box.x + box.w * rect[0]) * sx), y0 = Math.round((box.y + box.h * rect[1]) * sx);
    const x1 = Math.round((box.x + box.w * rect[2]) * sx), y1 = Math.round((box.y + box.h * rect[3]) * sx);
    const d = g.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data;
    let r = 0, gg = 0, bb = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; bb += d[i + 2]; n++; }
    r /= n; gg /= n; bb /= n;
    return { r: Math.round(r), g: Math.round(gg), b: Math.round(bb), lum: Math.round(0.2126 * r + 0.7152 * gg + 0.0722 * bb) };
  }, [buf.toString('base64'), box, rect]);
}
/** 昼の空: 明るい青（青が赤より十分強く、明るい） */
const isDaySky = (c) => c.b > 170 && c.b > c.r + 40 && c.lum > 120;
async function wrapBox(page) { return page.evaluate(() => { const r = document.getElementById('wrap').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }); }

/**
 * v3: 実際のゲーム進行で 5km 以上走り、実距離 250m ごとに撮る（交通・JCT・トンネル・掲示板はゲームが出す本物。
 * 衝突だけ ghost で無効にして最後まで走らせる。操作は簡単な自動操縦）。走行中 25m ごとに画面上のメッシュを監査する。
 * トンネルの手前（坑口に道路が入っていく所）・中・出口も撮る。各コマで「前方の路面が見えている」かを画素で確かめ、
 * 全コマを並べた一覧画像（contact sheet）も作る（目視確認用）。
 */
/*
 * v4: スタートは 中井PA（5つのスタート候補の1つ）。JCT は 伊勢原JCT 右（新東名＝接続辺）→ 御殿場JCT 右（東富士五湖道路＝接続辺、中央道の景色）
 *     → 大月JCT 左（中央道・甲府方面）→ 笹子トンネル（大月JCT→勝沼）を通る。ほかの JCT は左。
 */
const DRIVE_PREFER = { '伊勢原JCT': 'right', '御殿場JCT': 'right', '大月JCT': 'left', '海老名JCT': 'right', '八王子JCT': 'left' };
async function continuousDrive(browser) {
  console.log('continuous drive (real gameplay, every 250m; 中井PA → 新東名 → 東富士五湖道路 → 大月JCT → 笹子トンネル)');
  const DRIVE = path.join(SHOTS, 'drive');
  fs.mkdirSync(DRIVE, { recursive: true });
  for (const f of fs.readdirSync(DRIVE)) fs.unlinkSync(path.join(DRIVE, f));
  const { page, errors } = await openPage(browser, { width: 405, height: 720 });
  await page.click('#startBtn');
  await page.evaluate(() => { window.__game.debug.startAt('中井PA'); window.__game.debug.ghost(true); });
  const M = await page.evaluate(() => window.GLogic.CFG.M_PER_KM);
  const box = await wrapBox(page);
  const visits = {};
  const totals = { audits: 0, violations: [], boardClips: 0, linesBad: 0, mismatch: 0 };
  const add = (r) => { totals.audits += r.audits; totals.violations.push(...r.violations); totals.boardClips += r.boardClips; totals.linesBad += r.linesBad; totals.mismatch += r.mismatch; Object.assign(visits, r.visits); };
  const drive = async (o) => { const r = await page.evaluate((o) => window.__game.debug.drive(o), Object.assign({ auditEvery: 25, visits, prefer: DRIVE_PREFER }, o)); add(r); return r; };
  /** 前方の路面が開いているか: 自車の 35〜90m 先の路面の点（左・中・右）の画素が、山や木の緑・建物でなく路面の灰色（トンネル内は暗い路面）か */
  const roadOpen = async (buf) => {
    const pts = await page.evaluate(() => {
      const lh = window.__game.state().laneHalf;
      const out = [];
      for (const z of [35, 60, 90]) for (const x of [-lh * 0.55, 0, lh * 0.55]) out.push(window.__game.debug.project(x, 0.02, -z));
      return out;
    });
    let ok = 0;
    const r = 0.012;
    for (const p of pts) {
      const c = await regionColor(page, buf, box, [p.fx - r, p.fy - r * 0.56, p.fx + r, p.fy + r * 0.56]);
      const green = c.g > c.r + 18 && c.g > c.b + 18;
      const grayish = Math.abs(c.r - c.g) < 40 && Math.abs(c.g - c.b) < 45;
      if (!green && (grayish || c.lum > 200)) ok++; // 白線や対向車のライトも路面上の物として可
    }
    return { ok, of: pts.length };
  };
  const frames = [];
  const snap = async (name, label) => {
    const buf = await page.screenshot({ path: path.join(DRIVE, name + '.png') });
    const s = await st(page);
    const open = await roadOpen(buf);
    const chip = (await page.isVisible('#nodeChip')) ? (await page.textContent('#nodeChip')) : '';
    frames.push({ name, label: label || name, hw: s.hw, km: s.km, real: +s.real.toFixed(1), road: s.road, seg: s.seg, inTunnel: s.inTunnel, longTunnel: s.longTunnel && s.longTunnel.name, chip, open });
    return { s, open };
  };
  // v4: ランドマークの小さな標識（中井PA の次は 秦野中井。手前 0.6 ゲームkm から出る）
  {
    const r0 = await drive({ until: 'pos', p: 0.8 });
    const s0 = await st(page);
    const chip = (await page.isVisible('#nodeChip')) ? await page.textContent('#nodeChip') : '';
    await snap('drive_00_landmark_chip', 'landmark chip');
    check('v4 drive: start 中井PA, landmark chip shows the next node (秦野中井) with real km', s0.route[0].text === '東名・中井PAから逆走開始' && s0.next.name === '秦野中井' && chip.includes('秦野中井') && /\d\.\dkm/.test(chip) && !s0.route.some((q) => q.name === '秦野中井'), { chip, next: s0.next, r0: r0.km });
  }
  const start = (await st(page)).dist * M;
  // v4: 5km 以上、かつ笹子トンネルを抜けて勝沼の先まで
  const STEP = 250, TOTAL_MIN = 5250, TOTAL_MAX = 7500;
  let tunnelShots = 0, tunnelPassages = 0, prevIn = false, hwSeen = new Set(['tomei']), sasagoDone = false;
  for (let mark = STEP; mark <= TOTAL_MAX && (mark <= TOTAL_MIN || !sasagoDone); mark += STEP) {
    // 次の 250m までにトンネルの入口があれば、その手前・中・出口も撮る（最初の短いトンネル1本と、笹子トンネル）
    // 入口がまだ 50m 以上先にある最初のトンネル
    const ent = await page.evaluate(([to, M]) => { const s = window.__game.state(); return window.__game.debug.tunnels(s.dist, to).find(([a]) => (a - s.dist) * M > 50) || null; }, [(start + mark) / M + 0.5, M]);
    if (ent && (ent[2] ? !sasagoDone : tunnelShots === 0) && ent[0] * M - 120 < start + mark && ent[0] * M - 50 > (await st(page)).dist * M) {
      tunnelShots++;
      const tag = ent[2] ? 'sasago' : 'tunnel' + tunnelShots;
      const r1 = await drive({ until: 'portal', lo: 55, hi: 100 });
      if (r1.ok) await snap(`${tag}_a_approach_${r1.km}km`, `${ent[2] || 'tunnel'} approach`);
      const r2 = await drive({ until: 'inside' });
      if (r2.ok) await snap(`${tag}_b_inside_${r2.km}km`, `${ent[2] || 'tunnel'} inside`);
      const r3 = await drive({ until: 'exit', lo: 25 });
      if (r3.ok) { await snap(`${tag}_c_exit_${r3.km}km`, `${ent[2] || 'tunnel'} exit`); tunnelPassages++; if (ent[2]) sasagoDone = true; }
    }
    // v4: 長いトンネル（笹子）の手前・中・出口を撮るあいだに過ぎた 250m の印は撮らない（同じ位置のコマが重なるので）
    if ((await st(page)).dist * M >= start + mark + 1) continue;
    const r = await drive({ until: 'pos', p: (start + mark) / M });
    hwSeen.add(r.hw);
    const nm = String(mark / STEP).padStart(2, '0');
    const segTag = r.seg.edge || r.seg.to;
    await snap(`drive_${nm}_${mark}m_${r.hw}_${segTag}_${r.km}km`, `${mark}m ${r.road}${r.inTunnel ? ' (tunnel)' : ''}`);
    if (r.phase !== 'play') break;
  }
  const s = await st(page);
  check(`drive: covered ≥5km of real distance in normal gameplay (${Math.round(s.dist * M - start)}m, ${frames.length} frames)`, s.dist * M - start >= 5000 && s.phase === 'play', { dist: s.dist, phase: s.phase });
  const jrows = s.route.filter((q) => q.type === 'jct').map((q) => q.name + (q.side === 'left' ? '左' : '右'));
  check(`v4 drive: route went through connector edges 新東名 and 東富士五湖道路 (${jrows.join('→')})`, jrows[0] === '伊勢原JCT右' && jrows[1] === '御殿場JCT右' && jrows[2] === '大月JCT左' && s.route[1].edge === 'shinTomei' && s.route[2].edge === 'fujigokoW', s.route);
  const onEdge = frames.filter((f) => f.seg && f.seg.kind === 'edge');
  check(`v4 drive: frames captured while driving on connector edges (${[...new Set(onEdge.map((f) => f.road))].join(' / ')}: ${onEdge.length} frames)`, onEdge.some((f) => f.seg.edge === 'shinTomei') && onEdge.some((f) => f.seg.edge === 'fujigokoW'), frames.map((f) => [f.name, f.road]));
  const sas = frames.filter((f) => f.name.startsWith('sasago'));
  check(`v4 drive: 笹子トンネル approach/inside/exit captured on the 大月JCT→勝沼 segment (${sas.map((f) => f.name).join(', ')})`, sasagoDone && sas.length === 3 && sas.every((f) => f.seg.from === '大月JCT' && f.seg.to === '勝沼') && sas[1].inTunnel && sas[1].longTunnel === '笹子トンネル', sas);
  check('v4 drive: HUD chip names 笹子トンネル on approach and inside', sas.length >= 2 && sas[0].chip.includes('笹子トンネル') && sas[1].chip.includes('笹子トンネル') && sas[1].chip.includes('通過中'), sas.map((f) => f.chip));
  check('v4 drive: route real km at the decisions = 中井PA→伊勢原JCT 11km, +新東名 38 = 49km, +東富士五湖 37 = 86km', s.route[1].real === 11 && s.route[2].real === 49 && s.route[3].real === 86, s.route.map((q) => q.real));
  check(`drive: highway changed at JCT(s) during the drive (route ${s.route.map((r) => r.hw).join('→')})`, s.route.length >= 2 && hwSeen.size >= 2, s.route);
  check(`drive: full tunnel passage(s) captured (approach/inside/exit) ×${tunnelPassages}`, tunnelPassages >= 2, frames.filter((f) => /^(tunnel|sasago)/.test(f.name)).map((f) => f.name));
  check(`drive: on-screen mesh audit every 25m — ${totals.audits} audits, ${totals.violations.length} corridor violations`, totals.audits >= 150 && totals.violations.length === 0, totals.violations.slice(0, 5));
  check('drive: VMS / JCT boards never clipped by scenery meshes', totals.boardClips === 0, totals.boardClips);
  check('drive: rails, edge lines and road surface follow the same cross-section every audit', totals.linesBad === 0, totals.linesBad);
  check('drive: rendered scenery meshes == logic world parts at every audit', totals.mismatch === 0, totals.mismatch);
  const blocked = frames.filter((f) => f.open.ok < f.open.of - 2);
  check(`drive: road ahead visibly open in every frame (pixel check, ≥${9 - 2}/9 road points) — ${frames.length - blocked.length}/${frames.length}`, blocked.length === 0, blocked);
  check('drive: no page errors', errors.length === 0, errors);
  // 一覧画像（目視確認用）
  await contactSheet(browser, frames.map((f) => [path.join(DRIVE, f.name + '.png'), `${f.label} ${f.km}km`]), path.join(DRIVE, 'contact_sheet'), 6);
  // 納品用の代表コマ: トンネルの手前（坑口に道路が入っていく所）
  const appr = frames.find((f) => f.name.startsWith('tunnel1_a_approach'));
  if (appr) fs.copyFileSync(path.join(DRIVE, appr.name + '.png'), path.join(SHOTS, '05a_tunnel_portal_approach.png'));
  for (const [pre, out] of [['sasago_a', '05e_sasago_approach'], ['sasago_b', '05f_sasago_inside'], ['sasago_c', '05g_sasago_exit']]) {
    const f = frames.find((q) => q.name.startsWith(pre));
    if (f) fs.copyFileSync(path.join(DRIVE, f.name + '.png'), path.join(SHOTS, out + '.png'));
  }
  const edgeShot = frames.find((f) => f.seg && f.seg.edge === 'fujigokoW' && !f.inTunnel);
  if (edgeShot) fs.copyFileSync(path.join(DRIVE, edgeShot.name + '.png'), path.join(SHOTS, '05h_connector_fujigoko.png'));
  fs.writeFileSync(path.join(DRIVE, 'frames.json'), JSON.stringify({ frames, totals: { ...totals, violations: totals.violations.length }, route: s.route.map((r) => r.hw) }, null, 1));
  await page.close();
}
/** v6: 称号の表（V6_NOTES.md のまま。ロジックとは独立にテスト側で持つ）。境界は「未満」 */
const TITLE_TABLE = [[15, '逆走初心者'], [30, '逆走にわか'], [45, '逆走中級'], [60, '逆走ベテラン'], [70, '一流の逆走者'], [80, '超一流の逆走者'], [90, '逆走の天才'], [100, '伝説の逆走者'], [200, '逆走の神'], [Infinity, 'AI逆走者']];
const expectTitle = (km) => TITLE_TABLE.find(([lim]) => km < lim)[1];
const resultTitles = []; // 結果画面で見た [スコア, 称号]
/** v6: 結果画面の称号 — 表示されている・スコアのすぐ下（経路より上）・スコアの距離帯と対応・大きめの文字 */
async function checkResultTitle(page, label) {
  const score = parseFloat(await page.textContent('#resDist'));
  const name = (await page.textContent('#resTitleName')).trim();
  const box = await page.evaluate(() => {
    const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
    const w = r('wrap');
    return { dist: r('resDist'), title: r('resTitle'), route: r('routeTitle'), wrap: w, font: parseFloat(getComputedStyle(document.getElementById('resTitleName')).fontSize), routeFont: parseFloat(getComputedStyle(document.querySelector('#route li') || document.getElementById('routeTitle')).fontSize) };
  });
  const visible = await page.isVisible('#resTitle');
  const text = (await page.textContent('#resTitle')).trim();
  resultTitles.push([score, name]);
  check(`v6 ${label}: result shows the title "${name}" for score ${score}km (expected "${expectTitle(score)}")`, visible && name === expectTitle(score) && text.includes('称号') && text.includes(name), { score, name, text });
  check(`v6 ${label}: title sits right under the score, above the route list, inside the 9:16 area, larger than the route text (${box.font.toFixed(1)}px vs ${box.routeFont.toFixed(1)}px)`,
    box.title.top >= box.dist.bottom - 1 && box.title.top - box.dist.bottom < box.wrap.bottom * 0.08 && box.title.bottom <= box.route.top && box.title.left >= box.wrap.left && box.title.right <= box.wrap.right && box.font >= box.routeFont * 1.6, box);
}
/** v5: 旧キー（ゲームkm 時代のベスト）は読まない。タイトルのベストは新キーだけから */
async function bestMigration(browser) {
  console.log('v5 best-score key migration');
  const page = await browser.newPage({ viewport: { width: 405, height: 720 } });
  await page.addInitScript(() => { try { if (!sessionStorage.getItem('seeded')) { localStorage.clear(); localStorage.setItem('gyakuso-highway-best', '999.9'); sessionStorage.setItem('seeded', '1'); } } catch (e) { /* */ } });
  await page.addInitScript(SEED_SCRIPT);
  await page.goto(URL);
  await page.waitForFunction(() => !!window.__game);
  const t = await page.textContent('#titleBest');
  const old = await page.evaluate(() => { try { return localStorage.getItem('gyakuso-highway-best'); } catch (e) { return 'n/a'; } });
  check(`v5: old game-km best (gyakuso-highway-best = ${old}) is not read — title shows "${t}"`, t.trim() === 'ベスト 0.0 km' && (old === '999.9' || old === 'n/a'), { t, old });
  await page.close();
}
/** v5: 足柄SA スタートで 伊勢原JCT 左 → 海老名JCT 右。HUD の距離（実km）が増えていき、海老名JCT で約 38km */
async function ebinaHud(browser) {
  console.log('v5 HUD in real km: 足柄SA → 海老名JCT');
  const { page, errors } = await openPage(browser, { width: 405, height: 720 });
  await page.click('#startBtn');
  await page.evaluate(() => { window.__game.debug.startAt('足柄SA'); window.__game.debug.ghost(true); });
  const prefer = { '伊勢原JCT': 'left', '海老名JCT': 'right' };
  const hud = [];
  let s = await st(page), shotAt = null;
  for (let k = 0; k < 80 && !s.route.some((r) => r.name === '海老名JCT'); k++) {
    // 海老名JCT の標識が出たら、JCT を通過した直後で止める（それまでは 150m ずつ）
    const near = s.jct && s.jct.name === '海老名JCT' && s.jctRemaining !== null && shotAt;
    await page.evaluate(([prefer, near]) => window.__game.debug.drive(near ? { until: 'jct', prefer } : { until: 'meters', m: 150, prefer }), [prefer, near]);
    await step(page, 1 / 30);
    s = await st(page);
    hud.push(parseFloat(await page.textContent('#dist')));
    if (!shotAt && s.jct && s.jct.name === '海老名JCT' && s.jctRemaining !== null) { await shot(page, '12a_hud_ebina_sign'); shotAt = { hud: await page.textContent('#dist'), sign: await page.textContent('#signDist'), jct: s.jct.real }; }
  }
  const row = s.route.find((r) => r.name === '海老名JCT');
  const hudAt = parseFloat(await page.textContent('#dist'));
  await shot(page, '12b_hud_ebina_passed');
  const mono = hud.every((v, i) => i === 0 || v >= hud[i - 1]);
  check(`v5: HUD real km increases steadily from 足柄SA (${hud.slice(0, 3).join(', ')} … ${hud.slice(-2).join(', ')}; ${hud.length} samples)`, mono && hud.length >= 10 && hud[0] > 0, hud);
  check(`v5: at 海老名JCT the HUD shows ≈38km (HUD ${hudAt}km, route row ${row && row.real}km, game km ${s.gameKm})`, !!row && row.real === 38 && hudAt >= 38 && hudAt < 39, { hudAt, row });
  check(`v5: on the 海老名JCT approach, HUD + sign = 38km (${shotAt && shotAt.hud} + ${shotAt && shotAt.sign})`, !!shotAt && Math.abs(parseFloat(shotAt.hud) + parseFloat(shotAt.sign.replace(/[^\d.]/g, '')) - 38) <= 0.2, shotAt);
  // 衝突させて結果画面: 経路の 38.0km の行・終了の行とスコアを並べて撮る
  await page.evaluate(() => { const g = window.__game.debug; g.ghost(false); g.noSpawn(true); g.clearCars(); });
  await step(page, 2.0);
  for (let n = 0; n < 3; n++) { await page.evaluate(() => window.__game.debug.hit()); await page.evaluate(() => window.__game.debug.setDamage(window.__game.state().damage)); }
  for (let i = 0; i < 120 && (await st(page)).phase !== 'over'; i++) await step(page, 1 / 30);
  s = await st(page);
  const items = await page.$$eval('#route li', (a) => a.map((li) => li.textContent));
  const score = await page.textContent('#resDist');
  await shot(page, '12c_result_ebina');
  await checkResultTitle(page, '海老名 result');
  check(`v5: result after 海老名JCT — score ${score} matches the end row (${items[items.length - 1].slice(0, 7)}) and the 38.0km row is listed`, s.phase === 'over' && items.some((t) => t.startsWith('38.0km\u3000海老名JCTで右')) && items[items.length - 1].startsWith(parseFloat(score).toFixed(1) + 'km'), items);
  check('v5 ebina: no page errors', errors.length === 0, errors);
  await page.close();
}
/** v6: 遠くの距離帯の結果画面。足柄SA から走って、指定の実km を超えたら3回ぶつけて結果画面を撮る */
async function titleBands(browser) {
  console.log('v6 result titles at farther distances');
  for (const target of [62, 101]) {
    const { page, errors } = await openPage(browser, { width: 405, height: 720 });
    await page.click('#startBtn');
    await page.evaluate(() => { window.__game.debug.startAt('足柄SA'); window.__game.debug.ghost(true); });
    let s = await st(page);
    // 描画なしで進める（ghost なので衝突しない。JCT はそのままの位置で通過）
    for (let k = 0; k < 200 && s.realDist < target && s.phase === 'play'; k++) s = await page.evaluate(() => window.__game.debug.simulate(10));
    await page.evaluate(() => { const g = window.__game.debug; g.ghost(false); g.noSpawn(true); g.clearCars(); });
    await step(page, 0.5);
    for (let n = 0; n < 3; n++) { await page.evaluate(() => window.__game.debug.hit()); await page.evaluate(() => window.__game.debug.setDamage(window.__game.state().damage)); }
    for (let i = 0; i < 120 && (await st(page)).phase !== 'over'; i++) await step(page, 1 / 30);
    s = await st(page);
    check(`v6 ${target}km run: reached the result screen past ${target}km (score ${s.km}km)`, s.phase === 'over' && s.realDist >= target, { km: s.km, phase: s.phase });
    await shot(page, `13_result_title_${target}km`);
    await checkResultTitle(page, `${target}km result`);
    check(`v6 ${target}km run: no page errors`, errors.length === 0, errors);
    await page.close();
  }
}
/**
 * v7: プリウス風の自車モデル。占有範囲が v6 と同じ枠に収まる・一文字のテール帯・ブレーキ／ダメージの光の対応、
 * 後方（プレイ視点）・斜め前・真横の3アングルを撮る（目視確認用の一覧画像も作る）
 */
const V6_ENVELOPE = { x: 0.975, zMin: -2.2, zMax: 2.2, yMax: 1.68 }; // v6 の自車（タイヤ込み |x| 0.975、屋根 1.68）と PLAYER_L/2
async function playerModelV7(browser) {
  console.log('v7 player car model (Prius-like liftback)');
  const { page, errors } = await openPage(browser, { width: 405, height: 720 });
  await page.click('#startBtn');
  await page.evaluate(() => { const g = window.__game.debug; g.skipRamp(); g.noSpawn(true); g.clearCars(); g.setSteer(0); }); // v9: 本線の上で撮る
  await step(page, 1.0);
  const cfg = await page.evaluate(() => ({ W: window.GLogic.CFG.PLAYER_W, L: window.GLogic.CFG.PLAYER_L }));
  let m = await page.evaluate(() => window.__game.debug.playerModel());
  const w = m.max[0] - m.min[0], l = m.max[2] - m.min[2];
  check(`v7: car model stays inside the v6 footprint (|x| ${Math.max(-m.min[0], m.max[0]).toFixed(3)} ≤ ${V6_ENVELOPE.x}, z ${m.min[2].toFixed(2)}…${m.max[2].toFixed(2)} within ±${cfg.L / 2}, top ${m.max[1].toFixed(2)} ≤ ${V6_ENVELOPE.yMax})`,
    -m.min[0] <= V6_ENVELOPE.x && m.max[0] <= V6_ENVELOPE.x && m.min[2] >= V6_ENVELOPE.zMin && m.max[2] <= V6_ENVELOPE.zMax && m.max[1] <= V6_ENVELOPE.yMax && l <= cfg.L && m.meshes >= 20, m);
  check('v7: collision size unchanged (CFG.PLAYER_W 1.8 / PLAYER_L 4.4)', cfg.W === 1.8 && cfg.L === 4.4, cfg);
  const bw = m.bar.max[0] - m.bar.min[0], bh = m.bar.max[1] - m.bar.min[1];
  check(`v7: full-width slim tail lamp bar at the rear face (${bw.toFixed(2)}m wide = ${(bw / w * 100).toFixed(0)}% of the car, ${(bh * 100).toFixed(1)}cm tall)`,
    bw >= w * 0.85 && bh <= 0.06 && Math.abs(m.bar.max[2] - m.max[2]) < 0.02, m.bar);
  check(`v7: white body at no damage (0x${m.bodyColor.toString(16)}), lamps at rest (bar 0x${m.barColors[0].toString(16)})`, m.bodyColor === 0xeceeec && m.barColors.every((c) => c === 0xd8231a) && m.glowScales.every((s) => Math.abs(s - 1.21) < 1e-6), m);
  // ふつうのプレイ視点（後方）: テール帯の中央と両端の画素が赤い
  const box = await wrapBox(page);
  const buf = await page.screenshot({ path: path.join(SHOTS, '14a_car_rear_play.png') });
  const reds = [];
  for (const x of [-0.6, 0, 0.6]) {
    const p = await page.evaluate(([x, px]) => window.__game.debug.project(px + x, 0.915, 2.1), [x, m.playerX]);
    reds.push(await regionColor(page, buf, box, [p.fx - 0.008, p.fy - 0.003, p.fx + 0.008, p.fy + 0.003]));
  }
  check(`v7: rear (play view) — tail bar reads red across its width (pixel check L/C/R: ${reds.map((c) => `${c.r},${c.g},${c.b}`).join(' / ')})`, reds.every((c) => c.r > 180 && c.r > c.g + 70 && c.r > c.b + 70), reds);
  // 3アングル（+後ろの寄り）
  const views = [['rearClose', '14b_car_rear_close'], ['front34', '14c_car_front34'], ['side', '14d_car_side']];
  for (const [v, name] of views) {
    const ok = await page.evaluate((v) => window.__game.debug.carView(v), v);
    await shot(page, name);
    check(`v7: ${v} view captured (${name}.png)`, ok === v);
  }
  // 真横: 屋根の頂点は前寄り（ワンモーションのくさび形）、後ろは前より高い（ノーズが低い）— 画面上で車体の上端の高さを左右で比べる
  {
    const sbuf = await page.screenshot();
    const prof = await page.evaluate(async ([b64, box]) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const sx = window.devicePixelRatio || 1;
      const top = (fx) => { // その列で、車体（白・ガラス）の一番上の画素（画面上 y の割合）。空・景色より下の 35%〜65% の範囲だけ見る
        const x = Math.round((box.x + box.w * fx) * sx);
        for (let y = Math.round((box.y + box.h * 0.35) * sx); y < (box.y + box.h * 0.65) * sx; y++) {
          const d = g.getImageData(x, y, 1, 1).data;
          const lum = 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
          const white = d[0] > 175 && d[1] > 175 && d[2] > 170 && Math.abs(d[0] - d[2]) < 25;
          const glass = lum < 45 && Math.abs(d[0] - d[2]) < 30;
          if (white || glass) return (y / sx - box.y) / box.h;
        }
        return null;
      };
      return { nose: top(0.14), mid: top(0.5), tail: top(0.86) };
    }, [sbuf.toString('base64'), box]);
    // 画面の左が車の前（カメラは -x から +x を見ている、前は -z）
    check(`v7: side view silhouette is a wedge — nose low, roof highest around the middle, tail higher than the nose (top edge y: nose ${prof.nose && prof.nose.toFixed(3)}, mid ${prof.mid && prof.mid.toFixed(3)}, tail ${prof.tail && prof.tail.toFixed(3)})`,
      prof.nose !== null && prof.mid !== null && prof.tail !== null && prof.mid < prof.tail && prof.tail < prof.nose, prof);
  }
  await page.evaluate(() => window.__game.debug.carView(null));
  // ブレーキ（衝突後の減速 slowT）でテール帯が強く光る。ダメージ2で左半分と左の光が消える（v6 の対応のまま）
  await page.evaluate(() => window.__game.debug.hit());
  await step(page, 1 / 30);
  m = await page.evaluate(() => window.__game.debug.playerModel());
  check(`v7: braking (slowT ${m.slowT.toFixed(2)}) brightens the whole tail bar and grows the glows (bar 0x${m.barColors.map((c) => c.toString(16)).join('/0x')}, glow ${m.glowScales.map((s) => s.toFixed(2)).join('/')})`,
    m.slowT > 0 && m.barColors.every((c) => c === 0xff6a4a) && m.glowScales.every((s) => Math.abs(s - 2.2) < 1e-6), m);
  check(`v7: damage 1 — dented hood/side visible, body dulled (0x${m.bodyColor.toString(16)})`, m.damage === 1 && m.damageParts.hood && m.damageParts.dent && !m.damageParts.bumper && m.bodyColor === 0xd2d3cf, m);
  const bbuf = await page.screenshot({ path: path.join(SHOTS, '14e_car_brake.png') });
  const pc = await page.evaluate((px) => window.__game.debug.project(px, 0.915, 2.1), m.playerX);
  const brakeC = await regionColor(page, bbuf, box, [pc.fx - 0.008, pc.fy - 0.003, pc.fx + 0.008, pc.fy + 0.003]);
  check(`v7: braking tail bar is brighter on screen than at rest (centre lum ${reds[1].lum} → ${brakeC.lum})`, brakeC.lum > reds[1].lum + 10 && brakeC.r > 200, { rest: reds[1], brake: brakeC });
  await page.evaluate(() => { const g = window.__game.debug; g.setDamage(2); });
  await step(page, 2.5); // slowT が切れるまで
  m = await page.evaluate(() => window.__game.debug.playerModel());
  check('v7: damage 2 — left half of the tail bar and left glow go dark, right half stays lit, loose bumper shown', m.slowT === 0 && m.barColors[0] === 0x3a0c0a && m.barColors[1] === 0xd8231a && m.glowScales[0] < 0.05 && m.glowScales[1] > 1 && m.damageParts.bumper && m.bodyColor === 0xb3b1aa, m);
  await shot(page, '14f_car_damaged');
  // 端まで寄せても車体が路面の内側。画面上のメッシュ監査も違反なし
  await page.evaluate(() => window.__game.debug.setSteer(99));
  const se = await step(page, 1.5);
  m = await page.evaluate(() => window.__game.debug.playerModel());
  const a = await page.evaluate(() => window.__game.debug.audit());
  check(`v7: at the right edge the car model stays on the road surface (x ${se.playerX.toFixed(2)} + ${m.max[0].toFixed(3)} ≤ roadHalf ${se.roadHalf.toFixed(2)}), mesh audit clean`,
    se.playerX + m.max[0] <= se.roadHalf && se.playerX - m.max[0] >= -se.roadHalf && a.violations.length === 0, { x: se.playerX, roadHalf: se.roadHalf, v: a.violations });
  // 対向車（白い車を含む）と並んだところ（見分けの目視確認用）
  await page.evaluate(() => { const g = window.__game.debug; g.setSteer(0); g.clearCars(); g.setDamage(0); g.spawn('early', -3.6, 40); g.spawn('late', 3.6, 60); });
  await step(page, 0.6);
  await shot(page, '14g_car_with_oncoming');
  check('v7 car model: no page errors', errors.length === 0, errors);
  await page.close();
  await contactSheet(browser, [['14a_car_rear_play', 'rear (play view)'], ['14b_car_rear_close', 'rear close'], ['14c_car_front34', 'front 3/4'], ['14d_car_side', 'side']].map(([f, lb]) => [path.join(SHOTS, f + '.png'), lb]), path.join(SHOTS, '14_car_angles'), 4);
}

/*
 * v8: お知らせ（路線入場・乗り継ぎ・パトカー・報道ヘリ）は画面上部のバナー。
 * 表示中に DOM の矩形で機械的に確かめる: バナーが #wrap の上から 20% 以内・HUD の行より下・HUD/掲示板/標識と重ならない、
 * 画面中央（道路と対向車の領域）にお知らせの文字が無い、pointer-events: none（タップはバナーを素通りする）。
 */
const NOTICE_TOP = 0.20;
const CENTER_REGION = { x0: 0.1, y0: 0.3, x1: 0.9, y1: 0.75 }; // 道路と対向車が見える領域（#wrap 基準の割合）
const NOTICE_TYPES = ['jct', 'auto', 'patrol', 'heli'];
const noticeText = (e) => e.type === 'jct' ? e.name + '：' + e.label + 'へ' : e.type === 'auto' ? e.text : e.type === 'patrol' ? 'パトカー出動！' : '報道ヘリが上空に';
const overlap = (a, b) => !!a && !!b && a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
/** いま画面にあるお知らせ関係の要素の位置（#wrap 基準の割合） */
async function noticeAudit(page) {
  return page.evaluate((CENTER) => {
    const wr = document.getElementById('wrap').getBoundingClientRect();
    const rel = (r) => ({ x0: (r.left - wr.left) / wr.width, y0: (r.top - wr.top) / wr.height, x1: (r.right - wr.left) / wr.width, y1: (r.bottom - wr.top) / wr.height });
    const vis = (el) => { if (!el || !el.getClientRects().length) return false; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0 && r.width > 0 && r.height > 0; };
    const b = document.getElementById('banner');
    const hud = {}; for (const id of ['hudTop', 'distBox', 'rightCol']) hud[id] = rel(document.getElementById(id).getBoundingClientRect());
    const others = {}; for (const id of ['vms', 'nodeChip', 'sign']) { const e = document.getElementById(id); others[id] = vis(e) ? rel(e.getBoundingClientRect()) : null; }
    // 中央領域に重なる、文字を持つ見える要素（JCT 標識 #sign はお知らせではない常設の案内なので別扱い）
    const textInCenter = [];
    for (const el of document.querySelectorAll('#wrap *')) {
      if (!vis(el)) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).join('');
      if (!own) continue;
      const r = rel(el.getBoundingClientRect());
      if (r.x0 < CENTER.x1 && r.x1 > CENTER.x0 && r.y0 < CENTER.y1 && r.y1 > CENTER.y0) textInCenter.push({ id: el.id || el.className || el.tagName, inSign: !!el.closest('#sign'), text: own });
    }
    const br = b.getBoundingClientRect();
    const hit = document.elementFromPoint((br.left + br.right) / 2, (br.top + br.bottom) / 2);
    return { visible: vis(b), text: b.textContent, rect: rel(br), hud, others, textInCenter, pe: getComputedStyle(b).pointerEvents,
      tapGoesThrough: !!hit && !b.contains(hit), tapTarget: hit ? (hit.id || hit.tagName) : null, overflow: b.scrollWidth - b.clientWidth,
      fontPx: parseFloat(getComputedStyle(b).fontSize), toast: document.getElementById('toast').textContent, wrapH: wr.height };
  }, CENTER_REGION);
}
/** バナー表示中の位置の判定。問題の一覧（空なら OK） */
function noticeProblems(a, text) {
  const p = [];
  if (!a.visible) p.push('banner not visible');
  if (a.text !== text) p.push(`text "${a.text}" != "${text}"`);
  const r = a.rect;
  if (!(r.y0 >= 0 && r.y1 <= NOTICE_TOP + 1e-6 && r.x0 >= -1e-6 && r.x1 <= 1 + 1e-6)) p.push(`banner rect outside top ${NOTICE_TOP * 100}%: y ${r.y0.toFixed(3)}–${r.y1.toFixed(3)}`);
  if (r.y0 < a.hud.hudTop.y1 - 1e-6 || overlap(r, a.hud.distBox) || overlap(r, a.hud.rightCol)) p.push('overlaps the HUD row');
  for (const [id, o] of Object.entries(a.others)) if (overlap(r, o)) p.push('overlaps #' + id);
  if (overlap(r, CENTER_REGION)) p.push('banner overlaps the centre region');
  const centreNotice = a.textInCenter.filter((t) => t.text.includes(text) || text.includes(t.text));
  if (centreNotice.length) p.push('notice text in the centre region: ' + JSON.stringify(centreNotice));
  const centreOther = a.textInCenter.filter((t) => !t.inSign);
  if (centreOther.length) p.push('text element in the centre region: ' + JSON.stringify(centreOther));
  if (a.toast.includes(text)) p.push('notice text in the centre #toast');
  if (a.pe !== 'none' || !a.tapGoesThrough) p.push(`banner catches taps (pointer-events ${a.pe}, hit ${a.tapTarget})`);
  if (a.overflow > 1) p.push(`text overflows the banner by ${a.overflow}px`);
  return p;
}
const fmtRect = (r) => `y ${(r.y0 * 100).toFixed(1)}–${(r.y1 * 100).toFixed(1)}%`;
const bannerSummary = [];

async function noticeBannerV8(browser) {
  console.log('v8 notice banner (top of the screen, centre kept clear)');
  for (const f of fs.readdirSync(SHOTS)) if (/^15/.test(f)) fs.unlinkSync(path.join(SHOTS, f));
  const { page, errors } = await openPage(browser, { width: 450, height: 800 });
  await page.click('#startBtn');
  await page.evaluate(() => { window.__game.debug.startAt('中井PA'); window.__game.debug.ghost(true); window.__game.drainEvents(); });
  // 小さな標識（#nodeChip、17.2% から下）が出ているときにお知らせが出ても、標識は隠れず重ならない。
  // 電光掲示板の帯（#vms）はバナーと同じ位置なので、バナー表示中だけ隠れ、終わると戻る
  {
    for (let i = 0; i < 400 && !(await page.isVisible('#nodeChip') && await page.isVisible('#vms')); i++) await page.evaluate(() => window.__game.debug.simulate(0.1));
    const chipText = await page.textContent('#nodeChip');
    const vmsBefore = await page.isVisible('#vms'), chipBefore = await page.isVisible('#nodeChip');
    await page.evaluate(() => window.__game.debug.notice('パトカー出動！'));
    const a = await noticeAudit(page);
    const probs = noticeProblems(a, 'パトカー出動！');
    const chipDuring = await page.isVisible('#nodeChip'), vmsDuring = await page.isVisible('#vms');
    await shot(page, '15h_notice_with_landmark_chip');
    // 戻ることの確認は、掲示板がまだ近いうちに（短い表示で）見る
    await page.evaluate(() => window.__game.debug.notice('パトカー出動！', 0.3));
    await page.evaluate(() => window.__game.debug.simulate(0.35));
    const vmsAfter = await page.isVisible('#vms'), bannerAfter = await page.isVisible('#banner');
    check(`v8: landmark chip ("${chipText}") stays visible under the banner without overlap (chip from ${a.others.nodeChip ? (a.others.nodeChip.y0 * 100).toFixed(1) : '-'}%, banner ${fmtRect(a.rect)})`, chipBefore && chipDuring && probs.length === 0, { probs, chipBefore, chipDuring, others: a.others });
    check('v8: VMS strip (same slot as the banner) is hidden only while the banner shows and comes back after it', vmsBefore && !vmsDuring && !bannerAfter && vmsAfter, { vmsBefore, vmsDuring, vmsAfter, bannerAfter });
    await page.evaluate(() => window.__game.drainEvents());
  }
  // ふつうのゲーム進行（衝突だけ無効）で 27km 先の報道ヘリまで走り、お知らせが出るたびに検査する
  const seen = {};
  const all = [];
  const SHOT = { jct: '15a_notice_route_entry', auto: '15b_notice_transfer', patrol: '15c_notice_patrol', heli: '15d_notice_heli' };
  let s = await st(page);
  for (let i = 0; i < 2400 && !seen.heli && s.phase === 'play'; i++) {
    s = await page.evaluate(() => window.__game.debug.simulate(0.25));
    const evs = (await page.evaluate(() => window.__game.drainEvents())).filter((e) => NOTICE_TYPES.includes(e.type));
    if (!evs.length) continue;
    const e = evs[evs.length - 1]; // 同じ 0.25s に2つ出たら、画面に残っているのは後のほう（v7 と同じ）
    const text = noticeText(e);
    const a = await noticeAudit(page);
    const probs = noticeProblems(a, text);
    all.push({ type: e.type, text, rect: a.rect, probs, real: s.realDist });
    if (!seen[e.type]) {
      seen[e.type] = { text, a, probs, real: s.realDist };
      await shot(page, SHOT[e.type]);
    }
  }
  for (const type of NOTICE_TYPES) {
    const v = seen[type];
    if (!v) { if (type !== 'auto') check(`v8: ${type} notice observed during the run`, false); else console.log('  (no transfer/auto notice occurred on this route — covered by the layout check below)'); continue; }
    check(`v8: ${type} notice "${v.text}" shown in the top banner at ${fmtRect(v.a.rect)} (≤${NOTICE_TOP * 100}%), below the HUD row (ends ${(v.a.hud.hudTop.y1 * 100).toFixed(1)}%), centre region clear, taps pass through (${SHOT[type]}.png)`, v.probs.length === 0, v.probs);
    bannerSummary.push(`${type} "${v.text}": ${fmtRect(v.a.rect)}, centre clear=${v.probs.length === 0}`);
  }
  const bad = all.filter((x) => x.probs.length);
  check(`v8: every notice during the 27km run (${all.length}: ${[...new Set(all.map((x) => x.type))].join('/')}) stayed in the top ${NOTICE_TOP * 100}% with the centre clear`, all.length >= 3 && bad.length === 0, bad);
  bannerSummary.push(`all notices in the 27km run: ${all.length}, violations ${bad.length}, max bottom ${(Math.max(...all.map((x) => x.rect.y1)) * 100).toFixed(1)}%`);

  // 表示時間は v7 と同じ 2.0 秒（残り時間ぶん進めると消え、掲示板の帯・標識の表示が戻る）
  {
    s = await st(page);
    const left = s.noticeT;
    const mid = await page.evaluate((t) => window.__game.debug.simulate(t), Math.max(0, left - 0.2));
    const stillOn = await page.isVisible('#banner');
    const after = await page.evaluate(() => window.__game.debug.simulate(0.3));
    const gone = !(await page.isVisible('#banner'));
    check(`v8: notice duration unchanged (2.0s; ${left.toFixed(2)}s left after the heli event → still shown at ${mid.noticeT.toFixed(2)}s, hidden afterwards)`, left > 0 && left <= 2.0 && stillOn && gone && after.notice === '', { left, mid: mid.noticeT, stillOn, gone });
  }
  // JCT 標識（19.5% から下）が出ているときにお知らせが出ても重ならない（標識はそのまま見えている）
  {
    await page.evaluate(() => window.__game.debug.jctIn(0.45));
    await page.evaluate(() => window.__game.debug.simulate(0.1));
    await page.evaluate(() => window.__game.debug.notice('報道ヘリが上空に'));
    const a = await noticeAudit(page);
    const probs = noticeProblems(a, '報道ヘリが上空に');
    check(`v8: banner and the JCT sign shown together do not overlap (banner ${fmtRect(a.rect)}, sign from ${a.others.sign ? (a.others.sign.y0 * 100).toFixed(1) : '-'}%)`, probs.length === 0 && !!a.others.sign, { probs, others: a.others });
    await shot(page, '15g_notice_with_jct_sign');
    await page.evaluate(() => window.__game.debug.simulate(2.1));
  }
  // 衝突の瞬間の表示（ゴツン！）は v7 のまま画面中央。お知らせのバナーには出ない
  {
    await page.evaluate(() => { const g = window.__game.debug; g.ghost(false); g.clearCars(); g.noSpawn(true); });
    await page.evaluate(() => window.__game.debug.simulate(2.2));
    const px = (await st(page)).playerX;
    await page.evaluate((x) => window.__game.debug.spawn('truck', x, 30), px);
    for (let i = 0; i < 90 && (await st(page)).damage < 1; i++) await step(page, 1 / 30);
    await step(page, 0.1);
    const t = await page.evaluate(() => { const wr = document.getElementById('wrap').getBoundingClientRect(); const e = document.getElementById('toast'); const r = e.getBoundingClientRect(); return { text: e.textContent, y0: (r.top - wr.top) / wr.height, banner: document.getElementById('banner').classList.contains('hidden') ? '' : document.getElementById('banner').textContent }; });
    check(`v8: collision feedback unchanged — "${t.text}" still in the centre #toast (top ${(t.y0 * 100).toFixed(1)}%), not in the banner`, t.text === 'ゴツン！ 車体にへこみ' && Math.abs(t.y0 - 0.42) < 0.005 && !t.banner.includes('ゴツン'), t);
    await shot(page, '15e_hit_toast_centre');
  }
  check('v8 notice banner: no page errors', errors.length === 0, errors);
  await page.close();

  // 小さいスマホ・PC・縦長でも、いちばん長いお知らせが上部 20% 以内に1行で収まる
  const longest = await (async () => {
    const { page: p } = await openPage(browser, { width: 405, height: 720 });
    const r = await p.evaluate(() => {
      const G = window.GLogic, out = [];
      for (const D of Object.values(G.DECISIONS)) for (const side of ['left', 'right']) out.push(D.name + '：' + D[side].label + 'へ');
      for (const R of Object.values(G.ROUTES)) if (R.end && R.end.text) out.push(R.end.text);
      out.push('パトカー出動！', '報道ヘリが上空に');
      return out.sort((a, b) => b.length - a.length)[0];
    });
    await p.close();
    return r;
  })();
  for (const [name, vp] of [['360x640', { width: 360, height: 640 }], ['405x720', { width: 405, height: 720 }], ['pc_1280x800', { width: 1280, height: 800 }], ['tall_390x844', { width: 390, height: 844 }]]) {
    const { page: p, errors: e2 } = await openPage(browser, vp);
    await p.click('#startBtn');
    await p.evaluate(() => { window.__game.debug.ghost(true); window.__game.debug.simulate(0.5); });
    await p.evaluate((t) => window.__game.debug.notice(t), longest);
    const a = await noticeAudit(p);
    const probs = noticeProblems(a, longest);
    const minFont = a.wrapH * 0.017; // HUD の小さい文字（1.6cqh）より大きいこと
    if (name === '360x640') await shot(p, '15f_notice_longest_360x640');
    check(`v8 ${name}: longest notice "${longest}" fits on one line in the top banner (${fmtRect(a.rect)}, ${a.fontPx.toFixed(1)}px), centre clear`, probs.length === 0 && a.fontPx >= minFont && e2.length === 0, { probs, font: a.fontPx, minFont, e2 });
    bannerSummary.push(`${name} longest: ${fmtRect(a.rect)}, ${a.fontPx.toFixed(1)}px, ok=${probs.length === 0}`);
    await p.close();
  }
  await contactSheet(browser, ['15a_notice_route_entry', '15b_notice_transfer', '15c_notice_patrol', '15d_notice_heli', '15e_hit_toast_centre'].filter((f) => fs.existsSync(path.join(SHOTS, f + '.png')))
    .map((f) => [path.join(SHOTS, f + '.png'), f.replace(/^15\w_/, '')]), path.join(SHOTS, '15_notice_banner'), 5);
}
/** 画像を並べた一覧（cols 列、1枚 = 縦 360px）。ページ内の canvas で作る。24 枚ごとに 1 枚 */
/*
 * v9: スタートは SA の入口ランプを逆走して本線に合流する。
 *   - スタート直後・ランプ中盤・合流直前・合流直後（対向車あり）を撮る
 *   - 路面の矢印: 描画したメッシュの向きがプレイヤーの進行方向と逆（rampScreenAudit）＋画面上でも先端が手前（下）を向く（投影）＋矢印の頭の画素が白い
 *   - ランプ中は 0.0km・対向車なし・ダメージなし、ドラッグはランプの道幅でクランプ、合流で上部バナー「本線に合流！」（v8 の位置）
 *   - 連続走行: スタートから合流を経て本線まで一定間隔で撮り、各コマで前方の路面が開いている（画素）・メッシュの監査が通る
 */
const RAMP_DRIVE_DIR = path.join(SHOTS, 'ramp_drive');
/** 前方の路面の点（ランプ中はランプの中心線の上、合流点より先は本線の車線の上）を画面に投影して、路面の色か調べる */
async function roadOpenAhead(page, buf, box, dists) {
  const pts = await page.evaluate((dists) => {
    const G = window.GLogic, s = window.__game.state(), M = G.CFG.M_PER_KM, out = [];
    for (const a of dists) {
      const d = s.pos + a / M;
      const xs = d < 0 ? [-0.9, 0, 0.9].map((o) => G.rampCx(d) + o) : [-s.laneHalf * 0.55, 0, s.laneHalf * 0.55];
      for (const x of xs) out.push(Object.assign({ a, x, onRamp: d < 0 }, window.__game.debug.project(x, 0.02, -a)));
    }
    return out;
  }, dists);
  let ok = 0;
  const bad = [];
  const r = 0.01;
  for (const p of pts) {
    const inView = p.fx > 0.02 && p.fx < 0.98 && p.fy > 0.2 && p.fy < 0.98;
    if (!inView) { bad.push({ ...p, why: 'off-screen' }); continue; }
    const c = await regionColor(page, buf, box, [p.fx - r, p.fy - r * 0.56, p.fx + r, p.fy + r * 0.56]);
    const green = c.g > c.r + 18 && c.g > c.b + 18;
    const grayish = Math.abs(c.r - c.g) < 40 && Math.abs(c.g - c.b) < 45;
    if (!green && (grayish || c.lum > 200)) ok++; else bad.push({ ...p, c });
  }
  return { ok, of: pts.length, bad };
}
async function rampV9(browser) {
  console.log('v9 start on the SA entrance ramp (wrong way) → merge onto the main line');
  for (const f of fs.readdirSync(SHOTS)) if (/^16/.test(f)) fs.unlinkSync(path.join(SHOTS, f));
  const { page, errors } = await openPage(browser, { width: 405, height: 720 });
  await page.click('#startBtn'); // 本物の入力経路（スタートの SA はランダム。Math.random は固定してある）
  let s = await step(page, 0.1);
  const box = await wrapBox(page);
  const sa = s.sa;
  const cfg = await page.evaluate(() => { const C = window.GLogic.CFG; return { RAMP_KM: C.RAMP_KM, LIM: C.RAMP_LIM, M: C.M_PER_KM, FAR: C.RAMP_FAR_X }; });
  check(`v9: start → on the entrance ramp of ${sa} (dist ${s.dist.toFixed(3)} game km, ${Math.round(-s.dist * cfg.M)}m before the merge)`, s.phase === 'play' && s.ramp && s.dist < 0 && s.dist > -cfg.RAMP_KM && Math.abs(s.playerX - s.rampCx) < 1e-6);
  check(`v9: HUD on the ramp — 0.0 km, road name "${s.hwname}"`, (await page.textContent('#dist')).trim().startsWith('0.0') && s.hwname.includes(sa) && s.hwname.includes('入口'));
  // スタート直後: 矢印がプレイヤーの方を向いている
  const buf0 = await page.screenshot({ path: path.join(SHOTS, '16a_ramp_start_arrows.png') });
  const au = await page.evaluate(() => window.__game.debug.rampScreenAudit());
  const allAgainst = au.arrows.every((a) => a.against);
  check(`v9: every rendered arrow mesh points against the player's travel (${au.arrows.length} arrows, cos max ${Math.max(...au.arrows.map((a) => a.cos)).toFixed(4)})`, au.arrows.length >= 6 && allAgainst && au.rampVisible, au.arrows.map((a) => [a.id, +a.cos.toFixed(4)]));
  // 画面上: 見えている矢印の先端（向き dir の側）が尾より手前（画面の下）にある。頭の画素は白い
  const onScreen = await page.evaluate(() => {
    const G = window.GLogic, s = window.__game.state(), M = G.CFG.M_PER_KM, L = G.CFG.RAMP_ARROW_LEN, out = [];
    for (const a of G.rampArrows()) {
      const za = (a.d - s.pos) * M; // 前方 m
      if (za < 8 || za > 70) continue;
      const tipA = za + a.dir[1] * L / 2, tailA = za - a.dir[1] * L / 2;
      const tipX = a.x + a.dir[0] * L / 2, tailX = a.x - a.dir[0] * L / 2;
      // 頭の三角形の太い所（先端から 1.2m、幅 0.95m）
      const headA = za + a.dir[1] * (L / 2 - 1.2), headX = a.x + a.dir[0] * (L / 2 - 1.2);
      out.push({ id: a.id, za, tip: window.__game.debug.project(tipX, 0.02, -tipA), tail: window.__game.debug.project(tailX, 0.02, -tailA), head: window.__game.debug.project(headX, 0.02, -headA) });
    }
    return out;
  });
  const pointing = onScreen.filter((q) => q.tip.fy > q.tail.fy + 0.001);
  check(`v9: on screen, the visible arrows' tips are nearer the player (lower) than their tails (${pointing.length}/${onScreen.length}: ${onScreen.map((q) => `${q.id} tip y ${(q.tip.fy * 100).toFixed(1)}% vs tail ${(q.tail.fy * 100).toFixed(1)}%`).join('; ')})`, onScreen.length >= 2 && pointing.length === onScreen.length, onScreen);
  const heads = [];
  for (const q of onScreen.filter((q) => q.za < 30)) heads.push(await regionColor(page, buf0, box, [q.head.fx - 0.004, q.head.fy - 0.002, q.head.fx + 0.004, q.head.fy + 0.002]));
  check(`v9: the two nearest arrows' heads read white on the dark ramp surface (pixel check: ${heads.map((c) => c.lum).join(', ')})`, heads.length >= 2 && heads.every((c) => c.lum > 190), heads);
  // 標識（SA 名の看板）が画面に入っていて、緑の板
  // 色は文字の掛からない緑の地（「入口」の行の左の余白、テクスチャの x≈100/512・y≈240/300。板の y は下端）で測る。
  // 文字の上で測ると、system-ui の太さが環境で違うため白の割合が変わり、判定が揺れる
  const signP = await page.evaluate(() => { const G = window.GLogic, s = window.__game.state(), M = G.CFG.M_PER_KM; const b = G.rampSigns(s).find((p) => p.mat === 'rampSaSign'); return Object.assign({ text: b.text }, window.__game.debug.project(b.x - b.sx * 0.3, b.y + b.sy * 0.2, -((b.d - s.pos) * M + b.a))); });
  const signC = await regionColor(page, buf0, box, [signP.fx - 0.01, signP.fy - 0.006, signP.fx + 0.01, signP.fy + 0.006]);
  check(`v9: SA entrance sign "${signP.text} 入口" visible on screen (at ${(signP.fx * 100).toFixed(0)}%, ${(signP.fy * 100).toFixed(0)}%; green ${signC.r},${signC.g},${signC.b})`, signP.text === sa && signP.fx > 0 && signP.fx < 1 && signP.fy > 0.15 && signP.fy < 0.8 && signC.g > signC.r + 40 && signC.g > signC.b, { signP, signC });
  const logic = au.logic;
  check(`v9: ramp geometry audit — ${logic.samples} samples, ${logic.blocked.length} blocked, closest rail ${logic.minGap.toFixed(2)}m, merge range inside the main road, rail join ok`, logic.blocked.length === 0 && logic.mergeOk && logic.railJoinOk, logic.blocked.slice(0, 3));
  // ドラッグ: ランプの道幅でクランプ
  {
    const x0 = (await st(page)).playerX;
    await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.7);
    await page.mouse.down();
    await page.mouse.move(box.x + box.w * 0.25, box.y + box.h * 0.7, { steps: 4 });
    let s1 = await step(page, 0.3);
    const moved = s1.playerX - s1.rampCx;
    await page.mouse.move(box.x - 300, box.y + box.h * 0.7, { steps: 4 });
    s1 = await step(page, 0.4);
    const atEdge = s1.playerX - s1.rampCx;
    await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.7, { steps: 4 });
    await page.mouse.up();
    s1 = await step(page, 0.3);
    check(`v9: mouse drag on the ramp moves the car (offset from the ramp centre ${moved.toFixed(2)}m) and is clamped to the ramp width (−${cfg.LIM}m: ${atEdge.toFixed(3)})`, moved < -0.5 && Math.abs(atEdge + cfg.LIM) < 1e-6 && s1.damage === 0, { x0, moved, atEdge });
    await page.evaluate(() => { const g = window.__game.debug, s = window.__game.state(); g.setSteer(window.GLogic.rampCx(s.dist)); });
  }
  // ランプ中盤
  for (let i = 0; i < 200 && (await st(page)).dist < -cfg.RAMP_KM / 2; i++) await step(page, 1 / 30);
  s = await st(page);
  await shot(page, '16b_ramp_mid');
  check(`v9: mid-ramp (${Math.round(-s.dist * cfg.M)}m before the merge) — still 0.0 km, no oncoming cars, no damage`, s.ramp && s.km === '0.0' && (await page.textContent('#dist')).trim().startsWith('0.0') && s.cars.length === 0 && s.damage === 0, s);
  // 合流直前
  for (let i = 0; i < 300 && (await st(page)).dist < -0.035; i++) await step(page, 1 / 30);
  s = await st(page);
  await shot(page, '16c_ramp_before_merge');
  const beforeOpen = await roadOpenAhead(page, await page.screenshot(), box, [15, 30, 50]);
  check(`v9: just before the merge (${Math.round(-s.dist * cfg.M)}m) — still on the ramp at 0.0 km, no cars, no banner; road ahead open (${beforeOpen.ok}/${beforeOpen.of})`, s.ramp && s.km === '0.0' && s.cars.length === 0 && !s.notice && beforeOpen.ok >= beforeOpen.of - 1, beforeOpen.bad);
  // 合流の瞬間: 上部バナー
  await page.evaluate(() => window.__game.drainEvents());
  for (let i = 0; i < 100 && (await st(page)).ramp; i++) await step(page, 1 / 30);
  s = await st(page);
  const evs = await page.evaluate(() => window.__game.drainEvents());
  const merge = evs.find((e) => e.type === 'merge');
  const na = await noticeAudit(page);
  const nprobs = noticeProblems(na, '本線に合流！');
  check(`v9: merge after exactly the ramp length → banner "本線に合流！" in the v8 top banner (${fmtRect(na.rect)}), centre clear`, !s.ramp && !!merge && s.dist >= 0 && s.dist < 0.01 && s.notice === '本線に合流！' && nprobs.length === 0, { nprobs, dist: s.dist });
  bannerSummary.push(`v9 merge "本線に合流！": ${fmtRect(na.rect)}, centre clear=${nprobs.length === 0}`);
  check(`v9: at the merge the HUD switches to the main line ("${(await page.textContent('#hwname')).trim()}") and reads 0.0 km`, (await page.textContent('#hwname')).trim() === '東名高速' && (await page.textContent('#dist')).trim().startsWith('0.0') && s.seg.from === sa);
  await shot(page, '16d_merge_banner');
  // 合流直後: 対向車が出ている、距離が増える
  let carsSeen = null;
  for (let i = 0; i < 120; i++) {
    s = await step(page, 1 / 30);
    const near = s.cars.filter((c) => c.z > 20 && c.z < 90); // はっきり見える距離まで来た対向車
    if (near.length >= 1) { carsSeen = near; break; }
  }
  await shot(page, '16e_after_merge_traffic');
  const kmAfter = (await page.textContent('#dist')).trim();
  check(`v9: just after the merge — oncoming traffic present (${carsSeen ? carsSeen.map((c) => `${c.type}@${Math.round(c.z)}m`).join(', ') : 'none'}), distance counting (${parseFloat(kmAfter)} km), no damage`, !!carsSeen && parseFloat(kmAfter) > 0 && s.damage === 0, s.cars);
  const ma = await page.evaluate(() => window.__game.debug.audit());
  check(`v9: after the merge the main-line mesh audit is clean (${ma.meshes} meshes, ${ma.violations.length} violations, lines ok ${ma.lineOk})`, ma.violations.length === 0 && ma.lineOk && ma.rendered === ma.logicParts, ma.violations.slice(0, 3));
  check('v9 ramp: no page errors', errors.length === 0, errors);
  await contactSheet(browser, [['16a_ramp_start_arrows', 'start: arrows point at you'], ['16b_ramp_mid', 'mid-ramp'], ['16c_ramp_before_merge', 'before merge'], ['16d_merge_banner', 'merge: banner'], ['16e_after_merge_traffic', 'after merge: traffic']].map(([f, lb]) => [path.join(SHOTS, f + '.png'), lb]), path.join(SHOTS, '16_ramp_sequence'), 5);
  await page.close();

  // ---- 連続走行（スタート → 合流 → 本線）: 0.25 秒ごと（約 6m）に撮り、各コマで前方の路面が開いているか・監査 ----
  fs.mkdirSync(RAMP_DRIVE_DIR, { recursive: true });
  for (const f of fs.readdirSync(RAMP_DRIVE_DIR)) fs.unlinkSync(path.join(RAMP_DRIVE_DIR, f));
  for (const startSa of ['中井PA', '足柄SA']) {
    const { page: p, errors: e2 } = await openPage(browser, { width: 405, height: 720 });
    await p.click('#startBtn');
    await p.evaluate((sa) => { window.__game.debug.startAt(sa); }, startSa);
    await step(p, 1 / 30); // startAt は描画しないので 1 コマ進めて描く
    const frames = [];
    let k = 0, mergedAt = null;
    for (let guard = 0; guard < 80; guard++) {
      const sNow = await st(p);
      if (!sNow.ramp && mergedAt === null) mergedAt = sNow.t;
      if (mergedAt !== null && sNow.t - mergedAt > 3.0) break;
      const name = `${startSa}_${String(k++).padStart(2, '0')}_${sNow.ramp ? 'ramp' : 'main'}_${sNow.dist < 0 ? Math.round(-sNow.dist * cfg.M) + 'm_before' : Math.round(sNow.dist * cfg.M) + 'm_after'}`;
      const buf = await p.screenshot({ path: path.join(RAMP_DRIVE_DIR, name + '.png') });
      const open = await roadOpenAhead(p, buf, box, sNow.ramp ? [15, 30, 50] : [35, 60, 90]);
      const a = await p.evaluate(() => { const g = window.__game.debug; return { main: g.audit(), ramp: g.rampScreenAudit() }; });
      frames.push({ name, ramp: sNow.ramp, km: sNow.km, cars: sNow.cars.length, damage: sNow.damage, open, viol: a.main.violations.length, lineOk: a.main.lineOk, mism: a.main.rendered !== a.main.logicParts, rampBlocked: a.ramp.logic.blocked.length, arrowsAgainst: a.ramp.arrows.every((q) => q.against) });
      await step(p, 0.25);
    }
    const ramp = frames.filter((f) => f.ramp), main = frames.filter((f) => !f.ramp);
    const blocked = frames.filter((f) => f.open.ok < f.open.of - 1);
    check(`v9 continuous drive ${startSa}: ${frames.length} frames (${ramp.length} on the ramp, ${main.length} after the merge), road ahead open in every frame (pixel check ≥${9 - 1}/9) — ${frames.length - blocked.length}/${frames.length}`, ramp.length >= 15 && main.length >= 8 && blocked.length === 0, blocked.map((f) => [f.name, f.open.ok, f.open.bad.slice(0, 2)]));
    check(`v9 continuous drive ${startSa}: 0.0 km and no traffic on every ramp frame; distance > 0 and traffic after the merge`, ramp.every((f) => f.km === '0.0' && f.cars === 0 && f.damage === 0) && main.some((f) => f.cars > 0) && parseFloat(main[main.length - 1].km) > 0, frames.map((f) => [f.name, f.km, f.cars]));
    check(`v9 continuous drive ${startSa}: mesh audits clean in every frame (main corridor ${frames.reduce((n, f) => n + f.viol, 0)} violations, ramp ${frames.reduce((n, f) => n + f.rampBlocked, 0)} blocked, arrows against travel in all, lines ok, rendered == logic)`, frames.every((f) => f.viol === 0 && f.rampBlocked === 0 && f.arrowsAgainst && f.lineOk && !f.mism), frames.filter((f) => f.viol || f.rampBlocked || !f.arrowsAgainst || !f.lineOk || f.mism).map((f) => f.name));
    check(`v9 continuous drive ${startSa}: no page errors`, e2.length === 0, e2);
    await contactSheet(browser, frames.map((f) => [path.join(RAMP_DRIVE_DIR, f.name + '.png'), f.name.replace(startSa + '_', '')]), path.join(RAMP_DRIVE_DIR, `contact_${startSa}`), 6);
    await p.close();
  }
}

async function contactSheet(browser, items, outBase, cols) {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  for (let k = 0, n = 0; k < items.length; k += 24, n++) {
    const chunk = items.slice(k, k + 24).map(([f, label]) => [fs.readFileSync(f).toString('base64'), label]);
    const b64 = await page.evaluate(async ([chunk, cols]) => {
      const W = 203, H = 360, rows = Math.ceil(chunk.length / cols);
      const c = document.createElement('canvas'); c.width = W * cols; c.height = (H + 18) * rows;
      const g = c.getContext('2d'); g.fillStyle = '#111'; g.fillRect(0, 0, c.width, c.height);
      for (let i = 0; i < chunk.length; i++) {
        const img = new Image(); img.src = 'data:image/png;base64,' + chunk[i][0]; await img.decode();
        const x = (i % cols) * W, y = Math.floor(i / cols) * (H + 18);
        g.drawImage(img, x, y + 18, W, H);
        g.fillStyle = '#fff'; g.font = '12px sans-serif'; g.fillText(chunk[i][1], x + 4, y + 13);
      }
      return c.toDataURL('image/png').split(',')[1];
    }, [chunk, cols]);
    fs.writeFileSync(`${outBase}_${n + 1}.png`, Buffer.from(b64, 'base64'));
  }
  await page.close();
}

(async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  console.log('static checks');
  check('index.html has no banned anchor string', !html.includes('<a' + ' href='));
  check('index.html has no external script/link', !/<script[^>]+src=|<link[^>]+href=/i.test(html));
  check('index.html size < 3MB', html.length < 3 * 1024 * 1024, html.length);

  const browser = await chromium.launch();
  // v9: SCREENS_ONLY=v9 のときは v9 の入口ランプの画面テストだけ（作業中の確認用。ふつうは全部）
  if (process.env.SCREENS_ONLY === 'v9') {
    try { await rampV9(browser); } finally { await browser.close(); }
    if (bannerSummary.length) console.log('\nv9 banner positions:\n  ' + bannerSummary.join('\n  '));
    console.log(`\nscreens: ${pass} passed, ${fail} failed  (screenshots in shots/)`);
    process.exit(fail ? 1 : 0);
  }
  try {
    // ===== メインの流れ（405x720 = 9:16） =====
    console.log('main flow 405x720');
    const { page, errors } = await openPage(browser, { width: 405, height: 720 });
    await step(page, 1.5);
    await shot(page, '01_title');
    let box0 = await wrapBox(page);
    const titleSky = await regionColor(page, await page.screenshot(), box0, [0.05, 0.04, 0.95, 0.12]);
    check('title: daytime blue sky (pixel check)', isDaySky(titleSky), titleSky);
    const titleScene = await regionColor(page, await page.screenshot(), box0, [0.0, 0.04, 1.0, 0.36]);
    check('title: bright daylight scene in the upper third (not night/dusk)', titleScene.lum > 120 && titleScene.b > titleScene.r, titleScene);
    check('title shows version v9', (await page.textContent('#ver')).trim() === 'v9');
    const titleText = await page.textContent('#title');
    check('title shows game name', titleText.includes('SAで出口間違えた！') && titleText.includes('逆走ハイウェイ'));
    check('title explains "can\'t stop"', titleText.includes('止まれない'));
    check('title shows drag control + best', titleText.includes('ドラッグ') && /ベスト \d+\.\d km/.test(titleText));
    check('title phase', (await st(page)).phase === 'title');

    // 開始はボタンのクリック（本物の入力経路）
    await page.click('#startBtn');
    let s = await st(page);
    check('start button → play', s.phase === 'play');
    check('HUD visible', await page.isVisible('#hud'));

    // v9: スタートは SA の入口ランプ（ramp()で確かめる）。ここからは本線の振る舞いを撮るので、合流点から始める
    check('v9: start button → on the entrance ramp first', s.ramp === true && s.km === '0.0');
    await page.evaluate(() => window.__game.debug.skipRamp());
    // プレイ序盤: 早く気づく車・トラックが遠くから点滅しているところを撮る
    await page.evaluate(() => { const g = window.__game.debug; g.noSpawn(true); g.clearCars();
      g.spawn('early', 0.0, 105); g.spawn('truck', -3.6, 125); g.spawn('late', 3.6, 80); g.spawn('early', 3.6, 175); });
    let flashingShot = false, flashCar = null, flashBuf = null;
    for (let i = 0; i < 90 && !flashingShot; i++) {
      s = await step(page, 1 / 30);
      const on = s.cars.filter((c) => c.flashOn);
      if (on.length >= 2 && on.some((c) => c.type === 'late' && c.z < 45)) {
        await shot(page, '02_play_flashing'); flashingShot = true;
        flashBuf = await page.screenshot();
        flashCar = on.find((c) => c.type === 'late');
      }
    }
    check('gameplay screenshot with ≥2 cars flashing headlights', flashingShot, s.cars);
    {
      const bx = await wrapBox(page);
      const g = await regionColor(page, flashBuf || await page.screenshot(), bx, [0.05, 0.2, 0.95, 0.27]);
      check('gameplay: daytime blue sky (pixel check)', isDaySky(g), g);
      // パッシングの光が昼でも見える: 点滅中の車のライト位置の画素が、点灯中は白に近く、消灯中より十分明るい
      if (flashCar) {
        const front = (c) => page.evaluate(([x, z]) => window.__game.debug.project(x, 0.8, -(z - 2.6)), [c.x, c.z]);
        const p1 = await front(flashCar);
        const r1 = 0.025;
        const onC = await regionColor(page, flashBuf, bx, [p1.fx - r1, p1.fy - r1 * 0.56, p1.fx + r1, p1.fy + r1 * 0.56]);
        let offC = null;
        for (let i = 0; i < 20; i++) {
          s = await step(page, 1 / 120);
          const c = s.cars.find((q) => q.id === flashCar.id);
          if (c && !c.flashOn) {
            const p2 = await front(c);
            offC = await regionColor(page, await page.screenshot(), bx, [p2.fx - r1, p2.fy - r1 * 0.56, p2.fx + r1, p2.fy + r1 * 0.56]);
            break;
          }
        }
        check('flash visible in daylight: light spot near-white when ON and much brighter than OFF (pixel check)', onC.lum >= 225 && offC && onC.lum - offC.lum >= 50, { on: onC, off: offC });
      } else check('flash visible in daylight', false, 'no flashing car captured');
    }
    check('HUD shows distance/speed/highway', /\d+\.\d/.test(await page.textContent('#dist')) && (await page.textContent('#speed')).includes('km/h') && (await page.textContent('#hwname')).includes('東名'));
    {
      // v5: HUD の距離は実km（realDist）。ゲームkm より大きく、走ると増える
      const hud1 = parseFloat(await page.textContent('#dist'));
      const s1 = await st(page);
      const s2 = await step(page, 2.0);
      const hud2 = parseFloat(await page.textContent('#dist'));
      check(`v5: HUD distance = realDist (real km) and increases (${hud1} → ${hud2} km; game km ${s2.gameKm})`, hud1 === parseFloat(s1.km) && hud2 === parseFloat(s2.km) && s2.km === (Math.floor(s2.realDist * 10 + 1e-9) / 10).toFixed(1) && hud2 > hud1 && s2.realDist > s2.dist, { hud1, hud2, real: s2.realDist, game: s2.dist });
    }
    // 振る舞い: early は横へ避ける / late は近くで激しく点滅 / truck は少し寄るだけ
    s = await step(page, 1.0);
    const evs = await page.evaluate(() => window.__game.drainEvents());
    check('horn events fire (passing + horn)', evs.some((e) => e.type === 'horn'));
    await page.screenshot({ path: path.join(SHOTS, '02b_play_later.png') });

    // ===== v2: 対向車が自車を避ける様子（画面） =====
    // 自車は中央車線。早く気づく車 A を自車の車線の先に置き、少し後から B も同じ車線に出す。トラックは左の車線境界
    await page.evaluate(() => { const g = window.__game.debug; g.noSpawn(true); g.clearCars(); g.setDamage(0); g.setSteer(0); });
    await step(page, 0.6);
    const avoidIds = await page.evaluate(() => { const g = window.__game.debug;
      return { early: g.spawn('early', 0.15, 150), truck: g.spawn('truck', -1.8, 200) }; });
    let midShot = false, beforeShot = false, sawAway = null, truckAway = null;
    const watchTruck = () => { const tr = s.cars.find((c) => c.id === avoidIds.truck); if (tr && !truckAway && tr.targetX < tr.startX - 0.3 && tr.x < tr.startX - 0.05) truckAway = tr; };
    for (let i = 0; i < 150 && !midShot; i++) {
      s = await step(page, 1 / 30);
      watchTruck();
      if (i === 12) avoidIds.early2 = await page.evaluate(() => window.__game.debug.spawn('early', -0.1, 190));
      const e = s.cars.find((c) => c.id === avoidIds.early);
      if (!e) break;
      if (!beforeShot && e.reacting && Math.abs(e.x - e.startX) < 0.2 && e.flashOn) { await shot(page, '02c_avoid_before'); beforeShot = true; }
      // A: 自車の車線から 2.4m 以上ずれて前方 18〜45m（手前で、横に逃げたのがはっきり見える）。B: まだ自車の車線の奥で点滅しながら近づく
      const e2 = s.cars.find((c) => c.id === avoidIds.early2);
      if (Math.abs(e.x - s.playerX) >= 2.4 && e.z > 18 && e.z < 45 && e2 && e2.z > 60) {
        await shot(page, '02d_avoid_mid');
        midShot = true;
        sawAway = { A: { startX: e.startX, x: e.x, z: e.z }, B: { startX: e2.startX, x: e2.x, z: e2.z, reacting: e2.reacting, flashing: e2.flashing }, playerX: s.playerX };
      }
    }
    check('avoidance: "before" frame (early car reacting, still in your lane, flashing) (02c_avoid_before)', beforeShot);
    check('avoidance: early car A seen already moved aside (≥2.4m from your lane) while car B approaches flashing (02d_avoid_mid)', midShot && sawAway.B.flashing, sawAway);
    // 到着まで進めて、ぶつからずにすれ違うことを確認
    for (let i = 0; i < 90; i++) { s = await step(page, 1 / 30); watchTruck(); if (!s.cars.some((c) => c.id === avoidIds.early && c.z > -3)) break; }
    check('avoidance: truck (on the neighbouring lane boundary) also steers away from you', !!truckAway, truckAway);
    check('avoidance: early car passes without a collision', s.damage === 0, s.damage);
    // パニック車: 遅れて反応し、急ハンドルで逃げる（反応直後に撮る）
    await page.evaluate(() => { const g = window.__game.debug; g.clearCars(); g.setDamage(0); });
    const panicId = await page.evaluate(() => window.__game.debug.spawn('late', 0.2, 70));
    let panicShot = false, panicInfo = null;
    for (let i = 0; i < 90 && !panicShot; i++) {
      s = await step(page, 1 / 60);
      const c = s.cars.find((q) => q.id === panicId);
      if (!c) break;
      if (c.reacting && Math.abs(c.x - c.startX) > 0.6 && c.z > 6) { await shot(page, '02e_panic_swerve'); panicShot = true; panicInfo = c; }
    }
    check('panic car: reacts late and swerves away (02e_panic_swerve)', panicShot && panicInfo.targetX > panicInfo.startX, panicInfo);
    // ショーケースの車との接触はリセットして先へ（衝突は後の区間で確認する）
    await page.evaluate(() => { window.__game.debug.clearCars(); window.__game.debug.setDamage(0); });

    // ドラッグ操作（ポインタの実入力）
    const box = await wrapBox(page);
    const x0 = (await st(page)).playerX;
    await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.7);
    await page.mouse.down();
    await page.mouse.move(box.x + box.w * 0.2, box.y + box.h * 0.7, { steps: 5 });
    s = await step(page, 0.6);
    check('mouse drag left moves car left (continuous)', s.playerX < x0 - 1, { x0, x: s.playerX });
    await page.mouse.move(box.x - 300, box.y + box.h * 0.7, { steps: 5 });
    s = await step(page, 1.0);
    check('drag beyond edge is clamped to road width', Math.abs(s.playerX + s.limit) < 1e-6, { x: s.playerX, lim: s.limit });
    await page.mouse.up();

    // 電光掲示板「逆走車あり 注意」
    await page.evaluate(() => { window.__game.debug.clearCars(); window.__game.debug.board(); });
    s = await step(page, 1.2);
    check('VMS warning visible on HUD', await page.isVisible('#vms'));
    await shot(page, '03_vms_board');

    // JCT 標識（v4: 実在の決断点。用賀＝東名の終点、左 渋谷線／右 中央環状線）
    await page.evaluate(() => { window.__game.debug.clearCars(); window.__game.debug.jctIn(0.42, 'tomei:用賀'); window.__game.debug.setSteer(2.5); });
    s = await step(page, 1.6);
    check('junction sign visible', await page.isVisible('#sign'), s.jctRemaining);
    const signText = await page.textContent('#sign');
    check('v4: sign shows the real JCT (用賀) + its 2 real destinations', s.jct.name === '用賀' && signText.includes('用賀') && signText.includes('首都高・渋谷線 谷町方面') && signText.includes('首都高・中央環状線方面'), signText);
    const signDist = await page.textContent('#signDist');
    check('v5: sign distance (real km) = JCT cumulative real km − realDist (HUD)', signDist === 'あと ' + s.jctRemainingReal.toFixed(1) + 'km' && Math.abs(s.jctRemainingReal - (s.jct.real - s.realDist)) < 1e-9 && s.jctRemainingReal > s.jctRemaining, { signDist, real: s.jctRemainingReal, jct: s.jct.real, realDist: s.realDist });
    {
      const hudNow = parseFloat(await page.textContent('#dist'));
      check(`v5: HUD + sign remaining ≈ JCT's cumulative real km on screen (${hudNow} + ${signDist} ≈ ${s.jct.real})`, Math.abs(hudNow + parseFloat(signDist.replace(/[^\d.]/g, '')) - s.jct.real) <= 0.2, { hudNow, signDist, jct: s.jct.real });
    }
    check('selected side highlighted (right)', await page.evaluate(() => document.getElementById('destR').classList.contains('sel')));
    await shot(page, '04_jct_sign');
    const expectHw = s.jct.right.hw, expectLabel = s.jct.right.label;
    for (let i = 0; i < 300 && (await st(page)).route.length < 2; i++) await step(page, 0.1);
    s = await st(page);
    check('passing JCT on the right switches highway', s.route.length === 2 && s.hw === expectHw && s.route[1].text === expectLabel, s.route);
    // JCT 通過で出現が再開するので、撮影用にまた止める（ゲーム側の仕様どおり）
    await page.evaluate(() => { window.__game.debug.noSpawn(true); window.__game.debug.clearCars(); window.__game.debug.spawn('early', 0, 120); window.__game.debug.spawn('late', -1.6, 70); });
    // v3: 道幅は JCT から TAPER_KM（実 83m）かけて変わる。通過直後はまだ前の幅に近く（1フレームで飛ばない）、走りきると新しい幅になる
    const halfAtPass = s.roadHalf;
    const sNext = await step(page, 1 / 30);
    check('v3: road width does not jump at the JCT (per-frame change < 0.1m)', Math.abs(sNext.roadHalf - halfAtPass) < 0.1, { halfAtPass, next: sNext.roadHalf });
    s = await step(page, 3.5);
    await shot(page, '05_after_jct_' + s.hw);
    check('road width changed with highway (after the taper stretch)', Math.abs(s.roadHalf - (await page.evaluate((k) => window.GLogic.surfaceHalf(window.GLogic.HIGHWAYS[k]), s.hw))) < 0.05, s.roadHalf);

    // 首都高の昼の景色（JCT で入らなかった場合はデバッグで切り替えて撮る）
    if (s.hw !== 'shuto') {
      await page.evaluate(() => { const g = window.__game.debug; g.setHighway('shuto'); g.clearCars(); g.spawn('early', -1.6, 110); g.spawn('late', 1.6, 160); });
      s = await step(page, 1.0);
    }
    await shot(page, '05d_shuto_daytime');
    {
      // 首都高は空がビルで隠れるので、画面上半分の景色全体の明るさで見る（夜の版は暗い背景＋窓の灯だった）
      const sk = await regionColor(page, await page.screenshot(), await wrapBox(page), [0.0, 0.12, 1.0, 0.55]);
      check('shuto: daytime (upper half of the scene bright, not night)', sk.lum > 90, sk);
    }
    // 山間部のトンネル（JCT で中央道に入らなかった場合はデバッグで切り替える）
    if (s.hw !== 'chuo') { await page.evaluate(() => { window.__game.debug.setHighway('chuo'); window.__game.debug.clearCars(); }); s = await step(page, 0.5); }
    {
      for (let i = 0; i < 80 && !(await st(page)).inTunnel; i++) { await page.evaluate(() => window.__game.debug.clearCars()); await step(page, 0.25); }
      s = await step(page, 0.5);
      check('chuo: tunnel section reached', s.inTunnel);
      await shot(page, '05b_tunnel');
      const bx = await wrapBox(page);
      const tin = await regionColor(page, await page.screenshot(), bx, [0.05, 0.3, 0.95, 0.75]);
      for (let i = 0; i < 80 && (await st(page)).inTunnel; i++) { await page.evaluate(() => window.__game.debug.clearCars()); await step(page, 0.25); }
      // カメラは自車の約10m後ろなので、自車が出てから少し待つ（v5: 3.0s だと次のトンネルの山が空を隠すコマになったので 1.5s）
      s = await step(page, 1.5);
      for (let i = 0; i < 40 && s.inTunnel; i++) { await page.evaluate(() => window.__game.debug.clearCars()); s = await step(page, 0.25); }
      await shot(page, '05c_tunnel_exit_daylight');
      const tout = await regionColor(page, await page.screenshot(), bx, [0.05, 0.3, 0.95, 0.75]);
      // HUD（電光掲示板の帯・JCT 標識）に隠れない左上の空で見る
      const skyOut = await regionColor(page, await page.screenshot(), bx, [0.02, 0.14, 0.26, 0.19]);
      check('chuo: tunnel interior clearly darker than daylight outside', !s.inTunnel && tin.lum < tout.lum * 0.6, { tin, tout });
      check('chuo: back to daylight blue sky after the tunnel', isDaySky(skyOut), skyOut);
    }
    // 衝突2回 → ダメージ状態（煙）
    await page.evaluate(() => { const g = window.__game.debug; g.clearCars(); g.noSpawn(true); });
    check('no damage before the collision test', (await st(page)).damage === 0, (await st(page)).damage);
    for (let n = 1; n <= 2; n++) {
      const px = (await st(page)).playerX;
      await page.evaluate((x) => window.__game.debug.spawn('truck', x, 30), px);
      for (let i = 0; i < 60 && (await st(page)).damage < n; i++) await step(page, 1 / 30);
      check(`collision ${n} → damage ${n}`, (await st(page)).damage === n);
      if (n === 1) { s = await step(page, 0.1); await shot(page, '06_hit_flash'); check('invulnerable after hit', s.invuln > 0); }
      s = await step(page, 2.0);
    }
    await page.evaluate(() => window.__game.debug.clearCars());
    s = await step(page, 1.2);
    // トンネル内だと暗くて煙が見えにくいので、外に出てから撮る
    for (let i = 0; i < 60 && s.inTunnel; i++) { await page.evaluate(() => window.__game.debug.clearCars()); s = await step(page, 0.5); }
    check('damage HUD shows 2 hits', (await page.$$eval('#dmgBar i.hit', (a) => a.length)) === 2 && (await page.textContent('#dmgTxt')) === '煙が出てる');
    await shot(page, '07_damaged');

    // 後半の騒ぎ（パトカー）。v5: 実km 18km（realDist）で出動。衝突なし（ghost）でふつうに走って確かめる
    {
      await page.evaluate(() => { window.__game.debug.noSpawn(true); window.__game.debug.clearCars(); window.__game.debug.ghost(true); });
      let guard = 0;
      s = await st(page);
      while (!s.patrol && guard++ < 400) s = await page.evaluate(() => window.__game.debug.simulate(0.5));
      await page.evaluate(() => { window.__game.debug.ghost(false); window.__game.debug.noSpawn(true); window.__game.debug.clearCars(); });
      s = await step(page, 1.0);
      // 出動した瞬間の realDist（ゲームが出したイベントに記録される）
      const pev = (await page.evaluate(() => window.__game.drainEvents())).filter((e) => e.type === 'patrol');
      check(`v5: patrol dispatched at real km 18 (event at realDist ${pev[0] && pev[0].real.toFixed(2)}km; now ${s.realDist.toFixed(1)}km, game km ${s.gameKm})`, s.patrol === true && pev.length === 1 && pev[0].real >= 18 && pev[0].real < 18.3, pev);
    }
    await shot(page, '08_patrol');

    // 3回目 → 結果画面
    const px = (await st(page)).playerX;
    await page.evaluate((x) => window.__game.debug.spawn('truck', x, 30), px);
    for (let i = 0; i < 200 && (await st(page)).phase !== 'over'; i++) await step(page, 1 / 30);
    s = await st(page);
    check('3rd hit → result screen', s.phase === 'over' && await page.isVisible('#result'));
    const routeItems = await page.$$eval('#route li', (a) => a.map((li) => li.textContent));
    check('route list: start SA → JCT choice → end', routeItems.length >= 3 && /[SP]Aから逆走開始/.test(routeItems[0]), routeItems);
    check('v5: route row = cumulative real km (0.1 km) + "用賀で右 → <via>" (+ sign label)', routeItems.some((t) => /^\d+\.\dkm\u3000用賀で右 → 首都高 中央環状線経由/.test(t) && t.includes(expectLabel)), routeItems);
    check('v5: start row has no km, end row has real km + "<road>・<node>付近"', !/^\d+(\.\d)?km/.test(routeItems[0]) && /^\d+\.\dkm\u3000.+・.+付近で3回目の衝突/.test(routeItems[routeItems.length - 1]), routeItems);
    check('route list ends with crash', routeItems[routeItems.length - 1].includes('3回目の衝突'));
    check('v5: the result-screen note about route km vs score km is gone', !(await page.$('#routeNote')) && !(await page.textContent('#result')).includes('ゲーム内の距離'));
    check('result shows big distance', (await page.textContent('#resDist')).startsWith(s.km));
    {
      // v5: スコア == realDist、終了の行の km == スコア、最後の JCT/乗り継ぎの行の累計 ＋ 残区間 == スコア（小数1位）
      const score = parseFloat(await page.textContent('#resDist'));
      const kmOf = (t) => parseFloat(t.match(/^(\d+\.\d)km/)[1]);
      const endKm = kmOf(routeItems[routeItems.length - 1]);
      const rows = s.route.filter((r) => r.type === 'jct' || r.type === 'auto');
      const lastRow = rows[rows.length - 1];
      const lastShown = kmOf(routeItems[routeItems.length - 2]);
      const rest = s.realDist - lastRow.real;
      check(`v5: score ${score}km == realDist ${s.realDist.toFixed(2)} == end row ${endKm}km; last row ${lastShown}km + rest ${rest.toFixed(1)}km ≈ score`, score === parseFloat(s.km) && Math.abs(score - s.realDist) <= 0.1 && endKm === score && Math.abs(lastShown + rest - score) <= 0.15, { score, endKm, lastShown, rest, real: s.realDist });
      const stored = await page.evaluate((k) => { try { return localStorage.getItem(k); } catch (e) { return 'n/a'; } }, s.bestKey);
      check(`v5: best saved under the new key ${s.bestKey} (${stored})`, s.bestKey === 'gyakuso_best_v5' && (stored === 'n/a' || parseFloat(stored) === score), stored);
    }
    check('best updated on first run', (await page.textContent('#resBest')).includes('ベスト更新'));
    await shot(page, '09_result');
    await checkResultTitle(page, 'main result');

    // もう一度
    await page.click('#retryBtn');
    s = await st(page);
    check('retry → play with fresh state', s.phase === 'play' && s.damage === 0 && s.route.length === 1);

    // 無操作 / 端固定 / ドラッグ連打: 描画なしで走らせ、出現のたびに抜け道を検査（ゲーム内の検査）
    for (const mode of ['none', 'edgeL', 'edgeR', 'spam']) {
      try { if ((await st(page)).phase !== 'play') await page.click('#retryBtn', { timeout: 5000 }); }
      catch (e) { check('retry button clickable', false, await page.evaluate(() => ({ st: window.__game.state().phase, cls: document.getElementById('result').className }))); break; }
      const r = await page.evaluate((m) => window.__game.debug.policyRun(m, 600), mode);
      check(`${mode}: every spawn leaves an escape (${r.spawns} spawns, ended at ${r.km}km)`, r.unsafe === 0 && r.spawns >= 5, r);
      if (mode === 'none') check('none: no input → run ends by collisions', r.phase === 'over', r);
      else check(`${mode}: run ends within 600s`, r.phase === 'over', r);
      if (mode === 'spam') await shot(page, '09b_result_after_spam');
    }
    check('no page errors (main flow)', errors.length === 0, errors);
    await page.close();

    // ===== v3: 連続走行の撮影（ふつうのゲーム進行。250m ごと＋トンネルの手前・中・出口） =====
    await continuousDrive(browser);
    // ===== v5: 距離の統一（ベストの新キー・HUD の実km） =====
    await bestMigration(browser);
    await ebinaHud(browser);
    // ===== v6: 称号 — 少なくとも2つの異なる距離帯で、画面の称号が距離と対応する =====
    await titleBands(browser);
    {
      const bands = new Set(resultTitles.map(([, n]) => n));
      check(`v6: result-screen titles seen in ≥2 different distance bands (${resultTitles.map(([k, n]) => k + 'km→' + n).join(', ')})`, bands.size >= 2 && resultTitles.every(([k, n]) => n === expectTitle(k)), resultTitles);
    }

    // ===== v7: プリウス風の自車モデル =====
    await playerModelV7(browser);
    // ===== v8: お知らせは画面上部のバナー =====
    await noticeBannerV8(browser);
    // ===== v9: SA の入口ランプを逆走して本線に合流するスタート =====
    await rampV9(browser);

    // ===== 小さいスマホと PC で収まりを確認 =====
    for (const [name, vp] of [['360x640', { width: 360, height: 640 }], ['pc_1280x800', { width: 1280, height: 800 }]]) {
      console.log('layout ' + name);
      const { page: p, errors: e2 } = await openPage(browser, vp);
      await step(p, 0.5);
      await shot(p, `10_title_${name}`);
      const b = await wrapBox(p);
      check(`${name}: 9:16 area fits viewport`, b.w <= vp.width + 0.5 && b.h <= vp.height + 0.5 && Math.abs(b.w / b.h - 9 / 16) < 0.01, b);
      const btn = await p.evaluate(() => { const r = document.getElementById('startBtn').getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
      check(`${name}: start button inside screen`, btn.top >= b.y && btn.bottom <= b.y + b.h, btn);
      await p.click('#startBtn');
      await p.evaluate(() => { window.__game.debug.jctIn(0.4); });
      await step(p, 1.5);
      await shot(p, `11_play_${name}`);
      check(`${name}: no page errors`, e2.length === 0, e2);
      await p.close();
    }
  } finally {
    await browser.close();
  }
  if (bannerSummary.length) console.log('\nv8/v9 banner positions:\n  ' + bannerSummary.join('\n  '));
  console.log(`\nscreens: ${pass} passed, ${fail} failed  (screenshots in shots/)`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
