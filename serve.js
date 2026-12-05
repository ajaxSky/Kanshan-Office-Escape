// 看山职场大逃杀 — 本地开发服务器（零依赖）
//
//   node serve.js          # 监听 8765
//   node serve.js 9000     # 指定端口
//
// 为什么不直接用 python -m http.server：
//   它只发 Last-Modified，浏览器会按启发式规则把 js/*.js 缓存数小时，
//   于是「改了代码刷新却没变化」。index.html 里的 no-cache meta 只作用于文档本身，
//   管不到 JS 子资源。本服务器对 js/html/css/json 统一加 no-store。
//
// 只是开发便利工具；游戏本身在任意静态服务器下都能跑（双击 index.html 不行，
// 因为用了 ES Module + fetch 加载模型，需要 http(s) 协议）。
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = Number(process.argv[2]) || 8765;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
};

http.createServer((req, res) => {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  // 阻止路径穿越
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 ' + rel);
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const head = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    // 代码类资源一律不缓存，改了立刻生效
    if (['.js', '.mjs', '.html', '.css', '.json'].includes(ext)) {
      head['Cache-Control'] = 'no-store, must-revalidate';
      head['Pragma'] = 'no-cache';
      head['Expires'] = '0';
    } else {
      head['Cache-Control'] = 'public, max-age=3600';
    }
    res.writeHead(200, head);
    fs.createReadStream(file).pipe(res);
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log('看山职场大逃杀 → http://127.0.0.1:' + PORT + '/index.html');
  console.log('（js/html/css 已禁用缓存；调试入口：?debug / ?enemy=legacy）');
});
