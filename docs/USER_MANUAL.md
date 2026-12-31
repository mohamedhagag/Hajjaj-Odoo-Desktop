# Hajjaj-Odoo-Desktop User Manual

Hajjaj-Odoo-Desktop is a desktop app for working in Odoo. It opens your Odoo servers in their own window,
keeps them signed in, loads faster than a browser tab, and connects to point-of-sale hardware.

**Contents**

1. [Installing](#1-installing)
2. [First start](#2-first-start)
3. [Working with several servers](#3-working-with-several-servers)
4. [The tray icon and notifications](#4-the-tray-icon-and-notifications)
5. [Saved passwords](#5-saved-passwords)
6. [Caching and speed](#6-caching-and-speed)
7. [Hardware and Point of Sale](#7-hardware-and-point-of-sale)
8. [Keyboard shortcuts](#8-keyboard-shortcuts)
9. [Settings reference](#9-settings-reference)
10. [Troubleshooting](#10-troubleshooting)

---

## 1. Installing

### Linux
1. Download `Hajjaj-Odoo-Desktop-<version>-x86_64.AppImage`.
2. Make it executable: right-click → Properties → Permissions → *Is executable*, or run
   `chmod +x Hajjaj-Odoo-Desktop-*.AppImage`.
3. Double-click it to start.

### Windows
- **Installer:** run `Hajjaj-Odoo-Desktop-Setup-<version>.exe`. It updates itself.
- **Portable:** run `Hajjaj-Odoo-Desktop-Portable-<version>.exe`. Nothing is installed.
- **Zip:** unzip `Hajjaj-Odoo-Desktop-<version>-x64.zip` to a folder (for example `C:\Hajjaj`) and run `Hajjaj-Odoo-Desktop.exe`.
  Right-click `Hajjaj-Odoo-Desktop.exe` → *Pin to taskbar* or *Send to → Desktop* for a shortcut.

Windows may show a SmartScreen warning the first time because the app is not code-signed yet:
choose *More info → Run anyway*.

### Updates

The Linux AppImage and the Windows installer version check for a new release shortly after starting
and every few hours, download it, and install it when you quit (or at once with **Restart to update**
in the tray menu). Turn this off with **Settings → Update automatically**, or check by hand with
tray → **Check for updates…**. The portable and zip versions, and preset builds, are updated by
replacing them.

## 2. First start

On the first start the **Settings** window opens on the **Servers** tab.

1. Enter your Odoo address, for example `https://erp.example.com`.
   Typing just `erp.example.com` is fine; Hajjaj-Odoo-Desktop adds `https://`. For a local server
   (`localhost:8069`, `192.168.1.10:8069`) it uses `http://`.
2. Give it a name (shown in the tab bar), and optionally a **database** if your server hosts
   several databases.
3. Click **Save**. The Odoo login page opens.

Hajjaj-Odoo-Desktop only ever uses the address itself: if you paste a full link such as
`https://erp.example.com/odoo/action-12`, it keeps `https://erp.example.com`.

## 3. Working with several servers

Add more servers in **Settings → Servers → + Add server**. Each server:

- keeps **its own login**: you can be signed in to all of them at once, even with different users;
- has its own cache and saved passwords;
- gets a colour, shown as a dot in the tab bar.

As soon as there are two or more servers, a **tab bar** appears. Each tab shows the server's
**company logo** (taken from Odoo, the same logo as on your reports) and its unread count.
Before Hajjaj-Odoo-Desktop has loaded a server once, its tab shows the server's colour (or its first letter).

Choose where the tab bar goes in **Settings → General → Server tab bar**:

- **Top**: logo and name;
- **Left** or **Right**: a narrow bar with icons only; hover a tab to see the server name.
 Switch servers by:

- clicking a tab,
- pressing `Ctrl+Tab` (next) or `Ctrl+Shift+Tab` (previous),
- pressing `Ctrl+1` … `Ctrl+9`,
- the tray menu → **Servers**.

A server only starts loading the first time you open it; after that it stays loaded, so switching
is instant. Removing a server in Settings also deletes its cached views and saved passwords.

### Address bar and extra tabs

Press `Ctrl+L` (or `Ctrl+T`) to open the address bar, like in a web browser. It shows the address
of the current page. Type:

- an address (`erp.example.com/odoo/sales`, `https://…`, `localhost:8069`),
- a path on the current server (`/odoo/action-123`), or
- anything else to search the web.

`Enter` opens it in a **new tab**; `Alt+Enter` opens it in the current tab; `Esc` closes the bar.

Links also open in a new tab when you **middle-click** or `Ctrl+click` them, or when Odoo opens a
link in a new tab. Pages of one of your servers stay signed in to that server. Links to other sites
from Odoo still open in your normal web browser; pop-up windows (such as some previews) still open
as windows.

These extra tabs appear after your servers in the tab bar. Close one with its **×**, by
middle-clicking it, or with `Ctrl+W`. They are not kept when you quit Hajjaj-Odoo-Desktop.

## 4. The tray icon and notifications

Hajjaj-Odoo-Desktop keeps running in the system tray when you close the window (you can turn this off in
**Settings → General**).

- **Click** the tray icon to show or hide the window.
- **Right-click** for the menu: Show, Hide, Servers, Discuss, Reload, Settings, Clear cache, Quit.
- A **red dot** on the tray icon means there are unread messages. The count also appears in the
  tray tooltip, on the tab bar and on the taskbar icon (Windows: red dot on the taskbar button,
  which flashes when new messages arrive while the window is in the background).

**Notifications:** when Odoo shows a desktop notification (new chat message, activity, etc.),
Hajjaj-Odoo-Desktop shows it as a native notification. Clicking it brings the window to the front on the right
server. Notifications arrive as long as Hajjaj-Odoo-Desktop is running, including when it is hidden in the tray.

To quit completely use the tray menu → **Quit** or `Ctrl+Q`.

## 5. Saved passwords

After you sign in to Odoo successfully, Hajjaj-Odoo-Desktop asks:

- **Save**: remember this login for this server;
- **Never for this server**: don't ask again for this server;
- **Not now**: ask again next time.

If you later sign in with a different password, it offers to **Update** the saved one.

On the login page Hajjaj-Odoo-Desktop fills in your saved login automatically. If you saved several accounts
for the same server, click the login field to pick one; its password is filled in.

Passwords are encrypted with your system keyring: **KWallet** or **GNOME Keyring** on Linux, and
Windows' built-in protection on Windows. If no keyring is available, Hajjaj-Odoo-Desktop does not save
passwords at all (it never stores them in plain text).

Manage them in **Settings → Passwords**: remove saved logins, allow saving again for a server you
set to "never", or turn the feature off.

## 6. Caching and speed

Hajjaj-Odoo-Desktop caches what never changes, so Odoo starts and navigates faster:

| What | How long |
|---|---|
| Odoo JavaScript/CSS bundles | Until Odoo is upgraded (the address changes) |
| Fonts, icons, module images | One day, then refreshed in the background |
| Record images (avatars, products) | Up to one hour, longer when Odoo marks them with a version |
| View definitions (form, list, kanban…) | Shown instantly from the cache, refreshed in the background after a minute |

**Preloading (Odoo 16 and later).** About 15 seconds after you sign in, when the app is idle,
Hajjaj-Odoo-Desktop opens the main screen of every app in your Odoo menu in a hidden window, one at a time,
so their views are in the cache before you first open them. This runs at most once a day per
server, and again after modules change. Only normal list/kanban/form screens are opened, never
Discuss or dashboards. Turn it off in **Settings → Caching → Preload the views of every app**.

**Your business data is never cached**: records, prices, stock and numbers always come live from
the server.

The view cache resets by itself when modules are installed or upgraded, or when views are edited
(including with Studio). If something still looks outdated, use **tray → Clear cache** or
**Settings → Caching → Clear all caches now**. You stay signed in.

The disk cache size (default 1 GB) is set in **Settings → Caching**; a change applies after a
restart.

## 7. Hardware and Point of Sale

Open **Settings → Hardware**.

### Receipt printer
Choose how the printer is connected:

| Option | Use for | You enter |
|---|---|---|
| Network ESC/POS printer | Ethernet/Wi-Fi receipt printers | IP address, port (usually 9100) |
| USB ESC/POS printer through the print queue | USB receipt printers installed in the system | The printer (Linux: a CUPS queue using the *Raw* driver; Windows: the installed printer, ideally with the *Generic / Text Only* driver) |
| Serial ESC/POS printer | Serial / USB-serial printers | Port and baud rate |
| Normal system printer | Any office printer | The printer; receipts are printed as an image |

Pick the **paper width** (80 mm or 58 mm) and whether to **cut** after each receipt.
Click **Test print** to check.

### Cash drawer
If the drawer is plugged into the receipt printer, tick **Cash drawer connected to this printer**
(most drawers use pin 2). Click **Open drawer** to test.

### Scale
Choose the scale's serial port, protocol and baud rate:
- **Mettler Toledo 8217**: Hajjaj-Odoo-Desktop asks for the weight (most POS scales);
- **Continuous output**: the scale sends weights all the time.

Click **Read weight** to test.

### Serial barcode scanner
USB scanners that behave like a keyboard work without any setup. For serial scanners, choose the
port: scanned codes are typed into the active Odoo page, followed by Enter.

### Using the hardware from Odoo Point of Sale
1. In Hajjaj-Odoo-Desktop: **Settings → Hardware → Odoo POS integration**, tick
   **Act as a local IoT Box** (default port 8070). Save.
2. In Odoo: **Point of Sale → Configuration → Settings → IoT Box**, enable it and set the
   IP address to `127.0.0.1:8070`. Enable the devices you use (receipt printer, cash drawer,
   electronic scale).
3. Open the POS session in Hajjaj-Odoo-Desktop. Receipts, the drawer and the scale now go through Hajjaj-Odoo-Desktop.

This uses the classic IoT Box connection of Odoo POS. Only the Odoo servers configured in Hajjaj-Odoo-Desktop
can use it.

### Notes
- **Linux:** serial devices need your user in the `dialout` group:
  `sudo usermod -aG dialout $USER`, then log out and back in.
- **Windows:** serial devices appear as `COM` ports. A port can only be used by one program.
- The status box at the bottom of the Hardware tab shows what is configured and any errors.

## 8. Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Alt+H` | Show/hide Hajjaj-Odoo-Desktop from anywhere (changeable in Settings) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+L` / `Ctrl+T` | Address bar (`Enter`: new tab, `Alt+Enter`: this tab) |
| `Ctrl+1` … `Ctrl+9` | Switch to server 1…9 |
| `Ctrl+.` | Turn Odoo debug mode on/off for the current page |
| `Ctrl+,` | Settings |
| `Ctrl+R` / `F5` | Reload |
| `Ctrl+Shift+R` | Reload without cache |
| `Alt+Left` / `Alt+Right` | Back / forward |
| `Alt+Home` | Go to the server's home page |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / reset |
| `F11` | Full screen |
| `Ctrl+W` | Close the current extra tab; on a server tab, hide to tray |
| `Ctrl+Q` | Quit |
| `Ctrl+Shift+I` | Developer tools |
| `Alt` | Show the menu bar |

On Linux with Wayland, KDE or GNOME may ask you to confirm the global show/hide shortcut the
first time.

### Links that open Hajjaj-Odoo-Desktop
Links starting with `hajjaj://` open in Hajjaj-Odoo-Desktop on the current server, for example
`hajjaj://odoo/discuss` opens Discuss.

## 9. Settings reference

| Tab | Setting | Meaning |
|---|---|---|
| Servers | Name, address, database, colour | One entry per Odoo server |
| General | Server tab bar | Top (logo and name), Left or Right (icons only) |
| | Keep running in the tray | Closing the window hides it instead of quitting |
| | Start hidden in the tray | Start without showing the window |
| | Start when I log in | Start Hajjaj-Odoo-Desktop automatically (hidden) |
| | Show/hide hotkey | Global shortcut; empty turns it off |
| Caching | Aggressive caching | Cache Odoo static files as described in section 6 |
| | Disk cache size | Maximum size of the file cache |
| | Cache view definitions | The view cache described in section 6 |
| | Preload the views of every app | Fill the view cache in the background after sign-in (section 6) |
| Passwords | Offer to save passwords | Save prompt and login autofill |
| Hardware | Printer, drawer, scale, scanner, POS integration | See section 7 |

Settings, caches and saved logins are stored in `~/.config/Hajjaj/` (Linux) or
`%APPDATA%\Hajjaj\` (Windows).

## 10. Troubleshooting

**"Can't reach your Odoo server"**: check your connection and the server address in Settings.
Hajjaj-Odoo-Desktop retries automatically every 15 seconds.

**A page looks outdated after an Odoo update**: tray → **Clear cache**.

**No password prompt after signing in**: check **Settings → Passwords**: the feature may be off,
the server may be set to "never", or no system keyring is available (the tab says so).

**The global hotkey doesn't work**: another app may use it. Choose another one in Settings.

**Serial device: "No permission"** (Linux): add your user to the `dialout` group (section 7).

**Receipt printer prints garbage or nothing**: make sure it is an ESC/POS printer and, for the USB
option, that the printer queue uses a raw / generic text driver. Try the paper width setting.

**Odoo POS doesn't find the IoT Box**: check that *Act as a local IoT Box* is on, the port matches
the address in Odoo (`127.0.0.1:8070`), and the Hardware tab's status shows the service running.

**The taskbar shows another icon for Hajjaj-Odoo-Desktop** (Linux): the AppImage installs its own menu entry
and icon the first time it starts (`~/.local/share/applications/hajjaj.desktop`). If you also have
a browser web app called "Hajjaj-Odoo-Desktop", close and reopen Hajjaj-Odoo-Desktop once after the first start so the panel
picks up the right entry.

**Start fresh**: quit Hajjaj-Odoo-Desktop and delete `~/.config/Hajjaj/` (Linux) or `%APPDATA%\Hajjaj\`
(Windows). This removes all servers, caches and saved passwords.
