# Sell things with Tebex

When someone buys in your web store, they get it in game on their own. This is the whole setup.

## How it works

1. A player buys a package on your Tebex store. They sign in with their Cfx.re account.
2. Tebex sends a command to your server. It asks for new ones about every minute, and there is no plugin to download.
3. The `dock5_store` resource, which Dock5 writes, saves the purchase.
4. As soon as that player is in the server with a character loaded, they get it. If they are offline, or their inventory is full, it waits.

Each purchase is counted once, even if Tebex sends it twice.

## Rules first

- Tebex is the **only** payment method allowed on FiveM servers. Taking PayPal or anything else directly breaks Cfx.re's agreement and can get your server banned.
- What you may sell is limited by the [Cfx.re agreement](https://fivem.net/terms) and Tebex's own terms. Read both before you open the store.
- Never sell something you do not have the right to, such as other people's scripts or cars.

## 1. Make the store

1. Sign up at [tebex.io](https://www.tebex.io) and create a store of type **FiveM**.
2. Link your Cfx.re account when Tebex asks. It is needed before the store can go live.
3. In Tebex open **Integrations**, then **Game Servers**, press **Connect Game Server** and choose **Plugin**.
4. Copy the **secret key**. Treat it like a password.

## 2. Connect it to your server

1. In Dock5, open the **Store** page of your server.
2. Paste the secret key and press **Save key**. Dock5 puts it at the bottom of server.cfg.
3. Restart the server.
4. In Tebex press **Continue**. If it stays grey, read the server console for an error about the key.

## 3. Make a reward

A reward is a named bundle, such as `starter_pack`.

1. Press **New reward** and give it a short name without spaces.
2. Add what it gives:
   - **Money**: cash or bank. Needs Qbox, QBCore or ESX.
   - **Item**: picked from your server's item list.
   - **Custom**: a function of your own, for anything else.
3. Press **Save reward**. The first time, restart the server so it loads the resource. Later changes work without a restart.

## 4. Put it in a package

1. In Tebex, create a package and set its price.
2. Under the package's **game server commands**, add the command Dock5 shows for your reward, to run **when the package is purchased**. It looks like this:

```
dock5_give {id} starter_pack {transaction} {packageId} {purchaseQuantity}
```

3. Keep the words in `{ }` exactly as they are. Tebex fills them in.
4. Add this one for **refunds** and **chargebacks**, so anything not yet handed over is dropped:

```
dock5_cancel {transaction}
```

Items a player already received are not taken back. Remove those yourself.

## 5. Test it

Before you sell anything, try it twice.

**Without paying.** Join your server, then find your FiveM ID: in txAdmin open your player and look for `fivem:` followed by numbers. In the txAdmin Live Console type this, with your numbers:

```
dock5_give 1234567 starter_pack test1
```

You should get the reward within ten seconds. Use a new last word (`test2`) for the next try.

**A real purchase.** Buy the package yourself, using a Tebex coupon or a very low price. Wait a few minutes. The console should say `purchase saved ... for fivem:` followed by numbers. If it shows something else there, the buyer ID Tebex sends does not match, so do not open the store until it does.

## See and change purchases

The Store page lists purchases: who is still waiting, why, and what was handed over lately. The owner can change what a waiting purchase gives, or cancel it. The change reaches the server within ten seconds, or when it next runs.

## Custom rewards

Open `resources/[dock5]/dock5_store/custom.lua` on the Files page. Dock5 never overwrites it. Add a function, and it appears under **Custom** on the Store page.

```
function Custom.welcome_bonus(source, amount)
    exports.ox_inventory:AddItem(source, 'water', 10 * amount)
    return true
end
```

`source` is the buyer's server ID and `amount` is how many they are owed. Return `true` only when it worked, otherwise Dock5 keeps trying. Restart the server after editing.

For vehicles, call your garage script's own "give vehicle" function here. Every garage stores cars differently, so check its documentation.

## Adding your own items

A new item has to exist on the server before a reward can give it.

- **ox_inventory**: add it to `resources/[ox]/ox_inventory/data/items.lua` and put a picture with the same name in `web/images`.
- **QBCore**: add it to `qb-core/shared/items.lua`.
- **ESX**: add a row to the `items` table on the Database page.

Restart the server, then the item shows up in the reward's list.

## If something does not arrive

- Type `dock5_pending` in the console to see what is waiting.
- `could not give ...`: the item name is wrong or the inventory is full. It is tried again.
- `no reward called ...`: the command in Tebex and the reward's name differ. Make a reward with that name and it is delivered.
- Nothing in the console at all: check the key, restart, and look at the payment in Tebex.
