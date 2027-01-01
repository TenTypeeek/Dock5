// Small shared pieces in the dashboard's style.
import { useEffect, useRef, useState } from 'react';
import { Check, Info, Loader2, X } from 'lucide-react';
import { outcomes } from './context.js';
import Slider from './Slider.jsx';

/**
 * A button that shows how its action is going: working, then done or try again.
 * The labels are stacked in one cell, so it never changes size.
 */
export function Button({ variant = 'outline', icon: Icon, children, onClick, disabled, busyLabel, doneLabel = 'Done', failLabel = 'Try again', ...props }) {
  const [state, setState] = useState('idle');
  const alive = useRef(true);
  const timer = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; clearTimeout(timer.current); }; }, []);
  const click = onClick && (async (e) => {
    clearTimeout(timer.current);
    const before = { ...outcomes };
    setState('busy');
    let next = 'idle';
    try {
      await onClick(e);
      // A cancelled question or a change of view runs no action, so nothing is claimed.
      next = outcomes.failed > before.failed ? 'failed' : outcomes.ok > before.ok ? 'done' : 'idle';
    } catch (error) {
      next = 'failed';
      throw error;
    } finally {
      if (alive.current) {
        setState(next);
        if (next !== 'idle') timer.current = setTimeout(() => setState('idle'), 1800);
      }
    }
  });
  const text = (label) => (children ? label : null);
  const faces = {
    idle: <>{Icon && <Icon size={16} strokeWidth={1.8} />}{children}</>,
    busy: <><Loader2 size={16} className="spin" />{text(busyLabel ?? children)}</>,
    done: <><Check size={16} />{text(doneLabel)}</>,
    failed: <><X size={16} />{text(failLabel)}</>,
  };
  return (
    <button type="button" className={`btn ${variant} ${state}`} disabled={disabled || state === 'busy'} aria-busy={state === 'busy' || undefined} onClick={click} {...props}>
      {Object.entries(faces).map(([name, face]) => <span key={name} className="face" data-on={name === state || undefined} aria-hidden={name !== state || undefined}>{face}</span>)}
    </button>
  );
}

export function Card({ title, note, action, tone = '', className = '', children }) {
  return (
    <section className={`card ${tone} ${className}`}>
      {title && (
        <header className="card-head">
          <h3>{title}</h3>
          {note && <span className="dim" title={note}><Info size={15} strokeWidth={1.8} /></span>}
          <span className="grow" />
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

/** The sliding pill switch. */
export function Segmented({ options, value, onChange }) {
  return (
    <div className="segmented" role="tablist">
      <Slider />
      {options.map((o) => (
        <button type="button" role="tab" key={o.value} aria-selected={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Page({ title, chip, toolbar, children }) {
  return (
    <div className="page">
      <div className="page-title"><h1>{title}</h1>{chip}</div>
      {toolbar && <div className="toolbar">{toolbar}</div>}
      {children}
    </div>
  );
}

export function Empty({ icon: Icon, text, children }) {
  return (
    <Card className="empty">
      <Icon size={36} strokeWidth={1.4} />
      <p className="dim">{text}</p>
      {children}
    </Card>
  );
}

export function Chip({ children, tone = '' }) {
  return <span className={`chip ${tone}`}>{children}</span>;
}
