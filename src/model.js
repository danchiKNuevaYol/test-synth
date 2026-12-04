const percent = value => Math.round(value * 100);
const formatPercent = value => percent(value) + '%';

export const encoders = {
  bpm: {
    min: 60,
    max: 180,
    def: 96,
    step: 1,
    title: 'Темп',
    format: value => value + ' BPM',
    displayValue: value => value
  },
  cutoff: {
    min: 0,
    max: 1,
    def: 0.62,
    step: 0.01,
    title: 'Фильтр',
    format: formatPercent,
    displayValue: percent
  },
  metal: {
    min: 0,
    max: 1,
    def: 0.35,
    step: 0.01,
    title: 'Металл',
    format: formatPercent,
    displayValue: percent
  }
};

export function createModel() {
  let snapshot = {
    playing: false,
    bpm: 96,
    split: 5,
    steps: [60, null, 64, null, 67, null, 64, null],
    cutoff: 0.62,
    metal: 0.35,
    selected: 0,
    flash: null
  };
  const subscribers = new Set();

  function getState() {
    const { playing, bpm, split, steps, cutoff, metal } = snapshot;
    return {
      playing,
      bpm,
      split,
      steps: [...steps],
      cutoff,
      metal
    };
  }

  function update(patch, emit = true) {
    snapshot = { ...snapshot, ...patch };
    if (emit) window.dispatchEvent(new CustomEvent('perexvat:change', { detail: getState() }));
    for (const subscriber of subscribers) subscriber();
  }

  return {
    getState,
    getSnapshot: () => snapshot,
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    toggle() {
      update({ playing: !snapshot.playing });
    },
    setEncoder(key, value) {
      const encoder = encoders[key];
      const clamped = Math.max(encoder.min, Math.min(encoder.max, value));
      const next = key === 'bpm' ? Math.round(clamped) : Math.round(clamped * 100) / 100;
      if (next === snapshot[key]) return;
      update({
        [key]: next,
        flash: {
          text: encoder.title + ' ' + encoder.format(next),
          startedAt: performance.now() / 1000
        }
      });
    },
    setSplit(value) {
      const split = Math.max(0, Math.min(8, value));
      if (split !== snapshot.split) update({ split });
    },
    select(i) {
      if (snapshot.steps[i] != null) {
        if (i !== snapshot.selected) update({ selected: i }, false);
        return;
      }
      const steps = [...snapshot.steps];
      steps[i] = 60;
      update({ selected: i, steps });
    },
    setSelectedNote(midi) {
      if (midi == null && snapshot.steps[snapshot.selected] == null) return;
      const steps = [...snapshot.steps];
      steps[snapshot.selected] = midi;
      update({ steps });
    }
  };
}
