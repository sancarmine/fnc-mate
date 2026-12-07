'use strict';
/* Fn/c 메이트 화면 로직 */
(() => {
  const VERSION = 'Fn/c 메이트 1.0';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const ROLES = ['phase', 'dapi', 'meas'];
  const ROLE_LABEL = { phase: '위상차', dapi: 'DAPI', meas: 'TRITC' };
  const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmt = (v, d = 2) => (typeof v === 'number' && isFinite(v) ? v.toFixed(d) : '–');
  const escH = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------- 상태 ---------- */
  const S = {
    images: new Map(),
    sets: [],
    cur: null,
    params: loadParams(),
    sel: null,
    activeAlign: 'phase',
    metric: 'ratio',
    view: { scale: 1, ox: 0, oy: 0, fitted: false,
            layers: { phase: true, dapi: true, meas: true, nuc: true, cell: true, num: true },
            gain: { phase: 1, dapi: 1, meas: 1 } },
  };
  let setUid = 0;

  function loadParams() {
    try {
      const p = JSON.parse(localStorage.getItem('fncmate.params') || 'null');
      if (p) return { ...Analysis.DEFAULTS, ...p };
    } catch (e) { /* 무시 */ }
    return { ...Analysis.DEFAULTS };
  }
  function saveParams() { try { localStorage.setItem('fncmate.params', JSON.stringify(S.params)); } catch (e) { /* 무시 */ } }

  const curSet = () => S.sets.find((s) => s.id === S.cur) || null;
  const imgOf = (set, role) => (set && set.slots[role] ? S.images.get(set.slots[role]) : null);

  /* ---------- 상태 표시 ---------- */
  function status(msg) { $('#status').textContent = msg; }
  let toastTimer;
  function toast(msg, kind = '') {
    const t = $('#toast');
    t.textContent = msg; t.className = 'toast show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, kind === 'err' ? 6000 : 3200);
  }
  function busy(on, msg) {
    const b = $('#busy');
    b.classList.toggle('show', !!on);
    if (msg) b.querySelector('span').textContent = msg;
  }

  /* ---------- 파일 → 세트 ---------- */
  const KW = {
    dapi: /(^|[^a-z])(dapi|hoechst|blue|nucleus|nuclei|nuc)([^a-z]|$)|핵/i,
    meas: /(^|[^a-z])(tritc|rfp|cy3|mcherry|texas|red|gfp|fitc|green|alexa ?\d{3}|a\d{3}|594|568|555|546|488)([^a-z]|$)/i,
    phase: /(^|[^a-z])(phase|ph|bf|bright|brightfield|trans|tl|dic|gray|grey|pc)([^a-z]|$)|위상|명시야/i,
  };
  function guessRole(img) {
    const n = img.name.replace(/\.[a-z0-9]+(\s*\[\d+\/\d+\])?$/i, '');
    for (const r of ['dapi', 'meas', 'phase']) if (KW[r].test(n)) return r;
    // 형광 사진은 바탕이 어두움. 색이 살짝 도는데 바탕이 밝으면 위상차로 봄
    if (img.isColor && !img.darkBg) return 'phase';
    if (img.color === 'blue') return 'dapi';
    if (img.color === 'red' || img.color === 'green' || img.color === 'magenta') return 'meas';
    return img.darkBg ? 'fluor' : 'phase';
  }
  function baseKey(name) {
    let n = name.toLowerCase().replace(/\s*\[\d+\/\d+\]$/, '').replace(/\.[a-z0-9]+$/, '');
    for (const r of ['dapi', 'meas', 'phase']) n = n.replace(new RegExp(KW[r].source, 'gi'), '$1$3');
    return n.replace(/(^|[_\-\s.])(c|ch|channel)\s?=?\d+/g, '').replace(/[\s_\-.()[\]]+/g, '');
  }
  const stem = (name) => name.replace(/\s*\[\d+\/\d+\]$/, '').replace(/\.[a-z0-9]+$/i, '');

  function assignSlots(entries) {
    const slots = { phase: null, dapi: null, meas: null }, from = {};
    const rest = [];
    for (const e of entries) {
      if (e.role !== 'fluor' && !slots[e.role]) { slots[e.role] = e.im.id; from[e.role] = e.orig || e.role; } else rest.push(e);
    }
    for (const e of rest) {
      const order = e.role === 'fluor' ? ['dapi', 'meas', 'phase'] : [e.role, 'dapi', 'meas', 'phase'];
      const r = order.find((x) => !slots[x]);
      if (r) { slots[r] = e.im.id; from[r] = e.orig || e.role; }
    }
    // DAPI도 TRITC도 이름·색으로 알아보지 못해 순서로 정했으면 확인 필요
    const unsure = !!slots.dapi && !!slots.meas && from.dapi !== 'dapi' && from.meas !== 'meas';
    return { slots, unsure };
  }

  function groupIntoSets(imgs) {
    const sorted = [...imgs].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const entries = sorted.map((im) => ({ im, role: guessRole(im) }));
    const byKey = new Map();
    for (const e of entries) {
      const k = baseKey(e.im.name);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(e);
    }
    const okGroup = (g) => {
      if (g.length < 2 || g.length > 3) return false;
      const c = {};
      for (const e of g) if (e.role !== 'fluor') { c[e.role] = (c[e.role] || 0) + 1; if (c[e.role] > 1) return false; }
      return true;
    };
    let groups;
    if ([...byKey.values()].every(okGroup)) groups = [...byKey.values()];
    else {
      groups = [];
      let cur = [], used = new Set();
      for (const e of entries) {
        let r = e.role;
        if (r === 'fluor') r = used.has('dapi') ? 'meas' : 'dapi';
        if (used.has(r)) { groups.push(cur); cur = []; used = new Set(); }
        cur.push({ ...e, role: r, orig: e.role }); used.add(r);
      }
      if (cur.length) groups.push(cur);
    }
    return groups.map(assignSlots);
  }

  function uniqueName(base) {
    const names = new Set(S.sets.map((s) => s.name));
    if (!names.has(base)) return base;
    let i = 2; while (names.has(`${base} (${i})`)) i++;
    return `${base} (${i})`;
  }

  /* 파일 이름에서 채널 표시(DAPI, TRITC, phase…)를 뺀 사진 이름 */
  function cleanName(name) {
    let n = stem(name);
    for (const r of ['dapi', 'meas', 'phase']) n = n.replace(new RegExp(KW[r].source, 'gi'), '$1$3');
    n = n.replace(/[\s_\-.]{2,}/g, (m) => m[0]).replace(/^[\s_\-.]+|[\s_\-.]+$/g, '');
    return n || stem(name);
  }

  function newSet(slots, unsure = false) {
    const first = slots.dapi || slots.meas || slots.phase;
    const nm = first ? cleanName(S.images.get(first).name) : '새 세트';
    // "KO_1", "WT-3" 처럼 끝에 번호가 붙은 이름이면 앞부분을 그룹으로 추정
    const m = nm.match(/^(.*?[^\d\s_\-.])[\s_\-.]*\d+$/);
    const lastGroup = S.sets.length ? S.sets[S.sets.length - 1].group : '샘플1';
    return {
      id: 'set' + (++setUid), name: uniqueName(nm), group: m ? m[1] : lastGroup, slots,
      off: { phase: { dx: 0, dy: 0, score: null }, meas: { dx: 0, dy: 0, score: null } },
      bgManual: null, manual: {}, result: null, stale: true, error: null, ver: 0,
      unsure,            // DAPI/TRITC를 순서로 정해서 확인이 필요함
      forceDapi: false,  // "그래도 분석하기"를 눌렀음
      errorForce: false, // 지금 오류가 "그래도 분석하기"로 넘길 수 있는 것인지
    };
  }

  async function addFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    busy(true, '사진 읽는 중…');
    const decoded = [];
    for (let i = 0; i < files.length; i++) {
      status(`사진 읽는 중… (${i + 1}/${files.length}) ${files[i].name}`);
      await sleep(0);
      try {
        decoded.push(...(await ImageIO.decodeFile(files[i])));
      } catch (e) {
        console.error(e);
        toast(`${files[i].name}: ${e.message}`, 'err');
      }
    }
    // 이미 세트에 들어 있는 사진(같은 내용)은 건너뜀 → 같은 세트가 두 번 생겨 세포가 두 번 세어지는 것을 막음
    const inUse = new Set();
    for (const s of S.sets) for (const r of ROLES) { const im = imgOf(s, r); if (im) inUse.add(im.fp); }
    const byFp = new Map([...S.images.values()].map((im) => [im.fp, im]));
    const imgs = [], dup = [], merged = [];
    for (const im of decoded) {
      if (inUse.has(im.fp)) { dup.push(im.name); continue; }
      const old = byFp.get(im.fp);
      if (old) S.images.delete(old.id); // 지운 세트에 있던 같은 사진은 새 것으로 바꿈
      inUse.add(im.fp); byFp.set(im.fp, im); S.images.set(im.id, im);
      // 여러 채널을 겹친 사진은 목록에는 두되 자동으로 세트에 넣지 않음
      (im.merged ? merged : imgs).push(im);
    }
    const names = (a) => (a.length > 3 ? `${a.slice(0, 3).join(', ')} 외 ${a.length - 3}장` : a.join(', '));
    const notes = [];
    if (dup.length) notes.push(`이미 넣은 사진 ${dup.length}장은 건너뛰었어요`);
    if (merged.length) notes.push(`겹친(merge) 사진 ${merged.length}장은 세트에 넣지 않았어요`);
    if (merged.length) toast(`${names(merged.map((m) => m.name))}: 여러 채널을 겹친 사진 같아요. 위상차·DAPI·TRITC를 따로 저장한 원본을 넣어 주세요.`, 'err');
    else if (dup.length) toast(`이미 넣은 사진이라 건너뛰었어요: ${names(dup)}`);
    else if (imgs.some((im) => im.fmt === 'jpg')) toast('JPG 사진이에요. 비교용으로는 괜찮지만, 논문용 정량에는 원본 TIFF를 권장해요.');
    if (!imgs.length) {
      busy(false); renderSetList();
      status(decoded.length ? notes.join(' · ') : '읽은 사진이 없어요');
      return;
    }
    const groups = groupIntoSets(imgs);
    const created = groups.map((g) => { const s = newSet(g.slots, g.unsure); S.sets.push(s); return s; });
    renderSetList();
    selectSet(created[0].id, false);
    for (let i = 0; i < created.length; i++) {
      status(`채널 위치 맞추는 중… (${i + 1}/${created.length})`);
      busy(true, `채널 위치 맞추는 중… (${i + 1}/${created.length})`);
      await sleep(10);
      await autoAlign(created[i], null, true);
    }
    busy(false);
    renderSetList();
    await analyzeCurrent();
    status([`${imgs.length}장 불러옴 · 세트 ${created.length}개`, ...notes].join(' · '));
  }

  /* ---------- 채널 위치 맞추기 ---------- */
  async function autoAlign(set, role, quiet) {
    const dapi = imgOf(set, 'dapi');
    if (!dapi) { if (!quiet) toast('DAPI 사진이 있어야 채널 위치를 맞출 수 있어요', 'err'); return; }
    const roles = role ? [role] : ['meas', 'phase'];
    const w = dapi.w, h = dapi.h;
    let ref = null;
    for (const r of roles) {
      const im = imgOf(set, r);
      if (!im) continue;
      if (im.w !== w || im.h !== h) { set.error = `${ROLE_LABEL[r]} 사진 크기가 DAPI와 달라요 (${im.w}×${im.h} vs ${w}×${h})`; continue; }
      if (!quiet) { busy(true, `${ROLE_LABEL[r]} 위치 자동으로 맞추는 중…`); await sleep(10); }
      ref = ref || Align.featureMap(dapi.fluor, w, h, 'fluor');
      const mov = r === 'phase' ? Align.featureMap(im.phase, w, h, 'phase') : Align.featureMap(im.fluor, w, h, 'fluor');
      const res = Align.estimate(ref, mov, w, h, 0.3);
      if (!(res.score >= 0.1)) {
        // 겹칠 단서를 못 찾음: 옮기지 않고 사용자에게 맡김
        set.off[r] = { dx: 0, dy: 0, score: isFinite(res.score) ? res.score : 0, auto: true, failed: true };
      } else if (res.zeroScore >= res.score - 0.01) {
        set.off[r] = { dx: 0, dy: 0, score: res.zeroScore, auto: true };
      } else {
        set.off[r] = { dx: res.dx, dy: res.dy, score: res.score, zero: res.zeroScore, auto: true };
      }
    }
    set.stale = true;
    if (!quiet) {
      busy(false);
      const o = role ? set.off[role] : null;
      if (o && o.failed) toast(`${ROLE_LABEL[role]}: 자동으로 맞출 단서를 못 찾았어요. 방향키로 직접 맞춰 주세요.`, 'err');
      else if (o) toast(`${ROLE_LABEL[role]}: X ${o.dx}, Y ${o.dy} 픽셀 이동 (일치도 ${fmt(o.score)})`);
    }
  }

  /* ---------- 분석 ---------- */
  function runAnalysis(set) {
    const dapi = imgOf(set, 'dapi'), meas = imgOf(set, 'meas'), phase = imgOf(set, 'phase');
    set.error = null; set.errorForce = false;
    if (!dapi) { set.error = 'DAPI 사진이 없어요'; set.result = null; return; }
    if (!meas) { set.error = '측정할 TRITC 사진이 없어요'; set.result = null; return; }
    for (const im of [meas, phase]) {
      if (im && (im.w !== dapi.w || im.h !== dapi.h)) { set.error = `사진 크기가 서로 달라요 (${im.name})`; set.result = null; return; }
    }
    // 핵 사진이 아닌 것을 DAPI로 분석하면 배경 무늬가 수천 개의 "핵"으로 잡힘 → 미리 멈춤
    const stop = (msg) => { set.error = msg; set.errorForce = true; set.result = null; };
    if (!set.forceDapi) {
      if (dapi.merged) return stop(`DAPI 칸 사진(${dapi.name})은 여러 채널을 겹친(merge) 사진 같아요. DAPI만 따로 저장한 사진을 골라 주세요.`);
      if (!dapi.darkBg) return stop(`DAPI 칸 사진(${dapi.name})은 바탕이 밝아서 핵 사진이 아닌 것 같아요(위상차 사진일 수 있어요). 세트 카드에서 DAPI 칸을 확인해 주세요.`);
      if (meas.merged) return stop(`TRITC 칸 사진(${meas.name})은 여러 채널을 겹친(merge) 사진 같아요. TRITC만 따로 저장한 사진을 골라 주세요.`);
    }
    const old = set.result;
    const P = { ...S.params };
    if (P.cellSource === 'phase' && !phase) P.cellSource = 'none';
    const r = Analysis.run({
      w: dapi.w, h: dapi.h, dapi: dapi.fluor, meas: meas.fluor, phase: phase ? phase.phase : null,
      offPhase: set.off.phase, offMeas: set.off.meas, maxVal: meas.maxVal, bgManual: set.bgManual,
    }, P);
    // 핵이 말이 안 되게 많거나 잘게 잡히면 DAPI 사진이나 설정이 잘못된 것
    const nN = r.cells.length, medA = nN ? IP.median(r.cells.map((c) => c.nucArea)) : 0;
    if (nN > 2000 || (nN > 300 && medA < 80)) {
      if (!set.forceDapi) return stop(`핵이 ${nN.toLocaleString()}개나 잡혔어요(핵 하나가 보통 ${Math.round(medA)}픽셀). DAPI 칸에 핵 사진이 맞는지, 왼쪽 "핵 찾기" 설정이 너무 낮지 않은지 확인해 주세요.`);
      r.warnings.push(`핵이 ${nN.toLocaleString()}개로 매우 많아요. 결과를 꼭 화면에서 확인해 주세요.`);
    }
    if (set.forceDapi) r.warnings.push('DAPI 확인 경고를 넘기고 분석했어요.');
    if (P.cellSource !== S.params.cellSource) r.warnings.push('위상차 사진이 없어서 세포 경계를 "거리만"으로 잡았어요.');
    if (meas.fmt === 'jpg') r.warnings.push('JPG 사진은 밝기가 압축·보정됐을 수 있어요. 최종 정량은 원본 TIFF로 확인해 주세요.');
    for (const [role, im] of [['phase', phase], ['meas', meas]]) {
      const o = set.off[role];
      if (!im || !o.auto || o.score == null) continue;
      if (o.failed) r.warnings.push(`${ROLE_LABEL[role]} 위치를 자동으로 맞추지 못해서 옮기지 않았어요. 화면을 보며 방향키로 맞춰 주세요.`);
      else if (o.score < 0.25) r.warnings.push(`${ROLE_LABEL[role]} 자동 맞추기 일치도가 낮아요(${fmt(o.score)}). 화면에서 겹침을 확인해 주세요.`);
    }
    // 이전에 직접 고른 포함/제외를 가까운 세포로 옮김
    if (old && Object.keys(set.manual).length) {
      const moved = {};
      for (const [id, v] of Object.entries(set.manual)) {
        const oc = old.cells[+id - 1];
        if (!oc) continue;
        let best = null, bd = 8 * 8;
        for (const c of r.cells) { const d = (c.x - oc.x) ** 2 + (c.y - oc.y) ** 2; if (d < bd) { bd = d; best = c; } }
        if (best) moved[best.id] = v;
      }
      set.manual = moved;
    }
    set.result = r;
    set.stale = false;
    set.ver++;
    if (S.sel && set.id === S.cur && !r.cells[S.sel - 1]) S.sel = null;
  }

  let analyzeToken = 0;
  async function analyzeCurrent() {
    const set = curSet();
    if (!set) return;
    const my = ++analyzeToken;
    busy(true, '핵과 세포질을 찾는 중…');
    await sleep(20);
    if (my !== analyzeToken) return;
    try { runAnalysis(set); } catch (e) { console.error(e); set.error = '분석 중 오류: ' + e.message; set.result = null; }
    busy(false);
    invalidate();
    renderSetList(); renderRight(); renderAlignBar(); updateParamEstimates();
    if (set.result) status(`${set.name}: 세포 ${Report.setSummary(set).n}개 분석 (검출 ${set.result.cells.length}개)`);
    else if (set.error) status(set.error);
  }

  async function analyzeAll() {
    const todo = S.sets.filter((s) => s.stale || !s.result);
    for (let i = 0; i < todo.length; i++) {
      busy(true, `분석 중… (${i + 1}/${todo.length}) ${todo[i].name}`);
      status(`분석 중… (${i + 1}/${todo.length})`);
      await sleep(15);
      try { runAnalysis(todo[i]); } catch (e) { console.error(e); todo[i].error = '분석 중 오류: ' + e.message; }
    }
    busy(false);
    invalidate();
    renderSetList(); renderRight(); updateParamEstimates();
    status(`전체 분석 완료 · 세트 ${S.sets.length}개`);
  }

  let reTimer;
  function scheduleReanalyze(delay = 350) {
    clearTimeout(reTimer);
    reTimer = setTimeout(() => analyzeCurrent(), delay);
  }
  function markAllStale() { S.sets.forEach((s) => { s.stale = true; }); }

  /* ---------- 세트 목록 ---------- */
  const thumbCache = new Map();
  function thumbURL(im, role) {
    const key = im.id + role;
    if (thumbCache.has(key)) return thumbCache.get(key);
    const tw = 64, th = Math.max(8, Math.round(64 * im.h / im.w));
    const c = document.createElement('canvas'); c.width = tw; c.height = th;
    const ctx = c.getContext('2d'), id = ctx.createImageData(tw, th);
    const data = role === 'phase' ? im.phase : im.fluor, L = lutFor(im, role === 'phase' ? 'phase' : 'fluor');
    const col = role === 'phase' ? [1, 1, 1] : role === 'dapi' ? [0.25, 0.5, 1] : [1, 0.22, 0.2];
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const v = data[Math.floor(y * im.h / th) * im.w + Math.floor(x * im.w / tw)];
      const t = Math.max(0, Math.min(1, (v - L.lo) / (L.hi - L.lo)));
      const i = (y * tw + x) * 4;
      id.data[i] = t * col[0] * 255; id.data[i + 1] = t * col[1] * 255; id.data[i + 2] = t * col[2] * 255; id.data[i + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    const url = c.toDataURL();
    thumbCache.set(key, url);
    return url;
  }

  function setChip(s) {
    if (s.error) return `<span class="chip err" title="${escH(s.error)}">확인 필요</span>`;
    if (s.unsure) return '<span class="chip stale" title="DAPI와 TRITC를 파일 이름 순서로 정했어요. 오른쪽에서 확인해 주세요.">DAPI 확인</span>';
    if (!s.result) return '<span class="chip">분석 전</span>';
    const sm = Report.setSummary(s);
    return `<span class="chip ${s.stale ? 'stale' : 'ok'}" title="${s.stale ? '설정이 바뀌어 다시 분석이 필요해요' : ''}">세포 ${sm.n}${s.stale ? ' · 갱신 필요' : ''}</span>`;
  }

  function renderSetList() {
    const box = $('#setList');
    if (!S.sets.length) {
      box.innerHTML = '<p class="muted small">아직 세트가 없어요. 위에서 사진을 넣어 주세요.</p>';
      $('#groupList').innerHTML = '';
      return;
    }
    const imgOpts = [...S.images.values()];
    box.innerHTML = S.sets.map((s) => `
      <div class="set-card${s.id === S.cur ? ' active' : ''}" data-id="${s.id}">
        <div class="set-top">
          <input class="set-name" value="${escH(s.name)}" title="사진 이름 (엑셀에 그대로 들어가요)">
          ${setChip(s)}
          <button class="icon-btn del" title="이 세트 빼기" aria-label="세트 빼기">×</button>
        </div>
        <label class="set-group"><span>그룹</span><input class="set-group-in" list="groupList" value="${escH(s.group)}" title="예: 대조군, 처리군"></label>
        <div class="slots">
          ${ROLES.map((r) => {
            const im = imgOf(s, r);
            return `<div class="slot">
              <div class="thumb ${r}">${im ? `<img src="${thumbURL(im, r)}" alt="">` : '<span>없음</span>'}</div>
              <div class="slot-body"><span class="role-tag ${r}">${ROLE_LABEL[r]}</span>
                <select data-role="${r}"><option value="">(없음)</option>${imgOpts.map((o) => `<option value="${o.id}"${s.slots[r] === o.id ? ' selected' : ''}>${escH(o.name)}</option>`).join('')}</select>
              </div></div>`;
          }).join('')}
        </div>
      </div>`).join('');
    const groups = [...new Set(S.sets.map((s) => s.group).filter(Boolean))];
    $('#groupList').innerHTML = groups.map((g) => `<option value="${escH(g)}">`).join('');
  }

  function bindSetList() {
    const box = $('#setList');
    box.addEventListener('click', (e) => {
      const card = e.target.closest('.set-card');
      if (!card) return;
      const id = card.dataset.id;
      if (e.target.closest('.del')) {
        S.sets = S.sets.filter((s) => s.id !== id);
        if (S.cur === id) S.cur = S.sets[0] ? S.sets[0].id : null;
        S.sel = null;
        renderAll(); if (curSet() && !curSet().result) analyzeCurrent();
        return;
      }
      if (e.target.closest('input,select')) { if (S.cur !== id) selectSet(id); return; }
      selectSet(id);
    });
    box.addEventListener('change', async (e) => {
      const card = e.target.closest('.set-card'); if (!card) return;
      const set = S.sets.find((s) => s.id === card.dataset.id); if (!set) return;
      if (e.target.classList.contains('set-name')) {
        const v = e.target.value.trim() || set.name;
        set.name = S.sets.some((s) => s !== set && s.name === v) ? uniqueName(v) : v;
        e.target.value = set.name; renderRight(); renderViewerTitle();
      } else if (e.target.classList.contains('set-group-in')) {
        set.group = e.target.value.trim() || '샘플1';
        renderSetList(); renderRight();
      } else if (e.target.dataset.role) {
        const r = e.target.dataset.role;
        set.slots[r] = e.target.value || null;
        set.unsure = false; set.forceDapi = false; // 직접 골랐으니 확인된 것으로 봄
        if (r !== 'dapi') set.off[r] = { dx: 0, dy: 0, score: null };
        set.stale = true; set.result = null; set.manual = {};
        if (set.slots.dapi) await autoAlign(set, null, true);
        renderSetList();
        if (set.id === S.cur) { S.view.fitted = false; analyzeCurrent(); }
      }
    });
  }

  function selectSet(id, analyze = true) {
    if (S.cur !== id) { S.cur = id; S.sel = null; S.view.fitted = false; }
    $$('.set-card').forEach((c) => c.classList.toggle('active', c.dataset.id === id));
    renderViewerTitle(); renderAlignBar(); updateParamEstimates(); renderRight(); drawViewer();
    const s = curSet();
    if (analyze && s && (s.stale || !s.result) && !s.error) analyzeCurrent();
  }

  /* ---------- 설정 패널 ---------- */
  const PARAM_UI = [
    { sec: '핵 찾기 (DAPI)' },
    { key: 'nucThresh', label: '임계값 배율', type: 'range', min: 0.5, max: 2, step: 0.05,
      help: '핵이 덜 잡히면 낮추고, 배경까지 핵으로 잡히면 높여요.' },
    { key: 'nucDiam', auto: 'nucDiamAuto', label: '핵 지름(px)', type: 'numAuto', min: 4, max: 500, est: (r) => r.diam,
      help: '자동이면 사진마다 추정해요. 핵이 너무 잘게 쪼개지면 크게, 여러 개가 한 덩어리면 작게.' },
    { key: 'split', label: '붙은 핵 나누기', type: 'check', help: '맞닿은 핵을 모양(오목한 곳)으로 나눠요.' },
    { key: 'splitSens', label: '나누기 정도', type: 'range', min: 0.3, max: 1.2, step: 0.05,
      help: '작을수록 더 잘게, 클수록 덜 나눠요.' },
    { sec: '세포질' },
    { key: 'cellSource', label: '세포 경계 기준', type: 'select',
      options: [['phase', '위상차 사진'], ['meas', 'TRITC 신호'], ['none', '거리만 (핵 둘레 고리)']],
      help: '세포 바깥 경계를 어디서 잡을지. 세포질은 이 경계 안에서 "세포질 폭"까지만 재요.' },
    { key: 'cytoWidth', auto: 'cytoAuto', label: '세포질 폭(px)', type: 'numAuto', min: 2, max: 500, est: (r) => r.cytoW,
      help: '핵 가장자리에서 바깥으로 이만큼까지를 세포질로 봐요. 자동 = 핵 지름 × 0.4' },
    { key: 'gap', label: '경계 여유(px)', type: 'number', min: 0, max: 30, step: 1,
      help: '핵 경계는 번져 보여서, 경계 안팎으로 이만큼 빼고 재요.' },
    { sec: '측정' },
    { key: 'subtractBg', label: '배경 빼기', type: 'check', help: 'Fn/c = (핵 − 배경) ÷ (세포질 − 배경)' },
    { key: 'minExprK', label: '발현 세포 기준', type: 'number', min: 0, max: 100, step: 0.5, suffix: '× 배경 SD',
      help: '세포 평균이 배경보다 (값 × 배경 SD) 이상 밝아야 분석에 넣어요. 0이면 모든 세포를 넣어요.' },
    { key: 'excludeBorder', label: '가장자리 세포 빼기', type: 'check', help: '사진 밖으로 잘린 세포는 뺍니다.' },
    { key: 'excludeSat', label: '포화된 세포 빼기', type: 'check', help: '밝기가 최대값에 닿은 픽셀이 2% 넘으면 뺍니다.' },
  ];

  function renderParams() {
    const P = S.params, r = curSet() && curSet().result;
    $('#params').innerHTML = PARAM_UI.map((u) => {
      if (u.sec) return `<div class="p-sec">${u.sec}</div>`;
      const help = u.help ? `<span class="help" tabindex="0" data-help="${escH(u.help)}">?</span>` : '';
      let ctrl = '';
      if (u.type === 'range') ctrl = `<div class="range"><input type="range" data-k="${u.key}" min="${u.min}" max="${u.max}" step="${u.step}" value="${P[u.key]}"><output>${(+P[u.key]).toFixed(2)}</output></div>`;
      else if (u.type === 'check') ctrl = `<label class="switch"><input type="checkbox" data-k="${u.key}"${P[u.key] ? ' checked' : ''}><span></span></label>`;
      else if (u.type === 'select') ctrl = `<select data-k="${u.key}">${u.options.map(([v, t]) => `<option value="${v}"${P[u.key] === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
      else if (u.type === 'number') ctrl = `<div class="num"><input type="number" data-k="${u.key}" min="${u.min}" max="${u.max}" step="${u.step}" value="${P[u.key]}">${u.suffix ? `<span class="muted small">${u.suffix}</span>` : ''}</div>`;
      else if (u.type === 'numAuto') {
        const isAuto = P[u.auto];
        const val = isAuto && r ? u.est(r) : P[u.key];
        ctrl = `<div class="num"><input type="number" data-k="${u.key}" min="${u.min}" max="${u.max}" value="${val}"${isAuto ? ' disabled' : ''}>
          <label class="mini-check"><input type="checkbox" data-auto="${u.auto}"${isAuto ? ' checked' : ''}>자동</label></div>`;
      }
      return `<div class="p-row"><div class="p-label">${u.label}${help}</div>${ctrl}</div>`;
    }).join('');
  }

  /* 자동 값(핵 지름 등)만 갱신 — 슬라이더를 끄는 중에 패널 전체를 다시 그리지 않도록 */
  function updateParamEstimates() {
    const r = curSet() && curSet().result;
    for (const u of PARAM_UI) {
      if (u.type !== 'numAuto' || !S.params[u.auto] || !r) continue;
      const el = $(`#params input[data-k="${u.key}"]`);
      if (el) el.value = u.est(r);
    }
  }

  function bindParams() {
    const box = $('#params');
    const apply = (e, live) => {
      const t = e.target;
      if (t.dataset.auto) {
        S.params[t.dataset.auto] = t.checked;
        if (!t.checked) {
          const u = PARAM_UI.find((x) => x.auto === t.dataset.auto);
          const r = curSet() && curSet().result;
          if (r) S.params[u.key] = u.est(r);
        }
        renderParams();
      } else if (t.dataset.k) {
        const k = t.dataset.k;
        if (t.type === 'checkbox') S.params[k] = t.checked;
        else if (t.type === 'range' || t.type === 'number') {
          const v = parseFloat(t.value);
          if (!isFinite(v)) return;
          S.params[k] = v;
          if (t.type === 'range') t.nextElementSibling.textContent = v.toFixed(2);
        } else S.params[k] = t.value;
      } else return;
      saveParams();
      markAllStale();
      renderSetList();
      scheduleReanalyze(live ? 450 : 200);
    };
    box.addEventListener('input', (e) => { if (e.target.type === 'range') apply(e, true); });
    box.addEventListener('change', (e) => apply(e, false));
    $('#btnResetParams').addEventListener('click', () => {
      S.params = { ...Analysis.DEFAULTS }; saveParams(); markAllStale(); renderParams(); renderSetList(); scheduleReanalyze(50);
    });
  }

  /* ---------- 뷰어 ---------- */
  const cv = $('#cv'), ctx = cv.getContext('2d');
  let comp = null, compKey = '', compCanvas = document.createElement('canvas');

  function lutFor(im, kind) {
    im.lut = im.lut || {};
    if (im.lut[kind]) return im.lut[kind];
    const s = IP.sortedSample(kind === 'phase' ? im.phase : im.fluor, null, 80000);
    const lo = IP.pct(s, kind === 'phase' ? 0.5 : 1), hi = IP.pct(s, kind === 'phase' ? 99.5 : 99.8);
    return (im.lut[kind] = { lo, hi: Math.max(hi, lo + 1) });
  }

  function statusArray(set) {
    const r = set.result, a = new Uint8Array(r.cells.length + 1);
    for (const c of r.cells) a[c.id] = Report.status(set, c).inc ? 1 : 2;
    return a;
  }

  function buildComposite(set, thick, forExport) {
    const dapi = imgOf(set, 'dapi');
    const W = dapi.w, H = dapi.h, n = W * H, L = S.view.layers, G = S.view.gain;
    const R = new Float32Array(n), Gc = new Float32Array(n), B = new Float32Array(n);
    const chans = [];
    const anyFluor = (L.dapi && dapi) || (L.meas && imgOf(set, 'meas'));
    if (L.phase && imgOf(set, 'phase')) chans.push({ im: imgOf(set, 'phase'), kind: 'phase', off: set.off.phase, col: [1, 1, 1], wgt: anyFluor ? 0.55 : 1, g: G.phase });
    if (L.dapi) chans.push({ im: dapi, kind: 'fluor', off: { dx: 0, dy: 0 }, col: [0.12, 0.42, 1], wgt: 1, g: G.dapi });
    if (L.meas && imgOf(set, 'meas')) chans.push({ im: imgOf(set, 'meas'), kind: 'fluor', off: set.off.meas, col: [1, 0.12, 0.1], wgt: 1, g: G.meas });
    for (const c of chans) {
      if (c.im.w !== W || c.im.h !== H) continue;
      const data = c.kind === 'phase' ? c.im.phase : c.im.fluor, lut = lutFor(c.im, c.kind);
      const sc = c.g / (lut.hi - lut.lo), lo = lut.lo;
      const cr = c.col[0] * c.wgt, cg = c.col[1] * c.wgt, cb = c.col[2] * c.wgt;
      const dx = c.off.dx || 0, dy = c.off.dy || 0;
      for (let y = 0; y < H; y++) {
        const sy = y + dy; if (sy < 0 || sy >= H) continue;
        const row = y * W, srow = sy * W;
        const x0 = Math.max(0, -dx), x1 = Math.min(W, W - dx);
        for (let x = x0; x < x1; x++) {
          let v = (data[srow + x + dx] - lo) * sc;
          if (v <= 0) continue; if (v > 1) v = 1;
          R[row + x] += v * cr; Gc[row + x] += v * cg; B[row + x] += v * cb;
        }
      }
    }
    const img = new ImageData(W, H), px = img.data;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      px[j] = R[i] * 255; px[j + 1] = Gc[i] * 255; px[j + 2] = B[i] * 255; px[j + 3] = 255;
    }
    const res = set.result;
    if (res && !set.error && (L.nuc || L.cell)) {
      const st = statusArray(set);
      res._b = res._b || {};
      const key = thick ? 't' : 'n';
      if (!res._b[key]) res._b[key] = { nuc: IP.boundaries(res.nucLab, W, H, thick), cell: IP.boundaries(res.cellLab, W, H, thick) };
      const bn = res._b[key].nuc, bc = res._b[key].cell;
      const sel = forExport ? null : S.sel;
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        let col = null;
        if (L.cell && bc[i]) {
          const l = res.cellLab[i];
          col = l === sel ? [255, 255, 255] : st[l] === 1 ? [255, 214, 10] : [125, 125, 125];
        }
        if (L.nuc && bn[i]) {
          const l = res.nucLab[i];
          col = l === sel ? [255, 255, 255] : st[l] === 1 ? [0, 229, 255] : [150, 150, 150];
        }
        if (col) { px[j] = col[0]; px[j + 1] = col[1]; px[j + 2] = col[2]; }
      }
    }
    return img;
  }

  function invalidate() { compKey = ''; drawViewer(); }

  function ensureComposite() {
    const set = curSet();
    if (!set || !imgOf(set, 'dapi')) { comp = null; return null; }
    const thick = S.view.scale < 0.8;
    const key = [set.id, set.ver, set.stale, JSON.stringify(S.view.layers), JSON.stringify(S.view.gain), JSON.stringify(set.off),
                 thick, S.sel, JSON.stringify(set.manual)].join('|');
    if (key !== compKey) {
      comp = buildComposite(set, thick, false);
      compCanvas.width = comp.width; compCanvas.height = comp.height;
      compCanvas.getContext('2d').putImageData(comp, 0, 0);
      compKey = key;
    }
    return comp;
  }

  function fitView() {
    const set = curSet(), dapi = imgOf(set, 'dapi');
    if (!dapi) return;
    const r = cv.parentElement.getBoundingClientRect();
    const s = Math.min(r.width / dapi.w, r.height / dapi.h) * 0.98;
    S.view.scale = s;
    S.view.ox = (r.width - dapi.w * s) / 2;
    S.view.oy = (r.height - dapi.h * s) / 2;
    S.view.fitted = true;
  }

  function drawViewer() {
    const box = cv.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(box.width * dpr)), H = Math.max(1, Math.round(box.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0b0d10'; ctx.fillRect(0, 0, W, H);
    const set = curSet();
    $('#empty').classList.toggle('show', !set || !imgOf(set, 'dapi'));
    if (!set || !imgOf(set, 'dapi')) return;
    if (!S.view.fitted) fitView();
    if (!ensureComposite()) return;
    const v = S.view;
    ctx.setTransform(dpr * v.scale, 0, 0, dpr * v.scale, dpr * v.ox, dpr * v.oy);
    ctx.imageSmoothingEnabled = v.scale < 1.5;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(compCanvas, 0, 0);
    const res = set.result;
    if (res && !set.error && v.layers.num && v.scale > 0.3) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const fs = Math.max(10, Math.min(15, 11 * Math.sqrt(v.scale / 0.6)));
      ctx.font = `600 ${fs}px "Segoe UI", "Malgun Gothic", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (const c of res.cells) {
        const sx = v.ox + (c.x + 0.5) * v.scale, sy = v.oy + (c.y + 0.5) * v.scale;
        if (sx < -20 || sy < -20 || sx > box.width + 20 || sy > box.height + 20) continue;
        const inc = Report.status(set, c).inc;
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.strokeText(String(c.id), sx, sy);
        ctx.fillStyle = c.id === S.sel ? '#ffffff' : inc ? '#fff6c2' : '#9a9a9a';
        ctx.fillText(String(c.id), sx, sy);
      }
    }
  }

  function toImage(ev) {
    const r = cv.getBoundingClientRect();
    const x = (ev.clientX - r.left - S.view.ox) / S.view.scale, y = (ev.clientY - r.top - S.view.oy) / S.view.scale;
    return { x: Math.floor(x), y: Math.floor(y) };
  }
  function cellAt(ev) {
    const set = curSet(); if (!set || !set.result) return null;
    const p = toImage(ev), r = set.result;
    if (p.x < 0 || p.y < 0 || p.x >= r.w || p.y >= r.h) return null;
    const l = r.cellLab[p.y * r.w + p.x];
    return l ? r.cells[l - 1] : null;
  }

  function zoomAt(f, cx, cy) {
    const v = S.view, ns = Math.max(0.05, Math.min(16, v.scale * f));
    v.ox = cx - (cx - v.ox) * (ns / v.scale);
    v.oy = cy - (cy - v.oy) * (ns / v.scale);
    v.scale = ns;
    drawViewer();
  }

  function bindViewer() {
    let drag = null;
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    cv.addEventListener('mousedown', (e) => { drag = { x: e.clientX, y: e.clientY, ox: S.view.ox, oy: S.view.oy, moved: false }; });
    window.addEventListener('mousemove', (e) => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        if (drag.moved) { S.view.ox = drag.ox + dx; S.view.oy = drag.oy + dy; drawViewer(); }
        return;
      }
      if (e.target === cv) hover(e); else $('#tip').classList.remove('show');
    });
    window.addEventListener('mouseup', (e) => {
      if (drag && !drag.moved && e.target === cv) {
        const c = cellAt(e);
        selectCell(c ? c.id : null, false);
      }
      drag = null;
    });
    cv.addEventListener('mouseleave', () => $('#tip').classList.remove('show'));
    cv.addEventListener('dblclick', () => { S.view.fitted = false; drawViewer(); });
    $('#zoomIn').addEventListener('click', () => { const r = cv.getBoundingClientRect(); zoomAt(1.4, r.width / 2, r.height / 2); });
    $('#zoomOut').addEventListener('click', () => { const r = cv.getBoundingClientRect(); zoomAt(1 / 1.4, r.width / 2, r.height / 2); });
    $('#zoomFit').addEventListener('click', () => { S.view.fitted = false; drawViewer(); });
    new ResizeObserver(() => { if (S.view.fitted) S.view.fitted = false; drawViewer(); }).observe(cv.parentElement);
  }

  function hover(e) {
    const tip = $('#tip'), set = curSet();
    const c = cellAt(e);
    if (!c) { tip.classList.remove('show'); return; }
    const st = Report.status(set, c);
    tip.innerHTML = `<b>세포 ${c.id}</b> · ${st.inc ? '<span class="ok-t">분석 포함</span>' : `<span class="no-t">제외: ${escH(st.why)}</span>`}<br>
      Fn/c <b>${fmt(c.ratio, 3)}</b> · 핵 ${fmt(c.nPct, 1)}%<br><span class="muted">핵 ${fmt(c.Fn, 1)} · 세포질 ${fmt(c.Fc, 1)}</span>`;
    const r = cv.parentElement.getBoundingClientRect();
    let x = e.clientX - r.left + 14, y = e.clientY - r.top + 14;
    tip.classList.add('show');
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    if (x + tw > r.width - 4) x = e.clientX - r.left - tw - 14;
    if (y + th > r.height - 4) y = e.clientY - r.top - th - 14;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }

  function renderViewerTitle() {
    const set = curSet();
    $('#curTitle').textContent = set ? set.name : '사진을 불러와 주세요';
    const d = set && imgOf(set, 'dapi');
    $('#curSub').textContent = set ? `${set.group}${d ? ` · ${d.w}×${d.h}px · ${d.fmt.toUpperCase()}${d.bits > 8 ? ' ' + d.bits + 'bit' : ''}` : ''}` : '';
  }

  function renderLayers() {
    const L = S.view.layers;
    const items = [['phase', '위상차', 'sw-phase'], ['dapi', 'DAPI', 'sw-dapi'], ['meas', 'TRITC', 'sw-meas'],
                   ['nuc', '핵 윤곽', 'sw-nuc'], ['cell', '세포 윤곽', 'sw-cell'], ['num', '번호', 'sw-num']];
    $('#layers').innerHTML = items.map(([k, t, c]) => `<button class="layer${L[k] ? ' on' : ''}" data-layer="${k}" aria-pressed="${L[k]}"><i class="${c}"></i>${t}</button>`).join('');
    $('#gains').innerHTML = ['phase', 'dapi', 'meas'].map((k) => `<label><span>${ROLE_LABEL[k]}</span><input type="range" min="0.3" max="4" step="0.05" value="${S.view.gain[k]}" data-gain="${k}"></label>`).join('');
  }
  function bindLayers() {
    $('#layers').addEventListener('click', (e) => {
      const b = e.target.closest('[data-layer]'); if (!b) return;
      const k = b.dataset.layer; S.view.layers[k] = !S.view.layers[k];
      renderLayers(); drawViewer();
    });
    $('#gains').addEventListener('input', (e) => {
      const k = e.target.dataset.gain; if (!k) return;
      S.view.gain[k] = parseFloat(e.target.value); drawViewer();
    });
  }

  /* ---------- 채널 위치 맞추기 막대 ---------- */
  function renderAlignBar() {
    const set = curSet(), bar = $('#alignBar');
    if (!set || !imgOf(set, 'dapi')) { bar.classList.add('disabled'); }
    else bar.classList.remove('disabled');
    const o = (r) => (set ? set.off[r] : { dx: 0, dy: 0 });
    const has = (r) => !!(set && imgOf(set, r));
    const a = S.activeAlign;
    const score = (r) => { const s = set && set.off[r].score; return s == null ? '' : `<span class="score ${s < 0.25 ? 'low' : ''}" title="자동 맞추기 일치도 (높을수록 확실)">일치도 ${fmt(s)}</span>`; };
    bar.innerHTML = `
      <div class="ab-title">채널 위치 맞추기<span class="help" tabindex="0" data-help="DAPI 사진을 기준으로 위상차·TRITC 사진을 픽셀 단위로 옮겨 겹쳐요. 방향키로 1픽셀, Shift+방향키로 10픽셀씩 움직일 수 있어요.">?</span></div>
      <div class="ab-ch">
        ${['phase', 'meas'].map((r) => `<button class="seg${a === r ? ' on' : ''}" data-align="${r}"${has(r) ? '' : ' disabled'}>
          <i class="sw-${r}"></i>${ROLE_LABEL[r]} <span class="mono">X ${o(r).dx} · Y ${o(r).dy}</span></button>`).join('')}
      </div>
      <div class="ab-pad">
        <button data-nudge="-1,0" title="왼쪽 (←)">←</button><button data-nudge="0,-1" title="위 (↑)">↑</button>
        <button data-nudge="0,1" title="아래 (↓)">↓</button><button data-nudge="1,0" title="오른쪽 (→)">→</button>
      </div>
      <div class="ab-actions">
        <button class="btn tiny" id="btnAuto">자동 맞추기</button>
        <button class="btn tiny ghost" id="btnZero">0으로</button>
        <button class="btn tiny ghost" id="btnAll" title="장비 때문에 매번 같은 만큼 밀린다면 유용해요">모든 세트에 같은 값</button>
        ${score(a)}
      </div>`;
  }

  function nudge(dx, dy) {
    const set = curSet(); if (!set || !imgOf(set, S.activeAlign)) return;
    const o = set.off[S.activeAlign];
    set.off[S.activeAlign] = { dx: o.dx - dx, dy: o.dy - dy, score: null, auto: false };
    set.stale = true;
    renderAlignBar(); drawViewer(); renderSetList();
    scheduleReanalyze(500);
  }

  function bindAlignBar() {
    const bar = $('#alignBar');
    bar.addEventListener('click', async (e) => {
      const set = curSet(); if (!set) return;
      const ch = e.target.closest('[data-align]');
      if (ch) { S.activeAlign = ch.dataset.align; renderAlignBar(); return; }
      const nd = e.target.closest('[data-nudge]');
      if (nd) { const [x, y] = nd.dataset.nudge.split(',').map(Number); nudge(x, y); return; }
      if (e.target.id === 'btnAuto') {
        await autoAlign(set, S.activeAlign, false);
        renderAlignBar(); renderSetList(); invalidate(); analyzeCurrent();
      } else if (e.target.id === 'btnZero') {
        set.off[S.activeAlign] = { dx: 0, dy: 0, score: null };
        set.stale = true; renderAlignBar(); invalidate(); scheduleReanalyze(200);
      } else if (e.target.id === 'btnAll') {
        const o = set.off[S.activeAlign];
        S.sets.forEach((s) => { if (s !== set) { s.off[S.activeAlign] = { dx: o.dx, dy: o.dy, score: null }; s.stale = true; } });
        renderSetList();
        toast(`모든 세트의 ${ROLE_LABEL[S.activeAlign]} 보정값을 X ${o.dx}, Y ${o.dy}로 맞췄어요`);
      }
    });
  }

  /* ---------- 오른쪽 패널 ---------- */
  function selectCell(id, center) {
    S.sel = id;
    const set = curSet();
    if (center && id && set && set.result) {
      const c = set.result.cells[id - 1];
      const r = cv.parentElement.getBoundingClientRect();
      if (S.view.scale < 1.2) {
        S.view.scale = 1.6;
      }
      S.view.ox = r.width / 2 - c.x * S.view.scale;
      S.view.oy = r.height / 2 - c.y * S.view.scale;
    }
    drawViewer(); renderSelBox(); highlightRow();
  }

  function toggleCell(id) {
    const set = curSet(); if (!set || !set.result) return;
    const c = set.result.cells[id - 1]; if (!c) return;
    const st = Report.status(set, c);
    const computable = c.fnb > 0 && c.fcb > 0 && isFinite(c.ratio);
    if (st.inc) set.manual[id] = 'exclude';
    else if (!computable) { toast('이 세포는 세포질이 배경보다 어둡거나 영역이 없어서 계산할 수 없어요', 'err'); return; }
    else set.manual[id] = c.autoReasons.length ? 'include' : undefined;
    if (set.manual[id] === undefined) delete set.manual[id];
    drawViewer(); renderRight(); renderSetList();
  }

  function renderSelBox() {
    const box = $('#selBox'); if (!box) return;
    const set = curSet();
    if (!set || !set.result || !S.sel) { box.innerHTML = '<p class="muted small">사진이나 표에서 세포를 누르면 자세히 볼 수 있어요. 잘못 잡힌 세포는 여기서 뺄 수 있어요.</p>'; return; }
    const c = set.result.cells[S.sel - 1], st = Report.status(set, c), R = set.result;
    box.innerHTML = `
      <div class="sel-head"><b>세포 ${c.id}</b>${st.inc ? '<span class="chip ok">분석 포함</span>' : `<span class="chip">제외 · ${escH(st.why)}</span>`}
        <button class="btn tiny ${st.inc ? 'ghost' : ''}" id="btnToggle">${st.inc ? '이 세포 빼기' : '다시 넣기'}</button></div>
      <div class="sel-grid">
        <div><span>Fn/c</span><b>${fmt(c.ratio, 3)}</b></div>
        <div><span>핵 %</span><b>${fmt(c.nPct, 1)}</b></div>
        <div><span>세포질 %</span><b>${fmt(c.cPct, 1)}</b></div>
        <div><span>핵 평균 Fn</span>${fmt(c.Fn, 1)}</div>
        <div><span>세포질 평균 Fc</span>${fmt(c.Fc, 1)}</div>
        <div><span>배경 Fb</span>${fmt(R.FbUsed, 1)}</div>
        <div><span>핵 면적</span>${c.nucArea}px</div>
        <div><span>세포질 면적</span>${c.cytN}px</div>
        <div><span>위치</span>${Math.round(c.x)}, ${Math.round(c.y)}</div>
      </div>`;
  }

  function highlightRow() {
    $$('#cellTable tr[data-id]').forEach((tr) => tr.classList.toggle('sel', +tr.dataset.id === S.sel));
    const row = $(`#cellTable tr[data-id="${S.sel}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  function renderRight() {
    renderImgTab();
    renderAllTab();
  }

  function renderImgTab() {
    const box = $('#tab-img'), set = curSet();
    if (!set) { box.innerHTML = '<p class="muted pad">왼쪽에 사진을 넣으면 여기에 결과가 나와요.</p>'; return; }
    const dapiIm = imgOf(set, 'dapi');
    const unsureBox = set.unsure && dapiIm ? `<div class="warn">DAPI와 TRITC가 둘 다 흑백 사진이라 어느 쪽이 DAPI인지 알 수 없어서, 파일 이름 순서로 <b>${escH(dapiIm.name)}</b> 사진을 DAPI로 정했어요. 하늘색 핵 윤곽이 실제 핵 위에 있는지 확인해 주세요.
        <div class="warn-actions"><button class="btn tiny" id="btnUnsureOk">맞아요</button><button class="btn tiny" id="btnSwap">DAPI ↔ TRITC 바꾸기</button></div></div>` : '';
    if (set.error) {
      box.innerHTML = `${unsureBox}<div class="warn err">${escH(set.error)}</div>` + (set.errorForce
        ? '<div class="warn-actions"><button class="btn tiny" id="btnForce">그래도 분석하기</button><span class="muted small">사진이 맞는데도 뜨면 눌러요 (예: 핵이 화면을 꽉 채운 사진)</span></div>'
        : '<p class="muted small pad">왼쪽 세트 카드에서 각 칸에 맞는 사진을 골라 주세요.</p>');
      return;
    }
    if (!set.result) { box.innerHTML = '<p class="muted pad">분석 중이에요…</p>'; return; }
    const R = set.result, sm = Report.setSummary(set);
    box.innerHTML = `${unsureBox}
      <div class="stats">
        <div class="stat"><b>${sm.n}</b><span>분석한 세포<br><small>검출 ${sm.detected}개 중</small></span></div>
        <div class="stat"><b>${fmt(sm.ratioMean, 2)}</b><span>Fn/c 평균<br><small>SD ${fmt(sm.ratioSD, 2)}</small></span></div>
        <div class="stat"><b>${fmt(sm.nPctMean, 1)}<em>%</em></b><span>핵 비율 평균<br><small>세포질 ${fmt(100 - sm.nPctMean, 1)}%</small></span></div>
      </div>
      <div class="bg-row">
        <div><span class="muted">배경 Fb</span> <b>${fmt(R.FbUsed, 1)}</b> <span class="muted small">${!S.params.subtractBg ? '(배경 빼기 꺼짐)' : set.bgManual != null ? '(직접 입력)' : `(자동 · SD ${fmt(R.sdBg, 1)})`}</span></div>
        <label class="bg-in">직접 입력 <input type="number" id="bgManual" step="0.1" placeholder="${fmt(R.bgAuto, 1)}" value="${set.bgManual != null ? set.bgManual : ''}"></label>
      </div>
      ${R.warnings.map((w) => `<div class="warn">${escH(w)}</div>`).join('')}
      <div id="selBox" class="sel-box"></div>
      <div class="table-wrap fill"><table id="cellTable" class="tbl">
        <thead><tr><th>#</th><th title="핵 평균 밝기">핵 Fn</th><th title="세포질 평균 밝기">세포질 Fc</th><th>Fn/c</th><th>핵 %</th><th>상태</th></tr></thead>
        <tbody>${R.cells.map((c) => {
          const st = Report.status(set, c);
          return `<tr data-id="${c.id}" class="${st.inc ? '' : 'ex'}${c.id === S.sel ? ' sel' : ''}">
            <td>${c.id}</td><td>${fmt(c.Fn, 1)}</td><td>${fmt(c.Fc, 1)}</td><td><b>${fmt(c.ratio, 2)}</b></td><td>${fmt(c.nPct, 1)}</td>
            <td class="st" title="${escH(st.why)}">${st.inc ? (st.why ? '포함(직접)' : '포함') : escH(st.why)}</td></tr>`;
        }).join('')}</tbody></table></div>`;
    renderSelBox();
  }

  /* DAPI와 TRITC 칸 맞바꾸기 (위치 보정은 DAPI 기준이라 새로 맞춤) */
  async function swapDapiMeas(set) {
    [set.slots.dapi, set.slots.meas] = [set.slots.meas, set.slots.dapi];
    set.off = { phase: { dx: 0, dy: 0, score: null }, meas: { dx: 0, dy: 0, score: null } };
    set.unsure = false; set.forceDapi = false;
    set.stale = true; set.result = null; set.manual = {}; S.sel = null;
    busy(true, '채널 위치 맞추는 중…'); await sleep(10);
    await autoAlign(set, null, true);
    busy(false);
    renderSetList(); S.view.fitted = false;
    await analyzeCurrent();
    toast('DAPI와 TRITC 칸을 바꿨어요');
  }

  function bindRight() {
    $('#tab-img').addEventListener('click', (e) => {
      if (e.target.id === 'btnToggle') { toggleCell(S.sel); return; }
      const set = curSet();
      if (set && e.target.id === 'btnForce') { set.forceDapi = true; set.stale = true; analyzeCurrent(); return; }
      if (set && e.target.id === 'btnUnsureOk') { set.unsure = false; renderSetList(); renderRight(); return; }
      if (set && e.target.id === 'btnSwap') { swapDapiMeas(set); return; }
      const tr = e.target.closest('tr[data-id]');
      if (tr) selectCell(+tr.dataset.id, true);
    });
    $('#tab-img').addEventListener('change', (e) => {
      if (e.target.id !== 'bgManual') return;
      const set = curSet(); const v = e.target.value.trim();
      set.bgManual = v === '' ? null : parseFloat(v);
      if (set.bgManual != null && !isFinite(set.bgManual)) set.bgManual = null;
      set.stale = true; analyzeCurrent();
    });
    $$('.tabs button').forEach((b) => b.addEventListener('click', () => {
      $$('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
      $('#tab-img').classList.toggle('hidden', b.dataset.tab !== 'img');
      $('#tab-all').classList.toggle('hidden', b.dataset.tab !== 'all');
      if (b.dataset.tab === 'all') renderAllTab();
    }));
    $('#tab-all').addEventListener('click', (e) => {
      const m = e.target.closest('[data-metric]');
      if (m) { S.metric = m.dataset.metric; renderAllTab(); return; }
      const tr = e.target.closest('tr[data-set]');
      if (tr) selectSet(tr.dataset.set);
      if (e.target.id === 'btnAnalyzeRest') analyzeAll();
    });
  }

  function niceTicks(max) {
    if (!(max > 0)) max = 1;
    const raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const top = Math.ceil(max / step) * step;
    const t = []; for (let v = 0; v <= top + 1e-9; v += step) t.push(+v.toFixed(6));
    return { ticks: t, top };
  }

  function renderPlot(groups) {
    const metric = S.metric;
    const W = 360, H = 230, m = { l: 40, r: 10, t: 12, b: 34 };
    const vals = groups.map((g) => (metric === 'ratio' ? g.ratios : g.pcts));
    const all = vals.flat().filter(isFinite);
    if (!all.length) return '<p class="muted small">분석된 세포가 없어요.</p>';
    const { ticks, top } = metric === 'ratio' ? niceTicks(Math.max(...all) * 1.05) : { ticks: [0, 25, 50, 75, 100], top: 100 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b, bw = pw / groups.length;
    const y = (v) => m.t + ph - (v / top) * ph;
    let s = `<svg viewBox="0 0 ${W} ${H}" class="plot" role="img" aria-label="그룹별 ${metric === 'ratio' ? 'Fn/c' : '핵 %'} 점 그래프">`;
    ticks.forEach((t) => {
      s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}" class="grid"/>`;
      s += `<text x="${m.l - 6}" y="${y(t)}" class="ax" text-anchor="end" dominant-baseline="middle">${t}</text>`;
    });
    if (metric === 'ratio' && top >= 1) s += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(1)}" y2="${y(1)}" class="ref"/><text x="${W - m.r}" y="${y(1) - 4}" class="ax" text-anchor="end">1 = 핵·세포질 같음</text>`;
    groups.forEach((g, gi) => {
      const cx = m.l + bw * (gi + 0.5), col = SERIES[gi % SERIES.length];
      const v = vals[gi].filter(isFinite);
      v.forEach((val, i) => {
        const j = (((i * 2654435761) % 1000) / 1000 - 0.5) * Math.min(bw * 0.5, 60);
        s += `<circle cx="${(cx + j).toFixed(1)}" cy="${y(val).toFixed(1)}" r="4" fill="${col}" fill-opacity="0.55" stroke="var(--surface)" stroke-width="1"><title>${escH(g.name)} · ${metric === 'ratio' ? 'Fn/c ' + fmt(val, 3) : '핵 ' + fmt(val, 1) + '%'}</title></circle>`;
      });
      const mean = Report.mean(v), sdv = Report.sd(v);
      if (isFinite(mean)) {
        const hw = Math.min(bw * 0.32, 40);
        if (isFinite(sdv)) s += `<line x1="${cx}" x2="${cx}" y1="${y(Math.min(top, mean + sdv))}" y2="${y(Math.max(0, mean - sdv))}" class="err"/>`;
        s += `<line x1="${cx - hw}" x2="${cx + hw}" y1="${y(mean)}" y2="${y(mean)}" class="mean"><title>${escH(g.name)} 평균 ${fmt(mean, metric === 'ratio' ? 3 : 1)}</title></line>`;
      }
      const label = g.name.length > 10 ? g.name.slice(0, 9) + '…' : g.name;
      s += `<text x="${cx}" y="${H - m.b + 16}" class="xl" text-anchor="middle">${escH(label)}</text>`;
      s += `<text x="${cx}" y="${H - m.b + 29}" class="ax" text-anchor="middle">n=${v.length}</text>`;
    });
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${m.t + ph}" y2="${m.t + ph}" class="axis"/></svg>`;
    return s;
  }

  function renderAllTab() {
    const box = $('#tab-all');
    if (box.classList.contains('hidden')) return;
    const done = S.sets.filter((s) => s.result);
    if (!S.sets.length) { box.innerHTML = '<p class="muted pad">아직 분석한 사진이 없어요.</p>'; return; }
    const groups = Report.groupSummary(done);
    const stale = S.sets.filter((s) => s.stale || !s.result).length;
    box.innerHTML = `
      ${stale ? `<div class="warn">아직 분석하지 않았거나 설정이 바뀐 세트가 ${stale}개 있어요. <button class="btn tiny" id="btnAnalyzeRest">지금 분석</button></div>` : ''}
      <h3>그룹별 요약</h3>
      <div class="table-wrap short"><table class="tbl">
        <thead><tr><th>그룹</th><th>사진</th><th>세포</th><th>Fn/c 평균 ± SD</th><th>SEM</th><th>핵 %</th></tr></thead>
        <tbody>${groups.map((g, i) => `<tr><td><i class="dot" style="background:${SERIES[i % SERIES.length]}"></i>${escH(g.name)}</td><td>${g.images}</td><td>${g.n}</td>
          <td><b>${fmt(g.ratioMean, 3)}</b> ± ${fmt(g.ratioSD, 3)}</td><td>${fmt(g.ratioSEM, 3)}</td><td>${fmt(g.nPctMean, 1)}</td></tr>`).join('')}</tbody></table></div>
      <div class="plot-head"><h3>세포별 분포</h3>
        <div class="seg-group"><button class="seg${S.metric === 'ratio' ? ' on' : ''}" data-metric="ratio">Fn/c</button><button class="seg${S.metric === 'pct' ? ' on' : ''}" data-metric="pct">핵 %</button></div></div>
      ${renderPlot(groups)}
      <p class="muted small">점 하나 = 세포 하나 · 가로선 = 평균 · 세로선 = ±SD</p>
      <h3>사진별</h3>
      <div class="table-wrap short"><table class="tbl">
        <thead><tr><th>사진</th><th>그룹</th><th>세포</th><th>Fn/c</th><th>배경</th></tr></thead>
        <tbody>${S.sets.map((s) => { const sm = Report.setSummary(s); return `<tr data-set="${s.id}" class="${s.id === S.cur ? 'sel' : ''}"><td>${escH(s.name)}</td><td>${escH(s.group)}</td>
          <td>${sm ? sm.n : '–'}</td><td>${sm ? fmt(sm.ratioMean, 3) : '–'}</td><td>${s.result ? fmt(s.result.FbUsed, 1) : '–'}</td></tr>`; }).join('')}</tbody></table></div>`;
  }

  /* ---------- 저장 ---------- */
  function stamp() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  async function saveBlob(blob, name, desc, mime, ext) {
    if (window.showSaveFilePicker) {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: desc, accept: { [mime]: [ext] } }] });
        const w = await h.createWritable(); await w.write(blob); await w.close();
        return h.name;
      } catch (e) {
        if (e.name === 'AbortError') return null;
        console.warn('저장 대화상자 실패, 다운로드로 대체', e);
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return name + ' (다운로드 폴더)';
  }

  function workbookBytes() {
    S.sets.forEach((s) => {
      s.fileNames = {};
      ROLES.forEach((r) => { const im = imgOf(s, r); s.fileNames[r] = im ? im.name : ''; });
    });
    return Report.buildWorkbook(S.sets, S.params, { date: new Date().toLocaleString('ko-KR'), version: VERSION, credit: typeof CREDIT !== 'undefined' ? CREDIT : null });
  }

  async function exportExcel() {
    if (!S.sets.length) { toast('먼저 사진을 넣어 주세요', 'err'); return; }
    if (S.sets.some((s) => s.stale || !s.result)) await analyzeAll();
    if (!S.sets.some((s) => s.result)) { toast('분석된 세트가 없어요', 'err'); return; }
    const bytes = workbookBytes();
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const saved = await saveBlob(blob, `FnC_결과_${stamp()}.xlsx`, '엑셀 통합 문서', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx');
    if (!saved) return;
    const left = S.sets.filter((s) => !s.result).length, unsure = S.sets.filter((s) => s.result && s.unsure).length;
    const extra = [left ? `확인 필요한 세트 ${left}개는 빠졌어요` : '', unsure ? `DAPI 칸을 확인 안 한 세트가 ${unsure}개 있어요` : ''].filter(Boolean);
    toast(`엑셀로 저장했어요: ${saved}${extra.length ? ' · ' + extra.join(' · ') : ''}`, extra.length ? 'err' : '');
  }

  async function exportPng() {
    const set = curSet(); if (!set || !imgOf(set, 'dapi')) return;
    const img = buildComposite(set, true, true);
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.putImageData(img, 0, 0);
    if (set.result && S.view.layers.num) {
      g.font = '600 14px "Segoe UI", "Malgun Gothic", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
      for (const cell of set.result.cells) {
        const inc = Report.status(set, cell).inc;
        g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.85)'; g.strokeText(String(cell.id), cell.x, cell.y);
        g.fillStyle = inc ? '#fff6c2' : '#9a9a9a'; g.fillText(String(cell.id), cell.x, cell.y);
      }
    }
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const saved = await saveBlob(blob, `${set.name}_확인용.png`, 'PNG 그림', 'image/png', '.png');
    if (saved) toast(`그림을 저장했어요: ${saved}`);
  }

  /* ---------- 키보드 ---------- */
  function bindKeys() {
    window.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t && t.closest && t.closest('input,select,textarea,summary')) return;
      if (!$('#help').classList.contains('hidden')) { if (e.key === 'Escape') $('#help').classList.add('hidden'); return; }
      const step = e.shiftKey ? 10 : 1;
      const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (map[e.key]) { e.preventDefault(); nudge(...map[e.key]); return; }
      if ((e.key === 'x' || e.key === 'X' || e.key === 'Delete') && S.sel) { toggleCell(S.sel); return; }
      if (e.key === 'Escape') selectCell(null);
    });
  }

  /* ---------- 도움말 툴팁 ---------- */
  function bindHelpTips() {
    const pop = $('#helpPop');
    const show = (el) => {
      pop.textContent = el.dataset.help;
      pop.classList.add('show');
      // 마우스 커서는 아이콘 오른쪽 아래로 그려지므로, 말풍선은 아이콘 옆(오른쪽)에 충분히 띄워서 둔다
      const r = el.getBoundingClientRect(), gap = 16;
      pop.style.left = '0px'; pop.style.top = '0px';
      const pw = pop.offsetWidth, ph = pop.offsetHeight;
      let side = 'right', x = r.right + gap;
      if (x + pw > window.innerWidth - 8) { side = 'left'; x = r.left - gap - pw; }
      if (x < 8) { side = 'right'; x = Math.max(8, window.innerWidth - pw - 8); }
      let y = r.top + r.height / 2 - ph / 2;
      y = Math.max(8, Math.min(y, window.innerHeight - ph - 8));
      pop.dataset.side = side;
      pop.style.setProperty('--arrow-y', `${Math.max(10, Math.min(ph - 10, r.top + r.height / 2 - y))}px`);
      pop.style.left = x + 'px'; pop.style.top = y + 'px';
    };
    document.addEventListener('mouseover', (e) => { const h = e.target.closest('[data-help]'); if (h) show(h); });
    document.addEventListener('mouseout', (e) => { if (e.target.closest('[data-help]')) pop.classList.remove('show'); });
    document.addEventListener('focusin', (e) => { const h = e.target.closest('[data-help]'); if (h) show(h); });
    document.addEventListener('focusout', () => pop.classList.remove('show'));
  }

  /* ---------- 시작 ---------- */
  function renderAll() {
    renderSetList(); renderViewerTitle(); renderAlignBar(); renderParams(); renderRight(); drawViewer();
  }

  function bindTop() {
    const input = $('#fileInput'), drop = $('#drop');
    input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
    ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => {
      e.preventDefault();
      if (t === 'dragleave' && e.relatedTarget) return;
      drop.classList.remove('over');
    }));
    document.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
    $('#btnAnalyzeAll').addEventListener('click', analyzeAll);
    $('#btnExport').addEventListener('click', exportExcel);
    $('#btnPng').addEventListener('click', exportPng);
    $('#btnHelp').addEventListener('click', () => $('#help').classList.remove('hidden'));
    $('#help').addEventListener('click', (e) => { if (e.target.id === 'help' || e.target.closest('.close')) $('#help').classList.add('hidden'); });
    $('#btnAddSet').addEventListener('click', () => {
      const s = newSet({ phase: null, dapi: null, meas: null });
      S.sets.push(s); renderSetList(); selectSet(s.id, false);
    });
  }

  /* 사용법 창 아래 "만든 곳 · 기술문의" (credit.js) */
  function renderCredit() {
    const C = typeof CREDIT !== 'undefined' ? CREDIT : { name: '', contacts: () => [] };
    $('#creditName').textContent = C.name || '';
    $('#creditVersion').textContent = VERSION;
    const list = C.contacts ? C.contacts() : [], dd = $('#creditContact');
    $('#creditContactLabel').classList.toggle('off', !list.length);
    dd.classList.toggle('off', !list.length);
    dd.innerHTML = list.map((x) => (x.url
      ? `<a href="${escH(x.url)}" target="_blank" rel="noopener">${escH(x.text)}</a>` : escH(x.text))).join('<br>');
  }

  bindTop(); bindSetList(); bindParams(); bindViewer(); bindLayers(); bindAlignBar(); bindRight(); bindKeys(); bindHelpTips();
  renderCredit(); renderLayers(); renderAll();

  // 테스트·자동화용
  window.FNC = { S, addFiles, analyzeAll, analyzeCurrent, workbookBytes, selectSet, autoAlign, groupIntoSets, renderCredit };
})();
