// Single-series charts drawn in the text colour of the card they sit on.
import { useState } from 'react';
import { useTween } from './motion.js';

/** Recent values as a line with a soft area under it. */
export function Spark({ data, max }) {
  const top = max ?? Math.max(1, ...data);
  const points = data.map((v, i) => `${(i / Math.max(1, data.length - 1)) * 100},${38 - Math.min(1, v / top) * 34}`);
  return (
    <svg className="spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
      {points.length > 1 && <>
        <path className="area" d={`M0,40L${points.join('L')}L100,40Z`} />
        <path className="line" d={`M${points.join('L')}`} />
      </>}
    </svg>
  );
}

export function MiniBars({ data, max }) {
  const top = max ?? Math.max(1, ...data);
  return (
    <div className="mini-bars" aria-hidden="true">
      {data.map((v, i) => <span key={i} className={i === data.length - 1 ? 'now' : ''}><i style={{ height: `${Math.min(100, (v / top) * 100)}%` }} /></span>)}
    </div>
  );
}

export function Ring({ value: target }) {
  const value = useTween(target);
  const r = 22;
  const length = 2 * Math.PI * r;
  return (
    <svg className="ring" viewBox="0 0 56 56" role="img" aria-label={`${value.toFixed(0)}% used`}>
      <circle cx="28" cy="28" r={r} className="track" />
      <circle cx="28" cy="28" r={r} className="value" strokeDasharray={`${(value / 100) * length} ${length}`} />
      <text x="28" y="32">{value.toFixed(0)}%</text>
    </svg>
  );
}

/** The half-circle dial with tick marks. */
export function Gauge({ value: target, caption }) {
  const value = useTween(target);
  const share = Math.max(0, Math.min(100, value)) / 100;
  const at = (fraction, radius) => {
    const angle = Math.PI * (1 - fraction);
    return [150 + radius * Math.cos(angle), 150 - radius * Math.sin(angle)];
  };
  const arc = `M${at(0, 104)}A104,104 0 0 1 ${at(1, 104)}`;
  const [kx, ky] = at(share, 104);
  return (
    <svg className="gauge" viewBox="0 0 300 172" role="img" aria-label={`${value.toFixed(0)} percent ${caption}`}>
      {Array.from({ length: 31 }, (_, i) => {
        const [x1, y1] = at(i / 30, 124);
        const [x2, y2] = at(i / 30, i % 5 ? 132 : 138);
        return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className="tick" />;
      })}
      <path d={arc} className="track" />
      <path d={arc} className="value" pathLength="100" strokeDasharray={`${share * 100} 100`} />
      <circle cx={kx} cy={ky} r="11" className="knob" />
      <circle cx={kx} cy={ky} r="4" className="knob-dot" />
      <text x="150" y="134" className="big">{value.toFixed(0)}%</text>
      <text x="150" y="156" className="small">{caption}</text>
    </svg>
  );
}

/** Capsule bars: history is hatched, the newest (or hovered) one is solid. */
export function Bars({ data, slots = 24, format, label }) {
  const [hover, setHover] = useState(null);
  const padded = [...Array(Math.max(0, slots - data.length)).fill(null), ...data.slice(-slots)];
  const known = data.slice(-slots);
  const average = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  const active = hover ?? padded.length - 1;
  return (
    <div className="bars" role="img" aria-label={`${label}, recent readings, average ${format(average)}`}>
      <div className="bars-axis">{[100, 75, 50, 25, 0].map((v) => <span key={v}>{v}%</span>)}</div>
      <div className="bars-plot" onPointerLeave={() => setHover(null)}>
        {[0, 25, 50, 75, 100].map((v) => <div key={v} className="grid-line" style={{ bottom: `${v}%` }} />)}
        <div className="average" style={{ bottom: `${average}%` }}><span>avg {format(average)}</span></div>
        {padded.map((v, i) => (
          <div key={i} className="bar-slot" onPointerEnter={() => setHover(i)}>
            {v === null ? <div className="bar future" /> : (
              <div className={`bar ${i === active ? 'now' : ''}`} style={{ height: `${Math.max(3, v)}%` }}>
                {i === active && (
                  <div className={`tooltip ${i > slots * 0.7 ? 'left' : ''}`}>
                    <b>{label}</b>
                    <span>{format(v)}</span>
                    <span className="dim">{i === padded.length - 1 ? 'now' : `${(padded.length - 1 - i) * 5} s ago`}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
