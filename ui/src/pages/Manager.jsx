// The file viewer: a folder tree beside the open folder or file.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Copy, DatabaseZap, LayoutGrid, List, Download, File, FileArchive, FilePlus, Folder, FolderInput, FolderOpen, FolderPlus, PackageOpen, Pencil, Save, Search, Trash2, Upload, X } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp } from '../context.js';
import { useUnsaved } from '../unsaved.js';
import { size } from '../format.js';
import { Modal } from '../pickers.jsx';
import { Button } from '../ui.jsx';
import { SkeletonRows } from '../loading.jsx';

const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const parent = (path) => path.split('/').slice(0, -1).join('/');
/** New files with these names start with the usual contents. */
const STARTERS = {
  'fxmanifest.lua': "fx_version 'cerulean'\ngame 'gta5'\n\nclient_script 'client.lua'\nserver_script 'server.lua'\n",
  'client.lua': '-- Runs on each player\'s game.\n',
  'server.lua': '-- Runs on the server.\n',
  'config.lua': 'Config = {}\n',
};

const kind = (name) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'txt').toUpperCase();

export default function Manager() {
  const { server, call, ask, toast } = useApp();
  const [folders, setFolders] = useState({}); // path -> entries, once loaded
  const [expanded, setExpanded] = useState(() => new Set(['resources']));
  const [dir, setDir] = useState('resources');
  const [open, setOpen] = useState(null); // { path, text, saved }
  const [mode, setMode] = useState(localStorage.getItem('dock5Files') ?? 'grid');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(null); // null while searching
  const [moving, setMoving] = useState(null);
  // Bumped after a change, so search results are looked up again.
  const [changes, setChanges] = useState(0);
  const picker = useRef(null);
  const gutter = useRef(null);
  const parts = dir ? dir.split('/') : [];
  const dirty = open && open.text !== open.saved;
  useUnsaved(dirty ? open.path : '');

  const fetch = useCallback(async (path) => {
    const entries = await invoke('fm_list', { path });
    setFolders((f) => ({ ...f, [path]: entries }));
  }, []);
  useEffect(() => {
    fetch('').catch((e) => toast(e, true));
    // A server without a resources folder opens at its top.
    fetch('resources').catch(() => { setFolders((f) => ({ ...f, resources: [] })); setDir(''); });
  }, [fetch, toast]);

  useEffect(() => {
    if (!query.trim()) return undefined;
    let live = true;
    setFound(null);
    const timer = setTimeout(() => invoke('fm_search', { text: query }).then((r) => live && setFound(r), (e) => { if (live) { setFound([]); toast(e, true); } }), 300);
    return () => { live = false; clearTimeout(timer); };
  }, [query, changes, toast]);

  const list = {
    data: folders[dir],
    reload: () => { setChanges((n) => n + 1); Object.keys(folders).forEach((path) => fetch(path).catch(() => setFolders(({ [path]: gone, ...rest }) => rest))); },
  };

  const show = (next) => { setMode(next); localStorage.setItem('dock5Files', next); };
  const leave = async () => !dirty || !!(await ask(`Discard your changes to ${open.path}?`, { confirm: 'Discard' }));
  const toggle = async (path) => {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else { next.add(path); if (!folders[path]) await fetch(path).catch((e) => toast(e, true)); }
    setExpanded(next);
  };
  const enter = async (path) => {
    if (!(await leave())) return;
    setOpen(null);
    setDir(path);
    if (path && !expanded.has(path)) await toggle(path);
  };
  const openFile = async (path) => {
    if (open?.path === path || !(await leave())) return;
    const text = await call('fm_read', { path });
    // `call` answers true for an empty file.
    if (text !== undefined) { setDir(parent(path)); setOpen({ path, text: text === true ? '' : text, saved: text === true ? '' : text }); }
  };
  const store = async () => {
    if (await call('fm_write', { path: open.path, text: open.text })) { setOpen({ ...open, saved: open.text }); toast('Saved'); list.reload(); }
  };
  const create = async (folder) => {
    const suggestions = folder ? ['client', 'server', 'shared', 'html', 'locales'] : Object.keys(STARTERS).map((value) => ({ value, note: 'with a starting point' }));
    const name = await ask(`Name of the new ${folder ? 'folder' : 'file'} in ${dir || server.name}`, { input: '', suggestions, confirm: 'Create' });
    if (!name) return;
    const path = join(dir, name.trim());
    if (!(await call('fm_create', { path, dir: folder }))) return;
    if (!folder && STARTERS[name.trim()]) await call('fm_write', { path, text: STARTERS[name.trim()] });
    list.reload();
  };
  const rename = async (entry) => {
    const name = await ask(`Rename ${entry.name} to`, { input: entry.name, confirm: 'Rename' });
    if (name && name !== entry.name && (await call('fm_rename', { from: join(dir, entry.name), to: join(dir, name.trim()) }))) { setOpen(null); list.reload(); }
  };
  const remove = async (entry) => {
    if (!(await ask(`Delete ${entry.name}${entry.dir ? ' and everything in it' : ''}? This cannot be undone.`, { confirm: 'Delete' }))) return;
    if (await call('fm_delete', { path: join(dir, entry.name) })) { setOpen(null); list.reload(); }
  };
  const download = async (entry) => {
    const data = await call('fm_download', { path: join(dir, entry.name) });
    if (data === undefined) return;
    const bytes = Uint8Array.from(atob(data === true ? '' : data), (c) => c.charCodeAt(0));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes]));
    link.download = entry.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  };
  const upload = async (files) => {
    for (const file of files) {
      if (file.size > 40 * 1024 * 1024) { toast(`${file.name} is too large here. Use WinSCP.`, true); continue; }
      if (list.data?.some((e) => e.name === file.name) && !(await ask(`Replace ${file.name}?`, { confirm: 'Replace' }))) continue;
      const url = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(file); });
      await call('fm_upload', { path: join(dir, file.name), data: url.split(',')[1] ?? '' });
    }
    list.reload();
  };
  const importSql = async (entry) => {
    const names = await invoke('db_list').catch((e) => { toast(e, true); return null; });
    if (!names) return;
    const first = names.includes(server.db) ? [server.db, ...names.filter((n) => n !== server.db)] : names;
    if (!first.length) return toast('There is no database to import into. Create one first.', true);
    const db = await ask(`Run ${entry.name} against which database? It can overwrite existing tables.`, { choices: first.map((n) => ({ value: n, label: n })), confirm: 'Import' });
    if (db && (await call('fm_import', { db, path: join(dir, entry.name) }))) toast(`Imported into ${db}`);
  };
  const move = async (entry, to) => {
    setMoving(null);
    if (await call('fm_rename', { from: join(dir, entry.name), to: join(to, entry.name) })) { toast(`Moved to ${to || server.name}`); list.reload(); }
  };
  const zip = async (entry) => {
    if (await call('fm_zip', { path: join(dir, entry.name) })) { toast(`Made ${entry.name}.zip`); list.reload(); }
  };
  const unzip = async (entry) => {
    const folder = await call('fm_unzip', { path: join(dir, entry.name) });
    if (folder) { toast(`Unzipped into ${folder}`); list.reload(); }
  };
  const result = async (hit) => {
    if (!(await leave())) return;
    setOpen(null);
    setQuery('');
    if (hit.dir) { setDir(hit.path); await fetch(hit.path).catch((e) => toast(e, true)); return; }
    const text = await call('fm_read', { path: hit.path });
    const value = text === true ? '' : text;
    setDir(parent(hit.path));
    await fetch(parent(hit.path)).catch(() => {});
    if (text !== undefined) setOpen({ path: hit.path, text: value, saved: value });
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(open.text); toast('File copied'); } catch { toast('Select the text and copy it.', true); }
  };

  const actionsFor = (entry) => (
    <>
      {/\.sql$/i.test(entry.name) && <button type="button" className="icon-btn" title="Import into the database" aria-label={`Import ${entry.name} into the database`} onClick={() => importSql(entry)}><DatabaseZap size={14} /></button>}
      {/\.zip$/i.test(entry.name) && !entry.dir ? <button type="button" className="icon-btn" title="Unzip" aria-label={`Unzip ${entry.name}`} onClick={() => unzip(entry)}><PackageOpen size={14} /></button>
        : <button type="button" className="icon-btn" title="Zip" aria-label={`Zip ${entry.name}`} onClick={() => zip(entry)}><FileArchive size={14} /></button>}
      <button type="button" className="icon-btn" title="Move to…" aria-label={`Move ${entry.name}`} onClick={() => setMoving(entry)}><FolderInput size={14} /></button>
      {!entry.dir && <button type="button" className="icon-btn" title="Download" aria-label={`Download ${entry.name}`} onClick={() => download(entry)}><Download size={14} /></button>}
      <button type="button" className="icon-btn" title="Rename" aria-label={`Rename ${entry.name}`} onClick={() => rename(entry)}><Pencil size={14} /></button>
      <button type="button" className="icon-btn bad" title="Delete" aria-label={`Delete ${entry.name}`} onClick={() => remove(entry)}><Trash2 size={14} /></button>
    </>
  );

  const branch = (path, depth) => (folders[path] ?? []).map((entry) => {
    const full = join(path, entry.name);
    const isOpen = entry.dir && expanded.has(full);
    const current = open ? open.path === full : entry.dir && dir === full;
    return (
      <li key={full}>
        <button type="button" role="treeitem" aria-expanded={entry.dir ? isOpen : undefined} aria-current={current ? 'true' : undefined} title={entry.name}
          style={{ paddingLeft: 10 + depth * 16 }}
          onClick={async () => { if (!entry.dir) return openFile(full); if (current) return toggle(full); return enter(full); }}>
          {entry.dir ? <ChevronRight size={13} className="turn" /> : <span className="spacer" />}
          {entry.dir ? (isOpen ? <FolderOpen size={15} /> : <Folder size={15} />) : <File size={15} />}
          <span>{entry.name}</span>
        </button>
        {isOpen && <ul role="group">{branch(full, depth + 1)}</ul>}
      </li>
    );
  });

  const name = open?.path.split('/').pop();
  const lines = open ? open.text.split('\n').length : 0;

  return (
    <div className="viewer">
      <aside className="viewer-tree">
        <div className="viewer-head">
          <button type="button" className="root" onClick={() => enter('')}>{server.name}</button>
          <span className="grow" />
          <button type="button" className="icon-btn" title="New file" aria-label="New file" onClick={() => create(false)}><FilePlus size={15} /></button>
          <button type="button" className="icon-btn" title="New folder" aria-label="New folder" onClick={() => create(true)}><FolderPlus size={15} /></button>
          <button type="button" className="icon-btn" title="Upload" aria-label="Upload" onClick={() => picker.current.click()}><Upload size={15} /></button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { const files = [...e.target.files]; e.target.value = ''; upload(files); }} />
        </div>
        <label className="pma-filter"><Search size={14} /><input value={query} onChange={async (e) => { const next = e.target.value; if (open) { if (!(await leave())) return; setOpen(null); } setQuery(next); }} placeholder="Find a file or folder" aria-label="Find a file or folder" /></label>
        {!folders[''] && <SkeletonRows rows={6} />}
        <ul role="tree" aria-label="Server files">{branch('', 0)}</ul>
      </aside>

      <section className="viewer-main" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload([...e.dataTransfer.files]); }}>
        <div className="viewer-head">
          {open ? <>
            <span className="badge-kind">{kind(name)}</span>
            <span className="path grow">{open.path}{dirty && <i className="unsaved" title="Unsaved changes" />}</span>
            <button type="button" className="icon-btn" title="Copy" aria-label="Copy file contents" onClick={copy}><Copy size={15} /></button>
            <button type="button" className="icon-btn" title="Download" aria-label="Download" onClick={() => download({ name })}><Download size={15} /></button>
            <Button variant="solid" icon={Save} busyLabel="Saving" doneLabel="Saved" disabled={!dirty} onClick={store}>Save</Button>
            <button type="button" className="icon-btn" title="Close" aria-label="Close file" onClick={async () => { if (await leave()) setOpen(null); }}><X size={16} /></button>
          </> : <>
            <ol className="trail grow">
              <li><button type="button" onClick={() => enter('')}>{server.name}</button></li>
              {parts.map((part, i) => <li key={i}><button type="button" onClick={() => enter(parts.slice(0, i + 1).join('/'))}>{part}</button></li>)}
            </ol>
            <span className="dim">{list.data?.length ?? 0} items</span>
            <span className="view-switch">
              <button type="button" className="icon-btn" title="Cards" aria-label="Card view" aria-pressed={mode === 'grid'} onClick={() => show('grid')}><LayoutGrid size={15} /></button>
              <button type="button" className="icon-btn" title="Details" aria-label="Details view" aria-pressed={mode === 'details'} onClick={() => show('details')}><List size={15} /></button>
            </span>
          </>}
        </div>

        {query.trim() && !open ? (
          <div className="listing">
            {!found && <SkeletonRows rows={6} />}
            <ul className="found">
              {(found ?? []).map((hit) => <li key={hit.path}><button type="button" className="entry" onClick={() => result(hit)}>{hit.dir ? <Folder size={16} /> : <File size={16} />}{hit.path}</button></li>)}
            </ul>
            {found && !found.length && <p className="dim pad">Nothing is named like that.</p>}
            {found?.length === 200 && <p className="dim pad">The first 200 are shown. Type more to narrow it down.</p>}
          </div>
        ) : open ? (
          <div className="code">
            <pre ref={gutter} aria-hidden="true">{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
            <textarea spellCheck="false" wrap="off" value={open.text} aria-label={open.path}
              onScroll={(e) => { gutter.current.scrollTop = e.currentTarget.scrollTop; }}
              onChange={(e) => setOpen({ ...open, text: e.target.value })}
              onKeyDown={(e) => { if (e.ctrlKey && e.key === 's') { e.preventDefault(); if (dirty) store(); } }} />
          </div>
        ) : (
          <div className="listing">
            {!list.data && <SkeletonRows rows={6} />}
            {mode === 'details' ? (
              <Details entries={list.data ?? []} path={dir} open={(entry) => (entry.dir ? enter(join(dir, entry.name)) : openFile(join(dir, entry.name)))} actions={actionsFor} />
            ) : (
            <ul className="files">
              {(list.data ?? []).map((entry) => (
                <li key={entry.name} className="file-card">
                  <button type="button" className="file-open" title={entry.name} onClick={() => (entry.dir ? enter(join(dir, entry.name)) : openFile(join(dir, entry.name)))}>
                    <FileArt entry={entry} />
                    <b>{entry.name}</b>
                    <small>{entry.dir ? 'Folder' : size(entry.size)}</small>
                  </button>
                  <div className="file-actions">{actionsFor(entry)}</div>
                </li>
              ))}
            </ul>
            )}
            {list.data && !list.data.length && <p className="dim pad">This folder is empty. Drop files here to upload them.</p>}
          </div>
        )}
      </section>
      {moving && <MoveTo entry={moving} from={dir} root={server.name} close={() => setMoving(null)} done={(to) => move(moving, to)} />}
    </div>
  );
}

/** Picks the folder to move something into. */
function MoveTo({ entry, from, root, close, done }) {
  const [at, setAt] = useState(from);
  const [inside, setInside] = useState(null);
  useEffect(() => {
    let live = true;
    setInside(null);
    invoke('fm_list', { path: at }).then((found) => live && setInside(found.filter((e) => e.dir)), () => live && setInside([]));
    return () => { live = false; };
  }, [at]);
  const itself = join(from, entry.name);
  // A folder cannot go into itself.
  const choices = (inside ?? []).filter((e) => !(entry.dir && join(at, e.name) === itself));

  return (
    <Modal title={`Move ${entry.name}`} note="Open the folder it should go into" close={close} wide>
      <ol className="trail">
        <li><button type="button" onClick={() => setAt('')}>{root}</button></li>
        {at.split('/').filter(Boolean).map((part, i, all) => <li key={i}><button type="button" onClick={() => setAt(all.slice(0, i + 1).join('/'))}>{part}</button></li>)}
      </ol>
      <div className="pick-list tall">
        {!inside && <SkeletonRows rows={5} />}
        {choices.map((e) => <button type="button" className="pick-item" key={e.name} onClick={() => setAt(join(at, e.name))}><Folder size={15} />{e.name}</button>)}
        {inside && !choices.length && <p className="dim pad">No folders in here.</p>}
      </div>
      <div className="row end">
        <button type="button" className="btn outline" onClick={close}>Cancel</button>
        <button type="button" className="btn solid" disabled={at === from} onClick={() => done(at)}>Move here</button>
      </div>
    </Modal>
  );
}

/** A folder, or a sheet of paper labelled with the file's type. */
function FileArt({ entry }) {
  if (entry.dir) return <span className="art folder"><Folder size={40} strokeWidth={1.2} /></span>;
  return (
    <span className="art sheet-art">
      <i /><i /><i />
      <em>{kind(entry.name)}</em>
    </span>
  );
}

const typeOf = (entry) => (entry.dir ? 'Folder' : `${kind(entry.name)} file`);
const when = (seconds) => (seconds ? new Date(seconds * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
const COLUMNS = [['name', 'Name'], ['modified', 'Date modified'], ['type', 'Type'], ['size', 'Size']];

/** A table with when each thing changed, what it is and how big, folders included. */
function Details({ entries, path, open, actions }) {
  const [sizes, setSizes] = useState({});
  const [sort, setSort] = useState({ by: 'name', down: false });
  const names = entries.map((e) => e.name).join('/');
  // Counting folders can take a while, so the table shows first and the sizes arrive after.
  useEffect(() => {
    let live = true;
    invoke('fm_sizes', { path }).then((found) => live && setSizes(Object.fromEntries(found.map((f) => [f.name, f]))), () => live && setSizes(null));
    return () => { live = false; };
  }, [path, names]);

  const sizeOf = (e) => (e.dir ? sizes?.[e.name]?.size : e.size);
  const value = { name: (e) => e.name.toLowerCase(), modified: (e) => e.modified, type: (e) => typeOf(e), size: (e) => sizeOf(e) ?? -1 }[sort.by];
  // Folders stay together at the top, as in Explorer.
  const sorted = [...entries].sort((a, b) => b.dir - a.dir || (value(a) < value(b) ? -1 : value(a) > value(b) ? 1 : 0) * (sort.down ? -1 : 1));

  return (
    <table className="details">
      <thead><tr>
        {COLUMNS.map(([id, label]) => (
          <th key={id} aria-sort={sort.by === id ? (sort.down ? 'descending' : 'ascending') : undefined} className={id === 'size' ? 'right' : ''}>
            <button type="button" onClick={() => setSort((s) => ({ by: id, down: s.by === id && !s.down }))}>
              {label}{sort.by === id && (sort.down ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}
            </button>
          </th>
        ))}
        <th />
      </tr></thead>
      <tbody>
        {sorted.map((entry) => (
          <tr key={entry.name}>
            <td><button type="button" className="entry" onClick={() => open(entry)}>{entry.dir ? <Folder size={16} /> : <File size={16} />}{entry.name}</button></td>
            <td className="dim nowrap">{when(entry.modified)}</td>
            <td className="dim nowrap">{typeOf(entry)}</td>
            <td className="right">
              {sizeOf(entry) === undefined ? <span className="dim">{sizes === null ? 'Unknown' : 'Counting…'}</span>
                : `${entry.dir && sizes?.[entry.name]?.partial ? 'over ' : ''}${size(sizeOf(entry))}`}
            </td>
            <td className="right">{actions(entry)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
