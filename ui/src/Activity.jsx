// What has been happening: the header's dropdown, and the timeline of changes.
import { useEffect, useRef, useState } from 'react';
import { Bell, ChevronDown, Database, FileText, History as HistoryIcon, KeyRound, Power, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { invoke } from './api.js';
import { useApp } from './context.js';
import { Empty, Page, Segmented } from './ui.jsx';
import { SkeletonCard } from './loading.jsx';

const KINDS = { server: Power, files: FileText, settings: SlidersHorizontal, database: Database, access: KeyRound };

/** The change history, fetched again each time the app's status refreshes. */
function useChanges(tick) {
  const [changes, setChanges] = useState(null);
  useEffect(() => {
    let live = true;
    invoke('changes').then((c) => live && setChanges(c), () => live && setChanges((c) => c ?? []));
    return () => { live = false; };
  }, [tick]);
  return changes;
}

const clock = (at) => new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function ago(at) {
  const minutes = Math.floor((Date.now() / 1000 - at) / 60);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(at * 1000).toLocaleDateString();
}

export function Activity({ notes, clear }) {
  const { status, go } = useApp();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(() => Number(localStorage.getItem('dock5Seen') ?? 0));
  const changes = useChanges(status) ?? [];
  const box = useRef(null);
  const fresh = notes.length + changes.filter((c) => c.at > seen).length;

  const close = () => {
    setOpen(false);
    const newest = changes[0]?.at ?? seen;
    setSeen(newest);
    localStorage.setItem('dock5Seen', String(newest));
  };
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!box.current.contains(e.target)) close(); };
    const keys = (e) => { if (e.key === 'Escape') close(); };
    addEventListener('pointerdown', outside);
    addEventListener('keydown', keys);
    return () => { removeEventListener('pointerdown', outside); removeEventListener('keydown', keys); };
  });

  const items = [
    ...notes.map((n) => ({ text: n.text, icon: TriangleAlert, alert: true, meta: ago(n.at) })),
    ...changes.slice(0, 6).map((c) => ({ text: c.text, icon: KINDS[c.kind] ?? HistoryIcon, meta: `${c.server} · ${ago(c.at)}`, fresh: c.at > seen })),
  ];

  return (
    <div className="activity" ref={box}>
      <button type="button" className="activity-button" aria-expanded={open} aria-label={`Activity, ${fresh} new`} onClick={() => (open ? close() : setOpen(true))}>
        <Bell size={16} /><span>{fresh ? `${fresh > 99 ? '99+' : fresh} new` : 'Activity'}</span><ChevronDown size={14} className="flip" />
      </button>
      {open && (
        <div className="activity-menu">
          <header><b>{fresh ? `${fresh} new ${fresh === 1 ? 'activity' : 'activities'}` : 'Recent activity'}</b><small>What’s been happening</small></header>
          <ul>
            {items.map((item, i) => (
              <li key={i} className={item.alert ? 'alert' : ''} style={{ animationDelay: `${i * 45}ms` }}>
                <span className="dot-icon"><item.icon size={14} /></span>
                <div><p>{item.text}</p>{item.meta && <small>{item.meta}</small>}</div>
                {item.fresh && <i className="live on" />}
              </li>
            ))}
            {!items.length && <li><p className="dim">Nothing yet. Changes you make show up here.</p></li>}
          </ul>
          <footer>
            {notes.length > 0 && <button type="button" className="link" onClick={clear}>Clear alerts</button>}
            <span className="grow" />
            <button type="button" className="link" onClick={() => { close(); go('history'); }}>See the timeline</button>
          </footer>
        </div>
      )}
    </div>
  );
}

const FILTERS = [['all', 'All'], ['files', 'Files'], ['settings', 'Settings'], ['database', 'Database'], ['server', 'Server'], ['access', 'Access']];

export default function Timeline() {
  const { status, server } = useApp();
  const [filter, setFilter] = useState('all');
  const [scope, setScope] = useState('server');
  const changes = useChanges(status);
  const shown = (changes ?? []).filter((c) => (filter === 'all' || c.kind === filter) && (scope === 'all' || !server || c.server === server.name));
  const days = [];
  shown.forEach((c) => {
    const day = new Date(c.at * 1000).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
    if (days.at(-1)?.day !== day) days.push({ day, items: [] });
    days.at(-1).items.push(c);
  });

  return (
    <Page title="Timeline">
      <div className="row">
        <Segmented value={filter} onChange={setFilter} options={FILTERS.map(([value, label]) => ({ value, label }))} />
        <span className="grow" />
        {server && <Segmented value={scope} onChange={setScope} options={[{ value: 'server', label: server.name }, { value: 'all', label: 'All servers' }]} />}
      </div>
      {!changes ? <SkeletonCard rows={5} />
        : !shown.length ? <Empty icon={HistoryIcon} text="No changes recorded yet. What you change in Dock5 shows up here." />
          : days.map((d) => (
            <section key={d.day} className="day">
              <h3>{d.day}</h3>
              <ol className="timeline-list">
                {d.items.map((c, i) => {
                  const Icon = KINDS[c.kind] ?? HistoryIcon;
                  return (
                    <li key={`${c.at}-${i}`}>
                      <span className="node"><Icon size={14} /></span>
                      <div><small>{clock(c.at)} · {c.server}</small><p>{c.text}</p></div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
    </Page>
  );
}
