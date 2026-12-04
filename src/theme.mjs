import { readFile, rename, writeFile } from 'node:fs/promises';
import { ProtocolError } from './transport.mjs';

/* Interface theme: follow the system (default), or force light or dark. Kept between sessions in a small JSON file
   of the data folder; a missing or unreadable file means "system". */
export const THEMES = Object.freeze(['system', 'light', 'dark']);

export function validTheme(value) {
  if (!THEMES.includes(value)) throw new ProtocolError('INVALID_PARAMETER');
  return value;
}

export class ThemeFile {
  constructor({ file }) { this.file = file; }
  async load() {
    try {
      const { theme } = JSON.parse(await readFile(this.file, 'utf8'));
      return THEMES.includes(theme) ? theme : 'system';
    } catch { return 'system'; }
  }
  async save(theme) {
    validTheme(theme);
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, JSON.stringify({ theme }), { mode: 0o600 });
    await rename(temporary, this.file);
    return theme;
  }
}
