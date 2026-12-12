// v9: SA の入口ランプを逆走して本線に合流するスタート（ブラウザ不要）: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const L = require(path.join(__dirname, '..', 'src', 'logic.js'));
const { CFG } = L;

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
const DT = 1 / 30;
const begin = (seed, sa) => { const rng = mulberry32(seed); const s = L.startRun(L.createState(rng), rng, sa ? { sa } : {}); return { s, rng }; };
/** ランプを走り切るまで進める（合流したフレームで止まる）。各フレームの様子を返す */
function driveRamp(s, rng, steer) {
  const frames = [];
  for (let i = 0; i < 2000 && s.ramp; i++) {
    const tx = steer ? steer(s, i) : null;
    if (tx !== null && tx !== undefined) L.setSteer(s, tx);
    const before = { dist: s.dist, x: s.player.x };
    L.update(s, DT, rng);
    frames.push({ i, dist: s.dist, real: s.realDist, ramp: s.ramp, x: s.player.x, range: L.steerRange(s), cars: s.cars.length, boards: s.boards.length, damage: s.damage, events: s.events.map((e) => e.type), before });
  }
  return frames;
}

test('v9: ランプの長さは 0.4 ゲームkm（= 133m）で固定。開始速度で約 5.5 秒（数秒）で抜ける', () => {
  assert.equal(CFG.RAMP_KM, 0.4);
  assert.ok(CFG.RAMP_KM >= 0.3 && CFG.RAMP_KM <= 0.5, 'V9_NOTES の目安 0.3〜0.5 ゲームkm');
  assert.equal(Math.round(CFG.RAMP_KM * CFG.M_PER_KM), 133);
  const { s, rng } = begin(1, '足柄SA');
  const frames = driveRamp(s, rng);
  const sec = frames.length * DT;
  assert.ok(sec > 4.5 && sec < 6.5, `ramp took ${sec.toFixed(2)}s`);
  // 1車線＋路肩（4.8m）、自車が動ける幅は片側 1.4m
  assert.equal(CFG.RAMP_LANE_W, 3.6);
  assert.equal(CFG.RAMP_HALF, 2.4);
  assert.ok(Math.abs(CFG.RAMP_LIM - 1.4) < 1e-9);
});

test('v9: スタート直後は入口ランプの上（プレイ中・距離 0.0km・スタート SA は 5つからランダムのまま・経路の文は v8 と同じ）', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const { s } = begin(seed);
    seen.add(s.sa);
    assert.equal(s.phase, 'play');
    assert.equal(s.ramp, true);
    assert.equal(s.dist, -CFG.RAMP_KM);
    assert.equal(s.realDist, 0);
    assert.equal(L.formatKm(s.realDist), '0.0');
    assert.equal(s.player.x, L.rampCx(s.dist));
    assert.equal(s.player.x, CFG.RAMP_FAR_X, 'SA 側（本線の右）から');
    assert.equal(s.cars.length, 0);
    assert.equal(s.route[0].text, `東名・${s.sa}から逆走開始`);
    assert.equal(s.seg.from, s.sa, '路線グラフはスタート SA のノードから（v8 と同じ開始位置）');
    assert.equal(s.seg.d0, 0, '路線グラフの出発点 = 合流点（ワールドの位置 0）');
  }
  assert.deepEqual([...seen].sort(), [...L.SA_NAMES].sort());
  // タイトル画面の状態はランプではない
  assert.equal(L.createState(mulberry32(1)).ramp, false);
});

test('v9: ランプ中は距離が増えない（realDist・表示とも 0.0km）、対向車は出ない、ダメージも無い', () => {
  for (const sa of L.SA_NAMES) {
    const { s, rng } = begin(7, sa);
    const frames = driveRamp(s, rng, (st, i) => (Math.floor(i / 20) % 2 ? -99 : 99)); // 左右に振り続ける
    const onRamp = frames.filter((f) => f.ramp);
    assert.ok(onRamp.length > 100, `${sa}: ${onRamp.length} ramp frames`);
    for (const f of onRamp) {
      assert.equal(f.real, 0, `${sa}: realDist stays 0 on the ramp (dist ${f.dist})`);
      assert.equal(f.cars, 0, `${sa}: no oncoming traffic on the ramp`);
      assert.ok(!f.events.includes('spawn') && !f.events.includes('hit'));
      assert.equal(f.damage, 0);
      assert.equal(f.boards, 0, 'no VMS board placed before the merge');
    }
    assert.equal(s.stats.spawns, 0, 'no spawn before the merge');
  }
  // 自車の上に車を置いても、ランプ中はぶつからない（衝突判定もしない）
  const { s, rng } = begin(3, '海老名SA');
  for (let i = 0; i < 30; i++) L.update(s, DT, rng);
  const car = L.makeCar(s, 'truck', s.player.x, 0, rng);
  s.cars.push(car);
  L.update(s, DT, rng);
  assert.equal(s.damage, 0);
  assert.ok(!s.events.some((e) => e.type === 'hit'));
});

test('v9: ランプ長を走りきった瞬間に本線のフェーズへ（merge イベントは1回、そのフレームで dist ≥ 0、前のフレームまでは dist < 0）', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const { s, rng } = begin(seed);
    const frames = driveRamp(s, rng);
    const last = frames[frames.length - 1];
    assert.equal(last.ramp, false);
    assert.ok(last.dist >= 0 && last.before.dist < 0, 'transition exactly when the ramp length is covered');
    assert.ok(frames.slice(0, -1).every((f) => f.ramp && f.dist < 0));
    const merges = frames.flatMap((f) => f.events).filter((e) => e === 'merge');
    assert.equal(merges.length, 1);
    // 走ったゲームkm = ランプ長（1フレーム分の誤差まで）
    const travelled = last.dist - -CFG.RAMP_KM;
    assert.ok(Math.abs(travelled - CFG.RAMP_KM) < (s.speed / 3600) * CFG.DIST_SCALE * DT + 1e-9, `travelled ${travelled}`);
    assert.ok(s.mergeT > 0);
    // その後はもう merge しない
    for (let i = 0; i < 60; i++) { L.update(s, DT, rng); assert.ok(!s.events.some((e) => e.type === 'merge')); }
  }
});

test('v9: 合流後は距離の加算と対向車の出現が始まる（合流時点が 0.0km、路線グラフはスタート SA から）', () => {
  for (const sa of L.SA_NAMES) {
    const { s, rng } = begin(11, sa);
    driveRamp(s, rng);
    assert.equal(L.formatKm(s.realDist), '0.0', `${sa}: 0.0km at the merge`);
    assert.equal(s.seg.from, sa);
    assert.equal(s.stats.spawns, 0);
    let firstSpawnT = null;
    const t0 = s.t, r0 = s.realDist;
    for (let i = 0; i < 90; i++) {
      L.update(s, DT, rng);
      if (firstSpawnT === null && s.events.some((e) => e.type === 'spawn')) firstSpawnT = s.t - t0;
    }
    assert.ok(firstSpawnT !== null && firstSpawnT <= CFG.MERGE_SPAWN + 2 * DT, `${sa}: first oncoming car ${firstSpawnT}s after the merge`);
    assert.ok(s.cars.length >= 1, `${sa}: oncoming traffic present after the merge`);
    assert.ok(s.realDist > r0 + 0.3, `${sa}: distance counting (${s.realDist.toFixed(2)}km after 3s)`);
    assert.ok(s.boards.length >= 0);
  }
});

test('v9: ランプ中もドラッグで横に動ける（ランプの道幅でクランプ、カーブに沿って一緒に動く、合流で飛ばない）', () => {
  const { s, rng } = begin(5, '中井PA');
  L.update(s, DT, rng);
  // 右いっぱい / 左いっぱい
  L.setSteer(s, 99);
  assert.ok(Math.abs(s.player.target - (L.rampCx(s.dist) + CFG.RAMP_LIM)) < 1e-9);
  L.setSteer(s, -99);
  assert.ok(Math.abs(s.player.target - (L.rampCx(s.dist) - CFG.RAMP_LIM)) < 1e-9);
  // ランプの中心からの位置で操作（steerOrigin）: 中心から +0.8m に寄せると、カーブを進んでも中心 +0.8m に居続ける
  L.setSteer(s, L.steerOrigin(s) + 0.8);
  let maxJump = 0, prevX = s.player.x;
  const frames = driveRamp(s, rng, (st) => {
    const [lo, hi] = L.steerRange(st);
    assert.ok(st.player.x >= lo - 1e-9 && st.player.x <= hi + 1e-9, 'inside the ramp width');
    return null;
  });
  for (const f of frames) { maxJump = Math.max(maxJump, Math.abs(f.x - prevX)); prevX = f.x; }
  const mid = frames[Math.floor(frames.length / 2)];
  assert.ok(Math.abs(mid.x - (L.rampCx(mid.dist) + 0.8)) < 1e-6, 'keeps its offset from the ramp centre along the curve');
  // 合流のフレームでも 1フレームの横移動はカーブの分＋操作の分を超えない（飛ばない）
  const maxCurve = Math.max(...frames.map((f) => Math.abs(L.rampCx(Math.min(0, f.dist)) - L.rampCx(f.before.dist))));
  assert.ok(maxJump <= maxCurve + CFG.STEER_SPEED * DT + 1e-9, `max per-frame lateral move ${maxJump.toFixed(3)}m`);
  // 合流点のランプの範囲は本線の範囲の中（v8 のスタート位置 x = 0 を中心）
  assert.equal(L.rampCx(0), 0);
  const lim = L.currentLimit(s);
  assert.ok(Math.abs(s.player.x - 0.8) < 0.05 && Math.abs(s.player.x) <= lim);
  // 合流後はふつうの道幅
  L.setSteer(s, 99);
  assert.equal(s.player.target, lim);
});

test('v9: 何もしなければ合流後の状態は v8 のスタートと同じ（中央・距離 0・出現まで 0.5 秒）', () => {
  const { s, rng } = begin(9, '港北PA');
  driveRamp(s, rng);
  assert.equal(s.player.x, 0);
  assert.equal(s.damage, 0);
  assert.ok(Math.abs(s.spawnT - (CFG.MERGE_SPAWN - DT)) < 1e-9, 'spawn timer started at the merge frame');
  assert.equal(CFG.MERGE_SPAWN, 0.5);
  // skipRamp（確認用）も同じ位置
  const b = begin(9, '港北PA');
  L.skipRamp(b.s);
  assert.equal(b.s.ramp, false); assert.equal(b.s.dist, 0); assert.equal(b.s.player.x, 0); assert.equal(b.s.realDist, 0);
});

// ====================== 幾何の監査（ランプ区間） ======================
test('v9 幾何の監査: ランプ全体（1m ごと）で、車体が通る帯にガードレール・標識・景色が入らない（5つの SA × 景色の種 40）', () => {
  let samples = 0, minGap = Infinity;
  for (const sa of L.SA_NAMES) {
    for (let seed = 1; seed <= 40; seed++) {
      const { s } = begin(seed * 13 + sa.length, sa);
      const a = L.rampAudit(s);
      assert.deepEqual(a.blocked, [], `${sa} seed ${seed}: blocked ${JSON.stringify(a.blocked.slice(0, 3))}`);
      assert.ok(a.mergeOk && a.railJoinOk);
      samples += a.samples; minGap = Math.min(minGap, a.minGap);
    }
  }
  assert.ok(samples >= 5 * 40 * 133);
  assert.ok(minGap > 0.2, `closest rail ${minGap.toFixed(2)}m from the car body band`);
  console.log(`  ramp audit: ${samples} samples, 0 blocked, closest rail ${minGap.toFixed(2)}m from the car-body band`);
});

test('v9 幾何の監査: 路面の矢印はすべてプレイヤーの進行方向と逆向き（部品データ）、一定間隔、車線の中', () => {
  const arrows = L.rampArrows();
  assert.ok(arrows.length >= 6, `${arrows.length} arrows`);
  const M = CFG.M_PER_KM;
  for (let i = 0; i < arrows.length; i++) {
    const a = arrows[i];
    // 進行方向 = ランプの接線 (dx/da, 1)。矢印の向き dir との内積が -1（真逆）
    const sl = L.rampSlope(a.d), n = Math.hypot(sl, 1);
    const cos = (a.dir[0] * sl + a.dir[1]) / n;
    assert.ok(cos < -0.999, `${a.id}: cos ${cos}`);
    assert.ok(a.dir[1] < 0, `${a.id}: points back toward the player (forward component ${a.dir[1]})`);
    assert.ok(Math.abs(Math.hypot(a.dir[0], a.dir[1]) - 1) < 1e-9);
    assert.ok(Math.abs(a.x - L.rampCx(a.d)) < 1e-9 && a.w / 2 < CFG.RAMP_LANE_W / 2);
    assert.ok(a.d > -CFG.RAMP_KM && a.d < 0, 'on the ramp, before the merge');
    if (i) assert.ok(Math.abs((a.d - arrows[i - 1].d) * M - CFG.RAMP_ARROW_EVERY) < 1e-6, 'regular interval');
  }
  // 最初の矢印はスタート直後に見える所、最後の矢印は合流点の手前
  assert.ok((arrows[0].d + CFG.RAMP_KM) * M <= 15);
  assert.ok(-arrows[arrows.length - 1].d * M < CFG.RAMP_ARROW_EVERY + CFG.RAMP_ARROW_LEN + 2);
  // 監査関数も同じ結論
  const { s } = begin(1, '足柄SA');
  const a = L.rampAudit(s);
  assert.equal(a.arrows.length, arrows.length);
  assert.ok(a.arrows.every((q) => q.against && q.inLane));
  console.log(`  arrows: ${arrows.length}, all against travel (max cos ${Math.max(...a.arrows.map((q) => q.cos)).toFixed(4)})`);
});

test('v9 幾何: ランプは緩いカーブで本線へ寄り、合流点で本線と平行。ガードレールは合流部だけ切れ、標識（SA 名・進入禁止）がある', () => {
  // 緩いカーブ: 進行方向の角度は最大 20° 未満、両端で 0
  const M = CFG.M_PER_KM;
  let maxDeg = 0;
  for (let m = 0; m <= CFG.RAMP_KM * M; m += 1) maxDeg = Math.max(maxDeg, Math.abs(Math.atan(L.rampSlope(-CFG.RAMP_KM + m / M))) * 180 / Math.PI);
  assert.ok(maxDeg > 5 && maxDeg < 20, `max heading ${maxDeg.toFixed(1)}°`);
  assert.ok(Math.abs(L.rampSlope(-CFG.RAMP_KM)) < 1e-9 && Math.abs(L.rampSlope(0)) < 1e-9);
  // ランプは本線の右（SA 側）から寄ってくる。単調
  for (let m = 1; m <= CFG.RAMP_KM * M; m++) assert.ok(L.rampCx(-CFG.RAMP_KM + m / M) <= L.rampCx(-CFG.RAMP_KM + (m - 1) / M) + 1e-12);
  // 離れている所では本線の空けておく帯の外
  assert.ok(L.rampCx(CFG.RAMP_GAP_D) - CFG.RAMP_RAIL_X > CFG.MAIN_RAIL_X);
  // 本線の右のガードレールは合流部（RAMP_GAP_D〜RAMP_RR_D）だけ切れる。その外側には必ずある
  assert.ok(CFG.RAMP_GAP_D < CFG.RAMP_RR_D && CFG.RAMP_RR_D < 0);
  assert.ok(L.mainRailRightAt(CFG.RAMP_GAP_D - 0.01) && !L.mainRailRightAt((CFG.RAMP_GAP_D + CFG.RAMP_RR_D) / 2) && L.mainRailRightAt(CFG.RAMP_RR_D + 0.01) && L.mainRailRightAt(0.2));
  const { s } = begin(2, '鮎沢PA');
  const signs = L.rampSigns(s);
  const boards = signs.filter((p) => p.board);
  assert.ok(boards.some((p) => p.mat === 'rampSaSign' && p.text === '鮎沢PA'), 'SA name sign shows the start SA');
  assert.ok(boards.filter((p) => p.mat === 'rampNoEntry').length >= 2, '進入禁止 signs');
  const sa = boards.find((p) => p.mat === 'rampSaSign');
  assert.ok((sa.d + CFG.RAMP_KM) * M < 40, 'SA sign is visible right after the start');
  // 標識は本線の空けておく帯の外、自車の通る帯の外（rampAudit でも見ている）
  for (const p of signs) { const b = L.partBox(p); assert.ok(!L.boxInCorridor(b), p.id); }
});

test('v9 幾何: ランプにかかる本線の照明柱は柱・腕・灯具ごと置かない（タイトル画面の背景では従来どおり）', () => {
  const { s } = begin(4, '足柄SA');
  const parts = L.sceneryProps(s, -CFG.RAMP_KM - 0.1, 0.1);
  const groups = new Map();
  for (const p of parts) if (p.group) groups.set(p.group, (groups.get(p.group) || 0) + 1);
  for (const [g, n] of groups) assert.equal(n, 3, `lamp ${g} complete`);
  for (const p of parts) { const b = L.partBox(p); assert.ok(!L.rampConflict(b, p.d + b.a0 / CFG.M_PER_KM, p.d + b.a1 / CFG.M_PER_KM), p.id); }
  // 本線の道路の空けておく帯の監査（v3）もランプ区間で通る
  for (let d = -CFG.RAMP_KM; d <= 0.05; d += 0.02) { s.dist = s.pos = d; assert.deepEqual(L.corridorViolations(L.worldParts(s)), []); }
});
