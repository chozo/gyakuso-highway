// 判定・計算のテスト（ブラウザ不要）: node --test tests/*.test.js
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

/**
 * v9: スタートは SA の入口ランプ（約 5.5 秒）。本線の振る舞いを見るテストの場面は、合流点から始める（skipRamp = v8 までのスタートと同じ状態）。
 * run()（ふつうのプレイの長い走行）はランプから走る。
 */
function startMain(rng, opts) {
  const s = L.startRun(L.createState(rng), rng, opts);
  L.skipRamp(s);
  return s;
}

/** policy(state, t) → 目標 x（null なら何もしない）。spawn ごとに抜け道を検証する */
function run(seed, policy, maxSec = 400, dt = 1 / 30, onSpawn) {
  const rng = mulberry32(seed);
  const s = L.createState(rng);
  L.startRun(s, rng);
  let t = 0;
  while (s.phase !== 'over' && t < maxSec) {
    const tx = policy ? policy(s, t, rng) : null;
    if (tx !== null && tx !== undefined) L.setSteer(s, tx);
    L.update(s, dt, rng);
    if (onSpawn) for (const e of s.events) if (e.type === 'spawn') onSpawn(s, e);
    t += dt;
  }
  return { s, t };
}

/** spawn 時点の「同じ列」に抜け道があるか（ロジックとは独立に再計算） */
function assertSafeAtSpawn(s, e) {
  const car = s.cars.find((c) => c.id === e.id);
  assert.ok(car, 'spawned car exists');
  const near = s.cars.filter((c) => Math.abs(c.z - car.z) < CFG.GAP_WINDOW + c.l / 2);
  const free = L.findFreeIntervals(near, L.currentLimit(s));
  const ok = free.some(([a, b]) => b - a >= CFG.MIN_FREE);
  assert.ok(ok, `no safe gap at spawn: ${JSON.stringify(near.map((c) => [c.type, +c.x.toFixed(2), +c.z.toFixed(1)]))}`);
}

// 簡単なAI: 前方の車（いまの位置と逃げ先の両方）を避け、今いる場所が危ないときだけ、いちばん広い空きの中央へ寄る
function dodgerPolicy(s) {
  const near = s.cars.filter((c) => c.z > -3 && c.z < 45 && !c.hit);
  const obs = near.flatMap((c) => [{ x: c.x, w: c.w }, { x: c.targetX, w: c.w }]);
  const free = L.findFreeIntervals(obs, L.currentLimit(s));
  if (!free.length) return null;
  const px = s.player.x;
  if (free.some(([a, b]) => px >= a + 0.2 && px <= b - 0.2)) return null;
  let best = free[0];
  let bestScore = -Infinity;
  for (const f of free) {
    const mid = (f[0] + f[1]) / 2;
    const score = (f[1] - f[0]) - Math.abs(mid - px) * 0.3;
    if (score > bestScore) { bestScore = score; best = f; }
  }
  return (best[0] + best[1]) / 2;
}
// 追いかけるAI: いちばん近い前方の車の横位置へ寄り続ける（ぶつかりに行く）
function chaserPolicy(s) {
  const c = s.cars.filter((c) => c.z > 0 && c.z < 70 && !c.hit).sort((a, b) => a.z - b.z)[0];
  return c ? c.x : null;
}
/** 1台だけの場面を作る（他の車は出さない）。衝突させずに振る舞いを見るときは invuln を大きく */
function solo(hwKey, type, carX, z, px, seed = 1) {
  const rng = mulberry32(seed);
  const s = startMain(rng);
  s.spawnT = 1e9;
  s.hw = hwKey; s.roadHalf = L.surfaceHalf(HIGHWAYS[hwKey]);
  s.player.x = s.player.target = px;
  const car = L.makeCar(s, type, carX, z, rng);
  s.cars.push(car);
  return { s, car, rng };
}

test('formatKm は切り捨て・小数1位（表示とベスト判定を同じ丸めに）', () => {
  assert.equal(L.formatKm(0), '0.0');
  assert.equal(L.formatKm(1.99), '1.9');
  assert.equal(L.formatKm(2.0), '2.0');
  assert.equal(L.formatKm(0.30000000000000004), '0.3');
  assert.equal(L.formatKm(12.345), '12.3');
});

test('速度: 開始 80km/h 相当、距離（v5: 実km）で上がり、上限がある', () => {
  assert.equal(CFG.SPEED_PER_KM, 2.3); assert.equal(CFG.TRAFFIC_PER_KM, 0.033);
  assert.ok(Math.abs(L.playerSpeed(10, 'tomei') - (80 + 23) * HIGHWAYS.tomei.speedMul) < 1e-9, '+2.3 km/h per real km');
  assert.equal(L.playerSpeed(0, 'tomei'), 80 * HIGHWAYS.tomei.speedMul);
  assert.ok(L.playerSpeed(3, 'tomei') > L.playerSpeed(1, 'tomei'));
  assert.equal(L.playerSpeed(100, 'tomei'), CFG.SPEED_CAP * HIGHWAYS.tomei.speedMul);
  assert.ok(L.playerSpeed(1, 'tomei') > L.playerSpeed(1, 'shuto'), '首都高は速度やや低め');
});

test('高速の性格: 首都高=狭い・多い / 東名=広い・トラック多い・速い / 山間部=トンネル・少ない', () => {
  const t = HIGHWAYS.tomei, s = HIGHWAYS.shuto, c = HIGHWAYS.chuo;
  assert.ok(L.playerLimit(s) < L.playerLimit(c) && L.playerLimit(c) < L.playerLimit(t));
  assert.ok(s.traffic > t.traffic && t.traffic > c.traffic);
  assert.ok(t.truckRatio > c.truckRatio && c.truckRatio > s.truckRatio);
  assert.ok(t.speedMul > c.speedMul && c.speedMul > s.speedMul);
  assert.ok(c.tunnels && !t.tunnels && !s.tunnels);
  assert.ok(L.spawnInterval(0, 'shuto') < L.spawnInterval(0, 'tomei'));
  assert.ok(L.spawnInterval(0, 'tomei') < L.spawnInterval(0, 'chuo'));
});

test('交通量は距離で増える（出現間隔が縮む・下限あり）', () => {
  assert.ok(L.spawnInterval(4, 'tomei') < L.spawnInterval(0, 'tomei'));
  assert.equal(L.spawnInterval(1000, 'shuto'), CFG.MIN_INTERVAL);
});

test('findFreeIntervals: 空き区間の計算', () => {
  assert.deepEqual(L.findFreeIntervals([], 3), [[-3, 3]]);
  const w = 1.8, m = CFG.GAP_MARGIN;
  const f = L.findFreeIntervals([{ x: 0, w: 1.8 }], 3);
  const half = (1.8 + w) / 2 + m;
  assert.equal(f.length, 2);
  assert.ok(Math.abs(f[0][1] + half) < 1e-9 && Math.abs(f[1][0] - half) < 1e-9);
  // 全部ふさぐ
  assert.equal(L.hasSafeGap([{ x: -2, w: 2.5 }, { x: 2, w: 2.5 }, { x: 0, w: 1.8 }], 2.75), false);
});

test('ステア: 道路幅の中に clamp、連続移動（レーン固定ではない）', () => {
  const rng = mulberry32(1);
  const s = startMain(rng);
  L.setSteer(s, 999);
  assert.equal(s.player.target, L.currentLimit(s));
  L.setSteer(s, 0.37);
  for (let i = 0; i < 30; i++) L.update(s, 1 / 30, () => 0.99);
  assert.ok(Math.abs(s.player.x - 0.37) < 1e-6, '任意の横位置で止まれる');
});

test('対向車3種の違い（v2）: 反応の早さとハンドル性能だけが違う（early=遠く・なめらか / panic=近く・速い・蛇行 / truck=幅広・遅い）', () => {
  const T = L.CAR_TYPES;
  assert.ok(T.early.flashDist > T.truck.flashDist && T.truck.flashDist > T.late.flashDist);
  assert.ok(T.late.flashRate > T.early.flashRate);
  assert.ok(T.truck.w > T.early.w + 0.5);
  assert.ok(T.early.react[0] > T.truck.react[1] && T.truck.react[0] > T.late.react[1], 'reaction distance: early > truck > panic');
  assert.ok(T.late.lat > T.early.lat && T.early.lat > T.truck.lat, 'max steering speed: panic > early > truck');
  assert.ok(T.late.accel > T.early.accel && T.early.accel > T.truck.accel, 'steering accel: panic > early > truck');
  assert.ok(T.late.wobble > 0 && T.early.wobble === 0, 'panic swerve wobbles');
  for (const k of ['early', 'late', 'truck']) assert.ok(T[k].flashDist >= T[k].react[1], `${k} flashes before/when reacting`);

  for (let seed = 1; seed <= 40; seed++) {
    for (const type of ['early', 'late', 'truck']) {
      const hw = HIGHWAYS.tomei;
      const x0 = type === 'truck' ? L.laneBoundary(hw, 1) : L.laneCenter(hw, 1);
      const { s, car, rng } = solo('tomei', type, x0, CFG.SPAWN_Z, x0 + 0.3, seed * 7 + type.length);
      s.invuln = 1e9; // 衝突させずに振る舞いだけ見る
      let flashZ = null, reactZ = null, moveZ = null, sawOff = false, maxV = 0, wobble = false, lastSign = 0, signChanges = 0;
      while (s.cars.includes(car) && car.z > -5) {
        L.update(s, 1 / 60, rng);
        if (car.flashing && flashZ === null) flashZ = car.z;
        if (car.flashing && !car.flashOn) sawOff = true;
        if (car.reactT >= 0 && reactZ === null) reactZ = car.z;
        if (moveZ === null && Math.abs(car.x - x0) > 0.05) moveZ = car.z;
        maxV = Math.max(maxV, Math.abs(car.vx));
        if (car.panic && Math.abs(car.targetX - car.x) > 0.05) wobble = true;
        const sg = Math.sign(car.yaw); if (sg && lastSign && sg !== lastSign) signChanges++; if (sg) lastSign = sg;
      }
      assert.ok(flashZ !== null && sawOff, `${type} flashes (on/off)`);
      assert.ok(reactZ !== null && moveZ !== null, `${type} reacts and steers`);
      assert.ok(moveZ < reactZ, `${type} steering starts after a reaction delay`);
      // 自車から離れる側（自車は右に 0.3m ずれている → 左）へ逃げる
      assert.ok(car.targetX < x0 - 0.5, `${type} steers away from the player (target ${car.targetX.toFixed(2)})`);
      if (type === 'early') { assert.ok(flashZ > 130 && reactZ > 110, 'early notices from far'); assert.ok(maxV <= T.early.lat + 1e-9); }
      if (type === 'late') { assert.ok(flashZ < 50 && reactZ < 42, 'panic notices late'); assert.ok(maxV > 5, 'panic steers fast'); assert.ok(wobble, 'panic wobbles'); }
      if (type === 'truck') assert.ok(maxV <= T.truck.lat + 1e-9, 'truck steers slowly');
    }
  }
});

test('(a) 自車の車線にいる対向車は、距離と空きがあれば到着前に自車の車線から出る（3種とも・回避成功）', () => {
  // 東名（3車線＋路肩）、序盤の速度、他の車なし。自車は中央車線の中央
  const hw = HIGHWAYS.tomei;
  for (const [type, z] of [['early', CFG.SPAWN_Z], ['truck', CFG.SPAWN_Z], ['late', 60]]) {
    for (let seed = 1; seed <= 20; seed++) {
      for (const px of [L.laneCenter(hw, 0), L.laneCenter(hw, 1), L.laneCenter(hw, 2)]) {
        const { s, car, rng } = solo('tomei', type, px + 0.1, z, px, seed);
        if (type !== 'early') car.reactDist = CAR_TYPES_MAX(type); // 反応距離の上限側（＝距離が足りる場合）
        let atArrival = null;
        while (s.cars.includes(car) && car.z > -5 && s.damage === 0) {
          L.update(s, 1 / 60, rng);
          if (atArrival === null && car.z <= (car.l + CFG.PLAYER_L) / 2) atArrival = Math.abs(car.x - s.player.x);
        }
        assert.equal(s.damage, 0, `${type} seed ${seed} px ${px}: avoided (no collision)`);
        // 車: 自車の車線の外へ（車線幅の半分以上）/ トラック: 車体が重ならない位置まで
        const want = type === 'truck' ? (car.w + CFG.PLAYER_W) / 2 : hw.laneW / 2;
        assert.ok(atArrival >= want, `${type} left the player's lane before arrival (offset ${atArrival && atArrival.toFixed(2)})`);
      }
    }
  }
});
function CAR_TYPES_MAX(type) { return L.CAR_TYPES[type].react[1]; }

test('(a2) 逃げ先がふさがれていると避けきれない（隣の車・ガードレール）', () => {
  // 中央道（2車線）: 自車は右車線、トラックも右車線。左車線を並走する車がいて、右はガードレール
  const hw = HIGHWAYS.chuo;
  const px = L.laneCenter(hw, 1);
  const { s, car, rng } = solo('chuo', 'truck', px, 120, px, 3);
  const block = L.makeCar(s, 'early', L.laneCenter(hw, 0) - 0.4, 121, rng);
  s.cars.push(block);
  s.player.x = s.player.target = px;
  // 並走車は自車の車線にいないので動かない。トラックは右の路肩まで寄るが、幅が広く逃げきれない
  while (s.cars.includes(car) && car.z > -5 && s.damage === 0) L.update(s, 1 / 60, rng);
  assert.equal(s.damage, 1, 'blocked escape → collision');
  assert.ok(car.dodged && Math.abs(car.targetX - px) > 0.5, 'truck still tried to get out of the way');
});

test('並走する車のすぐ横にいても、その車から離れる向きへは逃げられる（固まらない回帰テスト）', () => {
  const hw = HIGHWAYS.tomei;
  const px = L.laneCenter(hw, 1);
  const { s, car, rng } = solo('tomei', 'early', px + 0.15, 130, px, 7);
  const truck = L.makeCar(s, 'truck', L.laneBoundary(hw, 1), 128, rng); // 左の車線境界をまたぐトラックが真横
  truck.reactDist = 0; // トラックは動かさない
  s.cars.push(truck);
  s.invuln = 1e9;
  let movedAt = null;
  while (car.z > 0) { L.update(s, 1 / 60, rng); if (movedAt === null && car.x > px + 0.5) movedAt = car.z; }
  assert.ok(movedAt !== null && movedAt > 60, `early car escapes to the right while the truck is alongside (moved at z=${movedAt && movedAt.toFixed(0)})`);
});

test('(b) 反応の遅い車の逃げ先へ自車が遅れて入ると、ぶつかる', () => {
  let hits = 0;
  const N = 30;
  for (let seed = 1; seed <= N; seed++) {
    const hw = HIGHWAYS.tomei;
    const px = L.laneCenter(hw, 1);
    const { s, car, rng } = solo('tomei', 'late', px + 0.2, 60, px, seed);
    let followed = false;
    while (s.cars.includes(car) && car.z > -5 && s.damage === 0) {
      // パニック車が逃げ始めたのを見てから、その逃げ先へハンドルを切る
      if (!followed && car.dodged && car.z < 14) { L.setSteer(s, car.targetX); followed = true; }
      L.update(s, 1 / 60, rng);
    }
    assert.ok(followed, 'panic car started its escape');
    if (s.damage === 1) hits++;
  }
  assert.ok(hits >= N * 0.7, `stepping into the escape path collides: ${hits}/${N}`);
});

test('(b2) 早く気づく車でも、逃げ先へ直前に入ればぶつかる（完全には避けない）', () => {
  let hits = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const px = L.laneCenter(HIGHWAYS.tomei, 1);
    const { s, car, rng } = solo('tomei', 'early', px + 0.2, CFG.SPAWN_Z, px, seed);
    let followed = false;
    while (s.cars.includes(car) && car.z > -5 && s.damage === 0) {
      if (!followed && car.z < 12) { L.setSteer(s, car.x); followed = true; }
      L.update(s, 1 / 60, rng);
    }
    if (s.damage === 1) hits++;
  }
  assert.ok(hits >= 18, `late lunge into an early car's new lane collides: ${hits}/20`);
});

test('追いかける操作をすると対向車にぶつかれる（すぐ 3 回で終わる）', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { s, t } = run(seed + 900, chaserPolicy, 120);
    assert.equal(s.phase, 'over', `chaser seed ${seed} ended`);
    assert.ok(t < 60, `chaser ended quickly (${t.toFixed(0)}s)`);
  }
});

test('衝突: ダメージ+1・減速・無敵時間（連続ヒットしない）、3回目でクラッシュ→結果', () => {
  const rng = mulberry32(3);
  const s = startMain(rng);
  s.spawnT = 1e9;
  const put = () => { const c = L.makeCar(s, 'truck', s.player.x, 3, rng); s.cars.push(c); return c; };
  put();
  const v0 = s.speed;
  L.update(s, 1 / 60, rng);
  assert.equal(s.damage, 1);
  assert.ok(s.speed < v0 * 0.7, 'slowed down');
  assert.ok(s.invuln > 0);
  put(); // 無敵中にもう1台
  for (let i = 0; i < 20; i++) L.update(s, 1 / 60, rng);
  assert.equal(s.damage, 1, 'no double hit during invuln');
  for (let i = 0; i < 120; i++) L.update(s, 1 / 60, rng);
  put(); L.update(s, 1 / 60, rng);
  assert.equal(s.damage, 2);
  for (let i = 0; i < 120; i++) L.update(s, 1 / 60, rng);
  put(); L.update(s, 1 / 60, rng);
  assert.equal(s.damage, 3);
  assert.equal(s.phase, 'crash');
  const d = s.dist;
  for (let i = 0; i < 120; i++) L.update(s, 1 / 60, rng);
  assert.equal(s.phase, 'over');
  assert.equal(s.dist, d, 'distance frozen after the 3rd hit');
  assert.equal(s.route[s.route.length - 1].type, 'end');
});

test('JCT（v4）: 実在の決断点で、左右の位置で進路が決まり、経路に記録される（ランダムな JCT は無い）', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const rng = mulberry32(seed);
    const s = startMain(rng);
    s.spawnT = 1e9;
    assert.ok(L.SA_NAMES.includes(s.sa), 'start at one of the 5 SA/PA');
    assert.match(s.route[0].text, /^東名・.+から逆走開始$/);
    for (let k = 0; k < 4; k++) {
      // 次の決断点まで（ランドマークは決断なしで通過し、経路に出ない）
      let landmarks = 0, sawSign = false, guard = 0;
      while (!s.jct && guard++ < 100000) {
        const r0 = s.route.length;
        s.invuln = 99; L.update(s, 1 / 10, rng); s.spawnT = 1e9;
        for (const e of s.events) if (e.type === 'landmark') landmarks++;
        assert.ok(s.route.length === r0 || s.route[s.route.length - 1].type === 'auto', 'only decisions/transfers are logged');
      }
      const j = s.jct;
      assert.ok(j && L.DECISIONS[j.key], 'next node is a real decision JCT');
      assert.equal(j.name, L.DECISIONS[j.key].name);
      for (const side of ['left', 'right']) {
        assert.equal(j[side].label, L.DECISIONS[j.key][side].label, 'sign shows the real two choices');
        assert.equal(j[side].hw, L.optionSeg(L.DECISIONS[j.key][side]).hw);
      }
      const side = (seed + k) % 2 ? 'left' : 'right';
      const r0 = s.route.length;
      while (s.route.length === r0) {
        L.setSteer(s, side === 'left' ? -1 : 1);
        s.invuln = 99; L.update(s, 1 / 30, rng); s.spawnT = 1e9;
        if (L.jctRemaining(s) !== null) sawSign = true;
      }
      assert.ok(sawSign, 'sign shown on approach');
      const r = s.route.find((q, i) => i >= r0 && q.type === 'jct');
      assert.equal(r.side, side);
      assert.equal(r.name, j.name);
      assert.equal(r.text, j[side].label);
      assert.ok(Math.abs(r.real - j.real) < 1e-9, 'route row carries the cumulative real km');
      assert.equal(s.hw, j[side].hw);
      // 選んだ先の区間: 接続辺なら辺、そうでなければ路線の続き
      const opt = L.DECISIONS[j.key][side];
      if (opt.edge) assert.equal(s.seg.edge, opt.edge);
      else assert.equal(s.seg.fromKey, L.legFrom(opt.go).fromKey);
    }
  }
});

test('JCT 標識は残り 0.6km から（実km 換算の残り距離も出す）', () => {
  const rng = mulberry32(5);
  const s = startMain(rng);
  L.debugNextDecision(s, 1.0, 'tomei:海老名JCT');
  s.dist = s.jct.d - 0.61;
  assert.equal(L.jctRemaining(s), null);
  s.dist = s.jct.d - 0.59;
  assert.ok(L.jctRemaining(s) > 0);
  // 海老名SA→海老名JCT（実 2km、ゲーム 1.2km）: 残り 0.59 ゲームkm = 実 0.98km
  assert.ok(Math.abs(L.jctRemainingReal(s) - 0.59 / 1.2 * 2) < 1e-9, L.jctRemainingReal(s));
});

test('山間部はトンネルが周期的に来る・ほかの高速には無い・ノードをまたがない', () => {
  const rng = mulberry32(9);
  const s = startMain(rng);
  assert.equal(L.tunnelSegments(s, 0, 5).length, 0, 'no tunnels on Tomei');
  s.dist = s.pos = 2;
  L.debugTeleport(s, 'chuo:上野原'); // 上野原→大月JCT（実 17km = 2.83 ゲームkm）
  const seg = s.seg;
  const segs = L.tunnelSegments(s, seg.d0, seg.d1);
  assert.ok(segs.length >= 3, segs.length);
  for (let i = 1; i < segs.length; i++) assert.ok(Math.abs(segs[i][0] - segs[i - 1][0] - CFG.TUNNEL_EVERY) < 1e-9);
  assert.ok(segs.every(([a, b]) => a >= seg.d0 && b <= seg.d1 - 0.12 + 1e-9), 'tunnels end before the JCT');
  s.dist = segs[0][0] + 0.1;
  assert.equal(L.inTunnel(s), true);
  s.dist = segs[0][1] + 0.1;
  assert.equal(L.inTunnel(s), false);
});

test('電光掲示板・パトカー（v5: 実km 18km〜）・ヘリ（実km 27km〜）の発生', () => {
  const rng = mulberry32(11);
  const s = startMain(rng);
  s.spawnT = 1e9;
  let boards = 0, patrolEv = 0;
  const seen = new Set();
  let patrolAt = null, heliAt = null;
  s.ghost = true; // 衝突なしで 30 実km 先まで
  while (s.realDist < 30) {
    L.update(s, 1 / 30, rng);
    if (s.jct) L.setSteer(s, -1);
    for (const d of s.boards) seen.add(d);
    for (const e of s.events) {
      if (e.type === 'patrol') { patrolEv++; patrolAt = s.realDist; }
      if (e.type === 'heli') heliAt = s.realDist;
    }
    s.spawnT = 1e9;
    if (s.realDist < CFG.PATROL_KM) assert.equal(s.patrol, false);
    if (s.realDist < CFG.HELI_KM) assert.equal(s.heli, false);
  }
  assert.equal(CFG.PATROL_KM, 18); assert.equal(CFG.HELI_KM, 27);
  assert.ok(patrolAt >= 18 && patrolAt < 18.2, `patrol at real ${patrolAt}`);
  assert.ok(heliAt >= 27 && heliAt < 27.2, `heli at real ${heliAt}`);
  boards = seen.size;
  assert.ok(boards >= 4, `boards seen: ${boards}`);
  assert.equal(patrolEv, 1);
  assert.equal(s.patrol, true);
  assert.equal(s.heli, true);
  // 路肩のパトカーは出動した位置（ゲームkm）から先に置く
  assert.ok(L.patrolSpots(s, s.patrolD, s.patrolD + 1).length >= 2);
  assert.equal(L.patrolSpots(s, 0, s.patrolD).length, 0);
});

test('詰み回避: どんな操作でも、出現時点で必ず抜け道が残る（無操作/端固定/連打/AI × 多数シード）', () => {
  const policies = {
    none: null,
    edgeLeft: () => -99,
    edgeRight: () => 99,
    spam: (s, t) => (Math.floor(t * 6) % 2 ? -99 : 99),
    random: (s, t, rng) => (rng() < 0.1 ? (rng() - 0.5) * 20 : null),
    dodger: dodgerPolicy,
  };
  let spawns = 0;
  for (const [name, pol] of Object.entries(policies)) {
    for (let seed = 1; seed <= 25; seed++) {
      run(seed * 101, pol, 300, 1 / 30, (s, e) => { spawns++; assertSafeAtSpawn(s, e); });
    }
    assert.ok(name);
  }
  assert.ok(spawns > 5000, `checked ${spawns} spawns`);
});

test('トラック＋他車で全幅をふさぐ配置は出さない（狭い首都高・高密度で強制）', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const rng = mulberry32(seed);
    const s = startMain(rng);
    s.hw = 'shuto'; s.roadHalf = L.surfaceHalf(HIGHWAYS.shuto);
    for (let i = 0; i < 6; i++) {
      const car = L.trySpawn(s, rng, i % 2 ? 'truck' : 'late');
      if (car) assertSafeAtSpawn(s, { id: car.id });
      for (const c of s.cars) c.z -= 3; // 少しずつずらして重ねる
    }
  }
});

test('無操作では衝突して終わる（永遠に進まない）', () => {
  const dists = [];
  for (let seed = 1; seed <= 30; seed++) {
    const { s, t } = run(seed, null, 600);
    assert.equal(s.phase, 'over', `seed ${seed} ended (t=${t.toFixed(0)})`);
    dists.push(s.dist);
  }
  const avg = dists.reduce((a, b) => a + b, 0) / dists.length;
  assert.ok(avg < 6, `no-input average ${avg.toFixed(2)}km`);
});

test('端に張り付くだけ・連打でも、いずれ終わる', () => {
  for (const pol of [() => -99, () => 99, (s, t) => (Math.floor(t * 6) % 2 ? -99 : 99)]) {
    let over = 0;
    for (let seed = 1; seed <= 15; seed++) if (run(seed + 500, pol, 600).s.phase === 'over') over++;
    assert.ok(over >= 14, `ended ${over}/15`);
  }
});

test('避ける操作をすると無操作より遠くまで行ける（避けられるゲームである）', () => {
  // v3: 20シード・1.5倍は統計的にきわどかった（v2 のロジックでも 1000 シード平均の比は 1.51、20 シードでは 1.86 と運で通っていた）。
  // 乱数の消費順が少し変わるだけで落ちるので、60 シード・1.35 倍に。v3 の 1000 シード平均は 1.46（無操作 4.09km / 避ける 5.98km）。
  // v4: 実在の路線で東名にいる時間が長くなり、1000 シード平均の比は 1.39（無操作 4.22km / 避ける 5.86km）。
  // 60 シードでは 1.23 と運で落ちたので、しきい値は変えずに 200 シードに（200 シードで 1.38）。
  // v9: 入口ランプから始めると 200 シードでは 1.30 と運で落ちた。1000 シード平均は ランプあり 1.357（無操作 4.39km / 避ける 5.96km）、
  // ランプを飛ばす（v8 と同じスタート）1.353 で、ランプによる差は無い（ランプ中は乱数を使わない）。しきい値は変えずに 1000 シードに。
  let a = 0, b = 0;
  const N = 1000;
  for (let seed = 1; seed <= N; seed++) {
    a += run(seed, null, 600).s.dist;
    b += run(seed, dodgerPolicy, 600).s.dist;
  }
  a /= N; b /= N;
  console.log(`  avg distance: no-input ${a.toFixed(2)}km / simple dodger ${b.toFixed(2)}km`);
  assert.ok(b > a * 1.35, `dodger ${b.toFixed(2)} vs none ${a.toFixed(2)}`);
});

test('3種とも自車の方へ向かって避けない（離れる側が道路外・路肩のときも）', () => {
  for (const type of ['early', 'late', 'truck']) {
    for (const [hwKey, carX, px] of [['chuo', 0, 2.5], ['chuo', 0, -2.5], ['shuto', 1.6, 2.2], ['tomei', -3.6, -3.0], ['tomei', 3.6, 4.2], ['tomei', 0, 0.4], ['shuto', -1.2, -1.7]]) {
      const { s, car, rng } = solo(hwKey, type, carX, 40, px, 42);
      car.reactDist = 1e9; // すぐ反応させる
      s.invuln = 1e9;
      while (car.z > 2) L.update(s, 1 / 60, rng);
      assert.ok(car.reactT >= 0, `${type} ${hwKey} reacted`);
      const before = Math.abs(carX - px), after = Math.abs(car.targetX - px);
      assert.ok(after >= before - 1e-9, `${type} ${hwKey} car ${carX}→${car.targetX.toFixed(2)} vs player ${px}: must not move toward player`);
      if (before < 2) assert.ok(car.dodged && after > before, `${type} ${hwKey}: threatened car moves away`);
      assert.ok(Math.sign(car.targetX - px) === Math.sign(carX - px), `${type} ${hwKey}: does not cross in front of the player`);
      assert.ok(Math.abs(car.targetX) <= L.surfaceHalf(HIGHWAYS[hwKey]) - car.w / 2 + 1e-9, 'stays inside the guardrail');
    }
  }
});

test('路肩に張り付くだけの操作は、避ける操作より有利にならない', () => {
  // v4: 20 シードでは運で逆転した（路肩 5.90km 対 避ける 5.24km）。1000 シード平均は 路肩 5.48km 対 避ける 5.86km（v3 は 4.76km 対 5.98km）。
  // 差は v3 より小さくなった（東名＝3車線・広い路肩にいる時間が長い）が、比べ方は変えずに 200 シードで見る
  // v5: 速度・交通量を実km 基準（+2.3km/h・0.033 per 実km）にしたら 200 シードでは 路肩 5.94 対 避ける 5.90 と運で逆転。
  // 1000 シード平均は 路肩 5.85km 対 避ける 6.00km（ゲームkm）なので、しきい値は変えずに 1000 シードに。
  let edge = 0, dodge = 0;
  const N = 1000;
  for (let seed = 1; seed <= N; seed++) {
    edge += run(seed + 300, () => -99, 600).s.dist + run(seed + 300, () => 99, 600).s.dist;
    dodge += 2 * run(seed + 300, dodgerPolicy, 600).s.dist;
  }
  assert.ok(edge < dodge, `edge ${(edge / 2 / N).toFixed(2)}km vs dodger ${(dodge / 2 / N).toFixed(2)}km`);
});
