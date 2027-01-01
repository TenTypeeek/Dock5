# FiveM for beginners

New to all of this? Read it top to bottom once. Every word you will meet is explained here.

## The words you will meet

- **FiveM**: the program players use to join custom GTA V servers.
- **Cfx.re**: the company platform behind FiveM. Your license key and account live there.
- **FXServer**: the server program itself. Dock5 downloads it for you.
- **txAdmin**: a web control panel that comes with FXServer. It installs your framework, shows the live console and manages players.
- **Resource**: a folder that adds something to the server, such as a script, a car, a map or clothing.
- **server.cfg**: the text file with your server's settings. Dock5 shows it as a form on the Config page.
- **Framework**: the base of a roleplay server (characters, jobs, money). Qbox, QBCore and ESX are the common ones. Pick one, not two.
- **Database**: where characters, money and vehicles are kept. Dock5 creates and runs it for you.
- **Port**: a numbered door on your computer. Players come in through your game port.

## Make your first server

1. Open **New server**, type a name and press **Create server**. Dock5 makes the folder and database, downloads FXServer and starts txAdmin.
2. Press **Register server**. This makes your txAdmin account. The PIN is filled in for you.
3. Get a free license key: go to [portal.cfx.re](https://portal.cfx.re), sign in, and create a key.
4. In txAdmin, paste the license key and pick a recipe (a ready-made framework). Wait until it finishes.
5. Start the server. On the Home page, press **Copy** under Connect.
6. In FiveM press F8, paste, and press Enter. You are in.

Never show your license key to anyone, and never post server.cfg with the key in it.

## Letting friends join

Players outside your home need two ports open, TCP and UDP, both with your **game port** number. Open them in your router (port forwarding) and in Windows Firewall, or at your VPS provider. The **Not loading?** button on the Home page walks you through it.

## Installing scripts, cars and maps

1. Download the resource from its maker and unzip it.
2. Put the folder in `resources`, for example `resources/[local]/my_script`. The Files page can upload it.
3. Open **Config**, press **Add resource** and pick it from the list.
4. Restart the server and read the console for red errors.

Start order matters: a script has to come after the things it needs (the database library and framework first).

Only install resources from people you trust. A script can do anything on your server.

## Making your own resource

A resource needs one folder and a file named `fxmanifest.lua`.

```
fx_version 'cerulean'
game 'gta5'

server_script 'server.lua'
```

Next to it, `server.lua`:

```
RegisterCommand('hello', function(source)
    TriggerClientEvent('chat:addMessage', source, { args = { 'Server', 'Hello!' } })
end)
```

Add the resource on the Config page, restart, and type `/hello` in game.

## Player slots and what costs money

Slots are how many people can be on at once. Set them on the Config page.

- **Up to 48 slots**: free.
- **49 to 64 slots**: needs FiveM Element Club Argentum.
- **Up to 128 slots**: needs Element Club Aurum.
- **More than 128**: needs Element Club Platinum.

Element Club is a monthly subscription from Cfx.re. Current prices are on [fivem.net/server-hosting](https://fivem.net/server-hosting).

## Custom clothing and the 10 slot test mode

Streaming custom clothing to players is an Element Club benefit: every tier lists it.

For building and testing there is a way around that. According to posts on the Cfx.re forum, a server with **10 slots or fewer** can stream custom clothing without Element Club. Cfx.re's own pages that we checked do not mention this, so treat it as something that may change.

1. Open **Server settings** and set **Server type** to **Development**. That holds the server to 10 slots.
2. Put the clothing pack in `resources`, for example `resources/[clothing]/my_clothes`. Packs come with their own `fxmanifest.lua`, and their models go in a folder called `stream`.
3. Add it on the Config page and restart.
4. Join and open your framework's clothing menu to find the new items.

Before you switch back to **Production** with more than 10 slots, get Element Club, or remove the custom clothing.

Only use clothing you made or have the right to use.

## When something goes wrong

- **Read the console.** The red line usually names the resource that broke.
- **txAdmin will not open**: check the server is running.
- **Nobody can join**: the ports are not open. Press **Not loading?** on the Home page.
- **Broke after a change**: Dock5 keeps the previous config as `server.cfg.bak`.
- **Before big changes**: make a database backup on the Database page.

## Earning money from your server

Tebex is the only payment method Cfx.re allows. Read the [Tebex store guide](TEBEX.md).
