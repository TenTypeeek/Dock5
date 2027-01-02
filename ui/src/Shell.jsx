// The frame around every screen: sidebar, header and the search palette.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChevronRight, ChevronsUpDown, Database, ExternalLink, FolderTree, History, House, KeyRound, LayoutGrid, PanelLeft, Play, Plus,
  ArrowUpCircle, BookOpen, Layers, ShoppingBag, OctagonX, Paintbrush, CircleUser, FileCog, RotateCw, Search, Settings, SlidersHorizontal, Sparkles, Square, SquareTerminal, Sun, Table2, Rocket, Archive } from 'lucide-react';
import { Activity } from './Activity.jsx';
import { web } from './api.js';
import { Avatar } from './SignIn.jsx';
import Slider from './Slider.jsx';
import { useApp } from './context.js';
import { useTxAdmin } from './Guide.jsx';
import Mark from './Mark.jsx';
import { Logo } from './ServerLogo.jsx';
import { Button } from './ui.jsx';

/** Every place in the app, so the sidebar, header and search agree on the names. */
export const PLACES = [
  { page: 'home', label: 'Home', icon: House },
  { page: 'console', need: ['console'], label: 'Console', icon: SquareTerminal },
  { page: 'database', need: ['database_view', 'database_edit'], label: 'Database', icon: Database, views: [['browse', 'Browser', Table2], ['manage', 'All databases', Layers]] },
  { page: 'files', need: ['files_view', 'sftp'], label: 'Files', icon: FolderTree, views: [['files', 'File manager', FolderTree], ['access', 'SFTP users', KeyRound]] },
  { page: 'config', need: ['config', 'files_view'], label: 'Config', icon: FileCog },
  { page: 'store', need: ['config'], label: 'Store', icon: ShoppingBag },
  { page: 'push', need: ['owner'], label: 'Push to production', icon: Rocket },
  { page: 'server', need: ['server_settings'], label: 'Server settings', icon: SlidersHorizontal },
  { page: 'ai', need: ['ai'], label: 'AI access', icon: Sparkles },
  { page: 'history', need: ['timeline'], label: 'Timeline', icon: History },
];
const EXTRA = [{ page: 'learn', label: 'Learn', icon: BookOpen }, { page: 'library', need: ['owner'], label: 'Backups', icon: Archive }, { page: 'create', need: ['servers'], label: 'New server', icon: Plus }, { page: 'updates', need: ['updates'], label: 'Updates', icon: ArrowUpCircle }, { page: 'settings', need: ['owner'], label: 'Dock5 settings', icon: Settings }, { page: 'preferences', label: 'App settings', icon: Paintbrush }, ...(web ? [{ page: 'account', label: 'Account', icon: CircleUser }] : [])];

/** The permissions a screen takes; any one of them is enough. */
export function neededFor(page, view) {
  if (page === 'files') return view === 'access' ? ['sftp'] : ['files_view'];
  if (page === 'database' && view === 'manage') return ['database_edit'];
  return [...PLACES, ...EXTRA].find((p) => p.page === page)?.need ?? [];
}

export const firstView = (page) => PLACES.find((p) => p.page === page)?.views?.[0][0] ?? '';

function ServerSwitcher({ collapsed, allServers }) {
  const { settings, server, profiles, status, selectServer, go } = useApp();
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!box.current.contains(e.target)) setOpen(false); };
    const keys = (e) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('pointerdown', outside);
    addEventListener('keydown', keys);
    return () => { removeEventListener('pointerdown', outside); removeEventListener('keydown', keys); };
  }, [open]);

  const profile = profiles.find((p) => p.path === server?.path);
  const state = (i) => {
    const p = profiles.find((x) => x.path === settings.servers[i]?.path);
    if (p?.online) return `Online · ${p.players.length} of ${p.max}`;
    return status.servers[i] ? 'Starting' : 'Stopped';
  };
  const then = (action) => () => { setOpen(false); action(); };

  return (
    <div className="switcher" ref={box}>
      <button type="button" className="switch" aria-haspopup="menu" aria-expanded={open} title={collapsed ? server?.name : undefined} onClick={() => setOpen(!open)}>
        {server ? <Logo profile={profile ?? server} size={34} /> : <Mark />}
        <span className="switch-text"><b>{server?.name ?? 'Dock5'}</b><small>{server ? state(settings.active) : 'No server yet'}</small></span>
        <ChevronsUpDown size={15} />
      </button>
      {open && (
        <div className="menu switch-menu" role="menu">
          {settings.servers.map((s, i) => (
            <button type="button" role="menuitemradio" aria-checked={i === settings.active} key={s.path} onClick={then(() => selectServer(i))}>
              <i className={`live ${status.servers[i] ? 'on' : ''}`} /><span className="grow">{s.name}</span><small>{state(i)}</small>
            </button>
          ))}
          <hr />
          <button type="button" role="menuitem" onClick={then(() => go('create'))}><Plus size={15} />New server</button>
          <button type="button" role="menuitem" onClick={then(allServers)}><LayoutGrid size={15} />All servers</button>
        </div>
      )}
    </div>
  );
}

// The width at which styles.css shrinks the sidebar to icons.
const NARROW = window.matchMedia('(max-width: 860px)');
const useNarrow = () => useSyncExternalStore((changed) => {
  NARROW.addEventListener('change', changed);
  return () => NARROW.removeEventListener('change', changed);
}, () => NARROW.matches);

export function Sidebar({ collapsed, search, allServers }) {
  const narrow = useNarrow();
  const small = collapsed || narrow;
  const { route, go, profile, can } = useApp();
  const allowed = (place) => !place.need || can(...place.need);
  // Which groups are closed, remembered between visits.
  const [shut, setShut] = useState(() => JSON.parse(localStorage.getItem('dock5Closed') ?? '{}'));
  const fold = (page, closed) => setShut((s) => {
    const next = { ...s, [page]: closed };
    localStorage.setItem('dock5Closed', JSON.stringify(next));
    return next;
  });

  const item = ({ page, label, icon: Icon, views }) => {
    const here = route.page === page;
    const expanded = views && !small && !shut[page];
    // With only icons showing, each further page of a group gets its own below it.
    const more = small && views ? views.slice(1).filter(([view]) => can(...neededFor(page, view))) : [];
    return (
      <div key={page}>
        <div className="nav-row">
          <button type="button" className="nav-item" aria-current={here && !expanded && !more.some(([view]) => view === route.view) ? 'page' : undefined} title={small ? label : undefined} aria-label={label}
            onClick={() => { if (views && shut[page]) fold(page, false); go(page); }}>
            <Icon size={17} strokeWidth={1.8} /><span className="grow">{label}</span>
          </button>
          {views && !small && (
            <button type="button" className="fold" aria-expanded={!!expanded} aria-label={`${expanded ? 'Hide' : 'Show'} ${label} pages`} onClick={() => fold(page, !shut[page])}>
              <ChevronRight size={15} className="turn" />
            </button>
          )}
        </div>
        {more.map(([view, name, ViewIcon]) => (
          <div className="nav-row" key={view}>
            <button type="button" className="nav-item" title={name} aria-label={name} aria-current={here && route.view === view ? 'page' : undefined} onClick={() => go(page, view)}>
              <ViewIcon size={15} strokeWidth={1.8} />
            </button>
          </div>
        ))}
        {views && !small && (
          <div className={`nav-sub-wrap ${expanded ? 'open' : ''}`} inert={!expanded}>
          <div className="nav-sub">
            {views.filter(([view]) => can(...neededFor(page, view))).map(([view, name]) => (
              <button type="button" key={view} className="nav-item" aria-current={here && route.view === view ? 'page' : undefined} onClick={() => go(page, view)}>{name}</button>
            ))}
          </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <ServerSwitcher collapsed={collapsed} allServers={allServers} />
      <nav>
        <Slider />
        <button type="button" className="nav-item" title={collapsed ? 'Search' : undefined} aria-label="Search" onClick={search}>
          <Search size={17} strokeWidth={1.8} /><span className="grow">Search</span><kbd>Ctrl K</kbd>
        </button>
        {PLACES.slice(0, 2).filter(allowed).map(item)}
        <p className="nav-heading">Manage</p>
        {PLACES.slice(2).filter(allowed).map(item)}
      </nav>
      <div className="nav-foot">
        {EXTRA.filter((e) => e.page !== 'account').filter(allowed).map(item)}
        <button type="button" className="nav-item" aria-current={route.page === (web ? 'account' : 'preferences') ? 'page' : undefined} aria-label={web ? 'Account' : 'Your profile'} title={collapsed ? profile.display || profile.name : undefined} onClick={() => go(web ? 'account' : 'preferences')}>
          <Avatar user={{ ...profile, name: profile.display || profile.name }} size={20} /><span className="grow">{profile.display || profile.name}</span>
        </button>
      </div>
    </aside>
  );
}

/** Where you are, and the controls for the selected server, on every screen. */
export function Header({ toggleSidebar, notes, clearNotes }) {
  const { server, status, route, go, call, ask, toast, refreshProfiles, can } = useApp();
  const openTx = useTxAdmin();
  const place = [...PLACES, ...EXTRA].find((p) => p.page === route.page);
  const view = place?.views?.find(([v]) => v === route.view);
  const running = !!status.fxserver.running;
  const run = async (...commands) => {
    for (const command of commands) await call(command);
    refreshProfiles();
  };

  const terminate = async () => {
    if (!(await ask(`Terminate ${server.name}? Every process of it is closed by force, players are disconnected, and it will not start with Dock5 again until you turn that back on. Your files and database stay.`, { confirm: 'Terminate' }))) return;
    const ended = await call('fx_terminate');
    if (ended !== undefined) toast(ended > 0 && ended !== true ? `Terminated, including ${ended} left-over process(es).` : `${server.name} is terminated.`);
    refreshProfiles();
  };

  return (
    <header className="topbar">
      <button type="button" className="icon-btn" aria-label="Toggle sidebar" title="Toggle sidebar (Ctrl+B)" onClick={toggleSidebar}><PanelLeft size={17} /></button>
      <ol className="trail">
        {server && !['learn', 'create', 'settings', 'account', 'updates', 'preferences'].includes(route.page) && <li><button type="button" onClick={() => go('home')}>{server.name}</button></li>}
        <li>{view ? <button type="button" onClick={() => go(route.page)}>{place.label}</button> : <b>{place?.label}</b>}</li>
        {view && <li><b>{view[1]}</b></li>}
      </ol>
      <span className="grow" />
      <Activity notes={notes} clear={clearNotes} />
      {server && (
        <div className="row controls">
          {server.dev && <span className="chip" title="Development server: 10 player slots">DEV</span>}
          <span className="state"><i className={`live ${running ? 'on' : ''}`} />{running ? 'Running' : 'Stopped'}</span>
          {!can('control') ? null : running ? <>
            <Button icon={RotateCw} busyLabel="Restarting" onClick={() => run('fx_stop', 'fx_start')}>Restart</Button>
            <Button icon={Square} busyLabel="Stopping" onClick={() => run('fx_stop')}>Stop</Button>
          </> : <Button variant="solid" icon={Play} busyLabel="Starting" onClick={() => run('fx_start')}>Start server</Button>}
          {can('control') && <Button variant="danger" icon={OctagonX} title="Terminate: force-close the server" aria-label="Terminate server" onClick={terminate} />}
          {server.txadmin && <Button icon={ExternalLink} disabled={!running} onClick={() => openTx({ port: server.txa_port, registered: true })}>txAdmin</Button>}
        </div>
      )}
    </header>
  );
}

/** Ctrl+K: every screen, for every server, one search away. */
export function Palette({ close, allServers, toggleTheme }) {
  const { settings, server, status, go, selectServer, call, refreshProfiles, can } = useApp();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const dialog = useRef(null);
  const list = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);

  const entries = useMemo(() => {
    const out = [];
    const screens = PLACES.flatMap((p) => (p.views ? p.views.map(([view, name, icon]) => ({ page: p.page, view, label: `${p.label}: ${name}`, icon })) : [p]))
      .filter((p) => { const n = neededFor(p.page, p.view); return !n.length || can(...n); });
    if (server && can('control')) {
      out.push({ label: status.fxserver.running ? `Stop ${server.name}` : `Start ${server.name}`, icon: status.fxserver.running ? Square : Play,
        run: async () => { await call(status.fxserver.running ? 'fx_stop' : 'fx_start'); refreshProfiles(); } });
    }
    screens.forEach((s) => out.push({ label: s.label, note: server?.name, icon: s.icon, run: () => go(s.page, s.view) }));
    settings.servers.forEach((other, i) => {
      if (i === settings.active) return;
      out.push({ label: `Switch to ${other.name}`, icon: LayoutGrid, run: () => selectServer(i) });
      screens.forEach((s) => out.push({ label: `${other.name}: ${s.label}`, icon: s.icon, searchOnly: true, run: async () => { if (await selectServer(i)) go(s.page, s.view); } }));
    });
    EXTRA.filter((s) => !s.need || can(...s.need)).forEach((s) => out.push({ label: s.label, icon: s.icon, run: () => go(s.page) }));
    out.push({ label: 'All servers', icon: LayoutGrid, run: allServers });
    out.push({ label: 'Switch theme', icon: Sun, run: toggleTheme });
    return out;
  }, [settings, server, status, go, selectServer, call, refreshProfiles, allServers, toggleTheme, can]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = entries.filter((e) => (words.length ? words.every((w) => `${e.label} ${e.note ?? ''}`.toLowerCase().includes(w)) : !e.searchOnly));
  const chosen = Math.min(active, found.length - 1);
  const pick = (entry) => { close(); entry?.run(); };
  useEffect(() => { list.current.children[chosen]?.scrollIntoView({ block: 'nearest' }); }, [chosen]);

  return (
    <dialog ref={dialog} className="palette" aria-label="Search" onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => e.target === dialog.current && close()}>
      <div className="palette-input">
        <Search size={17} />
        <input autoFocus value={query} placeholder="Go to a screen or server" aria-label="Search" onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(found.length - 1, chosen + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, chosen - 1)); }
            if (e.key === 'Enter') { e.preventDefault(); pick(found[chosen]); }
          }} />
        <kbd>Esc</kbd>
      </div>
      <div className="palette-list" ref={list} role="listbox">
        {found.map((e, i) => (
          <button type="button" role="option" aria-selected={i === chosen} key={e.label} onPointerEnter={() => setActive(i)} onClick={() => pick(e)}>
            <e.icon size={16} strokeWidth={1.8} /><span className="grow">{e.label}</span>{e.note && <small>{e.note}</small>}
          </button>
        ))}
        {!found.length && <p className="dim">Nothing matches “{query}”.</p>}
      </div>
    </dialog>
  );
}
