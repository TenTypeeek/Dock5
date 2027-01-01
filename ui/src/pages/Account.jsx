// Your own account, and for the owner, everyone else's.
import { useState } from 'react';
import { Fingerprint, LogOut, Save, Trash2 } from 'lucide-react';
import { auth, passkeyAdd, passkeysHere } from '../auth.js';
import { outcomes, useApp } from '../context.js';
import { PictureInput } from '../SignIn.jsx';
import People from './People.jsx';
import { Button, Card, Page } from '../ui.jsx';

export default function Account() {
  const { me, reloadMe, ask, toast } = useApp();
  const owner = !!me?.user?.owner;
  const [passwords, setPasswords] = useState({ old: '', password: '' });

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

      {owner && <People />}
    </Page>
  );
}
