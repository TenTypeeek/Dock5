// The guides from docs/, read inside the app, so there is one copy of the words.
import { useState } from 'react';
import { Copy } from 'lucide-react';
import beginners from '../../../docs/BEGINNERS.md?raw';
import tebex from '../../../docs/TEBEX.md?raw';
import dock5 from '../../../docs/DOCK5.md?raw';
import { web } from '../api.js';
import { outcomes, useApp } from '../context.js';
import { Card, Page, Segmented } from '../ui.jsx';

const GUIDES = { 'BEGINNERS.md': beginners, 'DOCK5.md': dock5, 'TEBEX.md': tebex };
const TABS = [{ value: 'BEGINNERS.md', label: 'FiveM basics' }, { value: 'DOCK5.md', label: 'Using Dock5' }, { value: 'TEBEX.md', label: 'Tebex store' }];

/** Text to copy, with its button. */
export function Snippet({ text }) {
  const { toast } = useApp();
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); outcomes.ok += 1; toast('Copied'); } catch { toast(text); }
  };
  return (
    <div className="snippet">
      <pre>{text}</pre>
      <button type="button" className="icon-btn" aria-label="Copy" title="Copy" onClick={copy}><Copy size={15} /></button>
    </div>
  );
}

/** `code`, **bold** and [links] inside a line. */
function inline(text, open) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/).map((part, i) => {
    if (part.startsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**')) return <b key={i}>{part.slice(2, -2)}</b>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link) return <button type="button" className="link" key={i} onClick={() => open(link[2])}>{link[1]}</button>;
    return part;
  });
}

/** The little of Markdown the guides use: headings, paragraphs, lists and code blocks. */
function sections(markdown) {
  const out = [{ title: '', blocks: [] }];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const blocks = out.at(-1).blocks;
    const item = /^(\s*)(-|\d+\.) (.*)$/.exec(line);
    if (line.startsWith('## ')) out.push({ title: line.slice(3), blocks: [] });
    else if (line.startsWith('# ') || !line.trim()) continue;
    else if (line.startsWith('```')) {
      const code = [];
      for (i += 1; i < lines.length && !lines[i].startsWith('```'); i += 1) code.push(lines[i]);
      blocks.push({ code: code.join('\n') });
    } else if (item) {
      const [, indent, mark, text] = item;
      const entry = { text, nested: indent.length > 1, number: mark === '-' ? null : Number.parseInt(mark, 10) };
      if (blocks.at(-1)?.list) blocks.at(-1).list.push(entry);
      else blocks.push({ list: [entry] });
    } else blocks.push({ text: line });
  }
  return out;
}

function Block({ block, open }) {
  if (block.code !== undefined) return <Snippet text={block.code} />;
  if (block.list) {
    return (
      <ul>{block.list.map((e, i) => (
        <li key={i} className={e.nested ? 'nested' : ''}><span className="mark">{e.number ?? '•'}</span><span>{inline(e.text, open)}</span></li>
      ))}</ul>
    );
  }
  return <p>{inline(block.text, open)}</p>;
}

export default function Learn() {
  const { toast } = useApp();
  const [tab, setTab] = useState('BEGINNERS.md');
  const open = async (href) => {
    if (GUIDES[href]) return setTab(href);
    // The desktop window cannot open a browser tab, so the address is copied there instead.
    if (web) return window.open(href, '_blank', 'noopener');
    try { await navigator.clipboard.writeText(href); toast('Address copied. Paste it into your browser.'); } catch { toast(href); }
    return undefined;
  };
  const [intro, ...rest] = sections(GUIDES[tab]);
  return (
    <Page title="Learn" toolbar={<Segmented options={TABS} value={tab} onChange={setTab} />}>
      <div className="doc">
        {intro.blocks.map((b, i) => <Block key={i} block={b} open={open} />)}
        {rest.map((s) => <Card key={`${tab}:${s.title}`} title={s.title}>{s.blocks.map((b, i) => <Block key={i} block={b} open={open} />)}</Card>)}
      </div>
    </Page>
  );
}
