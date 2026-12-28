import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProtocolError } from './transport.mjs';
import { localDate } from './client.mjs';
import { HistoryHealth } from './history-health.mjs';

/* Outdoor weather, from Open-Meteo (no account, no key), at the position tado° has for each home. Without a
   position, nothing is asked. Only the rounded coordinates and the days are sent.
   Each day read is kept on disk, one file per home and day, so it is still there without internet. */

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
const HOUR = 3600000;
const DAY = 24 * HOUR;
// The forecast service also gives the last three months; older days come from the archive.
const FORECAST_DAYS = 80;
const KEEP_DAYS = 400;
const STALE = 30 * 60000;
const RETRY = 5 * 60000;

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const within = (value, limit) => Number.isFinite(value) && Math.abs(value) <= limit;

export function validPlace(value) {
  if (!within(value?.latitude, 90) || !within(value.longitude, 180)) throw new ProtocolError('INVALID_PARAMETER');
  return { name: text(value.name, 100), latitude: value.latitude, longitude: value.longitude };
}
const validHome = id => { if (!Number.isSafeInteger(id) || id < 0) throw new ProtocolError('INVALID_PARAMETER'); return id; };
// Whatever went wrong with Open-Meteo has its own code: the usual ones speak of tado°.
const unavailable = () => new ProtocolError('WEATHER_UNAVAILABLE');

/* The place of each home, as tado° last gave it: { homeId: { name, latitude, longitude } }. Kept for the local mode and
   the times without internet. A missing or damaged file means none. */
export class PlaceFile {
  #places = null;
  constructor({ file }) { this.file = file; }
  async all() {
    if (this.#places) return this.#places;
    const places = {};
    try {
      for (const [id, place] of Object.entries(JSON.parse(await readFile(this.file, 'utf8')))) {
        try { if (/^\d+$/.test(id)) places[id] = validPlace(place); } catch { /* left out */ }
      }
    } catch { /* none */ }
    return (this.#places ??= places);
  }
  async get(homeId) { return (await this.all())[validHome(homeId)] ?? null; }
  async set(homeId, place) {
    const all = await this.all(), wanted = validPlace(place);
    if (JSON.stringify(all[validHome(homeId)]) === JSON.stringify(wanted)) return wanted;
    const next = { ...all, [homeId]: wanted };
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
    await rename(temporary, this.file);
    this.#places = next;
    return wanted;
  }
}

// WMO weather code -> the states the page draws.
export function weatherState(code, day) {
  if (code === 0 || code === 1) return day ? 'SUN' : 'NIGHT_CLEAR';
  if (code === 2) return day ? 'CLOUDY_PARTLY' : 'NIGHT_CLOUDY';
  if (code === 3) return day ? 'CLOUDY' : 'NIGHT_CLOUDY';
  if (code === 45 || code === 48) return 'FOGGY';
  if (code >= 51 && code <= 57) return 'DRIZZLE';
  if (code >= 61 && code <= 67) return 'RAIN';
  if (code >= 71 && code <= 77) return 'SNOW';
  if (code >= 80 && code <= 82) return 'SCATTERED_RAIN';
  if (code === 85 || code === 86) return 'SCATTERED_SNOW';
  if (code >= 95 && code <= 99) return 'THUNDERSTORM';
  return null;
}

/* Hourly rows [at, celsius, code, day, sunshine seconds, wind, gusts, direction] from an answer, for the hours begun
   between two times. Wind in km/h, direction in degrees, where it comes from; null when not given.
   Open-Meteo gives the sunshine of the hour before each time: a row takes the next one's. */
export function parseHours(raw, from, until) {
  const h = raw?.hourly;
  if (!Array.isArray(h?.time)) throw unavailable();
  return h.time.map((time, n) => [time * 1000, h.temperature_2m?.[n], h.weather_code?.[n] ?? null, h.is_day?.[n] === 1 ? 1 : 0,
    Math.min(3600, Math.max(0, Math.round(h.sunshine_duration?.[n + 1] ?? 0))),
    ...[h.wind_speed_10m, h.wind_gusts_10m, h.wind_direction_10m].map(v => (Number.isFinite(v?.[n]) ? v[n] : null))])
    .filter(([at, celsius]) => Number.isFinite(at) && Number.isFinite(celsius) && at >= from && at < until);
}
const FIELDS = 8;
const validRow = r => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) && Number.isFinite(r[4]);

export class WeatherHistory {
  #kept = new Map(); // file name -> { latitude, longitude, at, hours }
  #pending = new Map();
  #failed = new Map();
  health = new HistoryHealth();
  constructor({ directory, transport, now = () => Date.now() }) { this.directory = directory; this.transport = transport; this.now = now; }

  async #stored(name, date) {
    if (this.#kept.has(name)) return this.#kept.get(name);
    const content = await this.health.read(date, () => readFile(path.join(this.directory, name), 'utf8'));
    let entry = null;
    try { entry = JSON.parse(content); } catch { /* none, or damaged */ }
    if (!Number.isFinite(entry?.at) || !Array.isArray(entry.hours)) return null;
    entry.hours = entry.hours.filter(validRow);
    this.#kept.set(name, entry);
    return entry;
  }

  async #fetch(name, place, from, to) {
    const now = this.now(), utc = t => new Date(t).toISOString().slice(0, 10);
    const url = `${now - from > FORECAST_DAYS * DAY ? ARCHIVE : FORECAST}?${new URLSearchParams({
      latitude: String(place.latitude), longitude: String(place.longitude),
      hourly: 'temperature_2m,weather_code,is_day,sunshine_duration,wind_speed_10m,wind_gusts_10m,wind_direction_10m',
      wind_speed_unit: 'kmh', timeformat: 'unixtime', timezone: 'GMT',
      // One more hour on each side: tado°'s day often starts just before midnight, and sunshine is given afterwards.
      start_date: utc(from - HOUR), end_date: utc(to + HOUR) })}`;
    const hours = parseHours(await this.transport.send(url), from - HOUR, to);
    if (!hours.length) throw unavailable();
    const entry = { latitude: place.latitude, longitude: place.longitude, at: now, hours };
    this.#kept.set(name, entry);
    // A disk failure is told by `health`; the day read is shown all the same.
    await this.health.write(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const file = path.join(this.directory, name);
      await writeFile(`${file}.tmp`, JSON.stringify(entry), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    }).catch(() => {});
    return entry;
  }

  /* The weather of a day at a home's place: { condition, sunny, error }, intervals of an hour over the whole day. What
     comes after the reading is marked `forecast`: the rest of today, or of a day never read again since. Read from the
     disk when the day is whole there, or read less than half an hour ago; from Open-Meteo otherwise. When that fails,
     what the disk has is given with the error. */
  async day(homeId, place, date) {
    validHome(homeId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ProtocolError('INVALID_DATE');
    const [y, m, d] = date.split('-').map(Number), now = this.now();
    const from = new Date(y, m - 1, d).getTime(), to = new Date(y, m - 1, d + 1).getTime();
    if (!(from <= now) || localDate(new Date(from)) !== date || now - from > (KEEP_DAYS + 1) * DAY) throw new ProtocolError('INVALID_DATE');
    const name = `${homeId}-${date}.json`, key = `${name}@${place.latitude},${place.longitude}`;
    let entry = await this.#stored(name, date), error = null;
    // Read for another place: the home's was changed since.
    if (entry && (entry.latitude !== place.latitude || entry.longitude !== place.longitude)) entry = null;
    // A day kept before the wind was read is read again.
    if (!entry || entry.hours.some(row => row.length < FIELDS) || (entry.at < to + HOUR && now - entry.at >= STALE)) {
      if (now - (this.#failed.get(key) ?? -Infinity) < RETRY) error = 'WEATHER_UNAVAILABLE';
      else {
        try {
          if (!this.#pending.has(key)) this.#pending.set(key, this.#fetch(name, place, from, to).finally(() => this.#pending.delete(key)));
          entry = await this.#pending.get(key);
          this.#failed.delete(key);
        } catch { this.#failed.set(key, now); error = 'WEATHER_UNAVAILABLE'; }
      }
    }
    // The hour under way when the day was read is cut in two: read, then forecast.
    const hours = (entry?.hours ?? []).flatMap(([at, celsius, code, day, sun, wind = null, gust = null, direction = null]) => {
      const value = { celsius, state: weatherState(code, day === 1), wind, gust, direction }, end = at + HOUR;
      const cut = Math.min(end, Math.max(at, entry.at));
      return [{ from: at, to: cut, forecast: false, value, sun }, { from: cut, to: end, forecast: true, value, sun }].filter(i => i.to > i.from);
    });
    return { error,
      condition: hours.map(({ from, to, forecast, value }) => ({ from, to, forecast, value })),
      // value: mostly sunny; seconds: the sunshine itself, for the day's total.
      sunny: hours.map(({ from, to, forecast, sun }) => ({ from, to, forecast, value: sun >= 1800, seconds: Math.round(sun * (to - from) / HOUR) })) };
  }

  async prune(now = this.now()) {
    const oldest = localDate(new Date(now - KEEP_DAYS * DAY));
    let names = [];
    try { names = await readdir(this.directory); } catch { return; }
    for (const name of names) {
      const match = /^\d+-(\d{4}-\d{2}-\d{2})\.json(\.tmp)?$/.exec(name);
      if (match && match[1] < oldest) await rm(path.join(this.directory, name), { force: true });
    }
  }
}
