import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, DatabaseZap, Download, HardDriveDownload, Play, Plus, Trash2, Upload } from 'lucide-react';
import { invoke, web } from '../api.js';
import { useApp, useLoad } from '../context.js';
import Select from '../Select.jsx';
import { size } from '../format.js';
import { Button, Card, Chip, Empty, Page, Segmented } from '../ui.jsx';
import { SkeletonCard, SkeletonRows } from '../loading.jsx';

export default function Database() {
  const { call, server, status } = useApp();
  const [tab, setTab] = useState('browse');
  const list = useLoad(() => invoke('db_overview'), [status.database.running, status.database_port]);

  return (
    <Page
      title="Database"
      chip={<Chip><i className={`live ${status.database.running ? 'on' : ''}`} />{status.database.running ? 'MariaDB running' : 'MariaDB stopped'}{status.database_port ? ` · port ${status.database_port}` : ''}</Chip>}
      toolbar={<Segmented value={tab} onChange={setTab} options={[{ value: 'browse', label: 'Browser' }, { value: 'manage', label: 'Manager' }]} />}
    >
      {list.error ? (
        <Empty icon={DatabaseZap} text="The database is not reachable.">
          <Button variant="solid" icon={Play} onClick={async () => { if (await call('db_start')) list.reload(); }}>Start MariaDB</Button>
        </Empty>
      ) : !list.data ? <SkeletonCard rows={6} />
        : tab === 'browse' ? <Browser databases={list.data.filter((d) => d.port === status.database_port)} preferred={server?.db} reload={list.reload} />
          : <Manager databases={list.data} reload={list.reload} activePort={status.database_port} />}
    </Page>
  );
}

function Manager({ databases, reload, activePort: settings_port }) {
  const { call, ask, toast, settings, reload: reloadSettings } = useApp();
  const arrange = async (shared) => {
    const message = shared
      ? 'Put every server on one database port? Each database is backed up and copied over. Servers must be stopped.'
      : 'Give every server its own database port? Each database is backed up and copied over. Servers must be stopped, and each MariaDB uses some extra RAM.';
    if (!(await ask(message, { confirm: 'Move databases' }))) return;
    if (await call('db_set_shared', { shared })) { toast('Databases moved'); await reloadSettings(); reload(); }
  };
  const unused = databases.filter((d) => !d.server);

  const remove = async (name, port) => {
    const typed = await ask(`Delete the database "${name}"? A backup is saved first.\n\nType ${name} to confirm.`, { input: '', confirm: 'Delete' });
    if (typed === null) return;
    if (typed.trim() !== name) return toast('The name did not match, so nothing was deleted.', true);
    const message = await call('db_drop', { name, port });
    if (message) { toast(message); reload(); }
  };
  const removeAll = async () => {
    if (!(await ask(`Delete these ${unused.length} databases? Each is backed up first.\n\n${unused.map((d) => d.name).join('\n')}`, { confirm: 'Delete all' }))) return;
    for (const d of unused) await call('db_drop', { name: d.name, port: d.port });
    toast('Unused databases deleted');
    reload();
  };

  return (
    <div className="stack">
    <Card title="Ports">
      <label className="choice"><input type="checkbox" checked={settings.db_shared} onChange={(e) => arrange(e.target.checked)} />
        <span><b>One database port for all servers</b><small>{settings.db_shared ? `Everything is on port ${settings.db_port}.` : 'Each server runs its own MariaDB on its own random port.'}</small></span></label>
    </Card>
    <Card
      title="All databases"
      note="A database counts as used when a listed server points at it"
      action={unused.length > 1 && <Button variant="danger" icon={Trash2} onClick={removeAll}>Delete all unused</Button>}
    >
      <table><thead><tr><th>Database</th><th>Port</th><th>Used by</th><th>Tables</th><th>Size</th><th /></tr></thead><tbody>
        {databases.map((d) => (
          <tr key={`${d.port}/${d.name}`}>
            <td>{d.name}</td>
            <td>{d.port}</td>
            <td>{d.server ? <Chip tone="good">{d.server}</Chip> : <Chip tone="warn">No server</Chip>}</td>
            <td>{d.tables}</td>
            <td>{size(d.bytes)}</td>
            <td className="right">
              <Button variant="ghost" icon={HardDriveDownload} onClick={async () => { const f = await call('db_backup', { db: d.name }); if (f) toast(`Saved ${f}`); }} disabled={d.port !== settings_port}>Back up</Button>
              {!d.server && <Button variant="danger" icon={Trash2} onClick={() => remove(d.name, d.port)}>Delete</Button>}
            </td>
          </tr>
        ))}
        {!databases.length && <tr><td colSpan="6" className="dim">No databases yet.</td></tr>}
      </tbody></table>
    </Card>
    </div>
  );
}

function Browser({ databases, preferred, reload }) {
  const { call, ask, toast, pick } = useApp();
  const names = databases.map((d) => d.name);
  const [chosen, setChosen] = useState(null);
  const db = names.includes(chosen) ? chosen : names.includes(preferred) ? preferred : names[0] ?? '';
  const [table, setTable] = useState('');
  const [page, setPage] = useState(0);
  const [sql, setSql] = useState('');
  const [results, setResults] = useState(null);
  const file = useRef(null);
  const tables = useLoad(() => (db ? invoke('db_tables', { db }) : Promise.resolve([])), [db]);
  const rows = useLoad(() => (table ? invoke('db_rows', { db, table, page }) : Promise.resolve(null)), [db, table, page]);

  useEffect(() => { setTable(''); setPage(0); setResults(null); }, [db]);

  const run = async () => {
    const text = sql.trim();
    if (!text) return;
    const risky = /\b(drop|truncate)\b/i.test(text) || /\b(delete|update)\b(?![\s\S]*\bwhere\b)/i.test(text);
    if (risky && !(await ask(`This can destroy data in "${db}" and cannot be undone:\n\n${text.slice(0, 400)}`, { confirm: 'Run it' }))) return;
    const grids = await call('db_query', { db, sql: text });
    if (grids) { setResults(grids); tables.reload(); rows.reload(); }
  };

  const confirmImport = (name) => ask(`Run ${name} against "${db}"? It can overwrite existing tables.`, { confirm: 'Import' });
  const imported = () => { toast('Import finished'); tables.reload(); rows.reload(); };
  const importFile = async () => {
    if (web) return file.current.click();
    const path = await pick({ filters: [{ name: 'SQL', extensions: ['sql'] }] });
    if (path && (await confirmImport(path)) && (await call('db_import', { db, file: path }))) imported();
  };
  const upload = async (e) => {
    const chosenFile = e.target.files[0];
    e.target.value = '';
    if (chosenFile && (await confirmImport(chosenFile.name)) && (await call('db_import_text', { db, sql: await chosenFile.text() }))) imported();
  };

  const data = rows.data;
  const keyOf = (row) => data.keys.map((k) => [k, String(row[data.grid.columns.indexOf(k)])]);
  const edit = async (row, i) => {
    const column = data.grid.columns[i];
    const value = await ask(`${table}.${column}\nType NULL for an empty value.`, { input: row[i] === null ? 'NULL' : String(row[i]), confirm: 'Save' });
    if (value === null) return;
    if (await call('db_update', { db, table, key: keyOf(row), column, value: value === 'NULL' ? null : value })) rows.reload();
  };
  const erase = async (row) => {
    const label = keyOf(row).map(([k, v]) => `${k} = ${v}`).join(', ');
    if (!(await ask(`Delete the row where ${label} from ${table}? This cannot be undone.`, { confirm: 'Delete' }))) return;
    if (await call('db_delete', { db, table, key: keyOf(row) })) rows.reload();
  };

  return (
    <>
      <div className="row">
        <Select label="Database" value={db} onChange={setChosen} options={names.map((n) => ({ value: n, label: n }))} />
        <span className="grow" />
        <Button icon={Plus} onClick={async () => {
          const name = await ask('Name of the new database', { input: '', confirm: 'Create' });
          if (name && (await call('db_create', { name }))) { setChosen(name.trim()); reload(); }
        }}>New</Button>
        <Button icon={Upload} disabled={!db} onClick={importFile}>Import .sql</Button>
        <Button variant="solid" icon={Download} disabled={!db} onClick={async () => { const f = await call('db_backup', { db }); if (f) toast(`Saved ${f}`); }}>Back up</Button>
        <input ref={file} type="file" accept=".sql" hidden onChange={upload} />
      </div>
      <div className="browser">
        <Card title="Tables" className="tables">
          {tables.loading && <SkeletonRows rows={5} />}
          {(tables.data ?? []).map((t) => (
            <button type="button" key={t} title={t} aria-current={t === table} onClick={() => { setTable(t); setPage(0); }}>{t}</button>
          ))}
          {tables.data && !tables.data.length && <p className="dim">No tables</p>}
        </Card>
        <div className="stack">
          <Card title="Query">
            <textarea value={sql} spellCheck="false" placeholder="SELECT * FROM users LIMIT 50;   (Ctrl+Enter runs it)"
              onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => e.ctrlKey && e.key === 'Enter' && run()} />
            <div className="row"><Button variant="solid" icon={Play} disabled={!db} onClick={run}>Run query</Button></div>
          </Card>
          {results?.map((g, i) => <Card key={i} title="Result">{g.columns.length ? <Grid grid={g} /> : <p>Done. {g.affected} row(s) affected.</p>}{g.truncated && <p className="dim">Showing the first 1000 rows.</p>}</Card>)}
          {table && rows.loading && <SkeletonCard rows={6} />}
          {table && data && (
            <Card
              title={`${table} · ${data.total} ${data.total === 1 ? 'row' : 'rows'}`}
              note={data.keys.length ? 'Double-click a cell to edit' : 'No primary key: read only'}
              action={<div className="row">
                <Button variant="ghost" icon={ChevronLeft} aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)} />
                <span className="dim">{page + 1}/{Math.max(1, Math.ceil(data.total / data.page))}</span>
                <Button variant="ghost" icon={ChevronRight} aria-label="Next page" disabled={(page + 1) * data.page >= data.total} onClick={() => setPage(page + 1)} />
              </div>}
            >
              <Grid grid={data.grid} onEdit={data.keys.length ? edit : null} onDelete={data.keys.length ? erase : null} />
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function Grid({ grid, onEdit, onDelete }) {
  return (
    <div className="scroll">
      <table className="data"><thead><tr>{grid.columns.map((c, i) => <th key={i}>{c}</th>)}{onDelete && <th />}</tr></thead><tbody>
        {grid.rows.map((row, r) => (
          <tr key={r}>
            {row.map((v, i) => (
              <td key={i} className={v === null ? 'null' : ''} title={String(v).slice(0, 2000)} onDoubleClick={onEdit ? () => onEdit(row, i) : undefined}>
                {v === null ? 'NULL' : String(v).slice(0, 200)}
              </td>
            ))}
            {onDelete && <td className="right"><Button variant="danger" icon={Trash2} aria-label="Delete row" onClick={() => onDelete(row)} /></td>}
          </tr>
        ))}
      </tbody></table>
    </div>
  );
}
