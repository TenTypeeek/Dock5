// The first screen: every server at a glance, then into one of them.
import { useEffect, useState } from 'react';
import { ArrowRight, Play, Plus, Square, Users } from 'lucide-react';
import { useApp } from '../context.js';
import { percent, size } from '../format.js';
import Mark from '../Mark.jsx';
import { Logo } from '../ServerLogo.jsx';
import { Tween } from '../motion.js';
import { Button, Chip } from '../ui.jsx';
import { Bone, SkeletonServer } from '../loading.jsx';

export default function Boot({ enter, create }) {
  const { settings, profiles, profilesReady, perf, status, call, selectServer, refreshProfiles } = useApp();
  const [splash, setSplash] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setSplash(false), 1100);
    return () => clearTimeout(timer);
  }, []);

  if (splash) {
    return <div className="splash"><Mark size="huge" /><i /></div>;
  }

  const running = profiles.filter((p) => p.running).length;
  const players = profiles.reduce((n, p) => n + p.players.length, 0);
  const toggle = async (e, index, p) => {
    e.stopPropagation();
    await selectServer(index);
    await call(p.running ? 'fx_stop' : 'fx_start');
    refreshProfiles();
  };

  return (
    <div className="boot">
      <header>
        <Mark size="big" />
        <div className="grow"><h1>Choose a server</h1><p className="dim">{settings.servers.length} servers, {running} running, {players} players online</p></div>
        {perf && <>
          <Chip>CPU <Tween value={perf.cpu} />%</Chip>
          <Chip>RAM <Tween value={percent(perf.memory_used, perf.memory_total)} />%</Chip>
          <Chip>{size(perf.disk_total - perf.disk_used)} free</Chip>
        </>}
        {!perf && [70, 70, 90].map((w, i) => <Bone key={i} w={w} h={24} />)}
      </header>
      <div className="server-grid">
        {!profilesReady && settings.servers.map((s) => <SkeletonServer key={s.path} />)}
        {profiles.map((p, i) => (
          <div key={p.path} className="server-card" role="button" tabIndex={0}
            onClick={async () => { await selectServer(i); enter(); }}
            onKeyDown={async (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { await selectServer(i); enter(); } }}>
            <div className="row">
              <Logo profile={p} size={64} />
              <span className="grow" />
              <Chip tone={status.servers[i] ? 'good' : ''}><i className={`live ${status.servers[i] ? 'on' : ''}`} />{p.online ? 'Online' : status.servers[i] ? 'Starting or setting up' : 'Stopped'}</Chip>
            </div>
            <div>
              <h2>{p.name}</h2>
              <p className="dim">{p.hostname ?? `Game port ${p.port}, txAdmin ${p.txa_port}`}</p>
            </div>
            <div className="row">
              <span className="dim"><Users size={15} /> {p.online ? `${p.players.length} / ${p.max}` : '–'}</span>
              <span className="grow" />
              <Button variant="outline" icon={p.running ? Square : Play} onClick={(e) => toggle(e, i, p)}>{p.running ? 'Stop' : 'Start'}</Button>
              <span className="btn solid round" aria-hidden="true"><ArrowRight size={18} /></span>
            </div>
          </div>
        ))}
        <button type="button" className="server-card add" onClick={create}>
          <Plus size={30} strokeWidth={1.5} />
          <b>New server</b>
          <span className="dim">Set up with txAdmin</span>
        </button>
      </div>
    </div>
  );
}
