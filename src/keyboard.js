const keys = { KeyA: 60, KeyS: 62, KeyD: 64, KeyF: 65, KeyG: 67, KeyH: 69, KeyJ: 71, KeyK: 72 };
const isButton = target => target?.closest?.('button');

export function mountKeyboard(canvas, model, renderer) {
  const inputs = new AbortController();
  const { signal } = inputs;
  const pressed = new Map();

  function emitNote(midi, down, voice) {
    window.dispatchEvent(new CustomEvent('perexvat:note', {
      detail: { midi, down, voice }
    }));
  }

  function handleKeyDown(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const onCanvas = document.activeElement === canvas;
    const { split, selected } = model.getSnapshot();

    if (event.code === 'Space') {
      if (isButton(event.target)) return;
      event.preventDefault();
      if (!event.repeat) model.toggle();
      return;
    }
    if (event.key === 'Delete' || (event.key === 'Backspace' && onCanvas)) {
      event.preventDefault();
      model.setSelectedNote(null);
      return;
    }
    if (event.code === 'BracketLeft' || (event.key === 'ArrowLeft' && onCanvas)) {
      event.preventDefault();
      model.setSplit(split - 1);
      return;
    }
    if (event.code === 'BracketRight' || (event.key === 'ArrowRight' && onCanvas)) {
      event.preventDefault();
      model.setSplit(split + 1);
      return;
    }

    const midi = keys[event.code];
    if (midi == null || event.repeat || pressed.has(event.code)) return;
    event.preventDefault();
    const voice = selected < split ? 'tone' : 'impulse';
    pressed.set(event.code, { midi, voice, selected });
    renderer.noteOn(selected);
    if (event.shiftKey) model.setSelectedNote(midi);
    emitNote(midi, true, voice);
  }

  function release(code) {
    const held = pressed.get(code);
    if (!held) return;
    pressed.delete(code);
    renderer.noteOff(held.selected);
    emitNote(held.midi, false, held.voice);
  }

  function releaseAll() {
    for (const code of pressed.keys()) release(code);
  }

  window.addEventListener('keydown', handleKeyDown, { signal });
  window.addEventListener('keyup', event => {
    if (event.code === 'Space' && !isButton(event.target)) event.preventDefault();
    release(event.code);
  }, { signal });
  window.addEventListener('blur', releaseAll, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseAll();
  }, { signal });

  return () => {
    inputs.abort();
    releaseAll();
  };
}
