'use strict';
/* 결과 집계와 엑셀 통합문서 구성 */
const Report = (() => {
  function status(set, c) {
    const m = set.manual[c.id];
    const computable = c.fnb > 0 && c.fcb > 0 && isFinite(c.ratio);
    if (m === 'exclude') return { inc: false, why: '직접 제외' };
    if (m === 'include' && computable) return { inc: true, why: '직접 포함' };
    if (c.autoReasons.length) return { inc: false, why: c.autoReasons.join(', ') };
    return { inc: true, why: '' };
  }

  function mean(a) { return a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN; }
  function sd(a) {
    if (a.length < 2) return NaN;
    const m = mean(a);
    return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1));
  }

  function setSummary(set) {
    const r = set.result;
    if (!r) return null;
    const inc = r.cells.filter((c) => status(set, c).inc);
    const ratios = inc.map((c) => c.ratio), pcts = inc.map((c) => c.nPct);
    return { detected: r.cells.length, n: inc.length, ratioMean: mean(ratios), ratioSD: sd(ratios), nPctMean: mean(pcts), inc };
  }

  function groupSummary(sets) {
    const groups = new Map();
    for (const s of sets) {
      if (!s.result) continue;
      const g = s.group || '(그룹 없음)';
      if (!groups.has(g)) groups.set(g, { name: g, images: 0, ratios: [], pcts: [] });
      const G = groups.get(g);
      G.images++;
      for (const c of s.result.cells) if (status(s, c).inc) { G.ratios.push(c.ratio); G.pcts.push(c.nPct); }
    }
    return [...groups.values()].map((G) => {
      const n = G.ratios.length, s = sd(G.ratios);
      return { ...G, n, ratioMean: mean(G.ratios), ratioSD: s, ratioSEM: n > 1 ? s / Math.sqrt(n) : NaN,
               nPctMean: mean(G.pcts), cPctMean: 100 - mean(G.pcts) };
    });
  }

  const fin = (v) => (typeof v === 'number' && isFinite(v) ? v : '');
  const r4 = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 10000) / 10000 : '');

  function buildWorkbook(sets, P, appInfo) {
    const done = sets.filter((s) => s.result);
    const groups = groupSummary(done);

    // 세포별 / 제외 행 모으기
    const incRows = [], excRows = [];
    for (const s of done) {
      for (const c of s.result.cells) {
        const st = status(s, c);
        (st.inc ? incRows : excRows).push({ s, c, st });
      }
    }
    const nInc = Math.max(1, incRows.length), nImg = Math.max(1, done.length);
    const cEnd = nInc + 1, iEnd = nImg + 1;
    const CELL = "'세포별'", IMG = "'사진별'";
    const rng = (col, sheet, end) => `${sheet}!$${col}$2:$${col}$${end}`;

    /* 세포별 */
    const cellRows = [[
      '그룹', '사진', '세포 번호', '중심 X', '중심 Y', '핵 면적(px)', '세포질 면적(px)',
      '핵 평균 Fn', '세포질 평균 Fc', '배경 Fb', '핵 − 배경', '세포질 − 배경', 'Fn/c', '핵 %', '세포질 %', '비고',
    ].map((t) => ({ v: t, s: 'head' }))];
    incRows.forEach(({ s, c, st }, i) => {
      const r = i + 2, fb = s.result.FbUsed;
      const fnb = c.Fn - fb, fcb = c.Fc - fb;
      cellRows.push([
        { v: s.group, s: 'text' }, { v: s.name, s: 'text' }, { v: c.id, s: 'int' },
        { v: Math.round(c.x), s: 'int' }, { v: Math.round(c.y), s: 'int' },
        { v: c.nucArea, s: 'int' }, { v: c.cytN, s: 'int' },
        { v: r4(c.Fn), s: 'num2' }, { v: r4(c.Fc), s: 'num2' },
        { f: `VLOOKUP($B${r},${IMG}!$A$2:$D$${iEnd},4,FALSE)`, v: fb, s: 'num2' },
        { f: `H${r}-J${r}`, v: fnb, s: 'num2' },
        { f: `I${r}-J${r}`, v: fcb, s: 'num2' },
        { f: `K${r}/L${r}`, v: fnb / fcb, s: 'num3' },
        { f: `K${r}/(K${r}+L${r})*100`, v: (fnb / (fnb + fcb)) * 100, s: 'num1' },
        { f: `L${r}/(K${r}+L${r})*100`, v: (fcb / (fnb + fcb)) * 100, s: 'num1' },
        { v: st.why, s: 'text' },
      ]);
    });

    /* 사진별 */
    const imgRows = [[
      '사진', '그룹', '자동 측정 배경', '적용 배경 (수정 가능)', '배경 SD', '위상차 보정 X', '위상차 보정 Y',
      '측정채널 보정 X', '측정채널 보정 Y', '검출된 세포', '분석한 세포', 'Fn/c 평균', '핵 % 평균',
      'DAPI 파일', '측정채널 파일', '위상차 파일',
    ].map((t) => ({ v: t, s: 'head' }))];
    done.forEach((s, i) => {
      const r = i + 2, sm = setSummary(s), R = s.result;
      imgRows.push([
        { v: s.name, s: 'text' }, { v: s.group, s: 'text' },
        { v: r4(R.bgAuto), s: 'num2' }, { v: r4(R.FbUsed), s: 'edit' }, { v: r4(R.sdBg), s: 'num2' },
        { v: s.off.phase.dx, s: 'int' }, { v: s.off.phase.dy, s: 'int' },
        { v: s.off.meas.dx, s: 'int' }, { v: s.off.meas.dy, s: 'int' },
        { v: sm.detected, s: 'int' },
        { f: `COUNTIF(${rng('B', CELL, cEnd)},A${r})`, v: sm.n, s: 'int' },
        { f: `IFERROR(AVERAGEIF(${rng('B', CELL, cEnd)},A${r},${rng('M', CELL, cEnd)}),"")`, v: fin(sm.ratioMean), s: 'num3' },
        { f: `IFERROR(AVERAGEIF(${rng('B', CELL, cEnd)},A${r},${rng('N', CELL, cEnd)}),"")`, v: fin(sm.nPctMean), s: 'num1' },
        { v: s.fileNames.dapi || '', s: 'text' }, { v: s.fileNames.meas || '', s: 'text' }, { v: s.fileNames.phase || '', s: 'text' },
      ]);
    });

    /* 요약 */
    const sumRows = [[
      '그룹', '사진 수', '세포 수', 'Fn/c 평균', 'Fn/c SD', 'Fn/c SEM', '핵 % 평균', '세포질 % 평균',
    ].map((t) => ({ v: t, s: 'head' }))];
    groups.forEach((g, i) => {
      const r = i + 2;
      const A = rng('A', CELL, cEnd), M = rng('M', CELL, cEnd), N = rng('N', CELL, cEnd), O = rng('O', CELL, cEnd);
      sumRows.push([
        { v: g.name, s: 'text' },
        { f: `COUNTIF(${rng('B', IMG, iEnd)},A${r})`, v: g.images, s: 'int' },
        { f: `COUNTIF(${A},A${r})`, v: g.n, s: 'int' },
        { f: `IFERROR(AVERAGEIF(${A},A${r},${M}),"")`, v: fin(g.ratioMean), s: 'num3' },
        { f: `IF(C${r}>1,SQRT(SUMPRODUCT((${A}=A${r})*(${M}-D${r})^2)/(C${r}-1)),"")`, v: fin(g.ratioSD), s: 'num3' },
        { f: `IF(C${r}>1,E${r}/SQRT(C${r}),"")`, v: fin(g.ratioSEM), s: 'num3' },
        { f: `IFERROR(AVERAGEIF(${A},A${r},${N}),"")`, v: fin(g.nPctMean), s: 'num1' },
        { f: `IFERROR(AVERAGEIF(${A},A${r},${O}),"")`, v: fin(g.cPctMean), s: 'num1' },
      ]);
    });
    sumRows.push(null);
    const notes = [
      '계산식',
      'Fn/c = (핵 평균 − 배경) ÷ (세포질 평균 − 배경)',
      '핵 % = (핵 − 배경) ÷ ((핵 − 배경) + (세포질 − 배경)) × 100',
      '세포질 % = (세포질 − 배경) ÷ ((핵 − 배경) + (세포질 − 배경)) × 100',
      '',
      '이 표는 모두 수식이에요. "세포별" 시트에서 행을 지우거나, "사진별" 시트의 노란 칸(적용 배경)을 고치면 자동으로 다시 계산돼요.',
      '"세포별"의 배경 Fb 칸은 VLOOKUP으로 자기 사진의 배경을 찾아오기 때문에 F4($) 고정을 세포마다 다시 맞출 필요가 없어요.',
    ];
    if (!P.subtractBg) notes.push('※ 이번 분석은 "배경 빼기"를 끈 상태라 적용 배경이 0으로 들어가 있어요.');
    notes.forEach((t, i) => sumRows.push([{ v: t, s: i === 0 ? 'bold' : 0 }]));

    /* 제외된 세포 */
    const excl = [[
      '그룹', '사진', '세포 번호', '중심 X', '중심 Y', '핵 면적(px)', '세포질 면적(px)', '핵 평균 Fn', '세포질 평균 Fc', 'Fn/c(참고)', '제외 이유',
    ].map((t) => ({ v: t, s: 'head' }))];
    excRows.forEach(({ s, c, st }) => {
      excl.push([
        { v: s.group, s: 'text' }, { v: s.name, s: 'text' }, { v: c.id, s: 'int' },
        { v: Math.round(c.x), s: 'int' }, { v: Math.round(c.y), s: 'int' },
        { v: c.nucArea, s: 'int' }, { v: c.cytN, s: 'int' },
        { v: r4(c.Fn), s: 'num2' }, { v: r4(c.Fc), s: 'num2' }, { v: r4(c.ratio), s: 'num3' },
        { v: st.why, s: 'text' },
      ]);
    });

    /* 설정 */
    const src = { phase: '위상차 사진', meas: '측정 채널(TRITC) 신호', none: '거리만 사용(핵 둘레 고리)' }[P.cellSource];
    const set = [
      [{ v: 'Fn/c 메이트 분석 설정', s: 'title' }],
      null,
      ['분석 일시', appInfo.date],
      ['프로그램', appInfo.version],
      ...(appInfo.credit && appInfo.credit.name ? [['만든 곳', appInfo.credit.name]] : []),
      ...(appInfo.credit && appInfo.credit.contacts ? appInfo.credit.contacts().map((x) => ['기술문의', x.text, x.url && !x.url.startsWith('mailto:') ? x.url : '']) : []),
      ['분석한 사진 수', done.length],
      null,
      [{ v: '핵 찾기 (DAPI)', s: 'bold' }],
      ['임계값 배율', P.nucThresh, '오츠 자동 임계값에 곱한 값'],
      ['핵 지름(px)', P.nucDiamAuto ? '자동' : P.nucDiam, '사진마다 자동이면 사진별로 추정'],
      ['붙은 핵 나누기', P.split ? '예' : '아니오'],
      ['분리 민감도', P.splitSens],
      null,
      [{ v: '세포질', s: 'bold' }],
      ['세포 영역 기준', src],
      ['세포질 최대 폭(px)', P.cytoAuto ? '자동(핵 지름 × 0.4)' : P.cytoWidth],
      ['경계 여유(px)', P.gap, '핵 가장자리 안쪽과 바깥쪽에서 이만큼 빼고 측정 (번짐 방지)'],
      null,
      [{ v: '측정', s: 'bold' }],
      ['배경 빼기', P.subtractBg ? '예' : '아니오'],
      ['발현 세포 기준', P.minExprK > 0 ? `세포 평균 − 배경 ≥ ${P.minExprK} × 배경 SD` : '사용 안 함'],
      ['가장자리 세포 제외', P.excludeBorder ? '예' : '아니오'],
      ['포화 세포 제외', P.excludeSat ? '예' : '아니오'],
      null,
      [{ v: '참고', s: 'bold' }],
      [{ v: '채널 위치 보정값(X, Y)은 해당 채널을 DAPI 사진에 맞추려고 옮긴 픽셀 수예요.', s: 'wrap' }],
      [{ v: '정량 비교에는 현미경 원본(16비트 TIFF)을 쓰는 게 가장 정확해요. JPG는 밝기가 압축·보정되어 있을 수 있어요.', s: 'wrap' }],
    ];

    return XLSXW.build([
      { name: '요약', cols: [16, 9, 9, 11, 11, 11, 11, 12], rows: sumRows, freeze: 1 },
      { name: '사진별', cols: [22, 12, 11, 13, 9, 9, 9, 10, 10, 9, 9, 10, 10, 22, 22, 22], rows: imgRows, freeze: 1 },
      { name: '세포별', cols: [12, 22, 8, 8, 8, 10, 11, 11, 11, 10, 10, 11, 9, 8, 9, 18], rows: cellRows, freeze: 1 },
      { name: '제외된 세포', cols: [12, 22, 8, 8, 8, 10, 11, 11, 11, 10, 28], rows: excl, freeze: 1 },
      { name: '설정', cols: [22, 34, 48], rows: set },
    ]);
  }

  return { status, setSummary, groupSummary, buildWorkbook, mean, sd };
})();
