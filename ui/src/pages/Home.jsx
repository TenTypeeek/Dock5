// The selected server's own page.
import { useEffect, useState } from 'react';
import { BookOpen, Check, CircleHelp, Copy, FolderOpen, Shuffle, ShieldCheck } from 'lucide-react';
import { invoke, listen } from '../api.js';
import { outcomes, useApp, useLoad } from '../context.js';
import { Bars } from '../charts.jsx';
import { size } from '../format.js';
import { Tween } from '../motion.js';
import { LogoPicker } from '../ServerLogo.jsx';
import LoadMeter, { DiskWarning } from '../LoadMeter.jsx';
import { Bone, SkeletonRows } from '../loading.jsx';
import { Button, Empty, Page } from '../ui.jsx';

/** What is left before players can join, until it is all done. */
function FirstSteps({ registered, configured }) {
  const { learn, register, can } = useApp();
  const steps = [
    ['Server created', true],
    ['Register your txAdmin account', registered],
    ['In txAdmin, enter your license key and pick a framework', configured],
  ];
  return (
    <section className="tile full">
      <span className="label">Finish setting up</span>
      <ol className="timeline">{steps.map(([text, done], i) => <li key={text}><b>{done ? <Check size={16} /> : i + 1}</b><div><span className={done ? 'dim' : ''}>{text}</span></div></li>)}</ol>
      <div className="row">
        {!registered && can('control') && <Button variant="solid" icon={ShieldCheck} onClick={register}>Register server</Button>}
        <Button icon={BookOpen} onClick={learn}>Explain it to me</Button>
      </div>
    </section>
  );
}

export default function Home() {
  const { server, profiles, profilesReady, status, perf, history, call, ask, toast, reload, go, register, refreshProfiles, helpPorts, can } = useApp();
  const [setup, setSetup] = useState(null);
  const [feed, setFeed] = useState([]);
  // Whether txAdmin has written the server's files; null until known.
  const [configured, setConfigured] = useState(null);
  const key = `fx:${server?.path}`;
  const profile = profiles.find((p) => p.path === server?.path);
  const running = !!status.fxserver.running;
  const { settings } = useApp();
  const found = useLoad(() => invoke('address'), [settings.public_address]);

  useEffect(() => {
    invoke('txadmin_setup').then(setSetup).catch(() => setSetup(null));
    if (can('files_view', 'config', 'sftp')) invoke('fm_list', { path: 'resources' }).then(() => setConfigured(true), () => setConfigured(false));
  }, [server?.path, status, can]);

  useEffect(() => {
    setFeed([]);
    invoke('logs', { service: key }).then((l) => setFeed(l.slice(-60))).catch(() => {});
    return listen('log', ({ service, line }) => service === key && setFeed((f) => [...f.slice(-59), line]));
  }, [key]);

  if (!server) {
    return <Page title="Home"><Empty icon={FolderOpen} text="No server yet."><Button variant="solid" onClick={() => go('create')}>Create a server</Button></Empty></Page>;
  }

  const waiting = !profilesReady || !perf;
  const value = (content) => (waiting ? <Bone w={90} h={34} r={12} /> : content);
  const mine = perf?.programs.find((p) => p.name === server.name);
  const address = `${found.data?.address ?? '…'}:${server.port}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(`connect ${address}`); outcomes.ok += 1; toast('Copied. Paste it into the F8 console.'); } catch { toast(`connect ${address}`); }
  };
  const unregistered = running && setup && !setup.registered;
  const rotate = async () => {
    const restart = running ? ' It restarts now, so players are disconnected.' : ' They are used when you next start it.';
    if (!(await ask(`Give ${server.name} new random game and txAdmin ports?${restart} The connect address changes, and any firewall rule or SSH tunnel for the old ports has to be updated.`, { confirm: 'New ports' }))) return;
    const ports = await call('rotate_ports');
    if (ports) {
      await reload();
      toast(`${running ? 'Restarted on new ports' : 'New ports'}: game ${ports[0]}, txAdmin ${ports[1]}`);
      // The new ports are closed until the firewall and tunnel are told about them.
      helpPorts();
    }
    refreshProfiles();
  };

  const players = profile?.players ?? [];

  return (
    <div className="page">
      <div className="page-title">
        <div className="who">
          <LogoPicker profile={profile ?? server} size={56} />
          <div>
            <h1>{server.name}</h1>
            <p className="dim">{profile?.hostname ?? `Game port ${server.port} · txAdmin port ${server.txa_port}`}</p>
          </div>
        </div>
        {unregistered && can('control') && <Button variant="solid" icon={ShieldCheck} onClick={register}>Register server</Button>}
      </div>

      <div className="bento">
        <DiskWarning perf={perf} />
        {configured === false && <FirstSteps registered={!!setup?.registered} configured={false} />}
        <section className="tile feature">
          <span className="tag">Players online</span>
          <strong>{value(profile?.online ? <Tween value={players.length} /> : '–')}{profile?.online && <small>of {profile.max}</small>}</strong>
          <div className="players">
            {!profilesReady && <SkeletonRows rows={3} />}
            {players.map((p) => <div key={p.id} className="list-row"><b className="avatar">{p.id}</b><span className="grow">{p.name}</span><span className="dim">{p.ping} ms</span></div>)}
            {profilesReady && !players.length && <p className="dim">{profile?.online ? 'Nobody is on right now.' : running ? 'Waiting for the game server to answer.' : 'Start the server to see who joins.'}</p>}
          </div>
        </section>

        <section className="tile wide">
          <span className="label">Server CPU right now</span>
          <strong>
            {value(mine ? <Tween value={mine.core} format={(v) => `${v.toFixed(0)}%`} /> : '–')}
            {!waiting && mine && <small>/ {perf.cores.length * 100}%</small>}
          </strong>
          {mine && perf ? <div className="meter" role="meter" aria-label="Server CPU" aria-valuemin={0} aria-valuemax={perf.cores.length * 100} aria-valuenow={Math.round(mine.core)}><i style={{ width: `${Math.min(100, mine.cpu)}%` }} /></div>
            : <span className="dim small">Shows while the server is running.</span>}
        </section>
        <section className="tile center"><strong>{value(profile?.online ? <Tween value={profile.resources} /> : '–')}</strong><span className="label">Resources</span></section>
        <section className="tile center"><strong>{value(mine ? <Tween value={mine.memory} format={size} /> : '–')}</strong><span className="label">Server RAM</span></section>

        <section className="tile half">
          <span className="label">Connect</span>
          <code>connect {address}</code>
          <div className="row">
            <Button variant="solid" icon={Copy} doneLabel="Copied" onClick={copy}>Copy</Button>
            {can('server_settings') && <Button icon={Shuffle} busyLabel="Moving" onClick={rotate}>New ports</Button>}
            <Button variant="ghost" icon={CircleHelp} onClick={() => helpPorts()}>Not loading?</Button>
          </div>
        </section>
        <section className="tile half">
          <span className="label">How hard your server is working</span>
          <LoadMeter history={history} perf={perf} />
        </section>
        <section className="tile full">
          <span className="label">Machine load</span>
          <Bars data={history.cpu} label="CPU" format={(v) => `${v.toFixed(0)}%`} />
        </section>

        <section className="tile full">
          <div className="row"><span className="label grow">Server feed</span><Button variant="ghost" onClick={() => go('console')}>Open console</Button></div>
          <div className="feed">{feed.length ? feed.map((l, i) => <div key={i}>{l}</div>) : <p className="dim">Output shows up here once the server starts.</p>}</div>
        </section>
      </div>
    </div>
  );
}
