# Dock5

A server toolbox for FiveM developers: an XAMPP built around FXServer and MariaDB. It comes as a Windows desktop app and as a web panel for Ubuntu servers.

- **Server picker**: every server at a glance when Dock5 opens, then a home page for the one you choose, with its logo, players and load.
- **Get anywhere from anywhere**: a sidebar with a server switcher, Start and Stop in the header of every screen, and Ctrl+K to search screens across all servers.
- **Load meter**: one number from 0 to 100 for how close the machine is to full, from processor, memory and disk. It measures the machine, not the server's tick time.
- **Timeline**: files, settings, databases and users changed through Dock5. Changes made elsewhere (WinSCP, SFTP users, txAdmin) are not listed.
- **txAdmin stays in charge**: Dock5 creates folders and databases and starts, stops and watches servers. Setup, the console and server settings are txAdmin's.
- **Multiple servers**: each gets random game, txAdmin and database ports. Databases can also be merged onto one port.
- **Database**: laid out like phpMyAdmin: browse, structure, SQL, search, insert, export and import. The manager deletes unused databases.
- **Files**: a folder tree beside file cards and an editor, WinSCP, and SFTP accounts limited to chosen folders.
- **Attack warning**: flags incoming traffic that looks like a flood. It only warns; blocking is your host's or firewall's job.
- **Logos**: taken from the server, or upload your own.
- **Server settings**: name, FXServer version per server, ports, slot limit and start with Dock5. Changes that need it restart the server.
- **Connect address and ports**: shows this machine's address (or the one you set), and can give a server new random ports.
- **AI access**: an MCP endpoint for assistants such as Claude, read-only unless you allow changes. It can also add [fivem-mcp](https://github.com/juliantsu/fivem-mcp) to a server.

## Windows desktop app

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

It downloads Dock5 to `/opt/dock5-src`, installs MariaDB and Rust, builds it, and runs it as the `dock5` service under its own user. Run the same command again to update.

To read the scripts before running them, clone instead:

```bash
git clone https://github.com/TenTypeeek/Dock5.git
cd Dock5
sudo bash linux/install.sh
```

The panel listens on 127.0.0.1 only. Open an SSH tunnel from your PC, then visit http://localhost:4500 and sign in with the token the installer prints:

```powershell
ssh -L 4500:127.0.0.1:4500 YOUR_USER@YOUR_SERVER_IP
```

- Anyone with the token controls everything the `dock5` user can. It is stored in `/var/lib/dock5/data/token`.
- Do not expose the port to the internet without HTTPS in front of it.
- New servers live in `/opt/dock5/servers/<database name>`. Existing server folders must be owned by `dock5`.
- Each server has random ports, shown in Dock5. Add `-L PORT:127.0.0.1:PORT` to the tunnel for a txAdmin port, open game ports in your firewall, and keep txAdmin ports closed.
- Dock5 runs its own databases, next to Ubuntu's MariaDB service on 3306.
- Logs: `journalctl -u dock5`.

## Good to know

- On Windows, Dock5 uses MariaDB from its own download, `C:\Program Files\MariaDB*` or XAMPP, in that order.
  A database it starts has its own data folder, listens on 127.0.0.1 only, and has no root password unless you set one before first start.
- If something already listens on the database port, Dock5 connects to it and will not stop it.
- On Windows, data lives in `%LOCALAPPDATA%\dev.dock5.app` (settings, database, backups, downloads). The database password is stored there in plain text.
- New servers live in `servers` next to the Dock5 program. Builds run from `target` use the data folder instead.
