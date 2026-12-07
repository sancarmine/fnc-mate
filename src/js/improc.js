'use strict';
/* 기본 이미지 처리 함수 모음. 모든 이미지는 행 우선(row-major) 1차원 배열, 길이 w*h. */
const IP = (() => {
  const DX8 = [-1, 1, 0, 0, -1, 1, -1, 1];
  const DY8 = [0, 0, -1, 1, -1, -1, 1, 1];
  const SQRT2 = Math.SQRT2;

  function gaussKernel(sigma) {
    const r = Math.max(1, Math.ceil(sigma * 3));
    const k = new Float32Array(2 * r + 1);
    let s = 0;
    for (let i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k[i + r] = v; s += v; }
    for (let i = 0; i < k.length; i++) k[i] /= s;
    return { k, r };
  }

  /* 분리형 가우시안 블러 (가장자리는 복제) */
  function blur(src, w, h, sigma) {
    const out = new Float32Array(w * h);
    if (!(sigma > 0)) { out.set(src); return out; }
    const { k, r } = gaussKernel(sigma);
    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) {
          let xx = x + i; if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
          acc += src[row + xx] * k[i + r];
        }
        tmp[row + x] = acc;
      }
    }
    const col = new Float32Array(h);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) col[y] = tmp[y * w + x];
      for (let y = 0; y < h; y++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) {
          let yy = y + i; if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
          acc += col[yy] * k[i + r];
        }
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  /* 정렬된 표본(최대 maxN개) */
  function sortedSample(data, mask, maxN = 250000) {
    const n = data.length;
    let cnt = 0;
    if (mask) { for (let i = 0; i < n; i++) if (mask[i]) cnt++; } else cnt = n;
    const step = Math.max(1, Math.floor(cnt / maxN));
    const out = new Float32Array(Math.ceil(cnt / step) + 1);
    let j = 0, c = 0;
    for (let i = 0; i < n; i++) {
      if (mask && !mask[i]) continue;
      if (c++ % step === 0) out[j++] = data[i];
    }
    return out.subarray(0, j).sort();
  }

  function pct(sorted, p) {
    if (!sorted.length) return 0;
    const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
    return sorted[i];
  }

  /* 오츠 임계값 */
  function otsu(data, mask) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < data.length; i++) {
      if (mask && !mask[i]) continue;
      const v = data[i]; if (v < lo) lo = v; if (v > hi) hi = v;
    }
    if (!(hi > lo)) return lo;
    const bins = 256, hist = new Float64Array(bins), sc = (bins - 1) / (hi - lo);
    let total = 0;
    for (let i = 0; i < data.length; i++) {
      if (mask && !mask[i]) continue;
      hist[Math.round((data[i] - lo) * sc)]++; total++;
    }
    let sum = 0; for (let i = 0; i < bins; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = -1, th = 0;
    for (let i = 0; i < bins; i++) {
      wB += hist[i]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; th = i; }
    }
    return lo + (th + 0.5) / sc;
  }

  /* 8-연결 성분 라벨링 */
  function label(mask, w, h) {
    const n = w * h, lab = new Int32Array(n), stack = new Int32Array(n);
    let count = 0;
    for (let p = 0; p < n; p++) {
      if (!mask[p] || lab[p]) continue;
      count++; lab[p] = count;
      let sp = 0; stack[sp++] = p;
      while (sp) {
        const q = stack[--sp];
        const x = q % w, y = (q - x) / w;
        const x0 = x > 0 ? x - 1 : x, x1 = x < w - 1 ? x + 1 : x;
        const y0 = y > 0 ? y - 1 : y, y1 = y < h - 1 ? y + 1 : y;
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const r = yy * w + xx;
            if (mask[r] && !lab[r]) { lab[r] = count; stack[sp++] = r; }
          }
        }
      }
    }
    return { lab, count };
  }

  function areas(lab, count) {
    const a = new Int32Array(count + 1);
    for (let i = 0; i < lab.length; i++) if (lab[i] > 0) a[lab[i]]++;
    return a;
  }

  /* 구멍 메우기 (maxHole 이하 크기의 구멍만) */
  function fillHoles(mask, w, h, maxHole = Infinity) {
    const n = w * h, out = Uint8Array.from(mask), seen = new Uint8Array(n), stack = new Int32Array(n);
    let sp = 0;
    const push = (p) => { if (!out[p] && !seen[p]) { seen[p] = 1; stack[sp++] = p; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const q = stack[--sp], x = q % w, y = (q - x) / w;
      if (x > 0) push(q - 1); if (x < w - 1) push(q + 1);
      if (y > 0) push(q - w); if (y < h - 1) push(q + w);
    }
    if (maxHole === Infinity) {
      for (let p = 0; p < n; p++) if (!out[p] && !seen[p]) out[p] = 1;
      return out;
    }
    const hole = new Uint8Array(n);
    for (let p = 0; p < n; p++) if (!out[p] && !seen[p]) hole[p] = 1;
    const { lab, count } = label(hole, w, h);
    const a = areas(lab, count);
    for (let p = 0; p < n; p++) if (lab[p] && a[lab[p]] <= maxHole) out[p] = 1;
    return out;
  }

  /* minArea 미만 덩어리 제거 */
  function removeSmall(mask, w, h, minArea) {
    const { lab, count } = label(mask, w, h);
    const a = areas(lab, count);
    const out = new Uint8Array(w * h);
    for (let p = 0; p < out.length; p++) if (lab[p] && a[lab[p]] >= minArea) out[p] = 1;
    return out;
  }

  /* 유클리드 거리 변환: mask 안 픽셀에서 가장 가까운 mask 밖 픽셀까지 거리 (Felzenszwalb) */
  function edt(mask, w, h) {
    const INF = 1e20, m = Math.max(w, h);
    const f = new Float64Array(m), d = new Float64Array(m), v = new Int32Array(m), z = new Float64Array(m + 1);
    const tmp = new Float64Array(w * h);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) f[y] = mask[y * w + x] ? INF : 0;
      dt1d(f, h, d, v, z);
      for (let y = 0; y < h; y++) tmp[y * w + x] = d[y];
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) f[x] = tmp[row + x];
      dt1d(f, w, d, v, z);
      for (let x = 0; x < w; x++) out[row + x] = Math.sqrt(Math.min(d[x], 1e12));
    }
    return out;
  }
  function dt1d(f, n, d, v, z) {
    let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  }

  /* 정사각형 창 최대값 필터 */
  function maxFilter(src, w, h, r) {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let m = -Infinity;
        const a = x - r < 0 ? 0 : x - r, b = x + r >= w ? w - 1 : x + r;
        for (let i = a; i <= b; i++) { const v = src[row + i]; if (v > m) m = v; }
        tmp[row + x] = m;
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        let m = -Infinity;
        const a = y - r < 0 ? 0 : y - r, b = y + r >= h ? h - 1 : y + r;
        for (let i = a; i <= b; i++) { const v = tmp[i * w + x]; if (v > m) m = v; }
        out[y * w + x] = m;
      }
    }
    return out;
  }

  /* 최소 힙 */
  class Heap {
    constructor(cap = 1 << 16) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.n = 0; this.lastKey = 0; }
    push(key, val) {
      if (this.n === this.k.length) this.grow();
      const k = this.k, v = this.v;
      let i = this.n++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (k[p] <= key) break;
        k[i] = k[p]; v[i] = v[p]; i = p;
      }
      k[i] = key; v[i] = val;
    }
    pop() {
      const k = this.k, v = this.v;
      const top = v[0]; this.lastKey = k[0];
      const n = --this.n;
      if (n > 0) {
        const key = k[n], val = v[n];
        let i = 0;
        for (;;) {
          let c = 2 * i + 1; if (c >= n) break;
          if (c + 1 < n && k[c + 1] < k[c]) c++;
          if (k[c] >= key) break;
          k[i] = k[c]; v[i] = v[c]; i = c;
        }
        k[i] = key; v[i] = val;
      }
      return top;
    }
    grow() {
      const nk = new Float64Array(this.k.length * 2); nk.set(this.k); this.k = nk;
      const nv = new Int32Array(this.v.length * 2); nv.set(this.v); this.v = nv;
    }
  }

  /* 마커 기반 워터셰드: mask 안에서 elev가 낮은 곳부터 채움 */
  function watershed(elev, markers, mask, w, h) {
    const n = w * h, lab = Int32Array.from(markers), queued = new Uint8Array(n), pend = new Int32Array(n);
    const heap = new Heap();
    const visit = (p, l) => {
      const x = p % w, y = (p - x) / w;
      for (let k = 0; k < 8; k++) {
        const xx = x + DX8[k], yy = y + DY8[k];
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (!mask[q] || lab[q] || queued[q]) continue;
        queued[q] = 1; pend[q] = l; heap.push(elev[q], q);
      }
    };
    for (let p = 0; p < n; p++) if (lab[p]) visit(p, lab[p]);
    while (heap.n) {
      const q = heap.pop();
      if (lab[q]) continue;
      lab[q] = pend[q];
      visit(q, lab[q]);
    }
    return lab;
  }

  /* 라벨을 allowed 영역 안에서 maxDist까지 확장 (측지 거리, 다익스트라). dist = 원래 라벨 경계로부터 거리 */
  function expand(labels, allowed, w, h, maxDist) {
    const n = w * h, lab = Int32Array.from(labels), dist = new Float32Array(n).fill(Infinity);
    const heap = new Heap();
    for (let p = 0; p < n; p++) {
      if (!lab[p]) continue;
      dist[p] = 0;
      const x = p % w, y = (p - x) / w;
      if ((x > 0 && lab[p - 1] !== lab[p]) || (x < w - 1 && lab[p + 1] !== lab[p]) ||
          (y > 0 && lab[p - w] !== lab[p]) || (y < h - 1 && lab[p + w] !== lab[p])) heap.push(0, p);
    }
    while (heap.n) {
      const p = heap.pop(), d = heap.lastKey;
      if (d > dist[p]) continue;
      const x = p % w, y = (p - x) / w, l = lab[p];
      for (let k = 0; k < 8; k++) {
        const xx = x + DX8[k], yy = y + DY8[k];
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (!allowed[q]) continue;
        const nd = d + (k < 4 ? 1 : SQRT2);
        if (nd < dist[q] && nd <= maxDist) { dist[q] = nd; lab[q] = l; heap.push(nd, q); }
      }
    }
    return { lab, dist };
  }

  /* 라벨 경계 픽셀(라벨 안쪽). thick=true면 2픽셀 두께 */
  function boundaries(lab, w, h, thick) {
    const n = w * h, b = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x, l = lab[p];
        if (!l) continue;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
            lab[p - 1] !== l || lab[p + 1] !== l || lab[p - w] !== l || lab[p + w] !== l) b[p] = 1;
      }
    }
    if (!thick) return b;
    const out = Uint8Array.from(b);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x, l = lab[p];
        if (!l || b[p]) continue;
        if ((b[p - 1] && lab[p - 1] === l) || (b[p + 1] && lab[p + 1] === l) ||
            (b[p - w] && lab[p - w] === l) || (b[p + w] && lab[p + w] === l)) out[p] = 1;
      }
    }
    return out;
  }

  /* 채널을 (dx,dy)만큼 옮겨 기준 좌표계로 가져옴: out(x,y) = src(x+dx, y+dy) */
  function shiftImage(src, w, h, dx, dy, fill = 0) {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const sy = y + dy, row = y * w;
      if (sy < 0 || sy >= h) { out.fill(fill, row, row + w); continue; }
      const srow = sy * w;
      for (let x = 0; x < w; x++) {
        const sx = x + dx;
        out[row + x] = (sx < 0 || sx >= w) ? fill : src[srow + sx];
      }
    }
    return out;
  }

  /* 위치 맞춘 뒤 겹치는 영역 표시 */
  function markValid(valid, w, h, dx, dy) {
    for (let y = 0; y < h; y++) {
      const sy = y + dy, row = y * w;
      if (sy < 0 || sy >= h) { valid.fill(0, row, row + w); continue; }
      for (let x = 0; x < w; x++) { const sx = x + dx; if (sx < 0 || sx >= w) valid[row + x] = 0; }
    }
  }

  function median(arr) {
    if (!arr.length) return NaN;
    const s = Float64Array.from(arr).sort();
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  return { blur, sortedSample, pct, otsu, label, areas, fillHoles, removeSmall, edt, maxFilter, Heap,
           watershed, expand, boundaries, shiftImage, markValid, median, DX8, DY8 };
})();
