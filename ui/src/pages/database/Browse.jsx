// The rows of a table: the query that fetched them, paging, and what can be done with each.
import { useRef, useState } from 'react';
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, CircleMinus, Copy, Pencil, Search, X } from 'lucide-react';
import { invoke } from '../../api.js';
import { useApp, useLoad } from '../../context.js';
import Select from '../../Select.jsx';
import { Modal } from '../../pickers.jsx';
import { SkeletonCard } from '../../loading.jsx';
import { Action, Code, Failed, Grid, Notice, ValueInput, WithSelected, existing, fixedValues, literal, name, now, records, useColumns } from './shared.jsx';

const SIZES = [25, 50, 100, 250, 500];
/** "Show all" stops here, which is as many rows as one answer carries. */
const ALL = 1000;

export default function Browse({ db, table, openSql }) {
  const { call, ask, can, toast } = useApp();
  const editor = can('database_edit');
  const info = useColumns(db, table);
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(25);
  const [all, setAll] = useState(false);
  const [sort, setSort] = useState({ by: null, desc: false });
  const [filter, setFilter] = useState({ column: '', text: '' });
  const [typed, setTyped] = useState({ column: '', text: '' });
  const [picked, setPicked] = useState([]);
  const [form, setForm] = useState(null);
  const took = useRef(0);
  const limit = all ? ALL : size;
  const rows = useLoad(async () => {
    const started = performance.now();
    const view = { sort: sort.by, desc: sort.desc, text: filter.text, column: filter.column || null, limit };
    const found = await invoke('db_rows', { db, table, page, view });
    took.current = (performance.now() - started) / 1000;
    setPicked([]);
    return found;
  }, [db, table, page, sort, filter, limit]);
  const data = rows.data;
  if (rows.error) return <Failed error={rows.error} />;
  if (!data) return <SkeletonCard rows={8} />;

  const meta = records(info.data?.[0]);
  const columns = data.grid.columns;
  const apply = (next) => { setTyped(next); setFilter(next); setPage(0); };
  const order = (next) => { setSort(next); setPage(0); };
  // Ascending, then descending, then back to the table's own order.
  const sortBy = (by) => order(sort.by !== by ? { by, desc: false } : sort.desc ? { by: null, desc: false } : { by, desc: true });
  // A key or the first column of an index sorts quickly, so those are offered.
  const indexed = [...new Set([...data.keys, ...records(info.data?.[1]).filter((x) => String(x.Seq_in_index) === '1').map((x) => String(x.Column_name))])];
  const sorts = [...new Set([...indexed, ...(sort.by ? [sort.by] : [])])];

  const keyOf = (row) => data.keys.map((k) => [k, String(row[columns.indexOf(k)])]);
  const where = (row) => keyOf(row).map(([k, v]) => `${name(k)} = ${literal(v)}`).join(' AND ');
  const label = (row) => keyOf(row).map(([k, v]) => `${k} = ${v}`).join(', ');
  const pages = Math.max(1, Math.ceil(data.total / data.page));
  const from = data.total ? page * data.page : 0;
  const to = Math.max(0, Math.min(data.total, (page + 1) * data.page) - 1);
  const searched = filter.column ? [filter.column] : columns;
  const like = literal(`%${filter.text.replace(/[\\%_]/g, '\\$&')}%`);
  const sql = [
    `SELECT * FROM ${name(table)}`,
    filter.text && `WHERE ${searched.map((c) => `CAST(${name(c)} AS CHAR) LIKE ${like}`).join(' OR ')}`,
    sort.by && `ORDER BY ${name(sort.by)} ${sort.desc ? 'DESC' : 'ASC'}`,
    `LIMIT ${from}, ${data.page}`,
  ].filter(Boolean).join(' ');

  const edit = async (row, i) => {
    const column = columns[i];
    const found = meta.find((c) => c.Field === column);
    const current = row[i] === null ? 'NULL' : String(row[i]);
    const fixed = found && fixedValues(found.Type);
    const options = fixed ? { choices: [...new Set([current, ...fixed, ...(found.Null === 'YES' ? ['NULL'] : [])])].map((v) => ({ value: v, label: v })) }
      : { input: current, suggestions: [...new Set([...(await existing(db, table, column).catch(() => [])), ...(now(found?.Type) ? [now(found.Type)] : []), ...(found?.Null === 'YES' ? ['NULL'] : [])])] };
    const value = await ask(fixed ? `${table}.${column}` : `${table}.${column}\nType NULL for an empty value.`, { ...options, confirm: 'Save' });
    if (value === null) return;
    if (await call('db_update', { db, table, key: keyOf(row), set: [[column, value === 'NULL' ? null : value]] })) rows.reload();
  };

  const save = async (set) => {
    const { row, copy } = form;
    if (copy) {
      // Copied inside the database, so binary values and fine times come across exactly.
      const changed = new Map(set);
      const kept = meta.filter((c) => !/GENERATED/i.test(String(c.Extra)));
      const values = kept.map((c) => (changed.has(c.Field) ? (changed.get(c.Field) === null ? 'NULL' : literal(changed.get(c.Field)))
        : /auto_increment/i.test(String(c.Extra)) ? 'NULL' : name(c.Field)));
      const insert = `INSERT INTO ${name(table)} (${kept.map((c) => name(c.Field)).join(', ')}) SELECT ${values.join(', ')} FROM ${name(table)} WHERE ${where(row)} LIMIT 1`;
      if (!(await call('db_query', { db, sql: insert }))) return;
    } else if (!(await call('db_update', { db, table, key: keyOf(row), set }))) return;
    setForm(null);
    toast(copy ? 'Row copied' : 'Row saved');
    rows.reload();
  };

  const erase = async (found) => {
    const what = found.length === 1 ? `the row where ${label(found[0])}` : `these ${found.length} rows`;
    if (!(await ask(`Delete ${what} from ${table}? This cannot be undone.`, { confirm: 'Delete' }))) return;
    for (const row of found) if (!(await call('db_delete', { db, table, key: keyOf(row) }))) break;
    rows.reload();
  };

  const canEdit = editor && data.keys.length > 0;
  const chosen = picked.map((i) => data.grid.rows[i]).filter(Boolean);

  return (
    <>
      <Notice>Showing rows {from} - {to} ({data.total} total, query took {took.current.toFixed(4)} seconds)</Notice>
      <div className="pma-query">
        <Code sql={sql} />
        <div className="row end">
          {editor && <button type="button" className="link" onClick={() => openSql(`${sql};`)}>Edit</button>}
          <button type="button" className="link" onClick={rows.reload}>Refresh</button>
        </div>
      </div>
      {!editor ? null : !data.keys.length && <p className="dim">This table has no primary key, so rows are read only.</p>}

      <form className="row pma-bar" onSubmit={(e) => { e.preventDefault(); apply(typed); }}>
        <button type="button" className="icon-btn" aria-label="First page" disabled={page === 0} onClick={() => setPage(0)}><ChevronFirst size={15} /></button>
        <button type="button" className="icon-btn" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={15} /></button>
        {pages <= 300
          ? <Select label="Page" value={page} onChange={setPage} options={Array.from({ length: pages }, (_, i) => ({ value: i, label: String(i + 1) }))} />
          : <input className="pma-page" type="number" min="1" max={pages} aria-label="Page" value={page + 1} onChange={(e) => setPage(Math.max(0, Math.min(pages, Number(e.target.value) || 1) - 1))} />}
        <button type="button" className="icon-btn" aria-label="Next page" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={15} /></button>
        <button type="button" className="icon-btn" aria-label="Last page" disabled={page + 1 >= pages} onClick={() => setPage(pages - 1)}><ChevronLast size={15} /></button>
        <label><input type="checkbox" checked={all} onChange={(e) => { setAll(e.target.checked); setPage(0); }} />Show all</label>
        <span>Number of rows:</span>
        <Select label="Number of rows" disabled={all} value={size} onChange={(v) => { setSize(v); setPage(0); }} options={SIZES.map((n) => ({ value: n, label: String(n) }))} />
        <span>Filter rows:</span>
        <Select label="Column to filter" value={typed.column} onChange={(column) => setTyped({ column, text: '' })}
          options={[{ value: '', label: 'Any column' }, ...columns.map((c) => ({ value: c, label: c }))]} />
        <span className="pma-find">
          {typed.column && editor
            ? <ValueInput key={typed.column} db={db} table={table} column={typed.column} type={meta.find((c) => c.Field === typed.column)?.Type ?? ''} value={typed.text} onChange={(text) => setTyped((t) => ({ ...t, text }))} placeholder="Any" />
            : <input className="fill" aria-label="Search this table" placeholder="Search this table" value={typed.text} onChange={(e) => setTyped((t) => ({ ...t, text: e.target.value }))} />}
        </span>
        <button type="submit" className="btn outline"><Search size={15} />Filter</button>
        {filter.text && <button type="button" className="btn ghost" onClick={() => apply({ column: '', text: '' })}><X size={15} />Clear</button>}
        <span>Sort by key:</span>
        <Select label="Sort by key" value={sort.by ? `${sort.desc ? 'd' : 'a'}${sort.by}` : ''}
          onChange={(v) => order({ by: v ? v.slice(1) : null, desc: v.startsWith('d') })}
          options={[{ value: '', label: 'None' }, ...sorts.flatMap((c) => [{ value: `a${c}`, label: `${c} (ASC)` }, { value: `d${c}`, label: `${c} (DESC)` }])]} />
      </form>

      <Grid grid={data.grid} sort={sort} onSort={sortBy}
        onEdit={canEdit ? edit : null}
        pick={canEdit ? { picked, setPicked } : null}
        actions={canEdit ? (row) => (
          <>
            <Action icon={Pencil} tone="edit" onClick={() => setForm({ row, copy: false })}>Edit</Action>
            <Action icon={Copy} onClick={() => setForm({ row, copy: true })}>Copy</Action>
            <Action icon={CircleMinus} tone="bad" onClick={() => erase([row])}>Delete</Action>
          </>
        ) : null} />
      {!data.total && <p className="dim">{filter.text ? 'No rows match.' : 'This table is empty.'}</p>}
      {canEdit && data.grid.rows.length > 0 && (
        <WithSelected all={data.grid.rows.map((_, i) => i)} picked={picked} setPicked={setPicked}>
          <Action icon={CircleMinus} tone="bad" disabled={!chosen.length} onClick={() => erase(chosen)}>Delete</Action>
        </WithSelected>
      )}
      {form && <RowForm db={db} table={table} columns={columns} meta={meta} row={form.row} copy={form.copy} close={() => setForm(null)} save={save} />}
    </>
  );
}

/** Every column of one row, saved together. Only what was changed is written. */
function RowForm({ db, table, columns, meta, row, copy, close, save }) {
  const start = () => Object.fromEntries(columns.map((c, i) => {
    // A copy gets its own number.
    const numbered = copy && /auto_increment/i.test(String(meta.find((m) => m.Field === c)?.Extra));
    return [c, { text: numbered || row[i] === null ? '' : String(row[i]), empty: !numbered && row[i] === null }];
  }));
  const [values, setValues] = useState(start);
  const set = (column, change) => setValues((v) => ({ ...v, [column]: { ...v[column], ...change } }));
  const before = start();
  const changed = columns.filter((c) => values[c].empty !== before[c].empty || (!values[c].empty && values[c].text !== before[c].text));

  return (
    <Modal title={copy ? `Copy a row of ${table}` : `Edit a row of ${table}`} note={copy ? 'Change what should differ, such as a unique name' : undefined} close={close} wide>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save(changed.map((c) => [c, values[c].empty ? null : values[c].text])); }}>
        <div className="row-form">
          {columns.map((c) => {
            const found = meta.find((m) => m.Field === c);
            // Shown, but not something to type over.
            const fixed = /GENERATED/i.test(String(found?.Extra)) || /blob|binary/i.test(String(found?.Type));
            const numbered = copy && /auto_increment/i.test(String(found?.Extra));
            return (
              <div className="row-field" key={c}>
                <span><b>{c}</b><small className="dim">{found?.Type}</small></span>
                <ValueInput db={db} table={table} column={c} type={found?.Type ?? ''} value={values[c].text} disabled={fixed || values[c].empty} placeholder={numbered ? 'Automatic' : undefined} onChange={(text) => set(c, { text })} />
                {found?.Null === 'YES' && !fixed ? <label><input type="checkbox" checked={values[c].empty} onChange={(e) => set(c, { empty: e.target.checked })} />NULL</label> : <span />}
              </div>
            );
          })}
        </div>
        <div className="row end"><button type="submit" className="btn solid" disabled={!copy && !changed.length}>{copy ? 'Insert copy' : 'Go'}</button></div>
      </form>
    </Modal>
  );
}
