// Common console errors, and what to do about them in plain words.

/** [pattern, what happened, what to do]. Groups in the pattern fill $1, $2... */
const KNOWN = [
  [/Couldn't find resource ([^\s.]+)/i, 'The resource $1 is listed to start but is not there.', 'Check the folder name in resources, or remove it on the Config page.'],
  [/Could not find dependency (\S+) for resource ([^\s.]+)/i, '$2 needs $1, which is missing.', 'Install $1 and move it above $2 on the Config page.'],
  [/SCRIPT ERROR: @([^/]+)\/([^:]+):(\d+): (.+)/, 'The script $1 crashed in $2, line $3: $4', 'Check that what it needs is installed and starts first, and that its settings are filled in. If so, send this line to its maker.'],
  [/No such export (\S+) in resource ([\w-]+)/i, 'Something asked $2 for "$1", which it does not have.', 'Start $2 before the script that uses it, or update $2.'],
  [/No license key was specified/i, 'There is no license key.', 'Get a free one at portal.cfx.re and paste it on the Config page.'],
  [/invalid key specified|could not authenticate server license key/i, 'Cfx.re did not accept the license key.', 'Copy the key again from portal.cfx.re, or make a new one.'],
  [/(couldn't|could not) bind/i, 'A port is already in use.', 'Press Terminate, start again, or pick new ports on the Home page.'],
  [/Access denied for user|ECONNREFUSED|unable to establish a connection to the database/i, 'A script cannot reach the database.', 'Check the database is running, and the Database connection on the Config page.'],
  [/Table '([^']+)' doesn't exist/i, 'The database table $1 is missing.', 'Import the .sql file that came with the script, on the Database page.'],
  [/server thread hitch warning/i, 'The server froze for a moment.', 'Once in a while is normal. If it repeats, switch off recently added resources one at a time.'],
  [/\[store\] (could not give|no reward called)/, 'A store purchase could not be handed out.', 'Open the Store page: Purchases says why.'],
];

/** The known problems among these lines, each once, newest first. */
export function explain(lines) {
  const found = new Map();
  for (const line of lines) {
    for (const [pattern, what, fix] of KNOWN) {
      const match = pattern.exec(line);
      if (!match) continue;
      const fill = (text) => text.replace(/\$(\d)/g, (_, n) => match[n] ?? '');
      const problem = { what: fill(what), fix: fill(fix), line };
      found.delete(problem.what);
      found.set(problem.what, problem);
      break;
    }
  }
  return [...found.values()].reverse().slice(0, 8);
}
