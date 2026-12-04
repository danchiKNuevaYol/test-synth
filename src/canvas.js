export function mountCanvas(cv, model, getAudioFrame) {
  /* ---------- палитра и утилиты ---------- */
  const C = { bg:'#F2EFF1', base:'#DCD6DF', baseLip:'#BFB6C4', tone:'#A6A6E5', toneEdge:'#756897',
              plum:'#7D304D', plumEdge:'#4A1C30', ink:'#2D2634', milk:'#FFF9FC' };
  const RGB = {};
  for (const k in C) RGB[k] = [1, 3, 5].map(i => parseInt(C[k].slice(i, i + 2), 16));
  const mixc = (a, b, t) => {
    const p = RGB[a], q = RGB[b];
    return `rgb(${Math.round(p[0] + (q[0] - p[0]) * t)},${Math.round(p[1] + (q[1] - p[1]) * t)},${Math.round(p[2] + (q[2] - p[2]) * t)})`;
  };
  const al = (k, a) => `rgba(${RGB[k][0]},${RGB[k][1]},${RGB[k][2]},${a})`;
  const SANS = '"Golos Text", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = mq.matches;
  const onMq = e => { reduced = e.matches; };
  mq.addEventListener ? mq.addEventListener('change', onMq) : mq.addListener(onMq);

  const NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const noteName = n => NAMES[n % 12] + (Math.floor(n / 12) - 1);
  const tnow = () => performance.now() / 1000;
  let S = model.getSnapshot(), pos = 0, lastCur = -1;
  const ctx = cv.getContext('2d');
  let W = 0, H = 0, dpr = 1;
  function resize() {
    const r = cv.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    W = r.width; H = r.height;
    cv.width = Math.max(1, Math.round(W * dpr)); cv.height = Math.max(1, Math.round(H * dpr));
  }
  const observer = new ResizeObserver(resize);
  observer.observe(cv);
  resize();

  function geo() {
    const rw = Math.min(W - 32, 960);
    const wide = rw > 700;
    const gap = wide ? 5 : 3, edge = wide ? 26 : 22;
    const sw = (rw - edge * 2 - gap * 7) / 8;
    const H0 = clamp(rw * .13, 92, 125);
    const pad = 8, d = 8, lip = 16, cy = H * .487;
    const baseX = (W - rw) / 2, baseY = cy - H0 / 2;
    return { rw, gap, edge, sw, H0, pad, d, lip, cy, baseX, baseY, baseB:baseY + H0,
             sx0:baseX + edge, pitch:sw + gap, secT:baseY + pad, secH:H0 - pad * 2, rb:baseY + H0 + lip, gt:baseY - 34, gw:19, gh:16, legO:12, legI:9 };
  }
  const seamX = (g, k) => g.sx0 + k * g.pitch - g.gap / 2;

  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // контур секции: m = 0 — мягкие скругления, m = 1 — скошенные углы
  function shape(x, y, w, h, m, c, add) {
    c = Math.max(1, Math.min(c, w / 2 - 1, h / 2 - 1));
    const p = [[x+c,y],[x+w-c,y],[x+w,y+c],[x+w,y+h-c],[x+w-c,y+h],[x+c,y+h],[x,y+h-c],[x,y+c]];
    const cor = [[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
    const q = (i, j, k) => {
      const a = p[i], b = p[j];
      ctx.quadraticCurveTo(lerp(cor[k][0], (a[0]+b[0])/2, m), lerp(cor[k][1], (a[1]+b[1])/2, m), b[0], b[1]);
    };
    if (!add) ctx.beginPath();
    ctx.moveTo(p[0][0], p[0][1]);
    ctx.lineTo(p[1][0], p[1][1]); q(1,2,0);
    ctx.lineTo(p[3][0], p[3][1]); q(3,4,1);
    ctx.lineTo(p[5][0], p[5][1]); q(5,6,2);
    ctx.lineTo(p[7][0], p[7][1]); q(7,0,3);
    ctx.closePath();
  }

  /* ---------- анимационное состояние ---------- */
  const hits = new Array(8).fill(null);   // { t, rel }
  const M = new Array(8).fill(0);         // 0 — Тон, 1 — Импульс
  for (let i = 0; i < 8; i++) M[i] = i < S.split ? 0 : 1;
  const E = new Array(8).fill(0);
  const HV = new Array(8).fill(0);
  const spec = new Float32Array(48);
  let bxVis = null, mx = -999, my = -999, inside = false, drag = null;
  let last = performance.now() / 1000;

  function envAt(i, now, mm) {
    const h = hits[i]; if (!h) return 0;
    const age = now - h.t; if (age < 0) return 0;
    let tone = Math.min(age / .06, 1) * .85;
    if (h.rel != null && now >= h.rel) tone *= Math.exp(-(now - h.rel) / .35);
    const imp = Math.exp(-age / .12);
    return lerp(tone, imp, mm);
  }

  /* ---------- указатель ---------- */
  const pt = e => { const r = cv.getBoundingClientRect(); return { x:e.clientX - r.left, y:e.clientY - r.top }; };
  function inGrip(p, g, bx) {
    const dx = Math.abs(p.x - bx);
    if (dx <= g.gw + 6 && p.y >= g.gt - 6 && p.y <= g.gt + g.gh + 6) return true;   // хват с запасом
    return dx <= g.legO + 2 && p.y > g.gt + g.gh + 6 && p.y <= g.baseY + 2;         // ножки до края корпуса
  }
  function secAt(p, g) {
    if (p.y < g.secT || p.y > g.secT + g.secH) return -1;
    const x0 = g.sx0 - g.gap / 2, x1 = g.sx0 + 8 * g.pitch - g.gap / 2;
    if (p.x < x0 || p.x > x1) return -1;
    return clamp(Math.floor((p.x - x0) / g.pitch), 0, 7);
  }
  const inputs = new AbortController();
  const pointerOptions = { signal: inputs.signal };

  cv.addEventListener('pointerdown', e => {
    const p = pt(e), g = geo();
    cv.focus({ preventScroll:true });
    const bx = bxVis == null ? seamX(g, S.split) : bxVis;
    if (inGrip(p, g, bx)) {
      drag = { id:e.pointerId, off:p.x - bx };
      cv.setPointerCapture(e.pointerId);
      cv.style.cursor = 'grabbing';
      e.preventDefault();
      return;
    }
    const s = secAt(p, g);
    if (s >= 0) model.select(s);
  }, pointerOptions);
  cv.addEventListener('pointermove', e => {
    const p = pt(e), g = geo();
    mx = p.x; my = p.y; inside = true;
    if (drag && e.pointerId === drag.id) {
      const a = seamX(g, 0), b = seamX(g, 8);
      bxVis = clamp(p.x - drag.off, a, b);
      model.setSplit(Math.round((bxVis - a) / g.pitch));
      return;
    }
    const bx = bxVis == null ? seamX(g, S.split) : bxVis;
    cv.style.cursor = inGrip(p, g, bx) ? 'grab' : secAt(p, g) >= 0 ? 'pointer' : 'default';
  }, pointerOptions);
  const endDrag = e => {
    if (drag && (!e || e.pointerId === drag.id)) { drag = null; cv.style.cursor = 'default'; }
  };
  cv.addEventListener('pointerup', endDrag, pointerOptions);
  cv.addEventListener('pointercancel', endDrag, pointerOptions);
  cv.addEventListener('lostpointercapture', endDrag, pointerOptions);
  cv.addEventListener('pointerleave', () => { if (!drag) inside = false; }, pointerOptions);

  function drawBase(g) {
    const x = g.baseX, y = g.baseY, w = g.rw, h = g.H0, r = 12, lb = y + h + g.lip;
    // передняя кромка литого пластика
    ctx.beginPath();
    ctx.moveTo(x, y + h - r);
    ctx.lineTo(x, lb - r);
    ctx.quadraticCurveTo(x, lb, x + r, lb + 1);
    ctx.quadraticCurveTo(x + w / 2, lb + 5, x + w - r, lb + 1);
    ctx.quadraticCurveTo(x + w, lb, x + w, lb - r);
    ctx.lineTo(x + w, y + h - r);
    ctx.closePath();
    ctx.fillStyle = C.baseLip; ctx.fill();
    ctx.strokeStyle = al('ink', .35); ctx.lineWidth = 1; ctx.stroke();
    // верхняя плоскость
    rr(x, y, w, h, r);
    ctx.fillStyle = C.base; ctx.fill();
    ctx.strokeStyle = al('ink', .35); ctx.stroke();
    // свет сверху слева
    ctx.strokeStyle = al('milk', .9);
    ctx.beginPath(); ctx.moveTo(x + r, y + 1.5); ctx.lineTo(x + w - r, y + 1.5); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + 1.5, y + r); ctx.lineTo(x + 1.5, y + h - r); ctx.stroke();
  }

  function drawSection(i, now, g) {
    const m0 = M[i], mm = m0 * m0 * (3 - 2 * m0);
    const e = clamp(E[i], 0, 1);
    const x = g.sx0 + i * g.pitch, w = g.sw;
    const th = g.secH - g.d;
    let dy = 0;
    if (!reduced) {
      const h = hits[i];
      let press = 0;
      if (h) press = h.man ? (h.rel == null ? 1 : Math.exp(-(now - h.rel) / .1)) : Math.exp(-(now - h.t) / .12);
      dy = clamp(press * 1.8 - HV[i], -1, 2);
    }
    const yT = g.secT + dy;
    const c = lerp(18, 8 + S.metal * 8, mm);

    // передняя грань
    shape(x, g.secT + g.d, w, th, mm, c);
    ctx.fillStyle = mixc('toneEdge', 'plumEdge', mm); ctx.fill();

    // верхняя плоскость
    const lit = clamp(e * .18 + HV[i] * .06, 0, .3);
    shape(x, yT, w, th, mm, c);
    ctx.fillStyle = mixc('tone', 'plum', mm);
    ctx.fill();
    if (lit > 0) { ctx.fillStyle = al('milk', lit); ctx.fill(); }

    // Тон: матовая верхушка, светлый край только сверху и слева
    if (mm < .98) {
      ctx.save();
      shape(x, yT, w, th, mm, c); ctx.clip();
      ctx.globalAlpha = 1 - mm;
      shape(x, yT, w, th, mm, c);
      shape(x + 2, yT + 2, w, th, mm, c, true);
      ctx.fillStyle = al('milk', .5 + S.cutoff * .2);
      ctx.fill('evenodd');
      ctx.restore();
    }

    // Импульс: плоская верхушка, скошенные грани, блик
    if (mm > .02) {
      const b = 5;
      ctx.save();
      ctx.globalAlpha = mm;
      shape(x, yT, w, th, mm, c);
      shape(x + b, yT + b, w - 2 * b, th - 2 * b, mm, Math.max(1, c - b * .7), true);
      ctx.clip('evenodd');
      ctx.fillStyle = mixc('plum', 'milk', .34); ctx.fillRect(x, yT, w, th);
      ctx.fillStyle = mixc('plum', 'ink', .5);
      ctx.beginPath(); ctx.moveTo(x + w, yT); ctx.lineTo(x + w, yT + th); ctx.lineTo(x, yT + th); ctx.closePath(); ctx.fill();
      ctx.restore();
      const L = Math.max(4, Math.min(w - 2 * c - 6, 8 + S.metal * w * .45));
      ctx.strokeStyle = al('milk', .95 * mm); ctx.lineWidth = 1.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x + c + 3, yT + b / 2 + .5); ctx.lineTo(x + c + 3 + L, yT + b / 2 + .5); ctx.stroke();
      ctx.lineCap = 'butt';
    }

    // контур
    shape(x, yT, w, th, mm, c);
    ctx.strokeStyle = al('ink', .4); ctx.lineWidth = 1; ctx.stroke();

    // метка: точка — нота, кольцо — пауза
    const note = S.steps[i], cx = x + w / 2, cyy = yT + th / 2;
    const mk = mm < .5 ? 'ink' : 'milk', inv = mm < .5 ? 'milk' : 'ink';
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    if (note != null) {
      const py = cyy - clamp((note - 66) / 6, -1, 1) * th * .2;
      ctx.fillStyle = mixc(mk, inv, e * .8);
      ctx.beginPath(); ctx.arc(cx, py, 5 + e * 1.5, 0, 6.2832); ctx.fill();
    } else {
      ctx.strokeStyle = C[mk]; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx, cyy, 6, 0, 6.2832); ctx.stroke();
    }

    // выбранная секция: рамка и высота ноты
    if (i === S.selected) {
      shape(x + 7, yT + 7, w - 14, th - 14, mm, Math.max(2, c - 5));
      ctx.strokeStyle = C[mk]; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = C[mk]; ctx.font = `13px ${MONO}`;
      ctx.fillText(note != null ? noteName(note) : '—', cx, yT + th - 14);
    }
    ctx.lineWidth = 1;
  }

  function drawBracket(g, bx) {
    const gt = g.gt, lb = g.secT + 10;
    // метки девяти положений на кромке основания
    for (let k = 0; k <= 8; k++) {
      const x = Math.round(seamX(g, k)) + .5, on = k === S.split;
      ctx.strokeStyle = al('ink', on ? .9 : .35);
      ctx.beginPath(); ctx.moveTo(x, g.baseY - (on ? 10 : 7)); ctx.lineTo(x, g.baseY - 3); ctx.stroke();
    }
    // линия разделения голосов в шве
    ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(bx, g.baseY + 2); ctx.lineTo(bx, g.baseB - 2); ctx.stroke();
    ctx.lineWidth = 1;

    // П-образная скоба: хват, две короткие ножки на верхнем крае корпуса
    const hw = g.gw, gh = g.gh, lo = g.legO, li = g.legI;
    ctx.beginPath();
    ctx.moveTo(bx - hw, gt); ctx.lineTo(bx + hw, gt); ctx.lineTo(bx + hw, gt + gh);
    ctx.lineTo(bx + lo, gt + gh); ctx.lineTo(bx + lo, lb); ctx.lineTo(bx + li, lb);
    ctx.lineTo(bx + li, gt + gh); ctx.lineTo(bx - li, gt + gh); ctx.lineTo(bx - li, lb);
    ctx.lineTo(bx - lo, lb); ctx.lineTo(bx - lo, gt + gh); ctx.lineTo(bx - hw, gt + gh);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = C.milk; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = C.ink; ctx.fill();
    ctx.lineJoin = 'miter'; ctx.lineWidth = 1;
    // светлая кромка и насечки хвата
    ctx.strokeStyle = al('milk', .85);
    ctx.beginPath(); ctx.moveTo(bx - hw + 1.5, gt + 1.5); ctx.lineTo(bx + hw - 1.5, gt + 1.5); ctx.stroke();
    ctx.strokeStyle = al('milk', .55);
    for (let k = -1; k <= 1; k++) { ctx.beginPath(); ctx.moveTo(bx + k * 6 + .5, gt + 5); ctx.lineTo(bx + k * 6 + .5, gt + 12); ctx.stroke(); }
  }

  const unsubscribe = model.subscribe(() => {
    const next = model.getSnapshot();
    if (S.playing !== next.playing) {
      pos = 0;
      lastCur = -1;
    }
    S = next;
  });

  function frame(ts) {
    const { flash } = S;
    const now = ts / 1000, dt = clamp(now - last, 0, .1); last = now;
    const g = geo();

    // аудиокадр, если он подключён и валиден
    let af = null;
    try {
      const f = getAudioFrame();
      if (f && Number.isInteger(f.step) && f.step >= -1 && f.step < 8 && f.spectrum && f.spectrum.length > 0) af = f;
    } catch (_) {}

    if (S.playing) pos += dt * S.bpm / 60 * 2;
    const cur = af ? af.step : (S.playing ? Math.floor(pos) % 8 : -1);
    if (cur !== lastCur) {
      lastCur = cur;
      if (cur >= 0 && S.steps[cur] != null) hits[cur] = { t:now, rel:now + 30 / S.bpm * .9 };
    }

    // смена материала секций за ~180 мс
    const rate = reduced ? 1 : dt / .18;
    for (let i = 0; i < 8; i++) {
      const t = i < S.split ? 0 : 1;
      M[i] += clamp(t - M[i], -rate, rate);
    }

    // положение скобы
    const tb = seamX(g, S.split);
    if (drag) { if (bxVis == null) bxVis = tb; }
    else bxVis = (bxVis == null || reduced) ? tb : bxVis + (tb - bxVis) * (1 - Math.exp(-dt * 18));

    // отклик ближайшей секции на указатель
    let hov = -1;
    if (inside && !drag && !reduced) {
      const p = { x:mx, y:my };
      if (!inGrip(p, g, bxVis) && my >= g.secT - 24 && my <= g.baseB + 24 && mx >= g.sx0 - g.gap && mx <= g.sx0 + 8 * g.pitch)
        hov = clamp(Math.floor((mx - g.sx0) / g.pitch), 0, 7);
    }
    const kh = 1 - Math.exp(-dt * 14);
    for (let i = 0; i < 8; i++) HV[i] += ((i === hov ? 1 : 0) - HV[i]) * kh;

    // огибающие и спектр
    let toneSum = 0, impSum = 0;
    for (let i = 0; i < 8; i++) {
      const m0 = M[i], mm = m0 * m0 * (3 - 2 * m0);
      E[i] = envAt(i, now, mm);
      toneSum += E[i] * (1 - mm); impSum += E[i] * mm;
    }
    for (let b = 0; b < 48; b++) {
      const fb = b / 47; let t;
      if (af) {
        const idx = clamp(Math.floor(Math.pow(fb, 1.5) * af.spectrum.length), 0, af.spectrum.length - 1);
        t = af.spectrum[idx] / 255;
      } else {
        const shimmer = .6 + .4 * Math.abs(Math.sin(b * 1.7 + now * 3));
        t = toneSum * Math.exp(-fb * (1 + (1 - S.cutoff) * 7)) +
            impSum * Math.pow(fb, .6) * (.3 + S.metal * .7) * shimmer;
        t = clamp(t * .8, 0, 1);
      }
      spec[b] += (t - spec[b]) * (1 - Math.exp(-dt * 18));
    }

    /* ----- рисование ----- */
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
    ctx.lineWidth = 1;

    drawBase(g);
    for (let i = 0; i < 8; i++) drawSection(i, now, g);
    drawBracket(g, bxVis);

    // подписи голосов
    ctx.font = `500 14px ${SANS}`; ctx.fillStyle = C.ink; ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';  ctx.fillText('Тон · ' + S.split, g.baseX, g.gt - 10);
    ctx.textAlign = 'right'; ctx.fillText('Импульс · ' + (8 - S.split), g.baseX + g.rw, g.gt - 10);

    // риски шагов под лентой
    for (let i = 0; i < 8; i++) {
      const cx = Math.round(g.sx0 + i * g.pitch + g.sw / 2);
      if (i === cur) { ctx.fillStyle = C.ink; ctx.fillRect(cx - 1, g.rb + 12, 2, 14); }
      else { ctx.fillStyle = al('ink', .35); ctx.fillRect(cx - .5, g.rb + 12, 1, 8); }
    }

    // спектр: до 32 px по высоте, в паузе — спокойная линия
    const sy = g.rb + 60;
    ctx.fillStyle = al('ink', .25); ctx.fillRect(g.baseX, Math.round(sy), g.rw, 1);
    ctx.strokeStyle = al('ink', .65); ctx.lineWidth = 1.5;
    for (let b = 0; b < 48; b++) {
      const v = spec[b]; if (v < .02) continue;
      const x = g.baseX + (b + .5) * g.rw / 48, hf = Math.max(.75, v * 16);
      ctx.beginPath(); ctx.moveTo(x, sy - hf); ctx.lineTo(x, sy + hf); ctx.stroke();
    }
    ctx.lineWidth = 1;

    // показание изменённого параметра
    if (flash) {
      const f = 1 - (tnow() - flash.t) / 1.6;
      if (f > 0) {
        ctx.font = `13px ${MONO}`; ctx.textAlign = 'right'; ctx.fillStyle = al('ink', clamp(f * 1.6, 0, 1) * .8);
        ctx.fillText(flash.text, g.baseX + g.rw, sy + 38);
      }
    }

    animation = requestAnimationFrame(frame);
  }
  let animation = requestAnimationFrame(frame);
  return {
    noteOn(i) { hits[i] = { t:tnow(), rel:null, man:true }; },
    noteOff(i) {
      if (hits[i] && hits[i].rel == null) hits[i].rel = tnow();
    },
    dispose() {
      inputs.abort();
      observer.disconnect();
      unsubscribe();
      cancelAnimationFrame(animation);
      if (mq.removeEventListener) mq.removeEventListener('change', onMq);
      else mq.removeListener(onMq);
      if (drag && cv.hasPointerCapture(drag.id)) cv.releasePointerCapture(drag.id);
      endDrag();
    },
  };
}
