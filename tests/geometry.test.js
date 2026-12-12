// v3: ワールドの幾何の監査（ブラウザ不要）: node --test tests/geometry.test.js
// 長い走行（3つの高速・JCT の乗り換え・トンネル2本以上）を細かい刻みでサンプルし、毎回:
//   1. 景色・トンネル・門型のどの部品も、道路の「空けておく帯」（|x| < CLEAR_HALF、0 ≤ y < CLEAR_H）に入らない
//   2. 標識・電光掲示板の板に景色が重ならない
//   3. 景色の持ち主（高速）が、その位置を走った高速と一致し、種類もその高速のものだけ
//   4. 自車のそば（前方 0〜SWAP_GAP）の景色は前のサンプルとまったく同じ（使い回し・乗り換えで飛んだり消えたりしない）
//   5. 路面の幅・車線の線・ガードレールの位置は1フレームで飛ばない（乗り換えは TAPER_KM かけて変わる）
//   6. 物の高さの基準（地面）がその高速の地面と一致（浮いたり沈んだりしない）
// を確かめる。サンプル数と違反数を出力する。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const L = require(path.join(__dirname, '..', 'src', 'logic.js'));
const { CFG, HIGHWAYS } = L;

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

const KINDS = {
  tomei: new Set(['pole', 'arm', 'head', 'hill', 'town']),
  shuto: new Set(['pole', 'arm', 'head', 'tower']),
  chuo: new Set(['mtn', 'tree']),
};
const GROUNDED = new Set(['pole', 'hill', 'town', 'tower', 'mtn', 'tree']);
const M = CFG.M_PER_KM;

/** 部品の範囲をワールドの前方距離（m、絶対）で */
function worldBox(p) {
  const b = L.partBox(p);
  const z = p.d * M;
  return { x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1, z0: z + b.a0, z1: z + b.a1 };
}
const overlap3 = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1 && a.z0 < b.z1 && b.z0 < a.z1;
const sameGeom = (a, b) => ['kind', 'x', 'y', 'sx', 'sy', 'sz', 'a', 'd', 'theme', 'mat'].every((k) => a[k] === b[k]);

/**
 * 監査つきの長い走行。JCT ではまだ回数の少ない高速を選ぶ（中央道は2回以上）。衝突はさせない（幾何だけを見る）。
 * 返り値: 集計と違反の一覧
 */
/**
 * v4: 実在の路線グラフを走る。JCT の選び方（どのスタートからでも、首都高の接続辺 → 中央道 → 圏央道（接続辺）→ 中央道 に入る）:
 *   用賀・大橋JCT は右（中央環状線の接続辺）、西新宿JCT は左（4号新宿線）、高井戸で中央道へ、
 *   八王子JCT は中央道を走ってきたときだけ右（圏央道、中央道に2回入るまで）、海老名JCT は中央道に入ったあとは右（圏央道）。ほかは左。
 * opts.teleport: 指定のノードから走り始める（長いトンネルの監査用）。opts.untilPos: その位置まで走る
 */
function pickSide(j, visits, hw) {
  switch (j.name) {
    case '用賀': case '大橋JCT': return 'right';
    case '八王子JCT': return hw === 'chuo' && visits.chuo < 2 ? 'right' : 'left'; // 中央道から圏央道へ出て、海老名JCT から戻って中央道へ
    case '海老名JCT': return visits.chuo >= 1 ? 'right' : 'left';
    default: return 'left';
  }
}
function auditRun(seed, opts = {}) {
  const dt = opts.dt || 1 / 60;
  const rng = mulberry32(seed);
  const s = L.startRun(L.createState(rng), rng, { sa: opts.sa });
  if (opts.teleport) { s.dist = s.pos = 0.5; L.debugTeleport(s, opts.teleport); s.route.push({ type: 'jct', dist: s.dist - 0.4, hw: s.hw }); }
  const visits = { tomei: 1, shuto: 0, chuo: 0 };
  const edges = new Set();
  const V = { corridor: [], board: [], theme: [], kind: [], pop: [], jump: [], ground: [], boardInTunnel: [] };
  let samples = 0, partsChecked = 0, tunnelPassages = 0, wasIn = false, jcts = 0, maxDHalf = 0, maxDMark = 0;
  let prev = null, prevX = null;
  const tunnelsSeen = new Set();
  const note = (arr, v) => { if (arr.length < 20) arr.push(v); arr.n = (arr.n || 0) + 1; };
  const more = () => (opts.untilPos ? s.dist < opts.untilPos
    : (s.dist < (opts.minKm || 12) || visits.chuo < 2 || tunnelPassages < 2 || visits.shuto < 1 || edges.size < 2) && s.dist < 60);
  while (more()) {
    // 操作: JCT が近いときは決めた側へ。それ以外は中央付近をゆっくり左右に
    const jr = L.jctRemaining(s);
    if (jr !== null) L.setSteer(s, pickSide(s.jct, visits, s.hw) === 'left' ? -99 : 99);
    else L.setSteer(s, Math.sin(s.t * 0.7) * 2);
    s.invuln = 99; // 幾何の監査なので衝突で止めない
    const hwBefore = s.hw;
    L.update(s, dt, rng);
    if (s.hw !== hwBefore) { visits[s.hw]++; jcts++; }
    if (s.seg.edge) edges.add(s.seg.edge);
    const inT = L.inTunnel(s);
    if (wasIn && !inT) tunnelPassages++;
    wasIn = inT;

    // ---- サンプル ----
    samples++;
    const pos = L.worldPos(s);
    const parts = L.worldParts(s);
    partsChecked += parts.length;
    // 1. 空けておく帯
    for (const p of L.corridorViolations(parts)) note(V.corridor, { at: +pos.toFixed(3), id: p.id, box: L.partBox(p) });
    // 2. 板と景色
    const boards = parts.filter((p) => p.board).map(worldBox);
    const scen = parts.filter((p) => !p.structure);
    for (const b of boards) for (const p of scen) if (overlap3(b, worldBox(p))) note(V.board, { at: pos, id: p.id });
    // 3. 持ち主と種類（route の記録から独立に計算）
    const owner = (d) => {
      let hw = 'tomei';
      for (const r of s.route) if ((r.type === 'jct' || r.type === 'auto') && d >= r.dist) hw = r.hw; // v4: 高井戸・小牧JCT の乗り継ぎも
      return hw;
    };
    for (const p of scen) {
      if (p.tunnel) { tunnelsSeen.add(p.tunnel); if (owner(p.d) !== 'chuo') note(V.theme, { at: pos, id: p.id, owner: owner(p.d) }); continue; }
      if (p.theme !== owner(p.d)) note(V.theme, { at: pos, id: p.id, theme: p.theme, owner: owner(p.d) });
      if (!KINDS[p.theme].has(p.part)) note(V.kind, { at: pos, id: p.id, part: p.part });
      // 6. 地面
      if (GROUNDED.has(p.part) && p.y !== L.groundY(p.theme)) note(V.ground, { at: pos, id: p.id, y: p.y });
    }
    for (const p of parts.filter((q) => q.part === 'post')) if (p.y !== L.groundY(s.hw)) note(V.ground, { at: pos, id: p.id, y: p.y });
    for (const d of s.boards) {
      if (L.tunnelSegments(s, d - 1, d + 1).some(([a, b]) => d >= a - CFG.BOARD_TUN_BEFORE && d <= b + CFG.BOARD_TUN_AFTER)) note(V.boardInTunnel, { at: pos, d });
    }
    // 4. そばの景色は前のサンプルと同じ
    const map = new Map(scen.map((p) => [p.id, p]));
    if (prev) {
      const near = (p) => { const b = worldBox(p); return b.z1 > (pos - 0.03) * M && b.z0 < (pos + CFG.SWAP_GAP * 0.9) * M; };
      for (const p of scen) if (near(p)) {
        const q = prev.get(p.id);
        if (!q || !sameGeom(p, q)) note(V.pop, { at: +pos.toFixed(3), id: p.id, appeared: !q });
      }
      for (const [id, q] of prev) if (near(q) && !map.has(id)) note(V.pop, { at: +pos.toFixed(3), id, vanished: true });
    }
    prev = map;
    // 5. 断面が飛ばない
    const xs = L.crossSection(s);
    const xNow = { half: xs.half, lh: xs.laneHalf, m0: xs.marks[0], m1: xs.marks[1], rail: xs.half + CFG.RAIL_OFF };
    if (Math.abs(s.roadHalf - xs.half) > 1e-9) note(V.jump, { at: pos, roadHalf: s.roadHalf, half: xs.half });
    if (prevX) {
      const dh = Math.max(Math.abs(xNow.half - prevX.half), Math.abs(xNow.lh - prevX.lh), Math.abs(xNow.rail - prevX.rail));
      const dm = Math.max(Math.abs(xNow.m0 - prevX.m0), Math.abs(xNow.m1 - prevX.m1));
      maxDHalf = Math.max(maxDHalf, dh); maxDMark = Math.max(maxDMark, dm);
      if (dh > 0.1 || dm > 0.1) note(V.jump, { at: pos, dh, dm });
    }
    prevX = xNow;
  }
  return { s, samples, partsChecked, tunnelPassages, tunnelsSeen: tunnelsSeen.size, jcts, visits, V, maxDHalf, maxDMark, edges: [...edges] };
}
const count = (V) => Object.values(V).reduce((a, v) => a + (v.n || 0), 0);

test('v3/v4 幾何の監査: 実在の路線を長く走る（3つの高速・JCT・接続辺・トンネル2本以上）で、景色が道路に入らない・乗り換えで飛ばない', () => {
  let totalSamples = 0, totalParts = 0, totalViol = 0;
  // 3つのスタート（足柄SA・海老名SA・港北PA）。乱数の種も変える
  for (const [seed, sa] of [[1, '足柄SA'], [2, '海老名SA'], [3, '港北PA']]) {
    const r = auditRun(seed, { sa });
    totalSamples += r.samples; totalParts += r.partsChecked; totalViol += count(r.V);
    const summary = Object.fromEntries(Object.entries(r.V).map(([k, v]) => [k, v.n || 0]));
    const path = r.s.route.filter((q) => q.type !== 'start').map((q) => (q.type === 'jct' ? `${q.name}${q.side === 'left' ? '左' : '右'}` : q.name)).join('→');
    console.log(`  seed ${seed} ${sa}: ${r.s.dist.toFixed(2)}km, ${r.samples} samples, ${r.partsChecked} part checks, theme changes ${r.jcts}, visits ${JSON.stringify(r.visits)}, edges ${r.edges.join(',')}, tunnel passages ${r.tunnelPassages}, max per-frame Δwidth ${r.maxDHalf.toFixed(4)}m / Δmark ${r.maxDMark.toFixed(4)}m, violations ${JSON.stringify(summary)}`);
    console.log(`    route: ${path}`);
    assert.ok(r.visits.tomei >= 1 && r.visits.shuto >= 1 && r.visits.chuo >= 2, 'all three highways visited');
    assert.ok(r.jcts >= 3, 'at least 3 highway transitions');
    assert.ok(r.edges.length >= 2, 'at least 2 connector edges driven');
    assert.ok(r.tunnelPassages >= 2, 'at least 2 full tunnel passages');
    for (const [k, v] of Object.entries(r.V)) assert.equal(v.n || 0, 0, `${k} violations: ${JSON.stringify(v.slice(0, 5))}`);
  }
  console.log(`  GEOMETRY AUDIT TOTAL: ${totalSamples} samples, ${totalParts} part checks, ${totalViol} violations`);
});

test('v4 幾何の監査: 笹子トンネル・恵那山トンネル（区間の大半を占める長いトンネル）を通り抜けても、景色が道路に入らない', () => {
  for (const [from, name] of [['chuo:大月JCT', '笹子トンネル'], ['chuo:駒ヶ根', '恵那山トンネル']]) {
    // 区間の終点（勝沼・中津川）の 0.5km 先まで
    const rng0 = mulberry32(5);
    const probe = L.startRun(L.createState(rng0), rng0);
    probe.dist = probe.pos = 0.5; L.debugTeleport(probe, from);
    const r = auditRun(5, { teleport: from, untilPos: probe.seg.d1 + 0.5 });
    const summary = Object.fromEntries(Object.entries(r.V).map(([k, v]) => [k, v.n || 0]));
    console.log(`  ${name}: ${r.samples} samples, ${r.partsChecked} part checks, tunnel passages ${r.tunnelPassages}, violations ${JSON.stringify(summary)}`);
    assert.ok(r.tunnelPassages >= 1, `${name} passed through`);
    for (const [k, v] of Object.entries(r.V)) assert.equal(v.n || 0, 0, `${name} ${k} violations: ${JSON.stringify(v.slice(0, 5))}`);
  }
});

test('v3 空けておく帯: いちばん広い高速の路面＋ガードレール/壁＋余裕より広い', () => {
  for (const k of L.HW_KEYS) {
    const h = HIGHWAYS[k];
    assert.ok(CFG.CLEAR_HALF >= L.surfaceHalf(h) + CFG.WALL_OFF + 0.35 / 2 + 0.5, k);
  }
  // 自車・トラックの屋根より高い
  assert.ok(CFG.CLEAR_H > 3.4 + 1.5);
});

test('v3 トンネル: 開口は路面より広く、梁は CLEAR_H より上、山は出口の先へはみ出さない', () => {
  const rng = mulberry32(4);
  const s = L.startRun(L.createState(rng), rng);
  L.debugTeleport(s, 'chuo:上野原'); // 上野原→大月JCT（決断点）
  const segs = L.tunnelSegments(s, s.seg.d0, s.seg.d1);
  assert.ok(segs.length >= 2);
  // JCT の手前で短く切られるトンネルも含めて
  for (const sg of segs) {
    const parts = L.tunnelParts(s, sg);
    const Lm = (sg[1] - sg[0]) * CFG.M_PER_KM;
    assert.deepEqual(L.corridorViolations(parts), []);
    const get = (n) => parts.find((p) => p.part === n);
    const open = L.partBox(get('inPillarR')).x0 - L.partBox(get('inPillarL')).x1;
    assert.ok(open > 2 * (L.surfaceHalf(HIGHWAYS.chuo) + CFG.RAIL_OFF) + 4, 'opening clearly wider than the road + rails');
    assert.ok(L.partBox(get('inLintel')).y0 >= CFG.CLEAR_H, 'lintel above clearance');
    const roof = L.partBox(get('roof'));
    assert.ok(roof.a0 >= -1e-9 && roof.a1 <= Lm + 1e-9, 'roof mountain stays within the tunnel length');
    assert.ok(roof.y0 >= CFG.CLEAR_H);
    for (const n of ['sideL', 'sideR']) assert.ok(Math.abs(L.partBox(get(n)).x0 < 0 ? L.partBox(get(n)).x1 : L.partBox(get(n)).x0) > CFG.CLEAR_HALF);
  }
  // 最後のトンネルは JCT の手前で終わる
  assert.ok(segs[segs.length - 1][1] <= s.jct.d - 0.12 + 1e-9);
  // 長いトンネル（笹子）も同じ形
  L.debugTeleport(s, 'chuo:大月JCT');
  const [long] = L.tunnelSegments(s, s.seg.d0, s.seg.d1);
  assert.equal(long.name, '笹子トンネル');
  assert.deepEqual(L.corridorViolations(L.tunnelParts(s, long)), []);
});

test('v3 門型標識・電光掲示板: 柱は空けておく帯の外、板の下端はトラックより十分高い', () => {
  for (const k of L.HW_KEYS) {
    const half = L.surfaceHalf(HIGHWAYS[k]);
    const g = L.gantryDims(half), v = L.vmsDims(half);
    assert.ok(g.postX - g.postW / 2 >= CFG.CLEAR_HALF && v.postX - v.postW / 2 >= CFG.CLEAR_HALF, k);
    assert.ok(g.signY - g.signH / 2 >= CFG.CLEAR_H && v.panelY - v.panelH / 2 >= CFG.CLEAR_H, k);
    assert.ok(g.beamY - g.beamH / 2 >= g.signY + g.signH / 2 - 1e-9, 'beam above the sign');
    assert.ok(Math.abs(v.panelX) + v.panelW / 2 < v.postX, 'VMS panel between the posts');
  }
});

test('v3 乗り換え: 道幅・車線の線は JCT から TAPER_KM かけてなめらかに変わり、自車の可動範囲も飛ばない', () => {
  const rng = mulberry32(7);
  const s = L.startRun(L.createState(rng), rng);
  s.spawnT = 1e9;
  L.debugNextDecision(s, 1.0, 'tomei:用賀'); // 用賀: 右 = 首都高 中央環状線（接続辺）
  L.setSteer(s, 99);
  let prevLim = L.currentLimit(s), maxD = 0, passedAt = null, doneAt = null;
  const until = s.jct.d + 0.5; // 通過すると s.jct は次の JCT に変わるので、先に決めておく
  while (s.dist < until) {
    L.setSteer(s, 99);
    s.invuln = 99;
    L.update(s, 1 / 60, rng);
    s.spawnT = 1e9;
    if (passedAt === null && s.hw === 'shuto') passedAt = s.dist;
    if (passedAt !== null && doneAt === null && Math.abs(s.roadHalf - L.surfaceHalf(HIGHWAYS.shuto)) < 1e-9) doneAt = s.dist;
    const lim = L.currentLimit(s);
    maxD = Math.max(maxD, Math.abs(lim - prevLim));
    prevLim = lim;
  }
  assert.ok(maxD < 0.1, `limit changed by ${maxD} in one frame`);
  assert.ok(doneAt - passedAt > CFG.TAPER_KM * 0.95, 'taper takes a stretch of road');
  const xs = L.crossSection(s);
  assert.equal(xs.markCount, 1); // 首都高は2車線
});
