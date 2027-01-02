// One interface for both builds: Tauri on the desktop, HTTP on a server.
const tauri = window.__TAURI__;
export const web = !tauri;

export const openDialog = (options) => tauri.core.invoke('plugin:dialog|open', { options });

// The app shows a sign-in screen and calls back once the session cookie is set.
let askSignIn = null;
let waiting = null;
export const onSignIn = (handler) => { askSignIn = handler; };

function signIn() {
  waiting ??= new Promise((resolve) => {
    askSignIn(() => {
      waiting = null;
      resolve();
    });
  });
  return waiting;
}

/** The server this tab is working on, sent with every request. */
let selected = '';
export const setSelected = (path) => { selected = path ?? ''; };

/** A signed-in request, answered only once it succeeds. */
async function send(path, body) {
  for (;;) {
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      // The server only answers requests carrying this, which other sites cannot add.
      headers: { 'X-Dock5': '1', ...(selected && { 'X-Dock5-Server': encodeURIComponent(selected) }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 401) {
      await signIn();
      continue;
    }
    if (!response.ok) throw (await response.json()).error;
    return response;
  }
}

const request = async (path, body) => (await send(path, body)).json();

/** Web panel only: saves one database backup to the person's own computer. */
export async function downloadBackup(db, file) {
  const data = await (await send('/api/backup_file', { db, file })).blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(data);
  link.download = file;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

/** Web panel only: saves any backup, full ones included, to the person's own computer. */
export async function downloadAny(file) {
  const data = await (await send('/api/library_file', { file })).blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(data);
  link.download = file;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export const invoke = web
  ? (cmd, args = {}) => request(`/api/${cmd}`, args)
  : (cmd, args = {}) => tauri.core.invoke('rpc', { cmd, args });

/** The desktop app updates itself; the web panel asks its server to, through `system_update`. */
export const updateDesktop = (prerelease = false) => tauri.core.invoke('update_dock5', { prerelease });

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
