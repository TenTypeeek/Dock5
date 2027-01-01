// Operations: rename, copy and change a table, or a whole database.
import { useState } from 'react';
import { Copy, Eraser, Plus, Trash2 } from 'lucide-react';
import { invoke } from '../../api.js';
import { useApp, useLoad } from '../../context.js';
import Select from '../../Select.jsx';
import { SkeletonCard } from '../../loading.jsx';
import { Button, Card } from '../../ui.jsx';
import { Failed, literal, name, records, useTableActions } from './shared.jsx';
import { NewTable, useCollations } from './Structure.jsx';

const ENGINES = ['InnoDB', 'Aria', 'MyISAM', 'MEMORY'].map((e) => ({ value: e, label: e }));

export function TableOperations({ db, table, openTable, reload }) {
  const { call, ask, toast } = useApp();
  const collations = useCollations();
  const status = useLoad(() => invoke('db_query', { db, sql: `SHOW TABLE STATUS WHERE Name = ${literal(table)}` }), [db, table]);
  const [renamed, setRenamed] = useState(table);
  const [copy, setCopy] = useState(`${table}_copy`);
  const [data, setData] = useState('data');
  const actions = useTableActions(db, () => { reload(); openTable('', 'Structure'); });
  if (status.error) return <Failed error={status.error} />;
  if (!status.data) return <SkeletonCard rows={6} />;
  const stats = records(status.data[0])[0] ?? {};
  // A view has no engine of its own.
  const view = !stats.Engine;
  const run = async (sql, message, next) => {
    if (!(await call('db_query', { db, sql }))) return;
    toast(message);
    reload();
    if (next) openTable(next, 'Operations');
    else status.reload();
  };
  const convert = async (collation) => {
    const { set } = collations.find((c) => c.value === collation);
    if (await ask(`Convert ${table} and its text columns to ${collation}? Back up first if the table holds text you cannot lose.`, { confirm: 'Convert' })) {
      run(`ALTER TABLE ${name(table)} CONVERT TO CHARACTER SET ${set} COLLATE ${collation}`, 'Collation changed');
    }
  };

  return (
    <div className="stack">
      <Card title="Rename table to">
        <form className="row" onSubmit={(e) => { e.preventDefault(); run(`RENAME TABLE ${name(table)} TO ${name(renamed.trim())}`, 'Table renamed', renamed.trim()); }}>
          <input value={renamed} onChange={(e) => setRenamed(e.target.value)} aria-label="New table name" />
          <button type="submit" className="btn solid" disabled={!renamed.trim() || renamed.trim() === table}>Go</button>
        </form>
      </Card>
      {!view && (
        <>
          <Card title="Copy table to">
            <form className="row" onSubmit={(e) => {
              e.preventDefault();
              const target = name(copy.trim());
              run(`CREATE TABLE ${target} LIKE ${name(table)}${data === 'data' ? `; INSERT INTO ${target} SELECT * FROM ${name(table)}` : ''}`, 'Table copied', copy.trim());
            }}>
              <input value={copy} onChange={(e) => setCopy(e.target.value)} aria-label="Name of the copy" />
              <Select label="What to copy" value={data} onChange={setData} options={[{ value: 'data', label: 'Structure and data' }, { value: 'structure', label: 'Structure only' }]} />
              <button type="submit" className="btn solid" disabled={!copy.trim() || copy.trim() === table}><Copy size={15} />Go</button>
            </form>
          </Card>
          <Card title="Table options">
            <div className="row"><span>Storage engine</span><Select label="Storage engine" value={stats.Engine} onChange={(engine) => run(`ALTER TABLE ${name(table)} ENGINE = ${engine}`, 'Engine changed')} options={ENGINES} /></div>
            <div className="row"><span>Collation</span><Select label="Collation" value={stats.Collation} onChange={convert} options={collations} /></div>
          </Card>
        </>
      )}
      <Card title="Delete data or table">
        <div className="row">
          {!view && <Button variant="danger" icon={Eraser} onClick={() => actions.empty([{ name: table }])}>Empty the table</Button>}
          <Button variant="danger" icon={Trash2} onClick={() => actions.drop([{ name: table, view }])}>Drop the table</Button>
        </div>
      </Card>
    </div>
  );
}

export function DatabaseOperations({ db, port, databases, openTable, reload, renamed, dropped }) {
  const { call, ask, toast } = useApp();
  const collations = useCollations();
  const current = useLoad(() => invoke('db_query', { db, sql: 'SELECT @@collation_database AS c' }), [db]);
  const [next, setNext] = useState(db);
  const [creating, setCreating] = useState(false);
  const target = next.trim();
  const taken = databases.some((d) => d !== db && d.toLowerCase() === target.toLowerCase());

  const rename = async () => {
    if (!(await ask(`Rename ${db} to ${target}?\n\nDock5 backs it up, copies it under the new name and then removes ${db}. Servers that use it must be stopped; their server.cfg is updated. A large database takes a while.`, { confirm: 'Rename' }))) return;
    const message = await call('db_rename', { from: db, to: target });
    if (message) { toast(message); await renamed(target); }
  };
  const drop = async () => {
    const typed = await ask(`Delete the database "${db}"? A backup is saved first.\n\nType ${db} to confirm.`, { input: '', confirm: 'Delete' });
    if (typed === null) return;
    if (typed.trim() !== db) { toast('The name did not match, so nothing was deleted.', true); return; }
    const message = await call('db_drop', { name: db, port });
    if (message) { toast(message); dropped(); }
  };
  const collate = async (collation) => {
    const { set } = collations.find((c) => c.value === collation);
    if (await call('db_query', { db, sql: `ALTER DATABASE ${name(db)} CHARACTER SET ${set} COLLATE ${collation}` })) { toast('New tables will use this collation'); current.reload(); }
  };

  return (
    <div className="stack">
      <Card title="Rename database to">
        <form className="row" onSubmit={(e) => { e.preventDefault(); }}>
          <input value={next} onChange={(e) => setNext(e.target.value)} aria-label="New database name" maxLength={64} />
          <Button variant="solid" type="submit" busyLabel="Renaming" disabled={!target || target === db || taken || !/^[\w-]+$/.test(target)} onClick={rename}>Go</Button>
        </form>
        {taken ? <p className="warning">There is already a database with that name.</p>
          : target && !/^[\w-]+$/.test(target) && <p className="warning">Use letters, numbers, _ or - only.</p>}
      </Card>
      <Card title="Create new table">
        <div><button type="button" className="btn outline" onClick={() => setCreating(true)}><Plus size={15} />Create table</button></div>
      </Card>
      <Card title="Collation">
        <p className="dim">What new tables get when they do not say.</p>
        <div className="row"><Select label="Database collation" value={records(current.data?.[0])[0]?.c ?? ''} onChange={collate} options={collations} /></div>
      </Card>
      <Card title="Drop the database">
        <p className="dim">Only a database that no server uses can be removed.</p>
        <div><Button variant="danger" icon={Trash2} onClick={drop}>Drop {db}</Button></div>
      </Card>
      {creating && <NewTable db={db} close={() => setCreating(false)} done={(table) => { setCreating(false); reload(); openTable(table, 'Structure'); }} />}
    </div>
  );
}
