<p align="center"><img src="build/icon.png" width="120" alt="Hajjaj-Odoo-Desktop"></p>

<h1 align="center">Hajjaj-Odoo-Desktop</h1>
<p align="center">A fast desktop client for Odoo, for Linux and Windows, by Hajjaj Digital Solutions.</p>

---

Hajjaj-Odoo-Desktop wraps the Odoo web client in a desktop app (Electron, Chromium engine) and adds what a
browser tab can't: aggressive caching, several Odoo servers side by side, a tray icon with unread
counts, saved logins, and direct access to point-of-sale hardware.

## Features

| | |
|---|---|
| **Multiple servers** | One tab per Odoo server or database, each with its own login and its company logo as the tab icon. Tab bar on the top, left or right (icons only). Switch with the tab bar, the tray, `Ctrl+Tab` or `Ctrl+1…9`. `Ctrl+L` opens an address bar; addresses and middle-clicked links open as extra tabs. |
| **Aggressive caching** | Hashed JS/CSS bundles cached for a year; static files, fonts and record images cached on disk; business data never cached. |
| **View definition cache** | Form/list/kanban definitions (`get_views`) served instantly from disk and refreshed in the background; reset automatically on module upgrades and view edits (including Studio). |
| **Tray and notifications** | Runs in the tray, red dot and taskbar badge for unread messages, native notifications that bring the window back. |
| **Saved passwords** | Offers to save Odoo logins and fills them in; encrypted with the system keyring (KWallet, GNOME Keyring, Windows DPAPI). |
| **Hardware** | ESC/POS receipt printers (network, USB, serial), cash drawer, serial scales and scanners, and a local IoT Box compatible service for Odoo POS. WebUSB/WebHID/Web Serial for custom modules. |
| **Productivity** | Global show/hide hotkey, `Ctrl+.` debug mode toggle, `hajjaj://` deep links, start at login, remembered window size and zoom, offline retry page. |

See the [User Manual](docs/USER_MANUAL.md) for how to use each feature.

## Download / build

Requirements: Node.js 20+ and npm. Builds run on Linux.

```bash
npm install
npm start                  # run from source
npm run dist               # Linux AppImage           -> dist/Hajjaj-<version>-x86_64.AppImage
npm run dist:win           # Windows portable + zip   -> dist/Hajjaj-Portable-<version>.exe, dist/Hajjaj-<version>-x64.zip
npm run dist:win-installer # Windows NSIS installer (needs Wine on Linux)
npm run dist:all           # Linux + Windows
```

On Windows the icon and version details of `Hajjaj-Odoo-Desktop.exe` are set by [`build/afterPack.js`](build/afterPack.js)
(pure JavaScript, no Wine needed).

## Releases and updates

The [Release workflow](.github/workflows/release.yml) builds the Linux AppImage and the Windows
installer and publishes them as a GitHub release. `./build.sh` starts it by pushing the tag
when it releases a new version. You can also run it from the Actions tab, or push a tag that matches
the version in `package.json`:

```bash
git tag v1.2.3 && git push origin v1.2.3
```

The AppImage and the installed Windows app update themselves from those releases. Portable, zip and
preset builds do not.

## Preset builds (ship with a server already set)

The easy way is the interactive script:

```bash
./build.sh
```

It asks which preset to use (one from `presets/`, a new one it creates there
for you, or none for a generic build), the version and the platforms. Preset
builds get the preset name in their file names, e.g.
`dist/Hajjaj-0.5.2-acme-x86_64.AppImage`. If you changed the version, the script
commits `package.json` and pushes it after a successful build. `presets/*.json`
is git-ignored, so customer addresses stay out of the repo.

By hand: copy `preset.example.json` to `preset.json`, fill in the server, then
build (`npm run dist`, `npm run dist:win` or `npm run dist:all`). The build
bundles `preset.json` when it exists.

- On first start the app uses the preset's servers and settings (any key from
  the settings file, e.g. `frameless`, `tabPosition`, `closeToTray`) and opens
  straight to the Odoo login page.
- `"locked": true` keeps the preset servers in place: their name, address and
  database are read-only in Settings, they cannot be removed, and they come back
  on every start. Users can still add their own servers and pick colours.
- Without `locked`, the preset is only a starting point the user can change.
- Delete `preset.json` before building a generic version.

## Project layout

```
src/
  main.js            app lifecycle, window, tray, menus, settings and password IPC
  servers.js         one WebContentsView + session per Odoo server
  cache.js           HTTP cache header rules for Odoo static content
  viewcache.js       disk store for view definitions
  viewwarm.js        background preloading of each app's views into that store
  passwords.js       saved logins, encrypted with Electron safeStorage
  preload.js         Odoo page bridge: notifications, view cache, login autofill
  config.js          settings store (userData/config.json)
  linux-integration.js  AppImage menu entry, icons and hajjaj:// handler
  hardware/          ESC/POS encoding, printers, serial devices, IoT Box bridge
  settings.html      settings window
  topbar.html        server tab bar (top, left or right)
  offline.html       shown when a server can't be reached
build/               icons, logo source, afterPack hook
docs/USER_MANUAL.md  end-user documentation
```

## Where data is stored

| | Linux | Windows |
|---|---|---|
| Settings, caches, logins | `~/.config/Hajjaj/` | `%APPDATA%\Hajjaj\` |

Saved passwords (`credentials.json`) only hold data encrypted by the system keyring.

## License

Proprietary. © Hajjaj Digital Solutions. Odoo is a trademark of Odoo S.A.; Hajjaj-Odoo-Desktop is not affiliated with Odoo S.A.
