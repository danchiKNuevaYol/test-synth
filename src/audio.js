export function mountAudio(api) {
  const frame = { step: -1, spectrum: new Uint8Array(512) };
  const held = new Map();
  const modulators = new Set();
  const queue = [];
  const lookahead = .09;
  let state = api.getState();
  let context, filter, toneInput, impulseInput, analyser, timer;
  let nextTime = 0, nextStep = 0, audibleStep = -1;
  let resumeRequest;
  const listeners = new AbortController();
  const { signal } = listeners;

  const cutoffHz = value => 180 * Math.pow(9000 / 180, value);
  const fmDepth = (hz, value) => hz * 2.4 * value;
  const eighth = bpm => 30 / bpm;

  function curve(drive, ceiling) {
    return Float32Array.from({ length: 2049 }, (_, i) =>
      ceiling * Math.tanh(drive * (i / 1024 - 1)));
  }

  function channel(input, volume, pan, output) {
    const level = context.createGain();
    const panner = context.createStereoPanner();
    level.gain.value = volume;
    panner.pan.value = pan;
    input.connect(level).connect(panner).connect(output);
  }

  function buildAudio() {
    context = new AudioContext({ latencyHint: 'interactive' });
    const mix = context.createGain();
    mix.gain.value = .72;
    const ceiling = context.createWaveShaper();
    ceiling.curve = curve(1.2, .86);
    analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    mix.connect(ceiling).connect(analyser).connect(context.destination);

    toneInput = filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoffHz(state.cutoff);
    filter.Q.value = .65;
    const toneBus = context.createGain();
    const delay = context.createDelay(.5);
    delay.delayTime.value = .155;
    const feedback = context.createGain();
    feedback.gain.value = .28;
    const echo = context.createGain();
    echo.gain.value = .25;
    filter.connect(toneBus);
    filter.connect(delay).connect(feedback).connect(delay);
    delay.connect(echo).connect(toneBus);
    channel(toneBus, .29, -.23, mix);

    impulseInput = context.createWaveShaper();
    impulseInput.curve = curve(2.2, 1);
    impulseInput.oversample = '2x';
    const impulseBus = context.createGain();
    const reverb = context.createConvolver();
    const length = Math.round(context.sampleRate * .19);
    const response = context.createBuffer(2, length, context.sampleRate);
    for (let ch = 0; ch < response.numberOfChannels; ch++) {
      const samples = response.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        samples[i] = (2 * Math.random() - 1) * (1 - i / length) ** 3;
      }
    }
    reverb.buffer = response;
    const wet = context.createGain();
    wet.gain.value = .24;
    impulseInput.connect(impulseBus);
    impulseInput.connect(reverb).connect(wet).connect(impulseBus);
    channel(impulseBus, .25, .23, mix);

    context.addEventListener('statechange', () => {
      if (context.state === 'running' && state.playing && timer == null) start();
    }, { signal });
  }

  function unlock(event) {
    if (!event.isTrusted) return;
    if (!context) buildAudio();
    if (context.state === 'running' || resumeRequest) return;
    resumeRequest = context.resume().catch(() => {}).finally(() => { resumeRequest = null; });
  }

  function playNote(midi, voice, time, duration) {
    const tone = voice === 'tone';
    const hz = 440 * 2 ** ((midi - 69) / 12);
    const attack = tone ? .035 : .004;
    const decay = tone ? .13 : .055;
    const peak = tone ? .46 : .38;
    const sustain = tone ? .29 : .065;
    const releaseTime = tone ? .145 : .072;
    const oscillator = context.createOscillator();
    oscillator.type = tone ? 'triangle' : 'sine';
    oscillator.frequency.value = hz;
    const envelope = context.createGain();
    const gain = envelope.gain;
    gain.setValueAtTime(0, time);
    gain.linearRampToValueAtTime(peak, time + attack);
    gain.linearRampToValueAtTime(sustain, time + attack + decay);
    oscillator.connect(envelope).connect(tone ? toneInput : impulseInput);

    let mod, depth, modulation;
    if (!tone) {
      mod = context.createOscillator();
      mod.frequency.value = 2 * hz;
      depth = context.createGain();
      depth.gain.value = fmDepth(hz, state.metal);
      modulation = { hz, gain: depth.gain };
      modulators.add(modulation);
      mod.connect(depth).connect(oscillator.frequency);
      mod.start(time);
    }
    oscillator.onended = () => {
      oscillator.disconnect();
      envelope.disconnect();
      if (mod) {
        modulators.delete(modulation);
        mod.disconnect();
        depth.disconnect();
      }
    };
    oscillator.start(time);

    function stopAt(at) {
      oscillator.stop(at);
      if (mod) mod.stop(at);
    }

    function release(at) {
      const age = Math.max(0, at - time);
      const level = age < attack ? peak * age / attack :
        peak + (sustain - peak) * Math.min(1, (age - attack) / decay);
      gain.cancelScheduledValues(at);
      // Restore the ramp up to the release point when scheduling in advance.
      gain.linearRampToValueAtTime(level, at);
      gain.linearRampToValueAtTime(0, at + releaseTime);
      stopAt(at + releaseTime);
    }

    if (duration != null) release(time + duration);
    return { release, cancel: () => stopAt(context.currentTime) };
  }

  function schedule() {
    if (context.state !== 'running') return;
    const now = context.currentTime;
    const interval = eighth(state.bpm);
    // Keep the loop phase when the main thread has missed a scheduling window.
    if (nextTime < now) {
      const missed = Math.ceil((now - nextTime) / interval);
      nextStep = (nextStep + missed) % 8;
      nextTime += missed * interval;
    }
    while (nextTime < now + lookahead) {
      const midi = state.steps[nextStep];
      const voice = nextStep < state.split ? 'tone' : 'impulse';
      const note = midi == null ? null : playNote(midi, voice, nextTime, interval * .78);
      queue.push({ step: nextStep, time: nextTime, note });
      nextStep = (nextStep + 1) % 8;
      nextTime += interval;
    }
    updateAudibleStep();
  }

  function updateAudibleStep() {
    const now = context.currentTime;
    const timestamp = context.getOutputTimestamp?.();
    const outputTime = timestamp?.performanceTime > 0
      ? Math.min(now, timestamp.contextTime + (performance.now() - timestamp.performanceTime) / 1000)
      : now;
    while (queue.length && queue[0].time <= outputTime) audibleStep = queue.shift().step;
  }

  function start() {
    nextTime = context.currentTime + .025;
    nextStep = 0;
    timer = setInterval(schedule, 20);
    schedule();
  }

  function discardFuture(now) {
    const first = queue.findIndex(event => event.time > now);
    if (first < 0) return;
    const pending = queue.splice(first);
    nextTime = pending[0].time;
    nextStep = pending[0].step;
    for (const event of pending) event.note?.cancel();
  }

  function change() {
    const previous = state;
    state = api.getState();
    if (!context) return;
    const now = context.currentTime;
    if (state.cutoff !== previous.cutoff) {
      filter.frequency.setTargetAtTime(cutoffHz(state.cutoff), now, .025);
    }
    if (state.metal !== previous.metal) {
      for (const { hz, gain } of modulators) gain.setTargetAtTime(fmDepth(hz, state.metal), now, .018);
    }

    if (!state.playing) {
      if (timer != null) clearInterval(timer);
      timer = null;
      discardFuture(now);
      queue.length = 0;
      audibleStep = -1;
      return;
    }
    if (timer == null) {
      if (context.state === 'running') start();
      return;
    }

    const tempoChanged = state.bpm !== previous.bpm;
    if (tempoChanged || state.split !== previous.split ||
        state.steps.some((midi, i) => midi !== previous.steps[i])) {
      discardFuture(now);
      if (tempoChanged) {
        nextTime = now + (nextTime - now) * previous.bpm / state.bpm;
      }
      schedule();
    }
  }

  function manual({ detail: { midi, down, voice } }) {
    if (!context) return;
    const key = voice + ':' + midi;
    const now = context.currentTime;
    if (down) {
      if (!held.has(key)) held.set(key, playNote(midi, voice, now));
    } else {
      held.get(key)?.release(now);
      held.delete(key);
    }
  }

  window.addEventListener('pointerdown', unlock, { capture: true, signal });
  window.addEventListener('keydown', unlock, { capture: true, signal });
  window.addEventListener('click', unlock, { capture: true, signal });
  window.addEventListener('perexvat:change', change, { signal });
  window.addEventListener('perexvat:note', manual, { signal });
  return {
    getAudioFrame() {
      if (analyser) analyser.getByteFrequencyData(frame.spectrum);
      if (state.playing && context?.state === 'running') updateAudibleStep();
      frame.step = state.playing ? audibleStep : -1;
      return frame;
    },
    dispose() {
      listeners.abort();
      if (timer != null) clearInterval(timer);
      timer = null;
      queue.length = 0;
      held.clear();
      modulators.clear();
      if (context && context.state !== 'closed') void context.close();
    },
  };
}
