// Addresses like /alpha-city/database, so pages can be bookmarked and Back works (web panel only).

/** Pages of one server: [address after the server's name, page, view]. */
const SERVER = [
  ['', 'home', ''],
  ['console', 'console', ''],
  ['database', 'database', 'browse'],
  ['database/all', 'database', 'manage'],
  ['files', 'files', 'files'],
  ['files/users', 'files', 'access'],
  ['config', 'config', ''],
  ['store', 'store', ''],
  ['push', 'push', ''],
  ['settings', 'server', ''],
  ['ai', 'ai', ''],
  ['timeline', 'history', ''],
];
/** Pages that belong to no server. */
const APP = [['new-server', 'create'], ['updates', 'updates'], ['dock5-settings', 'settings'], ['app-settings', 'preferences'], ['account', 'account'], ['learn', 'learn'], ['backups', 'library']];

const plain = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'server';

/** One address name per server, never clashing with each other or with an app page. */
export function slugs(servers) {
  const used = new Set(['api', 'auth', 'fonts', ...APP.map(([path]) => path)]);
  return servers.map((s) => {
    const base = plain(s.name);
    let slug = base;
    for (let n = 2; used.has(slug); n += 1) slug = `${base}-${n}`;
    used.add(slug);
    return slug;
  });
}

export function pathFor(route, servers, active) {
  const app = APP.find(([, page]) => page === route.page);
  if (app) return `/${app[0]}`;
  const slug = slugs(servers)[active];
  if (!slug) return '/';
  const found = SERVER.find(([, page, view]) => page === route.page && view === route.view) ?? SERVER[0];
  return found[0] ? `/${slug}/${found[0]}` : `/${slug}`;
}

/** What an address points at: null for the server list, or one that matches nothing. */
export function parse(path, servers) {
  const [first = '', ...rest] = path.split('/').filter(Boolean);
  const app = APP.find(([p]) => p === first);
  if (app) return { route: { page: app[1], view: '' } };
  const index = slugs(servers).indexOf(first);
  if (index < 0) return null;
  const [, page, view] = SERVER.find(([p]) => p === rest.join('/')) ?? SERVER[0];
  return { route: { page, view }, index };
}
