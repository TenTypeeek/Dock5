// Tebex: connect the store, and decide what each package hands out in game.
import { useState } from 'react';
import { BookOpen, Pencil, Plus, Save, ShoppingBag, Trash2, X } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { SkeletonCard } from '../loading.jsx';
import { Combo, Modal } from '../pickers.jsx';
import Select from '../Select.jsx';
import { Button, Card, Chip, Empty, Page } from '../ui.jsx';
import { Snippet } from './Learn.jsx';

const KINDS = [{ value: 'money', label: 'Money' }, { value: 'item', label: 'Item' }, { value: 'custom', label: 'Custom' }];
const ACCOUNTS = [{ value: 'bank', label: 'Bank' }, { value: 'cash', label: 'Cash' }];
const command = (id) => `dock5_give {id} ${id} {transaction} {packageId} {purchaseQuantity}`;
const summary = (give) => give.map((g) => (g.kind === 'money' ? `${g.amount} ${g.name} money` : `${g.amount}× ${g.name}`)).join(', ');

export default function Store() {
  const { server } = useApp();
  if (!server) return <Page title="Store"><Empty icon={ShoppingBag} text="Create a server first." /></Page>;
  return <Editor key={server.path} />;
}

function Editor() {
  const { call, toast, ask, go } = useApp();
  const state = useLoad(() => invoke('tebex_state'), []);
  const [secret, setSecret] = useState('');
  const [editing, setEditing] = useState(null);
  const data = state.data;

  if (state.error) return <Page title="Store"><Empty icon={ShoppingBag} text={state.error} /></Page>;
  if (!data) return <Page title="Store"><SkeletonCard rows={6} /></Page>;
  if (!data.ready) {
    return <Page title="Store"><Empty icon={ShoppingBag} text="Finish the setup in txAdmin first. The store needs your server.cfg."><Button icon={BookOpen} onClick={() => go('learn')}>How to do that</Button></Empty></Page>;
  }

  const saveKey = async (value) => {
    if (!(await call('tebex_secret', { secret: value }))) return;
    setSecret('');
    toast(value ? 'Key saved. Restart the server, then press Continue in Tebex.' : 'Key removed. Restart the server.');
    state.reload();
  };
  const store = async (rewards) => {
    if (!(await call('tebex_save', { rewards }))) return false;
    toast(data.installed ? 'Saved' : 'Saved. Restart the server once so it loads the store.');
    state.reload();
    return true;
  };
  const remove = async (reward) => {
    if (await ask(`Delete the reward ${reward.id}? Take its command out of Tebex too, or buyers pay for nothing until a reward has that name again.`, { confirm: 'Delete' })) {
      await store(data.rewards.filter((r) => r.id !== reward.id));
    }
  };

  return (
    <Page
      title="Store"
      chip={<Chip tone={data.secret ? 'good' : 'warn'}>{data.secret ? 'Tebex key set' : 'Not connected'}</Chip>}
      toolbar={<>
        <span className="dim">Sell things on Tebex and hand them out in game</span>
        <span className="grow" />
        <Button icon={BookOpen} onClick={() => go('learn')}>Step by step guide</Button>
      </>}
    >
      <Card title="1. Connect your Tebex store">
        <p className="dim small">In Tebex: Integrations, Game Servers, Connect Game Server, Plugin. Copy the secret key and paste it here. It goes into server.cfg. Keep it private.</p>
        <form className="row" onSubmit={(e) => e.preventDefault()}>
          <input className="grow" type="password" autoComplete="new-password" aria-label="Tebex secret key" placeholder={data.secret ? 'A key is saved. Paste a new one to replace it.' : 'Tebex secret key'} value={secret} onChange={(e) => setSecret(e.target.value)} />
          <Button variant="solid" icon={Save} busyLabel="Saving" disabled={!secret.trim()} onClick={() => saveKey(secret.trim())}>Save key</Button>
          {data.secret && <Button variant="ghost" onClick={async () => { if (await ask('Remove the Tebex key? Purchases stop arriving until you add it again.', { confirm: 'Remove' })) await saveKey(''); }}>Remove</Button>}
        </form>
      </Card>

      <Card title="2. Rewards" note="What a package gives" action={<Button icon={Plus} onClick={() => setEditing({ id: '', give: [] })}>New reward</Button>}>
        <p className="dim small">
          {data.framework ? `Found ${data.framework}` : 'No framework found, so money rewards will not work'}
          {data.ox_inventory ? ' with ox_inventory.' : '.'}
        </p>
        {data.rewards.map((r) => (
          <div className="reward" key={r.id}>
            <div className="row">
              <b className="grow">{r.id}</b>
              <button type="button" className="icon-btn" aria-label={`Edit ${r.id}`} onClick={() => setEditing(r)}><Pencil size={15} /></button>
              <button type="button" className="icon-btn" aria-label={`Delete ${r.id}`} onClick={() => remove(r)}><Trash2 size={15} /></button>
            </div>
            <p className="dim small">{summary(r.give)}</p>
            <Snippet text={command(r.id)} />
          </div>
        ))}
        {!data.rewards.length && <p className="dim">No rewards yet. Press New reward, for example one called starter_pack.</p>}
      </Card>

      <Card title="3. Add the command to a package">
        <p className="dim small">Copy a reward’s command above. In Tebex, add it to a package as a game server command that runs when the package is purchased. For refunds and chargebacks add this one:</p>
        <Snippet text="dock5_cancel {transaction}" />
        <p className="dim small">Then test before selling. The guide shows how.</p>
      </Card>

      {editing && (
        <RewardForm reward={editing} data={data} close={() => setEditing(null)}
          save={async (reward) => {
            const others = data.rewards.filter((r) => r.id !== editing.id);
            if (others.some((r) => r.id === reward.id)) return toast(`There is already a reward called ${reward.id}.`, true);
            const at = data.rewards.findIndex((r) => r.id === editing.id);
            others.splice(at < 0 ? others.length : at, 0, reward);
            if (await store(others)) setEditing(null);
            return undefined;
          }} />
      )}
    </Page>
  );
}

const blank = { kind: 'item', name: '', amount: '1' };

function RewardForm({ reward, data, save, close }) {
  const [id, setId] = useState(reward.id);
  const [give, setGive] = useState(reward.give.length ? reward.give.map((g) => ({ ...g, amount: String(g.amount) })) : [blank]);
  const change = (i, next) => setGive((list) => list.map((g, n) => (n === i ? { ...g, ...next } : g)));
  const ready = id && give.length && give.every((g) => g.name && Number(g.amount) >= 1);
  return (
    <Modal title={reward.id ? 'Edit reward' : 'New reward'} note="Everything here is given together" close={close} wide>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (ready) save({ id, give: give.map((g) => ({ ...g, amount: Number(g.amount) })) }); }}>
        <label className="field">Name, without spaces<input autoFocus value={id} maxLength={32} placeholder="starter_pack" onChange={(e) => setId(e.target.value.replace(/[^\w-]/g, '_'))} /></label>
        {give.map((g, i) => (
          <div className="grant" key={i}>
            <Select label="Kind" value={g.kind} options={KINDS} onChange={(kind) => change(i, { kind, name: kind === 'money' ? 'bank' : '' })} />
            {g.kind === 'money'
              ? <Select label="Account" value={g.name} options={ACCOUNTS} onChange={(name) => change(i, { name })} />
              : <Combo aria-label={g.kind === 'item' ? 'Item name' : 'Function name'} placeholder={g.kind === 'item' ? 'Pick or type an item' : 'Pick a function'} value={g.name} onChange={(name) => change(i, { name })} suggestions={g.kind === 'item' ? data.items : data.custom} />}
            <input type="number" min="1" max="100000000" aria-label="Amount" value={g.amount} onChange={(e) => change(i, { amount: e.target.value })} />
            <button type="button" className="icon-btn" aria-label="Remove" disabled={give.length === 1} onClick={() => setGive(give.filter((_, n) => n !== i))}><X size={15} /></button>
          </div>
        ))}
        <div className="row">
          <button type="button" className="btn outline" onClick={() => setGive([...give, blank])}><Plus size={15} />Add another</button>
          <span className="grow" />
          <button type="submit" className="btn solid" disabled={!ready}>Save reward</button>
        </div>
      </form>
    </Modal>
  );
}
