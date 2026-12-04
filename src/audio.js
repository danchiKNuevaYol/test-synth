export function mountAudio(getState) {
  const frame = { step: -1, spectrum: new Uint8Array(512) };
  const heldNotes = new Map();
  const modulators = new Set();
  const scheduledSteps = [];
  const scheduleAhead = 0.09;
  let state = getState();
  let context;
  let toneFilter;
  let impulseInput;
  let analyser;
  let schedulerTimer;
  let nextTime = 0;
  let nextStep = 0;
  let audibleStep = -1;
  let resumeRequest;
  const listeners = new AbortController();
  const { signal } = listeners;

  const cutoffHz = value => 180 * Math.pow(9000 / 180, value);
  const fmDepth = (hz, value) => hz * 2.4 * value;
  const eighthNoteDuration = bpm => 30 / bpm;

  function saturationCurve(drive, ceiling) {
    return Float32Array.from({
      length: 2049
    }, (_, i) => ceiling * Math.tanh(drive * (i / 1024 - 1)));
  }

  function connectVoice(input, volume, pan, output) {
    const level = context.createGain();
    const panner = context.createStereoPanner();
    level.gain.value = volume;
    panner.pan.value = pan;
    input.connect(level).connect(panner).connect(output);
  }

  function createAudioGraph() {
    context = new AudioContext({ latencyHint: 'interactive' });
    const mix = context.createGain();
    mix.gain.value = 0.72;
    const ceiling = context.createWaveShaper();
    ceiling.curve = saturationCurve(1.2, 0.86);
    analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    mix.connect(ceiling).connect(analyser).connect(context.destination);

    toneFilter = context.createBiquadFilter();
    toneFilter.type = 'lowpass';
    toneFilter.frequency.value = cutoffHz(state.cutoff);
    toneFilter.Q.value = 0.65;
    const toneBus = context.createGain();
    const delay = context.createDelay(0.5);
    delay.delayTime.value = 0.155;
    const feedback = context.createGain();
    feedback.gain.value = 0.28;
    const echo = context.createGain();
    echo.gain.value = 0.25;
    toneFilter.connect(toneBus);
    toneFilter.connect(delay).connect(feedback).connect(delay);
    delay.connect(echo).connect(toneBus);
    connectVoice(toneBus, 0.29, -0.23, mix);

    impulseInput = context.createWaveShaper();
    impulseInput.curve = saturationCurve(2.2, 1);
    impulseInput.oversample = '2x';
    const impulseBus = context.createGain();
    const reverb = context.createConvolver();
    const length = Math.round(context.sampleRate * 0.19);
    const response = context.createBuffer(2, length, context.sampleRate);
    for (let ch = 0; ch < response.numberOfChannels; ch++) {
      const samples = response.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        samples[i] = (2 * Math.random() - 1) * (1 - i / length) ** 3;
      }
    }
    reverb.buffer = response;
    const wet = context.createGain();
    wet.gain.value = 0.24;
    impulseInput.connect(impulseBus);
    impulseInput.connect(reverb).connect(wet).connect(impulseBus);
    connectVoice(impulseBus, 0.25, 0.23, mix);

    context.addEventListener('statechange', () => {
      if (context.state === 'running' && state.playing && schedulerTimer == null) startTransport();
    }, { signal });
  }

  function unlockAudio(event) {
    if (!event.isTrusted) return;
    if (!context) createAudioGraph();
    if (context.state === 'running' || resumeRequest) return;
    resumeRequest = context.resume().catch(() => {}).finally(() => {
      resumeRequest = null;
    });
  }

  function startNote(midi, voice, time, duration) {
    const tone = voice === 'tone';
    const hz = 440 * 2 ** ((midi - 69) / 12);
    const attack = tone ? 0.035 : 0.004;
    const decay = tone ? 0.13 : 0.055;
    const peak = tone ? 0.46 : 0.38;
    const sustain = tone ? 0.29 : 0.065;
    const releaseTime = tone ? 0.145 : 0.072;
    const oscillator = context.createOscillator();
    oscillator.type = tone ? 'triangle' : 'sine';
    oscillator.frequency.value = hz;
    const envelope = context.createGain();
    const gain = envelope.gain;
    gain.setValueAtTime(0, time);
    gain.linearRampToValueAtTime(peak, time + attack);
    gain.linearRampToValueAtTime(sustain, time + attack + decay);
    oscillator.connect(envelope).connect(tone ? toneFilter : impulseInput);

    let fmOscillator;
    let depthNode;
    let modulation;
    if (!tone) {
      fmOscillator = context.createOscillator();
      fmOscillator.frequency.value = 2 * hz;
      depthNode = context.createGain();
      depthNode.gain.value = fmDepth(hz, state.metal);
      modulation = { hz, gain: depthNode.gain };
      modulators.add(modulation);
      fmOscillator.connect(depthNode).connect(oscillator.frequency);
      fmOscillator.start(time);
    }
    oscillator.onended = () => {
      oscillator.disconnect();
      envelope.disconnect();
      if (fmOscillator) {
        modulators.delete(modulation);
        fmOscillator.disconnect();
        depthNode.disconnect();
      }
    };
    oscillator.start(time);

    function stopAt(at) {
      oscillator.stop(at);
      if (fmOscillator) fmOscillator.stop(at);
    }

    function release(at) {
      const age = Math.max(0, at - time);
      const level = age < attack ? peak * age / attack : peak + (sustain - peak) * Math.min(1, (age - attack) / decay);
      gain.cancelScheduledValues(at);
      gain.linearRampToValueAtTime(level, at);
      gain.linearRampToValueAtTime(0, at + releaseTime);
      stopAt(at + releaseTime);
    }

    if (duration != null) release(time + duration);
    return { release, stopAt };
  }

  function schedule() {
    if (context.state !== 'running') return;
    const now = context.currentTime;
    const interval = eighthNoteDuration(state.bpm);

    if (nextTime < now) {
      const missed = Math.ceil((now - nextTime) / interval);
      nextStep = (nextStep + missed) % 8;
      nextTime += missed * interval;
    }
    while (nextTime < now + scheduleAhead) {
      const midi = state.steps[nextStep];
      const voice = nextStep < state.split ? 'tone' : 'impulse';
      const note = midi == null ? null : startNote(midi, voice, nextTime, interval * 0.78);
      scheduledSteps.push({ step: nextStep, time: nextTime, note });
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
    while (scheduledSteps.length && scheduledSteps[0].time <= outputTime) audibleStep = scheduledSteps.shift().step;
  }

  function startTransport() {
    nextTime = context.currentTime + 0.025;
    nextStep = 0;
    schedulerTimer = setInterval(schedule, 20);
    schedule();
  }

  function discardFuture(now) {
    const first = scheduledSteps.findIndex(event => event.time > now);
    if (first < 0) return;
    const pending = scheduledSteps.splice(first);
    nextTime = pending[0].time;
    nextStep = pending[0].step;
    for (const event of pending) event.note?.stopAt(now);
  }

  function handleStateChange() {
    const previous = state;
    state = getState();
    if (!context) return;
    const now = context.currentTime;
    if (state.cutoff !== previous.cutoff) {
      toneFilter.frequency.setTargetAtTime(cutoffHz(state.cutoff), now, 0.025);
    }
    if (state.metal !== previous.metal) {
      for (const { hz, gain } of modulators) {
        gain.setTargetAtTime(fmDepth(hz, state.metal), now, 0.018);
      }
    }

    if (!state.playing) {
      if (schedulerTimer != null) clearInterval(schedulerTimer);
      schedulerTimer = null;
      discardFuture(now);
      scheduledSteps.length = 0;
      audibleStep = -1;
      return;
    }
    if (schedulerTimer == null) {
      if (context.state === 'running') startTransport();
      return;
    }

    const tempoChanged = state.bpm !== previous.bpm;
    if (tempoChanged || state.split !== previous.split || state.steps.some((midi, i) => midi !== previous.steps[i])) {
      discardFuture(now);
      if (tempoChanged) {
        nextTime = now + (nextTime - now) * previous.bpm / state.bpm;
      }
      schedule();
    }
  }

  function handleManualNote({ detail: { midi, down, voice } }) {
    if (!context) return;
    const key = voice + ':' + midi;
    const now = context.currentTime;
    if (down) {
      if (!heldNotes.has(key)) heldNotes.set(key, startNote(midi, voice, now));
    } else {
      heldNotes.get(key)?.release(now);
      heldNotes.delete(key);
    }
  }

  window.addEventListener('pointerdown', unlockAudio, { capture: true, signal });
  window.addEventListener('keydown', unlockAudio, { capture: true, signal });
  window.addEventListener('click', unlockAudio, { capture: true, signal });
  window.addEventListener('perexvat:change', handleStateChange, { signal });
  window.addEventListener('perexvat:note', handleManualNote, { signal });
  return {
    getAudioFrame() {
      if (analyser) analyser.getByteFrequencyData(frame.spectrum);
      if (state.playing && context?.state === 'running') updateAudibleStep();
      frame.step = state.playing ? audibleStep : -1;
      return frame;
    },
    dispose() {
      listeners.abort();
      if (schedulerTimer != null) clearInterval(schedulerTimer);
      schedulerTimer = null;
      scheduledSteps.length = 0;
      heldNotes.clear();
      modulators.clear();
      if (context && context.state !== 'closed') void context.close();
    }
  };
}
