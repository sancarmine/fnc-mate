// 빌드: node build.mjs
//  1) src/ 의 HTML·CSS·JS를 한 파일로 합쳐 dist/FncMate.html
//  2) 아이콘을 만들고, 윈도우 기본 C# 컴파일러(csc)로 dist/FncMate.exe 생성
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, 'src'), dist = path.join(root, 'dist'), work = path.join(root, 'build');
fs.mkdirSync(dist, { recursive: true });
fs.mkdirSync(work, { recursive: true });

/* 1) HTML 한 파일로 */
let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, f) => `<style>\n${fs.readFileSync(path.join(src, f), 'utf8')}\n</style>`);
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, f) => {
  const js = fs.readFileSync(path.join(src, f), 'utf8').replace(/<\/script/gi, '<\\/script');
  return `<script>\n/* ${f} */\n${js}\n</script>`;
});
html = html.replace(/(<img\b[^>]*\bsrc=")(img\/[^"]+)"/g, (_, pre, f) => {
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp' }[path.extname(f).toLowerCase()];
  return `${pre}data:${mime};base64,${fs.readFileSync(path.join(src, f)).toString('base64')}"`;
});
if (/<script src=|<link rel="stylesheet"|<img\b[^>]*\bsrc="img\//.test(html)) throw new Error('인라인되지 않은 파일이 남아 있어요');
const htmlOut = path.join(dist, 'FncMate.html');
fs.writeFileSync(htmlOut, html);
console.log('HTML  ', htmlOut, (fs.statSync(htmlOut).size / 1024).toFixed(0) + ' KB');

/* 읽어주세요.txt 맨 아래 "만든 곳" 칸을 src/js/credit.js 내용으로 맞춤 */
const CREDIT = new Function(`${fs.readFileSync(path.join(src, 'js', 'credit.js'), 'utf8')}\nreturn CREDIT;`)();
const readme = path.join(dist, '읽어주세요.txt');
if (fs.existsSync(readme)) {
  let t = fs.readFileSync(readme, 'utf8');
  const nl = t.includes('\r\n') ? '\r\n' : '\n';
  const i = t.indexOf('■ 만든 곳');
  t = (i >= 0 ? t.slice(0, i) : t).replace(/\s+$/, '') + nl + nl;
  const contacts = CREDIT.contacts ? CREDIT.contacts() : [];
  t += ['■ 만든 곳', `  ${CREDIT.name}`,
    ...contacts.map((x) => `  기술문의: ${x.text}${x.url && !x.url.startsWith('mailto:') ? ` (${x.url})` : ''}`)].join(nl) + nl;
  fs.writeFileSync(readme, t);
  console.log('README', readme, contacts.length ? `(기술문의 ${contacts.length}개)` : '(기술문의 비어 있음)');
}

/* 2) 아이콘 (PNG를 담은 ICO) */
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function iconPixel(size) {
  const ss = 4;
  return (x, y) => {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
      const u = ((x + (i + 0.5) / ss) / size) * 32, v = ((y + (j + 0.5) / ss) / size) * 32;
      let pr = 0, pg = 0, pb = 0, pa = 0;
      if (((u - 16) / 14.5) ** 2 + ((v - 16) / 11.5) ** 2 <= 1) { pr = 182; pg = 0; pb = 5; pa = 1; }
      const dn = Math.hypot(u - 15, v - 16);
      if (dn <= 7.2 && dn > 6) { pr = 255; pg = 255; pb = 255; pa = 1; }
      else if (dn <= 6) { pr = 47; pg = 111; pb = 228; pa = 1; }
      r += pr * pa; g += pg * pa; b += pb * pa; a += pa;
    }
    const n = ss * ss;
    return a ? [r / a, g / a, b / a, (a / n) * 255] : [0, 0, 0, 0];
  };
}
const sizes = [16, 32, 48, 256];
const pngs = sizes.map((s) => png(s, iconPixel(s)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let off = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head[e] = s === 256 ? 0 : s; head[e + 1] = s === 256 ? 0 : s; head[e + 2] = 0; head[e + 3] = 0;
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(off, e + 12);
  off += pngs[i].length;
});
const ico = path.join(work, 'icon.ico');
fs.writeFileSync(ico, Buffer.concat([head, ...pngs]));

/* 3) exe */
const csc = ['Framework64', 'Framework'].map((f) => path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find((p) => fs.existsSync(p));
if (!csc) { console.log('csc.exe를 찾지 못해 exe는 건너뜀'); process.exit(0); }
const exeOut = path.join(dist, 'FncMate.exe');
execFileSync(csc, ['/nologo', '/target:winexe', '/codepage:65001', '/optimize+', `/out:${exeOut}`, `/win32icon:${ico}`,
  `/resource:${htmlOut},FncMate.html`, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', path.join(root, 'launcher', 'Launcher.cs')], { stdio: 'inherit' });
console.log('EXE   ', exeOut, (fs.statSync(exeOut).size / 1024).toFixed(0) + ' KB');
