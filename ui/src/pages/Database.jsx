// The database screen, laid out like phpMyAdmin: databases and tables on the left, tabs on the right.
import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Database as DatabaseIcon, DatabaseZap, Download, Eraser, HardDriveDownload, Pencil, Play, Plus, RefreshCw, Search, Table2, Trash2, Upload, X,
} from 'lucide-react';
import { invoke, web } from '../api.js';
import { useApp, useLoad } from '../context.js';
import Select from '../Select.jsx';
import { Combo, Modal } from '../pickers.jsx';
import Slider from '../Slider.jsx';
import Backups, { useDownload } from './Backups.jsx';
import { lastPart, size } from '../format.js';
import { Button, Card, Chip, Empty, Page } from '../ui.jsx';
import { SkeletonCard, SkeletonRows } from '../loading.jsx';

const TABLE_TABS = ['Browse', 'Structure', 'SQL', 'Search', 'Insert', 'Operations'];
const DATABASE_TABS = ['Structure', 'SQL', 'Export', 'Import', 'Backups'];

const name = (value) => `\`${value.replaceAll('`', '``')}\``;
const literal = (value) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
/** Query results come back as columns and rows; this turns each row into an object. */
const records = (grid) => (grid?.rows ?? []).map((row) => Object.fromEntries(grid.columns.map((c, i) => [c, row[i]])));

/** The fixed answers a column accepts, if its type has only a few. */
function fixedValues(type) {
  const list = /^(?:enum|set)\((.*)\)$/i.exec(String(type));
  if (list) return [...list[1].matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replaceAll("''", "'"));
  return /^(tinyint\(1\)|bool)/i.test(String(type)) ? ['0', '1'] : null;
}

/** "Now" in the form a date or time column takes. */
function now(type) {
  const t = String(type).toLowerCase();
  const d = new Date();
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
  if (t.startsWith('datetime') || t.startsWith('timestamp')) return local.slice(0, 19).replace('T', ' ');
  if (t.startsWith('date')) return local.slice(0, 10);
  if (t.startsWith('time')) return local.slice(11, 19);
  return null;
}

/** Values the column already holds, most common first, to pick from. */
async function existing(db, table, column) {
  const sql = `SELECT ${name(column)} AS v, COUNT(*) AS n FROM ${name(table)} WHERE ${name(column)} IS NOT NULL GROUP BY ${name(column)} ORDER BY n DESC LIMIT 50`;
  const [grid] = await invoke('db_query', { db, sql });
  return grid.rows.map((r) => String(r[0])).filter((v) => v.length <= 200);
}

/** A value box for one column: a list for fixed types, otherwise suggestions from the table. */
function ValueInput({ db, table, column, type, value, onChange, disabled, placeholder }) {
  const [seen, setSeen] = useState(null);
  const fixed = fixedValues(type);
  const label = `Value of ${column}`;
  if (fixed) {
    return <Select label={label} disabled={disabled} value={value} onChange={onChange}
      options={[{ value: '', label: placeholder || 'Choose' }, ...fixed.map((v) => ({ value: v, label: v }))]} />;
  }
  const stamp = now(type);
  return (
    <span className="cell-tools" onFocus={() => { if (seen === null) { setSeen([]); existing(db, table, column).then(setSeen, () => {}); } }}>
      <Combo className="fill" aria-label={label} value={value} onChange={onChange} disabled={disabled} placeholder={placeholder} suggestions={seen ?? []} />
      {stamp && <button type="button" className="link" disabled={disabled} onClick={() => onChange(now(type))}>Now</button>}
    </span>
  );
}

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
  const { call, ask, can } = useApp();
  // Without the right to change, there is only browsing: free-form SQL could do anything.
  const editor = can('database_edit');
  const names = databases.map((d) => d.name);
  const [chosen, setChosen] = useState(null);
  const db = names.includes(chosen) ? chosen : names.includes(preferred) ? preferred : names[0] ?? '';
  const [table, setTable] = useState('');
  const [tab, setTab] = useState('Structure');
  const [filter, setFilter] = useState('');
  const tables = useLoad(() => (db ? invoke('db_tables', { db }) : Promise.resolve([])), [db]);

  const openDatabase = (next) => { setChosen(next); setTable(''); setTab(editor ? 'Structure' : 'Backups'); setFilter(''); };
  const openTable = (next, to = 'Browse') => { setTable(next); setTab(to); };
  const create = async () => {
    const given = await ask('Name of the new database', { input: '', confirm: 'Create' });
    if (given && (await call('db_create', { name: given }))) { openDatabase(given.trim()); reload(); }
  };
  const shown = (tables.data ?? []).filter((t) => t.toLowerCase().includes(filter.toLowerCase()));
  const tabs = editor ? (table ? TABLE_TABS : DATABASE_TABS) : table ? ['Browse'] : ['Backups'];
  const shownTab = tabs.includes(tab) ? tab : tabs[0];
  const props = { db, table, openTable, reload: tables.reload };

  return (
    <div className="pma">
      <nav className="pma-tree" aria-label="Databases and tables">
        {editor && <Button icon={Plus} onClick={create}>New database</Button>}
        <label className="pma-filter"><Search size={14} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter tables" aria-label="Filter tables" /></label>
        <ul>
          {names.map((n) => (
            <li key={n}>
              <button type="button" className="db" aria-expanded={n === db} aria-current={n === db && !table ? 'page' : undefined} onClick={() => openDatabase(n)}>
                <ChevronRight size={14} className="turn" /><DatabaseIcon size={15} /><span>{n}</span>
              </button>
              {n === db && (
                <ul>
                  {tables.loading && <li><SkeletonRows rows={4} /></li>}
                  {shown.map((t) => (
                    <li key={t}><button type="button" title={t} aria-current={t === table ? 'page' : undefined} onClick={() => openTable(t)}><Table2 size={14} /><span>{t}</span></button></li>
                  ))}
                  {tables.data && !shown.length && <li className="dim">{filter ? 'No match' : 'No tables'}</li>}
                </ul>
              )}
            </li>
          ))}
          {!names.length && <li className="dim">No databases yet.</li>}
        </ul>
      </nav>

      <div className="pma-main">
        <ol className="trail">
          <li>MariaDB:{port}</li>
          {db && <li><button type="button" onClick={() => openDatabase(db)}>{db}</button></li>}
          {table && <li><b>{table}</b></li>}
        </ol>
        <div className="tabs" role="tablist">
          <Slider />
          {tabs.map((t) => <button type="button" role="tab" key={t} aria-selected={t === shownTab} onClick={() => setTab(t)}>{t}</button>)}
        </div>
        {!db ? <Empty icon={DatabaseIcon} text="Create a database to start." />
          : <div className="pma-body" key={`${db}/${table}/${shownTab}`}>
            {shownTab === 'Browse' && <Browse {...props} />}
            {shownTab === 'Structure' && (table ? <Columns {...props} /> : <Tables {...props} />)}
            {shownTab === 'SQL' && <Sql {...props} />}
            {shownTab === 'Search' && <Find {...props} />}
            {shownTab === 'Insert' && <Insert {...props} />}
            {shownTab === 'Operations' && <Operations {...props} />}
            {shownTab === 'Export' && <Export {...props} />}
            {shownTab === 'Import' && <Import {...props} />}
            {shownTab === 'Backups' && <Backups {...props} />}
          </div>}
      </div>
    </div>
  );
}

function Failed({ error }) {
  return <p className="warning">{error}</p>;
}

/** The tables of a database, with what you can do to each. */
function Tables({ db, openTable, reload }) {
  const list = useLoad(() => invoke('db_query', { db, sql: 'SELECT TABLE_NAME AS name, TABLE_ROWS AS total, DATA_LENGTH + INDEX_LENGTH AS bytes, ENGINE AS engine, TABLE_COLLATION AS collation FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME' }), [db]);
  const drop = useTableActions(db, () => { reload(); list.reload(); });
  if (list.error) return <Failed error={list.error} />;
  if (!list.data) return <SkeletonCard rows={6} />;
  const rows = records(list.data[0]);
  if (!rows.length) return <p className="dim">This database has no tables. Import a .sql file or create one from the SQL tab.</p>;
  return (
    <div className="panel scroll">
      <table><thead><tr><th>Table</th><th>Actions</th><th className="right">Rows</th><th>Engine</th><th>Collation</th><th className="right">Size</th></tr></thead><tbody>
        {rows.map((r) => (
          <tr key={r.name}>
            <td><button type="button" className="entry" onClick={() => openTable(String(r.name))}>{r.name}</button></td>
            <td className="nowrap">
              {['Browse', 'Structure', 'Search', 'Insert'].map((to) => <button type="button" className="link" key={to} onClick={() => openTable(String(r.name), to)}>{to}</button>)}
              <button type="button" className="link bad" onClick={() => drop.empty(String(r.name))}>Empty</button>
              <button type="button" className="link bad" onClick={() => drop.drop(String(r.name))}>Drop</button>
            </td>
            <td className="right" title="An estimate from MariaDB">~{r.total ?? 0}</td>
            <td>{r.engine ?? 'view'}</td>
            <td className="dim">{r.collation ?? ''}</td>
            <td className="right">{size(Number(r.bytes ?? 0))}</td>
          </tr>
        ))}
      </tbody></table>
    </div>
  );
}

function useTableActions(db, after) {
  const { call, ask, toast } = useApp();
  const act = async (table, verb, sql, warning) => {
    if (!(await ask(warning, { confirm: verb }))) return;
    if (await call('db_query', { db, sql })) { toast(`${table}: done`); after(); }
  };
  return {
    empty: (table) => act(table, 'Empty', `TRUNCATE TABLE ${name(table)}`, `Delete every row in ${table}? This cannot be undone. Back up the database first if you might want them back.`),
    drop: (table) => act(table, 'Drop', `DROP TABLE ${name(table)}`, `Delete the table ${table} and everything in it? This cannot be undone.`),
  };
}

function Browse({ db, table }) {
  const { call, ask, can, toast } = useApp();
  const editor = can('database_edit');
  const info = useColumns(db, table);
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState({ by: null, desc: false });
  const [filter, setFilter] = useState({ column: '', text: '' });
  const [typed, setTyped] = useState({ column: '', text: '' });
  const [editing, setEditing] = useState(null);
  const view = { sort: sort.by, desc: sort.desc, text: filter.text, column: filter.column || null };
  const rows = useLoad(() => invoke('db_rows', { db, table, page, view }), [db, table, page, sort, filter]);
  const apply = (next) => { setTyped(next); setFilter(next); setPage(0); };
  // Ascending, then descending, then back to the table's own order.
  const sortBy = (by) => { setSort((s) => (s.by !== by ? { by, desc: false } : s.desc ? { by: null, desc: false } : { by, desc: true })); setPage(0); };
  const data = rows.data;
  if (rows.error) return <Failed error={rows.error} />;
  if (!data) return <SkeletonCard rows={8} />;

  const keyOf = (row) => data.keys.map((k) => [k, String(row[data.grid.columns.indexOf(k)])]);
  const edit = async (row, i) => {
    const column = data.grid.columns[i];
    const meta = records(info.data?.[0]).find((c) => c.Field === column);
    const current = row[i] === null ? 'NULL' : String(row[i]);
    const fixed = meta && fixedValues(meta.Type);
    const options = fixed ? { choices: [...new Set([current, ...fixed, ...(meta.Null === 'YES' ? ['NULL'] : [])])].map((v) => ({ value: v, label: v })) }
      : { input: current, suggestions: [...new Set([...(await existing(db, table, column).catch(() => [])), ...(now(meta?.Type) ? [now(meta.Type)] : []), ...(meta?.Null === 'YES' ? ['NULL'] : [])])] };
    const value = await ask(fixed ? `${table}.${column}` : `${table}.${column}\nType NULL for an empty value.`, { ...options, confirm: 'Save' });
    if (value === null) return;
    if (await call('db_update', { db, table, key: keyOf(row), set: [[column, value === 'NULL' ? null : value]] })) rows.reload();
  };
  const saveRow = async (row, set) => {
    if (!(await call('db_update', { db, table, key: keyOf(row), set }))) return;
    setEditing(null);
    toast('Row saved');
    rows.reload();
  };
  const erase = async (row) => {
    const label = keyOf(row).map(([k, v]) => `${k} = ${v}`).join(', ');
    if (!(await ask(`Delete the row where ${label} from ${table}? This cannot be undone.`, { confirm: 'Delete' }))) return;
    if (await call('db_delete', { db, table, key: keyOf(row) })) rows.reload();
  };
  const from = data.total ? page * data.page + 1 : 0;

  const canEdit = editor && data.keys.length > 0;

  return (
    <>
      <form className="row" onSubmit={(e) => { e.preventDefault(); apply(typed); }}>
        <Select label="Column to filter" value={typed.column} onChange={(column) => setTyped({ column, text: '' })}
          options={[{ value: '', label: 'Any column' }, ...data.grid.columns.map((c) => ({ value: c, label: c }))]} />
        <span className="grow">
          {typed.column && editor
            ? <ValueInput key={typed.column} db={db} table={table} column={typed.column} type={records(info.data?.[0]).find((c) => c.Field === typed.column)?.Type ?? ''} value={typed.text} onChange={(text) => setTyped((t) => ({ ...t, text }))} placeholder="Any" />
            : <input className="fill" aria-label="Text to look for" placeholder="Rows containing…" value={typed.text} onChange={(e) => setTyped((t) => ({ ...t, text: e.target.value }))} />}
        </span>
        <button type="submit" className="btn outline"><Search size={15} />Filter</button>
        {filter.text && <button type="button" className="btn ghost" onClick={() => apply({ column: '', text: '' })}><X size={15} />Clear</button>}
      </form>
      <div className="row">
        <span>Rows {from}–{Math.min(data.total, (page + 1) * data.page)} of {data.total}</span>
        <span className="dim">{!editor ? '' : data.keys.length ? 'Press the pencil to edit a row, or double-click a cell' : 'No primary key, so rows are read only'}</span>
        <span className="grow" />
        <Button variant="ghost" icon={RefreshCw} aria-label="Reload" onClick={rows.reload} />
        <Button variant="ghost" icon={ChevronLeft} aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)} />
        <span className="dim">{page + 1}/{Math.max(1, Math.ceil(data.total / data.page))}</span>
        <Button variant="ghost" icon={ChevronRight} aria-label="Next page" disabled={(page + 1) * data.page >= data.total} onClick={() => setPage(page + 1)} />
      </div>
      <div className="panel"><Grid grid={data.grid} sort={sort} onSort={sortBy} onRow={canEdit ? setEditing : null} onEdit={canEdit ? edit : null} onDelete={canEdit ? erase : null} /></div>
      {filter.text && !data.total && <p className="dim">No rows match.</p>}
      {editing && <RowForm db={db} table={table} columns={data.grid.columns} meta={records(info.data?.[0])} row={editing} close={() => setEditing(null)} save={(set) => saveRow(editing, set)} />}
    </>
  );
}

/** Every column of one row, saved together. Only what was changed is written. */
function RowForm({ db, table, columns, meta, row, close, save }) {
  const start = () => Object.fromEntries(columns.map((c, i) => [c, { text: row[i] === null ? '' : String(row[i]), empty: row[i] === null }]));
  const [values, setValues] = useState(start);
  const set = (column, change) => setValues((v) => ({ ...v, [column]: { ...v[column], ...change } }));
  const before = start();
  const changed = columns.filter((c) => values[c].empty !== before[c].empty || (!values[c].empty && values[c].text !== before[c].text));

  return (
    <Modal title={`Edit a row of ${table}`} close={close} wide>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save(changed.map((c) => [c, values[c].empty ? null : values[c].text])); }}>
        <div className="row-form">
          {columns.map((c) => {
            const info = meta.find((m) => m.Field === c);
            // Shown, but not something to type over.
            const fixed = /GENERATED/i.test(String(info?.Extra)) || /blob|binary/i.test(String(info?.Type));
            return (
              <div className="row-field" key={c}>
                <span><b>{c}</b><small className="dim">{info?.Type}</small></span>
                <ValueInput db={db} table={table} column={c} type={info?.Type ?? ''} value={values[c].text} disabled={fixed || values[c].empty} onChange={(text) => set(c, { text })} />
                {info?.Null === 'YES' && !fixed ? <label><input type="checkbox" checked={values[c].empty} onChange={(e) => set(c, { empty: e.target.checked })} />NULL</label> : <span />}
              </div>
            );
          })}
        </div>
        <div className="row end"><button type="submit" className="btn solid" disabled={!changed.length}>Save row</button></div>
      </form>
    </Modal>
  );
}

function useColumns(db, table) {
  return useLoad(() => invoke('db_query', { db, sql: `SHOW FULL COLUMNS FROM ${name(table)}; SHOW INDEX FROM ${name(table)}` }), [db, table]);
}

function Columns({ db, table }) {
  const info = useColumns(db, table);
  if (info.error) return <Failed error={info.error} />;
  if (!info.data) return <SkeletonCard rows={6} />;
  const columns = records(info.data[0]);
  const indexes = records(info.data[1]);
  return (
    <>
      <div className="panel scroll">
        <table><thead><tr><th>#</th><th>Name</th><th>Type</th><th>Collation</th><th>Null</th><th>Default</th><th>Extra</th></tr></thead><tbody>
          {columns.map((c, i) => (
            <tr key={c.Field}>
              <td className="dim">{i + 1}</td>
              <td><b>{c.Field}</b>{c.Key === 'PRI' && <Chip>primary</Chip>}</td>
              <td>{c.Type}</td>
              <td className="dim">{c.Collation ?? ''}</td>
              <td>{c.Null}</td>
              <td className={c.Default === null ? 'null' : ''}>{c.Default === null ? (c.Null === 'YES' ? 'NULL' : 'none') : String(c.Default)}</td>
              <td className="dim">{c.Extra}</td>
            </tr>
          ))}
        </tbody></table>
      </div>
      <h3>Indexes</h3>
      {indexes.length ? (
        <div className="panel scroll">
          <table><thead><tr><th>Name</th><th>Column</th><th>Unique</th><th>Type</th></tr></thead><tbody>
            {indexes.map((x) => <tr key={`${x.Key_name}/${x.Column_name}`}><td>{x.Key_name}</td><td>{x.Column_name}</td><td>{Number(x.Non_unique) ? 'No' : 'Yes'}</td><td>{x.Index_type}</td></tr>)}
          </tbody></table>
        </div>
      ) : <p className="dim">This table has no indexes.</p>}
    </>
  );
}

function Results({ results }) {
  return results?.map((g, i) => (
    <div className="stack" key={i}>
      {g.columns.length ? <><span className="dim">{g.rows.length} row(s){g.truncated && ', the first 1000 shown'}</span><div className="panel"><Grid grid={g} /></div></>
        : <p>Done. {g.affected} row(s) affected.</p>}
    </div>
  )) ?? null;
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

function Sql({ db, table, reload }) {
  const { call, ask } = useApp();
  const [sql, setSql] = useState(table ? `SELECT * FROM ${name(table)} LIMIT 50;` : '');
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

function Operations({ db, table, openTable, reload }) {
  const { toast } = useApp();
  const actions = useTableActions(db, () => { toast('Table changed'); reload(); openTable('', 'Structure'); });
  return (
    <div className="stack">
      <Card title="Empty the table"><p className="dim">Removes every row and keeps the columns.</p><div><Button variant="danger" icon={Eraser} onClick={() => actions.empty(table)}>Empty {table}</Button></div></Card>
      <Card title="Drop the table"><p className="dim">Removes the table and everything in it.</p><div><Button variant="danger" icon={Trash2} onClick={() => actions.drop(table)}>Drop {table}</Button></div></Card>
    </div>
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

function Grid({ grid, sort, onSort, onRow, onEdit, onDelete }) {
  return (
    <div className="scroll">
      <table className="data"><thead><tr>{onRow && <th />}{grid.columns.map((c, i) => (
        <th key={i} aria-sort={sort?.by === c ? (sort.desc ? 'descending' : 'ascending') : undefined}>
          {onSort ? <button type="button" className="sort" title={`Sort by ${c}`} onClick={() => onSort(c)}>{c}{sort.by === c && (sort.desc ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}</button> : c}
        </th>
      ))}{onDelete && <th />}</tr></thead><tbody>
        {grid.rows.map((row, r) => (
          <tr key={r}>
            {onRow && <td><button type="button" className="icon-btn" title="Edit row" aria-label="Edit row" onClick={() => onRow(row)}><Pencil size={14} /></button></td>}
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
