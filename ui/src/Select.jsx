// A dropdown in the app's own style; the system's list cannot be restyled.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export default function Select({ value, options, onChange, disabled, className = '', label, children }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState(null);
  const button = useRef(null);
  const list = useRef(null);
  const typed = useRef({ text: '', at: 0 });
  const id = useId();
  const chosen = options.findIndex((o) => String(o.value) === String(value));

  const show = () => { setActive(Math.max(0, chosen)); setOpen(true); };
  const hide = () => { setOpen(false); setPlace(null); };
  const pick = (index) => {
    hide();
    button.current.focus();
    if (options[index] && index !== chosen) onChange(options[index].value);
  };

  // Under the button, or above it when there is more room there.
  useLayoutEffect(() => {
    if (!open) return;
    const box = button.current.getBoundingClientRect();
    const below = window.innerHeight - box.bottom - 16;
    const above = box.top - 16;
    const up = below < Math.min(260, options.length * 40) && above > below;
    const width = Math.max(box.width, 190);
    setPlace({
      left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)),
      minWidth: width,
      maxHeight: Math.min(320, up ? above : below),
      ...(up ? { bottom: window.innerHeight - box.top + 6 } : { top: box.bottom + 6 }),
    });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!list.current?.contains(e.target) && !button.current.contains(e.target)) hide(); };
    const moved = (e) => { if (!list.current?.contains(e.target)) hide(); };
    addEventListener('pointerdown', outside);
    addEventListener('scroll', moved, true);
    addEventListener('resize', hide);
    return () => {
      removeEventListener('pointerdown', outside);
      removeEventListener('scroll', moved, true);
      removeEventListener('resize', hide);
    };
  }, [open]);

  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active, place]);

  const keys = (e) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show(); }
      return;
    }
    const last = options.length - 1;
    const moves = { ArrowDown: Math.min(last, active + 1), ArrowUp: Math.max(0, active - 1), Home: 0, End: last };
    if (e.key in moves) { e.preventDefault(); setActive(moves[e.key]); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(active); }
    else if (e.key === 'Escape') { e.preventDefault(); hide(); }
    else if (e.key === 'Tab') hide();
    else if (e.key.length === 1) {
      // Typing jumps to the first option that starts with it.
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase(), at: now };
      const found = options.findIndex((o) => String(o.label).toLowerCase().startsWith(typed.current.text));
      if (found >= 0) setActive(found);
    }
  };

  return (
    <>
      <button ref={button} type="button" className={`select ${className}`} disabled={disabled} aria-label={label} aria-haspopup="listbox"
        aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={open ? `${id}-${active}` : undefined}
        onClick={() => (open ? hide() : show())} onKeyDown={keys}>
        {children}
        <span className="select-value">{options[chosen]?.label ?? '–'}</span>
        <ChevronDown size={15} />
      </button>
      {open && createPortal(
        <div ref={list} id={id} role="listbox" aria-label={label} className="menu" style={place ?? { visibility: 'hidden' }}>
          {options.map((o, i) => (
            <div key={o.value} id={`${id}-${i}`} role="option" aria-selected={i === chosen} className={i === active ? 'active' : ''}
              onPointerEnter={() => setActive(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
              <span>{o.label}{o.note && <small>{o.note}</small>}</span>
              {i === chosen && <Check size={15} />}
            </div>
          ))}
        </div>,
        button.current.closest('dialog') ?? document.body,
      )}
    </>
  );
}
