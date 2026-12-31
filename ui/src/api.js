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

// The app shows a sign-in screen and calls back with the token.
let askToken = null;
let waiting = null;
export const onSignIn = (handler) => { askToken = handler; };

function signIn() {
  waiting ??= new Promise((resolve) => {
    askToken((token) => {
      sessionStorage.setItem('token', token.trim());
      waiting = null;
      resolve();
    });
  });
  return waiting;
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

const listeners = { log: new Set(), progress: new Set() };
let started = false;

async function poll() {
  let since = -1;
  for (;;) {
    try {
      const data = await request(`/api/events?since=${since}`);
      since = data.next;
      for (const { event, payload } of data.events) listeners[event]?.forEach((f) => f(payload));
    } catch {
      // The server is restarting or unreachable; try again shortly.
    }
    await new Promise((r) => setTimeout(r, 800));
  }
}

/** Calls `handler` for each live "log" or "progress" event until the returned function runs. */
export function listen(event, handler) {
  listeners[event].add(handler);
  if (!started) {
    started = true;
    if (web) poll();
    else for (const name of Object.keys(listeners)) {
      tauri.event.listen(name, (e) => listeners[name].forEach((f) => f(e.payload)));
    }
  }
  return () => listeners[event].delete(handler);
}
