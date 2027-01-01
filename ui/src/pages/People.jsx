// The owner's side of Account: who may sign in and what each of them may do.
import { useEffect, useState } from 'react';
import { Copy, KeyRound, Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import { auth } from '../auth.js';
import { outcomes, useApp } from '../context.js';
import { PermissionPicker, PERMISSIONS } from '../permissions.jsx';
import { Modal } from '../pickers.jsx';
import Select from '../Select.jsx';
import { Avatar } from '../SignIn.jsx';
import { Button, Card, Chip } from '../ui.jsx';

const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

export default function People() {
  const { ask, toast } = useApp();
  const [users, setUsers] = useState([]);
  const [roles, setRoles] = useState([]);
  const [fresh, setFresh] = useState(null);
  const [person, setPerson] = useState(null); // 'new', or the user being edited
  const [preset, setPreset] = useState(null); // 'new', or the preset being edited

  const load = () => Promise.all([auth('users'), auth('roles')]).then(([u, r]) => { setUsers(u); setRoles(r); }, (e) => toast(e, true));
  useEffect(() => { load(); }, []);

  /** Runs an account request, shows a failure, and lets the button know how it went. */
  const run = async (action) => {
    try {
      const result = await action();
      outcomes.ok += 1;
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
    <>
      <Card title="Users" note="They sign in with the name and password Dock5 makes up" action={<Button variant="solid" icon={UserPlus} onClick={() => setPerson('new')}>Add user</Button>}>
        {users.map((u) => (
          <div className="list-row" key={u.name}>
            <Avatar user={{ ...u, name: u.display || u.name }} />
            <div className="grow"><b>{u.display || u.name}</b> <Chip>{u.owner ? 'Owner' : u.role || 'Custom'}</Chip>
              <small>{u.display ? `${u.name} · ` : ''}{u.owner ? 'Everything' : `${u.permissions.length} of ${PERMISSIONS.length} permissions`} · {u.passkeys ? `${u.passkeys} passkey(s)` : 'password only'}</small></div>
            {!u.owner && <>
              <Button variant="ghost" icon={Pencil} onClick={() => setPerson(u)}>Permissions</Button>
              <Button variant="ghost" icon={KeyRound} onClick={async () => {
                if (!(await ask(`Give ${u.name} a new password? Their old password and passkeys stop working at once.`, { confirm: 'New password' }))) return;
                const login = await run(() => auth('user_reset', { name: u.name }));
                if (login) { setFresh(login); load(); }
              }}>New password</Button>
              <Button variant="danger" icon={Trash2} aria-label={`Remove ${u.name}`} onClick={async () => {
                if (!(await ask(`Remove ${u.name}? They are signed out at once.`, { confirm: 'Remove' }))) return;
                await run(() => auth('user_remove', { name: u.name }));
                load();
              }} />
            </>}
          </div>
        ))}
      </Card>

      <Card title="Presets" note="Named sets of permissions. Changing one changes everyone who has it." action={<Button icon={Plus} onClick={() => setPreset('new')}>New preset</Button>}>
        {roles.map((r) => (
          <div className="list-row" key={r.name}>
            <div className="grow"><b>{r.name}</b><small>{r.permissions.map((id) => PERMISSIONS.find((p) => p[0] === id)?.[1]).filter(Boolean).join(', ') || 'Nothing yet'}</small></div>
            <Button variant="ghost" icon={Pencil} onClick={() => setPreset(r)}>Edit</Button>
            <Button variant="danger" icon={Trash2} aria-label={`Delete the ${r.name} preset`} onClick={async () => {
              if (!(await ask(`Delete the preset ${r.name}? People who have it keep the same permissions.`, { confirm: 'Delete' }))) return;
              await run(() => auth('role_remove', { name: r.name }));
              load();
            }} />
          </div>
        ))}
        {!roles.length && <p className="dim">No presets. Make one, such as Developer or Manager.</p>}
      </Card>

      {person && <Person user={person === 'new' ? null : person} roles={roles} run={run} close={() => setPerson(null)}
        done={(login) => { setPerson(null); if (login?.password) setFresh(login); load(); }} />}
      {preset && <Preset role={preset === 'new' ? null : preset} run={run} close={() => setPreset(null)} done={() => { setPreset(null); load(); }} />}
      {fresh && (
        <Modal title="Send these to your user" note="The password is not shown again" close={() => setFresh(null)}>
          {[['Address', location.origin], ['Username', fresh.name], ['Password', fresh.password]].map(([label, value]) => (
            <div className="credential" key={label}><span className="dim">{label}</span><code>{value}</code>
              <Button variant="ghost" icon={Copy} aria-label={`Copy ${label}`} onClick={() => copy(value)} /></div>
          ))}
        </Modal>
      )}
    </>
  );
}

/** Adding someone, or changing what they may do: a preset, or their own set of boxes. */
function Person({ user, roles, run, close, done }) {
  const start = user ? { role: user.role, permissions: user.permissions } : { role: roles[0]?.name ?? '', permissions: roles[0]?.permissions ?? [] };
  const [role, setRole] = useState(start.role);
  const [permissions, setPermissions] = useState(start.permissions);
  const choose = (name) => {
    setRole(name);
    const found = roles.find((r) => r.name === name);
    if (found) setPermissions(found.permissions);
  };
  // Touching a box makes it this person's own set.
  const change = (next) => {
    setPermissions(next);
    setRole(roles.find((r) => same(r.permissions, next))?.name ?? '');
  };

  return (
    <Modal title={user ? `What ${user.display || user.name} may do` : 'Add a user'} note={user ? 'Takes effect at once' : 'Dock5 makes up the name and password'} close={close} wide>
      <div className="field">Preset
        <Select label="Preset" value={role} onChange={choose} options={[...roles.map((r) => ({ value: r.name, label: r.name })), { value: '', label: 'Custom' }]} /></div>
      <PermissionPicker value={permissions} onChange={change} />
      <p className="dim small">Dock5 settings and user accounts are always yours alone.</p>
      <div className="row end">
        <Button onClick={close}>Cancel</Button>
        <Button variant="solid" icon={user ? Pencil : UserPlus} onClick={async () => {
          const result = await run(() => (user ? auth('user_update', { name: user.name, role, permissions }) : auth('user_add', { role, permissions })));
          if (result) done(result);
        }}>{user ? 'Save' : 'Create user'}</Button>
      </div>
    </Modal>
  );
}

function Preset({ role, run, close, done }) {
  const [name, setName] = useState(role?.name ?? '');
  const [permissions, setPermissions] = useState(role?.permissions ?? []);
  return (
    <Modal title={role ? `Edit ${role.name}` : 'New preset'} close={close} wide>
      <label className="field">Name<input value={name} maxLength={32} placeholder="Developer" onChange={(e) => setName(e.target.value)} /></label>
      <PermissionPicker value={permissions} onChange={setPermissions} />
      <div className="row end">
        <Button onClick={close}>Cancel</Button>
        <Button variant="solid" disabled={!name.trim()} onClick={async () => {
          if (await run(() => auth('role_save', { name: name.trim(), old: role?.name ?? '', permissions }))) done();
        }}>Save preset</Button>
      </div>
    </Modal>
  );
}
