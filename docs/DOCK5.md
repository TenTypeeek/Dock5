# Using Dock5

What every screen does. The server you are working on is picked at the top left, and **Ctrl+K** jumps anywhere.

## Home

Players online, CPU and RAM, the address players use to connect, and the server's recent output.

- **Start, Stop, Restart** are at the top of every screen.
- **Terminate** force-closes everything belonging to a server. Use it when Stop did not work.
- **Finish setting up** shows on a new server until txAdmin has installed it.

## Console

The live output. When Dock5 recognises an error, **What the errors mean** explains it and says what to do. Commands are typed in txAdmin's Live Console.

## Database

Browse and edit tables, run SQL, import and export. **All databases** lists every database. Make a backup before changing things by hand.

## Files

Open, edit and upload files. **SFTP users** lets other people reach only the folders you tick.

## Config

`server.cfg` as a form, with an explanation under each setting. Switch resources on and off and change the order they start in. The previous file is kept as `server.cfg.bak`.

## Store

Connect Tebex, make rewards and see purchases. The [Tebex store guide](TEBEX.md) walks through it.

- **Rewards** are what a package gives. Change one at any time: new purchases use the new contents.
- **Purchases** shows who is still waiting and why, and what was handed over lately.
- The **owner** can change what one waiting purchase gives, or cancel it. The reward itself stays as it is.

## Push to production

Copies what you built on a development server to a production one. Open it on the development server. Only the owner can.

- **Compare** lists what differs in `resources`. New and changed files are ticked. Files that are only on production are removed only if you tick them.
- `server.cfg` and the players' data are never copied. For a new resource Dock5 can add its `ensure` line.
- **Never push** keeps a file that should differ, such as a config with your live webhooks.
- Tick a `.sql` file only if the resource needs new tables. The production database is backed up first.
- **Undo** puts back the files from the last push. It does not undo SQL.

## Server settings

- **Server type**: **Development** holds the server to 10 player slots, where custom clothing can be tried. **Production** gives it its earlier number back. A running server restarts.
- The FXServer version, ports, Discord status, time zone, daily cache clearing and the slot limit.
- **Restart after a crash** starts the server again if it stops without being stopped from Dock5. After 3 tries in 10 minutes it is left off.
- **Full backups** keep the server's files and database together, by hand or every day or week. **Restore** backs up what is there first. The `cache` folder and linked folders are left out. Only the owner sees them.

A useful setup is two servers: a development one to try things on, and a production one for players. Choose the type when you create each. They have separate files and databases, so nothing you try on one touches the other. When something works, use **Push to production**.

## Backups

Every backup in one place, including those of servers and databases you deleted. **Restore** puts one back, **Bring back** lists a deleted server again with its files and database, and **Load** creates a database that is gone. The desktop app can open the folder; the web panel can download. Only the owner sees it.

## AI access

Lets an AI assistant look at your servers and help. Switch it on, then copy the connection details into your assistant. It can only read until you allow changes.

The assistant can read these guides through Dock5, so you can ask it things like "set me up with a Tebex store" or "why does my server not start".

Only turn on changes for an assistant you trust, and keep a backup.

## Timeline

What was changed through Dock5, and when.

## Updates and Dock5 settings

Newer FXServer and txAdmin versions, automatic backups, the Discord webhook for crash alerts, and Dock5's own updates.

On the **Updates** page you can check for a new Dock5 and install it when you like. When a **pre-release** is out you can try it there too. It may be unstable, so back up first; automatic updates never install one.

## Accounts

On the web panel the owner adds users and picks what each may do. The desktop app has no accounts.
