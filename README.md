<p align="center">
  <img src="build/icon.svg" width="128" height="128" alt="">
</p>

<h1 align="center">Tado° Manager</h1>

<p align="center">
  <strong>Your tado° heating, on your desktop.</strong><br>
  An independent client for classic tado° and tado° X homes: through the cloud, or locally over HomeKit when the internet goes down.
</p>

<p align="center">
  <a href="https://github.com/hansipie/TadoMngr/actions/workflows/test.yml"><img src="https://github.com/hansipie/TadoMngr/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="https://github.com/hansipie/TadoMngr/actions/workflows/release.yml"><img src="https://github.com/hansipie/TadoMngr/actions/workflows/release.yml/badge.svg" alt="Packages"></a>
  <a href="https://github.com/hansipie/TadoMngr/releases"><img src="https://img.shields.io/badge/version-1.6.0-019f8c" alt="Version 1.6.0"></a>
  <img src="https://img.shields.io/badge/Linux%20%C2%B7%20Windows%20%C2%B7%20macOS-007d70" alt="Linux, Windows, macOS">
  <img src="https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white" alt="Electron 45">
  <img src="https://img.shields.io/badge/interface-English%20%C2%B7%20fran%C3%A7ais-2cc4ad" alt="Interface in English and French">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-1f6feb" alt="License GPL-3.0 or later"></a>
</p>

## Highlights

- 🎯 **Temperature range control** for each room in cloud and HomeKit local modes. Choose a target and an adjustable margin (±0.5 °C by default). At the lower threshold the app starts heating, and at the upper threshold it lowers the setpoint to a safety value (optional: otherwise the heat is switched off).
- 🗓️ **Weekly schedules** for each room through the cloud: time slots with a temperature and an optional margin, drawn over the tado° schedule, with import and export.
- 🌡️ **Every room at a glance**: temperature, humidity, setpoint, current heating, mode (schedule, Tado° Manager schedule, kept temperature, manual, Boost, away, off).
- 🎛️ **A dial for the setpoint**, from 5 °C to OFF, and a slider for its duration (next time block, a duration, until further notice). Every command is confirmed.
- 🏠 **The whole home in one click**: away / home, schedule, 30-minute Boost, turn everything off.
- 📈 **History** of the chosen day: temperature, setpoint, heating demand and humidity, room by room, with the outdoor weather, the wind and the forecast for today.
- 📡 **HomeKit local mode** (V3+ bridge): real time without quota, automatic control, and heating takeover when the internet is down, with reconciliation when it comes back.
- 📊 **Dashboard**: a compact summary window, with each room's curve over the last 12 hours.
- 🧮 **The tado° quota under control**: remaining requests, estimated cost before each read, reserve kept for commands.
- 🌙 **Dark mode**, following the system or a saved choice.
- 🌐 **English or French interface**, switched with one button.
- 🔒 **Security first**: isolated windows, restricted IPC, session and pairing encrypted by the system keyring.

## Keep each room within a temperature range

**Choose a target and a margin for each room.** With a target of **20.5 °C** and a margin of **±0.5 °C**, the lower threshold is **20 °C** and the upper threshold is **21 °C**.

<p align="center">
  <img src="docs/screenshots/app-temperature-range.png" width="294" alt="Office controls: target set to 20.5 °C, with Keep within ±0.5 °C enabled, thresholds at 20 °C and 21 °C, and no time limit">
</p>

Open the room card, select the target, tick **Keep within**, set the margin next to it and click **Apply**. The duration below applies to the temperature you chose, fixed or kept within its margin: the room then goes back to its schedule.

- **At 20 °C or below:** Tado° Manager starts heating.
- **At 21 °C or above:** it lowers the setpoint to a safety temperature by default. You can choose to switch heating off instead.
- **Between the thresholds:** it keeps the previous heating decision, so it doesn't switch at every small change around the target.

The thresholds appear as a green band in History and on the dashboard. Range control works in the cloud on classic tado° and tado° X, or locally through a compatible V3+ HomeKit bridge. The example uses a demo home.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/app-rooms-dark.png">
    <img src="docs/screenshots/app-rooms-light.png" width="820" alt="The main window: one card per room, with its temperature, humidity, setpoint and current heating">
  </picture>
</p>

## Plan the week of each room

**Give a room its own time slots, each with a temperature and, if you want, a margin.** They replace the tado° schedule while Tado° Manager runs; outside the slots, tado° takes over.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/app-schedule-dark.png">
    <img src="docs/screenshots/app-schedule-light.png" width="820" alt="The schedule window of the living room: three time slots to edit on the left; on the right, the slots drawn over the dashed tado° schedule, for weekdays and for the weekend, with the slot in force marked">
  </picture>
</p>

Open the room card and click **Schedule**. The slots are drawn as you type over the tado° schedule (dashed), and the list below each chart says what applies when.

- **Save** applies the slots. An overnight slot ends on the next day.
- **Back to the cloud schedule** deletes the room's slots, after a confirmation, and gives the room back to tado°.
- **Import** and **Export** keep a room's slots in a file, or copy them to another room.
- **A temperature chosen by hand** goes before the slots for its duration; **Resume the schedule** ends it early.

Schedules work through the cloud, on classic tado° and tado° X, and need Tado° Manager to be running. The tado° schedule itself is never changed. See [docs/cloud-room-programs.md](docs/cloud-room-programs.md) for the details.

## Screenshots

| Setting a room | A day's history |
|---|---|
| <img src="docs/screenshots/app-setpoint.png" alt="The living room card, open on the slot in force: setpoint dial, margin and duration"> | <img src="docs/screenshots/app-history-light.png" alt="The history: outdoor weather and wind, then the living room's temperature, setpoint and heating over 24 hours"> |

| Dashboard (light) | Dashboard (dark) | History (dark) |
|---|---|---|
| <img src="docs/screenshots/dashboard-light.png" alt="The dashboard in the light theme, with each room's curve over the last 12 hours"> | <img src="docs/screenshots/dashboard-dark.png" alt="The dashboard in the dark theme"> | <img src="docs/screenshots/app-history-dark.png" alt="The history in the dark theme"> |

<sub>Screenshots taken on a demo home (`npm run screenshots`): no real data.</sub>

## About

An independent Electron client for tado° heating. Tado° Manager is neither published nor endorsed by tado° GmbH; “tado°” is a trademark of its owner.

## Getting started

### Download a release

Each [release](https://github.com/hansipie/TadoMngr/releases) provides installable packages, built by GitHub Actions (`.github/workflows/release.yml`), and their SHA-256 checksums in `SHA256SUMS.txt`:

| System | Files |
|---|---|
| Linux x64 | `.AppImage` (portable), `.deb` (Debian/Ubuntu), `.rpm` (Fedora/openSUSE), `.tar.gz` |
| Windows x64 | `.exe` (installer), `.zip` (portable) |
| macOS (Intel `x64` and Apple Silicon `arm64`) | `.dmg`, `.zip` |

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
chmod +x Tado-Manager-*-linux-x86_64.AppImage && ./Tado-Manager-*-linux-x86_64.AppImage
```

The packages are not signed: Windows SmartScreen asks for “More info › Run anyway”, and macOS blocks the first launch (right-click › Open, or `xattr -dr com.apple.quarantine "/Applications/Tado-Manager.app"`).

Publishing a release: update `version` in `package.json`, then push the matching tag (`git tag v1.1.0 && git push origin v1.1.0`). The workflow can also be run by hand (Actions tab, or `gh workflow run release.yml -f release_tag=v1.0.0`): with `release_tag`, the packages are added to that tag's release, which must exist and match the version in `package.json`; without it, they stay as workflow artifacts.

### From the repository

The project lives in the `TadoMngr` folder (formerly `MyTado`). The commands below are run from that folder.

Linux x64 package built by `npm run pack`:

```bash
./dist/Tado-Manager-linux-x64/Tado-Manager
```

Automatic start at login (`~/.config/autostart/tadomngr.desktop`) points to this executable: rebuilding the package updates it in place, but deleting `dist/` or moving the project folder breaks it (tick the box again in the app).

From source, with Node.js 24 LTS recommended:

```bash
npm ci
npm start
```

A graphical session and the system libraries Electron requires are needed. Do not disable the sandbox to work around a startup problem.

## Usage

1. Click **Sign in with tado°**, then sign in in the isolated tado° window.
2. Choose the home. Whether it is a classic or an X generation home is determined from the details tado° returns.
3. Read the temperatures and humidity; setpoints are shown and entered in **°C**. Each room's badge shows its state: schedule, manual command (with its end time), Boost, off, home away.
4. Click a room to adjust it. Its settings open on what is in force, named at the top: the tado° schedule, the slot of the Tado° Manager schedule with its margin, or the command set by hand with the time it has left. The **dial** goes from 5 °C to the maximum setpoint; its last notch, after a small gap, is **OFF** (5 °C is magnetic). The **Duration** slider chooses how long the setpoint holds: next schedule block, a duration, or until further notice. **Apply** sends the setpoint (or turns the room off), **Schedule** opens the room's schedule, to edit it or go back to it. Each command requires a native confirmation that names the home and the room.
5. **Schedule**: this button opens one window per room. In the cloud, it edits the room's *Tado° Manager schedule*, drawn as you type over the tado° one, day by day; *Back to the cloud schedule* ends what was set by hand and deletes the Tado° Manager schedule and its slots, after a confirmation; *Import* and *Export* keep the slots in a file or copy them to another room; imported slots apply only once saved. *Resume the schedule* appears while a temperature chosen by hand pauses it. Reading the tado° schedule (classic home) takes 2 requests, then it is kept 5 minutes; it is edited in the tado° app. In local mode, the window shows the schedule copy, read-only and without any request, and *Back to the schedule* applies it.
6. **Whole home**: below the rooms, four buttons act on every room, with confirmation: *Switch to away mode* (or *home*), *Schedule* (every room goes back to its own schedule: its Tado° Manager slot if one is in force, otherwise the tado° schedule; manual commands and temperature ranges end), *Boost* (every room at maximum for 30 minutes) and *OFF* (turn everything off). After the action, the rooms are read again a few seconds later.
7. **Devices tab**: each room's devices (type, model and serial number, main device, online or offline since…, battery, child lock, firmware), without any extra request for a classic home. **Blink** makes a device identify itself (LED or display) so you can spot it, in one request, without confirmation. In local mode, the tab gives the serial numbers and shows whether they can be reached over HomeKit; tado° X does not provide this list.
8. Click **Refresh** to check the state. Enabling cloud temperature range control also starts periodic tado° reads for the configured homes. With a paired V3+ bridge, the cards update in real time over HomeKit (see *Real time* below).
9. **Theme**: the *Theme* button, at the top right, cycles through the appearances: *System* (default, follows the system's light or dark mode, including when it changes), *Light* and *Dark*. The choice is kept from one session to the next (`ui-settings.json` in the data folder) and also applies to native dialogs.
10. **Wide view**: the first button at the top right makes the page fill the whole window, with rooms and devices laid out as tiles of equal size and two history charts per row. Clicking it again returns to the centred layout.
11. **Language**: the language button, at the top right between *Theme* and *About*, switches the interface between English and French. By default, it follows the system language (French for a French system, English otherwise); a choice made with the button is kept from one session to the next.
12. **Dashboard**: a small read-only summary window, opened from the *Dashboard* entry of the tray icon menu, or by starting Tado° Manager with the `--dashboard` option (handy for a keyboard shortcut, or under GNOME without the AppIndicator extension). For the home read last, it shows: the mode (cloud, local, internet outage), presence, each room (temperature, setpoint or off, humidity, current heating), alerts (room offline, low battery, low quota) and the remaining quota. Below each room, a **curve of the last 12 hours**: measured temperature, setpoint and heating periods (orange bands, darker when demand is high). These curves come from the bridge values, which Tado° Manager records as they arrive, in local mode as in cloud mode (local history files, kept 400 days). Where they are missing (Tado° Manager closed, no bridge, bridge unreachable), the tado° daily reports fill the gaps: yesterday's is read once, today's at most once an hour and only if a gap remains after the last read (one request per room), never out of the quota reserve kept for commands. For the rest, it reuses the last read of the rooms and, with a paired bridge, the bridge's real-time values, without any request. *Open Tado° Manager* shows the main window.

### Local mode (HomeKit), without internet

A third connection mode, shown second in the list. Tado° Manager controls the **Internet Bridge V3+** directly on the local network, over HomeKit (HAP over IP, encrypted after pairing). It uses neither a tado° account nor quota. tado° X is not supported.

1. Remove the bridge from Apple Home, Home Assistant (HomeKit) or any other HomeKit controller, as the bridge accepts **only one controller**.
2. Choose **Local (HomeKit)**, then *Search the network for the bridge*. Enter the HomeKit code printed under the bridge and confirm the pairing. A local IP address can also be entered by hand.
3. Optional but recommended: sign in to tado° once and display the rooms. Tado° Manager then records the room names and the main thermostat of each. Without this survey, each thermostat appears under its HomeKit name.
4. **Use local mode**: you can read the temperature, humidity, setpoint and HomeKit mode, then apply a setpoint, turn off or switch to automatic (if the thermostat offers it). Each command asks for a native confirmation.

The pairing keys and the room survey are stored **encrypted** by the system keyring (`safeStorage`, in `homekit-pairing.bin` in the app's data folder, `~/.config/tadomngr`). Without a real keyring (GNOME Keyring, KWallet…), nothing is stored. *Forget this bridge* removes the pairing from the bridge itself, then deletes the file.

**Taking over MyTado's data.** The app used to be called MyTado (technical name `mytado`). On first launch under the name `tadomngr`, Tado° Manager takes over the data in `~/.config/mytado` once: pairing, saved session, local history, journal, settings and local period. The system keyring stores the encryption key under the app's name: a short process started under the old name decrypts the pairing and the session, which Tado° Manager re-encrypts with its own key. The old folder is then renamed `~/.config/mytado.migrated` (which can be deleted once the takeover is checked) and the `mytado.desktop` autostart entry is replaced by `tadomngr.desktop`. If the old version is still running, Tado° Manager asks to quit it first. On failure (locked keyring, for example), nothing is changed and the takeover is retried at the next launch. The connection mode choice and the quota reserve, kept by Chromium, return to their default values.

**Schedule copy.** In cloud mode, for a classic home and once the bridge is paired, the *Copy the schedules for local mode* button stores, encrypted with the pairing, each heating room's active schedule and the default duration of manual commands. The cost is shown next to the button: 3 requests per room (active schedule, blocks for every day in one request, default duration). The copy is only made on demand, to spare the quota. Each day must be covered from 00:00 to 24:00 without a gap, otherwise the room is not copied. The blocks are read in the home's time zone (`dateTimeZone`).

In local mode, each room shows its current block (“Schedule: 20.5 °C until 22:00”). The **Schedule** button, then *Back to the schedule*, applies this block to the bridge. The V3+ bridge does not offer an automatic mode over HomeKit, so it is a manual setpoint: tado° ends it at the next block, as observed on a real bridge. Without a copy for a room, the button does not appear.

**Automatic local control.** In cloud mode, for a home with classic heating, the *Settings* panel gathers all the configuration: bridge pairing (search, HomeKit code; the room names come from the open session), schedule copy, immediate switch to local mode, forgetting the bridge, then takeover and rules once the bridge is paired. The panel folds away; its title shows who is in control (cloud with takeover ready, local mode, outage). It groups *If the internet goes down*, *Session start*, *Control rules* and *Activity* (the journal). In local mode, it offers:

- *Apply the copied schedules automatically*: off by default, with a native confirmation when turned on. Rooms using a schedule return to their current block when activated and receive a setpoint at each block change. A manual command stays in place until the next block.
- *Keep the temperature*: on the room's card, choose a temperature, tick *Keep within ±*, set the margin (0.1 to 5 °C, ± 0.5 °C by default, remembered for each room) and *Apply*: the two thresholds are that temperature minus and plus the margin. Heating starts at or below the lower threshold using the upper threshold as the setpoint. At or above the upper threshold, the heat is not switched off: the setpoint drops to a safety value 0.5 °C below the lower threshold (on the thermostat's step, never below its lowest setpoint, capped by *Away*), so tado° still keeps the room warm if Tado° Manager stops or reads it late. The charts (*History* and dashboard) show the thresholds in force as a green band; the dashed *Setpoint sent* line is then drawn fainter. This safety setpoint is on by default: untick *At the upper threshold, keep a safety setpoint* in the settings to switch the heat off at the upper threshold instead. Applying with the box unticked, *OFF* or *Schedule* on the card stops it. The duration applies to it as it does to a fixed setpoint (15 minutes to 12 hours, until the next time block, or no limit): the room then goes back to its schedule, and in the cloud the last command never outlasts that end, even if the app is closed. In local mode, the app must be running at the end. Applying another margin moves the thresholds at once. Between the two, the previous heating decision carries over. The whole-home *Schedule* action ends it too; *Boost* and *OFF* only pause it until the next change of phase, for 2 hours at most; range control then resumes at the next reading. An open-window pause also ends that. The range works independently of copied schedules and also applies during an internet outage when local takeover is enabled. Disabling a range restores the current block if schedule control is active. Otherwise the thermostat keeps its last setting.
- *Away*: caps the setpoints of schedules and temperature ranges (16 °C by default, from 5 to 20 °C). No geolocation.
- *Open window* (experimental, off by default): a drop of 1.5 °C within 10 minutes while heating turns the room off for 15 minutes.
- *Frost protection*: always active when control is. A room that is off and falls below 5 °C is heated to 7 °C.

Window detection and frost protection apply to both range and schedule control. A failed command is retried after at least five minutes if a new reading still shows a different setting. Control runs every minute, including with the window closed (see *Background*). Room temperature can briefly pass either threshold due to the interval between readings and residual heat after shutoff.

**Cloud temperature ranges.** In cloud mode, the same box on the card works for each heating room on classic tado° or tado° X. No HomeKit bridge is required. The differences are shared with local mode, but each mode is turned on separately. Readings are taken every 15 to 30 minutes and use the tado° account quota, as do the heating commands. The app preserves the manual command reserve. Cloud commands expire after 90 minutes and are renewed while needed. With a paired V3+ bridge that reports every configured room, temperatures come from the bridge and ranges are checked every minute. tado° is then read every 30 to 60 minutes and before a command that the bridge temperature calls for. If the bridge stops answering, cloud readings take over again. A HomeKit takeover uses the local configuration during the outage. While tado° reports the home as away, ranges are suspended and rooms follow their tado° away setting. A classic home gives its presence with each tado° reading. tado° X needs one more request, made only before a heating command, so a departure can take up to 90 minutes to apply unless *Switch to away mode* is used in Tado° Manager.

**Communications.** In *Settings → Activity*, *View communications* opens a window listing the exchanges with the bridge (HomeKit), with tado° and with Open-Meteo (cloud), including internet checks: time, operation, address, result and duration. Each cloud exchange also shows the daily quota it used and what is left, as tado° reports it (*≈* when it can only be estimated; *elsewhere*: used by other apps of the account in between). Sign-in exchanges and internet checks use none. Open a line to see what was sent and received. The window lists the last 500 of each kind since the app started, cleared on sign-out or exit. Each finished exchange is also appended to `comm-log/comm-YYYY-MM-DD.jsonl` in the data folder (one JSON line per exchange, one file per day, mode 0600); files older than 30 days are deleted at start and at each change of day. The lines still waiting are written on exit (2 s at most). The home's address, position and contact details are masked in these files. A disk error only drops the lines concerned. Headers, sign-in contents, the account profile and pairing contents are never recorded. The pages of the tado° sign-in window are not listed.

Each local action (automatic or by hand) is recorded in the **journal**, `local-journal.jsonl`, used for reconciliation when the internet comes back. The **History** tab also works in local mode: Tado° Manager records what the bridge reports (`local-history/`, one file per home and per day, kept 400 days). HomeKit only says “heating or not”, without intensity.

**Outdoor weather.** The weather of the *History* tab comes from [Open-Meteo](https://open-meteo.com/) (data under CC BY 4.0, no account or key), in cloud and local mode. It is read at the position tado° has for the home, which comes with the home's details at sign-in, without another request; the legend of the chart shows it. Without a position, nothing is sent and no weather is shown. Open-Meteo receives this position, rounded to a hundredth of a degree (about 1 km), and the days shown: no address, no name, nothing else from the tado° account. The card shows the temperature, the wind (speed, gusts, direction), the sunshine and the sky. For today, the forecast up to midnight follows, dashed or faded; the figures in the title count it apart. Each day read is kept for 400 days on this computer (`weather-history/`, one file per home and per day; the town and rounded position are in `weather-places.json`), so it stays visible without internet. Hours that were only forecast when the day was last read stay marked as such. While a session is open, Tado° Manager also reads it about every hour. If the home moves, the days shown are read again for the new position. No tado° quota is used.

In local mode, the duration chosen on the card applies too. The bridge alone would end a setpoint by the room's own setting in tado°, so Tado° Manager holds it: it sends the setpoint again if tado° ended it early, and goes back to the schedule at the end. A change made on the thermostat or in the tado° app wins (if the room's schedule was copied; otherwise Tado° Manager cannot tell the two apart and sends its setpoint again). Without a copy, the room stays at that temperature at the end. This needs the app to be running. tado° presence and the quota are unavailable. **Takeover when the internet is down.** Once a bridge is paired, the *Take over locally if the internet goes down* box (off by default, native confirmation) is also offered in cloud mode. Tado° Manager then checks every minute that it can reach the tado° server with a simple TLS handshake, without any HTTP request, so without using quota. After three failures in a row (about a minute), it opens the HomeKit session, shows a banner and applies the copied schedules (with away, open window and frost protection according to the settings). The cloud session stays in memory. On the first success, the cloud becomes the reference again: local control stops and Tado° Manager returns to cloud mode. If Tado° Manager is started without internet and the takeover is on, it starts directly in local mode; when the internet comes back, it asks to sign in to tado° again.

**Background.** As soon as a bridge is paired or a cloud temperature range is enabled, Tado° Manager shows an icon in the system tray: its colour shows the state (green: cloud, orange: local or outage, grey: not connected), and its menu lets you reopen the window, open the *Dashboard* or quit. Closing the window only hides it: internet monitoring and control go on; only *Quit Tado° Manager* stops them. Only one instance runs: starting Tado° Manager again shows the window. The *Start Tado° Manager in the background when the session opens* box creates `~/.config/autostart/tadomngr.desktop` (`--hidden` option, without a window). System notifications report the internet going down and coming back. If the internet comes back while no tado° session is open (after a restart), Tado° Manager hands control back to the cloud and asks you to sign in to reconcile. Under GNOME, the icon only appears with the *AppIndicator* extension; without it, starting Tado° Manager again reopens the window. A sleeping PC controls nothing. If the app folder is moved, tick the autostart box again.

**Real time.** As soon as a bridge is paired, Tado° Manager subscribes to the bridge's HomeKit events: each change of temperature, humidity, setpoint, mode or heating is pushed by the bridge and updates the room's card in place, without any tado° request or quota. This applies in local mode and **also in cloud mode**, where the HomeKit session is opened beside the tado° session, for reading only: commands always go through tado°. Cloud temperature ranges use these values too. In cloud mode, the *Manual control / Automatic schedule* badge stays as of the last *Refresh*. If the bridge refuses events, Tado° Manager reads it every 30 s; if it drops the event connection, Tado° Manager reads it while waiting to subscribe again a minute later. A check read happens every 5 minutes even with events. The charts of today's *History* tab also follow these values: each value received extends the curves (temperature, humidity, setpoint, heating) up to now, redrawn at most every 15 s and never under the pointer; open tables stay open. The thresholds recorded by Tado° Manager are read again every minute. Past days do not change. If the history cannot be saved or read (disk full, access denied), a notice at the top of the window says so. The *Real time* pill (or *Near real time* when reading periodically) in the status bar shows the time of the last value received. Bridge unreachable in cloud mode: new attempt every minute.

**Reconciliation.** Back on the cloud, Tado° Manager lists, room by room, what was changed locally during the period (from the journal: last setpoint, number of changes, unconfirmed failures). For each room: *Give control back to the tado° schedule* (cloud command, confirmed) or *Leave as is*. Two unreconciled outages add up to a single period (`local-period.json`).

The endpoints for schedules (`schedule/activeTimetable`, `schedule/timetables/{id}/blocks`, `defaultOverlay`), whole-home actions (`presenceLock`, multi-room `overlay`, `quickActions` for tado° X) and device identification (`devices/{serial}/identify`) are documented by the community and used by PyTado. They are not among the evidence extracted from the XAPK.

With a bridge lagging behind a cloud command, the card keeps the state confirmed by tado° for a few minutes, instead of briefly reverting to the old state.

Air conditioning, hot water and rooms that are offline or without recognised capabilities are read-only. The tado° schedule can be viewed but not edited: Tado° Manager schedules run over it, from the app. No device installation, geolocation or local radio connection.

By default, the *Stay signed in on this computer* box is ticked: only the tado° refresh token (never a password, which Tado° Manager never sees; never the access token) is kept in `tado-session.bin`, encrypted by the system keyring (Electron `safeStorage`, refused without a keyring), with mode 0600. tado° rotates this token on each use: each new token replaces the previous one in the file. At launch, Tado° Manager exchanges it for an access token; if it is refused, the file is deleted and a new sign-in is requested; without internet, the session is kept in memory (and the local takeover applies if turned on). Box unticked: the tokens stay in the main process's memory and are forgotten on close. *Sign out* also deletes the saved session. The renderer receives neither token nor password. Signing out is local and does not revoke the session on the server.

## Validation and limits

- **218 offline regression tests pass**, including end-to-end scenarios against a simulated HomeKit bridge (outage, local takeover, schedule application, manual command, internet return, reconciliation; startup without internet or session; unreachable bridge), on classic/X requests, OAuth PKCE, refresh, errors and command safety. Local mode is covered by a real HomeKit pairing against a simulated bridge (`hap-nodejs`, on the local interface): read, write, single controller and pairing removal.
- Smoke test passed in a real Electron window with sandbox, preload, IPC and CSP.
- Linux x64 package built; npm audit with no known vulnerability at the time of checking.
- **Validated on a real account**: sign-in and whole-home actions (checked in the official app). Reading schedules and *Blink* remain to be confirmed on real devices. Local mode was paired with a real V3+ bridge: room names, reading and setpoint validated; the schedule copy is not yet. Direct access to Hops and acceptance of the OAuth flow in Electron remain to be confirmed. This software is not an official client guaranteed by tado°.

A network error after a command does not prove it was not applied. Check the state before trying again; writes are never resent automatically.

## Tests

```bash
npm test                  # protocol regression, without network or account
npm run test:coverage     # coverage of the src/ core
npm run check             # JavaScript syntax
npm run smoke             # real Electron, graphical session required
npm audit
npm run pack              # package for the current platform in dist/
npm run dist              # installable packages (AppImage, deb, rpm / exe / dmg) in dist/
npm run screenshots       # README screenshots (docs/screenshots/), on a demo home
```

The fixture responses are synthetic. The outgoing expectations are transcribed from the APK excerpts, not obtained from a real server.

## Protocol and provenance

See **[docs/protocol.md](docs/protocol.md)**: authentication, endpoints, headers, payloads, classic/X differences, errors, implementation decisions and limits of the evidence.

Excerpts of the official app's code are not versioned; only their fingerprints are, in `test/fixtures/contracts.json` (`provenance`). To regenerate them locally from the same XAPK, without running it (file `docs/evidence/source-excerpts.json`, ignored by git, then checked by the tests):

```bash
python3 scripts/extract-evidence.py '/path/to/tado°_10.12.0_APKPure.xapk'
```

The XAPK and the full proprietary bundle are not redistributed in this repository. The first file provided, named `uptodown-com.tado.apk`, was the Uptodown app and is not the source used here.

## Layout

- `src/auth.mjs`: sign-in by **device code** (default, the method tado° documents for third-party apps) or web PKCE sign-in (not recommended, on explicit choice), refresh, in-memory session and resuming a saved session.
- `src/session-store.mjs`: saved tado° session (“Stay signed in”), encrypted by the keyring.
- `src/transport.mjs`: HTTPS, timeout, errors without sensitive data.
- `src/quota.mjs`: tado° daily quota (`ratelimit` header), counters by type, reserve for commands and local block after overrun.
- `src/client.mjs`: classic/X contracts, reading and validation of commands. Also keeps the room → serial numbers map for local mode.
- `src/homekit.mjs`: mDNS discovery, pairing, HomeKit read and write (`hap-controller` library, IP transport only), restricted to local network addresses.
- `src/pairing-store.mjs`: pairing and room map, encrypted by the system keyring.
- `src/local.mjs`: local mode client, same shapes as the cloud client.
- `src/schedule.mjs`: validation of copied schedules and computation of the current block in the home's time zone.
- `src/cloud-ranges.mjs`: cloud control of temperature ranges and weekly schedules, with expiring commands.
- `src/room-program.mjs`: validation of a room's weekly slots, the slot in force and the next change.
- `src/program-file.mjs`: file format of an exported room schedule.
- `src/autopilot.mjs`: automatic local control (schedule, away, open window, frost protection) and its settings.
- `src/traffic.mjs`: exchanges with tado° and the bridge for the *Communications* window, in memory, without credentials.
- `src/comm-log.mjs`: the same exchanges on disk, one JSONL file per day, kept 30 days.
- `src/journal.mjs`: journal of local actions and per-room summary for reconciliation.
- `src/background.mjs`: automatic start (XDG autostart entry) and tray icon image.
- `src/failover.mjs`: who is in control (cloud, local, nobody), switch on outage and return, reconciliation.
- `src/connectivity.mjs`: internet monitoring (TLS probe without quota) and local period to reconcile.
- `src/local-history.mjs`: local history, read back in the format of a tado° daily report.
- `src/range-history.mjs`: thresholds applied by Tado° Manager, recorded for the charts.
- `src/power-history.mjs`: exact heating power (%), recorded at each cloud reading of the rooms, without any extra request.
- `src/weather.mjs`: outdoor weather from Open-Meteo, the place of each home and the readings kept on disk.
- `src/history-health.mjs`: failures to save or read these histories, for the notice in the window.
- `src/live.mjs`: real time over HomeKit (bridge events, periodic reads as a fallback), in both modes.
- `src/theme.mjs`: interface theme (system, light, dark), kept in `ui-settings.json`.
- `src/dashboard.mjs`: Dashboard summary, built without any request from the last read and the bridge values; local history curves, whose gaps are filled by tado° reports.
- `src/migration.mjs`: one-time takeover of the data from the old technical name `mytado` (re-encryption of the pairing and the session).
- `electron/`: isolated windows and restricted IPC bridge.
- `electron/entry.mjs`: entry point; starts `electron/legacy-decrypt.mjs` (decryption under the old name, for the takeover) or `electron/main.mjs`.
- `renderer/`: local interface in English and French; `renderer/app.js` holds the room cards, the dial, the duration, the whole-home actions, the *Devices* tab and the schedule window.
- `renderer/dashboard.html`, `renderer/dashboard.js` and `electron/dashboard-preload.cjs`: Dashboard window, with its own IPC channel limited to two read actions (its summary, opening the main window).
- `renderer/program-view.js`: what applies each day, slots over the tado° schedule, and checks on the slots being edited.
- `renderer/history.js`: “History” view (one chart per room, synchronised cursor). It reads `GET /api/v2/homes/{id}/zones/{zone}/dayReport?date=YYYY-MM-DD`, a known public endpoint but **absent from the evidence extracted from the XAPK**; it is also used for tado° X without validation on a real device.
- `test/`: reference contracts and offline regression.
- `scripts/screenshots/`: README screenshots, taken in a real Electron on made-up data (no account, no network).
- `build/icon.svg`: the app icon; `build/icon.png` (packages) and `electron/icon.png` (windows) are derived from it.
- `.github/workflows/test.yml`: syntax, coverage and audit in CI.

## License

Tado° Manager is free software: you can redistribute it and/or modify it under the terms of the [GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 or (at your option) any later version. Any distributed version, modified or not, must stay under this license, with its source code.

It is distributed in the hope that it will be useful, but **without any warranty**, without even the implied warranty of merchantability or fitness for a particular purpose. It controls heating: check the actual state of your installation before relying on it. Dependencies keep their own licenses (MIT, ISC, BSD, Apache-2.0; MPL-2.0 for `hap-controller`).

Copyright © 2026 hansipie
