'use strict';
/* 사진 파일 읽기: JPG/PNG/BMP(브라우저 내장) + TIFF(8/16/32비트, 무압축/LZW/PackBits/Deflate, 여러 페이지) */
const ImageIO = (() => {
  /* ---------- TIFF ---------- */
  const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

  function readValues(dv, o, type, count, le) {
    const out = [], lim = Math.min(count, 1 << 20);
    for (let i = 0; i < lim; i++) {
      switch (type) {
        case 1: case 2: case 7: out.push(dv.getUint8(o + i)); break;
        case 6: out.push(dv.getInt8(o + i)); break;
        case 3: out.push(dv.getUint16(o + i * 2, le)); break;
        case 8: out.push(dv.getInt16(o + i * 2, le)); break;
        case 4: out.push(dv.getUint32(o + i * 4, le)); break;
        case 9: out.push(dv.getInt32(o + i * 4, le)); break;
        case 5: out.push(dv.getUint32(o + i * 8, le) / (dv.getUint32(o + i * 8 + 4, le) || 1)); break;
        case 11: out.push(dv.getFloat32(o + i * 4, le)); break;
        case 12: out.push(dv.getFloat64(o + i * 8, le)); break;
        default: out.push(0);
      }
    }
    return out;
  }

  function readIFDs(buf) {
    const dv = new DataView(buf);
    const bo = dv.getUint16(0);
    let le;
    if (bo === 0x4949) le = true; else if (bo === 0x4D4D) le = false; else throw new Error('TIFF 파일이 아니에요');
    const magic = dv.getUint16(2, le);
    if (magic === 43) throw new Error('BigTIFF는 지원하지 않아요. Fiji에서 일반 TIFF로 다시 저장해 주세요.');
    if (magic !== 42) throw new Error('TIFF 파일이 아니에요');
    let off = dv.getUint32(4, le);
    const ifds = [], seen = new Set();
    while (off && off < buf.byteLength && !seen.has(off) && ifds.length < 64) {
      seen.add(off);
      const n = dv.getUint16(off, le), tags = {};
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12;
        const tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le);
        const size = (TYPE_SIZE[type] || 1) * count;
        const vo = size <= 4 ? e + 8 : dv.getUint32(e + 8, le);
        if (vo + size > buf.byteLength) continue;
        tags[tag] = readValues(dv, vo, type, count, le);
      }
      ifds.push(tags);
      off = dv.getUint32(off + 2 + n * 12, le);
    }
    return { ifds, le };
  }

  function lzwDecode(data, expected) {
    const out = new Uint8Array(expected);
    let op = 0, bitPos = 0, codeLen = 9, next = 258, old = null;
    const nbits = data.length * 8;
    let table = new Array(4096);
    const reset = () => { for (let i = 0; i < 256; i++) table[i] = Uint8Array.of(i); next = 258; codeLen = 9; };
    reset();
    const readCode = () => {
      if (bitPos + codeLen > nbits) return 257;
      let code = 0;
      for (let i = 0; i < codeLen; i++) {
        const b = bitPos + i;
        code = (code << 1) | ((data[b >> 3] >> (7 - (b & 7))) & 1);
      }
      bitPos += codeLen;
      return code;
    };
    const concat = (a, b0) => { const r = new Uint8Array(a.length + 1); r.set(a); r[a.length] = b0; return r; };
    for (;;) {
      const code = readCode();
      if (code === 257) break;
      if (code === 256) { reset(); old = null; continue; }
      let entry;
      if (old === null) entry = table[code];
      else if (code < next && table[code]) { entry = table[code]; if (next < 4096) table[next++] = concat(old, entry[0]); }
      else { entry = concat(old, old[0]); if (next < 4096) table[next++] = entry; }
      if (!entry) break;
      for (let i = 0; i < entry.length && op < expected; i++) out[op++] = entry[i];
      old = entry;
      if (next >= (1 << codeLen) - 1 && codeLen < 12) codeLen++;
      if (op >= expected) break;
    }
    return out;
  }

  function packbitsDecode(src, expected) {
    const out = new Uint8Array(expected);
    let i = 0, o = 0;
    while (i < src.length && o < expected) {
      let n = src[i++]; if (n > 127) n -= 256;
      if (n >= 0) { for (let k = 0; k <= n && o < expected; k++) out[o++] = src[i++]; }
      else if (n !== -128) { const b = src[i++]; for (let k = 0; k < 1 - n && o < expected; k++) out[o++] = b; }
    }
    return out;
  }

  async function inflate(raw) {
    if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 Deflate TIFF를 열 수 없어요');
    const ds = new DecompressionStream('deflate');
    const stream = new Blob([raw]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function decodeTiffPage(buf, t, le) {
    const g = (tag, d) => (t[tag] ? t[tag][0] : d);
    const w = g(256), h = g(257);
    if (!w || !h) throw new Error('TIFF 크기 정보가 없어요');
    const bps = g(258, 1), comp = g(259, 1), spp = g(277, 1), planar = g(284, 1), pred = g(317, 1), fmt = g(339, 1);
    if (t[322]) throw new Error('타일 방식 TIFF는 지원하지 않아요. Fiji에서 다시 저장해 주세요.');
    if (![8, 16, 32].includes(bps)) throw new Error(bps + '비트 TIFF는 지원하지 않아요');
    if (spp > 1 && planar !== 1) throw new Error('채널이 분리 저장된 TIFF는 지원하지 않아요');
    const offs = t[273], counts = t[279];
    if (!offs || !counts) throw new Error('TIFF 데이터 위치 정보가 없어요');
    const rps = g(278, h), B = bps / 8, rowBytes = w * spp * B;
    const bytes = new Uint8Array(rowBytes * h);
    let pos = 0;
    for (let s = 0; s < offs.length && pos < bytes.length; s++) {
      const raw = new Uint8Array(buf, offs[s], Math.min(counts[s], buf.byteLength - offs[s]));
      const rows = Math.min(rps, h - s * rps), need = rows * rowBytes;
      let dec;
      if (comp === 1) dec = raw;
      else if (comp === 5) dec = lzwDecode(raw, need);
      else if (comp === 32773) dec = packbitsDecode(raw, need);
      else if (comp === 8 || comp === 32946) dec = await inflate(raw);
      else throw new Error('지원하지 않는 TIFF 압축 방식이에요(' + comp + ')');
      bytes.set(dec.subarray(0, Math.min(need, dec.length, bytes.length - pos)), pos);
      pos += need;
    }
    const n = w * h * spp, dv = new DataView(bytes.buffer);
    let vals;
    if (bps === 8) vals = bytes.subarray(0, n);
    else if (bps === 16) { vals = new Uint16Array(n); for (let i = 0; i < n; i++) vals[i] = dv.getUint16(i * 2, le); }
    else if (fmt === 3) { vals = new Float32Array(n); for (let i = 0; i < n; i++) vals[i] = dv.getFloat32(i * 4, le); }
    else { vals = new Float32Array(n); for (let i = 0; i < n; i++) vals[i] = dv.getUint32(i * 4, le); }
    if (pred === 2 && bps !== 32) {
      const mod = bps === 8 ? 256 : 65536;
      for (let y = 0; y < h; y++) {
        const o = y * w * spp;
        for (let i = spp; i < w * spp; i++) vals[o + i] = (vals[o + i] + vals[o + i - spp]) % mod;
      }
    }
    const photometric = g(262, 1);
    return { w, h, spp, bps, vals, invert: photometric === 0 };
  }

  async function decodeTiff(buf, name) {
    const { ifds, le } = readIFDs(buf);
    const pages = [];
    for (let i = 0; i < ifds.length; i++) {
      const t = ifds[i];
      if (t[254] && (t[254][0] & 1)) continue; // 미리보기용 축소 이미지 건너뜀
      const p = await decodeTiffPage(buf, t, le);
      pages.push(p);
    }
    if (!pages.length) throw new Error('TIFF 안에 이미지가 없어요');
    const out = [];
    pages.forEach((p, i) => {
      const nm = pages.length > 1 ? `${name} [${i + 1}/${pages.length}]` : name;
      if (p.spp >= 3) {
        out.push(fromRGB(nm, p.w, p.h, (k, c) => p.vals[k * p.spp + c], p.bps === 8 ? 255 : p.bps === 16 ? 65535 : null, 'tif'));
      } else {
        let g = p.vals;
        if (p.spp > 1) { g = new p.vals.constructor(p.w * p.h); for (let k = 0; k < g.length; k++) g[k] = p.vals[k * p.spp]; }
        let maxVal = p.bps === 8 ? 255 : 65535;
        if (p.bps === 32) {
          let mx = 0; for (let k = 0; k < g.length; k++) if (g[k] > mx) mx = g[k];
          maxVal = mx || 1;
        } else if (p.bps === 16) {
          let mx = 0; for (let k = 0; k < g.length; k++) if (g[k] > mx) mx = g[k];
          // 12비트 카메라 등: 실제 최대값으로 포화 판정 기준을 잡음
          maxVal = mx <= 4095 ? 4095 : mx <= 16383 ? 16383 : 65535;
        }
        if (p.invert) { const top = p.bps === 8 ? 255 : 65535; const c = new g.constructor(g.length); for (let k = 0; k < g.length; k++) c[k] = top - g[k]; g = c; }
        out.push(fromGray(nm, p.w, p.h, g instanceof Float32Array ? g : (g instanceof Uint8Array ? Uint8Array.from(g) : g), maxVal, 'tif', p.bps));
      }
    });
    return out;
  }

  /* ---------- 공통 형식 ---------- */
  let uid = 0;
  function fromGray(name, w, h, gray, maxVal, fmt, bits = 8) {
    return finish({ id: 'img' + (++uid), name, w, h, fmt, bits, maxVal, isColor: false, fluor: gray, phase: gray });
  }

  function fromRGB(name, w, h, get, maxVal, fmt) {
    const n = w * h;
    const big = maxVal && maxVal > 255;
    const T = big || !maxVal ? (maxVal ? Uint16Array : Float32Array) : Uint8Array;
    const mx = new T(n), mean = new T(n);
    let sr = 0, sg = 0, sb = 0, cnt = 0, gray = true, top = 0;
    const tol = (maxVal || 255) * 0.03;
    for (let k = 0; k < n; k++) {
      const r = get(k, 0), g = get(k, 1), b = get(k, 2);
      const m = r > g ? (r > b ? r : b) : (g > b ? g : b);
      mx[k] = m; mean[k] = (r + g + b) / 3;
      if (m > top) top = m;
      if (gray && (Math.abs(r - g) > tol || Math.abs(g - b) > tol || Math.abs(r - b) > tol)) gray = false;
    }
    // 밝은 픽셀 기준으로 주된 색 판단
    const th = top * 0.25;
    for (let k = 0; k < n; k += 3) {
      if (mx[k] < th) continue;
      sr += get(k, 0); sg += get(k, 1); sb += get(k, 2); cnt++;
    }
    let color = 'gray';
    if (!gray && cnt) {
      sr /= cnt; sg /= cnt; sb /= cnt;
      const m = Math.max(sr, sg, sb), s = Math.min(sr, sg, sb);
      if (m - s > m * 0.15) color = sb === m ? 'blue' : sr === m ? (sb > sr * 0.6 ? 'magenta' : 'red') : 'green';
    }
    const img = { id: 'img' + (++uid), name, w, h, fmt, bits: big ? 16 : 8, maxVal: maxVal || top || 1,
                  isColor: color !== 'gray', fluor: color === 'gray' ? mean : mx, phase: mean };
    img.merged = !gray && looksMerged(n, get, top);
    return finish(img, color);
  }

  /* 여러 채널을 겹친(merge) 사진인지 판단.
     - 형광 한 채널을 색으로 저장한 사진: 색이 밝기에 따라 정해짐(빨강 LUT는 늘 빨강, Fire LUT도 밝기마다 한 색)
     - 겹친 사진: 같은 밝기인데 어떤 곳은 파랑, 어떤 곳은 자홍처럼 색이 제각각이거나,
       옅은 밝은 바탕(위상차) 위에 진한 색이 얹혀 있음 */
  function looksMerged(n, get, top) {
    const B = 32, cx = new Float64Array(B), cy = new Float64Array(B), cnt = new Float64Array(B);
    const step = Math.max(1, Math.floor(n / 200000));
    let total = 0, colorful = 0, paleBright = 0;
    for (let k = 0; k < n; k += step) {
      total++;
      const r = get(k, 0), g = get(k, 1), b = get(k, 2);
      const m = Math.max(r, g, b), s = Math.min(r, g, b);
      if (m >= top * 0.2 && m - s > m * 0.4) {
        colorful++;
        const d = m - s;
        let hue = m === r ? ((g - b) / d) % 6 : m === g ? (b - r) / d + 2 : (r - g) / d + 4;
        if (hue < 0) hue += 6;
        const a = hue * Math.PI / 3, bi = Math.min(B - 1, Math.floor((m / top) * B));
        cx[bi] += Math.cos(a); cy[bi] += Math.sin(a); cnt[bi]++;
      } else if (m >= top * 0.15) paleBright++;
    }
    if (!total) return false;
    if (colorful > total * 0.005 && paleBright > total * 0.3) return true;
    if (colorful < total * 0.003) return false;
    // 밝기 구간마다 색상각이 얼마나 흩어졌는지(원형 표준편차, 도)의 가중 평균
    let ws = 0, ss = 0;
    for (let i = 0; i < B; i++) {
      if (cnt[i] < 30) continue;
      const R = Math.min(1, Math.hypot(cx[i], cy[i]) / cnt[i]);
      ss += Math.sqrt(-2 * Math.log(Math.max(1e-9, R))) * (180 / Math.PI) * cnt[i];
      ws += cnt[i];
    }
    return ws > 0 && ss / ws > 6; // 한 채널 사진은 1° 안팎(Fire LUT도 5° 미만), 겹친 사진은 8° 이상
  }

  function finish(img, color) {
    const s = IP.sortedSample(img.fluor, null, 60000);
    const p50 = IP.pct(s, 50), p99 = IP.pct(s, 99.5);
    img.color = color || 'gray';
    img.darkBg = p50 < 0.25 * (p99 || 1);
    img.stats = { p50, p99 };
    img.merged = !!img.merged;
    // 같은 사진을 또 넣었는지 알아보는 지문(크기 + 픽셀 표본)
    const n = img.w * img.h, step = Math.max(1, Math.floor(n / 16384));
    let hsh = 2166136261 >>> 0;
    for (let k = 0; k < n; k += step) {
      hsh = Math.imul(hsh ^ (Math.round(img.fluor[k] * 8) & 0xffffff), 16777619) >>> 0;
      hsh = Math.imul(hsh ^ (Math.round(img.phase[k] * 8) & 0xffffff), 16777619) >>> 0;
    }
    img.fp = `${img.w}x${img.h}:${hsh.toString(16)}`;
    return img;
  }

  async function decodeBrowser(file) {
    const bmp = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    bmp.close && bmp.close();
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    return [fromRGB(file.name, c.width, c.height, (k, ch) => d[k * 4 + ch], 255, ext === 'jpeg' ? 'jpg' : ext)];
  }

  async function decodeFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'tif' || ext === 'tiff') return decodeTiff(await file.arrayBuffer(), file.name);
    if (['czi', 'nd2', 'lif', 'oib', 'oif', 'vsi', 'lsm', 'ims'].includes(ext)) {
      throw new Error('현미경 전용 파일 형식이에요. Fiji에서 열어 TIFF로 저장(File > Save As > Tiff)한 뒤 넣어 주세요.');
    }
    return decodeBrowser(file);
  }

  return { decodeFile };
})();
