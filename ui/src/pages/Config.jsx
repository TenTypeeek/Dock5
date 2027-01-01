// server.cfg as a form.
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Eye, EyeOff, FileCog, Plus, RotateCw, Save, Trash2 } from 'lucide-react';
import { invoke, web } from '../api.js';
import { addResource, otherLine, others, parse, resources, serialize, toggleLine } from '../cfg.js';
import { useApp } from '../context.js';
import { Combo, Modal } from '../pickers.jsx';
import Select from '../Select.jsx';
import { Button, Card, Empty, Page } from '../ui.jsx';
import { SkeletonCard } from '../loading.jsx';

const choose = (list) => list.map(([value, label]) => ({ value, label }));

/** [key, label, kind, extra]. `select` takes its choices, `text` takes suggestions. */
const GAME = [
  ['sv_maxclients', 'Player slots', 'text', [{ value: '10', note: 'testing custom clothing' }, { value: '32' }, { value: '48', note: 'most without paying' }, { value: '64' }, { value: '128' }]],
  ['sv_enforceGameBuild', 'Game build', 'select', [['', 'Newest the server supports'], ['2189', '2189 Cayo Perico'], ['2372', '2372 Los Santos Tuners'], ['2545', '2545 The Contract'],
    ['2699', '2699 The Criminal Enterprises'], ['2802', '2802 Los Santos Drug Wars'], ['2944', '2944 San Andreas Mercenaries'], ['3095', '3095 The Chop Shop'], ['3258', '3258 Bottom Dollar Bounties'], ['3407', '3407 Agents of Sabotage']]],
  ['onesync', 'OneSync', 'select', [['', 'Not set here'], ['on', 'On'], ['legacy', 'Legacy'], ['off', 'Off']]],
  ['sv_scriptHookAllowed', 'ScriptHook mods', 'select', [['', 'Not set'], ['0', 'Blocked'], ['1', 'Allowed']]],
  ['sv_pureLevel', 'Modified game files', 'select', [['', 'Not set'], ['0', 'Allowed'], ['1', 'Only audio and graphics mods'], ['2', 'None']]],
  ['sv_endpointprivacy', 'Hide player IP addresses', 'select', [['', 'Not set'], ['true', 'Yes'], ['false', 'No']]],
];
/** What each setting does, in plain words. */
const HELP = {
  sv_maxclients: 'How many can play at once. Up to 48 is free, more needs Element Club. With 10 or fewer you can test custom clothing.',
  sv_enforceGameBuild: 'Which GTA update players load. Newer builds have newer cars and clothes. Your framework may ask for one.',
  onesync: 'Lets more than 32 players share the world. Leave it on.',
  sv_scriptHookAllowed: 'Whether players may run single player mods. Keep it blocked, or cheating is easy.',
  sv_pureLevel: 'How much players may change their own game files.',
  sv_endpointprivacy: 'Keeps player IP addresses out of public server information.',
  sv_licenseKey: 'The server does not start without it. Free at portal.cfx.re.',
  steam_webApiKey: 'Only needed if your server identifies players by Steam.',
  mysql_connection_string: 'Tells scripts where the database is. Leave it as txAdmin wrote it.',
};
const SECRETS = [
  ['sv_licenseKey', 'License key from portal.cfx.re'],
  ['steam_webApiKey', 'Steam web API key (optional)'],
  ['mysql_connection_string', 'Database connection'],
];

export default function Config() {
  const { server } = useApp();
  if (!server) return <Page title="Config"><Empty icon={FileCog} text="Create a server first." /></Page>;
  return <Editor key={server.path} />;
}

function Secret({ label, help, value, onChange }) {
  const [shown, setShown] = useState(false);
  return (
    <label className="field">{label}
      <span className="row nowrap-row">
        <input className="grow" type={shown ? 'text' : 'password'} autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="icon-btn" aria-label={shown ? `Hide ${label}` : `Show ${label}`} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={15} /> : <Eye size={15} />}</button>
      </span>
      <small>{help}</small>
    </label>
  );
}

function Editor() {
  const { server, status, call, toast, ask, go } = useApp();
  const [saved, setSaved] = useState(null); // the file as last read
  const [cfg, setCfg] = useState(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);

  const load = () => invoke('fm_read', { path: 'server.cfg' }).then((text) => { setSaved(text); setCfg(parse(text)); setError(''); }, (e) => setError(String(e)));
  useEffect(() => { load(); }, []);

  if (error) return <Page title="Config"><Empty icon={FileCog} text={error}><p className="dim small">The config file appears once txAdmin has set the server up.</p></Empty></Page>;
  if (!cfg) return <Page title="Config"><SkeletonCard rows={6} /></Page>;

  const dirty = serialize(cfg) !== serialize(parse(saved));
  const set = (key, value) => setCfg((c) => ({ ...c, values: { ...c.values, [key]: value } }));
  const setBody = (body) => setCfg((c) => ({ ...c, body }));
  const list = resources(cfg.body);
  const custom = others(cfg.body);

  const save = async () => {
    const now = await invoke('fm_read', { path: 'server.cfg' }).catch(() => null);
    if (now !== saved) {
      if (!(await ask('server.cfg was changed somewhere else since you opened this page, for example by txAdmin. Load the new version? Your changes here are dropped.', { confirm: 'Load it' }))) return;
      await load();
      return;
    }
    const next = serialize(cfg);
    // The previous version stays next to it.
    if (!(await call('fm_write', { path: 'server.cfg.bak', text: saved }))) return;
    if (!(await call('fm_write', { path: 'server.cfg', text: next }))) return;
    setSaved(next);
    setCfg(parse(next));
    toast(status.fxserver.running ? 'Saved. Restart the server to use it.' : 'Saved');
  };

  // The desktop window cannot open a browser tab, so the address is copied there instead.
  const openPortal = async () => {
    if (web) return window.open('https://portal.cfx.re', '_blank', 'noopener');
    try { await navigator.clipboard.writeText('https://portal.cfx.re'); toast('Address copied. Paste it into your browser.'); } catch { toast('Go to portal.cfx.re'); }
    return undefined;
  };

  const field = ([key, label, kind, extra]) => {
    const value = cfg.values[key] ?? '';
    if (kind === 'select') {
      const options = choose(extra);
      if (value && !extra.some(([v]) => v === value)) options.push({ value, label: value });
      return <div className="field" key={key}>{label}<Select label={label} value={value} onChange={(v) => set(key, v)} options={options} /><small>{HELP[key]}</small></div>;
    }
    return (
      <label className="field" key={key}>{label}
        {extra ? <Combo value={value} onChange={(v) => set(key, v)} suggestions={extra} /> : <input value={value} onChange={(e) => set(key, e.target.value)} />}
        <small>{HELP[key]}</small>
      </label>
    );
  };

  const move = (at, by) => {
    const a = list[at].index;
    const b = list[at + by].index;
    const body = [...cfg.body];
    [body[a], body[b]] = [body[b], body[a]];
    setBody(body);
  };

  return (
    <Page
      title="Config"
      toolbar={<>
        <span className="dim">server.cfg of {server.name}{dirty && ', not saved yet'}</span>
        <span className="grow" />
        <Button icon={FileCog} onClick={() => go('files')}>Edit as text in Files</Button>
        <Button icon={RotateCw} disabled={!dirty} onClick={() => setCfg(parse(saved))}>Undo changes</Button>
        <Button variant="solid" icon={Save} busyLabel="Saving" doneLabel="Saved" disabled={!dirty} onClick={save}>Save</Button>
      </>}
    >
      <div className="split-row even">
        <Card>
          <p className="small">The server list takes your name, description, tags, language, pictures and Discord link from the Cfx.re Portal.</p>
          <div><Button icon={ExternalLink} onClick={openPortal}>Open portal.cfx.re</Button></div>
        </Card>
        <div className="stack">
          <Card title="Game">{GAME.map(field)}</Card>
          <Card title="Keys and database" note="Keep these private">
            {SECRETS.map(([key, label]) => <Secret key={key} label={label} help={HELP[key]} value={cfg.values[key] ?? ''} onChange={(v) => set(key, v)} />)}
            <p className="dim small">Port {server.port} is set under Server settings.</p>
          </Card>
        </div>
      </div>

      <Card title="Resources" note="They start from top to bottom" action={<Button icon={Plus} onClick={() => setAdding(true)}>Add resource</Button>}>
        {list.map((r, i) => (
          <div className="list-row" key={`${r.index}-${r.name}`}>
            <label className="choice grow">
              <input type="checkbox" checked={r.on} onChange={(e) => setBody(cfg.body.map((line, n) => (n === r.index ? toggleLine(line, e.target.checked) : line)))} />
              <span><b>{r.name}</b>{!r.on && <small>Switched off</small>}</span>
            </label>
            <button type="button" className="icon-btn" aria-label={`Start ${r.name} earlier`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={15} /></button>
            <button type="button" className="icon-btn" aria-label={`Start ${r.name} later`} disabled={i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></button>
            <button type="button" className="icon-btn" aria-label={`Remove ${r.name}`} onClick={() => setBody(cfg.body.filter((_, n) => n !== r.index))}><Trash2 size={15} /></button>
          </div>
        ))}
        {!list.length && <p className="dim">No resources are started from this file.</p>}
      </Card>

      {custom.length > 0 && (
        <Card title="Framework and script settings" note="Every other value set in this file">
          <div className="settings-grid">
            {custom.map((o) => (
              <label className="field" key={o.index}>{o.name}
                {o.value === 'true' || o.value === 'false'
                  ? <Select label={o.name} value={o.value} options={choose([['true', 'true'], ['false', 'false']])} onChange={(v) => setBody(cfg.body.map((line, n) => (n === o.index ? otherLine(o, v) : line)))} />
                  : <input value={o.value} onChange={(e) => setBody(cfg.body.map((line, n) => (n === o.index ? otherLine(o, e.target.value) : line)))} />}
              </label>
            ))}
          </div>
        </Card>
      )}

      {adding && <AddResource listed={list.map((r) => r.name.toLowerCase())} close={() => setAdding(false)}
        add={(name) => { setBody(addResource(cfg.body, name)); setAdding(false); }} />}
    </Page>
  );
}

/** The resources folder's contents: categories in [brackets] and the resources inside them. */
async function installed(path = 'resources', depth = 0) {
  const entries = (await invoke('fm_list', { path })).filter((e) => e.dir);
  const found = await Promise.all(entries.map(async (e) => {
    if (!e.name.startsWith('[')) return [{ value: e.name, note: path.replace(/^resources\/?/, '') }];
    const inside = depth < 3 ? await installed(`${path}/${e.name}`, depth + 1).catch(() => []) : [];
    return [{ value: e.name, note: 'the whole group' }, ...inside];
  }));
  return found.flat();
}

function AddResource({ listed, add, close }) {
  const [all, setAll] = useState([]);
  const [name, setName] = useState('');
  useEffect(() => { installed().then(setAll, () => {}); }, []);
  return (
    <Modal title="Add a resource" note="Pick one from your resources folder, or type its name" close={close}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add(name.trim()); }}>
        <Combo autoFocus aria-label="Resource name" value={name} onChange={setName} suggestions={all.filter((r) => !listed.includes(r.value.toLowerCase()))} />
        <div className="row end"><button type="submit" className="btn solid" disabled={!name.trim()}>Add</button></div>
      </form>
    </Modal>
  );
}
