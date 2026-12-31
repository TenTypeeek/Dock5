// The first-run guide and the "register your server" popup.

export function createGuides({ h, icon, action, call, invoke, web, createServer, hasServers, done }) {
  let overlay = null;
  let timer = null;

  function close() {
    clearTimeout(timer);
    overlay?.remove();
    overlay = null;
  }

  /** Shows a card over the app, replacing any card already open. */
  function open(step, ...content) {
    close();
    overlay = h('div', { className: 'overlay', role: 'dialog', 'aria-modal': 'true' },
      h('div', { className: 'sheet' },
        step && h('div', { className: 'steps', title: `Step ${step} of 3` },
          [1, 2, 3].map((n) => h('i', { className: n <= step ? 'done' : '' }))),
        content));
    document.body.append(overlay);
    overlay.querySelector('input, button.primary')?.focus();
  }

  const badge = (name) => h('div', { className: 'badge' }, icon(name));

  function welcome() {
    const skip = () => { localStorage.setItem('dock5Welcomed', '1'); close(); };
    const feature = (name, title, text) => h('li', {}, icon(name), h('div', {}, h('strong', {}, title), h('span', { className: 'dim' }, text)));
    open(1,
      badge('anchor'),
      h('h1', {}, 'Welcome to Dock5'),
      h('p', { className: 'dim' }, 'Your FiveM servers, database and resources in one place. Let’s set up your first server.'),
      h('ul', { className: 'features' },
        feature('server', 'One name is enough', 'Dock5 creates the folder and database and starts txAdmin.'),
        feature('database', 'Database included', 'Browse, edit, import and back up without other tools.'),
        feature('layer-group', 'As many servers as you like', 'Each gets its own ports and can run alongside the others.')),
      h('div', { className: 'actions' },
        action('Create my first server', nameServer, { className: 'primary' }),
        action('Skip for now', skip, { className: 'ghost' })));
  }

  function nameServer() {
    const input = h('input', { placeholder: 'My Roleplay', maxLength: 48, required: true });
    const button = h('button', { className: 'primary', type: 'submit' }, 'Create server');
    const back = action('Back', welcome, { className: 'ghost' });
    const note = h('p', { className: 'dim' }, 'The first time, Dock5 downloads FXServer. This can take a few minutes.');
    const form = h('form', {
      className: 'actions',
      onsubmit: async (e) => {
        e.preventDefault();
        if (!input.value.trim()) return;
        button.disabled = input.disabled = back.disabled = true;
        button.replaceChildren(icon('circle-notch fa-spin'), ' Setting up…');
        const created = await createServer(input.value);
        if (created) {
          localStorage.setItem('dock5Welcomed', '1');
          register();
        } else {
          button.disabled = input.disabled = back.disabled = false;
          button.replaceChildren('Create server');
        }
      },
    }, input, note, button, back);
    open(2, badge('pen'), h('h1', {}, 'Name your server'), h('p', { className: 'dim' }, 'You can use spaces. The folder and database get a tidy version of it.'), form);
  }

  /** Waits for txAdmin's PIN, offers the registration link and notices when it is done. */
  function register() {
    const body = h('div', { className: 'actions' });
    open(3, badge('user-shield'), h('h1', {}, 'Register your server'), body);
    const card = overlay;
    let shown;

    const poll = async () => {
      let state;
      try {
        state = await invoke('txadmin_setup');
      } catch {
        state = undefined;
      }
      if (overlay !== card) return; // closed while waiting
      const key = JSON.stringify(state ?? null);
      if (key !== shown) {
        shown = key;
        draw(state);
      }
      if (!state?.registered) timer = setTimeout(poll, 2000);
    };

    const later = () => action('Do this later', () => { close(); done(); }, { className: 'ghost' });

    function draw(state) {
      if (state?.registered) {
        body.replaceChildren(
          h('p', {}, 'Your txAdmin account is ready. In txAdmin, enter your license key and pick a framework to finish.'),
          action('Open txAdmin', () => openTxAdmin(state), { className: 'primary' }),
          action('Go to Dock5', () => { close(); done(); }, { className: 'ghost' }));
      } else if (state?.pin) {
        body.replaceChildren(
          h('p', { className: 'dim' }, 'Register opens txAdmin with this PIN already filled in.'),
          h('div', { className: 'pin', title: 'txAdmin setup PIN' }, [...state.pin].map((d) => h('b', {}, d))),
          action('Register server', () => openTxAdmin(state), { className: 'primary' }),
          web && h('p', { className: 'dim small' }, `Connected through SSH? The tunnel also needs  -L ${state.port}:127.0.0.1:${state.port}`),
          later());
      } else {
        body.replaceChildren(
          h('p', { className: 'waiting' }, icon('circle-notch fa-spin'),
            state && !state.running ? ' txAdmin is not running. Start the server from Home.' : ' Waiting for txAdmin to start…'),
          later());
      }
    }
    draw();
    poll();
  }

  function openTxAdmin(state) {
    if (!web) return call('open_txadmin');
    const link = state.pin && !state.registered ? `/addMaster/pin#${state.pin}` : '';
    window.open(`http://${location.hostname}:${state.port}${link}`, '_blank', 'noopener');
  }

  return {
    register,
    openTxAdmin,
    get open() { return !!overlay; },
    /** Greets people who have no server yet and have not skipped the guide. */
    start() {
      if (!hasServers() && !localStorage.getItem('dock5Welcomed')) welcome();
    },
  };
}
