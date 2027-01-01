// The frame around every screen: sidebar, header and the search palette.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight, ChevronsUpDown, Database, ExternalLink, FolderTree, History, House, KeyRound, LayoutGrid, Moon, PanelLeft, Play, Plus,
  ArrowUpCircle, CircleUser, FileCog, RotateCw, Search, Settings, SlidersHorizontal, Sparkles, Square, SquareTerminal, Sun, Table2,
} from 'lucide-react';
import { Activity } from './Activity.jsx';
import { web } from './api.js';
import { Avatar } from './SignIn.jsx';
import { useApp } from './context.js';
import { useTxAdmin } from './Guide.jsx';
import Mark from './Mark.jsx';
import { Logo } from './ServerLogo.jsx';
import { Button } from './ui.jsx';

/** Every place in the app, so the sidebar, header and search agree on the names. */
export const PLACES = [
  { page: 'home', label: 'Home', icon: House },
  { page: 'console', label: 'Console', icon: SquareTerminal },
  { page: 'database', label: 'Database', icon: Database, views: [['browse', 'Browser', Table2], ['manage', 'All databases', Database]] },
  { page: 'files', label: 'Files', icon: FolderTree, views: [['files', 'File manager', FolderTree], ['access', 'SFTP users', KeyRound]] },
  { page: 'config', label: 'Config', icon: FileCog },
  { page: 'server', label: 'Server settings', icon: SlidersHorizontal },
  { page: 'ai', label: 'AI access', icon: Sparkles },
  { page: 'history', label: 'Timeline', icon: History },
];
const EXTRA = [{ page: 'create', label: 'New server', icon: Plus }, { page: 'updates', label: 'Updates', icon: ArrowUpCircle }, { page: 'settings', label: 'App settings', icon: Settings }, ...(web ? [{ page: 'account', label: 'Account', icon: CircleUser }] : [])];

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

export function Sidebar({ collapsed, search, allServers, theme, toggleTheme }) {
  const { route, go, me } = useApp();
  const [shut, setShut] = useState({});

  const item = ({ page, label, icon: Icon, views }) => {
    const here = route.page === page;
    const expanded = views && !collapsed && !shut[page];
    return (
      <div key={page}>
        <button type="button" className="nav-item" aria-current={here && !expanded ? 'page' : undefined} aria-expanded={views ? !!expanded : undefined}
          title={collapsed ? label : undefined} aria-label={label}
          onClick={() => {
            if (views && here && !collapsed) setShut((s) => ({ ...s, [page]: !s[page] }));
            else { setShut((s) => ({ ...s, [page]: false })); go(page); }
          }}>
          <Icon size={17} strokeWidth={1.8} /><span className="grow">{label}</span>
          {views && <ChevronRight size={15} className="turn" />}
        </button>
        {expanded && (
          <div className="nav-sub">
            {views.map(([view, name]) => (
              <button type="button" key={view} className="nav-item" aria-current={here && route.view === view ? 'page' : undefined} onClick={() => go(page, view)}>{name}</button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <ServerSwitcher collapsed={collapsed} allServers={allServers} />
      <nav>
        <button type="button" className="nav-item" title={collapsed ? 'Search' : undefined} aria-label="Search" onClick={search}>
          <Search size={17} strokeWidth={1.8} /><span className="grow">Search</span><kbd>Ctrl K</kbd>
        </button>
        {PLACES.slice(0, 2).map(item)}
        <p className="nav-heading">Manage</p>
        {PLACES.slice(2).map(item)}
      </nav>
      <div className="nav-foot">
        {EXTRA.filter((e) => e.page !== 'account').map(item)}
        <button type="button" className="nav-item" title={collapsed ? 'Theme' : undefined} aria-label="Switch theme" onClick={toggleTheme}>
          {theme === 'dark' ? <Sun size={17} strokeWidth={1.8} /> : <Moon size={17} strokeWidth={1.8} />}
          <span className="grow">{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
        </button>
        {web && (
          <button type="button" className="nav-item" aria-current={route.page === 'account' ? 'page' : undefined} aria-label="Account" title={collapsed ? 'Account' : undefined} onClick={() => go('account')}>
            <Avatar user={me?.user} size={20} /><span className="grow">{me?.user?.name ?? 'Account'}</span>
          </button>
        )}
      </div>
    </aside>
  );
}

/** Where you are, and the controls for the selected server, on every screen. */
export function Header({ toggleSidebar, notes, clearNotes }) {
  const { server, status, route, go, call, refreshProfiles } = useApp();
  const openTx = useTxAdmin();
  const place = [...PLACES, ...EXTRA].find((p) => p.page === route.page);
  const view = place?.views?.find(([v]) => v === route.view);
  const running = !!status.fxserver.running;
  const run = async (...commands) => {
    for (const command of commands) await call(command);
    refreshProfiles();
  };

  return (
    <header className="topbar">
      <button type="button" className="icon-btn" aria-label="Toggle sidebar" title="Toggle sidebar (Ctrl+B)" onClick={toggleSidebar}><PanelLeft size={17} /></button>
      <ol className="trail">
        {server && !['create', 'settings', 'account', 'updates'].includes(route.page) && <li><button type="button" onClick={() => go('home')}>{server.name}</button></li>}
        <li>{view ? <button type="button" onClick={() => go(route.page)}>{place.label}</button> : <b>{place?.label}</b>}</li>
        {view && <li><b>{view[1]}</b></li>}
      </ol>
      <span className="grow" />
      <Activity notes={notes} clear={clearNotes} />
      {server && (
        <div className="row controls">
          <span className="state"><i className={`live ${running ? 'on' : ''}`} />{running ? 'Running' : 'Stopped'}</span>
          {running ? <>
            <Button icon={RotateCw} busyLabel="Restarting" onClick={() => run('fx_stop', 'fx_start')}>Restart</Button>
            <Button icon={Square} busyLabel="Stopping" onClick={() => run('fx_stop')}>Stop</Button>
          </> : <Button variant="solid" icon={Play} busyLabel="Starting" onClick={() => run('fx_start')}>Start server</Button>}
          {server.txadmin && <Button icon={ExternalLink} disabled={!running} onClick={() => openTx({ port: server.txa_port, registered: true })}>txAdmin</Button>}
        </div>
      )}
    </header>
  );
}

/** Ctrl+K: every screen, for every server, one search away. */
export function Palette({ close, allServers, toggleTheme }) {
  const { settings, server, status, go, selectServer, call, refreshProfiles } = useApp();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const dialog = useRef(null);
  const list = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);

  const entries = useMemo(() => {
    const out = [];
    const screens = PLACES.flatMap((p) => (p.views ? p.views.map(([view, name, icon]) => ({ page: p.page, view, label: `${p.label}: ${name}`, icon })) : [p]));
    if (server) {
      out.push({ label: status.fxserver.running ? `Stop ${server.name}` : `Start ${server.name}`, icon: status.fxserver.running ? Square : Play,
        run: async () => { await call(status.fxserver.running ? 'fx_stop' : 'fx_start'); refreshProfiles(); } });
    }
    screens.forEach((s) => out.push({ label: s.label, note: server?.name, icon: s.icon, run: () => go(s.page, s.view) }));
    settings.servers.forEach((other, i) => {
      if (i === settings.active) return;
      out.push({ label: `Switch to ${other.name}`, icon: LayoutGrid, run: () => selectServer(i) });
      screens.forEach((s) => out.push({ label: `${other.name}: ${s.label}`, icon: s.icon, searchOnly: true, run: async () => { await selectServer(i); go(s.page, s.view); } }));
    });
    EXTRA.forEach((s) => out.push({ label: s.label, icon: s.icon, run: () => go(s.page) }));
    out.push({ label: 'All servers', icon: LayoutGrid, run: allServers });
    out.push({ label: 'Switch theme', icon: Sun, run: toggleTheme });
    return out;
  }, [settings, server, status, go, selectServer, call, refreshProfiles, allServers, toggleTheme]);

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
