'use strict';
/* 채널 위치 맞추기: 축소 이미지에서 FFT 상호상관으로 대략 위치를 찾고, 원본 해상도에서 NCC로 다듬음.
   결과 (dx,dy): 움직일 채널의 (x+dx, y+dy) 픽셀이 기준(DAPI)의 (x,y)와 같은 곳. */
const Align = (() => {
  function fft1d(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
      const wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let j = 0; j < half; j++) {
          const a = i + j, b = a + half;
          const vr = re[b] * cr - im[b] * ci, vi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - vr; im[b] = im[a] - vi;
          re[a] += vr; im[a] += vi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  function fft2d(re, im, W, H, inverse) {
    const rr = new Float64Array(W), ii = new Float64Array(W);
    for (let y = 0; y < H; y++) {
      const o = y * W;
      for (let x = 0; x < W; x++) { rr[x] = re[o + x]; ii[x] = im[o + x]; }
      fft1d(rr, ii, inverse);
      for (let x = 0; x < W; x++) { re[o + x] = rr[x]; im[o + x] = ii[x]; }
    }
    const cr = new Float64Array(H), ci = new Float64Array(H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) { cr[y] = re[y * W + x]; ci[y] = im[y * W + x]; }
      fft1d(cr, ci, inverse);
      for (let y = 0; y < H; y++) { re[y * W + x] = cr[y]; im[y * W + x] = ci[y]; }
    }
  }

  const nextPow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

  function downsample(src, w, h, f) {
    const W = Math.floor(w / f), H = Math.floor(h / f), out = new Float32Array(W * H), ff = f * f;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let s = 0;
        for (let j = 0; j < f; j++) {
          const row = (y * f + j) * w + x * f;
          for (let i = 0; i < f; i++) s += src[row + i];
        }
        out[y * W + x] = s / ff;
      }
    }
    return { data: out, w: W, h: H };
  }

  /* 위치 맞추기용 특징 지도: 형광은 (포화 잘라낸) 밝기, 위상차는 질감(세포가 있는 곳이 거칠게 보임) */
  function featureMap(img, w, h, kind) {
    if (kind === 'phase') {
      const b = IP.blur(img, w, h, 1.5);
      const t = new Float32Array(w * h);
      for (let i = 0; i < t.length; i++) t[i] = Math.abs(img[i] - b[i]);
      return IP.blur(t, w, h, 3);
    }
    const s = IP.sortedSample(img, null, 100000);
    const lo = IP.pct(s, 1), hi = IP.pct(s, 99.5);
    const c = new Float32Array(w * h);
    for (let i = 0; i < c.length; i++) { const v = img[i]; c[i] = v < lo ? lo : v > hi ? hi : v; }
    return IP.blur(c, w, h, 2);
  }

  function zscore(a) {
    let s = 0, ss = 0;
    for (let i = 0; i < a.length; i++) { s += a[i]; ss += a[i] * a[i]; }
    const m = s / a.length, sd = Math.sqrt(Math.max(ss / a.length - m * m, 1e-12));
    const out = new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = (a[i] - m) / sd;
    return out;
  }

  function ncc(a, b, w, h, dx, dy, step) {
    const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx), y0 = Math.max(0, -dy), y1 = Math.min(h, h - dy);
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let y = y0; y < y1; y += step) {
      const ra = y * w, rb = (y + dy) * w + dx;
      for (let x = x0; x < x1; x += step) {
        const va = a[ra + x], vb = b[rb + x];
        sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb; n++;
      }
    }
    if (n < 100) return -1;
    const cov = sab - sa * sb / n, va = saa - sa * sa / n, vb = sbb - sb * sb / n;
    return cov / Math.sqrt(va * vb + 1e-12);
  }

  /* refMap 기준으로 movMap이 얼마나 밀렸는지 추정 */
  function estimate(refMap, movMap, w, h, maxFrac = 0.3) {
    const f = Math.max(1, Math.ceil(Math.max(w, h) / 256));
    const A = downsample(refMap, w, h, f), B = downsample(movMap, w, h, f);
    const sw = A.w, sh = A.h;
    const maxS = Math.max(2, Math.round(Math.min(sw, sh) * maxFrac));
    const W = nextPow2(sw + maxS + 1), H = nextPow2(sh + maxS + 1);
    const za = zscore(A.data), zb = zscore(B.data);
    const ar = new Float64Array(W * H), ai = new Float64Array(W * H);
    const br = new Float64Array(W * H), bi = new Float64Array(W * H);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { ar[y * W + x] = za[y * sw + x]; br[y * W + x] = zb[y * sw + x]; }
    fft2d(ar, ai, W, H, false);
    fft2d(br, bi, W, H, false);
    for (let k = 0; k < W * H; k++) {
      const r = ar[k] * br[k] + ai[k] * bi[k];
      const i = ar[k] * bi[k] - ai[k] * br[k];
      ar[k] = r; ai[k] = i;
    }
    fft2d(ar, ai, W, H, true);
    let best = -Infinity, bu = 0, bv = 0;
    for (let v = -maxS; v <= maxS; v++) {
      for (let u = -maxS; u <= maxS; u++) {
        const idx = ((v + H) % H) * W + ((u + W) % W);
        const c = ar[idx] / ((sw - Math.abs(u)) * (sh - Math.abs(v)));
        if (c > best) { best = c; bu = u; bv = v; }
      }
    }
    const cx = bu * f, cy = bv * f;
    let res = { dx: cx, dy: cy, score: -1 };
    for (let dy = cy - f; dy <= cy + f; dy++) {
      for (let dx = cx - f; dx <= cx + f; dx++) {
        const c = ncc(refMap, movMap, w, h, dx, dy, 2);
        if (c > res.score) res = { dx, dy, score: c };
      }
    }
    const zero = ncc(refMap, movMap, w, h, 0, 0, 2);
    res.zeroScore = zero;
    return res;
  }

  return { estimate, featureMap, ncc };
})();
