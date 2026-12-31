import { useState } from 'react';
import { Boxes, Plus, RotateCw, Database } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { lastPart } from '../format.js';
import { Button, Card, Chip, Empty, Page } from '../ui.jsx';

export default function Resources() {
  const { server, status, call, ask, toast } = useApp();
  const list = useLoad(() => invoke('res_list'), [server?.path]);
  const [filter, setFilter] = useState('');
  const [template, setTemplate] = useState('lua');
  const all = list.data ?? [];
  const broken = all.filter((r) => r.missing.length).length;

  const importSql = async (file) => {
    const found = (await call('db_list')) || [];
    if (!found.length) return;
    const db = await ask(`Import ${file}\ninto which database?\nAvailable: ${found.join(', ')}`, { input: found.includes(server.db) ? server.db : found[0], confirm: 'Import' });
    if (db && (await call('db_import', { db: db.trim(), file }))) toast('Import finished');
  };

  if (list.error) return <Page title="Resources"><Empty icon={Boxes} text="Select a server with resources. A new server needs its txAdmin setup finished first." /></Page>;

  return (
    <Page
      title="Resources"
      chip={<Chip tone={broken ? 'warn' : ''}>{all.length} resources{broken ? `, ${broken} missing dependencies` : ''}</Chip>}
      toolbar={<>
        <input className="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by name" />
        <span className="grow" />
        <select value={template} onChange={(e) => setTemplate(e.target.value)}>
          <option value="lua">Plain Lua</option><option value="ox">ox_lib + oxmysql</option><option value="nui">NUI (HTML)</option>
        </select>
        <Button variant="solid" icon={Plus} onClick={async () => {
          const name = await ask('Resource name', { input: '', confirm: 'Create' });
          if (!name) return;
          const path = await call('res_create', { name: name.trim(), template });
          if (path) { toast(`Created ${path}`); list.reload(); }
        }}>Create resource</Button>
      </>}
    >
      <Card>
        <table><thead><tr><th>On</th><th>Resource</th><th>Dependencies</th><th>SQL files</th><th /></tr></thead><tbody>
          {all.filter((r) => r.name.toLowerCase().includes(filter.toLowerCase())).map((r) => (
            <tr key={r.path}>
              <td><input type="checkbox" checked={r.enabled} title="Start with the server" onChange={async (e) => {
                if (await call('res_toggle', { name: r.name, enabled: e.target.checked })) list.reload();
              }} /></td>
              <td>{r.name}<small>{[r.category, r.version].filter(Boolean).join(' · ')}</small></td>
              <td>{r.dependencies.map((d) => <Chip key={d} tone={r.missing.includes(d) ? 'warn' : ''}>{d}{r.missing.includes(d) ? ' missing' : ''}</Chip>)}</td>
              <td>{r.sql.map((f) => <Button key={f} variant="ghost" icon={Database} title={`Import ${f}`} onClick={() => importSql(f)}>{lastPart(f)}</Button>)}</td>
              <td className="right">{!server.txadmin && <Button variant="ghost" icon={RotateCw} disabled={!status.fxserver.running} onClick={async () => {
                // 'ensure' restarts a running resource and starts a stopped one.
                if (await call('fx_command', { command: 'refresh' })) await call('fx_command', { command: `ensure ${r.name}` });
              }}>Restart</Button>}</td>
            </tr>
          ))}
        </tbody></table>
      </Card>
    </Page>
  );
}
