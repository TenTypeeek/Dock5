import { invoke, listen, openDialog, web } from './bridge.js';
import { createGuides } from './welcome.js';
import { createPerformance } from './performance.js';
import { createFiles } from './files.js';

const $ = (id) => document.getElementById(id);
const view = $('view');

/** Builds an element. Text is always inserted as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== false && c !== undefined));
  return el;
}

const icon = (name) => h('i', { className: `fa-solid fa-${name}`, 'aria-hidden': 'true' });

/** Page title with a short explanation and any actions on the right. */
const pageHead = (title, note, ...actions) => h('div', { className: 'page-head' },
  h('div', { className: 'grow' }, h('h1', {}, title), h('p', { className: 'dim' }, note)), actions);

const empty = (name, text, ...actions) => h('div', { className: 'empty' }, icon(name), h('p', { className: 'dim' }, text), actions);

function toast(message, error = false) {
  const el = h('div', { className: error ? 'toast error' : 'toast', onclick: () => el.remove() },
    icon(error ? 'circle-exclamation' : 'circle-check'), h('span', {}, String(message)));
  $('toasts').append(el);
  setTimeout(() => el.remove(), error ? 12000 : 4000);
}

/** Runs a backend command and shows any failure. Resolves to undefined on error. */
async function call(command, args) {
  try {
    return (await invoke(command, args)) ?? true;
  } catch (e) {
    toast(e, true);
  }
}

/** A button that stays disabled while its action runs. */
function action(label, run, props = {}) {
  return h('button', {
    type: 'button',
    ...props,
    onclick: async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      try { await run(); } finally { button.disabled = false; }
    },
  }, label);
}

/** Modal question. Resolves to null when cancelled, otherwise the input's value (or true). */
function ask(message, { input, confirm = 'OK' } = {}) {
  const dialog = $('dialog');
  const field = input === undefined ? null : h('input', { value: input });
  const form = h('form', { method: 'dialog' },
    h('p', {}, message),
    field,
    h('div', { className: 'row' },
      h('button', { value: 'ok', className: 'primary' }, confirm),
      h('button', { value: 'cancel', formNoValidate: true }, 'Cancel')));
  dialog.replaceChildren(form);
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close',
    () => resolve(dialog.returnValue === 'ok' ? (field ? field.value : true) : null), { once: true }));
}

// In the browser there is no file picker for the server's disk, so ask for the path.
const pick = (options) => web
  ? ask(`Path on the server to the ${options.directory ? 'folder' : 'file'}`, { input: '' })
  : openDialog(options);

/** Lets the browser user choose a local .sql file and returns its text. */
const uploadSql = () => new Promise((resolve) => {
  const input = h('input', { type: 'file', accept: '.sql' });
  input.onchange = async () => resolve({ name: input.files[0].name, sql: await input.files[0].text() });
  input.oncancel = () => resolve(null);
  input.click();
});

let settings;
let linux = false;
let current = 'dock';
let status = { database: {}, fxserver: {} };
// Set by the view on screen so live events can update it.
let onStatus = null;
let onLog = null;

async function loadSettings() {
  settings = await invoke('get_settings');
  $('active').replaceChildren(...(settings.servers.length
    ? settings.servers.map((s, i) => h('option', { value: i, selected: i === settings.active }, s.name))
    : [h('option', {}, 'None yet')]));
}

async function saveSettings(changes) {
  const next = { ...settings, ...changes };
  if (await call('save_settings', { settings: next })) await loadSettings();
}

async function refreshStatus() {
  status = await invoke('status');
  onStatus?.();
  await offerRegistration();
}

// Servers whose registration popup was already offered in this session.
const offered = new Set();
let registration = null;

/** Pops the registration card up the first time an unregistered server is running. */
async function offerRegistration() {
  const server = settings.servers[settings.active];
  if (!server?.txadmin || !status.fxserver.running) return;
  registration = await invoke('txadmin_setup');
  onStatus?.();
  if (registration?.pin && !offered.has(server.path) && !guides.open && !$('dialog').open) {
    offered.add(server.path);
    guides.register();
  }
}

/** Creates a server and selects it. Used by the New server page and the welcome guide. */
async function createServer(name) {
  const ok = await call('create_server', { name });
  await loadSettings();
  if (!ok) return false;
  const server = settings.servers[settings.active];
  offered.add(server.path);
  database.db = server.db;
  await refreshStatus();
  show('dock');
  return true;
}

/* ---------- Dock ---------- */

async function dockView() {
  const server = settings.servers[settings.active];
  const service = (key, symbol, title, detail, start, stop) => {
    const state = h('span', { className: 'state' });
    const startButton = action('Start', async () => { await call(start); await refreshStatus(); }, { className: 'pill' });
    const stopButton = action('Stop', async () => { await call(stop); await refreshStatus(); }, { className: 'pill' });
    const el = h('section', { className: 'card service' },
      h('div', { className: 'service-head' }, h('div', { className: 'badge small' }, icon(symbol)),
        h('div', {}, h('h3', {}, title), h('div', { className: 'dim mono' }, detail))),
      h('div', { className: 'row' }, state, h('span', { className: 'grow' }), startButton, stopButton));
    const update = () => {
      const s = status[key];
      el.classList.toggle('up', !!s.running);
      state.textContent = !s.running ? 'Stopped' : s.owned ? 'Running' : 'Running outside Dock5';
      startButton.disabled = !!s.running;
      stopButton.disabled = !s.owned;
    };
    return { el, update };
  };
  const db = service('database', 'database', 'MariaDB', `127.0.0.1:${settings.db_port}`, 'db_start', 'db_stop');
  const fx = service('fxserver', 'server', server?.txadmin ? 'txAdmin and FXServer' : 'FXServer',
    server?.txadmin ? `Game port ${server.port}, txAdmin port ${server.txa_port}` : 'Game server', 'fx_start', 'fx_stop');
  const dots = settings.servers.map(() => h('span', { className: 'state' }));
  const list = settings.servers.length > 1 && h('section', { className: 'card servers' },
    h('h3', {}, 'Your servers'),
    settings.servers.map((x, i) => h('button', {
      type: 'button',
      ...(i === settings.active ? { 'aria-current': 'true' } : {}),
      onclick: async () => { await selectServer(i); },
    }, h('span', { className: 'grow' }, x.name), h('span', { className: 'dim' }, x.txadmin ? `port ${x.port}` : ''), dots[i])));

  const tile = (symbol, title, note, view, className = '') => h('button', { type: 'button', className: `tile ${className}`, onclick: () => show(view) },
    h('span', { className: 'row' }, h('span', { className: 'tile-icon grow' }, icon(symbol)), icon('arrow-right')),
    h('h3', {}, title),
    h('span', { className: 'dim' }, note));

  // Becomes "Register server" until the txAdmin account exists.
  const txButton = action('Open txAdmin', async () => {
    registration = await invoke('txadmin_setup');
    if (registration && !registration.registered) guides.register();
    else guides.openTxAdmin(registration ?? { port: server.txa_port, registered: true });
  }, { className: 'primary' });
  const openFiles = () => show('files');
  const feed = h('div', { className: 'feed mono' });
  const add = (line) => {
    feed.append(h('div', {}, line));
    if (feed.childElementCount > 40) feed.firstChild.remove();
  };
  (await invoke('logs', { service: logKey() })).slice(-40).forEach(add);
  if (!feed.childElementCount) feed.append(h('p', { className: 'dim' }, 'Server output shows up here once FXServer starts.'));
  onLog = ({ service: from, line }) => {
    if (from !== logKey()) return;
    feed.querySelector('p')?.remove();
    add(line);
  };

  onStatus = () => {
    db.update();
    fx.update();
    const unregistered = status.fxserver.running && registration && !registration.registered;
    txButton.replaceChildren(icon(unregistered ? 'user-shield' : 'arrow-up-right-from-square'), unregistered ? ' Register server' : ' Open txAdmin');
    dots.forEach((dot, i) => {
      const up = !!status.servers?.[i];
      dot.textContent = up ? '● Running' : 'Stopped';
      dot.classList.toggle('on', up);
    });
  };
  onStatus();
  return [h('div', { className: 'home' },
    h('div', { className: 'home-main' },
      h('section', { className: 'card hero' },
        h('div', { className: 'avatar' }, (server?.name ?? 'D').slice(0, 1).toUpperCase()),
        h('div', { className: 'grow' },
          h('h1', {}, server ? server.name : 'Welcome to Dock5'),
          h('p', { className: 'dim' }, server ? server.path : 'Create a server, or add an existing folder in Settings.')),
        server && action('Files', openFiles, { title: 'Open the resources folder in WinSCP' }),
        server?.txadmin && txButton),
      h('div', { className: 'cards' }, db.el, fx.el),
      list,
      h('div', { className: 'cards three' },
        tile('database', 'Database', 'Tables, queries and backups', 'database', 'accent'),
        tile('cubes', 'Resources', 'Enable, check and create', 'resources'),
        tile('plus', 'Create a server', 'Set up with txAdmin', 'create'))),
    h('aside', { className: 'card' }, h('h3', {}, icon('wave-square'), ' Server feed'), feed))];
}

/* ---------- Database ---------- */

const database = { db: '', table: '', page: 0 };

function grid(data, extra) {
  if (!data.columns.length) return h('p', { className: 'mono' }, `Done. ${data.affected} row(s) affected.`);
  return h('div', { className: 'table-wrap' }, h('table', { className: 'data' },
    h('thead', {}, h('tr', {}, data.columns.map((c) => h('th', {}, c)), extra && h('th', {}))),
    h('tbody', {}, data.rows.map((row) => h('tr', {},
      row.map((value, i) => cell(value, extra?.edit && (() => extra.edit(row, i)))),
      extra && h('td', {}, extra.action(row)))))));
}

function cell(value, edit) {
  const text = value === null ? 'NULL' : String(value);
  return h('td', {
    title: text.slice(0, 2000),
    className: `${value === null ? 'null' : ''} ${edit ? 'editable' : ''}`,
    ...(edit ? { ondblclick: edit } : {}),
  }, text.slice(0, 200));
}

async function databaseView() {
  const databases = await call('db_list');
  if (!databases) {
    return [
      pageHead('Database', 'Browse and edit your server data.'),
      empty('database', 'The database is not reachable.',
        action('Start MariaDB', async () => { if (await call('db_start')) render(); }, { className: 'primary' })),
    ];
  }
  if (!databases.includes(database.db)) Object.assign(database, { db: databases[0] ?? '', table: '', page: 0 });
  const { db } = database;
  const tables = db ? (await call('db_tables', { db })) || [] : [];
  if (!tables.includes(database.table)) Object.assign(database, { table: '', page: 0 });

  const results = h('div', { className: 'pane grow' });
  const sql = h('textarea', { placeholder: 'SELECT * FROM users LIMIT 50;   (Ctrl+Enter runs it)', spellcheck: false, value: database.sql ?? '' });
  sql.addEventListener('input', () => { database.sql = sql.value; });

  async function runQuery() {
    const text = sql.value.trim();
    if (!text) return;
    const risky = /\b(drop|truncate)\b/i.test(text) || /\b(delete|update)\b(?![\s\S]*\bwhere\b)/i.test(text);
    if (risky && !(await ask(`This can destroy data in "${db}" and cannot be undone:\n\n${text.slice(0, 400)}`, { confirm: 'Run it' }))) return;
    const grids = await call('db_query', { db, sql: text });
    if (grids) results.replaceChildren(...grids.flatMap((g) => [grid(g), g.truncated && h('p', { className: 'dim' }, 'Showing the first 1000 rows.')].filter(Boolean)));
  }
  sql.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'Enter') runQuery(); });

  async function showTable() {
    const { table, page } = database;
    if (!table) return;
    const data = await call('db_rows', { db, table, page });
    if (!data) return;
    const { grid: g, keys, total } = data;
    const keyOf = (row) => keys.map((k) => [k, String(row[g.columns.indexOf(k)])]);
    const editable = keys.length > 0;
    const pages = Math.max(1, Math.ceil(total / data.page));
    const move = (by) => { database.page += by; showTable(); };
    results.replaceChildren(
      h('div', { className: 'row' },
        h('h2', { className: 'grow' }, `${table} · ${total} ${total === 1 ? 'row' : 'rows'}`),
        h('span', { className: 'dim' }, editable ? 'Double-click a cell to edit' : 'No primary key: read only'),
        action('‹', () => move(-1), { disabled: page === 0, title: 'Previous page' }),
        h('span', { className: 'mono' }, `${page + 1}/${pages}`),
        action('›', () => move(1), { disabled: page + 1 >= pages, title: 'Next page' })),
      grid(g, editable && {
        edit: async (row, i) => {
          const column = g.columns[i];
          const value = await ask(`${table}.${column}\nType NULL for an empty value.`, { input: row[i] === null ? 'NULL' : String(row[i]), confirm: 'Save' });
          if (value === null) return;
          if (await call('db_update', { db, table, key: keyOf(row), column, value: value === 'NULL' ? null : value })) showTable();
        },
        action: (row) => action('Delete', async () => {
          const label = keyOf(row).map(([k, v]) => `${k} = ${v}`).join(', ');
          if (!(await ask(`Delete the row where ${label} from ${table}? This cannot be undone.`, { confirm: 'Delete' }))) return;
          if (await call('db_delete', { db, table, key: keyOf(row) })) showTable();
        }, { className: 'danger' }),
      }));
  }

  await showTable();
  return [
    h('div', { className: 'row' },
      h('div', { className: 'grow' }, h('h1', {}, 'Database'), h('p', { className: 'dim' }, 'Browse and edit your server data.')),
      h('select', { onchange: (e) => { Object.assign(database, { db: e.target.value, table: '', page: 0 }); render(); } },
        databases.map((d) => h('option', { value: d, selected: d === db }, d))),
      action('New', async () => {
        const name = await ask('Name of the new database', { input: '', confirm: 'Create' });
        if (name && (await call('db_create', { name }))) { database.db = name.trim(); render(); }
      }),
      action('Import .sql', async () => {
        if (web) {
          const upload = await uploadSql();
          if (!upload || !(await ask(`Run ${upload.name} against "${db}"? It can overwrite existing tables.`, { confirm: 'Import' }))) return;
          if (await call('db_import_text', { db, sql: upload.sql })) { toast('Import finished'); render(); }
          return;
        }
        const file = await pick({ filters: [{ name: 'SQL', extensions: ['sql'] }] });
        if (!file || !(await ask(`Run ${file} against "${db}"? It can overwrite existing tables.`, { confirm: 'Import' }))) return;
        if (await call('db_import', { db, file })) { toast('Import finished'); render(); }
      }, { disabled: !db }),
      action('Back up', async () => {
        const file = await call('db_backup', { db });
        if (file) toast(`Saved ${file}`);
      }, { disabled: !db })),
    h('div', { className: 'split' },
      h('div', { className: 'list' },
        tables.length
          ? tables.map((t) => h('button', {
              title: t,
              ...(t === database.table ? { 'aria-current': 'true' } : {}),
              onclick: () => { Object.assign(database, { table: t, page: 0 }); render(); },
            }, t))
          : h('span', { className: 'dim' }, 'No tables')),
      h('div', { className: 'pane' }, sql, h('div', {}, action('Run query', runQuery, { className: 'primary' })), results)),
  ];
}

/* ---------- Console ---------- */

let consoleService = 'fxserver';
/** Log key of the selected server. */
const logKey = () => `fx:${settings.servers[settings.active]?.path}`;
const openTxAdmin = () => web
  // Reached through the same SSH tunnel or address as this panel.
  ? window.open(`http://${location.hostname}:${settings.servers[settings.active].txa_port}`, '_blank', 'noopener')
  : call('open_txadmin');

async function selectServer(index) {
  await saveSettings({ active: index });
  Object.assign(database, { db: settings.servers[index]?.db || database.db, table: '', page: 0 });
  await refreshStatus();
  render();
}
const history = [];

async function consoleView() {
  const log = h('div', { className: 'log', role: 'log' });
  const source = () => (consoleService === 'fxserver' ? logKey() : consoleService);
  const managed = !!settings.servers[settings.active]?.txadmin;
  const lines = await invoke('logs', { service: source() });
  log.append(...lines.map((l) => h('div', {}, l)));
  onLog = ({ service, line }) => {
    if (service !== source()) return;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.append(h('div', {}, line));
    if (log.childElementCount > 1500) log.firstChild.remove();
    if (atEnd) log.scrollTop = log.scrollHeight;
  };

  let back = 0;
  const input = h('input', {
    className: 'grow mono',
    placeholder: 'Server command, e.g. ensure my_resource',
    onkeydown: async (e) => {
      if (e.key === 'Enter' && input.value.trim()) {
        if (await call('fx_command', { command: input.value })) {
          history.push(input.value);
          input.value = '';
          back = 0;
        }
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        back = Math.max(0, Math.min(history.length, back + (e.key === 'ArrowUp' ? 1 : -1)));
        input.value = back ? history[history.length - back] : '';
      }
    },
  });
  const tab = (id, label) => action(label, () => { consoleService = id; render(); }, { className: consoleService === id ? 'primary' : '' });
  queueMicrotask(() => { log.scrollTop = log.scrollHeight; });
  return [
    h('div', { className: 'row' },
      h('div', { className: 'grow' }, h('h1', {}, 'Console'), h('p', { className: 'dim' }, settings.servers[settings.active]?.name ?? 'No server selected')),
      tab('fxserver', 'FXServer'), tab('database', 'MariaDB'),
      action('Restart server', async () => { await call('fx_stop'); await call('fx_start'); await refreshStatus(); })),
    log,
    consoleService === 'fxserver' && (managed
      ? h('div', { className: 'row' }, h('span', { className: 'dim grow' }, 'txAdmin runs this server. Type commands in its Live Console.'), action('Open txAdmin', openTxAdmin))
      : h('div', { className: 'row' }, input)),
  ];
}

/* ---------- Resources ---------- */

let resourceFilter = '';

async function resourcesView() {
  const list = await call('res_list');
  if (!list) return [pageHead('Resources', 'Manage what your server runs.'), empty('cubes', 'Select a server with resources. A new server needs its txAdmin setup finished first.')];
  const body = h('tbody');
  const databases = async () => (await call('db_list')) || [];

  async function importSql(file) {
    const found = await databases();
    if (!found.length) return;
    const db = await ask(`Import ${file}\ninto which database?\nAvailable: ${found.join(', ')}`, { input: found[0], confirm: 'Import' });
    if (db && (await call('db_import', { db: db.trim(), file }))) toast('Import finished');
  }

  const row = (r) => h('tr', {},
    h('td', {}, h('input', {
      type: 'checkbox', checked: r.enabled, title: 'Start with the server',
      onchange: async (e) => {
        const wanted = e.target.checked;
        if (await call('res_toggle', { name: r.name, enabled: wanted })) r.enabled = wanted;
        else e.target.checked = !wanted;
      },
    })),
    h('td', {}, h('div', { className: 'mono' }, r.name), h('div', { className: 'dim' }, [r.category, r.version].filter(Boolean).join(' · '))),
    h('td', {}, r.dependencies.map((d) => h('span', {
      className: r.missing.includes(d) ? 'tag bad' : 'tag',
      title: r.missing.includes(d) ? 'Not found in resources' : '',
    }, r.missing.includes(d) ? `${d} missing` : d))),
    h('td', {}, r.sql.map((file) => action(file.split(/[\\/]/).pop(), () => importSql(file), { title: `Import ${file}` }))),
    h('td', {}, !settings.servers[settings.active]?.txadmin && action('Restart', async () => {
      // 'ensure' restarts a running resource and starts a stopped one.
      if (await call('fx_command', { command: 'refresh' })) await call('fx_command', { command: `ensure ${r.name}` });
    }, { disabled: !status.fxserver.running })));

  const fill = () => {
    const needle = resourceFilter.toLowerCase();
    body.replaceChildren(...list.filter((r) => r.name.toLowerCase().includes(needle)).map(row));
  };
  fill();

  const template = h('select', {},
    h('option', { value: 'lua' }, 'Plain Lua'),
    h('option', { value: 'ox' }, 'ox_lib + oxmysql'),
    h('option', { value: 'nui' }, 'NUI (HTML)'));
  const broken = list.filter((r) => r.missing.length).length;

  return [
    h('div', { className: 'row' },
      h('div', { className: 'grow' }, h('h1', {}, 'Resources'), h('p', { className: 'dim' }, 'Manage what your server runs.')),
      template,
      action('Create resource', async () => {
        const name = await ask('Resource name', { input: '', confirm: 'Create' });
        if (!name) return;
        const path = await call('res_create', { name: name.trim(), template: template.value });
        if (path) { toast(`Created ${path}`); render(); }
      }, { className: 'primary' })),
    h('div', { className: 'row' },
      h('input', { className: 'grow', placeholder: 'Filter by name', value: resourceFilter, oninput: (e) => { resourceFilter = e.target.value; fill(); } }),
      h('span', { className: 'dim' }, `${list.length} resources${broken ? `, ${broken} with missing dependencies` : ''}`)),
    h('div', { className: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['On', 'Resource', 'Dependencies', 'SQL files', ''].map((t) => h('th', {}, t)))),
      body)),
  ];
}

/* ---------- New server ---------- */

const draft = { name: '' };
let creating = false;

const text = (label, object, key, props = {}) =>
  h('label', {}, label, h('input', { value: object[key], ...props, oninput: (e) => { object[key] = e.target.value; } }));

/** A text field with a Browse button that fills it. */
function path(label, object, key, options) {
  const input = h('input', { className: 'grow', value: object[key], oninput: (e) => { object[key] = e.target.value; } });
  return h('label', {}, label, h('span', { className: 'row' }, input, action('Browse', async () => {
    const chosen = await pick(options);
    if (chosen) input.value = object[key] = chosen;
  })));
}

async function createView() {
  const folder = await invoke('servers_dir');
  const step = (n, title, text) => h('li', {}, h('b', {}, n), h('div', {}, h('strong', {}, title), h('span', { className: 'dim' }, text)));
  return [
    pageHead('New server', 'Name it, and Dock5 prepares everything txAdmin needs.'),
    h('div', { className: 'columns' },
      h('section', { className: 'card form' },
        text('Server name', draft, 'name', { placeholder: 'My Roleplay', maxLength: 48 }),
        h('p', { className: 'dim small' }, icon('folder'), ` Created inside ${folder}`),
        h('div', {}, action('Create server', async () => {
          creating = true;
          const ok = await createServer(draft.name);
          creating = false;
          if (ok) {
            draft.name = '';
            guides.register();
          }
        }, { className: 'primary', disabled: creating }))),
      h('section', { className: 'card' }, h('h3', {}, 'What happens next'), h('ol', { className: 'timeline' },
        step(1, 'Dock5 sets up', 'Folder, database, FXServer and txAdmin.'),
        step(2, 'You register', 'One click, with the PIN filled in.'),
        step(3, 'txAdmin finishes', 'Enter your license key and pick a framework.')))),
  ];
}

/* ---------- Settings ---------- */

async function settingsView() {
  const folders = (await call('server_folders')) || [];
  const form = { mariadb_bin: settings.mariadb_bin, db_port: settings.db_port, db_password: settings.db_password, fxserver: settings.fxserver };
  const download = (label, command) => action(label, async () => {
    const ok = await call(command);
    $('progress').hidden = true;
    if (ok) { await loadSettings(); toast('Downloaded'); render(); }
  });
  const save = () => action('Save changes', async () => {
    await saveSettings({ ...form, db_port: Number(form.db_port) || 3306 });
    toast('Settings saved');
  }, { className: 'primary' });
  const card = (title, ...content) => h('section', { className: 'card form' }, h('h3', {}, title), content);
  return [
    pageHead('Settings', 'Where Dock5 finds its programs, and your list of servers.', save()),
    h('div', { className: 'columns' },
      card('MariaDB',
        path(linux ? 'Folder with the MariaDB tools' : 'Folder with mariadbd.exe', form, 'mariadb_bin', { directory: true }),
        !linux && h('div', {}, download('Download MariaDB', 'install_mariadb')),
        text('Port', form, 'db_port', { type: 'number', min: 1, max: 65535 }),
        // "new-password" stops browsers from filling a saved password in here.
        text('root password (empty unless you set one)', form, 'db_password', { type: 'password', autocomplete: 'new-password' })),
      h('div', { className: 'stack' },
        card('FXServer',
          path(linux ? "FXServer's run.sh" : 'FXServer.exe', form, 'fxserver', { filters: [{ name: 'FXServer', extensions: ['exe'] }] }),
          h('div', {}, download('Download or update to the recommended build', 'install_fxserver'))),
      )),
    h('section', { className: 'card form' },
      h('div', { className: 'row' },
        h('h3', { className: 'grow' }, 'Servers'),
        action('Add existing server folder', async () => {
          const folder = await pick({ directory: true });
          if (folder) await addServer(folder);
        })),
      folders.length
        ? folders.map(serverRow)
        : h('p', { className: 'dim' }, 'No servers yet.')),
  ];
}

async function addServer(folder) {
  const name = folder.split(/[\\/]/).filter(Boolean).pop();
  await saveSettings({ servers: [...settings.servers, { name, path: folder }], active: settings.servers.length });
  await refreshStatus();
  render();
}

/** One server or leftover folder in Settings. */
function serverRow({ name, path, listed }) {
  const folder = path.split(/[\\/]/).filter(Boolean).pop();
  return h('div', { className: 'server-row' },
    h('div', { className: 'grow' },
      h('strong', {}, name), !listed && h('span', { className: 'tag' }, 'Not listed'),
      h('div', { className: 'dim small path' }, path)),
    listed
      ? action('Remove from list', async () => {
          if (!(await ask(`Remove "${name}" from Dock5? Its files and database stay.`, { confirm: 'Remove' }))) return;
          const index = settings.servers.findIndex((x) => x.path === path);
          const active = settings.active > index ? settings.active - 1 : Math.min(settings.active, settings.servers.length - 2);
          await saveSettings({ servers: settings.servers.filter((_, i) => i !== index), active: Math.max(0, active) });
          render();
        })
      // Re-adding a leftover txAdmin folder is not possible without its ports, so only plain ones.
      : action('Add to list', () => addServer(path)),
    action('Delete', async () => {
      const typed = await ask(
        `Delete "${name}" permanently?\n\nThis stops it and erases the folder\n${path}\nand its database. The database is backed up first; the files are not.\n\nType ${folder} to confirm.`,
        { input: '', confirm: 'Delete forever' });
      if (typed === null) return;
      if (typed.trim() !== folder) return toast('The name did not match, so nothing was deleted.', true);
      const message = await call('delete_server', { path });
      if (!message) return;
      toast(message);
      await loadSettings();
      await refreshStatus();
      render();
    }, { className: 'danger' }));
}

/* ---------- Shell ---------- */

const performanceView = createPerformance({ h, icon, invoke, pageHead });

const filesView = createFiles({
  h, icon, action, call, invoke, ask, toast, web, pageHead, empty, saveSettings,
  render: () => render(),
  settings: () => settings,
});

const views = { files: filesView.view, performance: performanceView.view, dock: dockView, database: databaseView, console: consoleView, resources: resourcesView, create: createView, settings: settingsView };
let renderId = 0;

async function render() {
  const id = ++renderId;
  onStatus = onLog = null;
  performanceView.stop();
  const content = await views[current]();
  // A newer navigation may have started while this one was loading.
  if (id === renderId) view.replaceChildren(...content.filter(Boolean));
}

function show(name) {
  current = name;
  for (const button of document.querySelectorAll('header button')) {
    if (button.dataset.view === name) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  // Animate on navigation only, not on the refreshes a page does itself.
  view.classList.remove('enter');
  void view.offsetWidth;
  view.classList.add('enter');
  render();
}

document.querySelector('header').addEventListener('click', (e) => {
  if (e.target.closest('button[data-view]')) show(e.target.closest('button[data-view]').dataset.view);
});
const guides = createGuides({
  h, icon, action, call, invoke, web, createServer,
  hasServers: () => settings.servers.length > 0,
  done: () => show('dock'),
});

$('active').addEventListener('change', (e) => selectServer(Number(e.target.value) || 0));

listen('log', (e) => onLog?.(e.payload));
listen('progress', (e) => {
  $('progress').hidden = e.payload === 'Done';
  $('progress').textContent = e.payload;
});

linux = (await invoke('platform')) === 'linux';
await loadSettings();
await refreshStatus();
show('dock');
guides.start();
setInterval(refreshStatus, 2000);
