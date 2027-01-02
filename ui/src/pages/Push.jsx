// Copy what changed on a development server to a production one, and take the last copy back.
import { useMemo, useState } from 'react';
import { RefreshCw, Rocket, Undo2 } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp } from '../context.js';
import Select from '../Select.jsx';
import { Button, Card, Chip, Empty, Page } from '../ui.jsx';

const WORD = { new: 'New', changed: 'Changed', removed: 'Only on production' };

export default function Push() {
  const { server } = useApp();
  if (!server?.dev) return <Page title="Push to production"><Empty icon={Rocket} text={server ? `${server.name} is a production server. Switch to a development server to push from it.` : 'Create a server first.'} /></Page>;
  // Keyed, so switching servers starts over.
  return <From key={server.path} server={server} />;
}

function From({ server }) {
  const { settings, call, ask, toast } = useApp();
  const targets = settings.servers.filter((s) => !s.dev && s.path !== server.path);
  const [target, setTarget] = useState(targets.length === 1 ? targets[0].path : '');
  const [found, setFound] = useState(null);
  const [files, setFiles] = useState(new Set());
  const [sql, setSql] = useState(new Set());
  const [skipEnsure, setSkipEnsure] = useState(new Set());
  const [restart, setRestart] = useState(true);
  const live = targets.find((s) => s.path === target);

  const compare = async (path = target) => {
    const result = await call('push_compare', { target: path });
    if (result === undefined) return;
    setFound({ ...result, target: path });
    // Removing is never ticked for you.
    setFiles(new Set(result.groups.flatMap((g) => g.files).filter((f) => !f.ignored && f.status !== 'removed').map((f) => f.path)));
    setSql(new Set());
    setSkipEnsure(new Set());
  };
  const shown = found?.target === target ? found : null;

  const toggle = (set, setter, values, on) => {
    const next = new Set(set);
    values.forEach((v) => (on ? next.add(v) : next.delete(v)));
    setter(next);
  };
  const removing = useMemo(() => (shown?.groups ?? []).flatMap((g) => g.files).filter((f) => f.status === 'removed' && files.has(f.path)).length, [shown, files]);

  const push = async () => {
    const restarts = shown.running && (restart || sql.size > 0);
    const parts = [
      files.size - removing ? `${files.size - removing} file(s) are copied` : '',
      removing ? `${removing} file(s) are removed` : '',
      sql.size ? `${sql.size} SQL file(s) run on its database, which is backed up first` : '',
    ].filter(Boolean).join(', ');
    if (!(await ask(`Push to ${live.name}? ${parts}.${restarts ? ' The server restarts, so players are disconnected.' : ''}`, { confirm: 'Push' }))) return;
    const ensure = shown.groups.filter((g) => g.ensure && !skipEnsure.has(g.ensure)).map((g) => g.ensure);
    if ((await call('push_apply', { target, request: { files: [...files], sql: [...sql], ensure, restart } })) !== undefined) toast('Pushed');
    await compare();
  };

  const undo = async () => {
    const note = shown.running ? ' The server restarts, so players are disconnected.' : '';
    if (!(await ask(`Put ${live.name}'s files back as they were before the last push? Later changes to those files are lost. The database is not changed.${note}`, { confirm: 'Undo push' }))) return;
    if ((await call('push_undo', { target, restart: true })) !== undefined) toast('Push undone');
    await compare();
  };

  const mark = async (path, on) => {
    if ((await call('push_ignore', { target, path, on })) !== undefined) await compare();
  };

  if (!targets.length) return <Page title="Push to production"><Empty icon={Rocket} text="There is no production server to push to yet." /></Page>;

  return (
    <Page title="Push to production" chip={<Chip>From {server.name}</Chip>}
      toolbar={<>
        <Select label="Push to" value={target} onChange={(path) => { setTarget(path); compare(path); }}
          options={[...(target ? [] : [{ value: '', label: 'Choose a production server' }]), ...targets.map((s) => ({ value: s.path, label: s.name }))]} />
        <Button icon={RefreshCw} busyLabel="Comparing" disabled={!target} onClick={() => compare()}>Compare</Button>
        <span className="grow" />
        {shown && <Button variant="solid" icon={Rocket} busyLabel="Pushing" disabled={!files.size && !sql.size} onClick={push}>Push {files.size} file(s)</Button>}
      </>}>
      <p className="dim small">Only the resources folder is copied. server.cfg, with its license key and ports, and the players' data stay as they are.</p>
      {shown?.last && <Card title="Last push">
        <p className="dim small">{new Date(shown.last.at * 1000).toLocaleString()} from {shown.last.from}, {shown.last.files} file(s).</p>
        <div><Button icon={Undo2} busyLabel="Undoing" onClick={undo}>Undo</Button></div>
      </Card>}
      {shown && !shown.groups.length && <p className="dim">The two servers have the same resources.</p>}
      {shown?.groups.map((g) => {
        const can = g.files.filter((f) => !f.ignored).map((f) => f.path);
        const ticked = can.filter((p) => files.has(p)).length;
        return (
          <Card key={g.folder} title={g.folder || 'Files directly in resources'} action={<span className="chip">{WORD[g.status]}</span>}>
            <label className="choice"><input type="checkbox" disabled={!can.length} checked={can.length > 0 && ticked === can.length}
              ref={(box) => { if (box) box.indeterminate = ticked > 0 && ticked < can.length; }}
              onChange={(e) => toggle(files, setFiles, can, e.target.checked)} />
              <span>{g.status === 'removed' ? 'Remove from production' : 'Push'} <small className="dim">{ticked} of {g.files.length} file(s)</small></span></label>
            {g.ensure && ticked > 0 && <label className="choice"><input type="checkbox" checked={!skipEnsure.has(g.ensure)} onChange={(e) => toggle(skipEnsure, setSkipEnsure, [g.ensure], !e.target.checked)} />
              <span>Add “ensure {g.ensure}” to server.cfg</span></label>}
            <details>
              <summary className="dim small">Show files</summary>
              <div className="scroll">
                {g.files.map((f) => (
                  <div className="row" key={f.path}>
                    <label className="choice"><input type="checkbox" disabled={f.ignored} checked={!f.ignored && files.has(f.path)} onChange={(e) => toggle(files, setFiles, [f.path], e.target.checked)} />
                      <span className="path">{f.path.slice(g.folder ? g.folder.length + 1 : 0)} <small className="dim">{f.ignored ? 'Never pushed' : WORD[f.status]}</small></span></label>
                    <span className="grow" />
                    <Button variant="ghost" onClick={() => mark(f.path, !f.ignored)}>{f.ignored ? 'Allow pushing' : 'Never push'}</Button>
                  </div>
                ))}
              </div>
            </details>
          </Card>
        );
      })}
      {shown && shown.has_database && shown.sql.length > 0 && <Card title="SQL to run on production" note="For a resource that needs new tables">
        <p className="dim small">Nothing runs unless you tick it. The database is backed up first.</p>
        {shown.sql.map((path) => (
          <label className="choice" key={path}><input type="checkbox" checked={sql.has(path)} onChange={(e) => toggle(sql, setSql, [path], e.target.checked)} /><span className="path">{path}</span></label>
        ))}
      </Card>}
      {shown?.running && <label className="choice"><input type="checkbox" checked={restart || sql.size > 0} disabled={sql.size > 0} onChange={(e) => setRestart(e.target.checked)} />
        <span><b>Restart {live.name} after pushing</b><small>Without it, the changes take effect at the next restart.</small></span></label>}
      {shown?.linked.length > 0 && <p className="warning">Left alone because they are links on production: {shown.linked.join(', ')}</p>}
    </Page>
  );
}
