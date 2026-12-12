// v6: 結果画面の称号 titleFor(dist) の境界値テスト: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const L = require(path.join(__dirname, '..', 'src', 'logic.js'));

// V6_NOTES.md の表そのまま（境界は「未満」）
const CASES = [
  [0, '逆走初心者'],
  [14.9, '逆走初心者'],
  [15.0, '逆走にわか'],
  [29.9, '逆走にわか'],
  [30.0, '逆走中級'],
  [44.9, '逆走中級'],
  [45.0, '逆走ベテラン'],
  [59.9, '逆走ベテラン'],
  [60.0, '一流の逆走者'],
  [69.9, '一流の逆走者'],
  [70.0, '超一流の逆走者'],
  [79.9, '超一流の逆走者'],
  [80.0, '逆走の天才'],
  [89.9, '逆走の天才'],
  [90.0, '伝説の逆走者'],
  [99.9, '伝説の逆走者'],
  [100.0, '逆走の神'],
  [199.9, '逆走の神'],
  [200.0, 'AI逆走者'],
  [250, 'AI逆走者'],
];

test('v6: titleFor の境界値（0〜250km の20点）が表どおり', () => {
  for (const [d, want] of CASES) assert.equal(L.titleFor(d), want, `${d}km`);
});

test('v6: 境界は「未満」— 境界のわずか手前は下の称号、ちょうどは上の称号', () => {
  const bounds = [15, 30, 45, 60, 70, 80, 90, 100, 200];
  for (const b of bounds) {
    assert.notEqual(L.titleFor(b - 1e-9), L.titleFor(b), `${b}km`);
    assert.equal(L.titleFor(b - 1e-9), L.titleFor(b - 0.1), `${b}km の直前`);
  }
});

test('v6: 称号は10種・重複なし、距離に対して単調（表の順に進む）', () => {
  const names = L.TITLES.map((t) => t[1]);
  assert.equal(names.length, 10);
  assert.equal(new Set(names).size, 10);
  let idx = 0;
  for (let d = 0; d <= 300; d += 0.1) {
    const k = names.indexOf(L.titleFor(Math.round(d * 10) / 10));
    assert.ok(k >= idx, `${d}km`);
    idx = k;
  }
  assert.equal(idx, 9);
});

test('v6: 純粋関数 — 同じ入力に同じ出力、状態を持たない', () => {
  const a = CASES.map(([d]) => L.titleFor(d));
  const b = CASES.map(([d]) => L.titleFor(d));
  assert.deepEqual(a, b);
  assert.equal(L.titleFor(1e6), 'AI逆走者');
});
