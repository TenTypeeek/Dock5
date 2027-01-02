import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, ShieldAlert } from 'lucide-react';
import { invoke, listen, onSignIn, openDialog, setSelected, web } from './api.js';
import { AppContext, outcomes } from './context.js';
import { ProgressCard, TopBar, track } from './loading.jsx';
import Guide from './Guide.jsx';
import Mark from './Mark.jsx';
import SignIn from './SignIn.jsx';
import { auth } from './auth.js';
import { mayLeave, setAsker, unsaved } from './unsaved.js';
import { parse, pathFor } from './router.js';
import Account from './pages/Account.jsx';
import Config from './pages/Config.jsx';
import Updates from './pages/Updates.jsx';
import Preferences from './pages/Preferences.jsx';
import { Header, Palette, Sidebar, firstView, neededFor } from './Shell.jsx';
import Tooltips from './Tooltip.jsx';
import PortHelp from './PortHelp.jsx';
import Select from './Select.jsx';
import { Combo, PathBrowser } from './pickers.jsx';
import Ai from './pages/Ai.jsx';
import Boot from './pages/Boot.jsx';
import Console from './pages/Console.jsx';
import Home from './pages/Home.jsx';
import Database from './pages/Database.jsx';
import Files from './pages/Files.jsx';
import NewServer from './pages/NewServer.jsx';
import Settings from './pages/Settings.jsx';
import ServerSettings from './pages/ServerSettings.jsx';
import Learn from './pages/Learn.jsx';
import Store from './pages/Store.jsx';
import Push from './pages/Push.jsx';
import Library from './pages/Library.jsx';
import Timeline from './Activity.jsx';

const PAGES = { home: Home, database: Database, files: Files, console: Console, ai: Ai, create: NewServer, settings: Settings, server: ServerSettings, history: Timeline, account: Account, config: Config, updates: Updates, preferences: Preferences, store: Store, learn: Learn, push: Push, library: Library };
const SAMPLES = 90;
const REFRESH = 5000;
// Pages about Dock5 itself, which stay as they are when another server is selected.
const GLOBAL = ['create', 'settings', 'updates', 'preferences', 'account', 'learn'];

export default function App() {
  const [ready, setReady] = useState(false);
  const [signIn, setSignIn] = useState(null);
  // Who is signed in to the web panel; the desktop app has no accounts.
  const [me, setMe] = useState(null);
  const [routed, setRouted] = useState(false);
  const [route, setRoute] = useState({ page: 'home', view: '' });
  const shown = useRef(route);
  shown.current = route;
  const go = useCallback((page, view) => {
    const next = { page, view: view ?? firstView(page) };
    const same = next.page === shown.current.page && next.view === shown.current.view;
    if (same || !unsaved()) return setRoute(next);
    return mayLeave().then((ok) => { if (ok) setRoute(next); });
  }, []);
  const [collapsed, setCollapsed] = useState(localStorage.getItem('dock5Sidebar') === 'small');
  const [searching, setSearching] = useState(false);
  const [booting, setBooting] = useState(true);
  // null until the first answer, so screens can show placeholders.
  const [loaded, setProfiles] = useState(null);
  const profiles = useMemo(() => loaded ?? [], [loaded]);
  const profilesReady = loaded !== null;
  // Bumped after an action, so its result shows without waiting for the next round.
  const [poke, setPoke] = useState(0);
  const attacked = useRef(false);
  const [settings, setSettings] = useState(null);
  const latest = useRef(settings);
  latest.current = settings;
  const [status, setStatus] = useState({ database: {}, fxserver: {}, servers: [] });
  const [perf, setPerf] = useState(null);
  const [history, setHistory] = useState({ cpu: [], memory: [], core: [], received: [], players: [] });
  const [linux, setLinux] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [progress, setProgress] = useState('');
  const [question, setQuestion] = useState(null);
  const [browsing, setBrowsing] = useState(null);
  const [portHelp, setPortHelp] = useState(null);
  const [guide, setGuide] = useState(null);
  const [theme, setTheme] = useState(localStorage.getItem('dock5Theme') ?? 'dark');
  const [font, setFont] = useState(localStorage.getItem('dock5Font') ?? 'allo');
  // The desktop app has no account, so the name and picture are kept here.
  const [local, setLocal] = useState(() => JSON.parse(localStorage.getItem('dock5Profile') ?? '{}'));
  const [notes, setNotes] = useState([]);
  const offered = useRef(new Set());

  /** Keeps something in the header's list until it is cleared. A repeat moves back to the top. */
  const note = useCallback((text) => setNotes((n) => [{ text, at: Date.now() / 1000 }, ...n.filter((x) => x.text !== text)].slice(0, 20)), []);

  const toast = useCallback((message, error = false) => {
    const id = Math.random();
    // A message on screen goes away by itself, so an error is also listed.
    if (error) note(String(message));
    setToasts((t) => [...t, { id, message: String(message), error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 12000 : 5000);
  }, [note]);

  /** Runs a backend command and shows any failure. Resolves to undefined on error. */
  const call = useCallback(async (command, args) => {
    try {
      const result = (await track(invoke(command, args))) ?? true;
      outcomes.ok += 1;
      return result;
    } catch (e) {
      outcomes.failed += 1;
      toast(e, true);
      return undefined;
    } finally {
      if (/^(fx_|db_start|db_stop|create_server|delete_server|add_server|rotate_ports|server_save|update_|set_dev|clear_cache|fx_terminate)/.test(command)) setPoke((n) => n + 1);
    }
  }, [toast]);

  /** Modal question. Resolves to null when cancelled, otherwise the input's value (or true). */
  const ask = useCallback((message, options = {}) => new Promise((resolve) => setQuestion({ message, ...options, resolve })), []);
  setAsker(ask);

  // On the web panel each tab keeps its own server, so people do not switch it for each other.
  const chosen = useRef(web ? sessionStorage.getItem('dock5Server') : null);
  const choose = useCallback((path) => {
    chosen.current = path;
    setSelected(path);
    if (path) sessionStorage.setItem('dock5Server', path);
  }, []);
  /** Settings as this tab sees them: its own server selected, or another if that one is gone. */
  const own = useCallback((next) => {
    if (!web) return next;
    const found = next.servers.findIndex((s) => s.path === chosen.current);
    const active = found >= 0 ? found : next.active;
    choose(next.servers[active]?.path ?? '');
    return { ...next, active };
  }, [choose]);

  const reload = useCallback(async () => {
    const next = own(await invoke('get_settings'));
    setSettings(next);
    return next;
  }, [own]);

  const save = useCallback(async (changes) => {
    const current = await invoke('get_settings');
    if (!(await call('save_settings', { settings: { ...current, ...changes } }))) return false;
    await reload();
    return true;
  }, [call, reload]);

  const refreshProfiles = useCallback(() => invoke('overview').then(setProfiles).catch(() => setProfiles((p) => p ?? [])), []);
  useEffect(() => {
    if (ready) refreshProfiles();
  }, [ready, settings?.servers.length, status.servers.join(), refreshProfiles]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('dock5Theme', theme);
  }, [theme]);

  const reloadMe = useCallback(() => (web ? auth('state').then(setMe).catch(() => {}) : undefined), []);

  useEffect(() => {
    onSignIn((done) => setSignIn(() => done));
    const stop = listen('progress', (m) => setProgress(m === 'Done' ? '' : m));
    (async () => {
      setLinux((await invoke('platform')) === 'linux');
      const s = await reload();
      await reloadMe();
      setReady(true);
      if (!s.servers.length && !localStorage.getItem('dock5Welcomed')) setGuide('welcome');
    })().catch((e) => toast(e, true));
    return stop;
  }, [reload, toast, reloadMe]);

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
        if (web) {
          // Others may have added or removed servers since.
          const fresh = own(await invoke('get_settings'));
          if (live) setSettings((old) => (JSON.stringify(old) === JSON.stringify(fresh) ? old : fresh));
        }
        setHistory((h) => {
          const add = (list, v) => [...list, v].slice(-SAMPLES);
          return {
            ...h,
            cpu: add(h.cpu, p.cpu),
            memory: add(h.memory, p.memory_total ? (p.memory_used / p.memory_total) * 100 : 0),
            core: add(h.core, p.cores.length ? Math.max(...p.cores) : 0),
            received: add(h.received, p.received),
          };
        });
        // The owner may have changed what this person can do.
        if (web && round % 3 === 0) reloadMe();
        const next = await invoke('overview');
        if (!live) return;
        setProfiles(next);
        setHistory((h) => ({ ...h, players: [...h.players, next.reduce((n, x) => n + x.players.length, 0)].slice(-SAMPLES) }));
        // Servers whose folders were deleted elsewhere take their databases with them.
        if (round++ % 8 === 0) {
          const done = await invoke('clean_up');
          if (done.length) {
            done.forEach((n) => { toast(n); note(n); });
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
  }, [ready, reload, toast, note, poke, own, reloadMe]);

  const server = settings?.servers[settings.active];

  // Announce an attack once, and again only after it has stopped and returned.
  useEffect(() => {
    if (perf?.attack && !attacked.current) {
      toast(`Possible DDoS attack at ${new Date().toLocaleTimeString()}: ${perf.attack.reason}.`, true);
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

  /** Resolves to false when the server was not switched. */
  const selectServer = useCallback(async (index) => {
    if (index !== latest.current.active && !(await mayLeave())) return false;
    if (!web) return save({ active: index });
    const path = latest.current?.servers[index]?.path;
    if (!path) return false;
    choose(path);
    setSettings((s) => ({ ...s, active: index }));
    // Status is about the selected server, so ask again at once.
    setPoke((n) => n + 1);
    return true;
  }, [save, choose]);

  const createServer = useCallback(async (name, dev = false) => {
    const ok = await call('create_server', { name, dev });
    let s = await reload();
    if (ok) {
      // The new server is the one to look at, in this tab too.
      const index = s.servers.findIndex((x) => x.name === name.trim());
      if (web && index >= 0) {
        choose(s.servers[index].path);
        s = await reload();
      }
      offered.current.add(s.servers[s.active].path);
    }
    return !!ok;
  }, [call, reload, choose]);

  // The desktop app has the system's own dialog; the web panel browses the server.
  const pick = useCallback((options) => (web
    ? new Promise((resolve) => setBrowsing({ directory: !!options.directory, extensions: options.filters?.[0]?.extensions, resolve }))
    : openDialog(options)), []);

  useEffect(() => { localStorage.setItem('dock5Sidebar', collapsed ? 'small' : 'wide'); }, [collapsed]);
  useEffect(() => {
    const keys = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === 'k') { e.preventDefault(); setSearching((v) => !v); }
      // Ctrl+B is left alone while typing.
      if (e.key === 'b' && !/INPUT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); setCollapsed((v) => !v); }
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, []);
  const toggleTheme = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), []);
  const allServers = useCallback(async () => { if (await mayLeave()) setBooting(true); }, []);

  // Web panel: the address follows the screen, and the screen follows the address.
  const wanted = useRef(null);
  const follow = useCallback(async () => {
    const found = parse(location.pathname, latest.current.servers);
    // The browser's Back button: stay put, and put the address back, unless they agree.
    if (unsaved() && !(await mayLeave())) {
      window.history.pushState(null, '', pathFor(shown.current, latest.current.servers, latest.current.active));
      return;
    }
    setBooting(!found);
    if (!found) return;
    setRoute(found.route);
    if (found.index !== undefined && found.index !== latest.current.active) {
      wanted.current = found.index;
      selectServer(found.index);
    }
  }, [selectServer]);
  useEffect(() => {
    if (!web || !ready || !settings || routed) return;
    if (location.pathname !== '/') follow();
    setRouted(true);
  }, [ready, settings, routed, follow]);
  useEffect(() => {
    if (!routed) return undefined;
    addEventListener('popstate', follow);
    return () => removeEventListener('popstate', follow);
  }, [routed, follow]);
  useEffect(() => {
    if (!routed) return;
    // Wait for a server switch asked for by the address to take effect.
    if (wanted.current !== null) {
      if (settings.active !== wanted.current) return;
      wanted.current = null;
    }
    const path = booting ? '/' : pathFor(route, settings.servers, settings.active);
    // `history` here is the chart data, so the browser's is named in full.
    if (path !== location.pathname) window.history.pushState(null, '', path);
  }, [routed, route, booting, settings]);

  useEffect(() => {
    document.documentElement.dataset.font = font;
    localStorage.setItem('dock5Font', font);
  }, [font]);
  const profile = useMemo(() => (web ? me?.user ?? { name: 'You' } : { name: 'You', ...local }), [me, local]);
  const saveProfile = useCallback(async (change) => {
    if (web) {
      if ('picture' in change) await auth('picture', change);
      if ('display' in change) await auth('display', change);
      await reloadMe();
    } else {
      setLocal((old) => {
        const next = { ...old, ...change };
        localStorage.setItem('dock5Profile', JSON.stringify(next));
        return next;
      });
    }
  }, [reloadMe]);

  // The desktop app is its one user's; on the web panel the owner may do everything.
  const owner = !web || !!me?.user?.owner;
  const can = useCallback((...wanted) => owner || wanted.some((w) => (w === 'owner' ? false : me?.user?.permissions?.includes(w))), [owner, me]);

  const context = useMemo(() => ({
    settings, server, status, perf, history, linux, call, ask, toast, reload, save, pick, createServer, selectServer,
    go, route, me, owner, can, reloadMe, profile, saveProfile, font, setFont, theme, setTheme,
    profiles,
    profilesReady,
    refreshProfiles,
    register: () => setGuide('register'),
    // Leaves the server list too, which the welcome guide is shown over.
    learn: () => { go('learn'); setBooting(false); },
    helpPorts: (txadmin) => setPortHelp({ txadmin }),
  }), [settings, server, status, perf, history, linux, call, ask, toast, reload, save, pick, createServer, selectServer, go, route, me, owner, can, reloadMe, profile, saveProfile, font, theme, profiles, profilesReady, refreshProfiles]);

  if (signIn) {
    return <SignIn done={() => { const done = signIn; setSignIn(null); done(); reloadMe(); }} />;
  }
  if (!ready) {
    return <div className="splash" aria-busy="true" aria-label="Starting Dock5"><Mark size="huge" /><i /></div>;
  }

  const needs = neededFor(route.page, route.view);
  const Current = needs.length && !can(...needs) ? NoAccess : PAGES[route.page];
  const overlays = <>
    {perf?.attack && (
      <div className="attack" role="alert">
        <ShieldAlert size={22} />
        <div><b>Possible DDoS attack</b><span>{perf.attack.reason}. Contact your hosting provider or turn on their DDoS protection.</span></div>
      </div>
    )}
    {guide && <Guide step={guide} setStep={(step) => { setGuide(step); if (!step) refreshProfiles(); }} />}
    {question && <Question {...question} close={(value) => { question.resolve(value); setQuestion(null); }} />}
    {browsing && <PathBrowser {...browsing} done={(path) => { browsing.resolve(path); setBrowsing(null); }} />}
    {portHelp && <PortHelp {...portHelp} close={() => setPortHelp(null)} />}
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
        <Boot enter={() => { go('home'); setBooting(false); }} create={() => { go('create'); setBooting(false); }} />
        {overlays}
      </AppContext.Provider>
    );
  }

  return (
    <AppContext.Provider value={context}>
      <div className={`app ${collapsed ? 'small-side' : ''}`}>
        <Sidebar collapsed={collapsed} search={() => setSearching(true)} allServers={allServers} />
        <div className="frame">
          <Header toggleSidebar={() => setCollapsed((v) => !v)} notes={notes} clearNotes={() => setNotes([])} />
          <main key={`${route.page}:${route.view}:${GLOBAL.includes(route.page) ? '' : server?.path}`}><Current /></main>
        </div>

        {searching && <Palette close={() => setSearching(false)} allServers={allServers} toggleTheme={toggleTheme} />}
        {overlays}
      </div>
    </AppContext.Provider>
  );
}

/** A question, answered by typing (with suggestions) or by choosing from a list. */
function NoAccess() {
  return <div className="page"><h1>Not available</h1><p className="dim">Your account does not have access to this page. Ask the owner if you need it.</p></div>;
}

function Question({ message, input, suggestions, choices, confirm = 'OK', close }) {
  const ref = useRef(null);
  const [value, setValue] = useState(input ?? choices?.[0]?.value);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); close(null); }}>
      <form onSubmit={(e) => { e.preventDefault(); close(input === undefined && !choices ? true : value); }}>
        <p>{message}</p>
        {choices ? <Select label={message} value={value} onChange={setValue} options={choices} />
          : input !== undefined && (suggestions
            ? <Combo autoFocus value={value} onChange={setValue} suggestions={suggestions} aria-label={message} />
            : <input value={value} onChange={(e) => setValue(e.target.value)} aria-label={message} autoFocus />)}
        <div className="row end">
          <button type="button" className="btn outline" onClick={() => close(null)}>Cancel</button>
          <button type="submit" className="btn solid">{confirm}</button>
        </div>
      </form>
    </dialog>
  );
}
