import { useRef, useState } from 'react';
import { ChevronRight, DatabaseZap, Download, File, FilePlus, Folder, FolderPlus, Pencil, Save, Trash2, Upload, X } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { size } from '../format.js';
import { Button, Card } from '../ui.jsx';
import { SkeletonRows } from '../loading.jsx';

const join = (dir, name) => (dir ? `${dir}/${name}` : name);

export default function Manager() {
  const { server, call, ask, toast } = useApp();
  const [dir, setDir] = useState('resources');
  const [open, setOpen] = useState(null); // { path, text, saved }
  const picker = useRef(null);
  const list = useLoad(() => invoke('fm_list', { path: dir }).catch((e) => { if (dir) { setDir(''); return []; } throw e; }), [dir]);
  const parts = dir ? dir.split('/') : [];
  const dirty = open && open.text !== open.saved;

  const leave = async () => !dirty || !!(await ask(`Discard your changes to ${open.path}?`, { confirm: 'Discard' }));
  const enter = async (next) => { if (await leave()) { setOpen(null); setDir(next); } };
  const openFile = async (path) => {
    if (!(await leave())) return;
    const text = await call('fm_read', { path });
    // `call` answers true for an empty file.
    if (text !== undefined) setOpen({ path, text: text === true ? '' : text, saved: text === true ? '' : text });
  };
  const store = async () => {
    if (await call('fm_write', { path: open.path, text: open.text })) { setOpen({ ...open, saved: open.text }); toast('Saved'); list.reload(); }
  };
  const create = async (folder) => {
    const name = await ask(folder ? 'Name of the new folder' : 'Name of the new file', { input: '', confirm: 'Create' });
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

  return (
    <div className={`explorer ${open ? 'editing' : ''}`}>
      <Card
        className="drop"
        title={<span className="crumbs">
          <button type="button" onClick={() => enter('')}>{server.name}</button>
          {parts.map((part, i) => <span key={i}><ChevronRight size={14} /><button type="button" onClick={() => enter(parts.slice(0, i + 1).join('/'))}>{part}</button></span>)}
        </span>}
        action={<div className="row">
          <Button variant="ghost" icon={FilePlus} onClick={() => create(false)}>File</Button>
          <Button variant="ghost" icon={FolderPlus} onClick={() => create(true)}>Folder</Button>
          <Button icon={Upload} onClick={() => picker.current.click()}>Upload</Button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { const files = [...e.target.files]; e.target.value = ''; upload(files); }} />
        </div>}
      >
        <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload([...e.dataTransfer.files]); }}>
          {list.loading && <SkeletonRows rows={6} />}
          <table><tbody>
            {(list.data ?? []).map((entry) => (
              <tr key={entry.name} className={open?.path === join(dir, entry.name) ? 'selected' : ''}>
                <td><button type="button" className="entry" onClick={() => (entry.dir ? enter(join(dir, entry.name)) : openFile(join(dir, entry.name)))}>
                  {entry.dir ? <Folder size={17} /> : <File size={17} />}{entry.name}</button></td>
                <td className="dim">{entry.dir ? '' : size(entry.size)}</td>
                <td className="right">
                  {/\.sql$/i.test(entry.name) && server.db && <Button variant="ghost" icon={DatabaseZap} title="Import into the database" onClick={() => importSql(entry)} />}
                  {!entry.dir && <Button variant="ghost" icon={Download} title="Download" onClick={() => download(entry)} />}
                  <Button variant="ghost" icon={Pencil} title="Rename" onClick={() => rename(entry)} />
                  <Button variant="danger" icon={Trash2} title="Delete" onClick={() => remove(entry)} />
                </td>
              </tr>
            ))}
          </tbody></table>
          {list.data && !list.data.length && <p className="dim">This folder is empty. Drop files here to upload them.</p>}
          {list.error && <p className="warning">{list.error}</p>}
        </div>
      </Card>
      {open && (
        <Card
          title={`${open.path.split('/').pop()}${dirty ? ' •' : ''}`}
          action={<div className="row">
            <Button variant="solid" icon={Save} disabled={!dirty} onClick={store}>Save</Button>
            <Button variant="ghost" icon={X} title="Close" onClick={async () => { if (await leave()) setOpen(null); }} />
          </div>}
        >
          <textarea className="editor" spellCheck="false" value={open.text}
            onChange={(e) => setOpen({ ...open, text: e.target.value })}
            onKeyDown={(e) => { if (e.ctrlKey && e.key === 's') { e.preventDefault(); if (dirty) store(); } }} />
        </Card>
      )}
    </div>
  );
}
