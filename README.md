<div align="center">

<img src="docs/icon.png" alt="Dock5 logo" width="96">

# Dock5

**An XAMPP for FiveM.** Run your servers, databases and files from one place.<br>
Windows desktop app, or a web panel for your Ubuntu VPS.

<img src="docs/demo.gif" alt="A tour of Dock5: picking a server, browsing its database, editing its config and files, searching, and switching theme" width="960">

</div>

## Quick start

**On an Ubuntu VPS** (24.04 or newer), run this on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/TenTypeeek/Dock5/main/linux/get.sh | sudo bash
```

It ends by printing your panel's address and a **setup key**. Open the address, enter the key and create your account. Run the same command again to update.

**On Windows**, download the installer from the [latest release](https://github.com/TenTypeeek/Dock5/releases/latest). It is not code-signed, so if Windows warns you, choose **More info**, then **Run anyway**.

To build it yourself (Node, Rust and the Visual Studio C++ build tools): `npm install`, then `npm run build`. It lands in `target/release/bundle/nsis`.

## What you get

| | |
|---|---|
| **Servers** | Several at once, each with its own ports and database. Start and stop from any screen. txAdmin still does the setup and the console. |
| **Config** | `server.cfg` as a form that works with any framework. Switch resources on and off and reorder them. The old file is kept as `server.cfg.bak`. |
| **Database** | Laid out like phpMyAdmin: browse, search, insert, SQL, import and export. |
| **Files** | File manager and editor, card or details view, WinSCP, and SFTP users limited to the folders you tick. |
| **Accounts** | Web panel only. An owner, the users they add, and passkeys. |
| **Updates** | Move to a newer FXServer build, or update txAdmin on its own from its official releases. Running servers are restarted. |
| **Backups** | Database backups on a schedule, with restore. |
| **Alerts** | A Discord webhook for crashes, a full disk, suspected attacks and failed backups. |
| **Timeline** | What was changed through Dock5, and when. |
| **Health** | Players, CPU, RAM, a 0 to 100 load meter and a warning for traffic that looks like a flood. |
| **AI access** | An MCP endpoint for assistants such as Claude, read-only unless you allow changes. Optional [fivem-mcp](https://github.com/juliantsu/fivem-mcp). |

<table>
<tr>
<td width="50%"><img src="docs/database.png" alt="The database screen"></td>
<td width="50%"><img src="docs/config.png" alt="The config screen"></td>
</tr>
<tr>
<td><img src="docs/files.png" alt="The file manager"></td>
<td><img src="docs/light.png" alt="The home screen in the light theme"></td>
</tr>
</table>

Press **Ctrl+K** anywhere to jump to any screen of any server.

> [!NOTE]
> **Discord status is on by default.** Dock5 adds a `dock5_presence` resource to each server, so players' Discord profiles show the server's name with "Powered by Dock5" and a link here. Change it or turn it off per server under **Server settings**.

## Web panel

### Reaching it

| You have | Run the install command with | What you get |
|---|---|---|
| A domain pointed at the server | `sudo DOCK5_DOMAIN=panel.example.com bash` | Trusted HTTPS and passkeys |
| Only an IP address | `sudo bash` | HTTPS with a self-made certificate, so the browser warns once |
| No wish to open ports | `sudo DOCK5_LOCAL=1 bash` | Access through `ssh -L 4500:127.0.0.1:4500 YOUR_USER@YOUR_SERVER_IP` |

`DOCK5_IP=` sets the address if the detected one is wrong.

**Open these ports** at your hosting provider or router:

| Port | For |
|---|---|
| 80, 443 | The panel |
| 60200-61000 | txAdmin over HTTPS |
| Each server's game port, TCP and UDP | Players. Dock5 shows the exact number. |

A virtual machine needs **Bridged** networking, not NAT, to be reachable from your PC.

### Accounts

- The first visit asks for the setup key and creates the **owner**.
- The owner adds users under **Account**. Dock5 makes up their username and password.
- The owner chooses what each user may do, or gives them a preset such as Developer, Manager or Viewer, and can make new presets. Dock5 settings and accounts stay the owner's.
- Changing files, the config, databases or SFTP users, and AI access, allow running code on the server, so **give those only to people you trust completely**.
- You stay signed in until you sign out. Changing your password signs your other devices out.
- Forgot the owner password? Delete `/var/lib/dock5/data/accounts.json`, restart `dock5`, and set up again with the key in `/var/lib/dock5/data/token`.

### Where things are

| What | Where |
|---|---|
| Servers | `/opt/dock5/servers/<database name>` |
| Data and setup key | `/var/lib/dock5/data` |
| Source | `/opt/dock5-src` |
| Logs | `journalctl -u dock5` |

Existing server folders must be owned by the `dock5` user. To read the scripts before running them:

```bash
git clone https://github.com/TenTypeeek/Dock5.git
cd Dock5
sudo bash linux/install.sh
```

## Desktop app

- Dock5 uses MariaDB from its own download, `C:\Program Files\MariaDB*` or XAMPP, in that order. A database it starts listens on 127.0.0.1 only and has no root password unless you set one first.
- If something already listens on the database port, Dock5 connects to it and will not stop it.
- Data lives in `%LOCALAPPDATA%\dev.dock5.app`. The database password is stored there in plain text.
- New servers live in `servers` next to the program.

## Updates

Dock5 installs new releases by itself when nothing is happening; turn that off under **Dock5 settings**. The Windows app only accepts updates signed with the project's key. A VPS installs what the latest GitHub release tag points at.

To publish a release:

1. `npm run release -- 1.2.0`
2. Commit and push.
3. On GitHub, publish a release tagged `v1.2.0` and attach the three files from `release/1.2.0`.

The signing key is `~/.tauri/dock5.key`. Keep it private and backed up: without it, installed copies can no longer be updated.

## Development

| Command | Does |
|---|---|
| `npm run dev` | Runs the desktop app |
| `npm run ui` | Builds the interface into `ui/dist` |
| `npm test` | Runs the Rust tests |
| `npm run build` | Makes the Windows installer |

The interface is React, in `ui/src`. `ui/dist` is committed so that server installs need no Node: rebuild and commit it after changing the interface.

## License

[MIT](LICENSE). The Allo typeface is not covered by it: it comes under the SIL Open Font License, in [OFL.txt](ui/public/fonts/OFL.txt).
