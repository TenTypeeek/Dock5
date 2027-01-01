// Updating FXServer and txAdmin.
import { useState } from 'react';
import { ArrowUpCircle, RefreshCw } from 'lucide-react';
import { invoke, updateDesktop, web } from '../api.js';
import { useApp, useLoad } from '../context.js';
import Select from '../Select.jsx';
import { Button, Card, Chip, Page } from '../ui.jsx';
import { SkeletonCard } from '../loading.jsx';

export default function Updates() {
  const { settings, status, call, ask, toast, reload } = useApp();
  const report = useLoad(() => invoke('updates_check'), []);
  const [picked, setPicked] = useState('');
  const builds = useLoad(() => invoke('fx_builds'), []);
  const anyRunning = status.servers.some(Boolean);
  const data = report.data;
  // Starts on the build in use. With your own FXServer, on the newest one already downloaded.
  const downloaded = builds.data?.find((b) => b.downloaded)?.build;
  const target = Number(picked || data?.build || downloaded || data?.recommended || data?.newest || 0);

  if (report.loading) return <Page title="Updates"><div className="split-row even"><SkeletonCard rows={3} /><SkeletonCard rows={3} /></div></Page>;

  const restartNote = anyRunning ? ' Running servers restart, so players are disconnected.' : '';
  const updateArtifacts = async () => {
    if (!(await ask(`Move to FXServer build ${target}?${restartNote} Servers with their own version under Server settings keep it.`, { confirm: 'Update FXServer' }))) return;
    if (await call('update_artifacts', { build: target })) { toast(`Now on FXServer ${target}`); await reload(); report.reload(); builds.reload(); }
  };
  const updateTxAdmin = async () => {
    if (!(await ask(`Install txAdmin ${data.txadmin_latest}?${restartNote} The current one is kept beside it.`, { confirm: 'Update txAdmin' }))) return;
    const version = await call('update_txadmin');
    if (version) { toast(`txAdmin ${version} installed`); report.reload(); }
  };

  const options = (builds.data ?? []).map((b) => ({
    value: String(b.build), label: String(b.build),
    note: [b.build === data?.recommended && 'recommended', b.build === data?.newest && 'newest', b.downloaded && 'downloaded'].filter(Boolean).join(', '),
  }));
  const txCurrent = data?.txadmin && data.txadmin === data.txadmin_latest;

  return (
    <Page title="Updates" toolbar={<><span className="grow" /><Button icon={RefreshCw} onClick={report.reload}>Check again</Button></>}>
      <Dock5 />
      {report.error && <p className="warning">{report.error}</p>}
      {data?.problems.map((p) => <p className="warning" key={p}>{p}</p>)}
      <div className="split-row even">
        <Card title="FXServer artifacts" action={data?.build && data.build === data.recommended && <Chip tone="good">On the recommended build</Chip>}>
          <p className="versions"><span><small>Installed</small><b>{data?.build ?? (settings.fxserver ? 'Your own' : 'None')}</b></span>
            <span><small>Recommended</small><b>{data?.recommended ?? '–'}</b></span>
            <span><small>Newest</small><b>{data?.newest ?? '–'}</b></span></p>
          {options.length > 0 && <div className="field">Build to use<Select label="Build to use" value={String(target)} onChange={setPicked} options={options} /></div>}
          <p className="dim small">Newer builds include a newer txAdmin. The old build stays downloaded, so you can go back.</p>
          <div><Button variant="solid" icon={ArrowUpCircle} busyLabel="Updating" disabled={!target || target === data?.build} onClick={updateArtifacts}>{target && target === data?.build ? `On build ${target}` : `Update to ${target || '–'}`}</Button></div>
        </Card>
        <Card title="txAdmin" action={txCurrent && <Chip tone="good">Up to date</Chip>}>
          <p className="versions"><span><small>Installed</small><b>{data?.txadmin ?? 'None'}</b></span>
            <span><small>Latest release</small><b>{data?.txadmin_latest ?? '–'}</b></span></p>
          <p className="dim small">Replaces only txAdmin, using the official release from github.com/citizenfx/txAdmin. Its checksum is verified before anything changes.</p>
          <div><Button variant="solid" icon={ArrowUpCircle} busyLabel="Updating" disabled={!data?.txadmin || !data.txadmin_latest || txCurrent} onClick={updateTxAdmin}>Update txAdmin</Button></div>
        </Card>
      </div>
    </Page>
  );
}

/** Dock5 itself, updated whenever its owner likes. */
function Dock5() {
  const { call, ask, toast, me } = useApp();
  const info = useLoad(() => invoke('dock5_info'), []);
  const [started, setStarted] = useState(false);
  const d = info.data;
  if (!d) return null;

  const updateApp = async () => {
    if (!(await ask(`Update Dock5 to ${d.latest} now? It closes, installs and opens again. Running servers stop, so players are disconnected, and are then started again.`, { confirm: 'Update Dock5' }))) return;
    try {
      // Coming back at all means nothing was installed.
      await updateDesktop();
      toast('There is nothing newer to install yet.');
    } catch (e) {
      toast(e, true);
    }
  };

  const tryPre = async () => {
    const version = d.pre.replace(/^v/, '');
    if (!(await ask(`${version} is a pre-release. It can be unstable and may break things, and you cannot go back to ${d.version} from here. Back up your databases first. Dock5 restarts and your servers stop for a few minutes. Install it anyway?`, { confirm: 'Install pre-release' }))) return;
    if (web) {
      if (await call('system_update', { prerelease: true })) { setStarted(true); toast('Updating. This page reconnects when Dock5 is back.'); }
      return;
    }
    try {
      await updateDesktop(true);
      toast('That pre-release is no longer there.');
    } catch (e) {
      toast(e, true);
    }
  };

  const update = async () => {
    if (!(await ask('Update Dock5 to the latest version? It restarts, and your servers stop for a few minutes. The ones running now are started again.', { confirm: 'Update Dock5' }))) return;
    if (await call('system_update')) { setStarted(true); toast('Updating. This page reconnects when Dock5 is back.'); }
  };

  return (
    <Card title="Dock5" action={<>
      {d.latest && !d.newer && <Chip tone="good">Up to date</Chip>}
      <Button variant="ghost" icon={RefreshCw} busyLabel="Checking" doneLabel="Checked" onClick={info.reload}>Check for updates</Button>
    </>}>
      <p className="versions"><span><small>Version</small><b>{d.version}</b></span>
        {d.latest && <span><small>Latest release</small><b>{d.latest}</b></span>}</p>
      <p className="dim small">Dock5 installs new releases by itself when nothing is happening. The owner can turn that off under Dock5 settings.</p>
      {!d.latest && <p className="warning">The latest release could not be looked up. Check your connection.</p>}
      {!web ? <div><Button variant="solid" icon={ArrowUpCircle} busyLabel="Updating" disabled={!d.newer} onClick={updateApp}>{d.newer ? `Update to ${d.latest}` : 'Update Dock5'}</Button></div>
        : !d.can_update ? <p className="dim small">Run the install command once more on the server, and updating from here becomes available.</p>
          : me?.user?.owner ? <div><Button variant="solid" icon={ArrowUpCircle} busyLabel="Starting" disabled={started || !d.newer} onClick={update}>{started ? 'Updating…' : d.newer ? `Update to ${d.latest}` : 'Update Dock5'}</Button></div>
            : <p className="dim small">Only the owner can update Dock5.</p>}
      {d.pre && (!web || me?.user?.owner) && (
        <div className="row">
          <span className="grow">Pre-release <b>{d.pre.replace(/^v/, '')}</b> is out for testing. It may be unstable.</span>
          {!web || d.can_prerelease
            ? <Button busyLabel="Starting" disabled={started} onClick={tryPre}>Try pre-release</Button>
            : <span className="dim small">Update Dock5 once, or run the install command again, to install pre-releases from here.</span>}
        </div>
      )}
      {web && d.log && <details><summary>Last update</summary><pre className="update-log">{d.log}</pre></details>}
    </Card>
  );
}
