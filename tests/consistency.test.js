// v5: 表示する距離の一貫性テスト（ブラウザ不要）: node --test tests/consistency.test.js
// 経路リストの累計実km・スコア・HUD（realDist）・JCT 標識の残り距離が、同じ実km で一致すること。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const L = require(path.join(__dirname, '..', 'src', 'logic.js'));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const TOL = 0.1;

/**
 * 1回の走行を見張る。毎フレーム:
 *   - realDist が単調増加（減らない）
 *   - realDist は区間ごとの比例配分（ロジックとは別に、いまの区間の d0/len/realStart/real から計算し直して比べる）
 *   - 標識が出ている間は、その値（実km）を記録しておき、JCT を通過して経路の行（累計実km）が分かったら
 *     「標識の残り == 行の累計実km − その時点の realDist」を確かめる
 *   - JCT・乗り継ぎを通過したら「行の累計実km == 通過時点の realDist」
 */
function watchRun(s, rng, steer, maxSec) {
  const out = { rows: 0, signs: 0, frames: 0, maxSignErr: 0, maxRowErr: 0, maxPropErr: 0 };
  let prev = s.realDist, t = 0;
  let pending = []; // 標識の値（このあと通過する JCT 用）
  const dt = 1 / 30;
  while (s.phase !== 'over' && t < maxSec) {
    steer(s, t);
    const r0 = s.route.length;
    const beforeReal = s.realDist; // 通過フレームの直前
    L.update(s, dt, rng);
    t += dt; out.frames++;
    assert.ok(s.realDist >= prev - 1e-9, `realDist must not decrease: ${prev} → ${s.realDist}`);
    prev = s.realDist;
    if (s.phase === 'play') {
      const g = s.seg;
      const indep = g.realStart + g.real * Math.min(1, Math.max(0, (s.dist - g.d0) / g.len));
      out.maxPropErr = Math.max(out.maxPropErr, Math.abs(indep - s.realDist));
      assert.ok(Math.abs(indep - s.realDist) < 1e-9, 'realDist = legStartReal + legRealKm × clamp((dist − legStartGame) / legGameKm)');
    }
    for (let i = r0; i < s.route.length; i++) {
      const row = s.route[i];
      if (row.type !== 'jct' && row.type !== 'auto') continue;
      // 通過時点の realDist は、このフレームの前後の realDist の間にある（前後の差は 1 フレーム分＝ 0.1 実km 未満）
      assert.ok(row.real >= beforeReal - 1e-9 && row.real <= s.realDist + 1e-9, `row ${row.name} ${row.real} within [${beforeReal}, ${s.realDist}]`);
      const e = Math.abs(row.real - s.realDist);
      out.maxRowErr = Math.max(out.maxRowErr, e);
      assert.ok(e <= TOL, `route row ${row.name}: cumulative ${row.real} vs realDist ${s.realDist}`);
      out.rows++;
      if (row.type === 'jct') {
        for (const p of pending) {
          const e2 = Math.abs(p.sign - (row.real - p.realDist));
          out.maxSignErr = Math.max(out.maxSignErr, e2);
          assert.ok(e2 <= TOL, `sign ${p.sign} at ${p.realDist} vs ${row.name} ${row.real}`);
          out.signs++;
        }
        pending = [];
      }
    }
    const sr = L.jctRemainingReal(s);
    if (sr !== null) {
      pending.push({ sign: sr, realDist: s.realDist });
      // 画面と同じ丸め（小数1位）でも矛盾しない
      assert.ok(Math.abs(parseFloat(sr.toFixed(1)) + s.realDist - s.jct.real) <= TOL);
    }
  }
  return out;
}

test('v5 一貫性: 長い走行（衝突なし）で、JCT 通過ごとに 経路の累計実km == realDist、標識の残り == 次JCTの累計 − realDist、realDist は単調増加', () => {
  let rows = 0, signs = 0, edges = new Set(), maxRow = 0, maxSign = 0;
  for (const sa of L.SA_NAMES) {
    for (let seed = 1; seed <= 6; seed++) {
      const rng = mulberry32(seed * 31 + sa.length);
      const s = L.startRun(L.createState(rng), rng, { sa });
      s.ghost = true; // 衝突だけ無効。出現・速度・交通量はふつう
      let side = rng() < 0.5 ? -99 : 99, lastJ = null;
      const o = watchRun(s, rng, (st) => {
        if (st.jct && st.jct.key !== lastJ) { lastJ = st.jct.key; side = rng() < 0.5 ? -99 : 99; }
        L.setSteer(st, st.jct ? side : 0);
      }, 240);
      rows += o.rows; signs += o.signs; maxRow = Math.max(maxRow, o.maxRowErr); maxSign = Math.max(maxSign, o.maxSignErr);
      for (const r of s.route) if (r.edge) edges.add(r.edge);
    }
  }
  console.log(`  ${rows} JCT/乗り継ぎ rows, ${signs} sign frames checked; max |row − realDist| ${maxRow.toFixed(3)}, max sign error ${maxSign.toExponential(1)}; edges: ${[...edges].join(',')}`);
  assert.ok(rows >= 60, `rows checked: ${rows}`);
  assert.ok(signs >= 1000, `sign frames checked: ${signs}`);
  assert.ok(edges.size >= 4, '接続辺（圏央道・新東名など）も通る');
});

test('v5 一貫性: ふつうの走行（衝突あり）で、ゲームオーバー時に スコア == realDist、最後の行の累計＋残区間 == スコア', () => {
  const dodger = (s) => {
    const near = s.cars.filter((c) => c.z > -3 && c.z < 45 && !c.hit);
    const free = L.findFreeIntervals(near.flatMap((c) => [{ x: c.x, w: c.w }, { x: c.targetX, w: c.w }]), L.currentLimit(s));
    if (!free.length) return;
    const px = s.player.x;
    if (free.some(([a, b]) => px >= a + 0.2 && px <= b - 0.2)) return;
    const f = free.reduce((p, q) => (q[1] - q[0] > p[1] - p[0] ? q : p));
    L.setSteer(s, (f[0] + f[1]) / 2);
  };
  let overs = 0, withJct = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const rng = mulberry32(seed);
    const s = L.startRun(L.createState(rng), rng);
    watchRun(s, rng, seed % 2 ? dodger : () => {}, 600);
    assert.equal(s.phase, 'over');
    overs++;
    const end = s.route.at(-1);
    assert.equal(end.type, 'end');
    // スコア（結果画面の数字）は realDist を表示用に丸めたもの
    const score = parseFloat(L.formatKm(s.realDist));
    assert.ok(Math.abs(score - s.realDist) <= TOL, `score ${score} vs realDist ${s.realDist}`);
    assert.ok(Math.abs(end.real - s.realDist) < 1e-9, '終了の行の累計実km == realDist');
    assert.equal(L.formatKm(end.real), L.formatKm(s.realDist), '終了の行とスコアは同じ表示');
    // 最後の JCT/乗り継ぎ（無ければスタート 0km）の累計 ＋ いまの区間の途中分（区間の形から計算し直す）＝ スコア
    const last = s.route.filter((r) => r.type !== 'end').at(-1);
    const g = s.seg;
    let partial = g.real * Math.min(1, Math.max(0, (s.dist - g.d0) / g.len));
    partial += g.realStart - last.real; // 最後の行のあとに通過したランドマークの区間（経路に出ない）
    assert.ok(Math.abs(last.real + partial - score) <= TOL, `${last.real} + ${partial} vs ${score}`);
    if (last.type !== 'start') withJct++;
    // 衝突後（クラッシュ演出中）は realDist も止まる
    assert.ok(Math.abs(s.realDist - L.realAt(s)) < 1e-9);
  }
  console.log(`  ${overs} runs ended; ${withJct} of them after passing a JCT/transfer`);
  assert.ok(withJct >= 5, `runs that passed a JCT before game over: ${withJct}`);
});

test('v5 一貫性: 足柄SA スタート → 海老名JCT 通過時の realDist は 38km（HUD の表示もこの値）', () => {
  const rng = mulberry32(1);
  const s = L.startRun(L.createState(rng), rng, { sa: '足柄SA' });
  s.spawnT = 1e9; s.ghost = true;
  let at = null, guard = 0;
  while (at === null && guard++ < 1e6) {
    L.setSteer(s, s.jct && s.jct.name === '海老名JCT' ? 99 : -99);
    L.update(s, 1 / 30, rng); s.spawnT = 1e9;
    const row = s.route.find((r) => r.name === '海老名JCT');
    if (row) at = { row: row.real, realDist: s.realDist, hud: L.formatKm(s.realDist) };
  }
  console.log(`  海老名JCT: row ${at.row}km, realDist ${at.realDist.toFixed(2)}km, HUD ${at.hud}`);
  assert.equal(at.row, 38);
  assert.ok(Math.abs(at.realDist - 38) <= TOL);
  assert.match(at.hud, /^38\.\d$/);
});

test('v5: 比例配分は接続辺（圏央道・新東名）も辺の実km で行う', () => {
  for (const [key, side, edge] of [['tomei:海老名JCT', 'right', 'kenooN'], ['tomei:伊勢原JCT', 'right', 'shinTomei']]) {
    const rng = mulberry32(4);
    const s = L.startRun(L.createState(rng), rng);
    s.spawnT = 1e9; s.ghost = true;
    L.debugNextDecision(s, 0.3, key);
    while (!s.seg.edge) { L.setSteer(s, side === 'right' ? 99 : -99); L.update(s, 1 / 30, rng); s.spawnT = 1e9; }
    assert.equal(s.seg.edge, edge);
    assert.equal(s.legRealKm, L.EDGES[edge].real);
    assert.equal(s.legGameKm, L.segLen(L.EDGES[edge].real));
    const start = s.legStartReal;
    s.dist = s.legStartGame + s.legGameKm / 2;
    assert.ok(Math.abs(L.updateRealDist(s) - (start + L.EDGES[edge].real / 2)) < 1e-9, 'halfway through the edge = half its real km');
  }
});
