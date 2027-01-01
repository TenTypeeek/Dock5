import { useEffect, useRef, useState } from 'react';
import { Copy, Search, TerminalSquare } from 'lucide-react';
import { invoke, listen } from '../api.js';
import { outcomes, useApp } from '../context.js';
import { explain } from '../explain.js';
import { Button, Card, Chip, Page, Segmented } from '../ui.jsx';

const ERROR = /error|exception|failed|fatal|could(n't| not)|access denied/i;

export default function Console() {
  const { server, status } = useApp();
  const [source, setSource] = useState('server');
  const [lines, setLines] = useState([]);
  const [find, setFind] = useState('');
  const [show, setShow] = useState('all');
  const { toast } = useApp();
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
  }, [lines, find, show]);

  const words = find.toLowerCase();
  const shown = lines.filter((l) => (show === 'all' || ERROR.test(l)) && (!words || l.toLowerCase().includes(words)));
  const copy = async () => {
    try { await navigator.clipboard.writeText(shown.join('\n')); outcomes.ok += 1; toast(`Copied ${shown.length} line${shown.length === 1 ? '' : 's'}`); }
    catch { outcomes.failed += 1; toast('Select the text and copy it.', true); }
  };

  const problems = source === 'server' ? explain(lines) : [];

  return (
    <Page
      title="Console"
      chip={<Chip><i className={`live ${status.fxserver.running ? 'on' : ''}`} />{server?.name ?? 'No server'}</Chip>}
      toolbar={<>
        <Segmented value={source} onChange={setSource} options={[{ value: 'server', label: 'Server' }, { value: 'database', label: 'MariaDB' }]} />
        <Segmented value={show} onChange={setShow} options={[{ value: 'all', label: 'All lines' }, { value: 'errors', label: 'Errors only' }]} />
        <label className="pma-filter console-find"><Search size={14} /><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search the console" aria-label="Search the console" /></label>
        <span className="grow" />
        {(find || show !== 'all') && <span className="dim small">{shown.length} of {lines.length} lines</span>}
        <Button icon={Copy} doneLabel="Copied" disabled={!shown.length} onClick={copy}>Copy</Button>
      </>}
    >
      {problems.length > 0 && (
        <Card title="What the errors mean">
          {problems.map((p) => (
            <details className="problem" key={p.what}>
              <summary><b>{p.what}</b><span className="dim small">{p.fix}</span></summary>
              <code>{p.line}</code>
            </details>
          ))}
        </Card>
      )}
      <Card tone="ink" className="terminal">
        <div className="log" ref={log} role="log" onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}>{shown.map((l, i) => <div key={i}>{l}</div>)}
          {!shown.length && lines.length > 0 && <p className="dim">No lines match.</p>}</div>
        {source === 'server' && <p className="dim"><TerminalSquare size={15} /> txAdmin runs this server. Type commands in its Live Console.</p>}
      </Card>
    </Page>
  );
}
