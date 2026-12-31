import { useRef } from 'react';
import { ImagePlus } from 'lucide-react';
import { useApp } from './context.js';

/** The server's own icon, or its initials. */
export function Logo({ profile, size = 56 }) {
  return (
    <span className="server-logo" style={{ width: size, height: size, fontSize: size * 0.36 }}>
      {profile?.logo ? <img src={profile.logo} alt="" /> : (profile?.name ?? '?').slice(0, 2).toUpperCase()}
    </span>
  );
}

/** A logo that can be replaced. FiveM icons are 96x96 PNGs, so the picture is cropped and resized here. */
export function LogoPicker({ profile, size }) {
  const { call, toast, refreshProfiles } = useApp();
  const input = useRef(null);
  const upload = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const image = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const side = Math.min(image.width, image.height);
      canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 96, 96);
      if (await call('upload_logo', { data: canvas.toDataURL('image/png').split(',')[1] })) {
        toast('Logo saved. The game server shows it after its next restart.');
        refreshProfiles();
      }
    } catch {
      toast('That file is not an image.', true);
    }
  };
  return (
    <button type="button" className="logo-picker" title="Change logo" onClick={() => input.current.click()}>
      <Logo profile={profile} size={size} />
      <span><ImagePlus size={20} /></span>
      <input ref={input} type="file" accept="image/*" hidden onChange={upload} />
    </button>
  );
}
