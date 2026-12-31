// One interface for both builds: Tauri on the desktop, HTTP on a server.
const tauri = window.__TAURI__;
export const web = !tauri;

export const openDialog = (options) => tauri.core.invoke('plugin:dialog|open', { options });

// A sign-in link carries the token after '#', which browsers never send to the server.
const fromLink = new URLSearchParams(location.hash.slice(1)).get('token');
if (fromLink) {
  sessionStorage.setItem('token', fromLink);
  history.replaceState(null, '', location.pathname);
}

let signingIn;
function signIn() {
  signingIn ??= new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'password', placeholder: 'Access token', required: true });
    const box = document.createElement('div');
    box.className = 'login';
    const form = document.createElement('form');
    const title = Object.assign(document.createElement('h2'), { textContent: 'Sign in to Dock5' });
    const button = Object.assign(document.createElement('button'), { className: 'primary', textContent: 'Sign in' });
    form.append(title, input, button);
    form.onsubmit = (e) => {
      e.preventDefault();
      sessionStorage.setItem('token', input.value.trim());
      box.remove();
      signingIn = undefined;
      resolve();
    };
    box.append(form);
    document.body.append(box);
    input.focus();
  });
  return signingIn;
}

async function request(path, body) {
  for (;;) {
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${sessionStorage.getItem('token') ?? ''}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 401) {
      await signIn();
      continue;
    }
    const data = await response.json();
    if (!response.ok) throw data.error;
    return data;
  }
}

export const invoke = web
  ? (cmd, args = {}) => request(`/api/${cmd}`, args)
  : (cmd, args = {}) => tauri.core.invoke('rpc', { cmd, args });

const listeners = {};
let polling = false;

async function poll() {
  let since = -1;
  for (;;) {
    try {
      const data = await request(`/api/events?since=${since}`);
      since = data.next;
      for (const { event, payload } of data.events) listeners[event]?.({ payload });
    } catch {
      // The server is restarting or unreachable; try again shortly.
    }
    await new Promise((r) => setTimeout(r, 800));
  }
}

export function listen(event, handler) {
  if (!web) return tauri.event.listen(event, handler);
  listeners[event] = handler;
  if (!polling) {
    polling = true;
    poll();
  }
}
