// Reads server.cfg into fields and writes it back.
//
// Settings with one value (name, slots, keys...) are gathered into labelled sections at
// the top. Every other line stays where it was: the order of `ensure`, `exec`, permissions
// and framework settings matters, so it is never changed unless the user moves a resource.

/** `write` is the command that sets each one. */
export const SECTIONS = [
  ['Server identity', [
    ['sv_hostname', 'sv_hostname'],
    ['sv_projectName', 'sets sv_projectName'],
    ['sv_projectDesc', 'sets sv_projectDesc'],
    ['tags', 'sets tags'],
    ['locale', 'sets locale'],
    ['banner_detail', 'sets banner_detail'],
    ['banner_connecting', 'sets banner_connecting'],
    ['load_server_icon', 'load_server_icon'],
  ]],
  ['Game', [
    ['sv_maxclients', 'sv_maxclients'],
    ['sv_enforceGameBuild', 'set sv_enforceGameBuild'],
    ['onesync', 'set onesync'],
    ['sv_scriptHookAllowed', 'sv_scriptHookAllowed'],
    ['sv_pureLevel', 'set sv_pureLevel'],
    ['sv_endpointprivacy', 'sv_endpointprivacy'],
  ]],
  ['Keys', [
    ['sv_licenseKey', 'sv_licenseKey'],
    ['steam_webApiKey', 'set steam_webApiKey'],
  ]],
  ['Database', [['mysql_connection_string', 'set mysql_connection_string']]],
  // Shown, not edited here: Dock5 sets the port under Server settings.
  ['Network', [['endpoint_add_tcp', 'endpoint_add_tcp'], ['endpoint_add_udp', 'endpoint_add_udp']]],
];

const NAMES = new Map(SECTIONS.flatMap(([, keys]) => keys).map(([key]) => [key.toLowerCase(), key]));
const HEADER = '##';
const MARK = `${HEADER} Dock5`;

/** Splits a line into words, honouring quotes, and separates a trailing comment. */
function words(line) {
  const out = [];
  let word = null;
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === '"') quoted = false;
      else word += c;
    } else if (c === '"') {
      quoted = true;
      word ??= '';
    } else if (/\s/.test(c)) {
      if (word !== null) out.push(word);
      word = null;
    } else if (word === null && (c === '#' || (c === '/' && line[i + 1] === '/'))) {
      return { words: out, comment: line.slice(i) };
    } else if (c === ';') {
      // Several commands on one line are left exactly as they are.
      return { words: [], comment: '' };
    } else {
      word = (word ?? '') + c;
    }
  }
  if (word !== null) out.push(word);
  return { words: out, comment: '' };
}

/** The known setting a line gives a value to, if it is one. */
function setting(line) {
  const { words: w, comment } = words(line);
  if (w.length < 2) return null;
  const prefixed = /^set[sr]?$/i.test(w[0]);
  const key = NAMES.get((prefixed ? w[1] : w[0]).toLowerCase());
  if (!key || w.length < (prefixed ? 3 : 2)) return null;
  return { key, value: w.slice(prefixed ? 2 : 1).join(' '), comment };
}

export function parse(text) {
  const values = {};
  const comments = {};
  const body = [];
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith(MARK)) continue;
    const found = setting(line);
    if (found) {
      // The last one wins, as it does when the server reads the file.
      values[found.key] = found.value;
      if (found.comment) comments[found.key] = found.comment;
    } else body.push(line);
  }
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body.at(-1).trim()) body.pop();
  return { values, comments, body };
}

/** Quotes cannot be escaped in a cfg value, and a value cannot run onto a second line. */
const clean = (value) => String(value).replaceAll('"', "'").replace(/[\r\n]+/g, ' ');
const argument = (value) => (/^[\w.:-]+$/.test(value) ? value : `"${value}"`);

export function serialize({ values, comments, body }) {
  const out = [`${MARK}: settings are grouped here. Edit them on the Config page or by hand.`];
  for (const [title, keys] of SECTIONS) {
    const lines = keys
      .filter(([key]) => String(values[key] ?? '') !== '')
      .map(([key, command]) => `${command} ${argument(clean(values[key]))}${comments[key] ? ` ${comments[key]}` : ''}`);
    if (lines.length) out.push('', `${MARK} section: ${title}`, ...lines);
  }
  out.push('', `${MARK} section: Resources, permissions and framework settings`, ...body);
  return `${out.join('\n')}\n`;
}

/** `ensure` and `start` lines, including ones switched off with a comment. */
export function resources(body) {
  return body.flatMap((line, index) => {
    const found = /^(\s*)((?:#|\/\/)\s*)?(ensure|start)\s+("?)([^\s"#;]+)\4\s*((?:#|\/\/).*)?$/i.exec(line);
    return found ? [{ index, name: found[5], on: !found[2] }] : [];
  });
}

export const toggleLine = (line, on) => (on ? line.replace(/^(\s*)(?:#|\/\/)\s*/, '$1') : `# ${line.trim()}`);

/** `set`, `setr` and `sets` lines for anything Dock5 has no field of its own for. */
export function others(body) {
  return body.flatMap((line, index) => {
    const { words: w, comment } = words(line);
    return w.length >= 3 && /^set[sr]?$/i.test(w[0]) ? [{ index, command: w[0], name: w[1], value: w.slice(2).join(' '), comment }] : [];
  });
}

export const otherLine = ({ command, name, comment }, value) => `${command} ${name} "${clean(value)}"${comment ? ` ${comment}` : ''}`;

/** Adds a line after the last resource, so it starts after what it may depend on. */
export function addResource(body, name) {
  const last = resources(body).at(-1);
  const at = last ? last.index + 1 : body.length;
  return [...body.slice(0, at), `ensure ${clean(name)}`, ...body.slice(at)];
}
