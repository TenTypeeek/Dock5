// Your own account, and for the owner, everyone else's.
import { useEffect, useState } from 'react';
import { Copy, Fingerprint, KeyRound, LogOut, Save, Trash2, UserPlus } from 'lucide-react';
import { auth, passkeyAdd, passkeysHere } from '../auth.js';
import { outcomes, useApp } from '../context.js';
import { Modal } from '../pickers.jsx';
import { Avatar, PictureInput } from '../SignIn.jsx';
import { Button, Card, Chip, Page } from '../ui.jsx';

export default function Account() {
  const { me, reloadMe, ask, toast } = useApp();
  const owner = !!me?.user?.owner;
  const [users, setUsers] = useState([]);
  const [fresh, setFresh] = useState(null);
  const [passwords, setPasswords] = useState({ old: '', password: '' });

  const loadUsers = () => auth('users').then(setUsers, (e) => toast(e, true));
  useEffect(() => { if (owner) loadUsers(); }, [owner]);
  if (!me?.user) return <Page title="Account" />;
  const user = me.user;

  /** Runs an account request, shows a failure, and lets the button know how it went. */
  const run = async (action, message) => {
    try {
      const result = await action();
      outcomes.ok += 1;
      if (message) toast(message);
      return result ?? true;
    } catch (e) {
      outcomes.failed += 1;
      toast(e, true);
      return undefined;
    }
  };
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it.', true); }
  };

  return (
    <Page title="Account">
      <div className="split-row even">
        <Card title="You" action={<Button icon={LogOut} onClick={async () => { await run(() => auth('logout')); location.assign('/'); }}>Sign out</Button>}>
          <div className="row">
            <PictureInput picture={user.picture} name={user.name} onError={(e) => toast(e, true)}
              onPick={async (picture) => { await run(() => auth('picture', { picture }), 'Picture saved'); reloadMe(); }} />
            <div className="grow"><b>{user.name}</b><small>{user.owner ? 'Owner' : 'User'}</small></div>
            {user.picture && <Button variant="ghost" onClick={async () => { await run(() => auth('picture', { picture: '' })); reloadMe(); }}>Remove picture</Button>}
          </div>
          <form className="stack" onSubmit={(e) => e.preventDefault()}>
            <input type="text" autoComplete="username" value={user.name} readOnly hidden />
            <label className="field">Current password<input type="password" autoComplete="current-password" value={passwords.old} onChange={(e) => setPasswords({ ...passwords, old: e.target.value })} /></label>
            <label className="field">New password, at least 10 characters<input type="password" autoComplete="new-password" value={passwords.password} onChange={(e) => setPasswords({ ...passwords, password: e.target.value })} /></label>
            <div><Button icon={Save} disabled={!passwords.old || passwords.password.length < 10} onClick={async () => {
              if (await run(() => auth('password', passwords), 'Password changed. Other sign-ins were ended.')) setPasswords({ old: '', password: '' });
            }}>Change password</Button></div>
          </form>
        </Card>

        <Card title="Passkeys" note="Sign in with Windows Hello, your phone or a security key">
          {user.passkeys.map((key) => (
            <div className="list-row" key={key.id}>
              <Fingerprint size={17} /><span className="grow">{key.label}</span>
              <Button variant="danger" icon={Trash2} aria-label={`Remove ${key.label}`} onClick={async () => {
                if (!(await ask(`Remove the passkey "${key.label}"? It stops working at once.`, { confirm: 'Remove' }))) return;
                await run(() => auth('passkey_remove', { id: key.id }));
                reloadMe();
              }} />
            </div>
          ))}
          {!user.passkeys.length && <p className="dim">No passkeys yet.</p>}
          {me.passkeys && passkeysHere() ? (
            <div><Button variant="solid" icon={Fingerprint} onClick={async () => {
              const label = await ask('Name this passkey, so you know which device it is', { input: '', suggestions: ['This PC', 'Laptop', 'Phone', 'Security key'], confirm: 'Continue' });
              if (label === null) return;
              try {
                if (await passkeyAdd(user.name, label)) { outcomes.ok += 1; toast('Passkey added'); reloadMe(); }
              } catch (e) {
                outcomes.failed += 1;
                toast(e, true);
              }
            }}>Add a passkey</Button></div>
          ) : <p className="small">Passkeys need the panel to be on a domain name with HTTPS. An IP address is not enough.</p>}
        </Card>
      </div>

      {owner && (
        <Card title="Users" note="They sign in with the name and password Dock5 makes up" action={
          <Button variant="solid" icon={UserPlus} onClick={async () => {
            if (!(await ask('Add a user? They can do everything in Dock5 except manage accounts, including changing server files.', { confirm: 'Add user' }))) return;
            const login = await run(() => auth('user_add'));
            if (login) { setFresh(login); loadUsers(); }
          }}>Add user</Button>
        }>
          {users.map((u) => (
            <div className="list-row" key={u.name}>
              <Avatar user={u} />
              <div className="grow"><b>{u.name}</b> {u.owner && <Chip>Owner</Chip>}<small>{u.passkeys ? `${u.passkeys} passkey(s)` : 'Password only'}</small></div>
              {!u.owner && <>
                <Button variant="ghost" icon={KeyRound} onClick={async () => {
                  if (!(await ask(`Give ${u.name} a new password? Their old password and passkeys stop working at once.`, { confirm: 'New password' }))) return;
                  const login = await run(() => auth('user_reset', { name: u.name }));
                  if (login) { setFresh(login); loadUsers(); }
                }}>New password</Button>
                <Button variant="danger" icon={Trash2} aria-label={`Remove ${u.name}`} onClick={async () => {
                  if (!(await ask(`Remove ${u.name}? They are signed out at once.`, { confirm: 'Remove' }))) return;
                  await run(() => auth('user_remove', { name: u.name }));
                  loadUsers();
                }} />
              </>}
            </div>
          ))}
        </Card>
      )}

      {fresh && (
        <Modal title="Send these to your user" note="The password is not shown again" close={() => setFresh(null)}>
          {[['Address', location.origin], ['Username', fresh.name], ['Password', fresh.password]].map(([label, value]) => (
            <div className="credential" key={label}><span className="dim">{label}</span><code>{value}</code>
              <Button variant="ghost" icon={Copy} aria-label={`Copy ${label}`} onClick={() => copy(value)} /></div>
          ))}
        </Modal>
      )}
    </Page>
  );
}
