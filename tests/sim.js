// 調整用シミュレーション（テストではない）: node tests/sim.js [N]
// 操作パターンごとの到達距離・衝突までの時間・衝突した車種・回避の成功率を出す。
const path = require('path');
const L = require(process.env.LOGIC || path.join(__dirname, '..', 'src', 'logic.js'));
function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function dodger(s) {
  const near = s.cars.filter((c) => c.z > -3 && c.z < 45 && !c.hit);
  const obs = near.flatMap((c) => [{ x: c.x, w: c.w }, { x: c.targetX, w: c.w }]);
  const free = L.findFreeIntervals(obs, L.currentLimit(s));
  if (!free.length) return null;
  const px = s.player.x;
  if (free.some(([a, b]) => px >= a + 0.2 && px <= b - 0.2)) return null; // 今いる場所が安全なら動かない
  let best = free[0], bs = -Infinity;
  for (const f of free) { const mid = (f[0] + f[1]) / 2; const sc = (f[1] - f[0]) - Math.abs(mid - s.player.x) * 0.3; if (sc > bs) { bs = sc; best = f; } }
  return (best[0] + best[1]) / 2;
}
function chaser(s) {
  const c = s.cars.filter((c) => c.z > 0 && c.z < 70 && !c.hit).sort((a, b) => a.z - b.z)[0];
  return c ? c.x : null;
}
const POL = { none: null, edgeL: () => -99, edgeR: () => 99, spam: (s, t) => (Math.floor(t * 6) % 2 ? -99 : 99), dodger, chaser };
const N = +process.argv[2] || 30;
for (const [name, pol] of Object.entries(POL)) {
  let dist = 0, time = 0, over = 0; const hitT = { early: 0, late: 0, truck: 0 }; let threat = 0, avoided = 0;
  for (let seed = 1; seed <= N; seed++) {
    const rng = mulberry32(seed); const s = L.createState(rng); L.startRun(s, rng);
    const watch = new Map(); let t = 0;
    while (s.phase !== 'over' && t < 600) {
      const tx = pol ? pol(s, t) : null; if (tx != null) L.setSteer(s, tx);
      L.update(s, 1 / 30, rng);
      for (const e of s.events) if (e.type === 'hit') { const c = s.cars.find((c) => c.id === e.id); if (c) hitT[c.type]++; }
      for (const c of s.cars) if (!watch.has(c.id) && c.z < 150 && c.z > 100 && Math.abs(c.x - s.player.x) < 1.6) watch.set(c.id, c);
      t += 1 / 30;
    }
    for (const c of watch.values()) { threat++; if (!c.hit) avoided++; }
    dist += s.dist; time += t; if (s.phase === 'over') over++;
  }
  console.log(`${name.padEnd(7)} avg ${(dist / N).toFixed(2)}km ${(time / N).toFixed(0)}s over ${over}/${N} hits ${JSON.stringify(hitT)} in-lane-at-100m avoided ${avoided}/${threat}`);
}
