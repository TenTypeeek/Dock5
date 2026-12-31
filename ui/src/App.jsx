import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CircleAlert, CircleCheck, LayoutGrid, Moon, Plus, Settings as Cog, ShieldAlert, Sun, Trash2 } from 'lucide-react';
import { invoke, listen, onSignIn, openDialog, web } from './api.js';
import { AppContext } from './context.js';
import { ProgressCard, TopBar, track } from './loading.jsx';
import { Button } from './ui.jsx';
import Guide from './Guide.jsx';
import Mark from './Mark.jsx';
import { Logo } from './ServerLogo.jsx';
import Select from './Select.jsx';
import Tooltips from './Tooltip.jsx';
import Ai from './pages/Ai.jsx';
import Boot from './pages/Boot.jsx';
import Console from './pages/Console.jsx';
import Home from './pages/Home.jsx';
import Database from './pages/Database.jsx';
import Files from './pages/Files.jsx';
import NewServer from './pages/NewServer.jsx';
import Settings from './pages/Settings.jsx';
import ServerSettings from './pages/ServerSettings.jsx';

const PAGES = { home: Home, database: Database, files: Files, console: Console, ai: Ai, create: NewServer, settings: Settings, server: ServerSettings };
const NAV = [['home', 'Home'], ['database', 'Database'], ['files', 'Files'], ['console', 'Console'], ['ai', 'AI']];
const SAMPLES = 90;
const REFRESH = 5000;

export default function App() {
  const [ready, setReady] = useState(false);
  const [signIn, setSignIn] = useState(null);
  const [page, setPage] = useState('home');
  const [booting, setBooting] = useState(true);
  // null until the first answer, so screens can show placeholders.
  const [loaded, setProfiles] = useState(null);
  const profiles = useMemo(() => loaded ?? [], [loaded]);
  const profilesReady = loaded !== null;
  // Bumped after an action, so its result shows without waiting for the next round.
  const [poke, setPoke] = useState(0);
  const attacked = useRef(false);
  const [settings, setSettings] = useState(null);
  const [status, setStatus] = useState({ database: {}, fxserver: {}, servers: [] });
  const [perf, setPerf] = useState(null);
  const [history, setHistory] = useState({ cpu: [], memory: [], received: [], players: [] });
  const [linux, setLinux] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [progress, setProgress] = useState('');
  const [question, setQuestion] = useState(null);
  const [guide, setGuide] = useState(null);
  const [theme, setTheme] = useState(localStorage.getItem('dock5Theme') ?? 'dark');
  const [notes, setNotes] = useState([]);
  const [showNotes, setShowNotes] = useState(false);
  const offered = useRef(new Set());

  const toast = useCallback((message, error = false) => {
    const id = Math.random();
    setToasts((t) => [...t, { id, message: String(message), error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 12000 : 5000);
  }, []);

  /** Runs a backend command and shows any failure. Resolves to undefined on error. */
  const call = useCallback(async (command, args) => {
    try {
      return (await track(invoke(command, args))) ?? true;
    } catch (e) {
      toast(e, true);
      return undefined;
    } finally {
      if (/^(fx_|db_start|db_stop|create_server|delete_server|add_server|rotate_ports|server_save)/.test(command)) setPoke((n) => n + 1);
    }
  }, [toast]);

  /** Modal question. Resolves to null when cancelled, otherwise the input's value (or true). */
  const ask = useCallback((message, options = {}) => new Promise((resolve) => setQuestion({ message, ...options, resolve })), []);

  const reload = useCallback(async () => {
    const next = await invoke('get_settings');
    setSettings(next);
    return next;
  }, []);

  const save = useCallback(async (changes) => {
    const current = await invoke('get_settings');
    if (await call('save_settings', { settings: { ...current, ...changes } })) await reload();
  }, [call, reload]);

  const refreshProfiles = useCallback(() => invoke('overview').then(setProfiles).catch(() => setProfiles((p) => p ?? [])), []);
  useEffect(() => {
    if (ready) refreshProfiles();
  }, [ready, settings?.servers.length, status.servers.join(), refreshProfiles]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('dock5Theme', theme);
  }, [theme]);

  useEffect(() => {
    onSignIn((done) => setSignIn(() => done));
    const stop = listen('progress', (m) => setProgress(m === 'Done' ? '' : m));
    (async () => {
      setLinux((await invoke('platform')) === 'linux');
      const s = await reload();
      setReady(true);
      if (!s.servers.length && !localStorage.getItem('dock5Welcomed')) setGuide('welcome');
    })().catch((e) => toast(e, true));
    return stop;
  }, [reload, toast]);

  // Status and machine figures, every two seconds.
  useEffect(() => {
    if (!ready) return;
    let timer;
    let live = true;
    let round = 0;
    const tick = async () => {
      try {
        const [s, p] = await Promise.all([invoke('status'), invoke('performance')]);
        if (!live) return;
        setStatus(s);
        setPerf(p);
        setHistory((h) => {
          const add = (list, v) => [...list, v].slice(-SAMPLES);
          return {
            ...h,
            cpu: add(h.cpu, p.cpu),
            memory: add(h.memory, p.memory_total ? (p.memory_used / p.memory_total) * 100 : 0),
            received: add(h.received, p.received),
          };
        });
        const next = await invoke('overview');
        if (!live) return;
        setProfiles(next);
        setHistory((h) => ({ ...h, players: [...h.players, next.reduce((n, x) => n + x.players.length, 0)].slice(-SAMPLES) }));
        // Servers whose folders were deleted elsewhere take their databases with them.
        if (round++ % 8 === 0) {
          const done = await invoke('clean_up');
          if (done.length) {
            done.forEach((n) => toast(n));
            setNotes((n) => [...done, ...n]);
            await reload();
          }
        }
      } catch {
        // Unreachable for a moment; the next round tries again.
      }
      if (live) timer = setTimeout(tick, REFRESH);
    };
    tick();
    return () => { live = false; clearTimeout(timer); };
  }, [ready, reload, toast, poke]);

  const server = settings?.servers[settings.active];

  // Announce an attack once, and again only after it has stopped and returned.
  useEffect(() => {
    if (perf?.attack && !attacked.current) {
      const note = `Possible DDoS attack at ${new Date().toLocaleTimeString()}: ${perf.attack.reason}.`;
      toast(note, true);
      setNotes((n) => [note, ...n]);
    }
    attacked.current = !!perf?.attack;
  }, [perf, toast]);

  // Offer registration once when an unregistered txAdmin server starts.
  useEffect(() => {
    if (!server?.txadmin || !status.fxserver.running || guide || question || offered.current.has(server.path)) return;
    invoke('txadmin_setup').then((state) => {
      if (state?.pin && !offered.current.has(server.path)) {
        offered.current.add(server.path);
        setGuide('register');
      }
    }).catch(() => {});
  }, [server, status, guide, question]);

  const selectServer = useCallback((index) => save({ active: index }), [save]);

  const createServer = useCallback(async (name) => {
    const ok = await call('create_server', { name });
    const s = await reload();
    if (ok) offered.current.add(s.servers[s.active].path);
    return !!ok;
  }, [call, reload]);

  const pick = useCallback((options) => (web
    ? ask(`Path on the server to the ${options.directory ? 'folder' : 'file'}`, { input: '' })
    : openDialog(options)), [ask]);

  const context = useMemo(() => ({
    settings, server, status, perf, history, linux, call, ask, toast, reload, save, pick, createServer, selectServer,
    go: setPage,
    profiles,
    profilesReady,
    refreshProfiles,
    register: () => setGuide('register'),
  }), [settings, server, status, perf, history, linux, call, ask, toast, reload, save, pick, createServer, selectServer, profiles, profilesReady, refreshProfiles]);

  if (signIn) {
    return (
      <div className="overlay">
        <form className="sheet" onSubmit={(e) => { e.preventDefault(); const done = signIn; setSignIn(null); done(e.target.token.value); }}>
          <Mark size="big" />
          <h2>Sign in to Dock5</h2>
          <input name="token" type="password" placeholder="Access token" required autoFocus />
          <button type="submit" className="btn solid wide">Sign in</button>
        </form>
      </div>
    );
  }
  if (!ready) {
    return <div className="splash" aria-busy="true" aria-label="Starting Dock5"><Mark size="huge" /><i /></div>;
  }

  const Current = PAGES[page];
  const overlays = <>
    {perf?.attack && (
      <div className="attack" role="alert">
        <ShieldAlert size={22} />
        <div><b>Possible DDoS attack</b><span>{perf.attack.reason}. Contact your hosting provider or turn on their DDoS protection.</span></div>
      </div>
    )}
    {guide && <Guide step={guide} setStep={(step) => { setGuide(step); if (!step) refreshProfiles(); }} />}
    {question && <Question {...question} close={(value) => { question.resolve(value); setQuestion(null); }} />}
    <TopBar />
    <Tooltips />
    {progress && <ProgressCard message={progress} />}
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.error ? 'error' : ''}`} onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>
          {t.error ? <CircleAlert size={17} /> : <CircleCheck size={17} />}<span>{t.message}</span>
        </div>
      ))}
    </div>
  </>;

  if (booting) {
    return (
      <AppContext.Provider value={context}>
        <Boot enter={() => { setPage('home'); setBooting(false); }} create={() => { setPage('create'); setBooting(false); }} />
        {overlays}
      </AppContext.Provider>
    );
  }

  return (
    <AppContext.Provider value={context}>
      <div className="app">
        <header className="top">
          <button type="button" className="brand" title="All servers" onClick={() => setBooting(true)}>
            <Mark />
            <span><b>Dock5</b><small>All servers</small></span>
          </button>
          <nav className="pill-nav">
            {NAV.map(([id, label]) => (
              <button type="button" key={id} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>
                {label}
              </button>
            ))}
          </nav>
          <Select
            className="server-switch"
            label="Active server"
            value={settings.active}
            disabled={!server}
            onChange={selectServer}
            options={settings.servers.length ? settings.servers.map((s, i) => ({ value: i, label: s.name })) : [{ value: 0, label: 'No server' }]}
          >
            <Logo profile={profiles.find((p) => p.path === server?.path) ?? server} size={34} />
          </Select>
        </header>

        <aside className="dock">
          <button type="button" title="All servers" aria-label="All servers" onClick={() => setBooting(true)}><LayoutGrid size={19} /></button>
          <button type="button" title="New server" aria-label="New server" aria-current={page === 'create'} onClick={() => setPage('create')}><Plus size={19} /></button>
          <button type="button" title="Settings" aria-label="Settings" aria-current={page === 'settings'} onClick={() => setPage('settings')}><Cog size={19} /></button>
          <hr />
          <button type="button" title="Notifications" aria-label="Notifications" onClick={() => setShowNotes((v) => !v)}>
            <Bell size={19} />{notes.length > 0 && <i className="dot" />}
          </button>
          <button type="button" title="Theme" aria-label="Switch theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
          </button>
        </aside>

        {showNotes && (
          <div className="popover">
            <div className="row"><b className="grow">Notifications</b>{notes.length > 0 && <Button variant="ghost" icon={Trash2} onClick={() => setNotes([])}>Clear</Button>}</div>
            {notes.length ? notes.map((n, i) => <p key={i}>{n}</p>) : <p className="dim">Nothing to report.</p>}
          </div>
        )}

        <main key={page}><Current /></main>

        {overlays}
      </div>
    </AppContext.Provider>
  );
}

function Question({ message, input, confirm = 'OK', close }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); close(null); }}>
      <form onSubmit={(e) => { e.preventDefault(); close(input === undefined ? true : e.target.value.value); }}>
        <p>{message}</p>
        {input !== undefined && <input name="value" defaultValue={input} autoFocus />}
        <div className="row end">
          <button type="button" className="btn outline" onClick={() => close(null)}>Cancel</button>
          <button type="submit" className="btn solid">{confirm}</button>
        </div>
      </form>
    </dialog>
  );
}
