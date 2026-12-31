// The file viewer: a folder tree beside the open folder or file.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Copy, DatabaseZap, Download, File, FilePlus, Folder, FolderOpen, FolderPlus, Pencil, Save, Trash2, Upload, X } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp } from '../context.js';
import { size } from '../format.js';
import { Button } from '../ui.jsx';
import { SkeletonRows } from '../loading.jsx';

const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const parent = (path) => path.split('/').slice(0, -1).join('/');
const kind = (name) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'txt').toUpperCase();

export default function Manager() {
  const { server, call, ask, toast } = useApp();
  const [folders, setFolders] = useState({}); // path -> entries, once loaded
  const [expanded, setExpanded] = useState(() => new Set(['resources']));
  const [dir, setDir] = useState('resources');
  const [open, setOpen] = useState(null); // { path, text, saved }
  const picker = useRef(null);
  const gutter = useRef(null);
  const parts = dir ? dir.split('/') : [];
  const dirty = open && open.text !== open.saved;

  const fetch = useCallback(async (path) => {
    const entries = await invoke('fm_list', { path });
    setFolders((f) => ({ ...f, [path]: entries }));
  }, []);
  useEffect(() => {
    fetch('').catch((e) => toast(e, true));
    // A server without a resources folder opens at its top.
    fetch('resources').catch(() => { setFolders((f) => ({ ...f, resources: [] })); setDir(''); });
  }, [fetch, toast]);

  const list = {
    data: folders[dir],
    reload: () => { Object.keys(folders).forEach((path) => fetch(path).catch(() => setFolders(({ [path]: gone, ...rest }) => rest))); },
  };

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
    const name = await ask(`Name of the new ${folder ? 'folder' : 'file'} in ${dir || server.name}`, { input: '', confirm: 'Create' });
    if (name && (await call('fm_create', { path: join(dir, name.trim()), dir: folder }))) list.reload();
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
    if (!(await ask(`Run ${entry.name} against the database "${server.db}"? It can overwrite existing tables.`, { confirm: 'Import' }))) return;
    if (await call('fm_import', { db: server.db, path: join(dir, entry.name) })) toast('Import finished');
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(open.text); toast('File copied'); } catch { toast('Select the text and copy it.', true); }
  };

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
          </>}
        </div>

        {open ? (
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
            <ul className="files">
              {(list.data ?? []).map((entry) => (
                <li key={entry.name} className="file-card">
                  <button type="button" className="file-open" title={entry.name} onClick={() => (entry.dir ? enter(join(dir, entry.name)) : openFile(join(dir, entry.name)))}>
                    <FileArt entry={entry} />
                    <b>{entry.name}</b>
                    <small>{entry.dir ? 'Folder' : size(entry.size)}</small>
                  </button>
                  <div className="file-actions">
                    {/\.sql$/i.test(entry.name) && server.db && <button type="button" className="icon-btn" title="Import into the database" aria-label={`Import ${entry.name} into the database`} onClick={() => importSql(entry)}><DatabaseZap size={14} /></button>}
                    {!entry.dir && <button type="button" className="icon-btn" title="Download" aria-label={`Download ${entry.name}`} onClick={() => download(entry)}><Download size={14} /></button>}
                    <button type="button" className="icon-btn" title="Rename" aria-label={`Rename ${entry.name}`} onClick={() => rename(entry)}><Pencil size={14} /></button>
                    <button type="button" className="icon-btn bad" title="Delete" aria-label={`Delete ${entry.name}`} onClick={() => remove(entry)}><Trash2 size={14} /></button>
                  </div>
                </li>
              ))}
            </ul>
            {list.data && !list.data.length && <p className="dim pad">This folder is empty. Drop files here to upload them.</p>}
          </div>
        )}
      </section>
    </div>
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
