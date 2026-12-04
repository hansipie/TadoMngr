# Changelog

All notable changes to Tado° Manager are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- English interface. By default the language follows the system (French for a French system, English otherwise). A button at the top right, between *Theme* and *About*, switches between English and French; a choice made with it is kept from one session to the next.
- A button at the top right to use the full width of the window.

### Changed

- The *Theme* and *About* buttons are grouped in a toolbar at the top right, and the app icon is shown in the header.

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

[Unreleased]: https://github.com/hansipie/TadoMngr/compare/v1.1.1...HEAD
[1.1.1]: https://github.com/hansipie/TadoMngr/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/hansipie/TadoMngr/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/hansipie/TadoMngr/releases/tag/v1.0.0
