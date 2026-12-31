// Why a port does not load, and the exact commands that open it.
import { useEffect, useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import { invoke, web } from './api.js';
import { useApp, useLoad } from './context.js';
import { Modal } from './pickers.jsx';
import { Button } from './ui.jsx';

const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
/** The panel is being viewed through an SSH tunnel: only forwarded ports exist on this computer. */
export const tunnelled = web && local;

/** `offset` is how far up the server offers txAdmin over HTTPS; 0 when it does not. */
export function txAdminLink(state, offset = 0) {
  const link = state.pin && !state.registered ? `/addMaster/pin#${state.pin}` : '';
  const proxied = offset > 0 && !local;
  return `${proxied ? 'https' : 'http'}://${location.hostname}:${state.port + (proxied ? offset : 0)}${link}`;
}

function Command({ text }) {
  const { toast } = useApp();
  return (
    <div className="command">
      <code>{text}</code>
      <Button variant="ghost" icon={Copy} title="Copy" aria-label="Copy command" onClick={async () => {
        try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Select the text and copy it.', true); }
      }} />
    </div>
  );
}

/** `txadmin` is set when the person was on their way to txAdmin. */
export default function PortHelp({ txadmin, close }) {
  const { server, linux, me } = useApp();
  const offset = local ? 0 : me?.txadminOffset ?? 0;
  const found = useLoad(() => invoke('address'), []);
  const [listening, setListening] = useState(null);
  useEffect(() => {
    let live = true;
    const check = () => invoke('ports_state').then((s) => live && setListening(s), () => {});
    check();
    const timer = setInterval(check, 3000);
    return () => { live = false; clearInterval(timer); };
  }, [server?.path, server?.port, server?.txa_port]);
  if (!server) return null;

  const { port, txa_port: txa } = server;
  const state = (on, port_) => (
    <span className="listen"><i className={`live ${on ? 'on' : ''}`} />{listening === null ? 'Checking' : on ? `Listening on ${port_}` : `Nothing on ${port_} yet`}</span>
  );

  return (
    <Modal title="Reaching your ports" note={`${server.name}: game ${port}, txAdmin ${txa}`} close={close} wide>
      <div className="row">{state(listening?.txadmin, txa)}{state(listening?.game, port)}</div>
      <p className="dim small">“Listening” means the program is running on that port on the server itself. If it is listening but does not load, the firewall or tunnel is in the way. If nothing is on it, start the server and look at the Console.</p>

      {offset > 0 && (
        <>
          <h3>txAdmin, in your browser</h3>
          <p className="small">It is at this address. If it does not load, run the line on the server:</p>
          <Command text={`https://${location.hostname}:${txa + offset}`} />
          <Command text={`sudo ufw allow ${txa + offset}/tcp`} />
        </>
      )}
      {web && !offset && (
        <>
          <h3>txAdmin, from your own PC</h3>
          <p className="small">Close your SSH tunnel and open it again with the new ports:</p>
          <Command text={`ssh -L ${location.port || 4500}:127.0.0.1:4500 -L ${txa}:127.0.0.1:${txa} YOUR_USER@${found.data?.address ?? 'YOUR_SERVER_IP'}`} />
        </>
      )}

      <h3>The game port, so players can join</h3>
      {linux ? (
        <>
          <p className="small">Run on the server. It needs both lines:</p>
          <Command text={`sudo ufw allow ${port}/tcp`} />
          <Command text={`sudo ufw allow ${port}/udp`} />
          <p className="dim small">Your hosting company may have its own firewall, and a virtual machine or router needs the port forwarded too.</p>
        </>
      ) : (
        <>
          <p className="small">Run in PowerShell opened as administrator. It needs both lines:</p>
          <Command text={`New-NetFirewallRule -DisplayName "FiveM ${port} TCP" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`} />
          <Command text={`New-NetFirewallRule -DisplayName "FiveM ${port} UDP" -Direction Inbound -Protocol UDP -LocalPort ${port} -Action Allow`} />
          <p className="dim small">Behind a home router, forward the port there too.</p>
        </>
      )}

      {txadmin && (
        <div className="row end">
          <button type="button" className="btn outline" onClick={close}>Cancel</button>
          <button type="button" className="btn solid" onClick={() => {
            localStorage.setItem(`dock5Tunnel:${txadmin.port}`, '1');
            window.open(txAdminLink(txadmin, offset), '_blank', 'noopener');
            close();
          }}><ExternalLink size={16} />My tunnel has it, open txAdmin</button>
        </div>
      )}
    </Modal>
  );
}
