// The first-run guide and the "register your server" popup.
import { useEffect, useState } from 'react';
import { Anchor, Database, Layers, Loader2, PenLine, Server, ShieldCheck } from 'lucide-react';
import { invoke, web } from './api.js';
import { useApp } from './context.js';
import { Button } from './ui.jsx';
import { tunnelled, txAdminLink } from './PortHelp.jsx';

export function useTxAdmin() {
  const { call, helpPorts, me } = useApp();
  return (state) => {
    if (!web) return call('open_txadmin');
    // Through a tunnel a port that was never forwarded just shows an empty page, so say so first, once per port.
    if (tunnelled && !localStorage.getItem(`dock5Tunnel:${state.port}`)) helpPorts(state);
    else window.open(txAdminLink(state, me?.txadminOffset), '_blank', 'noopener');
    return undefined;
  };
}

export default function Guide({ step, setStep }) {
  const close = () => { localStorage.setItem('dock5Welcomed', '1'); setStep(null); };
  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <div className="sheet">
        <div className="steps">{['welcome', 'name', 'register'].map((s, i) => (
          <i key={s} className={i <= ['welcome', 'name', 'register'].indexOf(step) ? 'done' : ''} />
        ))}</div>
        {step === 'welcome' && <Welcome next={() => setStep('name')} skip={close} />}
        {step === 'name' && <Name back={() => setStep('welcome')} next={() => { localStorage.setItem('dock5Welcomed', '1'); setStep('register'); }} />}
        {step === 'register' && <Register close={close} />}
      </div>
    </div>
  );
}

function Welcome({ next, skip }) {
  const { learn } = useApp();
  const features = [
    [Server, 'One name is enough', 'Dock5 creates the folder and database and starts txAdmin.'],
    [Database, 'Database included', 'Browse, edit, import and back up without other tools.'],
    [Layers, 'As many servers as you like', 'Each gets its own ports and can run alongside the others.'],
  ];
  return <>
    <div className="badge"><Anchor /></div>
    <h2>Welcome to Dock5</h2>
    <p className="dim">Your FiveM servers, database and files in one place. Let’s set up your first server.</p>
    <ul className="features">
      {features.map(([Icon, title, text]) => <li key={title}><Icon size={19} /><div><b>{title}</b><span className="dim">{text}</span></div></li>)}
    </ul>
    <Button variant="solid wide" onClick={next}>Create my first server</Button>
    <Button variant="ghost wide" onClick={() => { skip(); learn(); }}>New to FiveM? Read this first</Button>
    <Button variant="ghost wide" onClick={skip}>Skip for now</Button>
  </>;
}

function Name({ back, next }) {
  const { createServer } = useApp();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    if (await createServer(name)) next();
    else setBusy(false);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="badge"><PenLine /></div>
      <h2>Name your server</h2>
      <p className="dim">The folder and database get a tidy version of it. The first time, FXServer is downloaded too.</p>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="My Roleplay" maxLength={48} required autoFocus disabled={busy} />
      <button type="submit" className="btn solid wide" disabled={busy}>
        {busy && <Loader2 size={16} className="spin" />}{busy ? 'Setting up…' : 'Create server'}
      </button>
      <button type="button" className="btn ghost wide" onClick={back} disabled={busy}>Back</button>
    </form>
  );
}

function Register({ close }) {
  const { go } = useApp();
  const open = useTxAdmin();
  const [state, setState] = useState(undefined);
  useEffect(() => {
    let timer;
    let live = true;
    const poll = async () => {
      const next = await invoke('txadmin_setup').catch(() => undefined);
      if (!live) return;
      setState(next);
      if (!next?.registered) timer = setTimeout(poll, 2000);
    };
    poll();
    return () => { live = false; clearTimeout(timer); };
  }, []);
  const leave = () => { close(); go('home'); };

  return <>
    <div className="badge"><ShieldCheck /></div>
    <h2>Register your server</h2>
    {state?.registered ? <>
      <p>Your txAdmin account is ready. In txAdmin, enter your license key and pick a framework to finish.</p>
      <Button variant="solid wide" onClick={() => open(state)}>Open txAdmin</Button>
      <Button variant="ghost wide" onClick={leave}>Go to Dock5</Button>
    </> : state?.pin ? <>
      <p className="dim">Register opens txAdmin with this PIN already filled in.</p>
      <div className="pin">{[...state.pin].map((d, i) => <b key={i}>{d}</b>)}</div>
      <Button variant="solid wide" onClick={() => open(state)}>Register server</Button>
      {web && <p className="dim small">Connected through SSH? The tunnel also needs -L {state.port}:127.0.0.1:{state.port}</p>}
      <Button variant="ghost wide" onClick={leave}>Do this later</Button>
    </> : <>
      <p className="waiting"><Loader2 size={17} className="spin" />{state && !state.running ? 'txAdmin is not running. Start the server from the dashboard.' : 'Waiting for txAdmin to start…'}</p>
      <Button variant="ghost wide" onClick={leave}>Do this later</Button>
    </>}
  </>;
}
