# Changelog

All notable changes to Tado° Manager are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versioning follows [Semantic Versioning](https://semver.org/).

## [1.6.0] - 2026-12-28

### Added

- The *History* view gives the exact heating power next to the level, for example *medium (42 %)*: under the pointer, on the heating blocks and in the hourly table. tado° keeps no history of it, so Tado° Manager records it each time it reads the rooms from the cloud, without any extra request. Days before this version have no percentage, nor do times without a reading or in local mode.
- These readings are kept for 400 days on this computer, in the `power-history` folder of the application's data. The notice about a history that cannot be saved or read covers them too.
- The outdoor weather chart of the *History* view has a legend with its location.
- It also shows the wind (speed, gusts and direction) and, for today, the forecast up to midnight, dashed or faded.
- The weather readings are kept for 400 days on this computer, in the `weather-history` folder of the application's data, so they stay visible without internet and in local mode.

### Changed

- The outdoor weather of the *History* view comes from Open-Meteo instead of tado°. It is read at the home's position given by tado°, rounded to about 1 km; nothing else is sent.

## [1.5.0] - 2026-12-20

### Added

- A notice at the top of the main window when the history cannot be saved or read (disk full, access denied). It goes away once the problem is solved.

### Changed

- The *Schedule* button for the whole home puts each room back on its own schedule: the Tado° Manager slot in force if there is one, otherwise the tado° schedule. It used to pause that slot. It also ends the ranges kept with *Keep within ±*, which used to come back later. The confirmation says so.

### Fixed

- The thresholds of the current day appear on the *History* charts by themselves, within a minute or two, without *Load*. This uses no tado° request. While the pointer is over the charts, they wait for it to leave.
- The green band of the thresholds no longer shows one-minute holes while a range is held. Holes already recorded stay. When Tado° Manager stops, the band can run up to two minutes longer than before.
- With the tray icon shown, Tado° Manager now stops when the system asks it to (end of session, shutdown). It used to close its windows and then hang. *Quit* in the tray menu was not affected.
- A history entry that could not be saved is tried again at the next pass, about a minute later, instead of after 5 minutes.

## [1.4.0] - 2026-12-16

### Added

- Weekly schedules per room through the cloud, for classic tado° and tado° X: time slots with a setpoint and, if wanted, a margin, which replace the tado° schedule while Tado° Manager runs. tado° takes over outside the slots.
- One *Schedule* window per room: the slots to edit, drawn as you type over the tado° schedule, what drives the room now, and *Resume the schedule* when a temperature chosen by hand pauses it. *Back to the cloud schedule* deletes the room's slots, after a confirmation.
- *Import* and *Export* of a room's schedule, as a JSON file that names neither the home, the room nor the account. An import applies only once saved.
- *Keep within ±* has a duration, like a fixed temperature: until the next block, for a time, or with no limit. The room then goes back to its schedule.

### Changed

- The settings of a room open on what is in force, named at the top: the tado° schedule, the slot of the Tado° Manager schedule with its margin, or the command set by hand with the time it has left.
- In local mode, the duration chosen on the card now applies to a fixed temperature too: Tado° Manager holds it and goes back to the schedule at the end, instead of following the room's setting in tado°. It must be running at that time.
- The margin of each room is set on its card, no longer in the settings.
- A single *Schedule* button on each card replaces the split one, and *Close* replaces *Cancel*.

### Fixed

- HomeKit reconnects by itself after a long loss of the bridge. When an internet cut came while the bridge was out of reach (another network, for instance), the failed switch to local mode closed the HomeKit session and nothing reopened it until Tado° Manager restarted. Tado° Manager now tries again every minute until the bridge answers.

## [1.3.0] - 2026-12-10

### Added

- Temperature ranges: on a room's card, *Keep within ± X °C* keeps the room between two thresholds around the chosen temperature (± 0.5 °C by default, set per room in the settings). Heating starts at or below the lower threshold with the upper threshold as setpoint. At or above the upper threshold, the heat is not switched off: the setpoint drops to a safety value 0.5 °C below the lower threshold, so tado° still keeps the room warm if Tado° Manager stops or reads it late. This safety setpoint is on by default; turning it off in the settings switches the heat off at the upper threshold instead. Window detection, frost protection and *Away* apply; a manual command holds until the next phase, for 2 hours at most.
- Cloud temperature ranges, for classic tado° and tado° X, without a bridge: readings every 15 to 30 minutes within the account quota, with commands that expire after 90 minutes and are renewed while needed. With a paired V3+ bridge reporting every configured room, ranges are checked every minute from the bridge temperatures. While tado° reports the home as away, rooms follow their tado° away setting.
- Charts show the temperature ranges in force: a green band between the two thresholds, in the *History* view (chart, hover readout and hourly table) and on the dashboard. Tado° Manager records the thresholds it applies from now on; under a range the setpoint line, now named *Setpoint sent*, is drawn fainter, since it shows what tado° received (upper threshold, safety setpoint or OFF) rather than the target.
- *Communications* window (*Settings → Activity*): the exchanges with the bridge (HomeKit) and with tado°, with the daily quota each cloud exchange used and what is left. Without credentials; also written to `comm-log/` (one JSONL file per day, kept 30 days, without the home's address and position).

### Changed

- The tray icon and background running also start when a cloud temperature range is enabled.
- The hour ticks of the history charts fall on the local clock hours.

## [1.2.1] - 2026-12-04

### Fixed

- The time of the last real-time values no longer stays frozen after a failed check read: values pushed by the bridge count as fresh again.
- Automatic refreshes (history, rooms, devices, settings, autopilot journal, dashboard) no longer bring the page back to the top: the scroll position is kept.

## [1.2.0] - 2026-12-04

### Added

- English interface. By default the language follows the system (French for a French system, English otherwise). The *Language* button, at the top right between *Theme* and *About*, switches between English and French; a choice made with it is kept from one session to the next. The tray menu, the notifications, the native dialogs and the Dashboard follow the choice, and dates and numbers are written the way the chosen language writes them.
- Wide view: a button at the top right makes the page fill the whole window. Rooms and devices are then laid out as tiles of equal size, and the *History* tab shows two charts per row.

### Changed

- The theme menu and the *About* link leave the header for a row of round buttons at the top right (width, theme, language, About). The *Theme* button cycles through *System*, *Light* and *Dark*.
- The app icon is shown next to the title in the header.
- The local mode panel is renamed *Settings*. The *Start Tado° Manager in the background when the session opens* box moves to its own *Session start* frame, as it is not about the internet takeover.
- The README, the changelog and the protocol notes are now in English.

### Fixed

- When the window is narrow, the status bar wraps onto a second line instead of squeezing its items, and the page keeps clear of it.

## [1.1.1] - 2026-12-04

### Fixed

- The tray icon shows again under GNOME (AppIndicator extension), instead of three small dots. It is no longer replaced right after it is created nor every minute, but only when the state changes.

## [1.1.0] - 2026-12-04

### Added

- Dark mode. The *Theme* menu, in the header, chooses the appearance: *System* (default, follows the system's light or dark mode), *Light* or *Dark*. The choice is kept from one session to the next and also applies to native dialogs. Room cards, the dial, the history charts and the quota stay readable in both themes ([#7](https://github.com/hansipie/TadoMngr/issues/7)).
- Dashboard: a compact summary window, opened from the tray icon menu or with the `--dashboard` option. It shows the mode, presence, each room's state (temperature, setpoint, humidity, heating) with the curve of the last 12 hours and the heating periods, alerts (room offline, low battery, low quota) and the remaining quota. The curves come from the bridge values, recorded as they arrive; where they are missing (Tado° Manager closed, no bridge), tado° reports fill the gaps, read sparingly: once for yesterday, at most once an hour for today, never out of the quota reserve kept for commands ([#6](https://github.com/hansipie/TadoMngr/issues/6)).
- App icon: a thermostat dial around a heated house, in the interface's colours. It replaces Electron's default icon in the packages (Linux, Windows, macOS), the applications menu and the taskbar.
- License: Tado° Manager is distributed under the GNU GPL version 3 or later (`LICENSE` file).

### Fixed

- The interface no longer stays stuck when the list of homes could not be read at startup (no network, or the machine put to sleep during a background start). A **Try again** button appears, and the read is restarted on its own when the network comes back and when the window opens. The same applies when a saved session is restored while tado° is unreachable.
- After a network error or a timeout, the message only warns that a command may have been applied if a command had just been sent (setpoint, whole-home action, device blinking). A read that fails only shows “Network connection failed.” or “Timed out: tado° did not answer.”.
- The app name in the header is the page's main heading, for screen readers.

### Changed

- With a paired bridge, the bridge values are also recorded in the local history in cloud mode (and no longer only in local mode): they are the source of the Dashboard curves.
- The welcome banner “A home at the right temperature.” is removed from the main page. Its introductory sentence moves to *About*.

## [1.0.0] - 2026-12-04

First published release.

### Added

- Sign-in to tado° by device code (recommended) or through the web page, with a saved session encrypted by the system keyring.
- Rooms of classic and tado° X homes: temperature, humidity, state, setpoint with the dial (with an OFF notch) and duration with the slider, native confirmation of each command.
- Whole-home actions: away or home, Schedule, Boost and OFF.
- Each room's schedule, read-only.
- *Devices* tab with the *Blink* button, and *History* tab.
- HomeKit local mode with an Internet Bridge V3+: pairing, schedule copy, automatic control (away, open window, frost protection), takeover when the internet is down and reconciliation when the cloud comes back.
- Real-time updates from the bridge, in local mode as in cloud mode.
- Tray icon, background operation and automatic start at login.
- Takeover of the data from the former MyTado app.
- Installable packages for Linux, Windows and macOS, with their SHA-256 checksums.

[1.6.0]: https://github.com/hansipie/TadoMngr/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/hansipie/TadoMngr/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/hansipie/TadoMngr/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/hansipie/TadoMngr/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/hansipie/TadoMngr/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/hansipie/TadoMngr/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/hansipie/TadoMngr/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/hansipie/TadoMngr/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/hansipie/TadoMngr/releases/tag/v1.0.0
