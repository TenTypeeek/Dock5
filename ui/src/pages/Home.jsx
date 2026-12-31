// The selected server's own page.
import { useEffect, useState } from 'react';
import { Copy, ExternalLink, FolderOpen, Database as DatabaseIcon, Play, Shuffle, ShieldCheck, SlidersHorizontal, Square } from 'lucide-react';
import { invoke, listen } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { Bars, MiniBars } from '../charts.jsx';
import { size } from '../format.js';
import { useTxAdmin } from '../Guide.jsx';
import { Tween } from '../motion.js';
import { LogoPicker } from '../ServerLogo.jsx';
import { Bone, SkeletonRows } from '../loading.jsx';
import { Button, Card, Chip, Empty, Page } from '../ui.jsx';

export default function Home() {
  const { server, profiles, profilesReady, status, perf, history, call, ask, toast, reload, go, register, refreshProfiles } = useApp();
  const openTx = useTxAdmin();
  const [setup, setSetup] = useState(null);
  const [feed, setFeed] = useState([]);
  const key = `fx:${server?.path}`;
  const profile = profiles.find((p) => p.path === server?.path);
  const running = !!status.fxserver.running;
  const { settings } = useApp();
  const found = useLoad(() => invoke('address'), [settings.public_address]);

  useEffect(() => {
    invoke('txadmin_setup').then(setSetup).catch(() => setSetup(null));
  }, [server?.path, status]);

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
    try { await navigator.clipboard.writeText(`connect ${address}`); toast('Copied. Paste it into the F8 console.'); } catch { toast(`connect ${address}`); }
  };
  const unregistered = running && setup && !setup.registered;
  const rotate = async () => {
    const restart = running ? ' It restarts now, so players are disconnected.' : ' They are used when you next start it.';
    if (!(await ask(`Give ${server.name} new random game and txAdmin ports?${restart} The connect address changes, and any firewall rule or SSH tunnel for the old ports has to be updated.`, { confirm: 'New ports' }))) return;
    const ports = await call('rotate_ports');
    if (ports) {
      await reload();
      toast(`${running ? 'Restarted on new ports' : 'New ports'}: game ${ports[0]}, txAdmin ${ports[1]}`);
    }
    refreshProfiles();
  };
  const toggle = async () => { await call(running ? 'fx_stop' : 'fx_start'); refreshProfiles(); };

  return (
    <div className="page">
      <Card tone="ink" className="hero">
        <LogoPicker profile={profile ?? server} size={104} />
        <div className="grow">
          <Chip tone={running ? 'good' : ''}><i className={`live ${running ? 'on' : ''}`} />{profile?.online ? 'Online' : running ? 'txAdmin running' : 'Stopped'}</Chip>
          <h1>{server.name}</h1>
          <p className="dim">{profile?.hostname ?? `Game port ${server.port} · txAdmin port ${server.txa_port}`}</p>
        </div>
        <div className="row">
          {running
            ? <Button variant="outline" icon={Square} onClick={toggle}>Stop</Button>
            : <Button variant="solid" icon={Play} onClick={toggle}>Start server</Button>}
          <Button variant={unregistered ? 'solid' : 'outline'} icon={unregistered ? ShieldCheck : ExternalLink} disabled={!running}
            onClick={() => (unregistered ? register() : openTx({ port: server.txa_port, registered: true }))}>
            {unregistered ? 'Register server' : 'Open txAdmin'}
          </Button>
        </div>
      </Card>

      <div className="row actions">
        <Button icon={Copy} onClick={copy}>connect {address}</Button>
        <Button icon={Shuffle} onClick={rotate}>New ports</Button>
        <Button icon={SlidersHorizontal} onClick={() => go('server')}>Server settings</Button>
        <Button icon={FolderOpen} onClick={() => go('files')}>Files</Button>
        <Button icon={DatabaseIcon} onClick={() => go('database')}>Database {server.db && `· ${server.db}`}</Button>
      </div>

      <div className="stats">
        <Card title="Players" tone="paper"><div className="stat"><div><strong>{value(profile?.online ? <Tween value={profile.players.length} /> : '–')}</strong><Chip>{profile?.online ? `of ${profile.max}` : 'offline'}</Chip></div><MiniBars data={history.players.slice(-12)} max={profile?.max || 1} /></div></Card>
        <Card title="Resources" tone="mist"><div className="stat"><div><strong>{value(profile?.online ? <Tween value={profile.resources} /> : '–')}</strong><Chip>loaded</Chip></div></div></Card>
        <Card title="Server CPU" tone="stone"><div className="stat"><div><strong>{value(mine ? <Tween value={mine.cpu} format={(v) => `${v.toFixed(1)}%`} /> : '–')}</strong><Chip>of the machine</Chip></div></div></Card>
        <Card title="Server RAM" tone="ink"><div className="stat"><div><strong>{value(mine ? <Tween value={mine.memory} format={size} /> : '–')}</strong><Chip>in use</Chip></div></div></Card>
      </div>

      <div className="split-row">
        <Card title={`Players online${profile?.online ? ` (${profile.players.length})` : ''}`}>
          <div className="players">
            {!profilesReady && <SkeletonRows rows={4} />}
            {profile?.players.map((p) => <div key={p.id} className="list-row"><b className="avatar">{p.id}</b><span className="grow">{p.name}</span><span className="dim">{p.ping} ms</span></div>)}
            {profilesReady && !profile?.players.length && <p className="dim">{profile?.online ? 'Nobody is on right now.' : 'Players show up once the game server is running.'}</p>}
          </div>
        </Card>
        <Card title="Machine load" note="CPU of the whole machine">
          <Bars data={history.cpu} label="CPU" format={(v) => `${v.toFixed(0)}%`} />
        </Card>
      </div>

      <Card title="Server feed" action={<Button variant="ghost" onClick={() => go('console')}>Open console</Button>}>
        <div className="feed">{feed.length ? feed.map((l, i) => <div key={i}>{l}</div>) : <p className="dim">Output shows up here once the server starts.</p>}</div>
      </Card>
    </div>
  );
}
