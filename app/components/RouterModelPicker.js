'use client';

import { useRef, useState } from 'react';
import { CheckIcon, CpuIcon } from './Icons';

const models = [
  { name: 'hEX S', code: 'RB760iGS', photo: 'hex-s' },
  { name: 'hAP ax²', code: 'C52iG-5HaxD2HaxD-TC', photo: 'hap-ax2' },
  { name: 'hAP ax³', code: 'C53UiG+5HPaxD2HPaxD', photo: 'hap-ax3' },
  { name: 'L009', code: 'L009UiGS-RM', photo: 'l009' },
  { name: 'RB4011', code: 'RB4011iGS+RM', photo: 'rb4011' },
  { name: 'RB5009', code: 'RB5009UG+S+IN', photo: 'rb5009' },
  { name: 'CCR2004', code: 'CCR2004-16G-2S+', photo: 'ccr2004' },
];

export default function RouterModelPicker({ value, onChange }) {
  const dropdown = useRef(null);
  const summary = useRef(null);
  const [choosingOther, setChoosingOther] = useState(false);
  const active = models.find(model => model.code === value);
  const other = choosingOther || Boolean(value && !active);

  function choose(model) {
    setChoosingOther(model === null);
    onChange(model?.code || '');
    dropdown.current.open = false;
    summary.current.focus();
  }

  return (
    <div className="an-model-field">
      <span id="router-model-label">Router model <span className="an-model-optional">optional</span></span>
      <details className="an-model-picker" ref={dropdown}
        onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
        onKeyDown={event => {
          if (event.key === 'Escape' && dropdown.current.open) {
            event.preventDefault();
            dropdown.current.open = false;
            summary.current.focus();
          }
        }}>
        <summary ref={summary} aria-labelledby="router-model-label router-model-value">
          {active ? <img src={`/router-models/${active.photo}.webp`} width="46" height="34" alt="" /> : <CpuIcon size={20} />}
          <span id="router-model-value">{active ? `${active.name} · ${active.code}` : other ? 'Other MikroTik model' : 'Choose a MikroTik model'}</span>
          <span aria-hidden="true">⌄</span>
        </summary>
        <ul className="an-model-options">
          {models.map(model => (
            <li key={model.code}>
              <button type="button" onClick={() => choose(model)} aria-pressed={active?.code === model.code}>
                <img src={`/router-models/${model.photo}.webp`} width="72" height="52" alt="" />
                <span><strong>{model.name}</strong><small>{model.code}</small></span>
                {active?.code === model.code && <CheckIcon aria-hidden="true" />}
              </button>
            </li>
          ))}
          <li><button type="button" onClick={() => choose(null)} aria-pressed={other}><span>Other model</span></button></li>
          <li><button type="button" onClick={() => choose({ code: '' })}>Clear selection</button></li>
        </ul>
      </details>
      {other && <label>Model printed on the router<input value={value} onChange={event => onChange(event.target.value)} maxLength={100} /></label>}
    </div>
  );
}
