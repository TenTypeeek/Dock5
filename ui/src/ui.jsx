// Small shared pieces in the dashboard's style.
import { useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';

/** A button that stays disabled while its action runs. */
export function Button({ variant = 'outline', icon: Icon, children, onClick, disabled, ...props }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const click = onClick && (async (e) => {
    setBusy(true);
    try { await onClick(e); } finally { if (alive.current) setBusy(false); }
  });
  return (
    <button type="button" className={`btn ${variant}`} disabled={disabled || busy} onClick={click} {...props}>
      {Icon && <Icon size={17} strokeWidth={1.8} className={busy ? 'spin' : ''} />}
      {children}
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
