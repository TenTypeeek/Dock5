import { useState } from 'react';
import { Modal, ServerTree } from '../pickers.jsx';
import { Copy, FolderOpen, KeyRound, TriangleAlert, UserPlus, Trash2 } from 'lucide-react';
import { invoke, web } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { Button, Card, Chip } from '../ui.jsx';
import { SkeletonCard } from '../loading.jsx';

export default function Access() {
  const { server, call, ask, toast, save } = useApp();
  const info = useLoad(() => invoke('sftp_info'), [server?.path]);
  // A password is shown once, right after it is made.
  const [fresh, setFresh] = useState(null);
  const [adding, setAdding] = useState(false);
  const found = useLoad(() => invoke('address'), []);
  // Your own WinSCP goes the way this page did (maybe an SSH tunnel). Other people need the machine's address.
  const own = web ? location.hostname : '127.0.0.1';
  const host = info.data?.public ? found.data?.address ?? own : own;

    const { port = 2022, users = [], problem } = info.data ?? {};

  if (info.loading) return <div className="split-row even"><SkeletonCard rows={3} /><SkeletonCard rows={5} /></div>;

  const openWinScp = async () => {
    if (!web) return call('winscp_open');
    const login = await call('sftp_login');
    if (!login) return undefined;
    // The link type WinSCP registers on the computer running this browser.
    location.href = `winscp-sftp://${login.name}:${login.password}@${own}:${login.port}/${login.folder}`;
    toast('Opening WinSCP. If nothing happens, install WinSCP on this computer.');
    return undefined;
  };
  const copy = async (label, value) => {
    try { await navigator.clipboard.writeText(value); toast(`${label} copied`); } catch { toast('Select the text and copy it.', true); }
  };
  return (
    <div className="stack">
      <div className="row"><Chip>{server.name} · SFTP port {port}</Chip><span className="grow" /><Button variant="solid" icon={FolderOpen} onClick={openWinScp}>Open in WinSCP</Button></div>
      {problem && <Card className="notice"><TriangleAlert size={17} />{problem}</Card>}
      {fresh && (
        <Card title="Send these to your user" note="The password is not shown again" tone="ink">
          {[['Host', host], ['Port', String(port)], ['Username', fresh.name], ['Password', fresh.password]].map(([label, value]) => (
            <div className="credential" key={label}><span className="dim">{label}</span><code>{value}</code>
              <Button variant="ghost" icon={Copy} aria-label={`Copy ${label}`} onClick={() => copy(label, value)} /></div>
          ))}
        </Card>
      )}
      <div className="split-row even">
          <Card title="Users" note="Accounts exist only inside Dock5" action={<Button variant="solid" icon={UserPlus} onClick={() => setAdding(true)}>Add user</Button>}>
            {users.map((u) => (
              <div className="list-row" key={u.name}>
                <div className="grow"><b>{u.name}</b> <Chip>{u.write ? 'Read and write' : 'Read only'}</Chip>
                  <small>{u.grants.map((g) => g || 'Everything').join(', ')}</small></div>
                <Button variant="ghost" icon={KeyRound} onClick={async () => {
                  if (!(await ask(`Give ${u.name} a new password? The old one stops working at once.`, { confirm: 'New password' }))) return;
                  const login = await call('sftp_reset', { name: u.name });
                  if (login) setFresh(login);
                }}>New password</Button>
                <Button variant="danger" icon={Trash2} aria-label={`Delete ${u.name}`} onClick={async () => {
                  if (!(await ask(`Delete ${u.name}? They are disconnected at once.`, { confirm: 'Delete' }))) return;
                  if (await call('sftp_remove', { name: u.name })) info.reload();
                }} />
              </div>
            ))}
            {!users.length && <p className="dim">Nobody else has access to this server.</p>}
          </Card>
          <Card title="Connection">
            <label className="choice">
              <input type="checkbox" checked={!!info.data?.public} onChange={async (e) => { await save({ sftp_public: e.target.checked }); info.reload(); }} />
              <span><b>Let other computers connect</b><small>Also open port {port} in your firewall.</small></span>
            </label>
            {web && !info.data?.public && <p className="dim small">Only reachable through SSH for now. Add -L {port}:127.0.0.1:{port} to your tunnel.</p>}
          </Card>
      </div>
      {adding && <AddUser close={() => setAdding(false)} added={(login) => { setAdding(false); setFresh(login); info.reload(); }} />}
    </div>
  );
}

function AddUser({ close, added }) {
  const { call } = useApp();
  const [picked, setPicked] = useState(['resources']);
  const [write, setWrite] = useState(true);
  return (
    <Modal title="Add a user" note="Dock5 makes up the name and password" close={close}>
      <div className="field">What they can open
        <ServerTree picked={picked} setPicked={setPicked} />
      </div>
      <p className="dim small">{picked.length ? `Access to: ${picked.map((p) => (p === '/' ? 'everything' : p)).join(', ')}` : 'Tick at least one folder or file.'}</p>
      {picked.some((p) => p === '/' || p === 'server.cfg') && <p className="warning">server.cfg holds your license key and database password.</p>}
      <label className="choice">
        <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
        <span><b>Can change files</b><small>Off means they can only download.</small></span>
      </label>
      {write && <p className="warning"><TriangleAlert size={15} /> Anyone who can change a resource can run code on your server. Folder limits only hold against people you would trust with that, or who can only read.</p>}
      <div className="row end">
        <Button onClick={close}>Cancel</Button>
        <Button variant="solid" icon={UserPlus} busyLabel="Creating" disabled={!picked.length} onClick={async () => {
          const login = await call('sftp_add', { grants: picked, write });
          if (login) added(login);
        }}>Create user</Button>
      </div>
    </Modal>
  );
}
