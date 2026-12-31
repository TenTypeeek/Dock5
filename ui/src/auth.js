// Accounts and passkeys on the web panel. The desktop app has neither.

export async function auth(cmd, body = {}) {
  const response = await fetch(`/auth/${cmd}`, { method: 'POST', headers: { 'X-Dock5': '1' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw data.error;
  return data;
}

const encode = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const decode = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

export const passkeysHere = () => !!window.PublicKeyCredential && window.isSecureContext;

/** A cancelled passkey window is not a failure worth shouting about. */
const cancelled = (error) => error?.name === 'NotAllowedError' || error?.name === 'AbortError';

export async function passkeySignIn() {
  const { challenge, rpId } = await auth('challenge');
  let credential;
  try {
    credential = await navigator.credentials.get({ publicKey: { challenge: decode(challenge), rpId, userVerification: 'required' } });
  } catch (error) {
    if (cancelled(error)) return false;
    throw String(error.message ?? error);
  }
  const { clientDataJSON, authenticatorData, signature } = credential.response;
  await auth('passkey_login', { id: encode(credential.rawId), clientData: encode(clientDataJSON), authData: encode(authenticatorData), signature: encode(signature) });
  return true;
}

export async function passkeyAdd(name, label) {
  const { challenge, rpId } = await auth('challenge');
  let credential;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        challenge: decode(challenge),
        rp: { id: rpId, name: 'Dock5' },
        user: { id: new TextEncoder().encode(name), name, displayName: name },
        // ES256, and RS256 for the Windows Hello devices that only have that.
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        attestation: 'none',
      },
    });
  } catch (error) {
    if (cancelled(error)) return false;
    throw String(error.message ?? error);
  }
  const response = credential.response;
  await auth('passkey_add', {
    id: encode(credential.rawId),
    label,
    alg: response.getPublicKeyAlgorithm(),
    publicKey: encode(response.getPublicKey()),
    clientData: encode(response.clientDataJSON),
  });
  return true;
}

/** Any picture, cropped square and made small enough to keep with the account. */
export async function squarePicture(file, size = 96) {
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const side = Math.min(image.width, image.height);
  canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/png');
}
