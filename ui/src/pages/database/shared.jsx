// What the database tabs have in common: quoting, value boxes, the banner and the result table.
import { useState } from 'react';
import { ArrowDown, ArrowUp, Check } from 'lucide-react';
import { invoke } from '../../api.js';
import { useApp, useLoad } from '../../context.js';
import Select from '../../Select.jsx';
import { Combo } from '../../pickers.jsx';

export const name = (value) => `\`${String(value).replaceAll('`', '``')}\``;
export const literal = (value) => `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
/** Query results come back as columns and rows; this turns each row into an object. */
export const records = (grid) => (grid?.rows ?? []).map((row) => Object.fromEntries(grid.columns.map((c, i) => [c, row[i]])));

/** The fixed answers a column accepts, if its type has only a few. */
export function fixedValues(type) {
  const list = /^(?:enum|set)\((.*)\)$/i.exec(String(type));
  if (list) return [...list[1].matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replaceAll("''", "'"));
  return /^(tinyint\(1\)|bool)/i.test(String(type)) ? ['0', '1'] : null;
}

/** "Now" in the form a date or time column takes. */
export function now(type) {
  const t = String(type).toLowerCase();
  const d = new Date();
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
  if (t.startsWith('datetime') || t.startsWith('timestamp')) return local.slice(0, 19).replace('T', ' ');
  if (t.startsWith('date')) return local.slice(0, 10);
  if (t.startsWith('time')) return local.slice(11, 19);
  return null;
}

/** Values the column already holds, most common first, to pick from. */
export async function existing(db, table, column) {
  const sql = `SELECT ${name(column)} AS v, COUNT(*) AS n FROM ${name(table)} WHERE ${name(column)} IS NOT NULL GROUP BY ${name(column)} ORDER BY n DESC LIMIT 50`;
  const [grid] = await invoke('db_query', { db, sql });
  return grid.rows.map((r) => String(r[0])).filter((v) => v.length <= 200);
}

/** A value box for one column: a list for fixed types, otherwise suggestions from the table. */
export function ValueInput({ db, table, column, type, value, onChange, disabled, placeholder }) {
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

export function useColumns(db, table) {
  return useLoad(() => invoke('db_query', { db, sql: `SHOW FULL COLUMNS FROM ${name(table)}; SHOW INDEX FROM ${name(table)}` }), [db, table]);
}

export function Failed({ error }) {
  return <p className="warning">{error}</p>;
}

/** phpMyAdmin's green strip saying what just happened. */
export function Notice({ children }) {
  return <p className="pma-notice" role="status"><Check size={16} />{children}</p>;
}

const WORDS = /('(?:[^'\\]|\\.|'')*'|`(?:[^`]|``)*`|\b(?:SELECT|FROM|WHERE|ORDER BY|LIMIT|OFFSET|DESC|ASC|AND|OR|LIKE|CAST|AS|CHAR|INSERT INTO|VALUES|UPDATE|SET|DELETE)\b|\b\d+\b)/g;

/** A query with its words coloured. */
export function Code({ sql }) {
  return (
    <code className="pma-sql">
      {sql.split(WORDS).map((part, i) => {
        if (i % 2 === 0) return part;
        const kind = part.startsWith("'") ? 'text' : part.startsWith('`') ? 'name' : /^\d/.test(part) ? 'number' : 'word';
        return <span className={kind} key={i}>{part}</span>;
      })}
    </code>
  );
}

/** "Check all" and what can be done with the checked ones. */
export function WithSelected({ all, picked, setPicked, children }) {
  const every = all.length > 0 && picked.length === all.length;
  return (
    <div className="row pma-selected">
      <label><input type="checkbox" checked={every} onChange={() => setPicked(every ? [] : all)} />Check all</label>
      <i>With selected:</i>
      {children}
    </div>
  );
}

/** A small icon-and-word action, as phpMyAdmin has on every row. */
export function Action({ icon: Icon, tone = '', children, ...props }) {
  return <button type="button" className={`pma-act ${tone}`} {...props}><Icon size={14} />{children}</button>;
}

export const toggle = (list, item) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

export function useTableActions(db, after) {
  const { call, ask, toast } = useApp();
  const act = async (verb, statements, warning) => {
    if (!(await ask(warning, { confirm: verb }))) return;
    // Tables that point at each other must not stop the others from going.
    if (await call('db_query', { db, sql: `SET FOREIGN_KEY_CHECKS = 0; ${statements.join('; ')}` })) { toast(`${verb}: done`); after(); }
  };
  const list = (tables) => (tables.length === 1 ? tables[0].name : `${tables.length} tables:\n${tables.map((t) => t.name).join('\n')}\n`);
  return {
    empty: (tables) => act('Empty', tables.filter((t) => !t.view).map((t) => `TRUNCATE TABLE ${name(t.name)}`),
      `Delete every row in ${list(tables)}? This cannot be undone. Back up the database first if you might want them back.`),
    drop: (tables) => act('Drop', tables.map((t) => `DROP ${t.view ? 'VIEW' : 'TABLE'} ${name(t.name)}`),
      `Delete ${list(tables)} and everything in it? This cannot be undone.`),
  };
}

export function Results({ results }) {
  return results?.map((g, i) => (
    <div className="stack" key={i}>
      {g.columns.length ? <><Notice>{g.rows.length} row(s) returned{g.truncated && ', the first 1000 shown'}</Notice><Grid grid={g} /></>
        : <Notice>Done. {g.affected} row(s) affected.</Notice>}
    </div>
  )) ?? null;
}

/** `actions` adds a column in front of each row; `pick` adds the checkboxes. */
export function Grid({ grid, sort, onSort, actions, pick, onEdit }) {
  return (
    <div className="panel scroll">
      <table className="data"><thead><tr>
        {pick && <th />}
        {actions && <th />}
        {grid.columns.map((c, i) => (
          <th key={i} aria-sort={sort?.by === c ? (sort.desc ? 'descending' : 'ascending') : undefined}>
            {onSort ? <button type="button" className="sort" title={`Sort by ${c}`} onClick={() => onSort(c)}>{c}{sort.by === c && (sort.desc ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}</button> : c}
          </th>
        ))}
      </tr></thead><tbody>
        {grid.rows.map((row, r) => (
          <tr key={r} className={pick?.picked.includes(r) ? 'picked' : undefined}>
            {pick && <td><input type="checkbox" aria-label={`Select row ${r + 1}`} checked={pick.picked.includes(r)} onChange={() => pick.setPicked(toggle(pick.picked, r))} /></td>}
            {actions && <td className="nowrap">{actions(row)}</td>}
            {row.map((v, i) => (
              <td key={i} className={v === null ? 'null' : ''} title={String(v).slice(0, 2000)} onDoubleClick={onEdit ? () => onEdit(row, i) : undefined}>
                {v === null ? 'NULL' : String(v).slice(0, 200)}
              </td>
            ))}
          </tr>
        ))}
      </tbody></table>
    </div>
  );
}
