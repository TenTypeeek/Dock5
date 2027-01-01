import { useState } from 'react';
import { Folder, Loader2 } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { Card, Page, Segmented } from '../ui.jsx';
import { TYPES, typeNote } from '../types.js';

const STEPS = [
  ['Dock5 sets up', 'Folder, database, FXServer (the server program) and txAdmin (its control panel).'],
  ['You register', 'One click, with the PIN filled in.'],
  ['txAdmin finishes', 'Enter your free license key from portal.cfx.re and pick a framework, the base for characters, jobs and money.'],
];

export default function NewServer() {
  const { createServer, register, go } = useApp();
  const [type, setType] = useState('live');
  const folder = useLoad(() => invoke('servers_dir'), []);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const ok = await createServer(name, type === 'dev');
    setBusy(false);
    if (ok) { go('home'); register(); }
  };
  return (
    <Page title="New server">
      <div className="split-row even">
        <Card title="Name it">
          <form className="stack" onSubmit={submit}>
            <label className="field">Server name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="My Roleplay" maxLength={48} required disabled={busy} /></label>
            <div className="field">Server type<Segmented options={TYPES} value={type} onChange={setType} /><small>{typeNote(type)}</small></div>
            <p className="dim small path"><Folder size={14} /> Created inside {folder.data}</p>
            <button type="submit" className="btn solid wide" disabled={busy}>{busy && <Loader2 size={16} className="spin" />}{busy ? 'Setting up…' : 'Create server'}</button>
          </form>
        </Card>
        <Card title="What happens next" tone="ink">
          <ol className="timeline">{STEPS.map(([title, text], i) => <li key={title}><b>{i + 1}</b><div><span>{title}</span><small>{text}</small></div></li>)}</ol>
          <button type="button" className="btn outline" onClick={() => go('learn')}>What do these words mean?</button>
        </Card>
      </div>
    </Page>
  );
}
