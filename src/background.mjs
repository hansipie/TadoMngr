import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/* Background running: start at session login (Linux: an XDG autostart entry) and the tray icon picture.
   No Electron import here so it can be tested with plain Node. */

export const HIDDEN_FLAG = '--hidden';

// Quoting for the Exec key of a .desktop file (Desktop Entry Specification, "The Exec key").
export function execQuote(arg) {
  const value = String(arg);
  if (/[\n\r]/.test(value)) throw new TypeError('Invalid argument');
  return /^[A-Za-z0-9_\-./=:+,@]+$/.test(value) ? value : `"${value.replace(/(["`$\\])/g, '\\$1')}"`;
}

export function desktopEntry(command) {
  const exec = command.map(execQuote).join(' ').replace(/%/g, '%%');
  return ['[Desktop Entry]', 'Type=Application', 'Name=Tado° Manager', 'Comment=Pilotage du chauffage tado° (arrière-plan)',
    `Exec=${exec}`, 'Terminal=false', 'X-GNOME-Autostart-enabled=true', ''].join('\n');
}

export class Autostart {
  // command: the full command line to start Tado° Manager hidden, e.g. [execPath, HIDDEN_FLAG].
  constructor({ directory, command }) {
    this.file = path.join(directory, 'tadomngr.desktop');
    this.command = command;
  }
  async enabled() {
    try { const text = await readFile(this.file, 'utf8');
      // Entries written before the rename keep working.
      return text.includes('Name=Tado° Manager') || text.includes('Name=MyTado'); } catch { return false; }
  }
  async set(on) {
    if (on) {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(this.file, desktopEntry(this.command), { mode: 0o644 });
    } else await rm(this.file, { force: true });
    return this.enabled();
  }
  /* Entry written under the former technical name (another file name): replaced by the current entry, with the
     current command line, so start at login stays on. Returns whether one was found. */
  async adopt(legacyFile) {
    let text;
    try { text = await readFile(legacyFile, 'utf8'); } catch { return false; }
    // Only an entry of ours is replaced.
    if (!text.includes('Name=MyTado') && !text.includes('Name=Tado° Manager')) return false;
    await this.set(true);
    await rm(legacyFile, { force: true });
    return true;
  }
}

/* Tray picture: a disc in the state colour with a white ring, drawn as a BGRA bitmap
   (for nativeImage.createFromBitmap), so no image file has to ship. */
export const TRAY_COLOURS = { cloud: [0x24, 0x72, 0x68], local: [0xf4, 0x72, 0x30], idle: [0x8a, 0x9b, 0x9c] };
export function trayBitmap(state, size = 32) {
  const [r, g, b] = TRAY_COLOURS[state] ?? TRAY_COLOURS.idle;
  const pixels = Buffer.alloc(size * size * 4);
  const centre = (size - 1) / 2, outer = size / 2 - 0.5, ring = outer - size / 10;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - centre, y - centre);
      const i = (y * size + x) * 4;
      if (d > outer) continue;
      const white = d > ring - size / 16 && d < ring;
      pixels[i] = white ? 255 : b; pixels[i + 1] = white ? 255 : g; pixels[i + 2] = white ? 255 : r; pixels[i + 3] = 255;
    }
  }
  return pixels;
}
