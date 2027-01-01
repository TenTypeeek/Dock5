# Dock5

A server toolbox for FiveM developers: an XAMPP built around FXServer and MariaDB. It comes as a Windows desktop app and as a web panel for Ubuntu servers.

- **Server picker**: every server at a glance when Dock5 opens, then a home page for the one you choose, with its logo, players and load.
- **Get anywhere from anywhere**: a sidebar with a server switcher, Start and Stop in the header of every screen, and Ctrl+K to search screens across all servers.
- **Pick instead of type**: SFTP folders are ticked in a tree, AI players chosen from those txAdmin has seen, database values suggested from the table, and the web panel browses the machine for paths.
- **Port help**: after a port change, or from "Not loading?", it shows whether the server is listening and the firewall and SSH tunnel commands for the current ports.
- **Config**: `server.cfg` as a form, with resources you can switch on, off and reorder, and every framework setting as a field. It groups the game, key and database settings at the top, leaves the server-list details to the Cfx.re Portal, keeps all other lines in order, and saves the old file as `server.cfg.bak`.
- **Discord status (on by default)**: Dock5 adds a `dock5_presence` resource to each server, so players' Discord profiles say the server is managed with Dock5 and link here. Change the words or turn it off per server under Server settings.
- **Load meter**: one number from 0 to 100 for how close the machine is to full, from processor, memory and disk. It measures the machine, not the server's tick time.
- **Timeline**: files, settings, databases and users changed through Dock5. Changes made elsewhere (WinSCP, SFTP users, txAdmin) are not listed.
- **txAdmin stays in charge**: Dock5 creates folders and databases and starts, stops and watches servers. Setup, the console and server settings are txAdmin's.
- **Multiple servers**: each gets random game, txAdmin and database ports. Databases can also be merged onto one port.
- **Database**: laid out like phpMyAdmin: browse, structure, SQL, search, insert, export and import. The manager deletes unused databases.
- **Files**: a folder tree beside cards or a details table (date, type, size including folders), an editor, WinSCP, and SFTP accounts limited to chosen folders.
- **Attack warning**: flags incoming traffic that looks like a flood. It only warns; blocking is your host's or firewall's job.
- **Logos**: taken from the server, or upload your own.
- **Server settings**: name, FXServer version per server, ports, slot limit and start with Dock5. Changes that need it restart the server.
- **Connect address and ports**: shows this machine's address (or the one you set), and can give a server new random ports.
- **AI access**: an MCP endpoint for assistants such as Claude, read-only unless you allow changes. It can also add [fivem-mcp](https://github.com/juliantsu/fivem-mcp) to a server.

## Windows desktop app

Run the installer, `Dock5_0.1.0_x64-setup.exe`. It is not code-signed, so Windows SmartScreen asks first: choose More info, then Run anyway. The desktop app has no accounts.

To build it yourself (the installer lands in `target/release/bundle/nsis`):

Needs Node, Rust and the Visual Studio C++ build tools.

```powershell
npm install
```

```powershell
npm run dev
```

The interface is React, in `ui/src`. `npm run ui` builds it into `ui/dist`, which is committed so that server installs need no Node; rebuild and commit it after changing the interface.

`npm test` runs the Rust tests. `npm run build` makes an installer.

## Ubuntu VPS (24.04 or newer)

Install straight from GitHub by running this on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/TenTypeeek/Dock5/main/linux/get.sh | sudo bash
```

It downloads Dock5 to `/opt/dock5-src`, installs MariaDB, Rust and the Caddy web server, builds it, and runs it as the `dock5` service under its own user. It ends by printing the address and the **setup key**. Run the same command again to update.

With a domain pointed at the server you get a trusted certificate and passkeys:

```bash
curl -fsSL https://raw.githubusercontent.com/TenTypeeek/Dock5/main/linux/get.sh | sudo DOCK5_DOMAIN=panel.example.com bash
```

- Without a domain the panel is at `https://<server IP>` with a self-made certificate, so the browser warns once and passkeys are not offered. `DOCK5_IP=` sets the address if the detected one is wrong.
- `DOCK5_LOCAL=1` opens no ports; reach it through `ssh -L 4500:127.0.0.1:4500`.
- Open ports 80, 443 and 60200-61000 (txAdmin over HTTPS) at your hosting provider or router. The installer opens them in ufw if it is on.

To read the scripts before running them, clone instead:

```bash
git clone https://github.com/TenTypeeek/Dock5.git
cd Dock5
sudo bash linux/install.sh
```

### Accounts

- The first visit asks for the setup key and creates the **owner** account: username, password and, if you like, a picture.
- The owner adds users under Account. Dock5 makes up their username and password; they need no key. They can do everything except manage accounts, which includes changing server files, so only add people you trust.
- You stay signed in, through restarts and updates, until you sign out. Visiting at least once every 400 days (the longest browsers allow) keeps it going. Changing your password signs your other devices out.
- Anyone can add a passkey (Windows Hello, phone or security key) on a domain name.
- Forgot the owner password: delete `/var/lib/dock5/data/accounts.json`, restart `dock5`, and set up again with the key in `/var/lib/dock5/data/token`.
- Every screen has its own address, such as `/alpha-city/database`.
- Each browser tab keeps its own selected server, so users do not switch it for each other.

- New servers live in `/opt/dock5/servers/<database name>`. Existing server folders must be owned by `dock5`.
- Each server has random ports, shown in Dock5. Open game ports (TCP and UDP) in your firewall.
- Dock5 runs its own databases, next to Ubuntu's MariaDB service on 3306.
- Logs: `journalctl -u dock5`.

## Good to know

- On Windows, Dock5 uses MariaDB from its own download, `C:\Program Files\MariaDB*` or XAMPP, in that order.
  A database it starts has its own data folder, listens on 127.0.0.1 only, and has no root password unless you set one before first start.
- If something already listens on the database port, Dock5 connects to it and will not stop it.
- On Windows, data lives in `%LOCALAPPDATA%\dev.dock5.app` (settings, database, backups, downloads). The database password is stored there in plain text.
- New servers live in `servers` next to the Dock5 program. Builds run from `target` use the data folder instead.
