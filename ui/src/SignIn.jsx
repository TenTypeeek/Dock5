// The first thing the web panel shows: claim it with the setup key, or sign in.
import { useEffect, useRef, useState } from 'react';
import { Fingerprint, ImagePlus } from 'lucide-react';
import { auth, passkeySignIn, passkeysHere, squarePicture } from './auth.js';
import Mark from './Mark.jsx';

export function Avatar({ user, size = 28 }) {
  return (
    <span className="user-avatar" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {user?.picture ? <img src={user.picture} alt="" /> : (user?.name || '?').slice(0, 1).toUpperCase()}
    </span>
  );
}

export function PictureInput({ picture, name, onPick, onError, size = 72 }) {
  const input = useRef(null);
  return (
    <button type="button" className="picture-input" title="Choose a picture" onClick={() => input.current.click()}>
      <Avatar user={{ picture, name }} size={size} />
      <span><ImagePlus size={18} /></span>
      <input ref={input} type="file" accept="image/*" hidden onChange={async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        try { onPick(await squarePicture(file)); } catch { onError?.('That file is not an image.'); }
      }} />
    </button>
  );
}

export default function SignIn({ done }) {
  const [state, setState] = useState(null);
  const [form, setForm] = useState({ key: '', name: '', password: '', picture: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { auth('state').then(setState, (e) => setError(String(e))); }, []);
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  const run = async (action) => {
    setBusy(true);
    setError('');
    try {
      if ((await action()) !== false) done();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const setup = state?.setup;

  return (
    <div className="overlay">
      <form className="sheet" onSubmit={(e) => { e.preventDefault(); run(() => auth(setup ? 'setup' : 'login', form)); }}>
        <Mark size="big" />
        <h2>{setup ? 'Create the owner account' : 'Sign in to Dock5'}</h2>
        {setup && (
          <>
            <p className="dim small">The setup key is shown at the end of the install. It is only asked for this once.</p>
            <PictureInput picture={form.picture} name={form.name} onPick={(picture) => setForm((f) => ({ ...f, picture }))} onError={setError} />
            <small>Picture, if you want one</small>
            <label className="field">Setup key<input type="password" autoComplete="off" value={form.key} onChange={set('key')} required /></label>
          </>
        )}
        <label className="field">Username<input autoComplete="username" value={form.name} onChange={set('name')} minLength={3} maxLength={32} required autoFocus /></label>
        <label className="field">{setup ? 'Password, at least 10 characters' : 'Password'}
          <input type="password" autoComplete={setup ? 'new-password' : 'current-password'} value={form.password} onChange={set('password')} minLength={setup ? 10 : undefined} required /></label>
        {error && <p className="warning" role="alert">{error}</p>}
        <button type="submit" className="btn solid wide" disabled={busy || !state}>{setup ? 'Create account' : 'Sign in'}</button>
        {!setup && state?.passkeys && passkeysHere() && (
          <button type="button" className="btn outline wide" disabled={busy} onClick={() => run(passkeySignIn)}><Fingerprint size={17} />Sign in with a passkey</button>
        )}
      </form>
    </div>
  );
}
