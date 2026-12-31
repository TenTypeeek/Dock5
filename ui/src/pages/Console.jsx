import { useEffect, useRef, useState } from 'react';
import { ExternalLink, RotateCw, TerminalSquare } from 'lucide-react';
import { invoke, listen } from '../api.js';
import { useApp } from '../context.js';
import { useTxAdmin } from '../Guide.jsx';
import { Button, Card, Chip, Page, Segmented } from '../ui.jsx';

export default function Console() {
  const { server, status, call } = useApp();
  const openTx = useTxAdmin();
  const [source, setSource] = useState('server');
  const [lines, setLines] = useState([]);
  const log = useRef(null);
  const follow = useRef(true);
  const key = source === 'server' ? `fx:${server?.path}` : status.database_key;

  useEffect(() => {
    follow.current = true;
    setLines([]);
    invoke('logs', { service: source === 'server' ? key : 'database' }).then(setLines).catch(() => {});
    return listen('log', ({ service, line }) => service === key && setLines((l) => [...l.slice(-1499), line]));
  }, [key]);

  useEffect(() => {
    if (follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [lines]);

  return (
    <Page
      title="Console"
      chip={<Chip><i className={`live ${status.fxserver.running ? 'on' : ''}`} />{server?.name ?? 'No server'}</Chip>}
      toolbar={<>
        <Segmented value={source} onChange={setSource} options={[{ value: 'server', label: 'Server' }, { value: 'database', label: 'MariaDB' }]} />
        <span className="grow" />
        {server?.txadmin && <Button icon={ExternalLink} onClick={() => openTx({ port: server.txa_port, registered: true })}>Open txAdmin</Button>}
        <Button variant="solid" icon={RotateCw} disabled={!status.fxserver.running} onClick={async () => { await call('fx_stop'); await call('fx_start'); }}>Restart server</Button>
      </>}
    >
      <Card tone="ink" className="terminal">
        <div className="log" ref={log} role="log" onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}>{lines.map((l, i) => <div key={i}>{l}</div>)}</div>
        {source === 'server' && <p className="dim"><TerminalSquare size={15} /> txAdmin runs this server. Type commands in its Live Console.</p>}
      </Card>
    </Page>
  );
}
