export function mountCanvas(canvas, model, getAudioFrame) {
  const palette = {
    bg: '#F2EFF1',

    base: '#DCD6DF',

    baseLip: '#BFB6C4',

    tone: '#A6A6E5',

    toneEdge: '#756897',
    plum: '#7D304D',
    plumEdge: '#4A1C30',
    ink: '#2D2634',
    milk: '#FFF9FC'
  };
  const rgbPalette = {};
  for (const k in palette) rgbPalette[k] = [1, 3, 5].map(i => parseInt(palette[k].slice(i, i + 2), 16));
  const mixColor = (a, b, t) => {
    const from = rgbPalette[a];
    const to = rgbPalette[b];
    const red = Math.round(from[0] + (to[0] - from[0]) * t);
    const green = Math.round(from[1] + (to[1] - from[1]) * t);
    const blue = Math.round(from[2] + (to[2] - from[2]) * t);
    return `rgb(${red},${green},${blue})`;
  };
  const colorWithAlpha = (k, a) => `rgba(${rgbPalette[k][0]},${rgbPalette[k][1]},${rgbPalette[k][2]},${a})`;
  const SANS = '"Golos Text", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = motionPreference.matches;
  const updateMotionPreference = e => {
    reducedMotion = e.matches;
  };
  motionPreference.addEventListener ? motionPreference.addEventListener('change', updateMotionPreference) : motionPreference.addListener(updateMotionPreference);

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = n => NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 1);
  const nowSeconds = () => performance.now() / 1000;
  let state = model.getSnapshot();
  let previousStep = -1;
  const ctx = canvas.getContext('2d');
  let canvasWidth = 0;
  let canvasHeight = 0;
  let dpr = 1;
  function resize() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvasWidth = r.width;
    canvasHeight = r.height;
    canvas.width = Math.max(1, Math.round(canvasWidth * dpr));
    canvas.height = Math.max(1, Math.round(canvasHeight * dpr));
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  function getLayout() {
    const ribbonWidth = Math.min(canvasWidth - 32, 960);
    const wide = ribbonWidth > 700;
    const gap = wide ? 5 : 3;
    const edge = wide ? 26 : 22;
    const sectionWidth = (ribbonWidth - edge * 2 - gap * 7) / 8;
    const baseHeight = clamp(ribbonWidth * 0.13, 92, 125);
    const pad = 8;
    const sectionDepth = 8;
    const lip = 16;
    const cy = canvasHeight * 0.487;
    const baseX = (canvasWidth - ribbonWidth) / 2;
    const baseY = cy - baseHeight / 2;
    return {
      ribbonWidth,
      gap,
      sectionWidth,
      baseHeight,
      sectionDepth,
      lip,
      baseX,
      baseY,
      baseBottom: baseY + baseHeight,
      firstSectionX: baseX + edge,
      pitch: sectionWidth + gap,
      sectionTop: baseY + pad,
      sectionHeight: baseHeight - pad * 2,
      ribbonBottom: baseY + baseHeight + lip,
      gripTop: baseY - 34,
      gripHalfWidth: 19,
      gripHeight: 16,
      legOuterEdge: 12,
      legInnerEdge: 9
    };
  }
  const seamX = (layout, k) => layout.firstSectionX + k * layout.pitch - layout.gap / 2;

  function roundedRectPath(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function sectionPath(x, y, w, h, morph, radius, append = false) {
    const cornerSize = Math.max(1, Math.min(radius, w / 2 - 1, h / 2 - 1));
    const points = [
      [x + cornerSize, y], [x + w - cornerSize, y],
      [x + w, y + cornerSize], [x + w, y + h - cornerSize],
      [x + w - cornerSize, y + h], [x + cornerSize, y + h],
      [x, y + h - cornerSize], [x, y + cornerSize],
    ];
    const corners = [[x + w, y], [x + w, y + h], [x, y + h], [x, y]];
    const drawCorner = (i, j, k) => {
      const from = points[i];
      const to = points[j];
      ctx.quadraticCurveTo(
        lerp(corners[k][0], (from[0] + to[0]) / 2, morph),
        lerp(corners[k][1], (from[1] + to[1]) / 2, morph),
        to[0], to[1],
      );
    };
    if (!append) ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    ctx.lineTo(points[1][0], points[1][1]);
    drawCorner(1, 2, 0);
    ctx.lineTo(points[3][0], points[3][1]);
    drawCorner(3, 4, 1);
    ctx.lineTo(points[5][0], points[5][1]);
    drawCorner(5, 6, 2);
    ctx.lineTo(points[7][0], points[7][1]);
    drawCorner(7, 0, 3);
    ctx.closePath();
  }

  const noteHits = new Array(8).fill(null);
  const voiceMorph = new Array(8).fill(0);
  for (let i = 0; i < 8; i++) voiceMorph[i] = i < state.split ? 0 : 1;
  const noteIntensity = new Array(8).fill(0);
  const hoverIntensity = new Array(8).fill(0);
  const spectrumBars = new Float32Array(48);
  let bracketX = null;
  let pointerX = -999;
  let pointerY = -999;
  let pointerInside = false;
  let bracketDrag = null;
  let previousFrameTime = performance.now() / 1000;

  function noteEnvelope(i, now, morph) {
    const hit = noteHits[i];
    if (!hit) return 0;
    const age = now - hit.startedAt;
    if (age < 0) return 0;
    let tone = Math.min(age / 0.06, 1) * 0.85;
    if (hit.releasedAt != null && now >= hit.releasedAt) tone *= Math.exp(-(now - hit.releasedAt) / 0.35);
    const impulse = Math.exp(-age / 0.12);
    return lerp(tone, impulse, morph);
  }

  const canvasPoint = e => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function isOnGrip(p, layout, bx) {
    const dx = Math.abs(p.x - bx);
    if (dx <= layout.gripHalfWidth + 6 && p.y >= layout.gripTop - 6 && p.y <= layout.gripTop + layout.gripHeight + 6) return true;
    return dx <= layout.legOuterEdge + 2 && p.y > layout.gripTop + layout.gripHeight + 6 && p.y <= layout.baseY + 2;
  }
  function sectionAt(p, layout) {
    if (p.y < layout.sectionTop || p.y > layout.sectionTop + layout.sectionHeight) return -1;
    const x0 = layout.firstSectionX - layout.gap / 2;
    const x1 = layout.firstSectionX + 8 * layout.pitch - layout.gap / 2;
    if (p.x < x0 || p.x > x1) return -1;
    return clamp(Math.floor((p.x - x0) / layout.pitch), 0, 7);
  }
  const inputs = new AbortController();
  const pointerOptions = { signal: inputs.signal };

  canvas.addEventListener('pointerdown', e => {
    const p = canvasPoint(e);
    const layout = getLayout();
    canvas.focus({ preventScroll: true });
    const bx = bracketX == null ? seamX(layout, state.split) : bracketX;
    if (isOnGrip(p, layout, bx)) {
      bracketDrag = { id: e.pointerId, offsetX: p.x - bx };
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
      return;
    }
    const s = sectionAt(p, layout);
    if (s >= 0) model.select(s);
  }, pointerOptions);
  canvas.addEventListener('pointermove', e => {
    const p = canvasPoint(e);
    const layout = getLayout();
    pointerX = p.x;
    pointerY = p.y;
    pointerInside = true;
    if (bracketDrag && e.pointerId === bracketDrag.id) {
      const a = seamX(layout, 0);
      const b = seamX(layout, 8);
      bracketX = clamp(p.x - bracketDrag.offsetX, a, b);
      model.setSplit(Math.round((bracketX - a) / layout.pitch));
      return;
    }
    const bx = bracketX == null ? seamX(layout, state.split) : bracketX;
    canvas.style.cursor = isOnGrip(p, layout, bx) ? 'grab' : sectionAt(p, layout) >= 0 ? 'pointer' : 'default';
  }, pointerOptions);
  const endDrag = e => {
    if (bracketDrag && (!e || e.pointerId === bracketDrag.id)) {
      bracketDrag = null;
      canvas.style.cursor = 'default';
    }
  };
  canvas.addEventListener('pointerup', endDrag, pointerOptions);
  canvas.addEventListener('pointercancel', endDrag, pointerOptions);
  canvas.addEventListener('lostpointercapture', endDrag, pointerOptions);
  canvas.addEventListener('pointerleave', () => {
    if (!bracketDrag) pointerInside = false;
  }, pointerOptions);

  function drawBase(layout) {
    const x = layout.baseX;
    const y = layout.baseY;
    const w = layout.ribbonWidth;
    const h = layout.baseHeight;
    const r = 12;
    const lipBottom = y + h + layout.lip;

    ctx.beginPath();
    ctx.moveTo(x, y + h - r);
    ctx.lineTo(x, lipBottom - r);
    ctx.quadraticCurveTo(x, lipBottom, x + r, lipBottom + 1);
    ctx.quadraticCurveTo(x + w / 2, lipBottom + 5, x + w - r, lipBottom + 1);
    ctx.quadraticCurveTo(x + w, lipBottom, x + w, lipBottom - r);
    ctx.lineTo(x + w, y + h - r);
    ctx.closePath();
    ctx.fillStyle = palette.baseLip;
    ctx.fill();
    ctx.strokeStyle = colorWithAlpha('ink', 0.35);
    ctx.lineWidth = 1;
    ctx.stroke();

    roundedRectPath(x, y, w, h, r);
    ctx.fillStyle = palette.base;
    ctx.fill();
    ctx.strokeStyle = colorWithAlpha('ink', 0.35);
    ctx.stroke();

    ctx.strokeStyle = colorWithAlpha('milk', 0.9);
    ctx.beginPath();
    ctx.moveTo(x + r, y + 1.5);
    ctx.lineTo(x + w - r, y + 1.5);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 1.5, y + r);
    ctx.lineTo(x + 1.5, y + h - r);
    ctx.stroke();
  }

  function drawSection(i, now, layout) {
    const morphProgress = voiceMorph[i];
    const morph = morphProgress * morphProgress * (3 - 2 * morphProgress);
    const intensity = clamp(noteIntensity[i], 0, 1);
    const x = layout.firstSectionX + i * layout.pitch;
    const w = layout.sectionWidth;
    const sectionFaceHeight = layout.sectionHeight - layout.sectionDepth;
    let pressOffset = 0;
    if (!reducedMotion) {
      const hit = noteHits[i];
      let press = 0;
      if (hit) press = hit.manual ? hit.releasedAt == null ? 1 : Math.exp(-(now - hit.releasedAt) / 0.1) : Math.exp(-(now - hit.startedAt) / 0.12);
      pressOffset = clamp(press * 1.8 - hoverIntensity[i], -1, 2);
    }
    const faceTop = layout.sectionTop + pressOffset;
    const cornerSize = lerp(18, 8 + state.metal * 8, morph);

    sectionPath(x, layout.sectionTop + layout.sectionDepth, w, sectionFaceHeight, morph, cornerSize);
    ctx.fillStyle = mixColor('toneEdge', 'plumEdge', morph);
    ctx.fill();

    const lighting = clamp(intensity * 0.18 + hoverIntensity[i] * 0.06, 0, 0.3);
    sectionPath(x, faceTop, w, sectionFaceHeight, morph, cornerSize);
    ctx.fillStyle = mixColor('tone', 'plum', morph);
    ctx.fill();
    if (lighting > 0) {
      ctx.fillStyle = colorWithAlpha('milk', lighting);
      ctx.fill();
    }

    if (morph < 0.98) {
      ctx.save();
      sectionPath(x, faceTop, w, sectionFaceHeight, morph, cornerSize);
      ctx.clip();
      ctx.globalAlpha = 1 - morph;
      sectionPath(x, faceTop, w, sectionFaceHeight, morph, cornerSize);
      sectionPath(x + 2, faceTop + 2, w, sectionFaceHeight, morph, cornerSize, true);
      ctx.fillStyle = colorWithAlpha('milk', 0.5 + state.cutoff * 0.2);
      ctx.fill('evenodd');
      ctx.restore();
    }

    if (morph > 0.02) {
      const bevel = 5;
      ctx.save();
      ctx.globalAlpha = morph;
      sectionPath(x, faceTop, w, sectionFaceHeight, morph, cornerSize);
      sectionPath(x + bevel, faceTop + bevel, w - 2 * bevel, sectionFaceHeight - 2 * bevel, morph, Math.max(1, cornerSize - bevel * 0.7), true);
      ctx.clip('evenodd');
      ctx.fillStyle = mixColor('plum', 'milk', 0.34);
      ctx.fillRect(x, faceTop, w, sectionFaceHeight);
      ctx.fillStyle = mixColor('plum', 'ink', 0.5);
      ctx.beginPath();
      ctx.moveTo(x + w, faceTop);
      ctx.lineTo(x + w, faceTop + sectionFaceHeight);
      ctx.lineTo(x, faceTop + sectionFaceHeight);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      const highlightLength = Math.max(4, Math.min(w - 2 * cornerSize - 6, 8 + state.metal * w * 0.45));
      ctx.strokeStyle = colorWithAlpha('milk', 0.95 * morph);
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x + cornerSize + 3, faceTop + bevel / 2 + 0.5);
      ctx.lineTo(x + cornerSize + 3 + highlightLength, faceTop + bevel / 2 + 0.5);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }

    sectionPath(x, faceTop, w, sectionFaceHeight, morph, cornerSize);
    ctx.strokeStyle = colorWithAlpha('ink', 0.4);
    ctx.lineWidth = 1;
    ctx.stroke();

    const note = state.steps[i];
    const cx = x + w / 2;
    const centerY = faceTop + sectionFaceHeight / 2;
    const markerColor = morph < 0.5 ? 'ink' : 'milk';
    const highlightColor = morph < 0.5 ? 'milk' : 'ink';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    if (note != null) {
      const markerY = centerY - clamp((note - 66) / 6, -1, 1) * sectionFaceHeight * 0.2;
      ctx.fillStyle = mixColor(markerColor, highlightColor, intensity * 0.8);
      ctx.beginPath();
      ctx.arc(cx, markerY, 5 + intensity * 1.5, 0, 6.2832);
      ctx.fill();
    } else {
      ctx.strokeStyle = palette[markerColor];
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, centerY, 6, 0, 6.2832);
      ctx.stroke();
    }

    if (i === state.selected) {
      sectionPath(x + 7, faceTop + 7, w - 14, sectionFaceHeight - 14, morph, Math.max(2, cornerSize - 5));
      ctx.strokeStyle = palette[markerColor];
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = palette[markerColor];
      ctx.font = `13px ${MONO}`;
      ctx.fillText(note != null ? noteName(note) : '—', cx, faceTop + sectionFaceHeight - 14);
    }
    ctx.lineWidth = 1;
  }

  function drawBracket(layout, x) {
    const gripTop = layout.gripTop;
    const legBottom = layout.sectionTop + 10;

    for (let k = 0; k <= 8; k++) {
      const markX = Math.round(seamX(layout, k)) + 0.5;
      const selected = k === state.split;
      ctx.strokeStyle = colorWithAlpha('ink', selected ? 0.9 : 0.35);
      ctx.beginPath();
      ctx.moveTo(markX, layout.baseY - (selected ? 10 : 7));
      ctx.lineTo(markX, layout.baseY - 3);
      ctx.stroke();
    }

    ctx.strokeStyle = palette.ink;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, layout.baseY + 2);
    ctx.lineTo(x, layout.baseBottom - 2);
    ctx.stroke();
    ctx.lineWidth = 1;

    const halfWidth = layout.gripHalfWidth;
    const gripHeight = layout.gripHeight;
    const outerEdge = layout.legOuterEdge;
    const innerEdge = layout.legInnerEdge;
    ctx.beginPath();
    ctx.moveTo(x - halfWidth, gripTop);
    ctx.lineTo(x + halfWidth, gripTop);
    ctx.lineTo(x + halfWidth, gripTop + gripHeight);
    ctx.lineTo(x + outerEdge, gripTop + gripHeight);
    ctx.lineTo(x + outerEdge, legBottom);
    ctx.lineTo(x + innerEdge, legBottom);
    ctx.lineTo(x + innerEdge, gripTop + gripHeight);
    ctx.lineTo(x - innerEdge, gripTop + gripHeight);
    ctx.lineTo(x - innerEdge, legBottom);
    ctx.lineTo(x - outerEdge, legBottom);
    ctx.lineTo(x - outerEdge, gripTop + gripHeight);
    ctx.lineTo(x - halfWidth, gripTop + gripHeight);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = palette.milk;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = palette.ink;
    ctx.fill();
    ctx.lineJoin = 'miter';
    ctx.lineWidth = 1;

    ctx.strokeStyle = colorWithAlpha('milk', 0.85);
    ctx.beginPath();
    ctx.moveTo(x - halfWidth + 1.5, gripTop + 1.5);
    ctx.lineTo(x + halfWidth - 1.5, gripTop + 1.5);
    ctx.stroke();
    ctx.strokeStyle = colorWithAlpha('milk', 0.55);
    for (let k = -1; k <= 1; k++) {
      ctx.beginPath();
      ctx.moveTo(x + k * 6 + 0.5, gripTop + 5);
      ctx.lineTo(x + k * 6 + 0.5, gripTop + 12);
      ctx.stroke();
    }
  }

  const unsubscribe = model.subscribe(() => {
    const next = model.getSnapshot();
    if (state.playing !== next.playing) {
      previousStep = -1;
    }
    state = next;
  });

  function frame(ts) {
    const { flash } = state;
    const now = ts / 1000;
    const dt = clamp(now - previousFrameTime, 0, 0.1);
    previousFrameTime = now;
    const layout = getLayout();

    const { step: activeStep, spectrum } = getAudioFrame();
    if (activeStep !== previousStep) {
      previousStep = activeStep;
      if (activeStep >= 0 && state.steps[activeStep] != null) {
        noteHits[activeStep] = {
          startedAt: now,
          releasedAt: now + 30 / state.bpm * 0.9,
        };
      }
    }

    const rate = reducedMotion ? 1 : dt / 0.18;
    for (let i = 0; i < 8; i++) {
      const t = i < state.split ? 0 : 1;
      voiceMorph[i] += clamp(t - voiceMorph[i], -rate, rate);
    }

    const targetBracketX = seamX(layout, state.split);
    if (bracketDrag) {
      if (bracketX == null) bracketX = targetBracketX;
    } else {
      bracketX = bracketX == null || reducedMotion
        ? targetBracketX
        : bracketX + (targetBracketX - bracketX) * (1 - Math.exp(-dt * 18));
    }

    let hoveredSection = -1;
    if (pointerInside && !bracketDrag && !reducedMotion) {
      const pointer = { x: pointerX, y: pointerY };
      const nearRibbon =
        pointerY >= layout.sectionTop - 24 &&
        pointerY <= layout.baseBottom + 24 &&
        pointerX >= layout.firstSectionX - layout.gap &&
        pointerX <= layout.firstSectionX + 8 * layout.pitch;
      if (nearRibbon && !isOnGrip(pointer, layout, bracketX)) {
        hoveredSection = clamp(Math.floor((pointerX - layout.firstSectionX) / layout.pitch), 0, 7);
      }
    }
    const hoverBlend = 1 - Math.exp(-dt * 14);
    for (let i = 0; i < 8; i++) hoverIntensity[i] += ((i === hoveredSection ? 1 : 0) - hoverIntensity[i]) * hoverBlend;

    for (let i = 0; i < 8; i++) {
      const morphProgress = voiceMorph[i];
      const morph = morphProgress * morphProgress * (3 - 2 * morphProgress);
      noteIntensity[i] = noteEnvelope(i, now, morph);
    }
    const spectrumBlend = 1 - Math.exp(-dt * 18);
    for (let band = 0; band < spectrumBars.length; band++) {
      const fraction = band / (spectrumBars.length - 1);
      const bin = clamp(Math.floor(Math.pow(fraction, 1.5) * spectrum.length), 0, spectrum.length - 1);
      const level = spectrum[bin] / 255;
      spectrumBars[band] += (level - spectrumBars[band]) * spectrumBlend;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    ctx.lineWidth = 1;

    drawBase(layout);
    for (let i = 0; i < 8; i++) drawSection(i, now, layout);
    drawBracket(layout, bracketX);

    ctx.font = `500 14px ${SANS}`;
    ctx.fillStyle = palette.ink;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText('Тон · ' + state.split, layout.baseX, layout.gripTop - 10);
    ctx.textAlign = 'right';
    ctx.fillText('Импульс · ' + (8 - state.split), layout.baseX + layout.ribbonWidth, layout.gripTop - 10);

    for (let i = 0; i < 8; i++) {
      const cx = Math.round(layout.firstSectionX + i * layout.pitch + layout.sectionWidth / 2);
      if (i === activeStep) {
        ctx.fillStyle = palette.ink;
        ctx.fillRect(cx - 1, layout.ribbonBottom + 12, 2, 14);
      } else {
        ctx.fillStyle = colorWithAlpha('ink', 0.35);
        ctx.fillRect(cx - 0.5, layout.ribbonBottom + 12, 1, 8);
      }
    }

    const spectrumY = layout.ribbonBottom + 60;
    ctx.fillStyle = colorWithAlpha('ink', 0.25);
    ctx.fillRect(layout.baseX, Math.round(spectrumY), layout.ribbonWidth, 1);
    ctx.strokeStyle = colorWithAlpha('ink', 0.65);
    ctx.lineWidth = 1.5;
    for (let b = 0; b < 48; b++) {
      const v = spectrumBars[b];
      if (v < 0.02) continue;
      const x = layout.baseX + (b + 0.5) * layout.ribbonWidth / 48;
      const barHalfHeight = Math.max(0.75, v * 16);
      ctx.beginPath();
      ctx.moveTo(x, spectrumY - barHalfHeight);
      ctx.lineTo(x, spectrumY + barHalfHeight);
      ctx.stroke();
    }
    ctx.lineWidth = 1;

    if (flash) {
      const opacity = 1 - (nowSeconds() - flash.startedAt) / 1.6;
      if (opacity > 0) {
        ctx.font = `13px ${MONO}`;
        ctx.textAlign = 'right';
        ctx.fillStyle = colorWithAlpha('ink', clamp(opacity * 1.6, 0, 1) * 0.8);
        ctx.fillText(flash.text, layout.baseX + layout.ribbonWidth, spectrumY + 38);
      }
    }

    animationId = requestAnimationFrame(frame);
  }
  let animationId = requestAnimationFrame(frame);
  return {
    noteOn(i) {
      noteHits[i] = { startedAt: nowSeconds(), releasedAt: null, manual: true };
    },
    noteOff(i) {
      if (noteHits[i] && noteHits[i].releasedAt == null) noteHits[i].releasedAt = nowSeconds();
    },
    dispose() {
      inputs.abort();
      observer.disconnect();
      unsubscribe();
      cancelAnimationFrame(animationId);
      if (motionPreference.removeEventListener) motionPreference.removeEventListener('change', updateMotionPreference);else motionPreference.removeListener(updateMotionPreference);
      if (bracketDrag && canvas.hasPointerCapture(bracketDrag.id)) canvas.releasePointerCapture(bracketDrag.id);
      endDrag();
    }
  };
}
