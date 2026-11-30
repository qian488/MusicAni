'use strict';
// 把前端文件同步到 web/ 供 Tauri 使用（单一来源，避免两套代码分叉）
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'web');

const files = ['index.html', 'styles.css'];
const srcFiles = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.js'));

fs.mkdirSync(path.join(out, 'src'), { recursive: true });
for (const f of files) {
  fs.copyFileSync(path.join(root, f), path.join(out, f));
}
for (const f of srcFiles) {
  fs.copyFileSync(path.join(root, 'src', f), path.join(out, 'src', f));
}

// 注入 Tauri 适配层：复制 index.html 时把 preload 脚本换成 tauri-api.js
const htmlPath = path.join(out, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');
const marker = '<script src="src/pitch-detector.js"></script>';
if (!html.includes('src/tauri-api.js')) {
  html = html.replace(marker, '<script src="src/tauri-api.js"></script>\n  ' + marker);
  fs.writeFileSync(htmlPath, html);
}
// tauri-api.js 由同步脚本单独生成（见下方）
fs.writeFileSync(
  path.join(out, 'src', 'tauri-api.js'),
  fs.readFileSync(path.join(root, 'src', 'tauri-api.js'), 'utf8')
);

console.log(`前端已同步到 web/（${files.length + srcFiles.length + 1} 个文件）`);
