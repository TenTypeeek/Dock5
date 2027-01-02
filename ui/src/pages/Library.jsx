// Every backup in one place, including those of servers and databases that are gone.
import { useState } from 'react';
import { Archive, Download, FolderOpen, RotateCcw, Trash2 } from 'lucide-react';
import { downloadAny, invoke, web } from '../api.js';
import { outcomes, useApp, useLoad } from '../context.js';
import { size } from '../format.js';
import { Button, Card, Empty, Page, Segmented } from '../ui.jsx';
import { SkeletonRows } from '../loading.jsx';

const KINDS = [{ value: 'all', label: 'All' }, { value: 'full', label: 'Full' }, { value: 'database', label: 'Database' }];

export default function Library() {
  const { call, ask, toast, reload, refreshProfiles } = useApp();
  const list = useLoad(() => invoke('library_list'), []);
  const [kind, setKind] = useState('all');
  const shown = (list.data?.list ?? []).filter((b) => kind === 'all' || b.kind === kind);
  const names = [...new Set(shown.map((b) => b.name))];
  const when = (b) => new Date(b.at * 1000).toLocaleString();

  const load = async (b) => {
    const what = b.kind === 'full' ? 'files and database' : 'database';
    const question = b.used
      ? `Replace ${b.name}'s ${what} with the backup from ${when(b)}? Everything added or changed since then goes. What is there now is backed up first.${b.kind === 'database' ? ' Stop the server before restoring.' : ' A running server is stopped and started again.'}`
      : b.kind === 'full'
        ? `Bring ${b.name} back as it was on ${when(b)}? Folders and a database that are still there are left as they are.`
        : `Load the backup of ${b.name} from ${when(b)}? If that database exists it is replaced, after a backup of it. If not, it is created.`;
    if (!(await ask(question, { confirm: b.used ? 'Restore' : 'Load' }))) return;
    const done = await call('library_load', { file: b.file });
    if (done !== undefined) {
      toast(done);
      await reload();
      refreshProfiles();
    }
    list.reload();
  };

  const remove = async (b) => {
    if (!(await ask(`Delete the backup of ${b.name} taken ${when(b)}? This cannot be undone.`, { confirm: 'Delete' }))) return;
    if ((await call('library_delete', { file: b.file })) !== undefined) { toast('Backup deleted'); list.reload(); }
  };

  const download = async (b) => {
    try {
      await downloadAny(b.file);
      outcomes.ok += 1;
    } catch (e) {
      outcomes.failed += 1;
      toast(e, true);
    }
  };

  return (
    <Page title="Backups" toolbar={<>
      <Segmented options={KINDS} value={kind} onChange={setKind} />
      <span className="grow" />
      {!web && <Button icon={FolderOpen} onClick={() => call('library_folder')}>Open folder</Button>}
    </>}>
      {list.loading && <SkeletonRows rows={4} />}
      {list.error && <p className="warning">{list.error}</p>}
      {list.data && !names.length && <Empty icon={Archive} text="No backups yet. Make one under Database, or under Server settings." />}
      {names.map((name) => {
        const own = shown.filter((b) => b.name === name);
        return (
          <Card key={name} title={name} action={own.every((b) => !b.used) ? <span className="chip">No server uses it</span> : null}>
            <div className="panel scroll">
              <table><thead><tr><th>Taken</th><th>What</th><th>Kind</th><th className="right">Size</th><th /></tr></thead><tbody>
                {own.map((b) => (
                  <tr key={b.file}>
                    <td>{when(b)}</td>
                    <td>{b.kind === 'full' ? 'Files and database' : 'Database'}</td>
                    <td className="dim">{b.auto ? 'Automatic' : 'Manual'}</td>
                    <td className="right">{size(b.size)}</td>
                    <td className="right nowrap">
                      {web && <Button variant="ghost" icon={Download} busyLabel="Downloading" onClick={() => download(b)}>Download</Button>}
                      <Button variant="ghost" icon={RotateCcw} busyLabel="Loading" onClick={() => load(b)}>{b.used ? 'Restore' : b.kind === 'full' ? 'Bring back' : 'Load'}</Button>
                      {!(b.auto && b.used && b.kind === 'database') && <Button variant="ghost" icon={Trash2} aria-label="Delete backup" title="Delete backup" onClick={() => remove(b)} />}
                    </td>
                  </tr>
                ))}
              </tbody></table>
            </div>
          </Card>
        );
      })}
    </Page>
  );
}
