import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProtocolError } from '../src/transport.mjs';
import { TadoClient, placeOf } from '../src/client.mjs';
import { PlaceFile, WeatherHistory, parseHours, weatherState } from '../src/weather.mjs';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'tadomngr-weather-'));
const HOUR = 3600000, PLACE = { name: 'Lyon, France', latitude: 45.75, longitude: 4.85 };
const time = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();

// Answers like Open-Meteo: every hour of the days asked, sunny from 9 to 17 h UTC.
function service() {
  const calls = [];
  return { calls, down: false, async send(url) {
    const u = new URL(url);
    calls.push(u);
    if (this.down) throw new ProtocolError('NETWORK_ERROR');
    const start = Date.parse(u.searchParams.get('start_date')), end = Date.parse(u.searchParams.get('end_date')) + 24 * HOUR;
    const at = Array.from({ length: (end - start) / HOUR }, (_, n) => start + n * HOUR), h = t => new Date(t).getUTCHours();
    return { hourly: { time: at.map(t => t / 1000), temperature_2m: at.map(h), weather_code: at.map(() => 0),
      is_day: at.map(t => (h(t) >= 7 && h(t) < 19 ? 1 : 0)), sunshine_duration: at.map(t => (h(t) > 9 && h(t) <= 17 ? 3600 : 0)),
      wind_speed_10m: at.map(() => 12.5), wind_gusts_10m: at.map(() => 30), wind_direction_10m: at.map(() => 225) } };
  } };
}
const read = day => day.condition.filter(i => !i.forecast);
async function setup(now) {
  const directory = await temp(), transport = service(), clock = { now };
  const open = () => new WeatherHistory({ directory, transport, now: () => clock.now });
  return { directory, transport, clock, open, weather: open() };
}

test('a whole past day is read once, then comes from the disk, even without internet', async () => {
  const { directory, transport, open, weather } = await setup(time(20, 12));
  const day = await weather.day(42, PLACE, '2026-10-18');
  assert.equal(day.error, null);
  assert.equal(day.condition.at(-1).to, time(19, 0));
  assert.ok(day.condition.every(i => !i.forecast));
  assert.deepEqual(day.condition[5].value, { celsius: day.condition[5].value.celsius, state: day.condition[5].value.state, wind: 12.5, gust: 30, direction: 225 });
  assert.equal(day.sunny.reduce((s, i) => s + i.seconds, 0), 8 * 3600);
  assert.deepEqual(await readdir(directory), ['42-2026-10-18.json']);
  transport.down = true;
  assert.deepEqual(await open().day(42, PLACE, '2026-10-18'), day);
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].host, 'api.open-meteo.com');
});

test('today is read up to now and forecast up to midnight, and is read again after half an hour', async () => {
  const { transport, clock, weather } = await setup(time(20, 12, 20));
  const day = await weather.day(42, PLACE, '2026-10-20');
  assert.equal(read(day).at(-1).from, time(20, 12));
  assert.equal(read(day).at(-1).to, clock.now);
  assert.deepEqual([day.condition.find(i => i.forecast).from, day.condition.at(-1).to], [clock.now, time(21, 0)]);
  clock.now += 10 * 60000;
  await weather.day(42, PLACE, '2026-10-20');
  assert.equal(transport.calls.length, 1);
  clock.now += 31 * 60000;
  assert.equal(read(await weather.day(42, PLACE, '2026-10-20')).at(-1).from, time(20, 13));
  assert.equal(transport.calls.length, 2);
});

test('without internet, the part of a day already read is given with the error, and requests are spaced', async () => {
  const { transport, clock, open, weather } = await setup(time(20, 12, 20));
  await weather.day(42, PLACE, '2026-10-20');
  transport.down = true;
  clock.now = time(21, 12);
  const again = open(), day = await again.day(42, PLACE, '2026-10-20');
  assert.equal(day.error, 'WEATHER_UNAVAILABLE');
  // What was only forecast is not passed off as read.
  assert.equal(read(day).at(-1).to, time(20, 12, 20));
  await again.day(42, PLACE, '2026-10-20');
  assert.equal(transport.calls.length, 2);
  transport.down = false;
  clock.now += 6 * 60000;
  const whole = await again.day(42, PLACE, '2026-10-20');
  assert.equal(whole.error, null);
  assert.equal(read(whole).at(-1).to, time(21, 0));
});

test('a day kept without the wind is read again, and still shown when that fails', async () => {
  const { directory, transport, open } = await setup(time(20, 12));
  await writeFile(path.join(directory, '42-2026-10-18.json'), JSON.stringify({ latitude: PLACE.latitude, longitude: PLACE.longitude,
    at: time(20, 0), hours: [[time(18, 5), 7, 0, 0, 0]] }));
  transport.down = true;
  const old = await open().day(42, PLACE, '2026-10-18');
  assert.deepEqual([old.condition.length, old.condition[0].value.wind, old.error], [1, null, 'WEATHER_UNAVAILABLE']);
  transport.down = false;
  assert.equal((await open().day(42, PLACE, '2026-10-18')).condition[0].value.wind, 12.5);
});

test('a day read for another place is read again, and old days come from the archive', async () => {
  const { transport, weather } = await setup(time(20, 12));
  await weather.day(42, PLACE, '2026-10-18');
  await weather.day(42, { ...PLACE, latitude: 48.85 }, '2026-10-18');
  assert.equal(transport.calls[1].searchParams.get('latitude'), '48.85');
  await weather.day(42, PLACE, '2026-01-15');
  assert.equal(transport.calls[2].host, 'archive-api.open-meteo.com');
  await assert.rejects(weather.day(42, PLACE, '2026-10-21'), { code: 'INVALID_DATE' });
  await assert.rejects(weather.day('../42', PLACE, '2026-10-18'), { code: 'INVALID_PARAMETER' });
});

test('a day that cannot be written is shown all the same, and reported', async () => {
  const { directory, transport, clock } = await setup(time(20, 12));
  await writeFile(path.join(directory, 'file'), '');
  const weather = new WeatherHistory({ directory: path.join(directory, 'file'), transport, now: () => clock.now });
  assert.ok((await weather.day(42, PLACE, '2026-10-18')).condition.length);
  assert.ok(weather.health.status('2026-10-18').write);
});

test('only days older than 400 days are removed', async () => {
  const { directory, weather } = await setup(time(20, 12));
  for (const name of ['42-2025-01-01.json', '42-2026-10-01.json', 'other.json']) await writeFile(path.join(directory, name), '{}');
  await weather.prune();
  assert.deepEqual((await readdir(directory)).sort(), ['42-2026-10-01.json', 'other.json']);
});

test('the place of each home is kept and checked, and follows tado°', async () => {
  const file = path.join(await temp(), 'places.json');
  assert.equal(await new PlaceFile({ file }).get(42), null);
  await new PlaceFile({ file }).set(42, { ...PLACE, other: 1 });
  await assert.rejects(new PlaceFile({ file }).set(42, { ...PLACE, latitude: 91 }), { code: 'INVALID_PARAMETER' });
  assert.deepEqual(await new PlaceFile({ file }).get(42), PLACE);
  assert.equal(await new PlaceFile({ file }).get(43), null);
  const moved = { name: '', latitude: 48.85, longitude: 2.35 };
  await new PlaceFile({ file }).set(42, moved);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { 42: moved });
});

test('the position comes with the details of the home, without another request, rounded and without the street', async () => {
  const details = { name: 'Home', address: { addressLine1: '1 Main Street', city: 'Lyon' }, geolocation: { latitude: 45.764043, longitude: 4.835659 } };
  const urls = [];
  const client = new TadoClient({ homeIds: async () => [42], access: async () => 'token' }, { async send(url) { urls.push(url); return details; } });
  assert.equal(client.place(42), null);
  await client.homes();
  assert.deepEqual(client.place(42), { name: 'Lyon', latitude: 45.76, longitude: 4.84 });
  assert.equal(urls.length, 1);
  assert.equal(placeOf({ ...details, geolocation: null }), null);
  assert.deepEqual(placeOf({ geolocation: { latitude: 1, longitude: 2 } }), { name: '', latitude: 1, longitude: 2 });
  client.clear();
  assert.equal(client.place(42), null);
});

test('the weather codes match the states drawn, and sunshine goes to the hour it was measured in', () => {
  assert.deepEqual([0, 2, 3, 45, 53, 63, 73, 81, 86, 95, 12].map(c => weatherState(c, true)),
    ['SUN', 'CLOUDY_PARTLY', 'CLOUDY', 'FOGGY', 'DRIZZLE', 'RAIN', 'SNOW', 'SCATTERED_RAIN', 'SCATTERED_SNOW', 'THUNDERSTORM', null]);
  assert.equal(weatherState(0, false), 'NIGHT_CLEAR');
  assert.deepEqual(parseHours({ hourly: { time: [0, 3600, 7200], temperature_2m: [1, null, 3], weather_code: [0, 0, 0], is_day: [1, 1, 1],
    sunshine_duration: [10, 20, 30], wind_speed_10m: [5, 6, null] } }, 0, 3 * HOUR),
  [[0, 1, 0, 1, 20, 5, null, null], [2 * HOUR, 3, 0, 1, 0, null, null, null]]);
  assert.throws(() => parseHours({}, 0, 1), { code: 'WEATHER_UNAVAILABLE' });
});
