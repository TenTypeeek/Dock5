// Builds the signed Windows installer and the file installed copies check.
//   npm run release -- 1.2.0
// Needs the signing key at ~/.tauri/dock5.key. Keep that file private and backed up:
// without it, installed copies can never be updated again.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Give the new version, for example: npm run release -- 1.2.0');
  process.exit(1);
}
const key = path.join(os.homedir(), '.tauri', 'dock5.key');
if (!fs.existsSync(key)) {
  console.error(`The signing key is not at ${key}.`);
  process.exit(1);
}

/** Replaces the first match, and stops if there is none. */
function put(file, pattern, text) {
  const old = fs.readFileSync(file, 'utf8');
  if (!old.match(pattern)) throw new Error(`No version found in ${file}`);
  fs.writeFileSync(file, old.replace(pattern, text));
}
for (const file of ['package.json', 'src-tauri/tauri.conf.json']) put(file, /("version": )"[^"]+"/, `$1"${version}"`);
// The lock file names the project's version twice, both at its top.
put('package-lock.json', /("name": "dock5",\s*"version": )"[^"]+"/g, `$1"${version}"`);
for (const file of ['core/Cargo.toml', 'server/Cargo.toml', 'src-tauri/Cargo.toml']) put(file, /^version = "[^"]+"/m, `version = "${version}"`);

const signed = path.join(os.tmpdir(), 'dock5-release.json');
fs.writeFileSync(signed, JSON.stringify({ bundle: { createUpdaterArtifacts: true } }));
execSync(`npx tauri build --config "${signed}"`, {
  stdio: 'inherit',
  env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(key, 'utf8'), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' },
});

const name = `Dock5_${version}_x64-setup.exe`;
const built = path.join('target', 'release', 'bundle', 'nsis', name);
const out = path.join('release', version);
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(built, path.join(out, name));
fs.copyFileSync(`${built}.sig`, path.join(out, `${name}.sig`));
fs.writeFileSync(path.join(out, 'latest.json'), JSON.stringify({
  version,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature: fs.readFileSync(`${built}.sig`, 'utf8'),
      url: `https://github.com/TenTypeeek/Dock5/releases/download/v${version}/${name}`,
    },
  },
}, null, 2));
console.log(`\nDone. Commit and push, then publish a GitHub release with the three files in ${out}.\nThe tag must be exactly v${version}, with the v: installed copies look for the download there.`);
