// Ways to choose instead of type: a popup, a box that suggests, and pickers for files and folders.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, ChevronRight, File, Folder, HardDrive, X } from 'lucide-react';
import { invoke } from './api.js';
import { SkeletonRows } from './loading.jsx';

export function Modal({ title, note, close, wide, children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} className={`modal ${wide ? 'wide-modal' : ''}`} aria-label={title} onCancel={(e) => { e.preventDefault(); close(); }}>
      <header>
        <div className="grow"><h2>{title}</h2>{note && <p className="dim">{note}</p>}</div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={close}><X size={17} /></button>
      </header>
      {children}
    </dialog>
  );
}

/** A text box with a list of likely values under it. Anything else can still be typed. */
export function Combo({ value, onChange, suggestions, ...props }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState(null);
  const input = useRef(null);
  const list = useRef(null);
  const id = useId();
  const options = suggestions.map((s) => (typeof s === 'string' ? { value: s } : s));
  // Everything is offered until something is typed; then only what matches it.
  const shown = (typed ? options.filter((o) => `${o.value} ${o.note ?? ''}`.toLowerCase().includes(String(value).toLowerCase())) : options).slice(0, 100);

  const close = () => { setOpen(false); setActive(-1); setTyped(false); };
  const pick = (option) => { onChange(option.value); close(); };
  useLayoutEffect(() => {
    if (!open) return;
    const box = input.current.getBoundingClientRect();
    const below = window.innerHeight - box.bottom - 16;
    const up = below < 180 && box.top > below;
    setPlace({ left: box.left, minWidth: box.width, maxHeight: Math.min(240, up ? box.top - 16 : below), ...(up ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }) });
  }, [open, shown.length]);
  useEffect(() => {
    if (!open) return undefined;
    const moved = (e) => { if (!list.current?.contains(e.target)) close(); };
    addEventListener('scroll', moved, true);
    addEventListener('resize', close);
    return () => { removeEventListener('scroll', moved, true); removeEventListener('resize', close); };
  }, [open]);
  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active]);

  return (
    <>
      <input {...props} ref={input} value={value} autoComplete="off" role="combobox" aria-expanded={open && shown.length > 0} aria-controls={id}
        onChange={(e) => { onChange(e.target.value); setTyped(true); setOpen(true); setActive(-1); }}
        onClick={() => setOpen(true)} onBlur={close}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(Math.min(shown.length - 1, active + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, active - 1)); }
          else if (e.key === 'Enter' && open && shown[active]) { e.preventDefault(); pick(shown[active]); }
          // Only the list closes; a popup around it stays.
          else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); close(); }
        }} />
      {open && shown.length > 0 && createPortal(
        <div ref={list} id={id} role="listbox" className="menu" style={place ?? { visibility: 'hidden' }}>
          {shown.map((o, i) => (
            <div key={o.value} role="option" aria-selected={o.value === value} className={i === active ? 'active' : ''}
              onPointerEnter={() => setActive(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(o)}>
              <span>{o.value}{o.note && <small>{o.note}</small>}</span>
            </div>
          ))}
        </div>,
        input.current.closest('dialog') ?? document.body,
      )}
    </>
  );
}

const join = (dir, name) => (dir ? `${dir}/${name}` : name);

/** The server's files and folders with a box beside each. `picked` holds paths; "/" is everything. */
export function ServerTree({ picked, setPicked }) {
  const [folders, setFolders] = useState({});
  const [expanded, setExpanded] = useState(() => new Set());
  const [error, setError] = useState('');
  const load = (path) => invoke('fm_list', { path }).then((entries) => setFolders((f) => ({ ...f, [path]: entries })), (e) => setError(String(e)));
  useEffect(() => { load(''); }, []);

  const toggle = (path) => {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path); else { next.add(path); if (!folders[path]) load(path); }
    setExpanded(next);
  };
  const all = picked.includes('/');
  const covered = (path) => all || picked.some((p) => path.startsWith(`${p}/`));
  const check = (path, on) => setPicked(on ? [...picked.filter((p) => !p.startsWith(`${path}/`)), path] : picked.filter((p) => p !== path));

  const branch = (path, depth) => (folders[path] ?? []).map((entry) => {
    const full = join(path, entry.name);
    return (
      <li key={full}>
        <div className="pick-row" style={{ paddingLeft: depth * 18 }}>
          {entry.dir
            ? <button type="button" className="icon-btn" aria-expanded={expanded.has(full)} aria-label={`Open ${full}`} onClick={() => toggle(full)}><ChevronRight size={14} className="turn" /></button>
            : <span className="pick-gap" />}
          <label>
            <input type="checkbox" checked={covered(full) || picked.includes(full)} disabled={covered(full)} onChange={(e) => check(full, e.target.checked)} />
            {entry.dir ? <Folder size={15} /> : <File size={15} />}<span>{entry.name}</span>
          </label>
        </div>
        {expanded.has(full) && <ul>{branch(full, depth + 1)}</ul>}
      </li>
    );
  });

  return (
    <div className="pick-list">
      <div className="pick-row">
        <span className="pick-gap" />
        <label><input type="checkbox" checked={all} onChange={(e) => setPicked(e.target.checked ? ['/'] : [])} /><HardDrive size={15} /><span><b>Everything</b> in the server folder</span></label>
      </div>
      {!folders[''] && !error && <SkeletonRows rows={4} />}
      {error && <p className="warning">{error}</p>}
      <ul>{branch('', 0)}</ul>
    </div>
  );
}

/** Folders of the machine Dock5 runs on, for the web panel, where there is no system dialog. */
export function PathBrowser({ directory, extensions, start, done }) {
  const [path, setPath] = useState(start ?? '');
  const [listing, setListing] = useState(null);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState(path);
  useEffect(() => {
    let live = true;
    invoke('browse', { path }).then(
      (l) => { if (live) { setListing(l); setTyped(l.path); setError(''); } },
      (e) => { if (live) { if (path) setError(String(e)); else setListing({ folders: [], files: [] }); } },
    );
    return () => { live = false; };
  }, [path]);

  const inside = (name) => (listing.path ? `${listing.path.replace(/[\\/]$/, '')}/${name}` : name);
  const files = directory ? [] : (listing?.files ?? []).filter((f) => !extensions || extensions.some((x) => f.toLowerCase().endsWith(`.${x}`) || f === 'run.sh'));

  return (
    <Modal title={directory ? 'Choose a folder' : 'Choose a file'} note="On the machine Dock5 runs on" close={() => done(null)} wide>
      <form className="row browse-bar" onSubmit={(e) => { e.preventDefault(); setPath(typed.trim()); }}>
        <button type="button" className="icon-btn" aria-label="Up one folder" title="Up one folder" disabled={!listing?.path} onClick={() => setPath(listing.parent ?? '')}><ArrowUp size={16} /></button>
        <input className="grow" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Folder path" placeholder="Or paste a path and press Enter" />
      </form>
      {error && <p className="warning">{error}</p>}
      <div className="pick-list tall">
        {!listing && <SkeletonRows rows={5} />}
        {listing?.folders.map((name) => <button type="button" className="pick-item" key={name} onClick={() => setPath(inside(name))}><Folder size={15} />{name}</button>)}
        {files.map((name) => <button type="button" className="pick-item" key={name} onClick={() => done(inside(name))}><File size={15} />{name}</button>)}
        {listing && !listing.folders.length && !files.length && <p className="dim pad">Nothing to choose here.</p>}
      </div>
      {directory && (
        <div className="row end">
          <button type="button" className="btn outline" onClick={() => done(null)}>Cancel</button>
          <button type="button" className="btn solid" disabled={!listing?.path} onClick={() => done(listing.path)}>Choose this folder</button>
        </div>
      )}
    </Modal>
  );
}
