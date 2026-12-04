import React, { StrictMode, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { mountAudio } from './audio.js';
import { mountCanvas } from './canvas.js';
import { mountKeyboard } from './keyboard.js';
import { createModel, encoders } from './model.js';
import './style.css';

const ticks = Array.from({ length: 11 }, (_, i) => {
  const angle = (-135 + i * 27) * Math.PI / 180;
  const sine = Math.sin(angle);
  const cosine = -Math.cos(angle);
  return (
    <line
      key={i}
      x1={(36 + sine * 29).toFixed(2)}
      y1={(36 + cosine * 29).toFixed(2)}
      x2={(36 + sine * 33).toFixed(2)}
      y2={(36 + cosine * 33).toFixed(2)}
      stroke="#2D2634"
      strokeOpacity={i % 5 === 0 ? 1 : 0.45}
      strokeWidth="1"
    />
  );
});

function Header() {
  return (
    <header className="top">
      <h1>Тестовый синтезатор</h1>
      <p className="hint">A S D F G H J K — ноты · Shift + нота — запись в шаг · Delete — очистить · Space — старт / стоп</p>
    </header>
  );
}

function Ribbon({ canvas }) {
  return (
    <main id="stage">
      <canvas
        id="cv"
        ref={canvas}
        tabIndex={0}
        aria-label="Лента из восьми секций со скобой. Тон слева от скобы, Импульс справа. Стрелки влево и вправо двигают скобу."
      />
    </main>
  );
}

function Encoder({ name, value, model }) {
  const config = encoders[name];
  const drag = useRef(null);
  const fraction = (value - config.min) / (config.max - config.min);

  function pointerDown(event) {
    drag.current = { id: event.pointerId, y: event.clientY, value: model.getSnapshot()[name] };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    event.preventDefault();
  }

  function pointerMove(event) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    model.setEncoder(name, start.value + (start.y - event.clientY) / 160 *
      (config.max - config.min) * (event.shiftKey ? 0.25 : 1));
  }

  function endDrag(event) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }

  function keyDown(event) {
    const direction = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
    if (direction) {
      model.setEncoder(name, model.getSnapshot()[name] + direction * config.step * (event.shiftKey ? 10 : 1));
    } else if (event.key === 'Home') {
      model.setEncoder(name, config.min);
    } else if (event.key === 'End') {
      model.setEncoder(name, config.max);
    } else {
      return;
    }
    event.preventDefault();
  }

  return (
    <div className="ctl">
      <div className="box">
        <div
          className="knob"
          data-k={name}
          role="slider"
          tabIndex={0}
          aria-label={config.title}
          aria-valuemin={config.displayValue(config.min)}
          aria-valuemax={config.displayValue(config.max)}
          aria-valuenow={config.displayValue(value)}
          aria-valuetext={config.format(value)}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onDoubleClick={() => model.setEncoder(name, config.def)}
          onKeyDown={keyDown}
        >
          <svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true">
            <circle cx="36" cy="36" r="25" fill="#DCD6DF" stroke="#2D2634" strokeWidth="1" />
            {ticks}
            <g className="needle" transform={`rotate(${-135 + fraction * 270} 36 36)`}>
              <line x1="36" y1="36" x2="36" y2="15" stroke="#2D2634" strokeWidth="2" strokeLinecap="round" />
            </g>
          </svg>
        </div>
      </div>
      <span className="lab">{config.title}</span>
      <output>{config.format(value)}</output>
    </div>
  );
}

function Dock({ model }) {
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot);
  return (
    <section id="dock" aria-label="Управление">
      <div className="ctl">
        <div className="box">
          <button
            id="go"
            className="tbtn"
            type="button"
            aria-pressed={state.playing}
            aria-label="Старт / Стоп"
            onClick={model.toggle}
          >
            <i className="ico" />
            <span>{state.playing ? 'Стоп' : 'Старт'}</span>
          </button>
        </div>
      </div>
      {Object.keys(encoders).map(name => <Encoder key={name} name={name} model={model} value={state[name]} />)}
    </section>
  );
}

function App() {
  const [model] = useState(createModel);
  const canvas = useRef(null);

  useLayoutEffect(() => {
    const element = canvas.current;
    const audio = mountAudio(model.getState);
    const api = { getState: model.getState, getAudioFrame: audio.getAudioFrame };
    window.perexvat = api;
    const renderer = mountCanvas(element, model, audio.getAudioFrame);
    const disposeKeyboard = mountKeyboard(element, model, renderer);

    return () => {
      disposeKeyboard();
      renderer.dispose();
      audio.dispose();
      if (window.perexvat === api) delete window.perexvat;
    };
  }, [model]);

  return (
    <>
      <Header />
      <Ribbon canvas={canvas} />
      <Dock model={model} />
    </>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
