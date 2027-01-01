// How Dock5 looks and what it calls you. These are yours, not the server's.
import { useState } from 'react';
import { Save } from 'lucide-react';
import { web } from '../api.js';
import { auth } from '../auth.js';
import { outcomes, useApp } from '../context.js';
import { PictureInput } from '../SignIn.jsx';
import { Button, Card, Page, Segmented } from '../ui.jsx';

export const FONTS = [['allo', 'Allo'], ['inter', 'Inter'], ['system', 'System']];

export default function Preferences() {
  const { profile, saveProfile, font, setFont, theme, setTheme, toast } = useApp();
  const [name, setName] = useState(profile.display ?? '');

  const keep = async (change, message) => {
    try {
      await saveProfile(change);
      outcomes.ok += 1;
      toast(message);
    } catch (e) {
      outcomes.failed += 1;
      toast(e, true);
    }
  };

  return (
    <Page title="App settings">
      <div className="split-row even">
        <Card title="Appearance">
          <div className="field">Font<div><Segmented value={font} onChange={setFont} options={FONTS.map(([value, label]) => ({ value, label }))} /></div></div>
          <div className="field">Theme<div><Segmented value={theme} onChange={setTheme} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} /></div></div>
          <p className="dim small">Kept in this {web ? 'browser' : 'app'}.</p>
        </Card>
        <Card title="You">
          <div className="row">
            <PictureInput picture={profile.picture} name={name || profile.name} onError={(e) => toast(e, true)} onPick={(picture) => keep({ picture }, 'Picture saved')} />
            {profile.picture && <Button variant="ghost" onClick={() => keep({ picture: '' }, 'Picture removed')}>Remove picture</Button>}
          </div>
          <form className="stack" onSubmit={(e) => e.preventDefault()}>
            <label className="field">Display name<input value={name} maxLength={32} placeholder={profile.name} onChange={(e) => setName(e.target.value)} /></label>
            <div><Button variant="solid" icon={Save} disabled={name.trim() === (profile.display ?? '')} onClick={() => keep({ display: name.trim() }, 'Name saved')}>Save name</Button></div>
          </form>
          {web && <p className="dim small">Your username, password and passkeys are under Account.</p>}
        </Card>
      </div>
    </Page>
  );
}
