// 単一ファイル index.html を作る: node build.js
//  1. src/game.html で使っている THREE.xxx だけを esbuild で IIFE（グローバル THREE）に束ねる（tree-shaking）
//     → 開発版用に src/vendor/three.min.js にも書き出す
//  2. src/game.html の <script src="vendor/three.min.js"> と <script src="logic.js"> を中身に置き換える
//  3. 外部参照が無いこと・禁止文字列が無いことを確かめる
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src');
const THREE_ENTRY = path.join(ROOT, 'node_modules', 'three', 'build', 'three.module.js');

const html = fs.readFileSync(path.join(SRC, 'game.html'), 'utf8');
const logic = fs.readFileSync(path.join(SRC, 'logic.js'), 'utf8');

const names = [...new Set([...html.matchAll(/\bTHREE\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort();
const entry = `export { ${names.join(', ')} } from ${JSON.stringify(THREE_ENTRY.split(path.sep).join('/'))};`;
const out = esbuild.buildSync({
  stdin: { contents: entry, resolveDir: ROOT, loader: 'js' },
  bundle: true,
  format: 'iife',
  globalName: 'THREE',
  minify: true,
  legalComments: 'none',
  target: ['es2020'],
  write: false,
});
const threeJs = '/* three.js r' + require(path.join(ROOT, 'node_modules', 'three', 'package.json')).version + ' (MIT License, Copyright 2010-2026 three.js authors) */\n' + out.outputFiles[0].text;
fs.mkdirSync(path.join(SRC, 'vendor'), { recursive: true });
fs.writeFileSync(path.join(SRC, 'vendor', 'three.min.js'), threeJs);

const inline = (code) => '<script>\n' + code.replace(/<\/script/gi, '<\\/script') + '\n</script>';
const TAG_THREE = '<script src="vendor/three.min.js"></script>';
const TAG_LOGIC = '<script src="logic.js"></script>';
if (!html.includes(TAG_THREE) || !html.includes(TAG_LOGIC)) throw new Error('script tags not found in src/game.html');
const result = html.replace(TAG_THREE, () => inline(threeJs)).replace(TAG_LOGIC, () => inline(logic));

// 検査
const problems = [];
const banned = '<a' + ' href=';
if (result.includes(banned)) problems.push('contains the banned string ' + banned);
if (/<script[^>]+src=/i.test(result)) problems.push('external <script src>');
if (/<link[^>]+href=/i.test(result)) problems.push('external <link>');
if (/\bimport\s*\(|^\s*import\s/m.test(result.replace(/<script>[\s\S]*?<\/script>/g, (s) => s.replace(/["'`][^"'`\n]*["'`]/g, '')))) problems.push('ES module import');
if (problems.length) { console.error('BUILD FAILED:', problems.join('; ')); process.exit(1); }

fs.writeFileSync(path.join(ROOT, 'index.html'), result);
const kb = (fs.statSync(path.join(ROOT, 'index.html')).size / 1024).toFixed(1);
console.log(`index.html written (${kb} KB, THREE exports: ${names.length})`);
