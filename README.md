# Dock5

A server toolbox for FiveM developers: an XAMPP built around FXServer and MariaDB. It comes as a Windows desktop app and as a web panel for Ubuntu servers.

- **Home**: start and stop MariaDB and FXServer, with a live server feed.
- **Database**: browse and edit tables, run queries, import `.sql` files, back up.
- **Console**: live FXServer and MariaDB output, send server commands.
- **Resources**: enable or disable, spot missing dependencies, import a resource's SQL, create from templates.
- **New server**: folder, database, `server.cfg`, base resources, oxmysql and Qbox, QBCore or ESX core.

## Windows desktop app

Needs Node, Rust and the Visual Studio C++ build tools.

```powershell
npm install
```

```powershell
npm run dev
```

`npm test` runs the Rust tests. `npm run build` makes an installer.

## Ubuntu VPS (24.04 or newer)

Install straight from GitHub by running this on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/TenTypeeek/Better-XAMPP/main/linux/get.sh | sudo bash
```

It downloads Dock5 to `/opt/dock5-src`, installs MariaDB and Rust, builds it, and runs it as the `dock5` service under its own user. Run the same command again to update.

To read the scripts before running them, clone instead:

```bash
git clone https://github.com/TenTypeeek/Better-XAMPP.git
cd Better-XAMPP
sudo bash linux/install.sh
```

The panel listens on 127.0.0.1 only. Open an SSH tunnel from your PC, then visit http://localhost:4500 and sign in with the token the installer prints:

```powershell
ssh -L 4500:127.0.0.1:4500 YOUR_USER@YOUR_SERVER_IP
```

- Anyone with the token controls everything the `dock5` user can. It is stored in `/var/lib/dock5/data/token`.
- Do not expose the port to the internet without HTTPS in front of it.
- Put servers in `/var/lib/dock5/servers`, owned by `dock5`.
- Dock5 runs its own database on port 3307, next to Ubuntu's MariaDB service on 3306.
- Logs: `journalctl -u dock5`.

## Good to know

- On Windows, Dock5 uses MariaDB from its own download, `C:\Program Files\MariaDB*` or XAMPP, in that order.
  A database it starts has its own data folder, listens on 127.0.0.1 only, and has no root password unless you set one before first start.
- If something already listens on the database port, Dock5 connects to it and will not stop it.
- On Windows, data lives in `%LOCALAPPDATA%\dev.dock5.app` (settings, database, backups, downloads). The database password is stored there in plain text.
- The framework options install the core only, not a full roleplay server.
