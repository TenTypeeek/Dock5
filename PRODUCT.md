# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

FiveM developers who run one or several FXServer installs, on their own Windows PC (desktop app) or on an Ubuntu VPS (web panel reached over an SSH tunnel). They switch between Dock5, their code editor, txAdmin and the game.

## Product Purpose

An XAMPP built around FXServer and MariaDB. Dock5 creates server folders and databases, starts, stops and watches servers, and handles the database and file work around them. It does not replace txAdmin.

The most frequent jobs: start, stop and watch a server; work in its database; switch between servers.

## Capabilities and Constraints

- Screens: server picker, per-server home, database, files (file manager, WinSCP, SFTP accounts), console, AI access, new server, per-server settings, app settings.
- Every destination must be reachable from anywhere in one step, without going through Home first.
- The database screen follows the phpMyAdmin layout that FiveM developers know.
- React UI in `ui/`, shared by the Tauri desktop app and the web panel; `ui/dist` is committed.
- Status and machine figures refresh every 5 seconds.

## Brand Commitments

- Name: Dock5.
- Keep the Dock5 logo, the Allo typeface and a black-and-white palette.

## Accessibility & Inclusion

Keyboard operation of navigation and dropdowns; light and dark themes.
