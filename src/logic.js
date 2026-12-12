/*
 * SAで出口間違えた！逆走ハイウェイ — 純粋ロジック
 * DOM / Three.js に依存しない。Node（テスト）とブラウザ（window.GLogic）の両方で動く。
 *
 * 座標系（メートル）:
 *   x … 横位置。0 = 道路中央、左がマイナス
 *   z … 自車からの前方距離。自車は z = 0、対向車は +z から近づいて来る
 * 内部の距離 dist はゲーム的に圧縮した km（実移動 m / 1000 * DIST_SCALE）＝世界座標。
 * v5: 表示する距離（HUD・スコア・ベスト・経路・標識）はすべて実km の state.realDist。
 *     区間（辺）ごとに比例配分: realDist = legStartReal + legRealKm × clamp((dist - legStartGame) / legGameKm, 0, 1)
 * v6: 結果画面の称号は titleFor(スコアの実km)。境界は「未満」。
 * 道路上の固定物（JCT・電光掲示板・トンネル・パトカー）は「距離 d（km）」で置き、
 * 画面上の z は (d - dist) * M_PER_KM で求める。走行速度と距離の進み方が同じ比なのでずれない。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- 調整値（ここに集約） ----
  const CFG = {
    DIST_SCALE: 3,            // 表示 km の圧縮率（80km/h で 1.5km ≒ 22秒）
    BASE_SPEED: 80,           // 開始速度 km/h
    SPEED_PER_KM: 2.3,        // v5: 実km 1km ごとの加速 km/h（v4 は 14 per ゲームkm。平均圧縮率 約6倍で換算）
    SPEED_CAP: 165,           // 上限 km/h（高速の倍率をかける前）
    ACCEL: 35,                // km/h/s（減速からの回復）
    PLAYER_W: 1.8,
    PLAYER_L: 4.4,
    STEER_SPEED: 16,          // 横移動の最大速度 m/s
    SPAWN_Z: 190,             // 対向車の出現距離 m
    DESPAWN_Z: -25,
    GAP_WINDOW: 22,           // 詰み判定で「同じ列」とみなす前後距離 m
    GAP_MARGIN: 0.25,         // 抜け道判定の余裕 m（片側）
    MIN_FREE: 0.2,            // 自車中心が置ける幅がこれ以上あれば抜け道あり
    BASE_INTERVAL: 1.05,      // 出現間隔 s（交通量 1.0・0km）
    MIN_INTERVAL: 0.3,
    TRAFFIC_PER_KM: 0.033,    // v5: 実km 1km ごとの交通量増加率（v4 は 0.2 per ゲームkm）
    AIM_PROB: 0.4,            // 自車のいる車線を狙って出す確率（無操作で終わるように）
    HIT_SCALE: 0.85,          // 当たり判定の縮小率（見た目より少し甘く）
    INVULN: 1.6,              // 無敵時間 s
    SLOW_TIME: 0.8,
    SLOW_FACTOR: 0.5,
    MAX_DAMAGE: 3,
    CRASH_TIME: 1.4,          // 3回目の衝突から結果画面までのゲーム内時間
    // v4: 区間のゲーム内長さ = clamp(実km / REAL_PER_GAME, SEG_MIN, SEG_MAX) ゲームkm（ランダムな JCT 間隔は廃止）
    REAL_PER_GAME: 6,
    SEG_MIN: 1.2,
    SEG_MAX: 3.2,
    LONG_TUN_IN: 0.45,        // 長いトンネル（笹子・恵那山）の入口: 区間の始まりから km（JCT の先の景色を置かない区間＋坑口の手前の山より先）
    LONG_TUN_OUT: 0.2,        // 長いトンネルの出口: 区間の終わりの手前 km
    JCT_SIGN_AT: 0.6,         // 標識を出す残り距離 km（ランドマークの小さな標識も同じ）
    JCT_CALM: 0.3,            // JCT の手前この距離は新しい車を出さない km
    BOARD_MIN: 0.7,           // 電光掲示板の間隔 km
    BOARD_MAX: 1.1,
    PATROL_KM: 18,            // v5: パトカー出動の実km（v4 は 3.0 ゲームkm）
    PATROL_EVERY: 0.45,       // 路肩のパトカーの間隔（世界座標＝ゲームkm のまま）
    HELI_KM: 27,              // v5: 報道ヘリの実km（v4 は 4.5 ゲームkm）
    TUNNEL_START: 0.45,       // 山間部に入ってから最初のトンネルまで km（v3: JCT の先の景色を置かない区間＋坑口の手前の山より先）
    TUNNEL_EVERY: 0.75,
    TUNNEL_LEN: 0.3,
    HORN_GAP: 0.3,
    // v2: 対向車の回避
    PREDICT_T: 0.5,           // 自車の横位置を何秒先まで予測するか（横速度×この秒数、到着までの時間で頭打ち）
    DODGE_ZGAP: 8,            // 回避先をふさぐ「隣の車」とみなす前後の余裕 m
    DODGE_SIDE_GAP: 0.3,      // 隣の車との横の余裕 m
    RAIL_GAP: 0.15,           // ガードレールとの余裕 m（路肩まで逃げられる）
    // v3: 道路と景色の幾何（ワールドの整合性）
    TAPER_KM: 0.25,           // 高速の乗り換えで、道幅・車線数が変わりきるまでの距離 km
    RAIL_OFF: 0.25,           // ガードレール中心の、路面の端からの距離 m
    WALL_OFF: 0.3,            // 首都高の壁の中心の、路面の端からの距離 m
    CLEAR_MARGIN: 0.6,        // 道路の「空けておく帯」の安全余裕 m
    CLEAR_H: 5.5,             // 空けておく高さ m（これより上なら道路の上に掛かってよい: 標識・照明の灯具・トンネルの天井）
    CELL_KM: 0.06,            // 景色を置く区画の長さ km（= 20m）
    JCT_CLEAR_BEFORE: 0.1,    // JCT の手前この距離は景色を置かない km
    SWAP_GAP: 0.3,            // JCT の先この距離は景色を置かない km（乗り換え先の景色はこれより先にしか現れない）
    SHUTO_GROUND: -9,         // 首都高（高架）の地面の高さ m
    ARCH_H: 2.6,              // トンネルのアーチの高さ m（CLEAR_H から上）
    PORTAL_PILLAR: 6,         // 坑口の左右の柱の幅 m
    PORTAL_TOP: 11,           // 坑口の上端 m
    PORTAL_DEPTH: 1.6,        // 坑口の厚さ m
    BOARD_TUN_BEFORE: 0.15,   // 電光掲示板はトンネルの手前この距離から… km
    BOARD_TUN_AFTER: 0.06,    // …出口の先この距離までには置かない km
    // v9: スタートは SA の入口ランプを逆走して本線に合流する。ランプはワールドの位置 -RAMP_KM〜0（0 = 合流点 = 路線グラフの出発点）
    RAMP_KM: 0.4,             // ランプ区間の長さ ゲームkm（= 133m。開始速度 88km/h で約 5.5 秒）
    RAMP_TAIL: 0.06,          // スタート地点より後ろにも路面を伸ばす km（自車が路面の端に乗らないように）
    RAMP_LANE_W: 3.6,         // ランプの1車線
    RAMP_SHOULDER: 0.6,       // ランプの路肩（片側）
    RAMP_FAR_X: 28,           // スタート地点のランプの中心の横位置 m（本線の中心から。プレイヤーから見て右＝SA 側）
    RAMP_ARROW_EVERY: 16,     // 路面の矢印の間隔 m
    RAMP_ARROW_FIRST: 12,     // 最初の矢印（スタート地点から先へ）m
    RAMP_ARROW_LEN: 5,        // 矢印の長さ m
    RAMP_ARROW_W: 1.5,        // 矢印の頭の幅 m
    RAMP_GORE: 0.6,           // ランプのガードレールと本線のガードレールの間の最小の間隔 m（ここより合流側は本線の右のガードレールを切る）
    MERGE_SPAWN: 0.5,         // 合流してから最初の対向車を出すまで s（v8 のスタート直後と同じ）
  };
  CFG.M_PER_KM = 1000 / CFG.DIST_SCALE;

  /*
   * v2: 3種とも「自車の横位置を予測して、反対側（路肩まで）へ逃げようとする」。
   * 違うのは反応の早さとハンドル性能だけ:
   *   react  … 反応し始める距離 m（範囲から車ごとに決める）
   *   delay  … 反応してからハンドルを切り始めるまで s
   *   replan … 自車の位置を見直す間隔 s（見直しの合間に自車が動くと、逃げ先へ入られる）
   *   accel / lat … 横方向の加速度 m/s² と最大横速度 m/s
   *   margin … 当たらない最小の横距離に足す余裕 m（大きいほど大きく避ける）
   *   wobble … 慌てた蛇行の強さ（横速度 m/s の振れ幅）
   * 完全には避けない: 速度の上限・反応の遅れ・隣の車・ガードレールで逃げ切れないことがある。
   */
  const CAR_TYPES = {
    // 早く気づく車: 遠くからゆっくり点滅し、早めに反応して隣の車線（路肩）へなめらかに移る
    early: { w: 1.75, l: 4.4, speed: [90, 110], flashDist: 150, flashRate: 3, react: [115, 135], delay: 0.2, replan: 0.25, accel: 5, lat: 3.2, margin: 1.2, wobble: 0, hornProb: 0.35 },
    // パニック車（ギリギリまで気づかない）: 近くで激しく点滅し、遅れて反応するが全力で急ハンドル（速い・蛇行）
    late: { w: 1.75, l: 4.4, speed: [95, 120], flashDist: 44, flashRate: 8, react: [24, 40], delay: 0.12, replan: 0.12, accel: 24, lat: 7.5, margin: 0.5, wobble: 2.4, hornProb: 1 },
    // 大型トラック: 避けようとはするが、ハンドルが遅く幅も広いので逃げ場が少ない
    truck: { w: 2.5, l: 10, speed: [80, 90], flashDist: 120, flashRate: 2.5, react: [85, 100], delay: 0.35, replan: 0.4, accel: 3.0, lat: 2.0, margin: 0.5, wobble: 0, hornProb: 0.6 },
  };

  const HIGHWAYS = {
    tomei: {
      key: 'tomei', name: '東名高速', short: '東名',
      lanes: 3, laneW: 3.6, shoulder: 1.0,
      traffic: 1.0, truckRatio: 0.35, speedMul: 1.1, tunnels: false,
    },
    shuto: {
      key: 'shuto', name: '首都高速', short: '首都高',
      lanes: 2, laneW: 3.25, shoulder: 0.5,
      traffic: 1.4, truckRatio: 0.08, speedMul: 0.88, tunnels: false,
    },
    chuo: {
      key: 'chuo', name: '中央道（山間部）', short: '中央道',
      lanes: 2, laneW: 3.5, shoulder: 0.9,
      traffic: 0.65, truckRatio: 0.2, speedMul: 1.0, tunnels: true,
    },
  };
  const HW_KEYS = Object.keys(HIGHWAYS);
  // v3: 道路の「空けておく帯」（片側）。いちばん広い高速の路面＋ガードレール/壁＋余裕。景色はどの高速でもこの外に置く
  CFG.CLEAR_HALF = Math.max(...HW_KEYS.map((k) => (HIGHWAYS[k].lanes * HIGHWAYS[k].laneW) / 2 + HIGHWAYS[k].shoulder))
    + CFG.WALL_OFF + 0.35 / 2 + CFG.CLEAR_MARGIN;
  CFG.TUN_X = CFG.CLEAR_HALF + 0.05;           // トンネルの側壁（空けておく帯のすぐ外）
  CFG.LAMP_X = CFG.CLEAR_HALF + 0.6;           // 照明柱
  CFG.LAMP_HEAD_X = 5.0;                       // 照明の灯具（道路の上、CLEAR_H より上）
  CFG.LAMP_H = 8.2;
  CFG.GANTRY_X = CFG.CLEAR_HALF + 1.4;         // 門型標識・電光掲示板の柱（照明柱と重ならない）
  // v4: スタート候補（東名の下り線の SA/PA から、東京方面へ逆走）。kp は目安
  const SA_NAMES = ['海老名SA', '足柄SA', '港北PA', '鮎沢PA', '中井PA'];
  const SA_KP = { '足柄SA': 77.6, '鮎沢PA': 71, '中井PA': 57, '海老名SA': 41.7, '港北PA': 23 };

  // ====================== v4: 実在の路線グラフ ======================
  /*
   * 路線 = ノード列。各ノードは [名前, 前のノードからの実km, kp, 追加情報]。進行方向は固定:
   *   東名＝東京方面（kp 減少）／首都高＝用賀→都心→高井戸／中央道＝名古屋方面（kp 増加）
   * end: 終点で自動的に乗り継ぐ先（決断なし）。東名の終点 用賀 は決断点なので end なし。
   * kp は区間距離の累計と ±3km 以内で整合（テストで確認）。東名の小牧JCT は V4_NOTES の目安 329 ではなく、
   * 区間距離の合計（用賀 0 から 336）に合わせて 336.6 にした。
   */
  const ROUTES = {
    tomei: {
      key: 'tomei', hw: 'tomei', road: '東名高速', short: '東名', kpDir: -1, end: null,
      nodes: [
        ['小牧JCT', 0, 336.6], ['春日井', 9, 327.6], ['名古屋IC', 14, 313.6], ['豊田JCT', 15, 298.6], ['岡崎', 19, 279.6],
        ['豊川', 22, 257.6], ['三ヶ日JCT', 22, 235.6], ['浜松', 13, 222.6], ['磐田', 15, 207.6], ['掛川', 18, 189.6],
        ['吉田', 17, 172.6], ['静岡', 18, 154.6], ['清水JCT', 14, 140.6], ['富士', 18, 122.6], ['沼津', 15, 107.6],
        ['裾野', 13, 94.6], ['御殿場JCT', 11, 83.6], ['足柄SA', 6, 77.6], ['鮎沢PA', 7, 71], ['大井松田', 9, 62],
        ['中井PA', 5, 57], ['秦野中井', 5, 52], ['伊勢原JCT', 6, 46], ['海老名SA', 4, 41.7], ['海老名JCT', 2, 39.7],
        ['厚木', 5, 34.7], ['横浜町田', 9, 25.7], ['港北PA', 3, 23], ['横浜青葉JCT', 5, 18], ['東名川崎', 6, 11],
        ['用賀', 11, 0],
      ],
    },
    shuto: {
      key: 'shuto', hw: 'shuto', road: '首都高速', short: '首都高', kpDir: 1,
      end: { route: 'chuo', node: '高井戸', text: '高井戸から中央道へ' },
      nodes: [
        ['用賀', 0, 0], ['池尻', 3, 3, { road: '首都高 3号渋谷線' }], ['大橋JCT', 1.5, 4.5, { road: '首都高 3号渋谷線' }],
        ['谷町JCT', 3.5, 8, { road: '首都高 3号渋谷線' }], ['三宅坂JCT', 1.5, 9.5, { road: '首都高 都心環状線' }],
        ['新宿', 4, 13.5, { road: '首都高 4号新宿線' }], ['幡ヶ谷', 3, 16.5, { road: '首都高 4号新宿線' }],
        ['永福', 2, 18.5, { road: '首都高 4号新宿線' }], ['高井戸', 3, 21.5, { road: '首都高 4号新宿線' }],
      ],
    },
    chuo: {
      key: 'chuo', hw: 'chuo', road: '中央道', short: '中央道', kpDir: 1,
      end: { route: 'tomei', node: '小牧JCT', text: '小牧JCTから東名へ' },
      nodes: [
        ['高井戸', 0, 0], ['調布', 11, 11], ['国立府中', 8, 19], ['八王子JCT', 18, 37], ['相模湖', 9, 46],
        ['上野原', 14, 60], ['大月JCT', 17, 77], ['勝沼', 17, 94, { tunnel: '笹子トンネル', tunnelKm: 4.7 }], ['一宮御坂', 8, 102], ['甲府昭和JCT', 7, 109],
        ['双葉JCT', 7, 116], ['韮崎', 7, 123], ['小淵沢', 16, 139], ['諏訪南', 18, 157], ['諏訪', 7, 164],
        ['岡谷JCT', 7, 171], ['塩尻', 13, 184], ['伊那', 26, 210], ['駒ヶ根', 18, 228], ['中津川', 30, 258, { tunnel: '恵那山トンネル', tunnelKm: 8.5 }],
        ['多治見JCT', 25, 283], ['土岐JCT', 8, 291], ['小牧JCT', 20, 311],
      ],
    },
  };
  /** 接続辺（路線と路線、首都高の環状）。hw = 辺の間の景色（V4_NOTES の指定どおり） */
  const EDGES = {
    fujigokoW: { from: 'tomei:御殿場JCT', to: 'chuo:大月JCT', real: 37, hw: 'chuo', road: '東富士五湖道路・富士吉田線', short: '東富士五湖道路' },
    fujigokoE: { from: 'chuo:大月JCT', to: 'tomei:御殿場JCT', real: 37, hw: 'chuo', road: '富士吉田線・東富士五湖道路', short: '富士吉田線' },
    shinTomei: { from: 'tomei:伊勢原JCT', to: 'tomei:御殿場JCT', real: 38, hw: 'tomei', road: '新東名高速', short: '新東名' },
    kenooN: { from: 'tomei:海老名JCT', to: 'chuo:八王子JCT', real: 33, hw: 'tomei', road: '圏央道', short: '圏央道' },
    kenooS: { from: 'chuo:八王子JCT', to: 'tomei:海老名JCT', real: 33, hw: 'tomei', road: '圏央道', short: '圏央道' },
    tokaiKanjo: { from: 'chuo:土岐JCT', to: 'tomei:豊田JCT', real: 45, hw: 'tomei', road: '東海環状道', short: '東海環状道' },
    c2Yoga: { from: 'tomei:用賀', to: 'shuto:大橋JCT', real: 4, hw: 'shuto', road: '首都高 中央環状線', short: '首都高' },
    c2North: { from: 'shuto:大橋JCT', to: 'shuto:西新宿JCT', real: 6, hw: 'shuto', road: '首都高 中央環状線', short: '首都高' },
    c2Loop: { from: 'shuto:西新宿JCT', to: 'shuto:大橋JCT', real: 40, hw: 'shuto', road: '首都高 中央環状線（一周）', short: '首都高' },
    c1Tanimachi: { from: 'shuto:谷町JCT', to: 'shuto:三宅坂JCT', real: 6, hw: 'shuto', road: '首都高 都心環状線', short: '首都高' },
    c1Miyakezaka: { from: 'shuto:三宅坂JCT', to: 'shuto:谷町JCT', real: 6, hw: 'shuto', road: '首都高 都心環状線', short: '首都高' },
  };
  /*
   * 決断点。go = そのノードから路線に沿って出発（決断はもう済んでいる）、edge = 接続辺に入る。
   * 接続辺の先が決断点なら、そこでまた決断する（V4_NOTES の例「海老名JCTで右 → 八王子JCTで左」のとおり）。
   * label = 標識の行き先、via = 結果画面の経路の文。
   */
  const DECISIONS = {
    'tomei:御殿場JCT': { name: '御殿場JCT',
      left: { label: '東名・東京方面', via: '東名・東京方面', go: 'tomei:御殿場JCT' },
      right: { label: '東富士五湖道路・河口湖方面', via: '東富士五湖道路・富士吉田線経由・中央道 大月JCT方面', edge: 'fujigokoW' } },
    'tomei:伊勢原JCT': { name: '伊勢原JCT',
      left: { label: '東名・東京方面', via: '東名・東京方面', go: 'tomei:伊勢原JCT' },
      right: { label: '新東名・御殿場方面', via: '新東名経由・東名 御殿場JCT方面', edge: 'shinTomei' } },
    'tomei:海老名JCT': { name: '海老名JCT',
      left: { label: '東名・東京方面', via: '東名・東京方面', go: 'tomei:海老名JCT' },
      right: { label: '圏央道・八王子方面', via: '圏央道経由・中央道 長野方面', edge: 'kenooN' } },
    'tomei:用賀': { name: '用賀',
      left: { label: '首都高・渋谷線 谷町方面', via: '首都高 渋谷線・谷町方面', go: 'shuto:用賀' },
      right: { label: '首都高・中央環状線方面', via: '首都高 中央環状線経由・大橋JCT方面', edge: 'c2Yoga' } },
    'shuto:大橋JCT': { name: '大橋JCT',
      left: { label: '渋谷線・谷町方面', via: '首都高 渋谷線・谷町方面', go: 'shuto:大橋JCT' },
      right: { label: '中央環状線・西新宿方面', via: '首都高 中央環状線・西新宿JCT方面', edge: 'c2North' } },
    'shuto:西新宿JCT': { name: '西新宿JCT',
      left: { label: '4号新宿線・高井戸方面', via: '首都高 4号新宿線・高井戸方面', go: 'shuto:新宿' },
      right: { label: '中央環状線・大橋方面', via: '中央環状線を一周して大橋JCTへ', edge: 'c2Loop' } },
    'shuto:谷町JCT': { name: '谷町JCT',
      left: { label: '三宅坂・新宿方面', via: '渋谷線の終点から三宅坂方面', go: 'shuto:谷町JCT' },
      right: { label: '都心環状線・銀座方面', via: '都心環状線を回って三宅坂JCTへ', edge: 'c1Tanimachi' } },
    'shuto:三宅坂JCT': { name: '三宅坂JCT',
      left: { label: '4号新宿線・高井戸方面', via: '首都高 4号新宿線・高井戸方面', go: 'shuto:三宅坂JCT' },
      right: { label: '都心環状線・竹橋方面', via: '都心環状線を回って谷町JCTへ', edge: 'c1Miyakezaka' } },
    'chuo:八王子JCT': { name: '八王子JCT',
      left: { label: '中央道・長野方面', via: '中央道・長野方面', go: 'chuo:八王子JCT' },
      right: { label: '圏央道・海老名方面', via: '圏央道経由・東名 海老名JCT方面', edge: 'kenooS' } },
    'chuo:大月JCT': { name: '大月JCT',
      left: { label: '中央道・甲府方面', via: '中央道・甲府方面', go: 'chuo:大月JCT' },
      right: { label: '富士吉田線・河口湖方面', via: '富士吉田線・東富士五湖道路経由・東名 御殿場JCT方面', edge: 'fujigokoE' } },
    'chuo:土岐JCT': { name: '土岐JCT',
      left: { label: '中央道・小牧方面', via: '中央道・小牧方面', go: 'chuo:土岐JCT' },
      right: { label: '東海環状道・豊田方面', via: '東海環状道経由・東名 豊田JCT方面', edge: 'tokaiKanjo' } },
  };

  // ---- 小物 ----
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const pick = (arr, rng) => arr[Math.floor(rng() * arr.length) % arr.length];
  const range = (r, rng) => lerp(r[0], r[1], rng());
  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  /** 表示と同じ丸め（切り捨て・小数1位）。ベスト判定もこれで比べる */
  function formatKm(d) { return (Math.floor(d * 10 + 1e-9) / 10).toFixed(1); }

  // ---- v6: 結果画面の称号（逆走した実km で決まる。境界は「未満」） ----
  /** [上限（この km 未満）, 称号]。最後の行は上限なし（200km 以上） */
  const TITLES = [
    [15, '逆走初心者'],
    [30, '逆走にわか'],
    [45, '逆走中級'],
    [60, '逆走ベテラン'],
    [70, '一流の逆走者'],
    [80, '超一流の逆走者'],
    [90, '逆走の天才'],
    [100, '伝説の逆走者'],
    [200, '逆走の神'],
    [Infinity, 'AI逆走者'],
  ];
  /** v6: 距離（実km）→ 称号。純粋関数。dist < 上限 の最初の行（ちょうど 15.0 は「逆走にわか」、200.0 は「AI逆走者」） */
  function titleFor(dist) {
    const d = Number(dist);
    if (Number.isNaN(d)) return TITLES[0][1];
    for (const [lim, name] of TITLES) if (d < lim) return name;
    return TITLES[TITLES.length - 1][1];
  }

  // ---- 道路の形 ----
  function laneHalf(hw) { return (hw.lanes * hw.laneW) / 2; }
  function surfaceHalf(hw) { return laneHalf(hw) + hw.shoulder; }
  /** 自車の中心が動ける範囲（片側） */
  function playerLimit(hw) { return surfaceHalf(hw) - CFG.PLAYER_W / 2 - 0.1; }
  function laneCenter(hw, i) { return -laneHalf(hw) + hw.laneW * (i + 0.5); }
  function laneBoundary(hw, k) { return -laneHalf(hw) + hw.laneW * k; }
  function nearestLane(hw, x) { return clamp(Math.floor((x + laneHalf(hw)) / hw.laneW), 0, hw.lanes - 1); }

  // ---- 速度・交通量（v5: 第1引数は実km の realDist） ----
  function playerSpeed(dist, hwKey) {
    const hw = HIGHWAYS[hwKey];
    return Math.min(CFG.SPEED_CAP, CFG.BASE_SPEED + CFG.SPEED_PER_KM * dist) * hw.speedMul;
  }
  function spawnInterval(dist, hwKey) {
    const hw = HIGHWAYS[hwKey];
    return Math.max(CFG.MIN_INTERVAL, CFG.BASE_INTERVAL / (hw.traffic * (1 + CFG.TRAFFIC_PER_KM * dist)));
  }

  // ---- 詰み回避 ----
  /**
   * 自車の中心が置ける横位置の区間を返す（[a, b] の配列）。
   * cars: { x, w } の配列（同じ列にいる車）、limit: 自車中心の可動範囲（片側）
   */
  function findFreeIntervals(cars, limit, playerW = CFG.PLAYER_W, margin = CFG.GAP_MARGIN) {
    const blocked = cars
      .map((c) => [c.x - (c.w + playerW) / 2 - margin, c.x + (c.w + playerW) / 2 + margin])
      .sort((a, b) => a[0] - b[0]);
    const free = [];
    let cur = -limit;
    for (const [a, b] of blocked) {
      if (a > cur) free.push([cur, Math.min(a, limit)]);
      cur = Math.max(cur, b);
      if (cur >= limit) break;
    }
    if (cur < limit) free.push([cur, limit]);
    return free.filter(([a, b]) => b > a);
  }
  function hasSafeGap(cars, limit) {
    return findFreeIntervals(cars, limit).some(([a, b]) => b - a >= CFG.MIN_FREE);
  }
  /** z 付近の「同じ列」の車 */
  function carsNear(state, z, extra = 0) {
    return state.cars.filter((c) => Math.abs(c.z - z) < CFG.GAP_WINDOW + c.l / 2 + extra);
  }
  /** v3: 自車の可動範囲は、いまの道幅（乗り換え中はなめらかに変わる）だけで決まる。高速が変わった瞬間に飛ばない */
  function currentLimit(state) {
    if (state.ramp) return CFG.RAMP_LIM; // v9: ランプ中はランプの道幅（範囲の中心は steerRange）
    return state.roadHalf - CFG.PLAYER_W / 2 - 0.1;
  }

  // ---- v3: 道路の断面（track function） ----
  const smooth = (t) => t * t * (3 - 2 * t);
  /** 乗り換えの進み具合 0..1（JCT を通過した地点から TAPER_KM かけて変わる） */
  function taperK(state) {
    const x = state.xs;
    if (!x || x.from === x.to) return 1;
    return smooth(clamp((state.dist - x.d0) / CFG.TAPER_KM, 0, 1));
  }
  /** 車線境界の位置（laneHalf に対する割合）。2本ぶんの枠: 3車線 = [-1/3, 1/3]、2車線 = [0, 0]（1本に重なる） */
  function markFrac(hw) { return hw.lanes >= 3 ? [-1 / 3, 1 / 3] : [0, 0]; }
  /**
   * いまの道路の断面。路面・車線・端の線・ガードレール・景色の配置・自車と対向車の可動範囲は全部これを使う。
   * 乗り換え中は前の高速と次の高速の断面をなめらかに補間する（1フレームで飛ばない）。
   */
  function crossSection(state) {
    const x = state.xs || { from: state.hw, to: state.hw };
    const A = HIGHWAYS[x.from], B = HIGHWAYS[x.to];
    const k = taperK(state);
    const lh = lerp(laneHalf(A), laneHalf(B), k);
    const fa = markFrac(A), fb = markFrac(B);
    return {
      k,
      half: lerp(surfaceHalf(A), surfaceHalf(B), k),
      laneHalf: lh,
      marks: [lerp(fa[0], fb[0], k) * lh, lerp(fa[1], fb[1], k) * lh],
      // 境界線が重なっている（2車線）ときは1本だけ描く
      markCount: Math.abs(lerp(fa[0], fb[0], k) - lerp(fa[1], fb[1], k)) * lh < 0.05 ? 1 : 2,
    };
  }

  // ====================== v9: SA の入口ランプ（逆走して本線へ合流） ======================
  /*
   * ランプはワールドの位置 d ∈ [-RAMP_KM, 0]（km）。d = 0 が合流点で、路線グラフの出発点（スタートの SA/PA のノード）。
   * 横位置 x は本線の座標（本線の中心 = 0、プレイヤーから見て右が +）。SA は本線の右（下り線の左側＝逆走するプレイヤーの右）。
   * ランプの中心 rampCx(d) はスタート地点で RAMP_FAR_X、合流点で RAMP_MERGE_X = 0（本線の中央の車線。v8 までのスタート位置と同じ）。
   * その間は smoothstep の緩い S 字カーブ（両端で本線と平行）。合流側はランプの路面が本線の右の路肩・車線に斜めに重なって消える（テーパー）。
   * 本線の右のガードレールは RAMP_GAP_D〜RAMP_RR_D だけ切る（ランプの左のガードレールは RAMP_GAP_D まで、
   * 右のガードレールは本線のガードレールの線に重なる RAMP_RR_D まで）。合流点では自車の位置も範囲も v8 のスタートと同じ。
   * 路面の矢印は「SA へ入る車」の進行方向＝プレイヤーの進行方向と逆（プレイヤーの方を向く）。
   */
  const RAMP_HW = HIGHWAYS.tomei;            // スタートの SA/PA はすべて東名
  CFG.RAMP_HALF = CFG.RAMP_LANE_W / 2 + CFG.RAMP_SHOULDER;          // 路面の半幅 2.4m
  CFG.RAMP_LIM = CFG.RAMP_HALF - CFG.PLAYER_W / 2 - 0.1;            // 自車の中心が動ける範囲（ランプの中心から片側）
  CFG.RAMP_MERGE_X = 0;                                             // 合流点のランプの中心（本線の中央。v8 のスタート位置）
  CFG.RAMP_RAIL_X = CFG.RAMP_HALF + CFG.RAIL_OFF;                   // ランプのガードレール（ランプの中心から）
  CFG.MAIN_RAIL_X = surfaceHalf(RAMP_HW) + CFG.RAIL_OFF;            // 本線のガードレール
  CFG.RAMP_CLEAR = CFG.RAMP_RAIL_X + 0.35 / 2 + CFG.CLEAR_MARGIN;  // ランプの「空けておく帯」（片側、中心から）
  CFG.RAMP_START = -CFG.RAMP_KM;
  /** ランプの中心の横位置 m（d はワールドの位置 km） */
  function rampCx(d) {
    const u = clamp((d - CFG.RAMP_START) / CFG.RAMP_KM, 0, 1);
    return CFG.RAMP_MERGE_X + (CFG.RAMP_FAR_X - CFG.RAMP_MERGE_X) * (1 - smooth(u));
  }
  /** ランプの中心線の傾き dx/da（前方 1m あたりの横の変化。負 = 進むほど左＝本線へ寄る） */
  function rampSlope(d) {
    const u = clamp((d - CFG.RAMP_START) / CFG.RAMP_KM, 0, 1);
    return -(CFG.RAMP_FAR_X - CFG.RAMP_MERGE_X) * 6 * u * (1 - u) / (CFG.RAMP_KM * CFG.M_PER_KM);
  }
  // ランプの左のガードレールと本線の右のガードレールが RAMP_GORE まで近づく位置（ここから合流点までは両方とも切る）
  CFG.RAMP_GAP_X = CFG.MAIN_RAIL_X + CFG.RAMP_GORE + CFG.RAMP_RAIL_X;
  /** rampCx(d) = x になる位置（rampCx は d について単調減少） */
  const rampDAt = (x) => { let a = CFG.RAMP_START, b = 0; for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (rampCx(m) > x) a = m; else b = m; } return a; };
  CFG.RAMP_GAP_D = rampDAt(CFG.RAMP_GAP_X);
  // ランプの右のガードレールが本線の右のガードレールの線に重なる位置（ここで本線のガードレールにつながる）
  CFG.RAMP_RR_D = rampDAt(CFG.MAIN_RAIL_X - CFG.RAMP_RAIL_X);
  /** 本線の右のガードレールがある位置か（ランプが本線に入ってくる所だけ切る） */
  function mainRailRightAt(d) { return !(d >= CFG.RAMP_GAP_D && d <= CFG.RAMP_RR_D); }
  /** ランプの右のガードレールがある位置か */
  function rampRightRailAt(d) { return d <= CFG.RAMP_RR_D; }
  /** ランプの左のガードレール・路面の端の線がある位置か */
  function rampLeftRailAt(d) { return d < CFG.RAMP_GAP_D; }
  /** 路面の矢印（部品）。dir = 矢印の向き（x, a の単位ベクトル。a = 前方）。どれもプレイヤーの進行方向と逆 */
  function rampArrows() {
    const out = [], M = CFG.M_PER_KM;
    for (let k = 0; ; k++) {
      const a = CFG.RAMP_ARROW_FIRST + k * CFG.RAMP_ARROW_EVERY;
      const d = CFG.RAMP_START + a / M;
      if (d > -(CFG.RAMP_ARROW_LEN / 2 + 2) / M) break; // 矢印の全体が合流点より手前
      const s = rampSlope(d), n = Math.hypot(s, 1);
      out.push({ id: 'rampArrow' + k, part: 'arrow', kind: 'decal', mat: 'rampArrow', d, x: rampCx(d), y: 0.02, len: CFG.RAMP_ARROW_LEN, w: CFG.RAMP_ARROW_W, dir: [-s / n, -1 / n], floor: true, ramp: true });
    }
    return out;
  }
  /** ランプの標識（SA 名の看板・進入禁止）。柱と板の box 部品。板はプレイヤーの方を向く */
  function rampSigns(state) {
    const out = [], M = CFG.M_PER_KM;
    const sign = (id, dM, side, kind) => {
      const d = CFG.RAMP_START + dM / M, cx = rampCx(d);
      if (kind === 'sa') {
        const xc = cx + side * (CFG.RAMP_HALF + 2.6), bw = 3.6, y0 = 2.3, bh = 2.1;
        for (const k of [-1, 1]) out.push({ id: id + (k < 0 ? 'p0' : 'p1'), part: 'post', kind: 'box', mat: 'pole', d, x: xc + k * 1.4, y: 0, sx: 0.16, sy: y0 + bh, sz: 0.16, ramp: true, sign: id });
        out.push({ id: id + 'b', part: 'board', kind: 'box', mat: 'rampSaSign', d, x: xc, y: y0, a: -0.12, sx: bw, sy: bh, sz: 0.08, ramp: true, sign: id, board: true, text: state.sa });
      } else {
        const xc = cx + side * (CFG.RAMP_RAIL_X + 1.0), r = 0.6, y0 = 2.0;
        out.push({ id: id + 'p0', part: 'post', kind: 'box', mat: 'pole', d, x: xc, y: 0, sx: 0.1, sy: y0 + r, sz: 0.1, ramp: true, sign: id });
        out.push({ id: id + 'b', part: 'board', kind: 'box', mat: 'rampNoEntry', d, x: xc, y: y0, a: -0.08, sx: 2 * r, sy: 2 * r, sz: 0.05, ramp: true, sign: id, board: true });
      }
    };
    sign('rampSignSa', 30, 1, 'sa');
    sign('rampSignNe0', 58, -1, 'noentry');
    sign('rampSignNe1', (CFG.RAMP_GAP_D - CFG.RAMP_START) * M - 12, 1, 'noentry');
    return out;
  }
  /** 部品の範囲 b（partBox）が位置 [d0, d1] でランプの空けておく帯に入るか */
  function rampConflict(b, d0, d1) {
    const lo = Math.max(d0, CFG.RAMP_START - CFG.RAMP_TAIL), hi = Math.min(d1, 0);
    if (lo > hi || b.y0 >= CFG.CLEAR_H || b.y1 <= 0) return false;
    const c0 = rampCx(lo), c1 = rampCx(hi);
    return b.x1 > Math.min(c0, c1) - CFG.RAMP_CLEAR && b.x0 < Math.max(c0, c1) + CFG.RAMP_CLEAR;
  }
  /** ランプを描く・考えるか（タイトル画面の背景には出さない） */
  function rampShown(state) { return state.phase !== 'title'; }
  /** ランプの路面の点列（描画用）。d, cx, 左のガードレール・端の線があるか */
  function rampSamples(stepM = 2) {
    const out = [], M = CFG.M_PER_KM, d0 = CFG.RAMP_START - CFG.RAMP_TAIL;
    const n = Math.ceil((0 - d0) * M / stepM);
    for (let i = 0; i <= n; i++) { const d = Math.min(0, d0 + (i * stepM) / M); out.push({ d, cx: rampCx(d), left: rampLeftRailAt(d), right: rampRightRailAt(d), mainRight: mainRailRightAt(d) }); }
    return out;
  }
  /** 自車の横位置の範囲（ランプ中はランプの道幅、本線では道路の幅） */
  function steerRange(state) {
    if (state.ramp) { const c = rampCx(state.dist); return [c - CFG.RAMP_LIM, c + CFG.RAMP_LIM]; }
    const l = currentLimit(state);
    return [-l, l];
  }
  /** ドラッグ操作の基準の横位置（ランプ中はランプの中心。カーブで自車と一緒に動く） */
  function steerOrigin(state) { return state.ramp ? rampCx(state.dist) : 0; }
  /** カメラが追う道路の中心（ランプ中はランプの中心、合流の手前 0.1km で本線の中心へなめらかに戻す） */
  function viewCenterX(state) {
    const p = worldPos(state);
    if (!rampShown(state) || p >= 0) return 0;
    return rampCx(p) * clamp(-p / 0.1, 0, 1);
  }
  /** ランプを終える（合流）。announce なら 'merge' イベント（上部バナー「本線に合流！」） */
  function endRamp(state, announce) {
    if (!state.ramp) return;
    state.ramp = false;
    state.mergeT = state.t;
    state.spawnT = CFG.MERGE_SPAWN;
    const l = currentLimit(state);
    state.player.x = clamp(state.player.x, -l, l);
    state.player.target = clamp(state.player.target, -l, l);
    if (announce) emit(state, 'merge', { sa: state.sa, dist: state.dist });
  }
  /** 確認用: ランプを飛ばして合流点から始める（v8 までのスタートと同じ状態） */
  function skipRamp(state) {
    if (!state.ramp) return;
    state.dist = state.pos = Math.max(0, state.dist);
    endRamp(state, false);
    state.player.x = state.player.target = 0;
    state.player.vx = 0;
    updateRealDist(state);
  }
  /**
   * 監査（v9）: ランプ区間 1m ごとに、自車の車体が通れる帯（ランプの中心 ± (RAMP_LIM + 車幅/2)）に
   * ガードレール（ランプの左右・本線の左右）・標識・景色の部品（CLEAR_H より下）が入っていないか。矢印の向きも確かめる。
   */
  function rampAudit(state, stepM = 1) {
    const M = CFG.M_PER_KM, half = CFG.RAMP_LIM + CFG.PLAYER_W / 2, railT = 0.06;
    const parts = sceneryProps(state, CFG.RAMP_START - CFG.RAMP_TAIL - 0.3, 0.3).concat(rampSigns(state));
    const boxes = parts.map((p) => { const b = partBox(p); return { id: p.id, b, d0: p.d + b.a0 / M, d1: p.d + b.a1 / M }; }).filter((q) => q.b.y0 < CFG.CLEAR_H && q.b.y1 > 0);
    const blocked = [];
    let samples = 0, minGap = Infinity;
    for (let m = 0; m <= CFG.RAMP_KM * M + 1e-9; m += stepM) {
      const d = CFG.RAMP_START + m / M, cx = rampCx(d), lo = cx - half, hi = cx + half;
      samples++;
      const rails = [['mainRailL', -CFG.MAIN_RAIL_X]];
      if (rampRightRailAt(d)) rails.push(['rampRailR', cx + CFG.RAMP_RAIL_X]);
      if (rampLeftRailAt(d)) rails.push(['rampRailL', cx - CFG.RAMP_RAIL_X]);
      if (mainRailRightAt(d)) rails.push(['mainRailR', CFG.MAIN_RAIL_X]);
      for (const [id, x] of rails) {
        const gap = x > cx ? x - railT - hi : lo - (x + railT);
        minGap = Math.min(minGap, gap);
        if (gap <= 0) blocked.push({ d, id, x });
      }
      for (const q of boxes) if (d >= q.d0 && d <= q.d1 && q.b.x1 > lo && q.b.x0 < hi) blocked.push({ d, id: q.id });
    }
    // 矢印: すべてプレイヤーの進行方向（ランプの接線）と逆向き、ランプの車線の中に収まる
    const arrows = rampArrows().map((a) => {
      const s = rampSlope(a.d), n = Math.hypot(s, 1);
      const cos = (a.dir[0] * s + a.dir[1] * 1) / n;      // 進行方向との内積（-1 = 真逆）
      const inLane = Math.abs(a.x - rampCx(a.d)) + a.w / 2 <= CFG.RAMP_LANE_W / 2 + 1e-9;
      return { id: a.id, d: a.d, cos, against: cos < -0.999, inLane };
    });
    // 合流点で自車の範囲が本線の範囲に収まる（飛ばない）
    const lim = surfaceHalf(RAMP_HW) - CFG.PLAYER_W / 2 - 0.1;
    const mergeOk = rampCx(0) - CFG.RAMP_LIM >= -lim - 1e-9 && rampCx(0) + CFG.RAMP_LIM <= lim + 1e-9;
    // 本線の右のガードレールが切れている所は、ランプの右のガードレールが本線のガードレールの線より外にある（道路の外へ開いていない）
    let railJoinOk = true;
    for (let m = 0; m <= CFG.RAMP_KM * M + 1e-9; m += stepM) { const d = CFG.RAMP_START + m / M; if (!mainRailRightAt(d) && !(rampRightRailAt(d) && rampCx(d) + CFG.RAMP_RAIL_X >= CFG.MAIN_RAIL_X - 1e-6)) railJoinOk = false; }
    return { samples, blocked, minGap, arrows, signs: rampSigns(state).filter((p) => p.board).length, mergeOk, railJoinOk, gapD: CFG.RAMP_GAP_D, rrD: CFG.RAMP_RR_D };
  }

  // ---- v4: 路線グラフの区間 ----
  /*
   * 区間（seg）= ノードからノードまで（路線の1区間 leg、または接続辺 edge）。
   *   d0, d1 … ゲーム内の位置 km（長さ len = clamp(実km/6, 1.2, 3.2)）
   *   realStart … スタートからの実km の累計（区間の始まり）。区間内は実km を線形に割り当てる
   *   to … 終点のノード key（"路線:名前"）。decision … 終点が決断点ならその key
   */
  const segLen = (real) => clamp(real / CFG.REAL_PER_GAME, CFG.SEG_MIN, CFG.SEG_MAX);
  const keyRoute = (key) => key.slice(0, key.indexOf(':'));
  const keyNode = (key) => key.slice(key.indexOf(':') + 1);
  function nodeIndex(rk, name) {
    const i = ROUTES[rk] ? ROUTES[rk].nodes.findIndex((n) => n[0] === name) : -1;
    if (i < 0) throw new Error('unknown node ' + rk + ':' + name);
    return i;
  }
  /** ノード key から路線に沿って出発する区間（位置なし）。路線の終点なら end の路線へ乗り継ぐ（transfer） */
  function legFrom(key) {
    let rk = keyRoute(key), i = nodeIndex(rk, keyNode(key)), transfer = null;
    if (i === ROUTES[rk].nodes.length - 1) {
      transfer = ROUTES[rk].end;
      if (!transfer) throw new Error('dead end at ' + key);
      rk = transfer.route; i = nodeIndex(rk, transfer.node);
    }
    const R = ROUTES[rk], a = R.nodes[i], b = R.nodes[i + 1], ex = b[3] || {};
    return {
      kind: 'leg', route: rk, i, edge: null, fromKey: rk + ':' + a[0], from: a[0], to: rk + ':' + b[0], toName: b[0], real: b[1],
      hw: R.hw, road: ex.road || R.road, short: R.short, tunnel: ex.tunnel || null, tunnelKm: ex.tunnelKm || 0, transfer,
    };
  }
  function edgeSeg(ek) {
    const E = EDGES[ek];
    return {
      kind: 'edge', route: null, i: -1, edge: ek, fromKey: E.from, from: keyNode(E.from), to: E.to, toName: keyNode(E.to), real: E.real,
      hw: E.hw, road: E.road, short: E.short, tunnel: null, tunnelKm: 0, transfer: null,
    };
  }
  /** 決断の選択肢の先の区間 */
  function optionSeg(opt) { return opt.edge ? edgeSeg(opt.edge) : legFrom(opt.go); }
  /** 区間の次の区間（終点が決断点なら null = まだ決まっていない） */
  function nextSpec(seg) { return DECISIONS[seg.to] ? null : legFrom(seg.to); }
  /** 区間に位置を付ける */
  function placeSeg(spec, d0, realStart) {
    const len = segLen(spec.real);
    return Object.assign({}, spec, { d0, d1: d0 + len, len, realStart, decision: DECISIONS[spec.to] ? spec.to : null });
  }
  function makeJct(seg) {
    const D = DECISIONS[seg.decision];
    const view = (side) => {
      const o = D[side], sp = optionSeg(o);
      return { side, hw: sp.hw, label: o.label, via: o.via, road: sp.road, edge: o.edge || null };
    };
    return { d: seg.d1, key: seg.decision, name: D.name, real: seg.realStart + seg.real, left: view('left'), right: view('right') };
  }
  /** 位置が分かっている区間（過去の数区間＋いまの区間＋決断点までの同じ景色の先の区間）。トンネルはこれから出す */
  function refreshKnown(state) {
    const out = state.track.slice();
    let s = state.seg;
    for (let k = 0; k < 4; k++) {
      const sp = nextSpec(s);
      if (!sp || sp.hw !== s.hw) break;
      s = placeSeg(sp, s.d1, s.realStart + s.real);
      out.push(s);
    }
    state.known = out;
  }
  function enterSeg(state, seg) {
    state.seg = seg;
    // v5: 実km の比例配分に使う区間の値
    state.legStartReal = seg.realStart;
    state.legStartGame = seg.d0;
    state.legRealKm = seg.real;
    state.legGameKm = seg.len;
    state.track.push(seg);
    if (state.track.length > 4) state.track.splice(0, state.track.length - 4);
    state.road = seg.road;
    state.hwStart = seg.d0;
    const nxt = seg.decision ? null : nextSpec(seg);
    state.next = {
      d: seg.d1, key: seg.to, name: seg.toName, real: seg.realStart + seg.real,
      kind: seg.decision ? 'jct' : nxt.transfer ? 'transfer' : 'landmark',
      swap: !seg.decision && nxt.hw !== seg.hw, // 決断なしで景色が変わる（高井戸・小牧JCT の乗り継ぎ）
    };
    state.jct = seg.decision ? makeJct(seg) : null;
    refreshKnown(state);
  }
  /** スタートからの実km（位置 d、既定は自車の位置）。いまの区間で比例配分する */
  function realAt(state, d = state.dist) {
    return state.legStartReal + state.legRealKm * clamp((d - state.legStartGame) / state.legGameKm, 0, 1);
  }
  /** v5: state.realDist を dist から計算し直す（表示する距離はすべてこれ） */
  function updateRealDist(state) {
    state.realDist = realAt(state);
    return state.realDist;
  }
  /** 次のノードまでの残り（ゲームkm・実km）。実km は「次のノードの累計実km − realDist」 */
  function nextRemaining(state) {
    const r = state.next.d - state.dist;
    return { game: r, real: Math.max(0, state.next.real - realAt(state)) };
  }
  /** いまの路線名とその付近のノード（結果画面の「〜付近で終了」） */
  function whereNow(state) {
    const s = state.seg;
    const f = clamp((state.dist - s.d0) / s.len, 0, 1);
    return { short: s.short, road: s.road, near: f < 0.5 ? s.from : s.toName };
  }

  // ---- 状態 ----
  function createState(rng = () => Math.random(), opts = {}) {
    const hw = HIGHWAYS.tomei;
    const sa = opts.sa && SA_NAMES.includes(opts.sa) ? opts.sa : pick(SA_NAMES, rng);
    const s = {
      phase: 'title',
      t: 0,
      dist: 0,
      realDist: 0,              // v5: 実km（HUD・スコア・ベスト・経路はこれ）
      legStartReal: 0, legStartGame: 0, legRealKm: 1, legGameKm: 1,
      patrolD: Infinity,        // v5: パトカーが出動した位置（ゲームkm）。路肩のパトカーはここから先に置く
      travel: 0,                // 背景のスクロール用（m）
      speed: CFG.BASE_SPEED * hw.speedMul,
      hw: 'tomei',
      hwStart: 0,
      roadHalf: surfaceHalf(hw),
      player: { x: 0, vx: 0, target: 0 },
      damage: 0,
      invuln: 0,
      slowT: 0,
      crashT: 0,
      cars: [],
      nextId: 1,
      spawnT: 0.6,
      lastHornT: -10,
      sa,
      route: [{ type: 'start', dist: 0, real: 0, hw: 'tomei', name: sa, text: `東名・${sa}から逆走開始` }],
      jct: null,
      // v4: 路線グラフ上の位置
      seg: null, track: [], known: [], next: null, road: ROUTES.tomei.road,
      boards: [],
      nextBoard: 0.35,
      patrol: false,
      heli: false,
      events: [],
      stats: { spawns: 0, skipped: 0, unsafe: 0, hits: 0 },
      // v3: ワールド上の位置 km（プレイ中は dist と同じ。タイトル・衝突後も進むので、景色と路面の線が一緒に流れる）
      pos: 0,
      xs: { from: 'tomei', to: 'tomei', d0: 0 },  // 道路の断面の乗り換え
      segs: [{ jd: -Infinity, hw: 'tomei' }],      // 区間の持ち主（jd = その高速に入った JCT の位置 km）
      seed: 0,
      ramp: false,              // v9: SA の入口ランプを逆走中（プレイの最初だけ。dist < 0）
      mergeT: null,             // v9: 本線に合流したゲーム内時刻
    };
    enterSeg(s, placeSeg(legFrom('tomei:' + sa), 0, 0));
    updateRealDist(s);
    s.seed = Math.floor(rng() * 4294967296) >>> 0; // 景色の種
    return s;
  }
  function startRun(state, rng = () => Math.random(), opts = {}) {
    const fresh = createState(rng, opts);
    Object.assign(state, fresh);
    state.phase = 'play';
    state.cars = [];
    state.spawnT = 0.5;
    // v9: スタートの SA/PA の入口ランプのスタート地点から。合流点（d = 0）までは対向車なし・距離 0.0km・ダメージなし
    if (opts.ramp !== false) {
      state.ramp = true;
      state.dist = state.pos = CFG.RAMP_START;
      state.player.x = state.player.target = rampCx(state.dist);
      updateRealDist(state);
    }
    emit(state, 'start');
    return state;
  }
  function emit(state, type, data = {}) { state.events.push({ type, t: state.t, ...data }); }

  /**
   * 区間のトンネル [d0, d1]（km）。山間部（中央道の景色）の区間だけ。
   * 笹子・恵那山の区間は、区間の大半を占める長いトンネル1本（name 付き）。ほかは従来どおり短いトンネルが周期的に。
   * どちらもノード（JCT・ランドマーク）をまたがない。
   */
  function tunnelsOf(seg) {
    if (!HIGHWAYS[seg.hw].tunnels) return [];
    if (seg.tunnel) {
      const t = [seg.d0 + CFG.LONG_TUN_IN, seg.d1 - CFG.LONG_TUN_OUT];
      t.name = seg.tunnel; t.km = seg.tunnelKm;
      return [t];
    }
    const out = [], base = seg.d0 + CFG.TUNNEL_START, stopAt = seg.d1 - 0.12;
    for (let k = 0; ; k++) {
      const d0 = base + k * CFG.TUNNEL_EVERY;
      if (d0 >= stopAt) break;
      const d1 = Math.min(d0 + CFG.TUNNEL_LEN, stopAt);
      if (d1 > d0) out.push([d0, d1]);
    }
    return out;
  }
  /** [fromD, toD] にかかるトンネル区間 */
  function tunnelSegments(state, fromD, toD) {
    const out = [];
    for (const sg of state.known) {
      if (sg.d1 < fromD || sg.d0 > toD) continue;
      for (const t of tunnelsOf(sg)) if (t[1] > fromD && t[0] <= toD) out.push(t);
    }
    return out.sort((a, b) => a[0] - b[0]);
  }
  /** 長いトンネル（笹子・恵那山）が前方 within km 以内か、いま中にいるなら {name, km, inside} */
  function longTunnelNear(state, within = CFG.JCT_SIGN_AT) {
    const p = worldPos(state);
    const t = tunnelSegments(state, p, p + within).find((q) => q.name);
    return t ? { name: t.name, km: t.km, inside: p >= t[0] && p <= t[1], d0: t[0], d1: t[1] } : null;
  }
  function inTunnel(state) {
    const p = worldPos(state);
    return tunnelSegments(state, p, p).some(([a, b]) => p >= a && p <= b);
  }
  /** ワールド上の自車の位置 km。プレイ中は dist（テストやデバッグで dist を直接動かしても追従する） */
  function worldPos(state) { return state.phase === 'play' ? state.dist : state.pos; }
  /** 路肩のパトカー（km 位置） */
  function patrolSpots(state, fromD, toD) {
    const P0 = state.patrolD; // v5: 出動（realDist ≥ PATROL_KM）した地点から先
    if (!isFinite(P0) || toD < P0) return [];
    const out = [];
    let k = Math.max(0, Math.ceil((fromD - P0 - 0.15) / CFG.PATROL_EVERY));
    for (; ; k++) {
      const d = P0 + 0.15 + k * CFG.PATROL_EVERY;
      if (d > toD) break;
      if (d >= fromD) out.push(d);
    }
    return out;
  }
  const zOf = (state, d) => (d - worldPos(state)) * CFG.M_PER_KM;

  // ====================== v3: 景色（ワールドの位置 km に固定） ======================
  /*
   * 景色は「区画（CELL_KM）ごとに、種と区画番号から決まる」ので、何度呼んでも同じ場所に同じ物が出る（使い回しで位置が飛ばない）。
   * 区画の持ち主（どの高速か）は segs で決まる。まだ通過していない JCT の先は「今の高速の続き」として出し、
   * JCT の前後（JCT_CLEAR_BEFORE〜SWAP_GAP）は何も置かない。通過すると SWAP_GAP より先だけが乗り換え先の景色に変わり、
   * 手前（自車のそば）の物は前の高速の物のまま後ろへ流れて消える。
   *
   * 物は「部品（part）」の並びで返す。部品の形（kind）ごとに、メッシュの大きさ＝ここで計算する範囲になるよう描画側が作る:
   *   box  … 中心 (x, y + sy/2, a)、大きさ sx × sy × sz
   *   hemi … 半球。底面の中心 (x, y, a)、半径 sx（横）・sy（高さ）・sz（前後）
   *   cone … 円錐（底面の多角形の外接円の半径 sx、高さ sy）。底面の中心 (x, y, a)
   *   arch … 上半分の円筒。中心 (x, y, a)、半径 sx・sy、長さ sz
   *   span … 坑口のアーチの左右の隅を埋める板。x から x+sx（sx は負でもよい）、y..y+sy
   * a は d からの前方距離 m（+ が奥）。
   */
  function mulberry(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const cellRng = (seed, c, salt) => mulberry(seed ^ Math.imul(c + 100003, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca77));

  /** 位置 d（km）の区画の持ち主の高速 */
  function themeAt(state, d) {
    if (state.phase === 'title') return state.hw;
    let hw = state.segs[0].hw;
    for (const s of state.segs) if (d >= s.jd) hw = s.hw;
    return hw;
  }
  /** JCT の前後の、景色を置かない区間か */
  function inClearZone(state, d, d1 = d) {
    if (state.phase === 'title') return false;
    // [d, d1] が JCT の前後の区間と重なるか（大きな物は中心ではなく前後の端で見る）
    const near = (jd) => d1 >= jd - CFG.JCT_CLEAR_BEFORE && d <= jd + CFG.SWAP_GAP;
    // v4: 次のノードが決断点、または決断なしで景色が変わる乗り継ぎ（高井戸・小牧JCT）なら、その前後も空ける
    if (state.next && (state.next.kind === 'jct' || state.next.swap) && near(state.next.d)) return true;
    for (let i = 1; i < state.segs.length; i++) if (near(state.segs[i].jd)) return true;
    return false;
  }
  /** トンネルの坑口の近く（木や看板を置かない）か */
  function nearTunnel(state, d, before, after) {
    return tunnelSegments(state, d - before - 0.5, d + after + 0.5).some(([a, b]) => d >= a - before && d <= b + after);
  }

  const groundY = (hwKey) => (hwKey === 'shuto' ? CFG.SHUTO_GROUND : 0);
  /** 照明柱（柱・腕・灯具の3部品）。柱は空けておく帯の外、腕と灯具は CLEAR_H より上 */
  function lampParts(out, base, side, gy) {
    const H = CFG.LAMP_H, X = CFG.LAMP_X, HX = CFG.LAMP_HEAD_X;
    base = Object.assign({ group: base.id }, base); // v9: 3部品は一緒に出す／消す（ランプにかかる照明柱は丸ごと置かない）
    out.push(Object.assign({}, base, { id: base.id + 'p', part: 'pole', kind: 'box', mat: 'pole', x: side * X, y: gy, sx: 0.2, sy: H - gy, sz: 0.2 }));
    out.push(Object.assign({}, base, { id: base.id + 'a', part: 'arm', kind: 'box', mat: 'pole', x: side * (X + HX) / 2, y: H - 0.16, sx: X - HX + 0.1, sy: 0.14, sz: 0.14 }));
    out.push(Object.assign({}, base, { id: base.id + 'h', part: 'head', kind: 'box', mat: 'lampHead', x: side * HX, y: H - 0.3, sx: 0.8, sy: 0.14, sz: 0.4 }));
  }
  const GEN = {
    tomei(state, c, d0, r, out) {
      const C = CFG.CELL_KM;
      // 照明: 20m ごとに左右交互（片側 40m おき）
      lampParts(out, { id: `t${c}L`, theme: 'tomei', d: d0 }, c & 1 ? 1 : -1, 0);
      // 遠くの低い丘（中心ではなく「すその端」を道路から 45m 以上離す）
      const hp = r(), hs = r() < 0.5 ? -1 : 1, rx = 25 + r() * 35, ry = rx * (0.2 + r() * 0.18), rz = rx * (0.8 + r() * 0.5), hx = 45 + rx + r() * 60, hd = r();
      if (hp < 0.3) out.push({ id: `t${c}H`, theme: 'tomei', part: 'hill', kind: 'hemi', mat: 'hill', d: d0 + hd * C, x: hs * hx, y: 0, sx: rx, sy: ry, sz: rz });
      // 遠くの街（昼の白っぽい建物）
      const bp = r(), bs = r() < 0.5 ? -1 : 1, bw = 4 + r() * 6, bh = 3 + r() * 7, bx = 40 + bw / 2 + r() * 100, bd = r();
      if (bp < 0.45) out.push({ id: `t${c}B`, theme: 'tomei', part: 'town', kind: 'box', mat: 'town' + (c % 3 + 3) % 3, d: d0 + bd * C, x: bs * bx, y: 0, sx: bw, sy: bh, sz: bw });
    },
    shuto(state, c, d0, r, out) {
      const C = CFG.CELL_KM, gy = CFG.SHUTO_GROUND;
      lampParts(out, { id: `s${c}L`, theme: 'shuto', d: d0 }, c & 1 ? 1 : -1, gy);
      for (const side of [-1, 1]) {
        const p = r(), w = 8 + r() * 12, h = 18 + r() * 60, x = 12 + w / 2 + r() * 30, dd = r(), v = Math.floor(r() * 3);
        if (p < 0.7) out.push({ id: `s${c}${side}`, theme: 'shuto', part: 'tower', kind: 'box', mat: 'tower' + v, d: d0 + dd * C, x: side * x, y: gy, sx: w, sy: h, sz: w });
      }
    },
    chuo(state, c, d0, r, out) {
      const C = CFG.CELL_KM;
      // 遠くの山並み（すその端を 40m 以上離す）
      for (const side of [-1, 1]) {
        const p = r(), R = 30 + r() * 25, h = 25 + r() * 30, x = 40 + R + r() * 60, dd = r();
        if (p < 0.35) out.push({ id: `c${c}M${side}`, theme: 'chuo', part: 'mtn', kind: 'cone', mat: 'mtn', d: d0 + dd * C, x: side * x, y: 0, sx: R, sy: h, sz: R });
      }
      // 路肩の外の木（幹の端も空けておく帯の外）。トンネルの山の中には置かない
      for (let k = 0; k < 3; k++) {
        const side = r() < 0.5 ? -1 : 1, h = 4 + r() * 5, x = CFG.CLEAR_HALF + 1.4 + 0.6 + r() * 20, dd = r();
        const d = d0 + dd * C;
        if (state.hw === 'chuo' && nearTunnel(state, d, 0.12, 0.03)) continue;
        out.push({ id: `c${c}T${k}`, theme: 'chuo', part: 'tree', kind: 'cone', mat: 'tree', d, x: side * x, y: 0, sx: 1.4, sy: h, sz: 1.4 });
      }
    },
  };
  /** [fromD, toD] にある景色の部品 */
  function sceneryProps(state, fromD, toD) {
    const C = CFG.CELL_KM, out = [];
    for (let c = Math.floor(fromD / C); c * C <= toD; c++) {
      const d0 = c * C;
      const th = themeAt(state, d0);
      const cell = [];
      GEN[th](state, c, d0, cellRng(state.seed, c, th.charCodeAt(0) + th.length * 31), cell);
      // v9: 入口ランプ（-RAMP_KM〜0）の空けておく帯にかかる物は置かない（照明柱は柱・腕・灯具ごと）
      const rampBad = new Set();
      if (rampShown(state) && d0 <= CFG.CELL_KM + 0.3) {
        for (const p of cell) { const b = partBox(p); if (rampConflict(b, p.d + b.a0 / CFG.M_PER_KM, p.d + b.a1 / CFG.M_PER_KM)) rampBad.add(p.group || p.id); }
      }
      for (const p of cell) {
        if (p.d < fromD - 0.3 || p.d > toD) continue;
        if (rampBad.has(p.group || p.id)) continue;
        const b = partBox(p);
        if (inClearZone(state, p.d + b.a0 / CFG.M_PER_KM, p.d + b.a1 / CFG.M_PER_KM) || themeAt(state, p.d) !== th) continue;
        out.push(p);
      }
    }
    return out;
  }

  /** トンネル1本ぶんの部品（坑口2つ・側壁・アーチ・床・上の山・左右の山） */
  function tunnelParts(state, seg) {
    const [d0, d1] = seg;
    const Lm = (d1 - d0) * CFG.M_PER_KM;
    const TX = CFG.TUN_X, CH = CFG.CLEAR_H, AH = CFG.ARCH_H, PW = CFG.PORTAL_PILLAR, PT = CFG.PORTAL_TOP, PD = CFG.PORTAL_DEPTH;
    const id = 'tun' + d0.toFixed(4);
    const base = { theme: 'chuo', d: d0, tunnel: id };
    const out = [];
    const P = (o) => out.push(Object.assign({ id: id + o.part }, base, o));
    // 中: 側壁（空けておく帯の外）、アーチ（CLEAR_H より上）、床
    P({ part: 'wallL', kind: 'box', mat: 'tunWall', x: -TX - 0.15, y: 0, a: Lm / 2, sx: 0.3, sy: CH, sz: Lm });
    P({ part: 'wallR', kind: 'box', mat: 'tunWall', x: TX + 0.15, y: 0, a: Lm / 2, sx: 0.3, sy: CH, sz: Lm });
    P({ part: 'arch', kind: 'arch', mat: 'tunWall', x: 0, y: CH, a: Lm / 2, sx: TX + 0.3, sy: AH, sz: Lm });
    P({ part: 'floor', kind: 'box', mat: 'tunFloor', x: 0, y: -0.04, a: Lm / 2, sx: 2 * TX, sy: 0.03, sz: Lm, floor: true });
    // 坑口（入口は手前向き、出口は奥向き）: 左右の柱＋アーチの上の梁＋アーチの隅。開口は路面より広く、梁は CLEAR_H＋アーチより上
    for (const [end, a] of [['in', -PD / 2], ['out', Lm + PD / 2]]) {
      P({ part: end + 'PillarL', kind: 'box', mat: 'portal', x: -(TX + PW / 2), y: 0, a, sx: PW, sy: PT, sz: PD });
      P({ part: end + 'PillarR', kind: 'box', mat: 'portal', x: TX + PW / 2, y: 0, a, sx: PW, sy: PT, sz: PD });
      P({ part: end + 'Lintel', kind: 'box', mat: 'portal', x: 0, y: CH + AH, a, sx: 2 * TX, sy: PT - CH - AH, sz: PD });
      P({ part: end + 'SpanL', kind: 'span', mat: 'portal', x: 0, y: CH, a, sx: -TX, sy: AH, sz: PD });
      P({ part: end + 'SpanR', kind: 'span', mat: 'portal', x: 0, y: CH, a, sx: TX, sy: AH, sz: PD });
    }
    // 上の山: 坑口の上（PORTAL_TOP の少し下）から盛り上がり、前後はトンネルの長さの中に収める（出口の先へはみ出さない）
    P({ part: 'roof', kind: 'hemi', mat: 'tunMtn', x: 0, y: PT - 1.5, a: Lm / 2, sx: TX + PW + 28, sy: 20, sz: Lm / 2 });
    // 左右の山: 坑口の手前 30m から出口まで。内側のすそは側壁の外
    for (const side of [-1, 1]) {
      const rx = 30;
      P({ part: side < 0 ? 'sideL' : 'sideR', kind: 'hemi', mat: 'tunMtn', x: side * (TX + 0.4 + rx), y: 0, a: (Lm - 30) / 2, sx: rx, sy: 24, sz: (Lm + 30) / 2 });
    }
    return out;
  }

  /** 門型標識（JCT）と電光掲示板の寸法。柱は空けておく帯の外、板と梁の下端は CLEAR_H より上 */
  function gantryDims(half) {
    const sw = Math.min(half * 1.7, 9.5), sh = sw * 224 / 512;
    const signY = CFG.CLEAR_H + 0.3 + sh / 2;
    return { postX: CFG.GANTRY_X, postW: 0.4, beamY: signY + sh / 2 + 0.2, beamH: 0.4, signW: sw, signH: sh, signY };
  }
  function vmsDims(half) {
    const pw = 6.4, ph = 2;
    const panelY = CFG.CLEAR_H + 0.3 + ph / 2;
    return { postX: CFG.GANTRY_X, postW: 0.35, beamY: panelY + ph / 2 + 0.175, beamH: 0.35, panelW: pw, panelH: ph, panelY, panelX: -Math.min(half * 0.25, 1.2) };
  }
  /** 門型の部品（監査用。描画も同じ寸法を使う） */
  function structureParts(state) {
    const out = [];
    const half = state.roadHalf, gy = groundY(state.hw);
    const add = (id, d, D, board) => {
      const top = D.beamY + D.beamH / 2;
      out.push({ id: id + 'postL', part: 'post', kind: 'box', mat: 'pole', d, x: -D.postX, y: gy, sx: D.postW, sy: top - gy, sz: D.postW, structure: id });
      out.push({ id: id + 'postR', part: 'post', kind: 'box', mat: 'pole', d, x: D.postX, y: gy, sx: D.postW, sy: top - gy, sz: D.postW, structure: id });
      out.push({ id: id + 'beam', part: 'beam', kind: 'box', mat: 'pole', d, x: 0, y: D.beamY - D.beamH / 2, sx: 2 * D.postX, sy: D.beamH, sz: D.beamH, structure: id });
      if (board === 'sign') out.push({ id: id + 'board', part: 'board', kind: 'box', mat: 'sign', d, x: 0, y: D.signY - D.signH / 2, a: 0.25, sx: D.signW, sy: D.signH, sz: 0.1, structure: id, board: true });
      else out.push({ id: id + 'board', part: 'board', kind: 'box', mat: 'vms', d, x: D.panelX, y: D.panelY - D.panelH / 2, a: 0.25, sx: D.panelW, sy: D.panelH, sz: 0.1, structure: id, board: true });
    };
    if (jctRemaining(state) !== null) add('jct', state.jct.d, gantryDims(half), 'sign');
    if (state.phase === 'play') state.boards.slice(0, 2).forEach((d, i) => add('vms' + i, d, vmsDims(half), 'vms'));
    return out;
  }

  /** 部品の範囲（x0..x1 横 m、y0..y1 高さ m、a0..a1 は d からの前方距離 m） */
  function partBox(p) {
    const a = p.a || 0;
    switch (p.kind) {
      case 'box': return { x0: p.x - p.sx / 2, x1: p.x + p.sx / 2, y0: p.y, y1: p.y + p.sy, a0: a - p.sz / 2, a1: a + p.sz / 2 };
      case 'hemi': case 'cone': return { x0: p.x - p.sx, x1: p.x + p.sx, y0: p.y, y1: p.y + p.sy, a0: a - p.sz, a1: a + p.sz };
      case 'arch': return { x0: p.x - p.sx, x1: p.x + p.sx, y0: p.y, y1: p.y + p.sy, a0: a - p.sz / 2, a1: a + p.sz / 2 };
      case 'span': return { x0: Math.min(p.x, p.x + p.sx), x1: Math.max(p.x, p.x + p.sx), y0: p.y, y1: p.y + p.sy, a0: a - p.sz / 2, a1: a + p.sz / 2 };
      default: throw new Error('unknown part kind ' + p.kind);
    }
  }
  /** 範囲が道路の「空けておく帯」（|x| < CLEAR_HALF、0 ≤ y < CLEAR_H）に入るか。tol は境目の丸め誤差 */
  function boxInCorridor(b, tol = 1e-6) {
    return b.x1 > -CFG.CLEAR_HALF + tol && b.x0 < CFG.CLEAR_HALF - tol && b.y1 > 0 + tol && b.y0 < CFG.CLEAR_H - tol;
  }
  /** いま見える範囲のワールドの部品すべて（景色・トンネル・門型）。描画と監査が同じものを使う */
  const VIEW_BEHIND = 0.25, VIEW_AHEAD = 1.4;
  function worldParts(state) {
    const p = worldPos(state);
    const out = sceneryProps(state, p - VIEW_BEHIND, p + VIEW_AHEAD);
    if (state.phase !== 'title') for (const sg of tunnelSegments(state, p - VIEW_BEHIND, p + VIEW_AHEAD)) out.push(...tunnelParts(state, sg));
    out.push(...structureParts(state));
    return out;
  }
  /** 監査: 空けておく帯に入る部品（床は路面の下なので除く） */
  function corridorViolations(parts) {
    return parts.filter((q) => !q.floor && boxInCorridor(partBox(q)));
  }

  // ---- 対向車 ----
  function makeCar(state, type, x, z, rng) {
    const T = CAR_TYPES[type];
    return {
      id: state.nextId++,
      type, x, z,
      w: T.w, l: T.l,
      speed: range(T.speed, rng),
      targetX: x, startX: x, vx: 0,
      reactDist: range(T.react, rng), reactT: -1, planT: 0,
      flashing: false, flashOn: false, flashT0: 0,
      dodged: false, dodgeDir: 0, panic: false,
      age: 0, yaw: 0, hit: false, spin: 0,
      color: Math.floor(rng() * 6),
    };
  }
  function pickType(hw, dist, rng) {
    if (rng() < hw.truckRatio) return 'truck';
    const lateP = Math.min(0.6, 0.4 + dist * 0.03);
    return rng() < lateP ? 'late' : 'early';
  }
  function candidatesX(state, type, aim, rng) {
    const hw = HIGHWAYS[state.hw];
    const px = state.player.x;
    let xs;
    if (type === 'truck') {
      xs = [];
      for (let k = 1; k < hw.lanes; k++) xs.push(laneBoundary(hw, k) + (rng() - 0.5) * 0.6);
    } else {
      xs = [];
      for (let i = 0; i < hw.lanes; i++) xs.push(laneCenter(hw, i) + (rng() - 0.5) * 0.5);
    }
    xs = shuffle(xs, rng);
    if (aim) {
      // v2: 対向車は自車を避けるので、路肩に張り付く自車にも当たりうるよう、外側の線に寄って走る車も出す
      const w = CAR_TYPES[type].w;
      const e = laneHalf(hw) - w / 2 + (type === 'truck' ? 0.3 : 0.6);
      const xe = clamp(px, -e, e) + (rng() - 0.5) * 0.3;
      if (type !== 'truck' && !xs.some((x) => Math.abs(x - px) < 1.0)) xs.push(xe);
      xs.sort((a, b) => Math.abs(a - px) - Math.abs(b - px));
    }
    return xs;
  }
  function overlapsExisting(state, car) {
    return state.cars.some((c) => Math.abs(c.z - car.z) < (c.l + car.l) / 2 + 4 && Math.abs(c.x - car.x) < (c.w + car.w) / 2 + 0.3);
  }
  /** 抜け道が残る場合だけ出す。出せなければ null（stats.skipped を数える） */
  function trySpawn(state, rng, forceType) {
    const hw = HIGHWAYS[state.hw];
    const first = forceType || pickType(hw, state.dist, rng);
    const types = first === 'truck' ? ['truck', 'early', 'late'] : [first];
    const aim = rng() < CFG.AIM_PROB;
    const limit = currentLimit(state);
    const near = carsNear(state, CFG.SPAWN_Z, 6);
    for (const type of types) {
      for (const x of candidatesX(state, type, aim, rng)) {
        const car = makeCar(state, type, x, CFG.SPAWN_Z, rng);
        if (overlapsExisting(state, car)) { state.nextId--; continue; }
        if (!hasSafeGap(near.concat([car]), limit)) { state.nextId--; continue; }
        state.cars.push(car);
        state.stats.spawns++;
        emit(state, 'spawn', { id: car.id, carType: type, x: car.x });
        return car;
      }
    }
    state.stats.skipped++;
    return null;
  }

  function horn(state, car, kind) {
    if (state.t - state.lastHornT < CFG.HORN_GAP) return;
    state.lastHornT = state.t;
    emit(state, 'horn', { id: car.id, carType: car.type, kind });
  }

  function updateCar(state, car, dt, rng) {
    const T = CAR_TYPES[car.type];
    const hw = HIGHWAYS[state.hw];
    const px = state.player.x;
    car.age += dt;
    car.z -= ((state.speed + car.speed) / 3.6) * dt;

    // パッシング
    if (!car.flashing && car.z < T.flashDist && car.z > 0) {
      car.flashing = true;
      car.flashT0 = car.age;
      if (car.type !== 'late' && rng() < T.hornProb) horn(state, car, 'warn');
    }
    if (car.z < -2) car.flashing = false;
    car.flashOn = car.flashing && Math.floor((car.age - car.flashT0) * T.flashRate * 2) % 2 === 0;

    // 回避: 反応距離に入ったら、反応の遅れのあと replan 秒ごとに逃げ先を決め直す
    if (!car.hit && car.z > 0) {
      if (car.reactT < 0 && car.z < car.reactDist) {
        car.reactT = 0;
        car.planT = 0;
        if (car.type === 'late') { car.panic = true; horn(state, car, 'panic'); }
      }
      if (car.reactT >= 0) {
        car.reactT += dt;
        if (car.reactT >= T.delay) {
          car.planT -= dt;
          if (car.planT <= 0) { planDodge(state, car); car.planT = T.replan; }
        }
      }
    }

    // 横移動（加速度と最大横速度に制限あり＝すぐには逃げられない）
    const lat = car.hit ? 6 : T.lat;
    const acc = car.hit ? 30 : T.accel;
    const diff = car.targetX - car.x;
    const want = Math.sign(diff) * Math.min(lat, Math.sqrt(2 * acc * Math.abs(diff)));
    const dv = want - car.vx;
    car.vx += Math.sign(dv) * Math.min(Math.abs(dv), acc * dt);
    const swerving = !car.hit && Math.abs(diff) > 0.05;
    const wob = car.panic && swerving ? Math.sin(car.age * 14) * T.wobble : 0; // 慌てた蛇行
    car.x += (car.vx + wob) * dt;
    if (Math.abs(car.targetX - car.x) < 0.01 && Math.abs(car.vx) < 0.3) { car.x = car.targetX; car.vx = 0; }
    const xEdge = state.roadHalf - car.w / 2;
    if (!car.hit && Math.abs(car.x) > xEdge) { car.x = clamp(car.x, -xEdge, xEdge); car.vx = 0; }

    if (car.hit) {
      car.spin += dt * 6 * (car.dodgeDir || 1);
      car.yaw = car.spin;
    } else if (swerving || Math.abs(car.vx) > 0.2) {
      car.yaw = clamp(-car.vx * (car.panic ? 0.06 : 0.045), -0.4, 0.4) + (car.panic ? Math.sin(car.age * 14) * 0.1 : 0);
    } else {
      car.yaw *= Math.max(0, 1 - dt * 6);
    }
  }

  /**
   * 逃げ先を決める。自車の横位置を予測し、そこから need 以上離れた位置のうち、
   * いまの位置から最も近い（＝自車から離れる側の）位置へ。路肩まで使える。
   * 隣の車・ガードレールより先へは行けない。十分離れられないときは、届く範囲で最も離れた位置へ。
   */
  function planDodge(state, car) {
    const T = CAR_TYPES[car.type];
    const p = state.player;
    const vrel = (state.speed + car.speed) / 3.6;
    const tArr = Math.max(0, car.z) / Math.max(1, vrel);
    const lim = currentLimit(state);
    const ppx = clamp(p.x + p.vx * Math.min(tArr, CFG.PREDICT_T), -lim, lim);
    const need = (car.w + CFG.PLAYER_W) / 2 + T.margin;
    const xmax = Math.max(0, state.roadHalf - car.w / 2 - CFG.RAIL_GAP);
    const nb = state.cars.filter((c) => c !== car && !c.hit && Math.abs(c.z - car.z) < (c.l + car.l) / 2 + CFG.DODGE_ZGAP);
    const x0 = clamp(car.x, -xmax, xmax);
    // 隣の車（いまの位置と行き先）に近づく向きだけふさがれる。すでに近くても、離れる向きには動ける
    const blocked = (x) => nb.some((n) => {
      const r = (car.w + n.w) / 2 + CFG.DODGE_SIDE_GAP;
      return [n.x, n.targetX].some((nx) => Math.abs(x - nx) < r && Math.abs(x - nx) < Math.abs(x0 - nx));
    });
    const cands = [x0];
    for (const dir of [-1, 1]) {
      for (let x = x0 + dir * 0.2; Math.abs(x) <= xmax + 1e-9; x += dir * 0.2) {
        if (blocked(x)) break;
        cands.push(x);
      }
    }
    // 評価: 自車から離れるほど良い（need で頭打ち）、動く量は少ないほど良い、
    // 自車の予測位置をまたぐ（自車の前を横切る）逃げ方はしない
    const side = car.x - ppx;
    const away = Math.abs(side) > 0.3 ? Math.sign(side) : (p.vx > 0.5 ? -1 : p.vx < -0.5 ? 1 : 0);
    const score = (x) => {
      const clr = Math.abs(x - ppx);
      const crosses = away !== 0 && Math.sign(x - ppx) !== away;
      return Math.min(clr, need) * 10 - Math.abs(x - car.x) - (crosses ? 40 : 0);
    };
    let tx = x0, bestS = -Infinity;
    for (const x of cands) { const sc = score(x); if (sc > bestS) { bestS = sc; tx = x; } }
    // いまの逃げ先がまだ届き、ほぼ同じくらい良いなら変えない（ふらふらしない）
    const lo = Math.min(...cands) - 0.2, hi = Math.max(...cands) + 0.2;
    if (car.targetX >= lo && car.targetX <= hi && score(car.targetX) >= bestS - 1) return;
    if (Math.abs(tx - car.targetX) < 0.05) return;
    car.targetX = tx;
    if (Math.abs(tx - car.startX) > 0.3) {
      car.dodged = true;
      car.dodgeDir = Math.sign(tx - car.x) || car.dodgeDir;
    }
  }

  function collides(state, car) {
    const p = state.player;
    return (
      Math.abs(car.x - p.x) < ((car.w + CFG.PLAYER_W) / 2) * CFG.HIT_SCALE &&
      Math.abs(car.z) < ((car.l + CFG.PLAYER_L) / 2) * CFG.HIT_SCALE
    );
  }

  function applyHit(state, car) {
    state.damage++;
    state.stats.hits++;
    state.invuln = CFG.INVULN;
    state.slowT = CFG.SLOW_TIME;
    state.speed *= CFG.SLOW_FACTOR;
    if (car) {
      car.hit = true;
      const dir = car.x >= state.player.x ? 1 : -1;
      car.dodgeDir = dir;
      car.targetX = car.x + dir * 2.5;
    }
    emit(state, 'hit', { damage: state.damage, id: car ? car.id : 0 });
    if (state.damage >= CFG.MAX_DAMAGE) {
      state.phase = 'crash';
      state.crashT = 0;
      const w = whereNow(state);
      state.route.push({
        type: 'end', dist: state.dist, real: updateRealDist(state), hw: state.hw, name: w.near,
        text: `${w.short}・${w.near}付近で${CFG.MAX_DAMAGE}回目の衝突。ここで終了`,
      });
      emit(state, 'crash');
    }
  }

  /**
   * v4: 次のノードを通過する。決断点なら左右の位置で選び、それ以外（ランドマーク・路線の乗り継ぎ）はそのまま次の区間へ。
   * 経路（route）に残すのは決断と路線の乗り継ぎだけ（ランドマークは標識で見せるだけ）。
   */
  function passNode(state) {
    const nd = state.next, seg = state.seg;
    updateRealDist(state); // v5: 通過時点の realDist（前の区間の比例配分。dist ≥ 区間の終わりなので = 区間の終わりの累計実km）
    let spec;
    if (seg.decision) {
      const j = state.jct;
      const side = state.player.x < 0 ? 'left' : 'right';
      const D = DECISIONS[seg.decision];
      spec = optionSeg(D[side]);
      state.route.push({ type: 'jct', dist: nd.d, real: state.realDist, name: j.name, side, hw: spec.hw, road: spec.road, edge: spec.edge, text: D[side].label, via: D[side].via });
      // 分岐の先は別の道: JCT より先に予定していた掲示板は無効。前の道の車は見えなくなる
      state.boards = state.boards.filter((d) => d <= nd.d);
      state.cars = state.cars.filter((c) => c.z < 60);
      state.spawnT = Math.min(state.spawnT, 0.4);
      emit(state, 'jct', { side, hw: spec.hw, label: D[side].label, name: j.name, real: nd.real, edge: spec.edge, road: spec.road });
    } else {
      spec = legFrom(seg.to);
      if (spec.transfer) {
        state.route.push({ type: 'auto', dist: nd.d, real: state.realDist, name: nd.name, hw: spec.hw, road: spec.road, text: spec.transfer.text });
        emit(state, 'auto', { name: nd.name, hw: spec.hw, text: spec.transfer.text, real: nd.real });
      }
      emit(state, 'landmark', { name: nd.name, real: nd.real });
    }
    const prevHw = state.hw;
    enterSeg(state, placeSeg(spec, nd.d, nd.real));
    if (seg.decision || spec.hw !== prevHw) {
      // v3: 道路の断面は、いまの（補間中なら補間後の）高速から次の高速へ、ここから TAPER_KM かけて変える
      state.xs = { from: prevHw, to: spec.hw, d0: state.dist };
      state.segs.push({ jd: nd.d, hw: spec.hw });
      if (state.segs.length > 4) state.segs.splice(1, state.segs.length - 4);
    }
    state.hw = spec.hw;
  }

  /** 操作: 自車の目標横位置（m）。可動範囲に収める */
  function setSteer(state, x) {
    const [lo, hi] = steerRange(state); // v9: ランプ中はランプの道幅
    state.player.target = clamp(x, lo, hi);
  }

  function update(state, dt, rng = () => Math.random()) {
    state.events.length = 0;
    if (state.phase === 'over') return state;
    state.t += dt;
    const hw = HIGHWAYS[state.hw];

    // v3: 道幅は断面の関数（crossSection）で決まる。デバッグ等で hw を直接変えたときだけは即座に切り替える
    if (!state.xs || state.xs.to !== state.hw) state.xs = { from: state.hw, to: state.hw, d0: state.dist };
    const lhBefore = crossSection(state).laneHalf;

    // 速度
    if (state.phase === 'crash') {
      state.crashT += dt;
      state.speed = Math.max(0, state.speed - 90 * dt);
      if (state.crashT >= CFG.CRASH_TIME) {
        state.phase = 'over';
        emit(state, 'over', { dist: state.dist, real: state.realDist });
      }
    } else {
      const target = state.phase === 'title' ? CFG.BASE_SPEED : playerSpeed(state.realDist, state.hw);
      state.speed = Math.min(target, state.speed + CFG.ACCEL * dt);
    }
    state.invuln = Math.max(0, state.invuln - dt);
    state.slowT = Math.max(0, state.slowT - dt);

    // 自車の横移動
    const p = state.player;
    const [lo, hi] = steerRange(state);
    p.target = clamp(p.target, lo, hi);
    if (state.phase !== 'crash') {
      const d = p.target - p.x;
      const mv = Math.sign(d) * Math.min(Math.abs(d), CFG.STEER_SPEED * dt);
      p.vx = dt > 0 ? mv / dt : 0;
      p.x = clamp(p.x + mv, lo, hi);
    } else {
      p.vx *= 0.9;
    }

    // 前進
    const mps = state.speed / 3.6;
    state.travel += mps * dt;
    const adv = (state.speed / 3600) * CFG.DIST_SCALE * dt;
    const distBefore = state.dist;
    if (state.phase === 'play') { state.dist += adv; state.pos = state.dist; }
    else state.pos += adv;
    // v9: ランプ中は自車がランプのカーブに沿って横へ動く（目標も一緒に）。合流点を過ぎたら本線のプレイへ
    if (state.ramp) {
      if (state.phase !== 'play') state.ramp = false;
      else {
        const dcx = rampCx(Math.min(0, state.dist)) - rampCx(distBefore);
        p.x += dcx; p.target += dcx;
        if (dt > 0) p.vx += dcx / dt;
        if (state.dist >= 0) endRamp(state, true);
        else {
          const [lo2, hi2] = steerRange(state);
          p.x = clamp(p.x, lo2, hi2); p.target = clamp(p.target, lo2, hi2);
        }
      }
    }

    // v3: 断面の更新。車線の幅が変わる間は、対向車も車線の中の位置を保ったまま一緒に寄る
    const xsec = crossSection(state);
    state.roadHalf = xsec.half;
    if (Math.abs(xsec.laneHalf - lhBefore) > 1e-9 && lhBefore > 0) {
      const f = xsec.laneHalf / lhBefore;
      for (const c of state.cars) { c.x *= f; c.targetX *= f; c.startX *= f; }
    }

    // 対向車
    for (const car of state.cars) updateCar(state, car, dt, rng);
    state.cars = state.cars.filter((c) => c.z > CFG.DESPAWN_Z);

    if (state.phase === 'play' && !state.ramp) { // v9: ランプ中はダメージなし
      if (state.invuln <= 0 && !state.ghost) { // ghost: 確認用（長い連続走行の撮影）。衝突だけ無効、ほかはふつうに進む
        for (const car of state.cars) {
          if (!car.hit && collides(state, car)) { applyHit(state, car); break; }
        }
      }
    }

    // ノード（JCT・ランドマーク）の通過（出現より先に処理する）
    for (let guard = 0; guard < 8 && state.phase === 'play' && state.dist >= state.next.d; guard++) passNode(state);
    if (state.phase === 'play') updateRealDist(state); // v5: 区間ごとの比例配分（衝突後は dist と一緒に止まる）

    // 出現（タイトル画面の背景でも走らせる）。JCT の直前は分岐を読ませるため出さない
    if ((state.phase === 'play' && !state.ramp) || state.phase === 'title') { // v9: ランプ中は対向車を出さない
      state.spawnT -= dt;
      const nearJct = state.phase === 'play' && !!state.jct && state.jct.d - state.dist < CFG.JCT_CALM;
      if (state.spawnT <= 0 && !nearJct) {
        trySpawn(state, rng);
        const iv = spawnInterval(state.realDist, state.hw);
        state.spawnT += iv * (0.7 + rng() * 0.6);
        if (state.spawnT < 0) state.spawnT = 0.05;
      }
    }

    if (state.phase === 'play') {
      // 電光掲示板「逆走車あり 注意」
      if (!state.ramp && state.dist + 0.6 >= state.nextBoard) { // v9: 掲示板も合流してから
        // v3: トンネルの中・坑口のそば・JCT のそば/先には置かない（天井や山に板が埋まらないように）
        let d = state.nextBoard;
        for (let guard = 0; guard < 8; guard++) {
          const t = tunnelSegments(state, d - 1, d + 1).find(([a, b]) => d >= a - CFG.BOARD_TUN_BEFORE && d <= b + CFG.BOARD_TUN_AFTER);
          if (!t) break;
          d = t[1] + CFG.BOARD_TUN_AFTER + 1e-6;
        }
        const bar = state.next.kind === 'jct' || state.next.swap ? state.next.d : Infinity; // v4: 決断点・景色の乗り継ぎ
        if (d > bar - CFG.JCT_CLEAR_BEFORE - 0.05) {
          state.nextBoard = bar + CFG.SWAP_GAP + 0.05; // JCT を過ぎてから
        } else {
          state.boards.push(d);
          state.nextBoard = d + range([CFG.BOARD_MIN, CFG.BOARD_MAX], rng);
        }
      }
      state.boards = state.boards.filter((d) => d > state.dist - 0.05);
      // 後半の騒ぎ
      // v5: realDist（実km）基準
      if (!state.patrol && state.realDist >= CFG.PATROL_KM) { state.patrol = true; state.patrolD = state.dist; emit(state, 'patrol', { real: state.realDist }); }
      if (!state.heli && state.realDist >= CFG.HELI_KM) { state.heli = true; emit(state, 'heli', { real: state.realDist }); }
    }
    return state;
  }

  /** JCT 標識を出すか（残り距離 km、出さないなら null） */
  function jctRemaining(state) {
    if (state.phase !== 'play' || !state.jct) return null;
    const r = state.jct.d - state.dist;
    return r <= CFG.JCT_SIGN_AT ? r : null;
  }
  /** v5: JCT 標識の残り距離（実km）= 次の JCT の累計実km − realDist。出さないなら null */
  function jctRemainingReal(state) {
    const r = jctRemaining(state);
    return r === null ? null : Math.max(0, state.jct.real - realAt(state));
  }

  // ---- v4: 確認用（テスト・?debug）。経路（route）には記録しない ----
  function switchThemeNow(state, hw, d) {
    state.hw = hw;
    state.roadHalf = surfaceHalf(HIGHWAYS[hw]);
    state.xs = { from: hw, to: hw, d0: d };
    state.segs.push({ jd: d - 0.4, hw });
    if (state.segs.length > 4) state.segs.splice(1, state.segs.length - 4);
  }
  /** ノード key（"路線:名前"）から出発し直す。景色はすぐ切り替える */
  function debugTeleport(state, key) {
    skipRamp(state); // v9
    const d = worldPos(state);
    const spec = legFrom(key);
    const real = state.seg ? realAt(state, d) : 0;
    switchThemeNow(state, spec.hw, d);
    state.track = [];
    enterSeg(state, placeSeg(spec, d, real));
    if (state.phase === 'play') updateRealDist(state);
  }
  /** 決断点 key（省略時は、いまの区間から先で最初の決断点）が km 先に来るように、その手前の区間に置き直す */
  function debugNextDecision(state, km, key) {
    skipRamp(state); // v9
    if (!key) {
      let s = state.seg;
      for (let k = 0; k < 60 && !s.decision; k++) s = placeSeg(nextSpec(s), 0, 0);
      key = s.decision;
    }
    if (!DECISIONS[key]) throw new Error('not a decision: ' + key);
    const rk = keyRoute(key);
    const i = ROUTES[rk].nodes.findIndex((n) => n[0] === keyNode(key));
    const spec = i > 0 ? legFrom(rk + ':' + ROUTES[rk].nodes[i - 1][0]) : edgeSeg(Object.keys(EDGES).find((e) => EDGES[e].to === key));
    const d = state.dist, real = realAt(state, d), len = segLen(spec.real), d0 = d + km - len;
    if (spec.hw !== state.hw) switchThemeNow(state, spec.hw, d);
    state.track = state.track.filter((s) => s.d1 <= d0);
    enterSeg(state, placeSeg(spec, d0, Math.max(0, real - ((d - d0) / len) * spec.real)));
    if (state.phase === 'play') updateRealDist(state);
    return key;
  }
  /** 自車の位置を d km へ（分かっている世界＝区間・景色の境目・乗り換え・掲示板ごと平行移動。区間の中の進み具合は変えない） */
  function debugSetDist(state, d) {
    skipRamp(state); // v9
    const delta = d - state.dist;
    state.dist = d; state.pos = d;
    const s = state.seg;
    for (const t of state.track) { t.d0 += delta; t.d1 += delta; }
    state.legStartGame = s.d0;
    if (isFinite(state.patrolD)) state.patrolD += delta;
    for (const g of state.segs) if (isFinite(g.jd)) g.jd += delta;
    if (state.xs) state.xs.d0 += delta;
    state.boards = state.boards.map((b) => b + delta);
    state.nextBoard += delta;
    state.hwStart = s.d0;
    state.next.d = s.d1;
    if (state.jct) state.jct.d = s.d1;
    refreshKnown(state);
    state.nextBoard = Math.max(state.nextBoard, d + 0.3);
    if (state.phase === 'play') updateRealDist(state);
  }

  return {
    CFG, CAR_TYPES, HIGHWAYS, HW_KEYS, SA_NAMES, SA_KP,
    // v4: 路線グラフ
    ROUTES, EDGES, DECISIONS, segLen, legFrom, edgeSeg, optionSeg, nextSpec, placeSeg, keyRoute, keyNode,
    realAt, updateRealDist, nextRemaining, whereNow, tunnelsOf, longTunnelNear, jctRemainingReal,
    debugTeleport, debugNextDecision, debugSetDist,
    clamp, formatKm,
    // v6
    TITLES, titleFor,
    laneHalf, surfaceHalf, playerLimit, laneCenter, laneBoundary, nearestLane, currentLimit,
    playerSpeed, spawnInterval,
    findFreeIntervals, hasSafeGap, carsNear,
    createState, startRun, update, setSteer, trySpawn, makeCar, applyHit, collides, planDodge,
    tunnelSegments, inTunnel, patrolSpots, zOf, jctRemaining,
    // v3
    crossSection, taperK, worldPos, themeAt, inClearZone, groundY,
    sceneryProps, tunnelParts, structureParts, gantryDims, vmsDims, worldParts,
    partBox, boxInCorridor, corridorViolations, VIEW_BEHIND, VIEW_AHEAD,
    // v9: 入口ランプ
    rampCx, rampSlope, rampArrows, rampSigns, rampSamples, rampConflict, rampAudit, mainRailRightAt, rampLeftRailAt, rampRightRailAt,
    steerRange, steerOrigin, viewCenterX, endRamp, skipRamp,
  };
});
