// SFTP access: your own WinSCP button, and limited accounts for other people.

export function createFiles({ h, icon, action, call, invoke, ask, toast, web, pageHead, empty, render, settings, saveSettings }) {
  const AREAS = [
    ['resources', 'Resources', 'Scripts and assets'],
    ['server.cfg', 'server.cfg', 'Holds your license key and database password'],
    ['/', 'Everything', 'The whole server folder'],
  ];
  // A password is shown once, right after it is made.
  let fresh = null;

  const host = () => (web ? location.hostname : '127.0.0.1');

  async function openWinScp() {
    if (!web) {
      await call('winscp_open');
      return;
    }
    const login = await call('sftp_login');
    if (!login) return;
    // The link type WinSCP registers on the computer running this browser.
    location.href = `winscp-sftp://${login.name}:${login.password}@${host()}:${login.port}/${login.folder}`;
    toast('Opening WinSCP. If nothing happens, install WinSCP on this computer.');
  }

  const copy = (label, value) => h('div', { className: 'credential' },
    h('span', { className: 'dim' }, label), h('code', {}, value),
    action('', async () => {
      try {
        await navigator.clipboard.writeText(value);
        toast(`${label} copied`);
      } catch {
        toast('Select the text and copy it.', true);
      }
    }, { title: `Copy ${label.toLowerCase()}`, className: 'ghost', innerHTML: '<i class="fa-solid fa-copy"></i>' }));

  function addForm() {
    const boxes = AREAS.map(([value, label, note]) => {
      const box = h('input', { type: 'checkbox', value, checked: value === 'resources' });
      return { box, el: h('label', { className: 'choice' }, box, h('span', {}, h('strong', {}, label), h('span', { className: 'dim' }, note))) };
    });
    const extra = h('input', { placeholder: 'e.g. resources/[local], resources/my_job' });
    const write = h('input', { type: 'checkbox', checked: true });
    return h('section', { className: 'card form' },
      h('h3', {}, 'Add a user'),
      h('p', { className: 'dim small' }, 'Dock5 makes up the name and password.'),
      boxes.map((b) => b.el),
      h('label', {}, 'Other folders or files, separated by commas', extra),
      h('label', { className: 'choice' }, write, h('span', {}, h('strong', {}, 'Can change files'), h('span', { className: 'dim' }, 'Off means they can only download.'))),
      h('p', { className: 'warning small' }, icon('triangle-exclamation'),
        ' Anyone who can change a resource can run code on your server. Folder limits only hold against people you would trust with that, or who can only read.'),
      h('div', {}, action('Create user', async () => {
        const grants = [...boxes.filter((b) => b.box.checked).map((b) => b.box.value), ...extra.value.split(',')];
        const login = await call('sftp_add', { grants, write: write.checked });
        if (login) { fresh = login; render(); }
      }, { className: 'primary' })));
  }

  async function view() {
    const server = settings().servers[settings().active];
    if (!server) return [pageHead('Files', 'Reach your server files over SFTP.'), empty('folder-open', 'Create a server first.')];
    const info = await invoke('sftp_info');
    const port = info.port;

    const account = (user) => h('div', { className: 'server-row' },
      h('div', { className: 'grow' },
        h('strong', {}, user.name), h('span', { className: 'tag' }, user.write ? 'Read and write' : 'Read only'),
        h('div', { className: 'dim small path' }, user.grants.map((g) => g || 'Everything').join(', '))),
      action('New password', async () => {
        if (!(await ask(`Give ${user.name} a new password? The old one stops working at once.`, { confirm: 'New password' }))) return;
        const login = await call('sftp_reset', { name: user.name });
        if (login) { fresh = login; render(); }
      }),
      action('Delete', async () => {
        if (!(await ask(`Delete ${user.name}? They are disconnected at once.`, { confirm: 'Delete' }))) return;
        if (await call('sftp_remove', { name: user.name })) render();
      }, { className: 'danger' }));

    const shown = fresh;
    fresh = null;
    const publicBox = h('input', {
      type: 'checkbox',
      checked: info.public,
      onchange: async (e) => {
        await saveSettings({ sftp_public: e.target.checked });
        render();
      },
    });

    return [
      pageHead('Files', `${server.name} over SFTP.`, action('Open in WinSCP', openWinScp, { className: 'primary' })),
      info.problem && h('p', { className: 'card warning' }, icon('triangle-exclamation'), ` ${info.problem}`),
      shown && h('section', { className: 'card form highlight' },
        h('h3', {}, 'Send these to your user'),
        h('p', { className: 'dim small' }, 'The password is not shown again.'),
        copy('Host', host()), copy('Port', String(port)), copy('Username', shown.name), copy('Password', shown.password)),
      h('div', { className: 'columns' },
        h('div', { className: 'stack' },
          h('section', { className: 'card form' },
            h('h3', {}, 'Users'),
            info.users.length ? info.users.map(account) : h('p', { className: 'dim' }, 'Nobody else has access to this server.')),
          h('section', { className: 'card form' },
            h('h3', {}, 'Connection'),
            h('p', { className: 'dim small' }, `SFTP on port ${port}.`),
            h('label', { className: 'choice' }, publicBox, h('span', {}, h('strong', {}, 'Let other computers connect'),
              h('span', { className: 'dim' }, `Also open port ${port} in your firewall.`))),
            web && !info.public && h('p', { className: 'dim small' }, `Only reachable through SSH for now. Add  -L ${port}:127.0.0.1:${port}  to your tunnel.`))),
        addForm()),
    ];
  }

  return { view };
}
