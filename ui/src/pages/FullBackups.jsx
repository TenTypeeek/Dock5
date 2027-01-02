// A server's files and database in one backup: make one, schedule them, put one back.
import { HardDriveDownload, RotateCcw, Trash2 } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { size } from '../format.js';
import Select from '../Select.jsx';
import { Button, Card } from '../ui.jsx';
import { SkeletonRows } from '../loading.jsx';

const EVERY = [['0', 'Off'], ['24', 'Every day'], ['168', 'Every week']];
const KEEP = ['1', '3', '7', '14'];

export default function FullBackups({ server }) {
  const { settings, save, call, ask, toast, status, go } = useApp();
  const list = useLoad(() => invoke('full_backups'), [server.path]);
  const options = (values) => values.map(([value, label]) => ({ value, label }));
  const when = (backup) => new Date(backup.at * 1000).toLocaleString();

  const restore = async (backup) => {
    const stops = status.fxserver.running ? ' The server stops for it and starts again, so players are disconnected.' : '';
    if (!(await ask(`Replace ${server.name}'s files and database with the backup from ${when(backup)}? Everything added or changed since then goes. What is there now is backed up first.${stops}`, { confirm: 'Restore' }))) return;
    if (await call('full_restore', { file: backup.file })) toast('Backup restored');
    // A safety backup was made even if the restore then failed.
    list.reload();
  };

  const remove = async (backup) => {
    if (!(await ask(`Delete the full backup of ${server.name} taken ${when(backup)}? This cannot be undone.`, { confirm: 'Delete' }))) return;
    if (await call('full_delete', { file: backup.file })) { toast('Backup deleted'); list.reload(); }
  };

  return (
    <Card title="Full backups" note="This server's files and database together">
      <div className="row">
        <div className="field">Back up<Select label="Make full backups" value={String(settings.full_backup_hours ?? 0)} onChange={(v) => save({ full_backup_hours: Number(v) })} options={options(EVERY)} /></div>
        <div className="field">Keep the newest<Select label="Keep the newest full backups" value={String(settings.full_backup_keep ?? 3)} onChange={(v) => save({ full_backup_keep: Number(v) })} options={options(KEEP.map((k) => [k, k === '1' ? '1 backup' : `${k} backups`]))} /></div>
      </div>
      <p className="dim small">The schedule is the same for every server and only removes backups it made. Each one is about as large as the server, without its cache. Linked folders are not included.</p>
      <div><Button icon={HardDriveDownload} busyLabel="Backing up" onClick={async () => { if (await call('full_backup')) { toast('Backup saved'); list.reload(); } }}>Back up now</Button></div>
      {list.loading && <SkeletonRows rows={2} />}
      {list.error && <p className="warning">{list.error}</p>}
      {list.data && !list.data.list.length && <p className="dim">None yet.</p>}
      {list.data?.list.length > 0 && (
        <div className="panel scroll">
          <table><thead><tr><th>Taken</th><th>Kind</th><th className="right">Size</th><th /></tr></thead><tbody>
            {list.data.list.map((b) => (
              <tr key={b.file}>
                <td>{when(b)}</td>
                <td className="dim">{b.auto ? 'Automatic' : 'Manual'}</td>
                <td className="right">{size(b.size)}</td>
                <td className="right nowrap">
                  <Button variant="ghost" icon={RotateCcw} busyLabel="Restoring" onClick={() => restore(b)}>Restore</Button>
                  <Button variant="ghost" icon={Trash2} aria-label="Delete backup" title="Delete backup" onClick={() => remove(b)} />
                </td>
              </tr>
            ))}
          </tbody></table>
        </div>
      )}
      <div><Button variant="ghost" onClick={() => go('library')}>See every backup</Button></div>
    </Card>
  );
}
