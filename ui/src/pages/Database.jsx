// The database screen, laid out like phpMyAdmin: databases and tables on the left, tabs on the right.
import { useRef, useState } from 'react';
import {
  Code2, Database as DatabaseIcon, DatabaseZap, Download, FilePlus2, HardDriveDownload, History, ListPlus, ListTree, Play, Rows3, Search, Server, SquareMinus, SquarePlus, Table2, Trash2, Upload, Wrench,
} from 'lucide-react';
import { invoke, web } from '../api.js';
import { useApp, useLoad } from '../context.js';
import Select from '../Select.jsx';
import Slider from '../Slider.jsx';
import Backups, { useDownload } from './Backups.jsx';
import { lastPart, size } from '../format.js';
import { Button, Card, Chip, Empty, Page } from '../ui.jsx';
import { SkeletonCard, SkeletonRows } from '../loading.jsx';
import Browse from './database/Browse.jsx';
import { Columns, NewTable, Tables } from './database/Structure.jsx';
import { DatabaseOperations, TableOperations } from './database/Operations.jsx';
import { Failed, Results, ValueInput, fixedValues, literal, name, records, useColumns } from './database/shared.jsx';

const TABLE_TABS = ['Browse', 'Structure', 'SQL', 'Search', 'Insert', 'Operations', 'Backups'];
const DATABASE_TABS = ['Structure', 'SQL', 'Export', 'Import', 'Operations', 'Backups'];
const ICONS = { Browse: Rows3, Structure: ListTree, SQL: Code2, Search, Insert: ListPlus, Export: Download, Import: Upload, Operations: Wrench, Backups: History };

export default function Database() {
  const { call, server, status, route } = useApp();
  const list = useLoad(() => invoke('db_overview'), [status.database.running, status.database_port]);

  return (
    <Page
      title={route.view === 'manage' ? 'All databases' : 'Database'}
      chip={<Chip><i className={`live ${status.database.running ? 'on' : ''}`} />{status.database.running ? 'MariaDB running' : 'MariaDB stopped'}{status.database_port ? ` · port ${status.database_port}` : ''}</Chip>}
    >
      {list.error ? (
        <Empty icon={DatabaseZap} text="The database is not reachable.">
          <Button variant="solid" icon={Play} busyLabel="Starting" onClick={async () => { if (await call('db_start')) list.reload(); }}>Start MariaDB</Button>
        </Empty>
      ) : !list.data ? <SkeletonCard rows={6} />
        : route.view === 'manage' ? <Manager databases={list.data} reload={list.reload} activePort={status.database_port} />
          : <Browser databases={list.data.filter((d) => d.port === status.database_port)} preferred={server?.db} port={status.database_port} reload={list.reload} />}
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

function Browser({ databases, preferred, port, reload }) {
  const { call, ask, can, reload: reloadSettings } = useApp();
  // Without the right to change, there is only browsing: free-form SQL could do anything.
  const editor = can('database_edit');
  const names = databases.map((d) => d.name);
  const [chosen, setChosen] = useState(null);
  const db = names.includes(chosen) ? chosen : names.includes(preferred) ? preferred : names[0] ?? '';
  const [table, setTable] = useState('');
  const [tab, setTab] = useState('Structure');
  const [filter, setFilter] = useState('');
  const [folded, setFolded] = useState(false);
  const [creating, setCreating] = useState(false);
  // A query handed over from Browse to be changed.
  const [draft, setDraft] = useState('');
  const tables = useLoad(() => (db ? invoke('db_tables', { db }) : Promise.resolve([])), [db]);

  const openDatabase = (next) => { setChosen(next); setTable(''); setTab(editor ? 'Structure' : 'Backups'); setFilter(''); setFolded(false); setDraft(''); };
  const openTable = (next, to = 'Browse') => { setTable(next); setTab(to); setDraft(''); };
  const openSql = (sql) => { setDraft(sql); setTab('SQL'); };
  const create = async () => {
    const given = await ask('Name of the new database', { input: '', confirm: 'Create' });
    if (given && (await call('db_create', { name: given }))) { openDatabase(given.trim()); reload(); }
  };
  const renamed = async (next) => {
    // The server's settings name the database too, so they are read again first.
    await reloadSettings();
    await reload();
    setChosen(next);
    setTable('');
  };
  const shown = (tables.data ?? []).filter((t) => t.toLowerCase().includes(filter.toLowerCase()));
  const tabs = editor ? (table ? TABLE_TABS : DATABASE_TABS) : table ? ['Browse', 'Structure', 'Backups'] : ['Backups'];
  const shownTab = tabs.includes(tab) ? tab : tabs[0];
  const props = { db, table, openTable, reload: tables.reload };

  return (
    <div className="pma">
      <nav className="pma-tree" aria-label="Databases and tables">
        <label className="pma-filter"><Search size={14} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Type to filter tables" aria-label="Filter tables" /></label>
        <ul>
          {editor && <li><button type="button" className="new" onClick={create}><span className="pma-box" /><FilePlus2 size={15} /><span>New</span></button></li>}
          {names.map((n) => {
            const open = n === db && !folded;
            const Box = open ? SquareMinus : SquarePlus;
            return (
              <li key={n}>
                <button type="button" className="db" aria-expanded={open} aria-current={n === db && !table ? 'page' : undefined} onClick={() => (n === db && !table ? setFolded(!folded) : openDatabase(n))}>
                  <Box size={13} className="pma-box" /><DatabaseIcon size={15} /><span>{n}</span>
                </button>
                {open && (
                  <ul>
                    {editor && <li><button type="button" className="new" onClick={() => setCreating(true)}><FilePlus2 size={14} /><span>New</span></button></li>}
                    {tables.loading && <li><SkeletonRows rows={4} /></li>}
                    {shown.map((t) => (
                      <li key={t}><button type="button" title={t} aria-current={t === table ? 'page' : undefined} onClick={() => openTable(t)}><Table2 size={14} /><span>{t}</span></button></li>
                    ))}
                    {tables.data && !shown.length && <li className="dim">{filter ? 'No match' : 'No tables'}</li>}
                  </ul>
                )}
              </li>
            );
          })}
          {!names.length && <li className="dim">No databases yet.</li>}
        </ul>
      </nav>

      <div className="pma-main">
        <ol className="trail">
          <li><Server size={14} />Server: 127.0.0.1:{port}</li>
          {db && <li><button type="button" onClick={() => openDatabase(db)}><DatabaseIcon size={14} />Database: {db}</button></li>}
          {table && <li><b><Table2 size={14} />Table: {table}</b></li>}
        </ol>
        <div className="tabs" role="tablist">
          <Slider />
          {tabs.map((t) => {
            const Icon = ICONS[t];
            return <button type="button" role="tab" key={t} aria-selected={t === shownTab} onClick={() => { setTab(t); setDraft(''); }}><Icon size={15} />{t}</button>;
          })}
        </div>
        {!db ? <Empty icon={DatabaseIcon} text="Create a database to start." />
          : <div className="pma-body" key={`${db}/${table}/${shownTab}`}>
            {shownTab === 'Browse' && <Browse {...props} openSql={openSql} />}
            {shownTab === 'Structure' && (table ? <Columns {...props} /> : <Tables {...props} />)}
            {shownTab === 'SQL' && <Sql {...props} draft={draft} />}
            {shownTab === 'Search' && <Find {...props} />}
            {shownTab === 'Insert' && <Insert {...props} />}
            {shownTab === 'Operations' && (table ? <TableOperations {...props} />
              : <DatabaseOperations {...props} port={port} databases={names} renamed={renamed} dropped={reload} />)}
            {shownTab === 'Export' && <Export {...props} />}
            {shownTab === 'Import' && <Import {...props} />}
            {shownTab === 'Backups' && <Backups {...props} />}
          </div>}
      </div>
      {creating && <NewTable db={db} close={() => setCreating(false)} done={(next) => { setCreating(false); tables.reload(); openTable(next, 'Structure'); }} />}
    </div>
  );
}

const QUERIES = [
  ['Show rows', (t) => `SELECT * FROM ${t} LIMIT 50;`],
  ['Count', (t) => `SELECT COUNT(*) FROM ${t};`],
  ['Find', (t, c) => `SELECT * FROM ${t} WHERE ${c} = '' LIMIT 50;`],
  ['Change', (t, c, k) => `UPDATE ${t} SET ${c} = '' WHERE ${k} = '';`],
  ['Delete', (t, c, k) => `DELETE FROM ${t} WHERE ${k} = '';`],
];

/** Writes the usual queries for a chosen table, and drops column names into the box. */
function QueryBuilder({ db, table, setSql }) {
  const tables = useLoad(() => invoke('db_tables', { db }), [db]);
  const [chosen, setChosen] = useState(table);
  const target = chosen || tables.data?.[0] || '';
  const info = useLoad(() => (target ? invoke('db_query', { db, sql: `SHOW COLUMNS FROM ${name(target)}` }) : Promise.resolve(null)), [db, target]);
  const columns = records(info.data?.[0]);
  if (!target) return null;
  const key = columns.find((c) => c.Key === 'PRI')?.Field ?? columns[0]?.Field;
  const other = columns.find((c) => c.Field !== key)?.Field ?? key;
  return (
    <div className="stack">
      <div className="row">
        {!table && <Select label="Table" value={target} onChange={setChosen} options={tables.data.map((t) => ({ value: t, label: t }))} />}
        <div className="presets">
          {QUERIES.map(([label, build]) => <button type="button" key={label} disabled={!columns.length} onClick={() => setSql(build(name(target), name(String(other)), name(String(key))))}>{label}</button>)}
        </div>
      </div>
      <div className="presets" aria-label="Insert a column name">
        {columns.map((c) => <button type="button" key={c.Field} onClick={() => setSql((q) => `${q}${q && !q.endsWith(' ') ? ' ' : ''}${name(String(c.Field))}`)}>{c.Field}</button>)}
      </div>
    </div>
  );
}

function Sql({ db, table, reload, draft }) {
  const { call, ask } = useApp();
  const [sql, setSql] = useState(draft || (table ? `SELECT * FROM ${name(table)} LIMIT 50;` : ''));
  const [results, setResults] = useState(null);
  const run = async () => {
    const text = sql.trim();
    if (!text) return;
    const risky = /\b(drop|truncate)\b/i.test(text) || /\b(delete|update)\b(?![\s\S]*\bwhere\b)/i.test(text);
    if (risky && !(await ask(`This can destroy data in "${db}" and cannot be undone:\n\n${text.slice(0, 400)}`, { confirm: 'Run it' }))) return;
    const grids = await call('db_query', { db, sql: text });
    if (grids) { setResults(grids); reload(); }
  };
  return (
    <>
      <QueryBuilder db={db} table={table} setSql={setSql} />
      <textarea className="query" value={sql} spellCheck="false" aria-label={`SQL query on ${db}`} placeholder="SELECT * FROM users LIMIT 50;"
        onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => e.ctrlKey && e.key === 'Enter' && run()} />
      <div className="row"><span className="dim">Runs on {db}. Ctrl+Enter runs it.</span><span className="grow" /><Button variant="solid" icon={Play} busyLabel="Running" onClick={run}>Go</Button></div>
      <Results results={results} />
    </>
  );
}

const OPERATORS = [['LIKE %…%', 'contains'], ['=', 'is'], ['!=', 'is not'], ['>', 'greater than'], ['<', 'less than'], ['IS NULL', 'is NULL']];

function Find({ db, table }) {
  const { call } = useApp();
  const info = useColumns(db, table);
  const [terms, setTerms] = useState({});
  const [results, setResults] = useState(null);
  if (info.error) return <Failed error={info.error} />;
  if (!info.data) return <SkeletonCard rows={6} />;
  const columns = records(info.data[0]);

  const run = async (e) => {
    e.preventDefault();
    const clauses = columns.flatMap((c) => {
      const { op = 'LIKE %…%', value = '' } = terms[c.Field] ?? {};
      if (op === 'IS NULL') return [`${name(String(c.Field))} IS NULL`];
      if (value === '') return [];
      return [op === 'LIKE %…%' ? `${name(String(c.Field))} LIKE ${literal(`%${value.replace(/[\\%_]/g, '\\$&')}%`)}` : `${name(String(c.Field))} ${op} ${literal(value)}`];
    });
    const sql = `SELECT * FROM ${name(table)}${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} LIMIT 200`;
    const grids = await call('db_query', { db, sql });
    if (grids) setResults(grids);
  };
  const set = (column, change) => setTerms((t) => ({ ...t, [column]: { ...t[column], ...change } }));

  return (
    <>
      <form className="panel" onSubmit={run}>
        <table><thead><tr><th>Column</th><th>Type</th><th>Match</th><th>Value</th></tr></thead><tbody>
          {columns.map((c) => (
            <tr key={c.Field}>
              <td><b>{c.Field}</b></td><td className="dim">{c.Type}</td>
              <td><Select label={`How to match ${c.Field}`} value={terms[c.Field]?.op ?? 'LIKE %…%'} onChange={(op) => set(c.Field, { op })} options={OPERATORS.map(([value, label]) => ({ value, label }))} /></td>
              <td><ValueInput db={db} table={table} column={String(c.Field)} type={c.Type} value={terms[c.Field]?.value ?? ''} disabled={terms[c.Field]?.op === 'IS NULL'} onChange={(value) => set(c.Field, { value })} placeholder={fixedValues(c.Type) ? 'Any' : ''} /></td>
            </tr>
          ))}
        </tbody></table>
        <div className="row end pad"><button type="submit" className="btn solid">Search</button></div>
      </form>
      <Results results={results} />
    </>
  );
}

function Insert({ db, table, openTable }) {
  const { call, toast } = useApp();
  const info = useColumns(db, table);
  const [values, setValues] = useState({});
  if (info.error) return <Failed error={info.error} />;
  if (!info.data) return <SkeletonCard rows={6} />;
  const columns = records(info.data[0]).filter((c) => !/VIRTUAL GENERATED|STORED GENERATED/i.test(String(c.Extra)));
  const set = (column, change) => setValues((v) => ({ ...v, [column]: { ...v[column], ...change } }));

  const save = async (e) => {
    e.preventDefault();
    const filled = columns.filter((c) => values[c.Field]?.empty || (values[c.Field]?.text ?? '') !== '');
    const sql = `INSERT INTO ${name(table)} (${filled.map((c) => name(String(c.Field))).join(', ')}) VALUES (${filled.map((c) => (values[c.Field].empty ? 'NULL' : literal(values[c.Field].text))).join(', ')})`;
    if (await call('db_query', { db, sql })) { toast('Row inserted'); openTable(table); }
  };

  return (
    <form className="panel" onSubmit={save}>
      <table><thead><tr><th>Column</th><th>Type</th><th>NULL</th><th>Value</th></tr></thead><tbody>
        {columns.map((c) => (
          <tr key={c.Field}>
            <td><b>{c.Field}</b></td><td className="dim">{c.Type}</td>
            <td>{c.Null === 'YES' && <input type="checkbox" aria-label={`${c.Field} is NULL`} checked={!!values[c.Field]?.empty} onChange={(e) => set(c.Field, { empty: e.target.checked })} />}</td>
            <td><ValueInput db={db} table={table} column={String(c.Field)} type={c.Type} value={values[c.Field]?.text ?? ''} disabled={values[c.Field]?.empty} onChange={(text) => set(c.Field, { text })}
              placeholder={c.Extra === 'auto_increment' ? 'Automatic' : c.Default === null ? '' : `Default: ${c.Default}`} /></td>
          </tr>
        ))}
      </tbody></table>
      <div className="row pad"><span className="dim">Empty boxes take the column’s default.</span><span className="grow" /><button type="submit" className="btn solid">Insert row</button></div>
    </form>
  );
}

function Export({ db }) {
  const { call, toast } = useApp();
  const download = useDownload(db);
  const run = async () => {
    const file = await call('db_backup', { db });
    if (!file) return;
    if (web) await download(lastPart(file));
    else toast(`Saved ${file}`);
  };
  return (
    <Card title={`Export ${db}`}>
      <p className="dim">{web ? 'Downloads the whole database as a .sql file. A copy stays under Backups.' : 'Saves the whole database as a .sql file in Dock5’s backup folder.'}</p>
      <div><Button variant="solid" icon={Download} busyLabel="Exporting" onClick={run}>Export database</Button></div>
    </Card>
  );
}

function Import({ db, reload }) {
  const { call, ask, toast, pick } = useApp();
  const file = useRef(null);
  const confirm = (what) => ask(`Run ${what} against "${db}"? It can overwrite existing tables.`, { confirm: 'Import' });
  const done = () => { toast('Import finished'); reload(); };
  const choose = async () => {
    if (web) return file.current.click();
    const path = await pick({ filters: [{ name: 'SQL', extensions: ['sql'] }] });
    if (path && (await confirm(path)) && (await call('db_import', { db, file: path }))) done();
    return undefined;
  };
  const upload = async (e) => {
    const chosen = e.target.files[0];
    e.target.value = '';
    if (chosen && (await confirm(chosen.name)) && (await call('db_import_text', { db, sql: await chosen.text() }))) done();
  };
  return (
    <Card title={`Import into ${db}`}>
      <p className="dim">Runs a .sql file, such as the one that comes with a resource.</p>
      <div><Button variant="solid" icon={Upload} busyLabel="Importing" onClick={choose}>Choose .sql file</Button></div>
      <input ref={file} type="file" accept=".sql" hidden onChange={upload} />
    </Card>
  );
}

