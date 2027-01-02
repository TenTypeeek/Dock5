import { useEffect, useState } from 'react';
import { Save, Shuffle, Trash2 } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { useUnsaved } from '../unsaved.js';
import { Bone } from '../loading.jsx';
import Select from '../Select.jsx';
import { LogoPicker } from '../ServerLogo.jsx';
import { Button, Card, Chip, Empty, Page, Segmented } from '../ui.jsx';
import { TYPES, typeNote } from '../types.js';
import { showServers } from './Settings.jsx';
import FullBackups from './FullBackups.jsx';

const fields = (s) => ({ name: s.name, build: s.build ?? '', port: s.port, txa_port: s.txa_port, max_slots: s.max_slots ?? 0, autostart: !!s.autostart, restart_on_crash: !!s.restart_on_crash,
  timezone: s.timezone ?? '', cache_hour: s.cache_hour ?? -1,
  presence: { off: false, text: '', app_id: '', image: '', button: '', link: '', ...s.presence } });

export default function ServerSettings() {
  const { server } = useApp();
  if (!server) return <Page title="Server settings"><Empty icon={Save} text="Create a server first." /></Page>;
  // Keyed, so switching servers starts from that server's own values.
  return <Form key={server.path} server={server} />;
}

function Form({ server }) {
  const { profiles, status, call, ask, toast, reload, refreshProfiles, helpPorts, go, owner } = useApp();
  const [form, setForm] = useState(() => fields(server));
  const builds = useLoad(() => invoke('fx_builds'), []);
  const running = !!status.fxserver.running;
  // Ports can also change from elsewhere, such as the New ports button.
  useEffect(() => setForm(fields(server)), [server.port, server.txa_port]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const number = (v) => Math.max(0, Math.min(65535, Number(v) || 0));
  const zones = ['', ...(Intl.supportedValuesOf?.('timeZone') ?? ['UTC', 'Europe/London', 'Europe/Prague', 'America/New_York'])];
  const changes = { ...form, port: number(form.port), txa_port: number(form.txa_port), max_slots: number(form.max_slots) };
  const before = fields(server);
  const changed = Object.keys(before).some((k) => JSON.stringify(before[k]) !== JSON.stringify(changes[k]));
  useUnsaved(changed ? `${server.name}'s settings` : '');
  const presenceChanged = JSON.stringify(before.presence) !== JSON.stringify(changes.presence);
  const presence = (key, value) => setForm((f) => ({ ...f, presence: { ...f.presence, [key]: value } }));
  const needsRestart = ['build', 'port', 'txa_port', 'max_slots', 'timezone'].some((k) => before[k] !== changes[k]);

  const switchType = async (type) => {
    const dev = type === 'dev';
    if (dev === !!server.dev) return;
    const note = dev ? 'It will run with 10 player slots. Your current number is remembered.' : 'It gets its earlier number of slots back. Custom clothing then needs Element Club if that is more than 10.';
    if (!(await ask(`Switch ${server.name} to ${dev ? 'development' : 'production'}? ${note}${running ? ' The server restarts, so players are disconnected.' : ''}`, { confirm: 'Switch' }))) return;
    if (await call('set_dev', { dev })) {
      const next = (await reload()).servers.find((s) => s.path === server.path);
      // Switching type changes the slot limit; other edits are kept.
      if (next) setForm((f) => ({ ...f, max_slots: next.max_slots ?? 0 }));
      refreshProfiles();
    }
  };

  const apply = async () => {
    if (running && needsRestart && !(await ask('This restarts the server, so players are disconnected.', { confirm: 'Save and restart' }))) return;
    const restarted = await call('server_save', { path: server.path, changes });
    if (restarted === undefined) return;
    const next = (await reload()).servers.find((s) => s.path === server.path);
    // As saved, which may differ from what was typed, such as a trimmed name.
    if (next) setForm(fields(next));
    refreshProfiles();
    toast(running && needsRestart ? 'Saved and restarted' : running && presenceChanged ? 'Saved. Restart the server to change the Discord status.' : 'Saved');
    if (before.port !== changes.port || before.txa_port !== changes.txa_port) helpPorts();
  };

  return (
    <Page
      title="Server settings"
      chip={<Chip><i className={`live ${running ? 'on' : ''}`} />{server.name}</Chip>}
      toolbar={<><span className="grow" /><Button variant="solid" icon={Save} disabled={!changed} onClick={apply}>{running && needsRestart ? 'Save and restart' : 'Save changes'}</Button></>}
    >
      <div className="split-row even">
        <Card title="General">
          <div className="row"><LogoPicker profile={profiles.find((p) => p.path === server.path) ?? server} size={72} /><span className="dim small">Click to upload a logo.</span></div>
          <label className="field">Name<input value={form.name} maxLength={48} onChange={set('name')} /></label>
          <label className="choice"><input type="checkbox" checked={form.autostart} onChange={(e) => setForm((f) => ({ ...f, autostart: e.target.checked }))} />
            <span><b>Start with Dock5</b><small>Starts this server whenever Dock5 or its service starts.</small></span></label>
          <label className="choice"><input type="checkbox" checked={form.restart_on_crash} onChange={(e) => setForm((f) => ({ ...f, restart_on_crash: e.target.checked }))} />
            <span><b>Restart after a crash</b><small>Starts it again if it stops without being stopped from Dock5. After 3 tries in 10 minutes it is left off.</small></span></label>
        </Card>
        <Card title="Server type">
          <Segmented options={TYPES} value={server.dev ? 'dev' : 'live'} onChange={switchType} />
          <p className="dim small">{typeNote(server.dev ? 'dev' : 'live')}</p>
        </Card>
        <Card title="FXServer version">
          {builds.loading ? <Bone h={42} r={14} /> : (
            <div className="field">Version this server runs
              <Select
                label="FXServer version"
                value={form.build}
                onChange={(build) => setForm((f) => ({ ...f, build }))}
                options={[
                  { value: '', label: 'The one chosen in Dock5 settings' },
                  ...(form.build && !builds.data?.some((b) => String(b.build) === form.build) ? [{ value: form.build, label: form.build }] : []),
                  ...(builds.data ?? []).map((b) => ({ value: String(b.build), label: String(b.build), note: b.downloaded ? 'Downloaded' : '' })),
                ]}
              />
            </div>
          )}
          {builds.error && <p className="warning">{builds.error}</p>}
          <p className="dim small">A version you have not used yet is downloaded when you save. Each server can run a different one.</p>
        </Card>
        <Card title="Ports" note="New ports have to be opened in your firewall and SSH tunnel" action={<Button variant="ghost" icon={Shuffle} onClick={() => setForm((f) => ({ ...f, port: 30200 + Math.floor(Math.random() * 800), txa_port: 40200 + Math.floor(Math.random() * 800) }))}>Random</Button>}>
          <label className="field">Game port (players)<input type="number" min="1024" max="65535" value={form.port} onChange={set('port')} /></label>
          <label className="field">txAdmin port<input type="number" min="1024" max="65535" value={form.txa_port} onChange={set('txa_port')} /></label>
          <p className="dim small">After a change, update firewall rules and SSH tunnels that used the old ports.</p>
          <div><Button onClick={() => helpPorts()}>Show the commands</Button></div>
        </Card>
        <Card title="Discord status" note="What players' Discord profiles show while they are on this server">
          <label className="choice"><input type="checkbox" checked={!form.presence.off} onChange={(e) => presence('off', !e.target.checked)} />
            <span><b>Show a status</b><small>Left empty, it says “Playing on {server.name} | Powered by Dock5” with Dock5’s logo and a button to get Dock5. Dock5 adds a small resource, dock5_presence, to do this.</small></span></label>
          {!form.presence.off && <>
            <label className="field">Text<input value={form.presence.text} maxLength={128} placeholder={`Playing on ${server.name} | Powered by Dock5`} onChange={(e) => presence('text', e.target.value)} /></label>
            <label className="field">Button label<input value={form.presence.button} maxLength={31} placeholder="Join our Discord" onChange={(e) => presence('button', e.target.value)} /></label>
            <label className="field">Button link<input value={form.presence.link} maxLength={256} placeholder="https://discord.gg/yourserver" onChange={(e) => presence('link', e.target.value)} /></label>
            <label className="field">Your Discord application ID (for your own name and picture)<input value={form.presence.app_id} inputMode="numeric" maxLength={25} onChange={(e) => presence('app_id', e.target.value.replace(/\D/g, ''))} /></label>
            <label className="field">Picture name in that application<input value={form.presence.image} maxLength={64} onChange={(e) => presence('image', e.target.value)} /></label>
            <p className="dim small">Once you fill anything in, only what you filled in shows. If another resource already sets a status, turn one of them off.</p>
          </>}
        </Card>
        <Card title="Time zone">
          <div className="field">Time zone txAdmin runs in, for its scheduled restarts and logs
            <Select label="Time zone" value={form.timezone} onChange={(timezone) => setForm((f) => ({ ...f, timezone }))} options={zones.map((z) => ({ value: z, label: z || 'Same as the machine' }))} /></div>
          <p className="dim small">Restarts a running server when saved.</p>
        </Card>
        <Card title="Server cache">
          <div className="field">Clear it every day at
            <Select label="Clear the cache at" value={String(form.cache_hour)} onChange={(h) => setForm((f) => ({ ...f, cache_hour: Number(h) }))}
              options={[{ value: '-1', label: 'Never' }, ...Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))]} /></div>
          <p className="dim small">Uses the machine’s own clock. A running server is restarted to do it, so players are disconnected.</p>
          <div><Button busyLabel="Clearing" doneLabel="Cleared" onClick={async () => {
            if (!(await ask(`Clear the cache of ${server.name} now?${running ? ' It restarts, so players are disconnected.' : ''}`, { confirm: 'Clear cache' }))) return;
            if (await call('clear_cache')) toast('Cache cleared');
          }}>Clear now</Button></div>
        </Card>
        {owner && <FullBackups server={server} />}
        {owner && <Card title="Remove or delete">
          <p className="dim small">Taking a server off the list keeps its files. Deleting it is done from the same place, under Dock5 settings.</p>
          <div><Button icon={Trash2} onClick={() => { showServers(); go('settings'); }}>Go to remove or delete</Button></div>
        </Card>}
        <Card title="Limits">
          <div className="field">Most player slots txAdmin may allow
            <div className="presets">
              {[0, 32, 48, 64, 128, 256, 512].map((n) => (
                <button type="button" key={n} aria-pressed={Number(form.max_slots) === n} onClick={() => setForm((f) => ({ ...f, max_slots: n }))}>{n || 'No limit'}</button>
              ))}
              <input type="number" min="0" max="2048" aria-label="Other slot limit" value={form.max_slots} onChange={set('max_slots')} />
            </div>
          </div>
          <p className="dim small">The slot count itself, the hostname and everything else in the game are set in txAdmin.</p>
          <p className="dim small path">Folder: {server.path}<br />Database: {server.db || 'none'}</p>
        </Card>
      </div>
    </Page>
  );
}
