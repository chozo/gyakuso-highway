// v4: 実在の路線グラフのテスト（ブラウザ不要）: node --test tests/graph.test.js
//   1. 強連結（どの区間からでも全区間へ行ける・行き止まりなし・全決断点から全路線へ到達可能）
//   2. 各路線のノード順序と kp の単調性、区間距離と kp 差の整合（±3km）
//   3. 区間のゲーム内長さ = clamp(実km/6, 1.2, 3.2)、決断点・接続辺・方面名が V4_NOTES どおり
//   4. 経路ログの累計実km（足柄SA → 海老名JCT 右 38km → 八王子JCT 71km）
//   5. 笹子・恵那山トンネルが、その区間の大半を占める長いトンネルとして出る
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const L = require(path.join(__dirname, '..', 'src', 'logic.js'));
const { CFG, ROUTES, EDGES, DECISIONS } = L;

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

/** 全区間（路線の区間＋接続辺）。id = "leg:路線:出発ノード" / "edge:名前" */
function allSegs() {
  const out = new Map();
  for (const rk of Object.keys(ROUTES)) {
    const R = ROUTES[rk];
    for (let i = 0; i < R.nodes.length - 1; i++) {
      const sp = L.legFrom(rk + ':' + R.nodes[i][0]);
      out.set('leg:' + sp.fromKey, sp);
    }
  }
  for (const ek of Object.keys(EDGES)) out.set('edge:' + ek, L.edgeSeg(ek));
  return out;
}
const segId = (sp) => (sp.kind === 'edge' ? 'edge:' + sp.edge : 'leg:' + sp.fromKey);
/** 区間の次に来うる区間（決断点なら左右、それ以外は路線の続き／乗り継ぎ） */
function successors(sp) {
  const D = DECISIONS[sp.to];
  if (D) return [L.optionSeg(D.left), L.optionSeg(D.right)];
  return [L.legFrom(sp.to)];
}
function reach(fromId, segs) {
  const seen = new Set([fromId]), q = [fromId];
  while (q.length) {
    const id = q.shift();
    for (const n of successors(segs.get(id))) {
      const nid = segId(n);
      assert.ok(segs.has(nid), `successor ${nid} is a known segment`);
      if (!seen.has(nid)) { seen.add(nid); q.push(nid); }
    }
  }
  return seen;
}

test('v4 グラフ: 強連結（どの区間からでも全区間へ到達・行き止まりなし）', () => {
  const segs = allSegs();
  let pairs = 0;
  for (const [id, sp] of segs) {
    const nx = successors(sp);
    assert.ok(nx.length >= 1, `${id} has a successor (no dead end)`);
    const r = reach(id, segs);
    assert.equal(r.size, segs.size, `${id} reaches all ${segs.size} segments (reached ${r.size})`);
    pairs += r.size;
  }
  console.log(`  ${segs.size} segments (${[...segs.values()].filter((s) => s.kind === 'leg').length} legs + ${Object.keys(EDGES).length} connector edges), ${Object.keys(DECISIONS).length} decision JCTs, ${pairs} reachable pairs`);
});

test('v4 グラフ: 全決断点の左右どちらからも、東名・首都高・中央道の全路線へ到達できる', () => {
  const segs = allSegs();
  for (const [key, D] of Object.entries(DECISIONS)) {
    for (const side of ['left', 'right']) {
      const r = reach(segId(L.optionSeg(D[side])), segs);
      const routes = new Set([...r].map((id) => segs.get(id)).filter((s) => s.kind === 'leg').map((s) => s.route));
      assert.deepEqual([...routes].sort(), ['chuo', 'shuto', 'tomei'], `${key} ${side}`);
    }
  }
});

test('v4 グラフ: 各路線のノード順序・kp の単調性・区間距離と kp 差の整合（±3km）', () => {
  const expectOrder = {
    tomei: ['小牧JCT', '春日井', '名古屋IC', '豊田JCT', '岡崎', '豊川', '三ヶ日JCT', '浜松', '磐田', '掛川', '吉田', '静岡', '清水JCT', '富士', '沼津', '裾野', '御殿場JCT', '足柄SA', '鮎沢PA', '大井松田', '中井PA', '秦野中井', '伊勢原JCT', '海老名SA', '海老名JCT', '厚木', '横浜町田', '港北PA', '横浜青葉JCT', '東名川崎', '用賀'],
    shuto: ['用賀', '池尻', '大橋JCT', '谷町JCT', '三宅坂JCT', '新宿', '幡ヶ谷', '永福', '高井戸'],
    chuo: ['高井戸', '調布', '国立府中', '八王子JCT', '相模湖', '上野原', '大月JCT', '勝沼', '一宮御坂', '甲府昭和JCT', '双葉JCT', '韮崎', '小淵沢', '諏訪南', '諏訪', '岡谷JCT', '塩尻', '伊那', '駒ヶ根', '中津川', '多治見JCT', '土岐JCT', '小牧JCT'],
  };
  const expectLegs = {
    tomei: [9, 14, 15, 19, 22, 22, 13, 15, 18, 17, 18, 14, 18, 15, 13, 11, 6, 7, 9, 5, 5, 6, 4, 2, 5, 9, 3, 5, 6, 11],
    shuto: [3, 1.5, 3.5, 1.5, 4, 3, 2, 3],
    chuo: [11, 8, 18, 9, 14, 17, 17, 8, 7, 7, 7, 16, 18, 7, 7, 13, 26, 18, 30, 25, 8, 20],
  };
  let maxErr = 0;
  for (const [rk, R] of Object.entries(ROUTES)) {
    assert.deepEqual(R.nodes.map((n) => n[0]), expectOrder[rk], `${rk} node order`);
    assert.deepEqual(R.nodes.slice(1).map((n) => n[1]), expectLegs[rk], `${rk} leg real km as specified`);
    for (let i = 1; i < R.nodes.length; i++) {
      const dk = (R.nodes[i][2] - R.nodes[i - 1][2]) * R.kpDir;
      assert.ok(dk > 0, `${rk} kp monotonic at ${R.nodes[i][0]}`);
      const err = Math.abs(dk - R.nodes[i][1]);
      maxErr = Math.max(maxErr, err);
      assert.ok(err <= 3, `${rk} ${R.nodes[i - 1][0]}→${R.nodes[i][0]}: leg ${R.nodes[i][1]}km vs kp diff ${dk.toFixed(1)}km`);
    }
    // 累計でも大きく矛盾しない（全体の 3% 以内）
    const total = R.nodes.slice(1).reduce((a, n) => a + n[1], 0);
    const kpSpan = Math.abs(R.nodes[R.nodes.length - 1][2] - R.nodes[0][2]);
    assert.ok(Math.abs(total - kpSpan) <= Math.max(3, total * 0.03), `${rk} total ${total} vs kp span ${kpSpan}`);
  }
  console.log(`  max |leg - kp diff| = ${maxErr.toFixed(1)}km`);
  // 決めた kp: 東名 用賀 ≈ 0、中央道 高井戸 = 0
  assert.ok(Math.abs(ROUTES.tomei.nodes.at(-1)[2]) <= 1);
  assert.equal(ROUTES.chuo.nodes[0][2], 0);
  // スタートの SA/PA の kp は V4_NOTES の値と ±1km
  for (const [sa, kp] of Object.entries(L.SA_KP)) {
    const n = ROUTES.tomei.nodes.find((q) => q[0] === sa);
    assert.ok(n && Math.abs(n[2] - kp) <= 1, `${sa} kp ${n && n[2]} vs ${kp}`);
  }
  assert.deepEqual([...L.SA_NAMES].sort(), Object.keys(L.SA_KP).sort());
});

test('v4 グラフ: 区間のゲーム内長さ = clamp(実km/6, 1.2, 3.2)、接続辺の実km と景色が V4_NOTES どおり', () => {
  assert.equal(L.segLen(2), 1.2);
  assert.equal(L.segLen(9), 1.5);
  assert.equal(L.segLen(17), 17 / 6);
  assert.equal(L.segLen(30), 3.2);
  const E = (ek) => [EDGES[ek].from, EDGES[ek].to, EDGES[ek].real, EDGES[ek].hw];
  assert.deepEqual(E('fujigokoW'), ['tomei:御殿場JCT', 'chuo:大月JCT', 37, 'chuo']);
  assert.deepEqual(E('fujigokoE'), ['chuo:大月JCT', 'tomei:御殿場JCT', 37, 'chuo']);
  assert.deepEqual(E('shinTomei'), ['tomei:伊勢原JCT', 'tomei:御殿場JCT', 38, 'tomei']);
  assert.deepEqual(E('kenooN'), ['tomei:海老名JCT', 'chuo:八王子JCT', 33, 'tomei']);
  assert.deepEqual(E('kenooS'), ['chuo:八王子JCT', 'tomei:海老名JCT', 33, 'tomei']);
  assert.deepEqual(E('tokaiKanjo'), ['chuo:土岐JCT', 'tomei:豊田JCT', 45, 'tomei']);
  assert.deepEqual(E('c2Yoga'), ['tomei:用賀', 'shuto:大橋JCT', 4, 'shuto']);
  assert.deepEqual(E('c2North'), ['shuto:大橋JCT', 'shuto:西新宿JCT', 6, 'shuto']);
  assert.deepEqual(E('c2Loop'), ['shuto:西新宿JCT', 'shuto:大橋JCT', 40, 'shuto']);
  assert.deepEqual(E('c1Tanimachi'), ['shuto:谷町JCT', 'shuto:三宅坂JCT', 6, 'shuto']);
  assert.deepEqual(E('c1Miyakezaka'), ['shuto:三宅坂JCT', 'shuto:谷町JCT', 6, 'shuto']);
  // 決断点は V4_NOTES の [JCT] だけ。左右の行き先
  assert.deepEqual(Object.keys(DECISIONS).sort(), ['chuo:八王子JCT', 'chuo:土岐JCT', 'chuo:大月JCT', 'shuto:三宅坂JCT', 'shuto:大橋JCT', 'shuto:西新宿JCT', 'shuto:谷町JCT', 'tomei:伊勢原JCT', 'tomei:御殿場JCT', 'tomei:海老名JCT', 'tomei:用賀'].sort());
  const go = (k, side) => { const o = DECISIONS[k][side]; return o.edge ? 'edge:' + o.edge : 'go:' + o.go; };
  assert.equal(go('tomei:御殿場JCT', 'left'), 'go:tomei:御殿場JCT');
  assert.equal(go('tomei:御殿場JCT', 'right'), 'edge:fujigokoW');
  assert.equal(go('tomei:伊勢原JCT', 'right'), 'edge:shinTomei');
  assert.equal(go('tomei:海老名JCT', 'right'), 'edge:kenooN');
  assert.equal(go('tomei:用賀', 'left'), 'go:shuto:用賀');
  assert.equal(go('tomei:用賀', 'right'), 'edge:c2Yoga');
  assert.equal(go('shuto:大橋JCT', 'right'), 'edge:c2North');
  assert.equal(go('shuto:西新宿JCT', 'left'), 'go:shuto:新宿');
  assert.equal(go('shuto:西新宿JCT', 'right'), 'edge:c2Loop');
  assert.equal(go('shuto:谷町JCT', 'right'), 'edge:c1Tanimachi');
  assert.equal(go('shuto:三宅坂JCT', 'right'), 'edge:c1Miyakezaka');
  assert.equal(go('chuo:八王子JCT', 'right'), 'edge:kenooS');
  assert.equal(go('chuo:大月JCT', 'right'), 'edge:fujigokoE');
  assert.equal(go('chuo:土岐JCT', 'right'), 'edge:tokaiKanjo');
  assert.match(DECISIONS['tomei:御殿場JCT'].right.via, /東富士五湖道路・富士吉田線経由/);
  assert.match(DECISIONS['tomei:海老名JCT'].right.via, /圏央道経由/);
  assert.match(DECISIONS['shuto:西新宿JCT'].right.via, /中央環状線を一周/);
  // 路線の終点: 首都高 高井戸 → 中央道 高井戸、中央道 小牧JCT → 東名 小牧JCT（決断なしで自動）
  assert.deepEqual([L.legFrom('shuto:高井戸').fromKey, L.legFrom('shuto:高井戸').transfer.text], ['chuo:高井戸', '高井戸から中央道へ']);
  assert.deepEqual([L.legFrom('chuo:小牧JCT').fromKey, L.legFrom('chuo:小牧JCT').transfer.text], ['tomei:小牧JCT', '小牧JCTから東名へ']);
  assert.throws(() => L.legFrom('nowhere:x'));
});

/** 決まった経路で走る（衝突なし・出現なし）。pick(jct) → 'left' | 'right' */
function drive(sa, pick, stopWhen, maxKm = 80) {
  const rng = mulberry32(1);
  const s = L.startRun(L.createState(rng), rng, { sa });
  s.spawnT = 1e9;
  const landmarks = [];
  while (!stopWhen(s) && s.dist < maxKm) {
    if (s.jct) L.setSteer(s, pick(s.jct) === 'left' ? -99 : 99);
    s.invuln = 99;
    L.update(s, 1 / 20, rng);
    s.spawnT = 1e9;
    for (const e of s.events) if (e.type === 'landmark') landmarks.push(e.name);
  }
  return { s, landmarks };
}

test('v4 経路ログ: 累計実km（足柄SA → 海老名JCT 右 38km → 八王子JCT 左 71km）・ランドマークは経路に出ない', () => {
  const plan = { '海老名JCT': 'right', '八王子JCT': 'left' };
  const { s, landmarks } = drive('足柄SA', (j) => plan[j.name] || 'left', (s) => s.route.filter((r) => r.type === 'jct').length >= 3);
  const rows = s.route.filter((r) => r.type === 'jct');
  console.log('  ' + s.route.map((r) => `${r.real === undefined ? '' : Math.round(r.real) + 'km '}${r.name || ''} ${r.side || ''} ${r.text}`).join(' / '));
  assert.equal(s.route[0].text, '東名・足柄SAから逆走開始');
  assert.equal(rows[0].name, '伊勢原JCT'); assert.equal(rows[0].side, 'left'); assert.equal(Math.round(rows[0].real), 32);
  assert.equal(rows[1].name, '海老名JCT'); assert.equal(rows[1].side, 'right'); assert.equal(Math.round(rows[1].real), 38);
  assert.equal(rows[1].via, '圏央道経由・中央道 長野方面');
  assert.equal(rows[2].name, '八王子JCT'); assert.equal(rows[2].side, 'left'); assert.equal(Math.round(rows[2].real), 71);
  assert.equal(rows[2].text, '中央道・長野方面');
  assert.equal(s.hw, 'chuo');
  // ランドマーク（鮎沢PA・大井松田…）は通過したが、経路には出ない
  assert.ok(landmarks.includes('鮎沢PA') && landmarks.includes('海老名SA'), landmarks.join(','));
  assert.ok(!s.route.some((r) => r.name === '鮎沢PA' || r.name === '海老名SA'));
  // 区間内の実km は線形に増える（ゲームkm の進み方とは別）
  const r1 = L.realAt(s), d = s.dist;
  assert.ok(r1 > 71 && r1 < 71 + 9 + 1e-9, `real km now ${r1}`);
  assert.ok(Math.abs(L.realAt(s, s.seg.d0 + s.seg.len / 2) - (s.seg.realStart + s.seg.real / 2)) < 1e-9);
  // v5: HUD・スコアの距離は realDist（実km）そのもの
  assert.ok(d < r1);
  assert.ok(Math.abs(s.realDist - r1) < 1e-9, `realDist ${s.realDist} == realAt ${r1}`);
});

test('v4 経路ログ: 首都高から中央道への乗り継ぎ（高井戸）と、小牧JCT から東名への自動合流が記録される', () => {
  // 港北PA → 用賀 左 → 首都高（大橋 左・谷町 左・三宅坂 左）→ 高井戸 → 中央道 … 土岐JCT 左 → 小牧JCT → 東名
  const { s } = drive('港北PA', () => 'left', (s) => s.route.some((r) => r.text === '小牧JCTから東名へ'), 200);
  const auto = s.route.filter((r) => r.type === 'auto');
  assert.deepEqual(auto.map((r) => r.text), ['高井戸から中央道へ', '小牧JCTから東名へ']);
  // 港北PA→用賀 22km（5+6+11）、用賀→高井戸 21.5km、高井戸→小牧JCT 311km
  assert.ok(Math.abs(auto[0].real - (22 + 21.5)) < 1e-9, auto[0].real);
  assert.ok(Math.abs(auto[1].real - (22 + 21.5 + 311)) < 1e-9, auto[1].real);
  assert.equal(s.hw, 'tomei');
  assert.equal(s.seg.fromKey, 'tomei:小牧JCT');
});

test('v4 トンネル: 笹子（大月JCT→勝沼）・恵那山（駒ヶ根→中津川）は区間の大半を占める長いトンネル', () => {
  for (const [from, name, realKm] of [['chuo:大月JCT', '笹子トンネル', 4.7], ['chuo:駒ヶ根', '恵那山トンネル', 8.5]]) {
    const rng = mulberry32(3);
    const s = L.startRun(L.createState(rng), rng);
    s.dist = s.pos = 1;
    L.debugTeleport(s, from);
    const seg = s.seg;
    const ts = L.tunnelSegments(s, seg.d0, seg.d1);
    assert.equal(ts.length, 1, `${name}: one long tunnel in the segment`);
    const [a, b] = ts[0];
    assert.equal(ts[0].name, name);
    assert.equal(ts[0].km, realKm);
    const frac = (b - a) / seg.len;
    console.log(`  ${name}: ${(b - a).toFixed(2)} game km of a ${seg.len.toFixed(2)} km segment (${(frac * 100).toFixed(0)}%)`);
    assert.ok(frac > 0.6, `${name} covers most of the segment (${frac})`);
    assert.ok(a >= seg.d0 + CFG.TUNNEL_START - 1e-9 && b <= seg.d1 - 0.12, 'does not cross the nodes');
    s.dist = (a + b) / 2;
    assert.equal(L.inTunnel(s), true);
    const near = L.longTunnelNear(s);
    assert.ok(near && near.inside && near.name === name);
    // トンネルの部品は道路の空けておく帯に入らない
    assert.deepEqual(L.corridorViolations(L.tunnelParts(s, ts[0])), []);
  }
  // 他の中央道の区間は短いトンネル（名前なし）
  const rng = mulberry32(3);
  const s = L.startRun(L.createState(rng), rng);
  L.debugTeleport(s, 'chuo:勝沼');
  assert.ok(L.tunnelSegments(s, s.seg.d0, s.seg.d1).every((t) => !t.name && t[1] - t[0] <= CFG.TUNNEL_LEN + 1e-9));
});

test('v4 結果の「〜付近で終了」: いまの路線名と近いほうのノード', () => {
  const rng = mulberry32(2);
  const s = L.startRun(L.createState(rng), rng, { sa: '海老名SA' });
  s.dist = s.seg.d0 + s.seg.len * 0.8; // 海老名SA→海老名JCT の 8 割
  assert.deepEqual(L.whereNow(s), { short: '東名', road: '東名高速', near: '海老名JCT' });
  s.spawnT = 1e9;
  for (let n = 0; n < 3; n++) { L.applyHit(s, null); s.invuln = 0; }
  const end = s.route.at(-1);
  assert.equal(end.type, 'end');
  assert.equal(end.text, '東名・海老名JCT付近で3回目の衝突。ここで終了');
  assert.ok(Math.abs(end.real - 1.6) < 1e-9, end.real);
});
