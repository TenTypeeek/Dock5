import { useEffect, useRef, useState } from 'react';
import { Combo } from '../pickers.jsx';
import { Download, FolderPlus, Save, Trash2, X } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { useUnsaved } from '../unsaved.js';
import { lastPart } from '../format.js';
import { Button, Card, Chip, Page } from '../ui.jsx';
import { SkeletonRows } from '../loading.jsx';

const fields = (s) => ({ public_address: s.public_address, mariadb_bin: s.mariadb_bin, db_port: s.db_port, db_password: s.db_password, fxserver: s.fxserver, webhook: s.webhook ?? '' });

let wantServers = false;
/** Makes the next visit open at the list of servers. */
export const showServers = () => { wantServers = true; };

export default function Settings() {
  const { settings, linux, call, ask, toast, reload, save, pick } = useApp();
  const [form, setForm] = useState(() => fields(settings));
  const before = fields(settings);
  const changed = Object.keys(before).some((k) => String(form[k]) !== String(before[k]));
  useUnsaved(changed ? 'Dock5 settings' : '');
  const folders = useLoad(() => invoke('server_folders'), [settings.servers.length]);
  const found = useLoad(() => invoke('address'), []);
  const servers = useRef(null);
  // Once the list is in, so the page is as tall as it will be.
  useEffect(() => {
    if (!wantServers || !folders.data) return;
    wantServers = false;
    servers.current.scrollIntoView({ block: 'start' });
  }, [folders.data]);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const browse = async (key, options) => { const chosen = await pick(options); if (chosen) setForm((f) => ({ ...f, [key]: chosen })); };
  const download = async (command) => {
    if (await call(command)) {
      const next = await reload();
      setForm((f) => ({ ...f, mariadb_bin: next.mariadb_bin, fxserver: next.fxserver }));
      toast('Downloaded');
    }
  };
  const addServer = async (folder) => { if (await call('add_server', { folder })) { await reload(); folders.reload(); } };

  const unlist = async ({ name, path }) => {
    if (!(await ask(`Remove "${name}" from Dock5? Its files and database stay.`, { confirm: 'Remove' }))) return;
    const index = settings.servers.findIndex((x) => x.path === path);
    const active = settings.active > index ? settings.active - 1 : Math.min(settings.active, settings.servers.length - 2);
    await save({ servers: settings.servers.filter((_, i) => i !== index), active: Math.max(0, active) });
  };
  const [keep, setKeep] = useState(true);
  const erase = async ({ name, path, listed }) => {
    const folder = lastPart(path);
    const typed = await ask(`Delete "${name}" permanently?\n\nThis stops it and erases the folder\n${path}\nand its database. ${keep && listed ? 'A full backup is kept first, so you can bring it back under Backups.' : 'The database is backed up first; the files are not.'} A folder you added yourself keeps its files and database.\n\nType ${folder} to confirm.`, { input: '', confirm: 'Delete forever' });
    if (typed === null) return;
    if (typed.trim() !== folder) return toast('The name did not match, so nothing was deleted.', true);
    const message = await call('delete_server', { path, keep: keep && listed });
    if (message) { toast(message); await reload(); folders.reload(); }
  };

  return (
    <Page title="Dock5 settings" toolbar={<><span className="grow" /><Button variant="solid" icon={Save} disabled={!changed} onClick={async () => {
      if (!(await save({ ...form, db_port: Number(form.db_port) || 3306 }))) return;
      setForm(fields(await reload()));
      toast('Settings saved');
    }}>Save changes</Button></>}>
      <Card title="Updates">
        <label className="choice"><input type="checkbox" checked={settings.auto_update !== false} onChange={(e) => save({ auto_update: e.target.checked })} />
          <span><b>Update Dock5 automatically</b><small>{linux ? 'Installs new releases when nobody is playing. Servers stop for a few minutes and are started again.' : 'Installs new releases when Dock5 starts, or while no server is running and you are not using it.'}</small></span></label>
      </Card>
      <Card title="Discord alerts" note="Server crashes, a nearly full disk, suspected attacks and failed backups">
        <label className="field">Webhook address (in Discord: channel settings, Integrations, Webhooks)
          <input type="password" autoComplete="new-password" value={form.webhook} onChange={set('webhook')} placeholder="https://discord.com/api/webhooks/…" /></label>
        <div><Button disabled={!form.webhook} busyLabel="Sending" doneLabel="Sent" onClick={async () => { if (await call('test_webhook', { url: form.webhook.trim() })) toast('Test message sent. Press Save changes to keep this address.'); }}>Send a test message</Button></div>
        <p className="dim small">Dock5 has to be running to send them.</p>
      </Card>
      <Card title="Connecting">
        <label className="field">Public IP or domain of this machine
          <Combo value={form.public_address} onChange={(public_address) => setForm((f) => ({ ...f, public_address }))} placeholder={found.data ? `Detected: ${found.data.detected}` : ''}
            suggestions={(found.data?.all ?? []).map((ip) => ({ value: ip, note: ip === found.data.detected ? 'detected' : 'this machine' }))} /></label>
        <p className="dim small">Used in the connect command and in the details you give SFTP users. Fill it in if players are outside your network, or if the machine is behind a router or a virtual machine's NAT.</p>
      </Card>
      <div className="split-row even">
        <Card title="MariaDB">
          <label className="field">{linux ? 'Folder with the MariaDB tools' : 'Folder with mariadbd.exe'}
            <span className="row"><input className="grow" value={form.mariadb_bin} onChange={set('mariadb_bin')} /><Button onClick={() => browse('mariadb_bin', { directory: true })}>Browse</Button></span></label>
          {!linux && <div><Button icon={Download} onClick={() => download('install_mariadb')}>Download MariaDB</Button></div>}
          <label className="field">Port<input type="number" min="1" max="65535" value={form.db_port} onChange={set('db_port')} /></label>
          {/* "new-password" stops browsers from filling a saved password in here. */}
          <label className="field">root password (empty unless you set one)<input type="password" autoComplete="new-password" value={form.db_password} onChange={set('db_password')} /></label>
        </Card>
        <Card title="FXServer">
          <label className="field">{linux ? "FXServer's run.sh" : 'FXServer.exe'}
            <span className="row"><input className="grow" value={form.fxserver} onChange={set('fxserver')} /><Button onClick={() => browse('fxserver', { filters: [{ name: 'FXServer', extensions: ['exe'] }] })}>Browse</Button></span></label>
          <div><Button icon={Download} onClick={() => download('install_fxserver')}>Download or update to the recommended build</Button></div>
        </Card>
      </div>
      <div ref={servers}>
      <Card title="Servers" action={<Button icon={FolderPlus} onClick={async () => { const f = await pick({ directory: true }); if (f) await addServer(f); }}>Add existing server folder</Button>}>
        {folders.loading && <SkeletonRows rows={3} />}
        {(folders.data ?? []).map((s) => (
          <div className="list-row" key={s.path}>
            <div className="grow"><b>{s.name}</b> {!s.listed && <Chip tone="warn">Not listed</Chip>}<small>{s.path}</small></div>
            {s.listed ? <Button variant="ghost" icon={X} onClick={() => unlist(s)}>Remove from list</Button> : <Button variant="ghost" icon={FolderPlus} onClick={() => addServer(s.path)}>Add to list</Button>}
            <Button variant="danger" icon={Trash2} onClick={() => erase(s)}>Delete</Button>
          </div>
        ))}
        {folders.data && !folders.data.length && <p className="dim">No servers yet.</p>}
        <label className="choice"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          <span><b>Keep a full backup when deleting</b><small>Files and database, so a listed server can be brought back under Backups.</small></span></label>
      </Card>
      </div>
    </Page>
  );
}
