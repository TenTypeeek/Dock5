import { useEffect, useState } from 'react';
import { ArrowUpRight, Clock, ExternalLink, FolderOpen, Play, ShieldCheck, Square } from 'lucide-react';
import { invoke, listen } from '../api.js';
import { useApp } from '../context.js';
import { Bars, Gauge, MiniBars, Ring, Spark } from '../charts.jsx';
import { duration, percent, size } from '../format.js';
import { useTxAdmin } from '../Guide.jsx';
import { Button, Card, Chip, Page, Segmented } from '../ui.jsx';

export default function Dashboard() {
  const { settings, server, status, perf, history, call, go, selectServer, register } = useApp();
  const openTx = useTxAdmin();
  const [metric, setMetric] = useState('cpu');
  const [setup, setSetup] = useState(null);
  const [feed, setFeed] = useState([]);
  const key = `fx:${server?.path}`;
  const running = !!status.fxserver.running;
  const up = status.servers.filter(Boolean).length;

  useEffect(() => {
    invoke('txadmin_setup').then(setSetup).catch(() => setSetup(null));
  }, [server?.path, status]);

  useEffect(() => {
    setFeed([]);
    invoke('logs', { service: key }).then((l) => setFeed(l.slice(-40))).catch(() => {});
    return listen('log', ({ service, line }) => service === key && setFeed((f) => [...f.slice(-39), line]));
  }, [key]);

  const memory = perf ? percent(perf.memory_used, perf.memory_total) : 0;
  const disk = perf ? percent(perf.disk_used, perf.disk_total) : 0;
  const unregistered = running && setup && !setup.registered;

  return (
    <Page
      title="Dashboard"
      chip={<Chip><i className={`live ${up ? 'on' : ''}`} />{up} of {settings.servers.length} servers live</Chip>}
      toolbar={<>
        {settings.servers.length > 0 && settings.servers.length <= 4
          ? <Segmented value={settings.active} onChange={selectServer} options={settings.servers.map((s, i) => ({ value: i, label: s.name }))} />
          : <span className="dim">{server?.name ?? 'No server yet'}</span>}
        <span className="when dim"><Clock size={15} />{perf ? `Up ${duration(perf.uptime)}` : 'Reading…'}</span>
        <div className="row">
          {server && <Button icon={FolderOpen} onClick={() => go('files')}>Files</Button>}
          {server?.txadmin && (
            <Button icon={unregistered ? ShieldCheck : ExternalLink} onClick={() => (setup && !setup.registered ? register() : openTx(setup ?? { port: server.txa_port, registered: true }))}>
              {unregistered ? 'Register server' : 'Open txAdmin'}
            </Button>
          )}
          {!server ? <Button variant="solid" onClick={() => go('create')}>Create a server</Button>
            : running ? <Button variant="solid" icon={Square} onClick={() => call('fx_stop')}>Stop server</Button>
              : <Button variant="solid" icon={Play} onClick={() => call('fx_start')}>Start server</Button>}
        </div>
      </>}
    >
      <div className="stats">
        <Card title="CPU" note="Whole machine" tone="ink">
          <div className="stat"><div><strong>{(perf?.cpu ?? 0).toFixed(0)}%</strong><Chip>{perf?.cores.length ?? 0} cores</Chip></div>
            <MiniBars data={perf?.cores ?? []} max={100} /></div>
        </Card>
        <Card title="RAM" note={perf ? `Of ${size(perf.memory_total)}${perf.swap_total ? `, swap ${size(perf.swap_used)} of ${size(perf.swap_total)}` : ''}` : 'Whole machine'} tone="paper">
          <div className="stat"><div><strong>{memory.toFixed(0)}%</strong><Chip>{perf ? `${size(perf.memory_used)} used` : '–'}</Chip></div>
            <Spark data={history.memory} max={100} /></div>
        </Card>
        <Card title="Disk" note="The drive holding your servers" tone="mist">
          <div className="stat"><div><strong>{perf ? size(perf.disk_total - perf.disk_used) : '–'}</strong><Chip>free of {perf ? size(perf.disk_total) : '–'}</Chip></div>
            <Ring value={disk} /></div>
        </Card>
        <Card title="Network" note={`Sending ${size(perf?.sent ?? 0)}/s`} tone="stone">
          <div className="stat"><div><strong>{size(perf?.received ?? 0)}/s</strong><Chip>up {size(perf?.sent ?? 0)}/s</Chip></div>
            <MiniBars data={history.received.slice(-12)} /></div>
        </Card>
      </div>

      <div className="split-row">
        <Card tone="ink" className="health">
          <h3>Server load</h3>
          <Gauge value={perf?.cpu ?? 0} caption="CPU in use" />
          <b>{(perf?.cpu ?? 0) < 60 && memory < 80 ? 'Plenty of room' : (perf?.cpu ?? 0) < 85 && memory < 92 ? 'Getting busy' : 'Close to its limit'}</b>
          <p className="dim">CPU {(perf?.cpu ?? 0).toFixed(0)}% and RAM {memory.toFixed(0)}% across {up} running {up === 1 ? 'server' : 'servers'}.</p>
          <button type="button" className="link" onClick={() => go('console')}>Open the console <ArrowUpRight size={15} /></button>
        </Card>
        <Card
          title={metric === 'cpu' ? 'CPU history' : 'RAM history'}
          note="One bar every two seconds"
          action={<Segmented value={metric} onChange={setMetric} options={[{ value: 'cpu', label: 'CPU' }, { value: 'memory', label: 'RAM' }]} />}
        >
          <Bars data={history[metric]} label={metric === 'cpu' ? 'CPU' : 'RAM'} format={(v) => `${v.toFixed(0)}%`} />
        </Card>
      </div>

      <div className="split-row even">
        <Card title="Services" note="What Dock5 has running">
          <table><thead><tr><th>Name</th><th>CPU</th><th>RAM</th><th /></tr></thead><tbody>
            <tr>
              <td>MariaDB<small>port {settings.db_port}</small></td>
              <td>{usage(perf, 'MariaDB', 'cpu')}</td><td>{usage(perf, 'MariaDB', 'memory')}</td>
              <td className="right">{status.database.running
                ? <Button variant="ghost" icon={Square} disabled={!status.database.owned} onClick={() => call('db_stop')}>Stop</Button>
                : <Button variant="ghost" icon={Play} onClick={() => call('db_start')}>Start</Button>}</td>
            </tr>
            {settings.servers.map((s, i) => (
              <tr key={s.path} className={i === settings.active ? 'selected' : ''} onClick={() => i !== settings.active && selectServer(i)}>
                <td>{s.name}<small>{s.txadmin ? `port ${s.port}, txAdmin ${s.txa_port}` : 'existing folder'}</small></td>
                <td>{usage(perf, s.name, 'cpu')}</td><td>{usage(perf, s.name, 'memory')}</td>
                <td className="right"><Chip tone={status.servers[i] ? 'good' : ''}>{status.servers[i] ? 'Running' : 'Stopped'}</Chip></td>
              </tr>
            ))}
          </tbody></table>
        </Card>
        <Card title="Server feed" note={server?.name}>
          <div className="feed">{feed.length ? feed.map((l, i) => <div key={i}>{l}</div>) : <p className="dim">Output shows up here once the server starts.</p>}</div>
        </Card>
      </div>
    </Page>
  );
}

function usage(perf, name, field) {
  const p = perf?.programs.find((x) => x.name === name);
  if (!p) return '–';
  return field === 'cpu' ? `${p.cpu.toFixed(1)}%` : size(p.memory);
}
