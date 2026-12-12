// 告知動画の台本（SAで出口間違えた！逆走ハイウェイ）。npm run promo で撮る。
// ゲームは ?promo=1 で開く（window.__game の確認用の入口が使える）。乱数は p.seed で固定。
// 字幕は時刻で決め打ちせず、ゲームの出来事（horn / merge / hit / jct）に合わせて出す。
// 使える操作はスキルの references/scenario-api.md。

export const config = {
  slug: 'gyakuso-highway',
  url: 'https://game.chozo.net/gyakuso-highway/',
  orientation: 'portrait',
  game: { width: 405, height: 720 }, // 9:16
  serveDir: 'dist',
  gamePath: '/gyakuso-highway/',
  music: { file: 'tools/promo/bgm.wav', volume: 0.11 }, // 効果音（-21.4 LUFS）より約 13 dB 小さく
};

const TITLE = 'SAで出口間違えた！\n逆走ハイウェイ';

/** 自動操縦: 近くの対向車（今の位置と逃げ先）を避けた、いちばん広い隙間の真ん中へ寄せる（debug.drive の操縦と同じ考え方） */
function pilotStep(p) {
  return p.eval((_, win) => {
    const g = win.__game, G = win.GLogic, s = g.state();
    if (s.phase !== 'play' || s.ramp) return;
    const near = s.cars.filter((c) => c.z > -3 && c.z < 45 && !c.hit);
    const w = (c) => (c.type === 'truck' ? 2.5 : 1.9);
    const obs = near.flatMap((c) => [{ x: c.x, w: w(c) }, { x: c.targetX, w: w(c) }]);
    const free = G.findFreeIntervals(obs, s.limit);
    const px = s.playerX;
    if (!free.length || free.some(([a, b]) => px >= a + 0.3 && px <= b - 0.3)) return;
    let best = free[0], bs = -1e9;
    for (const f of free) { const mid = (f[0] + f[1]) / 2; const sc = (f[1] - f[0]) - Math.abs(mid - px) * 0.3; if (sc > bs) { bs = sc; best = f; } }
    g.debug.setSteer((best[0] + best[1]) / 2);
  });
}
/** 自動操縦しながら sec 秒（動画の時間）撮る */
async function drive(p, sec) {
  for (let t = 0; t < sec - 1e-6; t += 0.1) { await pilotStep(p); await p.wait(Math.min(0.1, sec - t)); }
}
const dbg = (p, name, ...args) => p.call('debug.' + name, ...args);

export default async function scenario(p) {
  await p.seed(7);
  // 動画では HUD の距離・速度・車体と電光掲示板を隠す（上の字幕と重ならないように）。ゲーム本体は変えない
  await p.eval((_, win) => { const st = win.document.createElement('style'); st.textContent = '#hudTop, #vms { visibility: hidden !important; }'; win.document.head.appendChild(st); });

  // クラクションに合わせた効果文字（続けて鳴っても 0.7 秒に 1 回まで）
  let lastHorn = -9;
  let hornOn = false;
  p.on('horn', (e) => {
    if (!hornOn || p.time - lastHorn < 0.7) return;
    lastHorn = p.time;
    const panic = e.kind === 'panic';
    p.fx(panic ? 'プァーン！' : 'パッパー！', { x: 0.5, y: 0.36, size: panic ? 72 : 58, color: panic ? '#ff3d7f' : '#ffe14d', dur: 0.7 });
  });

  // ===== 0〜2.4秒 つかみ: パニック車がライトを光らせて迫り、ギリギリで逃げていく（スロー） =====
  await p.call('start', '中井PA');
  await dbg(p, 'skipRamp');
  await dbg(p, 'ghost', true);
  await dbg(p, 'noSpawn', true);
  await dbg(p, 'clearCars');
  await dbg(p, 'setSteer', 0);
  await dbg(p, 'spawn', 'late', 0.3, 62);
  await dbg(p, 'spawn', 'early', -3.6, 95);
  await dbg(p, 'spawn', 'truck', 3.6, 120);
  await p.skip(0.9);
  hornOn = true;
  p.zoom(1.28, 0.25, { x: 0.5, y: 0.55 });
  p.speed(0.4, { badge: false });
  p.caption('対向車が\n迫ってくる！', { y: 0.12, dur: 2.2, size: 56 });
  await p.wait(2.2);
  p.speed(1);
  p.zoom(1, 0.25);
  p.flash({ dur: 0.2 });

  // ===== 2.4〜5.6秒 タイトル =====
  hornOn = false;
  p.title({ title: TITLE, sub: '止まれない！ 逆走よけゲーム', logo: '/gyakuso-highway/favicon.svg', dur: 3.1 });
  await drive(p, 3.2);

  // ===== 5.6〜10秒 SA の入口ランプを逆走して、本線に合流 =====
  await dbg(p, 'ghost', false);
  await dbg(p, 'noSpawn', false);
  await p.call('start', '中井PA');
  await p.skip(0.05);
  p.zoom(1.12, 0.3, { x: 0.5, y: 0.62 });
  p.caption('矢印がこっち向き…\nここ入口だ！', { y: 0.12, dur: 2.1, size: 50 });
  await p.wait(2.1);
  p.zoom(1, 0.3);
  p.speed(2);
  p.on('merge', () => { p.flash({ dur: 0.2 }); p.fx('本線に合流！', { y: 0.4, size: 64, color: '#fff', dur: 1.0 }); });
  await p.until((s) => s && !s.ramp, { max: 3 });
  p.speed(1);
  p.off('merge');

  // ===== 10〜16秒 対向車は必死によけてくれる。逃げ先を読んでドラッグでかわす（この区間は衝突しない） =====
  await dbg(p, 'ghost', true);
  await dbg(p, 'noSpawn', true);
  await dbg(p, 'clearCars');
  await dbg(p, 'spawn', 'early', 0.0, 100);
  await dbg(p, 'spawn', 'late', 3.6, 60);
  await dbg(p, 'spawn', 'early', -3.6, 130);
  await dbg(p, 'spawn', 'truck', 1.8, 170);
  await p.wait(0.6);
  p.caption('対向車が必死に\nよけてくれる！', { y: 0.12, dur: 2.6, size: 50 });
  await p.wait(0.6);
  hornOn = true;
  await drive(p, 2.4);
  for (const [type, x, z] of [['early', 0, 85], ['late', -3.6, 70], ['early', 3.6, 120]]) await dbg(p, 'spawn', type, x, z);
  p.caption('逃げ先を読んで\nドラッグでかわせ！', { y: 0.12, dur: 2.6, size: 50 });
  // 本物の入力（touchDown → touchMove → touchUp）で左へ寄せて見せる
  await p.drag([[230, 520], [200, 520], [150, 520]], 0.5);
  await drive(p, 2.0);

  // ===== 16〜19秒 逃げ先に入るとぶつかる =====
  await dbg(p, 'clearCars');
  await dbg(p, 'ghost', false);
  const st = await p.state();
  await dbg(p, 'spawn', 'truck', st.playerX, 30);
  p.on('hit', () => { p.flash({ color: '#ff3d7f', dur: 0.3 }); p.shake(16, 0.45); p.fx('ゴツン！', { y: 0.42, size: 92, color: '#ff3d7f', dur: 1.0 }); });
  hornOn = false;
  await p.until((s, ev) => ev.some((e) => e.type === 'hit'), { max: 3 });
  p.off('hit');
  p.caption('3回ぶつかったら\nおしまい！', { y: 0.12, dur: 2.0, size: 52 });
  await p.wait(2.0);

  // ===== 19〜24秒 JCT で高速を乗り換え（早送り） =====
  await dbg(p, 'clearCars');
  await dbg(p, 'ghost', true); // ここからは衝突させない
  await dbg(p, 'noSpawn', false);
  const jct = await dbg(p, 'jctIn', 0.55);
  p.caption('JCTで高速を\n乗り換え！', { y: 0.12, dur: 2.2, size: 52 });
  p.speed(2);
  // 標識の右側（別の路線）へ寄る
  p.on('jct', () => { p.flash({ dur: 0.2 }); p.fx('乗り換え！', { y: 0.42, size: 66, color: '#ffe14d', dur: 0.9 }); });
  for (let i = 0; i < 70; i++) {
    const s = await p.state();
    if (s.route.length > 1 && s.route.at(-1).type === 'jct') break;
    if (s.jctRemaining !== null) await dbg(p, 'setSteer', s.limit * 0.45); else await pilotStep(p); // 右半分へ（画面から外れない程度に）
    await p.wait(0.1);
  }
  p.off('jct');
  await drive(p, 0.8);
  p.speed(1);

  // ===== 24〜27秒 クライマックス: 交通の多い道をすり抜ける =====
  hornOn = true;
  await dbg(p, 'noSpawn', true);
  await dbg(p, 'clearCars');
  for (const [type, x, z] of [['early', -1.8, 70], ['late', 1.8, 55], ['truck', -3.6, 100], ['early', 3.6, 120], ['late', 0, 150], ['early', -1.8, 175]]) await dbg(p, 'spawn', type, x, z);
  p.caption('どこまで\n逃げきれる？', { y: 0.12, dur: 3.8, size: 56 });
  await drive(p, 3.8);
  hornOn = false;

  // ===== 27〜30秒 エンドカード =====
  p.endCard({ title: TITLE, sub: 'スマホでもPCでも', cta: '今すぐ遊べる！', logo: '/gyakuso-highway/favicon.svg', dur: 3 });
  await p.wait(3.5);
  void jct;
}
