// A database's backups: make them on a schedule, and put one back.
import { HardDriveDownload, RotateCcw } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { size } from '../format.js';
import Select from '../Select.jsx';
import { Button, Card } from '../ui.jsx';
import { SkeletonRows } from '../loading.jsx';

const EVERY = [['0', 'Off'], ['1', 'Every hour'], ['6', 'Every 6 hours'], ['12', 'Every 12 hours'], ['24', 'Every day'], ['168', 'Every week']];
const KEEP = ['3', '7', '14', '30', '60'];

export default function Backups({ db, reload }) {
  const { settings, save, call, ask, toast, can } = useApp();
  const editor = can('database_edit');
  const list = useLoad(() => invoke('db_backups', { db }), [db]);
  const options = (values) => values.map(([value, label]) => ({ value, label }));

  const restore = async (backup) => {
    if (!(await ask(`Put ${db} back to ${new Date(backup.at * 1000).toLocaleString()}? What is in it now is backed up first. Stop the server before restoring.`, { confirm: 'Restore' }))) return;
    if (await call('db_restore', { db, file: backup.file })) { toast('Backup restored'); list.reload(); reload(); }
  };

  return (
    <>
      {editor && <Card title="Automatic backups" note="One setting for every server's database">
        <div className="row">
          <div className="field">Back up<Select label="Back up" value={String(settings.backup_hours ?? 0)} onChange={(v) => save({ backup_hours: Number(v) })} options={options(EVERY)} /></div>
          <div className="field">Keep the newest<Select label="Keep the newest" value={String(settings.backup_keep ?? 7)} onChange={(v) => save({ backup_keep: Number(v) })} options={options(KEEP.map((k) => [k, `${k} backups`]))} /></div>
        </div>
        <p className="dim small">They run while Dock5 is running. Only automatic backups are ever removed.</p>
        <div><Button icon={HardDriveDownload} busyLabel="Backing up" onClick={async () => { if (await call('db_backup', { db })) { toast('Backup saved'); list.reload(); } }}>Back up {db} now</Button></div>
      </Card>}
      <h3>Backups of {db}</h3>
      {list.loading && <SkeletonRows rows={3} />}
      {list.error && <p className="warning">{list.error}</p>}
      {list.data && !list.data.length && <p className="dim">None yet.</p>}
      {list.data?.length > 0 && (
        <div className="panel scroll">
          <table><thead><tr><th>Taken</th><th>Kind</th><th className="right">Size</th><th /></tr></thead><tbody>
            {list.data.map((b) => (
              <tr key={b.file}>
                <td>{new Date(b.at * 1000).toLocaleString()}</td>
                <td className="dim">{b.auto ? 'Automatic' : 'Manual'}</td>
                <td className="right">{size(b.size)}</td>
                <td className="right">{editor && <Button variant="ghost" icon={RotateCcw} busyLabel="Restoring" onClick={() => restore(b)}>Restore</Button>}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}
    </>
  );
}
