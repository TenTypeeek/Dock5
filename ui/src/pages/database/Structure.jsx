// Structure: the tables of a database, and the columns and indexes of a table.
import { useState } from 'react';
import {
  CircleMinus, Eraser, FileSearch, KeyRound, ListPlus, ListTree, Pencil, Plus, Rows3, Sparkle, Table2, Trash2,
} from 'lucide-react';
import { invoke } from '../../api.js';
import { useApp, useLoad } from '../../context.js';
import Select from '../../Select.jsx';
import { Combo, Modal } from '../../pickers.jsx';
import { SkeletonCard } from '../../loading.jsx';
import { size } from '../../format.js';
import { Action, Failed, WithSelected, literal, name, records, toggle, useColumns, useTableActions } from './shared.jsx';

const TYPES = ['int(11)', 'bigint(20)', 'tinyint(1)', 'varchar(50)', 'varchar(255)', 'char(36)', 'text', 'longtext', 'decimal(10,2)', 'float', 'double', 'date', 'datetime', 'timestamp', 'time', 'json', 'blob', "enum('a','b')"];
const TEXTUAL = /^(char|varchar|tinytext|text|mediumtext|longtext|enum|set)/i;

export function useCollations() {
  const list = useLoad(() => invoke('db_query', {
    db: '', sql: "SELECT COLLATION_NAME AS c, CHARACTER_SET_NAME AS s FROM information_schema.COLLATIONS WHERE CHARACTER_SET_NAME IN ('utf8mb4', 'utf8mb3', 'latin1') ORDER BY CHARACTER_SET_NAME DESC, COLLATION_NAME",
  }), []);
  return records(list.data?.[0]).map((r) => ({ value: r.c, label: r.c, set: r.s }));
}

/** The tables of a database, with what you can do to each. */
export function Tables({ db, openTable, reload }) {
  const { can } = useApp();
  const list = useLoad(() => invoke('db_query', { db, sql: 'SELECT TABLE_NAME AS name, TABLE_TYPE AS kind, TABLE_ROWS AS total, DATA_LENGTH + INDEX_LENGTH AS bytes, ENGINE AS engine, TABLE_COLLATION AS collation FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME' }), [db]);
  const [word, setWord] = useState('');
  const [picked, setPicked] = useState([]);
  const [creating, setCreating] = useState(false);
  const refresh = () => { setPicked([]); reload(); list.reload(); };
  const actions = useTableActions(db, refresh);
  if (list.error) return <Failed error={list.error} />;
  if (!list.data) return <SkeletonCard rows={6} />;
  const every = records(list.data[0]).map((r) => ({ ...r, view: r.kind === 'VIEW' }));
  const rows = every.filter((r) => String(r.name).toLowerCase().includes(word.toLowerCase()));
  const chosen = rows.filter((r) => picked.includes(r.name));
  const total = (key) => rows.reduce((sum, r) => sum + Number(r[key] ?? 0), 0);

  return (
    <>
      <div className="row">
        <span>Containing the word:</span>
        <input value={word} onChange={(e) => setWord(e.target.value)} aria-label="Containing the word" />
        <span className="grow" />
        {can('database_edit') && <button type="button" className="btn outline" onClick={() => setCreating(true)}><Plus size={15} />Create table</button>}
      </div>
      {!every.length ? <p className="dim">This database has no tables. Create one, import a .sql file, or use the SQL tab.</p> : (
        <>
          <div className="panel scroll">
            <table className="pma-table"><thead><tr><th /><th>Table</th><th>Action</th><th className="right">Rows</th><th>Type</th><th>Collation</th><th className="right">Size</th></tr></thead><tbody>
              {rows.map((r) => (
                <tr key={r.name} className={picked.includes(r.name) ? 'picked' : undefined}>
                  <td><input type="checkbox" aria-label={`Select ${r.name}`} checked={picked.includes(r.name)} onChange={() => setPicked(toggle(picked, r.name))} /></td>
                  <td><button type="button" className="entry pma-name" onClick={() => openTable(String(r.name))}>{r.name}</button></td>
                  <td className="nowrap">
                    <Action icon={Rows3} onClick={() => openTable(String(r.name), 'Browse')}>Browse</Action>
                    <Action icon={ListTree} onClick={() => openTable(String(r.name), 'Structure')}>Structure</Action>
                    <Action icon={FileSearch} onClick={() => openTable(String(r.name), 'Search')}>Search</Action>
                    <Action icon={ListPlus} onClick={() => openTable(String(r.name), 'Insert')}>Insert</Action>
                    <Action icon={Eraser} disabled={r.view} onClick={() => actions.empty([r])}>Empty</Action>
                    <Action icon={CircleMinus} tone="bad" onClick={() => actions.drop([r])}>Drop</Action>
                  </td>
                  <td className="right" title="An estimate from MariaDB">~{r.total ?? 0}</td>
                  <td>{r.view ? 'View' : r.engine}</td>
                  <td className="dim">{r.collation ?? ''}</td>
                  <td className="right">{size(Number(r.bytes ?? 0))}</td>
                </tr>
              ))}
              <tr className="pma-sum"><td /><td>{rows.length} table{rows.length === 1 ? '' : 's'}</td><td>Sum</td><td className="right">~{total('total')}</td><td /><td /><td className="right">{size(total('bytes'))}</td></tr>
            </tbody></table>
          </div>
          <WithSelected all={rows.map((r) => r.name)} picked={picked} setPicked={setPicked}>
            <Action icon={Eraser} disabled={!chosen.some((r) => !r.view)} onClick={() => actions.empty(chosen)}>Empty</Action>
            <Action icon={CircleMinus} tone="bad" disabled={!chosen.length} onClick={() => actions.drop(chosen)}>Drop</Action>
          </WithSelected>
        </>
      )}
      {creating && <NewTable db={db} close={() => setCreating(false)} done={(table) => { setCreating(false); refresh(); openTable(table, 'Structure'); }} />}
    </>
  );
}

export function NewTable({ db, close, done }) {
  const { call } = useApp();
  const [table, setTable] = useState('');
  const [columns, setColumns] = useState([{ id: 0, name: 'id', type: 'int(11)', primary: true, auto: true, empty: false }, { id: 1, name: '', type: 'varchar(255)', primary: false, auto: false, empty: false }]);
  const set = (id, change) => setColumns((all) => all.map((c) => (c.id === id ? { ...c, ...change } : c)));
  const filled = columns.filter((c) => c.name.trim() && c.type.trim());

  const create = async (e) => {
    e.preventDefault();
    const parts = filled.map((c) => `${name(c.name.trim())} ${c.type.trim()} ${c.empty && !c.primary ? 'NULL' : 'NOT NULL'}${c.auto ? ' AUTO_INCREMENT' : ''}`);
    const keys = filled.filter((c) => c.primary).map((c) => name(c.name.trim()));
    if (keys.length) parts.push(`PRIMARY KEY (${keys.join(', ')})`);
    if (await call('db_query', { db, sql: `CREATE TABLE ${name(table.trim())} (${parts.join(', ')})` })) done(table.trim());
  };

  return (
    <Modal title={`Create a table in ${db}`} close={close} wide>
      <form className="stack" onSubmit={create}>
        <label className="field">Table name<input value={table} onChange={(e) => setTable(e.target.value)} autoFocus /></label>
        <div className="row-form">
          {columns.map((c) => (
            <div className="pma-new" key={c.id}>
              <input placeholder="Column name" aria-label="Column name" value={c.name} onChange={(e) => set(c.id, { name: e.target.value })} />
              <Combo aria-label="Type" value={c.type} onChange={(type) => set(c.id, { type })} suggestions={TYPES} />
              <label><input type="checkbox" checked={c.primary} onChange={(e) => set(c.id, { primary: e.target.checked })} />Primary</label>
              <label><input type="checkbox" checked={c.auto} onChange={(e) => set(c.id, { auto: e.target.checked })} />A_I</label>
              <label><input type="checkbox" checked={c.empty} disabled={c.primary} onChange={(e) => set(c.id, { empty: e.target.checked })} />Null</label>
              <button type="button" className="icon-btn" aria-label="Remove column" onClick={() => setColumns((all) => all.filter((x) => x.id !== c.id))}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
        <div className="row">
          <button type="button" className="btn outline" onClick={() => setColumns((all) => [...all, { id: Math.max(-1, ...all.map((c) => c.id)) + 1, name: '', type: 'varchar(255)', primary: false, auto: false, empty: false }])}><Plus size={15} />Add column</button>
          <span className="grow" />
          <button type="submit" className="btn solid" disabled={!table.trim() || !filled.length}>Create</button>
        </div>
      </form>
    </Modal>
  );
}

/** How the column's default was written, as the database itself spells it. */
function readDefault(raw) {
  if (raw === null || raw === undefined) return { mode: 'none', text: '' };
  const text = String(raw);
  if (text === 'NULL') return { mode: 'null', text: '' };
  if (/^current_timestamp(\(\d*\))?$/i.test(text)) return { mode: 'now', text: '' };
  if (/^'.*'$/s.test(text)) return { mode: 'value', text: text.slice(1, -1).replaceAll("''", "'").replaceAll('\\\\', '\\') };
  if (/^-?\d+(\.\d+)?$/.test(text)) return { mode: 'value', text };
  return { mode: 'raw', text };
}

/** Adds a column, or changes the one given. */
function ColumnForm({ db, table, columns, column, close, done }) {
  const { call } = useApp();
  const collations = useCollations();
  // The shown default can be ambiguous; this one is exactly what the database would accept.
  const raw = useLoad(() => (column ? invoke('db_query', { db, sql: `SELECT COLUMN_DEFAULT AS d FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${literal(table)} AND COLUMN_NAME = ${literal(column.Field)}` }) : Promise.resolve(null)), []);
  if (raw.error) return <Modal title="Column" close={close}><Failed error={raw.error} /></Modal>;
  if (column && !raw.data) return null;
  return <ColumnFields {...{ table, columns, column, collations, close }} was={readDefault(records(raw.data?.[0])[0]?.d)}
    run={async (sql) => { if (await call('db_query', { db, sql })) done(); }} />;
}

function ColumnFields({ table, columns, column, collations, was, close, run }) {
  const [field, setField] = useState(column?.Field ?? '');
  const [type, setType] = useState(column?.Type ?? 'varchar(255)');
  const [collation, setCollation] = useState(column?.Collation ?? '');
  const [empty, setEmpty] = useState(column ? column.Null === 'YES' : false);
  const [auto, setAuto] = useState(/auto_increment/i.test(String(column?.Extra)));
  const [fallback, setFallback] = useState(was);
  const [position, setPosition] = useState('');

  const save = (e) => {
    e.preventDefault();
    const set = TEXTUAL.test(type) && collations.find((c) => c.value === collation)?.set;
    const value = { none: '', null: ' DEFAULT NULL', now: ' DEFAULT CURRENT_TIMESTAMP', raw: ` DEFAULT ${fallback.text}`, value: ` DEFAULT ${literal(fallback.text)}` }[fallback.mode];
    const update = /on update current_timestamp(\(\d*\))?/i.exec(String(column?.Extra))?.[0];
    const definition = `${type.trim()}${set ? ` CHARACTER SET ${set} COLLATE ${collation}` : ''} ${empty ? 'NULL' : 'NOT NULL'}${auto ? ' AUTO_INCREMENT' : value}${update ? ` ${update}` : ''}${column?.Comment ? ` COMMENT ${literal(column.Comment)}` : ''}`;
    const place = position === 'first' ? ' FIRST' : position ? ` AFTER ${name(position.slice(1))}` : '';
    // A new automatic number has to be a key.
    const key = auto && !column?.Key ? ', ADD KEY (' + name(field.trim()) + ')' : '';
    run(`ALTER TABLE ${name(table)} ${column ? `CHANGE ${name(column.Field)}` : 'ADD'} ${name(field.trim())} ${definition}${place}${key}`);
  };

  return (
    <Modal title={column ? `Change ${column.Field}` : `Add a column to ${table}`} close={close}>
      <form className="stack" onSubmit={save}>
        <label className="field">Name<input value={field} onChange={(e) => setField(e.target.value)} autoFocus /></label>
        <label className="field">Type<Combo aria-label="Type" value={type} onChange={setType} suggestions={TYPES} /></label>
        {TEXTUAL.test(type) && <div className="field">Collation<Select label="Collation" value={collation} onChange={setCollation} options={[{ value: '', label: 'Table default' }, ...collations]} /></div>}
        <div className="field">Default
          <Select label="Default" value={fallback.mode} onChange={(mode) => setFallback((f) => ({ ...f, mode }))}
            options={[{ value: 'none', label: 'None' }, { value: 'value', label: 'As written' }, { value: 'null', label: 'NULL' }, { value: 'now', label: 'CURRENT_TIMESTAMP' }, ...(was.mode === 'raw' ? [{ value: 'raw', label: was.text }] : [])]} />
          {fallback.mode === 'value' && <input aria-label="Default value" value={fallback.text} onChange={(e) => setFallback((f) => ({ ...f, text: e.target.value }))} />}
        </div>
        <label className="choice"><input type="checkbox" checked={empty} onChange={(e) => setEmpty(e.target.checked)} /><span>Can be NULL</span></label>
        <label className="choice"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /><span>Auto increment</span></label>
        {!column && <div className="field">Position
          <Select label="Position" value={position} onChange={setPosition}
            options={[{ value: '', label: 'At end of table' }, { value: 'first', label: 'At beginning of table' }, ...columns.map((c) => ({ value: `>${c.Field}`, label: `After ${c.Field}` }))]} />
        </div>}
        <div className="row end"><button type="submit" className="btn solid" disabled={!field.trim() || !type.trim()}>Save</button></div>
      </form>
    </Modal>
  );
}

export function Columns({ db, table, reload }) {
  const { call, ask, toast, can } = useApp();
  const editor = can('database_edit');
  const info = useColumns(db, table);
  const status = useLoad(() => invoke('db_query', { db, sql: `SHOW TABLE STATUS WHERE Name = ${literal(table)}` }), [db, table]);
  const [picked, setPicked] = useState([]);
  const [form, setForm] = useState(null);
  if (info.error) return <Failed error={info.error} />;
  if (!info.data) return <SkeletonCard rows={6} />;
  const columns = records(info.data[0]);
  const indexes = records(info.data[1]);
  const stats = records(status.data?.[0])[0];
  const primary = indexes.some((x) => x.Key_name === 'PRIMARY');

  const done = () => { setForm(null); setPicked([]); toast('Table changed'); info.reload(); status.reload(); reload(); };
  const alter = async (change, warning, verb) => {
    if (warning && !(await ask(warning, { confirm: verb }))) return;
    if (await call('db_query', { db, sql: `ALTER TABLE ${name(table)} ${change}` })) done();
  };
  const drop = (fields) => alter(fields.map((f) => `DROP COLUMN ${name(f)}`).join(', '), `Delete ${fields.join(', ')} from ${table}, with everything stored there? This cannot be undone.`, 'Drop');
  const index = (kind, fields) => {
    const list = fields.map(name).join(', ');
    if (kind === 'PRIMARY') return alter(`${primary ? 'DROP PRIMARY KEY, ' : ''}ADD PRIMARY KEY (${list})`, `${primary ? 'Replace the primary key of' : 'Add a primary key to'} ${table} with ${fields.join(', ')}?`, 'Set primary key');
    return alter(`ADD ${kind} (${list})`);
  };
  const dropIndex = (key) => alter(key === 'PRIMARY' ? 'DROP PRIMARY KEY' : `DROP INDEX ${name(key)}`, `Remove the index ${key} from ${table}? The data stays.`, 'Drop');

  return (
    <>
      <div className="panel scroll">
        <table className="pma-table"><thead><tr>{editor && <th />}<th>#</th><th>Name</th>{editor && <th>Action</th>}<th>Type</th><th>Collation</th><th>Null</th><th>Default</th><th>Extra</th></tr></thead><tbody>
          {columns.map((c, i) => (
            <tr key={c.Field} className={picked.includes(c.Field) ? 'picked' : undefined}>
              {editor && <td><input type="checkbox" aria-label={`Select ${c.Field}`} checked={picked.includes(c.Field)} onChange={() => setPicked(toggle(picked, c.Field))} /></td>}
              <td className="dim">{i + 1}</td>
              <td><b className={c.Key === 'PRI' ? 'pma-key' : ''}>{c.Field}</b>{c.Key === 'PRI' && <KeyRound size={13} className="pma-keyicon" aria-label="Primary key" />}</td>
              {editor && <td className="nowrap">
                {/* A computed column carries a formula, which this form would lose. */}
                <Action icon={Pencil} tone="edit" disabled={/VIRTUAL|STORED|PERSISTENT/i.test(String(c.Extra))} onClick={() => setForm({ column: c })}>Change</Action>
                <Action icon={CircleMinus} tone="bad" disabled={columns.length === 1} onClick={() => drop([c.Field])}>Drop</Action>
              </td>}
              <td>{c.Type}</td>
              <td className="dim">{c.Collation ?? ''}</td>
              <td>{c.Null === 'YES' ? 'Yes' : 'No'}</td>
              <td className={c.Default === null ? 'null' : ''}>{c.Default === null ? (c.Null === 'YES' ? 'NULL' : 'None') : String(c.Default)}</td>
              <td className="dim">{String(c.Extra).toUpperCase()}</td>
            </tr>
          ))}
        </tbody></table>
      </div>
      {editor && (
        <>
          <WithSelected all={columns.map((c) => c.Field)} picked={picked} setPicked={setPicked}>
            <Action icon={CircleMinus} tone="bad" disabled={!picked.length || picked.length === columns.length} onClick={() => drop(picked)}>Drop</Action>
            <Action icon={KeyRound} disabled={!picked.length} onClick={() => index('PRIMARY', picked)}>Primary</Action>
            <Action icon={Sparkle} disabled={!picked.length} onClick={() => index('UNIQUE', picked)}>Unique</Action>
            <Action icon={ListTree} disabled={!picked.length} onClick={() => index('INDEX', picked)}>Index</Action>
          </WithSelected>
          <div><button type="button" className="btn outline" onClick={() => setForm({ column: null })}><Plus size={15} />Add column</button></div>
        </>
      )}

      <h3>Indexes</h3>
      {indexes.length ? (
        <div className="panel scroll">
          <table className="pma-table"><thead><tr>{editor && <th>Action</th>}<th>Keyname</th><th>Type</th><th>Unique</th><th>Column</th><th className="right">Cardinality</th></tr></thead><tbody>
            {indexes.map((x) => (
              <tr key={`${x.Key_name}/${x.Column_name}`}>
                {editor && <td>{String(x.Seq_in_index) === '1' && <Action icon={CircleMinus} tone="bad" onClick={() => dropIndex(String(x.Key_name))}>Drop</Action>}</td>}
                <td>{x.Key_name}</td><td>{x.Index_type}</td><td>{Number(x.Non_unique) ? 'No' : 'Yes'}</td><td>{x.Column_name}</td><td className="right">{x.Cardinality ?? ''}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      ) : <p className="dim">No index defined.</p>}

      {stats && (
        <fieldset className="pma-info"><legend><Table2 size={14} />Information</legend>
          <table><thead><tr><th colSpan="2">Space usage</th></tr></thead><tbody>
            <tr><td>Data</td><td className="right">{size(Number(stats.Data_length ?? 0))}</td></tr>
            <tr><td>Index</td><td className="right">{size(Number(stats.Index_length ?? 0))}</td></tr>
            <tr><td>Total</td><td className="right">{size(Number(stats.Data_length ?? 0) + Number(stats.Index_length ?? 0))}</td></tr>
          </tbody></table>
          <table><thead><tr><th colSpan="2">Row statistics</th></tr></thead><tbody>
            {[['Format', stats.Row_format], ['Collation', stats.Collation], ['Rows', stats.Rows && `~${stats.Rows}`], ['Row length', stats.Avg_row_length], ['Next autoindex', stats.Auto_increment], ['Creation', stats.Create_time], ['Last update', stats.Update_time]]
              .filter(([, value]) => value !== null && value !== undefined)
              .map(([label, value]) => <tr key={label}><td>{label}</td><td className="right">{value}</td></tr>)}
          </tbody></table>
        </fieldset>
      )}
      {form && <ColumnForm db={db} table={table} columns={columns} column={form.column} close={() => setForm(null)} done={done} />}
    </>
  );
}
