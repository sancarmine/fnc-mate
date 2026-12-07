'use strict';
/* 한 세트(위상차·DAPI·측정 채널) 분석: 핵 찾기 → 세포 영역 → 세포질 → 세포별 측정 */
const Analysis = (() => {
  const DEFAULTS = {
    nucThresh: 1.0,      // DAPI 오츠 임계값 배율
    nucDiamAuto: true,
    nucDiam: 40,         // 핵 지름(px)
    split: true,         // 붙은 핵 나누기
    splitSens: 0.6,      // 분리 민감도(작을수록 더 잘게 나눔)
    cellSource: 'phase', // phase | meas | none
    cytoAuto: true,
    cytoWidth: 15,       // 세포질 최대 폭(px)
    gap: 2,              // 핵 경계 양쪽에서 빼는 여유(px)
    subtractBg: true,
    minExprK: 3,         // 발현 세포 기준: 세포 평균 - 배경 >= k*SD(배경). 0이면 끔
    excludeBorder: true,
    excludeSat: true,
  };

  function estimateDiameter(mask, w, h) {
    const d = IP.edt(mask, w, h);
    const { lab, count } = IP.label(mask, w, h);
    const mx = new Float32Array(count + 1), a = IP.areas(lab, count);
    for (let p = 0; p < lab.length; p++) if (lab[p] && d[p] > mx[lab[p]]) mx[lab[p]] = d[p];
    const r = [];
    for (let i = 1; i <= count; i++) if (a[i] >= 30) r.push(mx[i]);
    if (!r.length) return 20;
    return Math.max(6, Math.round(2 * IP.median(r) * 1.1));
  }

  /* 측정 채널 등을 기준(DAPI) 좌표로 옮긴 Float32 배열 */
  function aligned(data, w, h, off) {
    if (!off || (!off.dx && !off.dy)) return Float32Array.from(data);
    return IP.shiftImage(data, w, h, off.dx, off.dy, 0);
  }

  function phaseForeground(ph, valid, w, h) {
    const b = IP.blur(ph, w, h, 1.5);
    const t = new Float32Array(w * h);
    for (let i = 0; i < t.length; i++) t[i] = valid[i] ? Math.abs(ph[i] - b[i]) : 0;
    const tb = IP.blur(t, w, h, 4);
    const th = IP.otsu(tb, valid);
    let m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = valid[i] && tb[i] > th ? 1 : 0;
    m = IP.fillHoles(m, w, h, w * h * 0.002);
    return IP.removeSmall(m, w, h, Math.round(w * h * 0.0005));
  }

  function fluorForeground(img, valid, w, h) {
    const s = IP.blur(img, w, h, 2);
    const th = IP.otsu(s, valid);
    let m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = valid[i] && s[i] > th ? 1 : 0;
    m = IP.fillHoles(m, w, h, w * h * 0.002);
    return IP.removeSmall(m, w, h, Math.round(w * h * 0.0005));
  }

  /* 핵 분할 */
  function segmentNuclei(dapi, valid, w, h, P) {
    const sm = IP.blur(dapi, w, h, 1.5);
    const otsu = IP.otsu(sm, valid);
    const th = otsu * P.nucThresh;
    let mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) mask[i] = valid[i] && sm[i] > th ? 1 : 0;
    mask = IP.fillHoles(mask, w, h, 2000);
    const diam = P.nucDiamAuto ? estimateDiameter(mask, w, h) : Math.max(4, +P.nucDiam || 20);
    const rad = diam / 2;
    const minArea = Math.max(10, Math.round(Math.PI * rad * rad * 0.15));
    mask = IP.removeSmall(mask, w, h, minArea);

    let lab, count;
    if (P.split) {
      // 씨앗 = 밝기(핵 가운데가 밝음) + 모양(경계에서 먼 곳) 을 합친 지도의 봉우리
      const edtRaw = IP.edt(mask, w, h);
      const sMask = IP.sortedSample(sm, mask, 100000);
      const top = Math.max(th + 1, IP.pct(sMask, 99.5));
      const norm = (img) => { const o = new Float32Array(w * h); for (let i = 0; i < o.length; i++) { const v = (img[i] - th) / (top - th); o[i] = v < 0 ? 0 : v > 1 ? 1 : v; } return o; };
      const iSeed = norm(IP.blur(dapi, w, h, Math.max(1.5, rad * 0.3)));
      const iLine = norm(sm);
      const d = new Float32Array(w * h), elev = new Float32Array(w * h);
      for (let i = 0; i < d.length; i++) {
        const dn = Math.min(1, edtRaw[i] / rad);
        d[i] = iSeed[i] + 0.5 * dn;
        elev[i] = -(iLine[i] + 0.5 * dn);
      }
      const win = Math.max(2, Math.round(rad * P.splitSens));
      const mf = IP.maxFilter(d, w, h, win);
      const minEdt = Math.max(1.5, rad * 0.2);
      const peak = new Uint8Array(w * h);
      for (let i = 0; i < peak.length; i++) if (mask[i] && edtRaw[i] >= minEdt && d[i] >= mf[i]) peak[i] = 1;
      const seeds = IP.label(peak, w, h);
      // 씨앗이 하나도 없는 덩어리에는 가장 깊은 점을 씨앗으로
      const comp = IP.label(mask, w, h);
      const has = new Uint8Array(comp.count + 1), deep = new Int32Array(comp.count + 1).fill(-1);
      for (let p = 0; p < mask.length; p++) {
        const c = comp.lab[p]; if (!c) continue;
        if (seeds.lab[p]) has[c] = 1;
        if (deep[c] < 0 || d[p] > d[deep[c]]) deep[c] = p;
      }
      const markers = seeds.lab;
      let n = seeds.count;
      for (let c = 1; c <= comp.count; c++) if (!has[c] && deep[c] >= 0) markers[deep[c]] = ++n;
      lab = IP.watershed(elev, markers, mask, w, h);
      count = n;
    } else {
      ({ lab, count } = IP.label(mask, w, h));
    }
    // 나눈 뒤 너무 작은 조각 제거 + 번호 다시 매기기(위→아래, 왼→오른쪽)
    const a = IP.areas(lab, count);
    const cy = new Float64Array(count + 1), cx = new Float64Array(count + 1);
    for (let p = 0; p < lab.length; p++) { const l = lab[p]; if (l) { cx[l] += p % w; cy[l] += (p / w) | 0; } }
    const keep = [];
    for (let l = 1; l <= count; l++) if (a[l] >= minArea) keep.push({ l, x: cx[l] / a[l], y: cy[l] / a[l] });
    const band = Math.max(10, diam);
    keep.sort((p, q) => (Math.floor(p.y / band) - Math.floor(q.y / band)) || (p.x - q.x));
    const map = new Int32Array(count + 1);
    keep.forEach((k, i) => { map[k.l] = i + 1; });
    const out = new Int32Array(w * h);
    for (let p = 0; p < lab.length; p++) if (lab[p]) out[p] = map[lab[p]];
    return { lab: out, count: keep.length, diam, otsu, th };
  }

  /* inputs: {w,h, dapi, meas, phase(null 가능), offPhase, offMeas, maxVal, bgManual} */
  function run(inp, P) {
    const { w, h } = inp;
    const n = w * h;
    const valid = new Uint8Array(n).fill(1);
    if (inp.meas && inp.offMeas) IP.markValid(valid, w, h, inp.offMeas.dx, inp.offMeas.dy);
    if (inp.phase && inp.offPhase && P.cellSource === 'phase') IP.markValid(valid, w, h, inp.offPhase.dx, inp.offPhase.dy);

    const dapi = Float32Array.from(inp.dapi);
    const meas = aligned(inp.meas, w, h, inp.offMeas);
    const phase = inp.phase ? aligned(inp.phase, w, h, inp.offPhase) : null;

    const nuc = segmentNuclei(dapi, valid, w, h, P);
    const nucLab = nuc.lab, N = nuc.count;
    const nucMask = new Uint8Array(n);
    for (let p = 0; p < n; p++) if (nucLab[p]) nucMask[p] = 1;

    // 세포 영역(전경)
    let fg = null, fgName = '거리만 사용';
    if (P.cellSource === 'phase' && phase) { fg = phaseForeground(phase, valid, w, h); fgName = '위상차 사진'; }
    else if (P.cellSource === 'meas') { fg = fluorForeground(meas, valid, w, h); fgName = '측정 채널 신호'; }
    const allowed = new Uint8Array(n);
    for (let p = 0; p < n; p++) allowed[p] = valid[p] && (!fg || fg[p] || nucMask[p]) ? 1 : 0;

    const cytoW = P.cytoAuto ? Math.max(5, Math.round(nuc.diam * 0.4)) : Math.max(2, +P.cytoWidth || 10);
    const gap = Math.max(0, Math.round(+P.gap || 0));
    const { lab: cellLab, dist } = IP.expand(nucLab, allowed, w, h, cytoW + gap);

    // 핵 안쪽 여유: 핵끼리 맞닿은 경계도 경계로 봄
    let nucCore = nucMask;
    if (gap > 0) {
      const inner = new Uint8Array(n);
      for (let p = 0; p < n; p++) {
        const l = nucLab[p]; if (!l) continue;
        const x = p % w;
        if ((x > 0 && nucLab[p - 1] !== l) || (x < w - 1 && nucLab[p + 1] !== l) ||
            (p >= w && nucLab[p - w] !== l) || (p < n - w && nucLab[p + w] !== l)) continue;
        inner[p] = 1;
      }
      const d = IP.edt(inner, w, h);
      nucCore = new Uint8Array(n);
      for (let p = 0; p < n; p++) if (inner[p] && d[p] >= gap) nucCore[p] = 1;
    }

    // 배경: 세포에서 충분히 떨어진 곳
    const farD = IP.edt(Uint8Array.from(nucMask, (v) => (v ? 0 : 1)), w, h); // 핵에서의 거리
    const bgMask = new Uint8Array(n);
    let bgCount = 0;
    for (let p = 0; p < n; p++) {
      if (!valid[p] || cellLab[p]) continue;
      if (farD[p] <= cytoW + gap + 8) continue;
      if (fg && fg[p]) continue;
      bgMask[p] = 1; bgCount++;
    }
    const warnings = [];
    let Fb, sdBg, bgAuto;
    {
      let vals;
      if (bgCount >= 500) vals = IP.sortedSample(meas, bgMask, 200000);
      else {
        const s = IP.sortedSample(meas, valid, 200000);
        const p5 = IP.pct(s, 5);
        vals = s.filter((v) => v <= p5);
        warnings.push('배경으로 쓸 빈 공간이 적어서, 가장 어두운 5% 픽셀로 배경을 추정했어요.');
      }
      const med = IP.median(vals);
      const dev = Array.from(vals, (v) => Math.abs(v - med));
      sdBg = 1.4826 * IP.median(dev);
      if (!(sdBg > 0)) {
        let s = 0, ss = 0; for (const v of vals) { s += v; ss += v * v; }
        const m = s / vals.length; sdBg = Math.sqrt(Math.max(0, ss / vals.length - m * m));
      }
      bgAuto = med;
    }
    Fb = inp.bgManual != null && inp.bgManual !== '' && isFinite(+inp.bgManual) ? +inp.bgManual : bgAuto;
    const FbUsed = P.subtractBg ? Fb : 0;

    // 세포별 합계
    const nucSum = new Float64Array(N + 1), nucN = new Int32Array(N + 1), nucArea = new Int32Array(N + 1);
    const cytSum = new Float64Array(N + 1), cytN = new Int32Array(N + 1);
    const satN = new Int32Array(N + 1), border = new Uint8Array(N + 1);
    const sx = new Float64Array(N + 1), sy = new Float64Array(N + 1);
    const sat = inp.maxVal;
    const cytoMask = new Uint8Array(n);
    for (let p = 0; p < n; p++) {
      const l = cellLab[p]; if (!l) continue;
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          !valid[p - 1] || !valid[p + 1] || !valid[p - w] || !valid[p + w]) border[l] = 1;
      const v = meas[p];
      if (nucLab[p]) {
        nucArea[l]++; sx[l] += x; sy[l] += y;
        if (nucCore[p]) { nucSum[l] += v; nucN[l]++; if (v >= sat) satN[l]++; }
      } else if (dist[p] > gap) {
        cytSum[l] += v; cytN[l]++; cytoMask[p] = 1; if (v >= sat) satN[l]++;
      }
    }

    const cells = [];
    const minExpr = P.minExprK > 0 ? P.minExprK * sdBg : -Infinity;
    for (let l = 1; l <= N; l++) {
      const Fn = nucN[l] ? nucSum[l] / nucN[l] : NaN;
      const Fc = cytN[l] ? cytSum[l] / cytN[l] : NaN;
      const fnb = Fn - FbUsed, fcb = Fc - FbUsed;
      const ratio = fcb > 0 ? fnb / fcb : NaN;
      const tot = fnb + fcb;
      const nPct = tot > 0 ? (fnb / tot) * 100 : NaN;
      const cellMean = (nucSum[l] + cytSum[l]) / Math.max(1, nucN[l] + cytN[l]);
      const reasons = [];
      if (P.excludeBorder && border[l]) reasons.push('사진 가장자리');
      if (cytN[l] < 10) reasons.push('세포질 영역 없음');
      else if (nucN[l] < 5) reasons.push('핵이 너무 작음');
      if (P.excludeSat && satN[l] > 0.02 * (nucN[l] + cytN[l])) reasons.push('신호 포화');
      if (cellMean - Fb < minExpr) reasons.push('발현 낮음');
      if (cytN[l] >= 10 && nucN[l] >= 5 && (!(fcb > 0) || !(fnb > 0))) reasons.push('배경보다 어두움');
      cells.push({
        id: l, x: sx[l] / Math.max(1, nucArea[l]), y: sy[l] / Math.max(1, nucArea[l]),
        nucArea: nucArea[l], nucN: nucN[l], cytN: cytN[l], Fn, Fc, fnb, fcb, ratio, nPct, cPct: 100 - nPct,
        cellMean, autoReasons: reasons,
      });
    }
    return {
      w, h, nucLab, cellLab, cytoMask, valid, bgMask, cells,
      Fb, bgAuto, FbUsed, sdBg, bgCount, diam: nuc.diam, cytoW, gap, nucTh: nuc.th, fgName, warnings,
    };
  }

  return { DEFAULTS, run };
})();
