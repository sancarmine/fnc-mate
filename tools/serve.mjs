// 개발용 정적 서버: node tools/serve.mjs [포트] [저장폴더]
// PUT /__save/<이름> 으로 보낸 바이트를 저장폴더에 씀 (엑셀 출력 검증용)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = +(process.argv[2] || 5178);
const saveDir = process.argv[3] || path.join(root, '.devout');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (req.method === 'PUT' && url.startsWith('/__save/')) {
    fs.mkdirSync(saveDir, { recursive: true });
    const name = path.basename(url.slice(8));
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { fs.writeFileSync(path.join(saveDir, name), Buffer.concat(chunks)); res.end('ok ' + path.join(saveDir, name)); });
    return;
  }
  let p = path.join(root, url === '/' ? '/src/index.html' : url);
  if (!p.startsWith(root)) { res.writeHead(403); res.end(); return; }
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(p).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(port, () => console.log(`serving ${root} on http://localhost:${port}`));
