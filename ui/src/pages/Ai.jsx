import { useState } from 'react';
import { Bot, Copy, Download } from 'lucide-react';
import { invoke, web } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { Button, Card, Chip, Page } from '../ui.jsx';
import { SkeletonCard } from '../loading.jsx';

export default function Ai() {
  const { settings, server, call, toast, save } = useApp();
  const info = useLoad(() => invoke('mcp_info'), [settings.mcp_enabled, settings.mcp_port]);
  const bridge = useLoad(() => invoke('fivem_mcp_state'), [server?.path]);
  const [licenses, setLicenses] = useState(null);
  const players = useLoad(() => invoke('known_players'), [server?.path]);
  const port = settings.mcp_port;
  const token = info.data?.token ?? '';
  const connect = `claude mcp add --transport http dock5 http://127.0.0.1:${port}/mcp --header "Authorization: Bearer ${token}"`;
  const b = bridge.data;
  const typed = licenses ?? b?.authorized.join('\n') ?? '';
  const ids = typed.split('\n').map((id) => id.trim()).filter(Boolean);

  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it.', true); }
  };
  const Command = ({ children }) => (
    <div className="command"><code>{children}</code><Button variant="ghost" icon={Copy} title="Copy" onClick={() => copy(children)} /></div>
  );

  if (info.loading || bridge.loading) {
    return <Page title="AI"><div className="split-row even"><SkeletonCard /><SkeletonCard /></div></Page>;
  }

  return (
    <Page title="AI" chip={<Chip><i className={`live ${info.data?.running ? 'on' : ''}`} />{info.data?.running ? 'AI access on' : 'AI access off'}</Chip>}>
      <div className="split-row even">
        <Card title="Connect your AI to Dock5" note="Model Context Protocol, on this machine only">
          <label className="choice"><input type="checkbox" checked={settings.mcp_enabled} onChange={(e) => save({ mcp_enabled: e.target.checked })} />
            <span><b>Let an AI assistant connect</b><small>It can see servers, logs, files and databases.</small></span></label>
          <label className="choice"><input type="checkbox" checked={settings.mcp_write} disabled={!settings.mcp_enabled} onChange={(e) => save({ mcp_write: e.target.checked })} />
            <span><b>Let it change things too</b><small>Start and stop servers, edit files, write to databases. A changed resource runs as code on your server.</small></span></label>
          {settings.mcp_enabled && <>
            <p className="dim small">For Claude Code, run this once. The token is a password, so keep it private.</p>
            <Command>{connect}</Command>
            {web && <p className="dim small">From your own PC, the SSH tunnel also needs -L {port}:127.0.0.1:{port}</p>}
          </>}
        </Card>

        <Card title="fivem-mcp" note="Lets Claude test resources inside a running game" action={<Chip>{b?.installed ? 'Installed' : 'Not installed'}</Chip>}>
          <p className="dim small">A separate, MIT-licensed project by juliantsu. Dock5 downloads version {b?.commit.slice(0, 7)} and adds its bridge resource to {server?.name ?? 'the selected server'}. It gives authorized players' game clients to the AI, so use it on a development server.</p>
          <div className="field">Who may use it
            {players.data?.length ? (
              <div className="pick-list">
                {players.data.map((p) => (
                  <div className="pick-row" key={p.license}>
                    <label title={p.license}>
                      <input type="checkbox" checked={ids.includes(p.license)} onChange={(e) => setLicenses((e.target.checked ? [...ids, p.license] : ids.filter((id) => id !== p.license)).join('\n'))} />
                      <span><b>{p.name}</b> <small>{p.seen ? `last seen ${new Date(p.seen * 1000).toLocaleDateString()}` : ''}</small></span>
                    </label>
                  </div>
                ))}
              </div>
            ) : <p className="small">Join your server once and your name appears here to tick.</p>}
          </div>
          <details open={!players.data?.length || undefined}>
            <summary>Type license identifiers instead</summary>
            <textarea aria-label="License identifiers, one per line" value={typed} onChange={(e) => setLicenses(e.target.value)} placeholder="license:0123456789abcdef0123456789abcdef01234567" />
          </details>
          <div><Button variant="solid" icon={b?.installed ? Bot : Download} disabled={!server} onClick={async () => {
            if (await call('fivem_mcp_install', { licenses: typed.split('\n') })) { toast('Added. Restart the server from txAdmin.'); bridge.reload(); }
          }}>{b?.installed ? 'Save who may use it' : 'Add to this server'}</Button></div>
          {b?.installed && <>
            <p className="dim small">Then on the PC that runs FiveM (needs Node 20 or newer):</p>
            {!web && b.source ? <>
              <Command>{`cd "${b.source}"; npm install; npm run build`}</Command>
              <Command>{`claude mcp add fivem-mcp --env FIVEM_BRIDGE_TOKEN=${b.token} -- node "${b.source.replaceAll('\\', '/')}/dist/index.js"`}</Command>
            </> : <>
              <Command>{`git clone https://github.com/juliantsu/fivem-mcp.git; cd fivem-mcp; git checkout ${b.commit}; cd mcp-server; npm install; npm run build`}</Command>
              <Command>{`claude mcp add fivem-mcp --env FIVEM_BRIDGE_TOKEN=${b.token} -- node "$PWD/dist/index.js"`}</Command>
            </>}
          </>}
        </Card>
      </div>
    </Page>
  );
}
