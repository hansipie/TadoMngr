/* Probe history: one card per room, shared time axes and a synchronised cursor.
   No network data here: everything goes through window.tado: history (dayReport)
   and weather (Open-Meteo), both read by the main process. */
// SVG_NS comes from app.js, loaded first: the page's scripts share one global scope, a second declaration would stop this one.
// Series colours read on both themes. Neutral parts (grid, axis, cursor, background) carry a class instead: the
// style sheet colours them per theme (a CSS rule wins over the SVG attribute).
const COLORS = { temperature: '#257de0', target: '#f47230', humidity: '#00b894', heat: '#f47230', range: '#2f9e44',
  grid: '#e3eaea', axis: '#8a9b9c', text: '#4d6163' };
const HEAT_OPACITY = [0, 0.3, 0.6, 1];
const heatName = level => t('history.level.' + level);
// Room mode (dayReport "stripes"). Only exceptional modes are drawn; the schedule is the empty baseline.
const STATE = { AWAY: { color: '#8a9b9c' }, OVERLAY_ACTIVE: { color: '#6a4ce2' }, OPEN_WINDOW_DETECTED: { color: '#e24d8b' } };
const STATES = ['HOME', 'HOME_LOCATION_BASED_CONTROL_OFF', 'AWAY', 'OVERLAY_ACTIVE', 'OPEN_WINDOW_DETECTED',
  'MEASURING_DEVICE_DISCONNECTED', 'OTHER'];
const stateName = state => (STATES.includes(state) ? t('history.state.' + state) : undefined);
const weatherName = state => (Object.hasOwn(WEATHER_KIND, state) ? t('weather.' + state) : undefined);
const OUTSIDE = '#7b8e8f', SUN = '#f2a600', WIND = '#2a8fa8', GUST = '#a86fc4';
// Weather families: soft background + icon + label (colour is never the only cue). Text stays #233739.
const WEATHER_FAMILIES = {
  sun: { fill: '#fbe6a0' }, cloud: { fill: '#dde4e8' }, rain: { fill: '#b8dcee' }, snow: { fill: '#dfe7f8' },
  storm: { fill: '#d3c3e0' }, fog: { fill: '#e6e3d6' }, night: { fill: '#c5cde8' },
};
// state -> [family, icon]
const WEATHER_KIND = { SUN: ['sun', 'sun'], CLOUDY_PARTLY: ['sun', 'partly'], CLOUDY: ['cloud', 'cloud'],
  CLOUDY_MOSTLY: ['cloud', 'cloud'], DRIZZLE: ['rain', 'rain'], RAIN: ['rain', 'rain'], SCATTERED_RAIN: ['rain', 'rain'],
  SCATTERED_RAIN_SNOW: ['snow', 'sleet'], SCATTERED_SNOW: ['snow', 'snow'], SNOW: ['snow', 'snow'],
  THUNDERSTORM: ['storm', 'storm'], FOGGY: ['fog', 'fog'], NIGHT_CLEAR: ['night', 'moon'], NIGHT_CLOUDY: ['night', 'moonCloud'] };
const weatherFamily = state => WEATHER_FAMILIES[WEATHER_KIND[state]?.[0]] ?? { fill: '#e7eeee' };
const ICON_INK = '#233739', CLOUD = 'M3 10h6.2a2.3 2.3 0 0 0 .2-4.6A3.4 3.4 0 0 0 2.9 6.3 1.9 1.9 0 0 0 3 10Z';
const ICON_PARTS = {
  sun: g => { el('circle', { cx: 6, cy: 6, r: 2.3 }, g);
    for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, c = Math.cos(a), n = Math.sin(a);
      el('line', { x1: 6 + 3.6 * c, y1: 6 + 3.6 * n, x2: 6 + 5.3 * c, y2: 6 + 5.3 * n }, g); } },
  moon: g => el('path', { d: 'M8.6 1.6A4.7 4.7 0 1 0 10.4 8.4 3.8 3.8 0 0 1 8.6 1.6Z' }, g),
  cloud: g => el('path', { d: CLOUD }, g),
  partly: g => { el('circle', { cx: 4, cy: 4, r: 1.7 }, g);
    for (const [a, b, c, d] of [[4, .3, 4, 1], [.3, 4, 1, 4], [1.4, 1.4, 1.9, 1.9], [6.6, 1.4, 6.1, 1.9]])
      el('line', { x1: a, y1: b, x2: c, y2: d }, g);
    el('path', { d: 'M4.6 10.5h4.6a2 2 0 0 0 .2-4 3 3 0 0 0-5.6.9 1.6 1.6 0 0 0 .8 3.1Z', fill: '#fff', 'fill-opacity': 0.55 }, g); },
  moonCloud: g => { el('path', { d: 'M6 1.2A3.6 3.6 0 1 0 8.4 6.4 2.9 2.9 0 0 1 6 1.2Z' }, g);
    el('path', { d: 'M4.6 11h4.6a2 2 0 0 0 .2-4 3 3 0 0 0-5.6.9 1.6 1.6 0 0 0 .8 3.1Z', fill: '#fff', 'fill-opacity': 0.55 }, g); },
  fog: g => { for (const [y, a, b] of [[3, 2, 10], [6, 1, 11], [9, 2.5, 9.5]]) el('line', { x1: a, y1: y, x2: b, y2: y }, g); },
  rain: g => { el('path', { d: CLOUD, transform: 'translate(0 -2)' }, g);
    for (const x of [3.5, 6, 8.5]) el('line', { x1: x, y1: 8, x2: x - 1, y2: 11 }, g); },
  snow: g => { for (let k = 0; k < 3; k++) { const a = k * Math.PI / 3;
    el('line', { x1: 6 - 5 * Math.cos(a), y1: 6 - 5 * Math.sin(a), x2: 6 + 5 * Math.cos(a), y2: 6 + 5 * Math.sin(a) }, g); } },
  sleet: g => { el('path', { d: CLOUD, transform: 'translate(0 -2)' }, g);
    el('line', { x1: 3.5, y1: 8, x2: 2.5, y2: 11 }, g); el('circle', { cx: 6.2, cy: 9.6, r: 0.6 }, g);
    el('line', { x1: 8.5, y1: 8, x2: 7.5, y2: 11 }, g); },
  storm: g => { el('path', { d: CLOUD, transform: 'translate(0 -2)' }, g);
    el('path', { d: 'M6.6 6.6 4.8 9.2h2l-1 2.4', fill: 'none' }, g); },
};
/* 12x12 line icon centred on (cx, cy). Purely decorative: the block's <title> and label carry the meaning. */
function icon(parent, name, cx, cy) {
  const g = el('g', { transform: `translate(${cx - 6} ${cy - 6})`, fill: 'none', stroke: ICON_INK, 'stroke-width': 1.1,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'wicon' }, parent);
  ICON_PARTS[name]?.(g);
  return g;
}
const weatherEmoji = { sun: '☀️', partly: '⛅', cloud: '☁️', rain: '🌧️', snow: '❄️', sleet: '🌨️', storm: '⛈️',
  fog: '🌫️', moon: '🌙', moonCloud: '☁️' };
const GAP_MS = 60 * 60 * 1000; // a line is broken when the probe skipped more than an hour
const MARGIN = { left: 46, right: 112, top: 12, bottom: 24 };
let historyData = null, historyDay = null, hoverCharts = [], resizeTimer = null;
let historyRollover = false;
// The outdoor weather of the day shown: { place, condition, sunny, error }, with its forecast; null until it is read.
let historyWeather = null;

const pad2 = n => String(n).padStart(2, '0');
const isoDay = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const clock = ms => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
const fmt = (v, digits = 1) => v.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.append(e);
  return e;
}

function domain(values, minSpan, step) {
  if (!values.length) return [0, minSpan];
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  return [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];
}

// Value lookups used by the synchronized readout.
function pointAt(points, t) {
  let best = null;
  for (const p of points) if (Math.abs(p[0] - t) <= 20 * 60000 && (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t))) best = p;
  return best ? best[1] : undefined;
}
const intervalAt = (intervals, t) => intervals.find(i => i.from <= t && t < i.to);
/* The parts of `intervals` outside and inside the periods of `cover` (both sorted lists of { from, to }): a setpoint
   sent under a range is drawn fainter, the range's band telling what the room is kept within. */
function splitBy(intervals, cover) {
  const outside = [], inside = [];
  for (const i of intervals) {
    let at = i.from;
    for (const c of cover) {
      if (c.to <= at || c.from >= i.to) continue;
      if (c.from > at) outside.push({ ...i, from: at, to: c.from });
      inside.push({ ...i, from: Math.max(at, c.from), to: Math.min(i.to, c.to) });
      at = Math.min(i.to, c.to);
    }
    if (at < i.to) outside.push({ ...i, from: at, to: i.to });
  }
  return [outside, inside];
}
const rangeText = band => t('history.range', { min: fmt(band.min), max: fmt(band.max) });

function linePath(points, x, y) {
  let d = '', prev = null;
  for (const [t, v] of points) {
    d += (prev === null || t - prev > GAP_MS ? 'M' : 'L') + x(t).toFixed(1) + ' ' + y(v).toFixed(1);
    prev = t;
  }
  return d;
}
function stepPath(intervals, x, y) {
  let d = '', prev = null;
  for (const i of intervals) {
    if (i.value === null) { prev = null; continue; }
    d += (prev && prev.to === i.from ? 'V' + y(i.value).toFixed(1) : 'M' + x(i.from).toFixed(1) + ' ' + y(i.value).toFixed(1))
      + 'H' + x(i.to).toFixed(1);
    prev = i;
  }
  return d;
}

/* Grid marks on the local clock every few hours (0h, 3h, 6h…), wherever the data starts: a tado° day report often
   starts a quarter of an hour before midnight. Steps of one real hour from a round hour, so that a daylight-saving
   day keeps its marks on round hours (the repeated hour of the autumn appears twice). */
function hourTicks(x0, x1, every = 3) {
  const start = new Date(x0);
  start.setMinutes(0, 0, 0);
  const ticks = [];
  for (let t = start.getTime(); t <= x1; t += 3600000) if (t >= x0 && new Date(t).getHours() % every === 0) ticks.push(t);
  return ticks;
}

/* One plot: shared x-domain, single y-axis, direct labels in the right margin, crosshair.
   bands: the temperature ranges in force ({ from, to, min, max }), drawn under the series; a step series with
   `faintUnder` is drawn fainter over them. */
function plot(parent, { width, height, x0, x1, y0, y1, yStep, unit, series, label, shade = [], bands = [], bandName = '' }) {
  const svg = el('svg', { width, height, role: 'img', 'aria-label': label, class: 'plot' }, parent);
  const pw = width - MARGIN.left - MARGIN.right, ph = height - MARGIN.top - MARGIN.bottom;
  const x = t => MARGIN.left + ((t - x0) / (x1 - x0)) * pw;
  const y = v => MARGIN.top + (1 - (v - y0) / (y1 - y0)) * ph;
  for (let v = y0; v <= y1 + 1e-9; v += yStep) {
    el('line', { x1: MARGIN.left, x2: MARGIN.left + pw, y1: y(v), y2: y(v), stroke: COLORS.grid, class: 'grid' }, svg);
    el('text', { x: MARGIN.left - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'tick' }, svg).textContent = fmt(v, yStep % 1 ? 1 : 0) + unit;
  }
  for (const t of hourTicks(x0, x1)) {
    el('line', { x1: x(t), x2: x(t), y1: MARGIN.top, y2: MARGIN.top + ph, stroke: COLORS.grid, class: 'grid' }, svg);
    el('text', { x: x(t), y: height - 6, 'text-anchor': 'middle', class: 'tick' }, svg).textContent = pad2(new Date(t).getHours()) + 'h';
  }
  el('line', { x1: MARGIN.left, x2: MARGIN.left + pw, y1: MARGIN.top + ph, y2: MARGIN.top + ph, stroke: COLORS.axis, class: 'axis' }, svg);
  const clip = 'clip-' + Math.random().toString(36).slice(2), hatch = 'hatch-' + clip.slice(5);
  const defs = el('defs', {}, svg);
  el('rect', { x: MARGIN.left, y: 0, width: pw, height: MARGIN.top + ph + 1 }, el('clipPath', { id: clip }, defs));
  const pattern = el('pattern', { id: hatch, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
  el('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: '#b9c6c7', 'stroke-width': 2, class: 'hatch' }, pattern);
  // Periods without a connected probe: hatched, so a gap in the line is explained, not hidden.
  for (const s of shade) {
    const a = Math.max(x(s.from), MARGIN.left), b = Math.min(x(s.to), MARGIN.left + pw);
    if (b - a < 1) continue;
    el('rect', { x: a, y: MARGIN.top, width: b - a, height: ph, fill: `url(#${hatch})`, 'fill-opacity': 0.7 }, svg)
      .append(Object.assign(el('title'), { textContent: t('history.disconnected', { from: clock(s.from), to: clock(s.to) }) }));
  }
  const labels = [];
  for (const b of bands) {
    const a = Math.max(x(b.from), MARGIN.left), e = Math.min(x(b.to), MARGIN.left + pw);
    if (e - a < 0.5) continue;
    const g = el('g', { class: 'range-band' }, svg);
    el('rect', { x: a, y: y(b.max), width: e - a, height: Math.max(y(b.min) - y(b.max), 1), fill: COLORS.range, 'fill-opacity': 0.14 }, g);
    for (const v of [b.min, b.max]) el('line', { x1: a, x2: e, y1: y(v), y2: y(v), stroke: COLORS.range, 'stroke-width': 1, 'stroke-opacity': 0.6 }, g);
    g.append(Object.assign(el('title'), { textContent: t('history.rangeBand',
      { min: fmt(b.min), max: fmt(b.max), from: clock(b.from), to: clock(b.to) }) }));
  }
  const lastBand = bands.at(-1);
  if (lastBand && bandName) labels.push({ y: y((lastBand.min + lastBand.max) / 2), text: bandName, color: COLORS.range, faint: true });
  for (const s of series) {
    const parts = s.kind === 'step' && s.faintUnder?.length ? splitBy(s.data, s.faintUnder) : [s.data, []];
    const draw = (data, opacity) => {
      const d = s.kind === 'step' ? stepPath(data, x, y) : linePath(data, x, y);
      if (d) el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
        'clip-path': `url(#${clip})`, ...(s.dash ? { 'stroke-dasharray': s.dash } : {}), ...(opacity < 1 ? { 'stroke-opacity': opacity } : {}) }, svg);
      return !!d;
    };
    const drawn = draw(parts[0], 1) + draw(parts[1], 0.4);
    if (!drawn) continue;
    const last = s.kind === 'step' ? [...s.data].reverse().find(i => i.value !== null)?.value : s.data.at(-1)?.[1];
    if (Number.isFinite(last) && s.name) labels.push({ y: y(last), text: s.name, color: s.color });
  }
  // Direct labels: avoid overlap by pushing the lower label down.
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 14);
  for (const l of labels) {
    el('circle', { cx: MARGIN.left + pw + 10, cy: l.y, r: 3.5, fill: l.color, ...(l.faint ? { 'fill-opacity': 0.4 } : {}) }, svg);
    el('text', { x: MARGIN.left + pw + 18, y: l.y + 4, class: 'direct' }, svg).textContent = l.text;
  }
  const cursor = el('line', { y1: MARGIN.top, y2: MARGIN.top + ph, stroke: COLORS.axis, 'stroke-width': 1, visibility: 'hidden', class: 'axis' }, svg);
  const dots = series.map(s => el('circle', { r: 4.5, fill: s.color, stroke: '#fff', 'stroke-width': 2, visibility: 'hidden', class: 'dot' }, svg));
  const hit = el('rect', { x: MARGIN.left, y: 0, width: pw, height, fill: 'transparent', class: 'hit' }, svg);
  hit.addEventListener('pointermove', e => {
    const r = svg.getBoundingClientRect();
    setHover(x0 + ((e.clientX - r.left - MARGIN.left) / pw) * (x1 - x0));
  });
  hit.addEventListener('pointerleave', () => setHover(null));
  hoverCharts.push(t => {
    const show = t !== null && t >= x0 && t <= x1;
    cursor.setAttribute('visibility', show ? 'visible' : 'hidden');
    if (show) { cursor.setAttribute('x1', x(t)); cursor.setAttribute('x2', x(t)); }
    series.forEach((s, i) => {
      const v = show ? (s.kind === 'step' ? intervalAt(s.data, t)?.value : pointAt(s.data, t)) : undefined;
      dots[i].setAttribute('visibility', Number.isFinite(v) ? 'visible' : 'hidden');
      if (Number.isFinite(v)) { dots[i].setAttribute('cx', x(t)); dots[i].setAttribute('cy', y(v)); }
    });
  });
  return { x, pw };
}

/* Interval strip (heating demand, room mode, weather): one rect per block, 2px gaps between blocks,
   an inline text label when the block is wide enough, and a native tooltip. */
function strip(parent, { width, x0, x1, label, blocks }) {
  const svg = el('svg', { width, height: 22, role: 'img', class: 'plot', 'aria-label': label }, parent);
  const pw = width - MARGIN.left - MARGIN.right;
  const x = t => MARGIN.left + ((t - x0) / (x1 - x0)) * pw;
  el('text', { x: MARGIN.left - 8, y: 15, 'text-anchor': 'end', class: 'tick' }, svg).textContent = label;
  el('rect', { x: MARGIN.left, y: 4, width: pw, height: 14, rx: 4, fill: '#f1f5f5', class: 'track' }, svg);
  for (const blk of blocks) {
    const a = Math.max(x(blk.from), MARGIN.left), b = Math.min(x(blk.to), MARGIN.left + pw);
    if (b - a < 1) continue;
    el('rect', { x: a + 1, y: 4, width: Math.max(b - a - 2, 1), height: 14, rx: 3,
      fill: blk.fill, 'fill-opacity': blk.opacity ?? 1 }, svg)
      .append(Object.assign(el('title'), { textContent: `${clock(blk.from)}–${clock(blk.to)} · ${blk.title}` }));
    const textW = blk.text ? blk.text.length * 6.5 : 0, mid = (a + b) / 2;
    if (blk.icon && blk.text && b - a > textW + 8 + 18) {
      const start = mid - (12 + 4 + textW) / 2;
      icon(svg, blk.icon, start + 6, 11);
      el('text', { x: start + 16 + textW / 2, y: 15, 'text-anchor': 'middle', class: blk.dark ? 'inline dark' : 'inline' }, svg).textContent = blk.text;
    } else if (blk.icon && b - a >= 16) {
      icon(svg, blk.icon, mid, 11);
    } else if (blk.text && b - a > textW + 8) {
      el('text', { x: mid, y: 15, 'text-anchor': 'middle', class: blk.dark ? 'inline dark' : 'inline' }, svg).textContent = blk.text;
    }
  }
  const cursor = el('line', { y1: 2, y2: 20, stroke: COLORS.axis, visibility: 'hidden', class: 'axis' }, svg);
  hoverCharts.push(t => {
    const show = t !== null && t >= x0 && t <= x1;
    cursor.setAttribute('visibility', show ? 'visible' : 'hidden');
    if (show) { cursor.setAttribute('x1', x(t)); cursor.setAttribute('x2', x(t)); }
  });
}

function setHover(t) { for (const update of hoverCharts) update(t); }

// Probe offline periods come from two documented sources; both are merged for display.
function offline(room) {
  return [...room.connected.filter(i => i.value === false),
    ...room.stripes.filter(i => i.value === 'MEASURING_DEVICE_DISCONNECTED')].sort((a, b) => a.from - b.from);
}
const stateAt = (room, t) => {
  const stripe = intervalAt(room.stripes, t)?.value;
  return offline(room).some(i => i.from <= t && t < i.to) ? 'MEASURING_DEVICE_DISCONNECTED' : stripe;
};
/* The exact heating power (room.power: single readings, recorded by Tado° Manager when it reads the rooms) completes the
   level of tado°'s report. Within an interval, only its own readings count: the power before a change of level says
   nothing about the level after it. */
const powerIn = (room, interval) => (room.power ?? []).filter(p => interval.from <= p[0] && p[0] < interval.to);
function heatAt(room, at) {
  const heat = intervalAt(room.heat, at);
  const percent = pointAt(heat ? powerIn(room, heat) : room.power ?? [], at);
  const value = Number.isFinite(percent) ? t('history.power', { value: fmt(percent, 0) }) : null;
  if (!heat) return value ?? '—';
  return value ? t('history.levelPower', { level: heatName(heat.value), power: value }) : heatName(heat.value);
}
function heatBlockLevel(room, interval) {
  const values = powerIn(room, interval).map(p => p[1]), level = heatName(interval.value);
  if (!values.length) return level;
  const min = fmt(Math.min(...values), 0), max = fmt(Math.max(...values), 0);
  return t('history.levelPower', { level, power: min === max ? t('history.power', { value: min }) : t('history.powerRange', { min, max }) });
}
const heatBlocks = room => room.heat.filter(i => i.value > 0).map(i => ({ ...i, fill: COLORS.heat,
  opacity: HEAT_OPACITY[i.value], title: t('history.heatBlock', { level: heatBlockLevel(room, i) }) }));
const stateBlocks = room => room.stripes.filter(i => STATE[i.value]).map(i => ({ ...i, fill: STATE[i.value].color,
  title: stateName(i.value), text: t('history.stateLabel.' + i.value), dark: i.value === 'AWAY' }));
// Where the wind comes from, on eight points.
const compass = degrees => (Number.isFinite(degrees) ? t('history.compass').split(' ')[Math.round(degrees / 45) % 8] : '');
const weatherText = w => [Number.isFinite(w?.value.celsius) ? fmt(w.value.celsius) + ' °C' : null,
  w?.value.state ? `${weatherEmoji[WEATHER_KIND[w.value.state]?.[1]] ?? ''} ${weatherName(w.value.state)}`.trim() : null,
  Number.isFinite(w?.value.wind) ? t('history.wind', { speed: fmt(w.value.wind, 0), from: compass(w.value.direction) }).trim() : null,
  Number.isFinite(w?.value.gust) ? t('history.gust', { speed: fmt(w.value.gust, 0) }) : null,
  w?.forecast ? t('history.forecast') : null]
  .filter(Boolean).join(', ') || '—';
const duration = ms => `${Math.floor(ms / 3600000)} h ${pad2(Math.round((ms % 3600000) / 60000))}`;
const total = list => list.reduce((s, i) => s + i.to - i.from, 0);

// Hours in a row with the same value make one block; what is read and what is forecast stay apart.
const joined = intervals => intervals.reduce((list, i) => {
  const last = list.at(-1);
  if (last && last.value === i.value && last.to === i.from && last.forecast === i.forecast) last.to = i.to; else list.push({ ...i });
  return list;
}, []);

// Where the weather is read: the home's town and position, as tado° gives them, and the source.
function weatherLegend({ place }) {
  const position = `${place.latitude.toFixed(2)}, ${place.longitude.toFixed(2)}`;
  return node('p', t('history.weatherSource', { place: place.name ? `${place.name} (${position})` : position }), 'weather-source');
}

/* Outdoor weather is home-wide: one card above the rooms, on the same time axis. */
function weatherCard(host, weather, { width, x0, x1 }) {
  if (!weather.place || !weather.condition.length) {
    if (weather.place && !weather.error) return;
    const card = node('article', undefined, 'history-room weather');
    const head = node('div', undefined, 'history-head');
    head.append(node('h2', t('history.weather')));
    card.append(head, node('p', t(weather.place ? 'error.WEATHER_UNAVAILABLE' : 'history.weatherNoPlace'), 'hint'));
    if (weather.place) card.append(weatherLegend(weather));
    host.append(card);
    return;
  }
  const stepsOf = field => weather.condition.filter(i => Number.isFinite(i.value[field])).map(i => ({ ...i, value: i.value[field] }));
  const steps = stepsOf('celsius'), wind = stepsOf('wind'), gusts = stepsOf('gust');
  const read = list => list.filter(i => !i.forecast), ahead = list => list.filter(i => i.forecast), valuesOf = list => list.map(i => i.value);
  // Solid for what is read, dashed for the forecast.
  const lines = (name, color, list, forecast = '') => [{ name, color, kind: 'step', data: read(list) },
    ...(ahead(list).length ? [{ name: read(list).length ? forecast : name, color, kind: 'step', dash: '3 4', data: ahead(list) }] : [])];
  const block = i => (i.forecast ? { opacity: 0.7, title: `${i.title} (${t('history.forecast')})` } : {});
  const card = node('article', undefined, 'history-room weather');
  const head = node('div', undefined, 'history-head');
  const temps = valuesOf(steps), past = valuesOf(read(steps)), next = valuesOf(ahead(steps)), blown = valuesOf(read(gusts));
  head.append(node('h2', t('history.weather')), node('span', [past.length
    ? t('history.weatherStats', { min: fmt(Math.min(...past)), max: fmt(Math.max(...past)), sun: duration(read(weather.sunny).reduce((s, i) => s + i.seconds * 1000, 0)) }) : null,
  blown.length ? t('history.windStats', { gust: fmt(Math.max(...blown), 0) }) : null,
  next.length ? t('history.forecastStats', { min: fmt(Math.min(...next)), max: fmt(Math.max(...next)) }) : null].filter(Boolean).join(' · '), 'stats'));
  const readout = node('p', t('history.hover'), 'readout');
  card.append(head, readout);
  hoverCharts.push(at => {
    readout.textContent = at === null ? t('history.hover')
      : [clock(at), weatherText(intervalAt(weather.condition, at)),
        intervalAt(weather.sunny, at)?.value ? t('history.sun') : null].filter(Boolean).join(' · ');
  });
  if (steps.length) {
    const [y0, y1] = domain(temps, 4, 2);
    plot(card, { width, height: 120, x0, x1, y0, y1, yStep: y1 - y0 > 12 ? 4 : 2, unit: '°', label: t('history.outsideTemperature'),
      series: lines(t('history.outside'), OUTSIDE, steps, t('history.forecastSeries')) });
  }
  if (wind.length) {
    const top = Math.max(20, Math.ceil(Math.max(...valuesOf(wind), ...valuesOf(gusts)) / 10) * 10);
    plot(card, { width, height: 100, x0, x1, y0: 0, y1: top, yStep: top > 60 ? 40 : top > 30 ? 20 : 10, unit: '', label: t('history.windPlot'),
      series: [...lines(t('history.gustSeries'), GUST, gusts), ...lines(t('history.windSeries'), WIND, wind)] });
    strip(card, { width, x0, x1, label: t('history.windStrip'), blocks: joined(weather.condition.map(i => ({ ...i, value: compass(i.value.direction) })))
      .filter(i => i.value).map(i => ({ ...i, title: t('history.windFrom', { from: i.value }) }))
      .map(i => ({ ...i, fill: '#bfe0e8', text: i.value, dark: true, ...block(i) })) });
  }
  strip(card, { width, x0, x1, label: t('history.sunStrip'), blocks: joined(weather.sunny).filter(i => i.value)
    .map(i => ({ ...i, title: t('weather.SUN') })).map(i => ({ ...i, fill: SUN, icon: 'sun', ...block(i) })) });
  strip(card, { width, x0, x1, label: t('history.sky'), blocks: joined(weather.condition.map(i => ({ ...i, value: i.value.state }))).filter(i => i.value)
    .map(i => ({ ...i, title: weatherName(i.value) })).map(i => ({ ...i, fill: weatherFamily(i.value).fill, ...block(i),
      text: weatherName(i.value), icon: WEATHER_KIND[i.value]?.[1], dark: true })) });
  const key = node('div', undefined, 'weather-key');
  const present = new Set(weather.condition.map(i => WEATHER_KIND[i.value.state]?.[0]).filter(Boolean));
  for (const [fam, { fill }] of Object.entries(WEATHER_FAMILIES)) {
    if (!present.has(fam)) continue;
    const item = node('span');
    const sw = el('svg', { width: 22, height: 14, 'aria-hidden': 'true' });
    el('rect', { x: 0, y: 0, width: 22, height: 14, rx: 3, fill }, sw);
    icon(sw, Object.values(WEATHER_KIND).find(k => k[0] === fam)[1], 11, 7);
    item.append(sw, t('weather.family.' + fam));
    key.append(item);
  }
  if (key.childElementCount) card.append(key);
  const legend = weatherLegend(weather);
  if (weather.error) legend.append(' · ' + t('error.WEATHER_UNAVAILABLE'));
  card.append(legend);
  host.append(card);
}

function stats(room) {
  const temps = room.temperature.map(p => p[1]);
  const parts = temps.length
    ? [t('history.min', { value: fmt(Math.min(...temps)) }), t('history.max', { value: fmt(Math.max(...temps)) }),
      t('history.average', { value: fmt(temps.reduce((a, b) => a + b, 0) / temps.length) }),
      t('history.heatTotal', { duration: duration(total(room.heat.filter(i => i.value > 0))) })]
    : [t('history.noMeasure')];
  const opened = total(room.stripes.filter(i => i.value === 'OPEN_WINDOW_DETECTED'));
  if (opened) parts.push(t('history.windowTotal', { duration: duration(opened) }));
  const lost = total(offline(room));
  if (lost) parts.push(t('history.lostTotal', { duration: duration(lost) }));
  return parts.join(' · ');
}

function table(room, x0, x1) {
  const details = node('details');
  details.append(node('summary', t('history.table')));
  const grid = node('table');
  const head = node('tr');
  const ranges = room.ranges ?? [];
  const cols = ['time', 'temperature', ...(ranges.length ? ['range'] : []), 'target', 'humidity', 'heat', 'state', 'outside'];
  for (const h of cols) head.append(node('th', t('history.col.' + h)));
  grid.append(head);
  for (let at = x0; at < x1; at += 3600000) {
    const tr = node('tr'), temp = pointAt(room.temperature, at), hum = pointAt(room.humidity, at);
    const target = intervalAt(room.target, at);
    const band = intervalAt(ranges, at);
    tr.append(node('td', clock(at)), node('td', Number.isFinite(temp) ? fmt(temp) + ' °C' : '—'),
      ...(ranges.length ? [node('td', band ? `${fmt(band.min)}–${fmt(band.max)} °C` : '—')] : []),
      node('td', !target ? '—' : target.value === null ? 'OFF' : fmt(target.value) + ' °C'),
      node('td', Number.isFinite(hum) ? fmt(hum, 0) + ' %' : '—'), node('td', heatAt(room, at)),
      node('td', stateName(stateAt(room, at)) ?? '—'), node('td', weatherText(intervalAt(historyWeather?.condition ?? [], at))));
    grid.append(tr);
  }
  details.append(grid);
  return details;
}

function renderHistory() { keepScroll(drawHistory); }
function drawHistory() {
  const host = $('history-rooms');
  // Data tables opened by the user stay open across redraws.
  const opened = new Set([...host.querySelectorAll('article[data-room] details[open]')].map(d => d.closest('article').dataset.room));
  host.replaceChildren();
  hoverCharts = [];
  if (!historyData) return;
  const ok = historyData.filter(r => !r.error);
  const dayStart = new Date(historyDay + 'T00:00:00').getTime();
  const x0 = Math.min(...ok.map(r => r.from).filter(Number.isFinite), dayStart);
  const hours = ok.map(r => r.hoursInDay).find(Number.isInteger) ?? 24;
  const x1 = Math.max(...ok.map(r => r.to).filter(Number.isFinite), x0 + hours * 3600000);
  $('history-day-note').textContent = hours === 24 ? ''
    : t('history.dst', { hours });
  // Shared y-scales across rooms so the cards compare at a glance.
  const tValues = ok.flatMap(r => [...r.temperature.map(p => p[1]), ...r.target.filter(i => i.value !== null).map(i => i.value),
    ...(r.ranges ?? []).flatMap(b => [b.min, b.max])]);
  const tStep = tValues.length && Math.max(...tValues) - Math.min(...tValues) > 8 ? 2 : 1;
  const [t0, t1] = domain(tValues, 4, tStep);
  const [h0, h1] = domain(ok.flatMap(r => r.humidity.map(p => p[1])), 20, 10);
  // Wide view: two charts a row, when each still gets the usual minimum width. The weather strip spans the row.
  // A chart takes its card's inner width (cards have 20 px side padding), which also leaves room for the scroll bar
  // that may appear once the charts are in.
  const COLUMN_GAP = 18, CARD_PADDING = 40, MIN_WIDTH = 480;
  const twoCols = document.body.classList.contains('wide') && host.clientWidth >= 2 * (MIN_WIDTH + CARD_PADDING) + COLUMN_GAP;
  host.classList.toggle('two-cols', twoCols);
  const fullWidth = Math.max(host.clientWidth - CARD_PADDING - 2, MIN_WIDTH);
  const width = twoCols ? Math.floor((host.clientWidth - COLUMN_GAP) / 2) - CARD_PADDING - 2 : fullWidth;
  if (historyWeather) weatherCard(host, historyWeather, { width: fullWidth, x0, x1 });

  for (const room of historyData) {
    const card = node('article', undefined, 'history-room');
    card.dataset.room = String(room.id);
    const head = node('div', undefined, 'history-head');
    head.append(node('h2', roomName(room)));
    card.append(head);
    if (room.error) {
      card.append(node('p', t('history.unavailable')
        + (room.status === 404 ? t('history.noReport') : '.')
        + (room.status ? ' (HTTP ' + room.status + ')' : ''), 'error'));
      host.append(card); continue;
    }
    head.append(node('span', stats(room), 'stats'));
    const readout = node('p', t('history.hover'), 'readout');
    card.append(readout);
    hoverCharts.push(at => {
      if (at === null) { readout.textContent = t('history.hover'); return; }
      const temp = pointAt(room.temperature, at), hum = pointAt(room.humidity, at);
      const target = intervalAt(room.target, at), band = intervalAt(room.ranges ?? [], at);
      readout.textContent = [clock(at),
        t('history.measured', { value: Number.isFinite(temp) ? fmt(temp) + ' °C' : '—' }),
        band ? rangeText(band) : null,
        t('history.target', { value: !target ? '—' : target.value === null ? 'OFF' : fmt(target.value) + ' °C' }),
        t('history.humidity', { value: Number.isFinite(hum) ? fmt(hum, 0) + ' %' : '—' }),
        t('history.heat', { value: heatAt(room, at) }),
        stateName(stateAt(room, at))].filter(Boolean).join(' · ');
    });
    const gaps = offline(room);
    plot(card, { width, height: 200, x0, x1, y0: t0, y1: t1, yStep: tStep, unit: '°', label: t('history.temperatureOf', { name: room.name }),
      shade: gaps, bands: room.ranges ?? [], bandName: t('history.series.range'), series: [
        { name: t('history.series.target'), color: COLORS.target, kind: 'step', dash: '6 4', data: room.target, faintUnder: room.ranges ?? [] },
        { name: t('history.series.measured'), color: COLORS.temperature, kind: 'line', data: room.temperature },
      ] });
    strip(card, { width, x0, x1, label: t('history.strip.heat'), blocks: heatBlocks(room) });
    strip(card, { width, x0, x1, label: t('history.strip.state'), blocks: stateBlocks(room) });
    plot(card, { width, height: 110, x0, x1, y0: h0, y1: h1, yStep: h1 - h0 > 40 ? 20 : 10, unit: ' %',
      label: t('history.humidityOf', { name: room.name }), shade: gaps,
      series: [{ name: t('history.series.humidity'), color: COLORS.humidity, kind: 'line', data: room.humidity }] });
    const data = table(room, x0, x1);
    data.open = opened.has(String(room.id));
    card.append(data);
    host.append(card);
  }
}

async function loadHistory() {
  if (!activeHome) return;
  syncHistoryCalendar();
  const day = $('day').value;
  if (day < $('day').min || day > $('day').max) return;
  historyRollover = false;
  say(t('history.reading', { date: new Date(day + 'T12:00:00').toLocaleDateString(locale(), { dateStyle: 'full' }) }));
  historyData = await call('history', activeHome.id, activeHome.generation, day);
  if (historyDay !== day) historyWeather = null;
  historyDay = day;
  void loadWeather().then(checkHistoryProblem);
  void updateCosts();
  renderHistory();
  say(historyData.length ? '' : t('history.noRoom'));
  // Today: the curves continue at once with what the bridge has sent since.
  if (historyDay === isoDay(new Date())) void pullLive();
}

/* The weather of the day shown, beside the tado° history: neither waits for the other. Today's is asked again every
   minute; the main process reads it from Open-Meteo every half hour at most. */
async function loadWeather() {
  const data = historyData, home = activeHome, day = historyDay;
  if (!data || !home) return;
  let weather;
  try { weather = await call('weather', home.id, day); } catch { return; }
  if (!historyData || activeHome !== home || historyDay !== day || JSON.stringify(weather) === JSON.stringify(historyWeather)) return;
  const first = !historyWeather;
  historyWeather = weather;
  if (first) renderHistory(); else { liveDirty = true; scheduleLiveRedraw(); }
}

/* Today's charts follow the live values of the bridge (HomeKit), without any tado° request: each value received
   extends the curves up to now. Redrawn at most every 15 s, never under the pointer (the hover readout would
   jump), and the open data tables stay open. Older days never change. */
const LIVE_REDRAW_MS = 15000, LIVE_POINT_MS = 5 * 60000, LIVE_JOIN_MS = 20 * 60000;
let liveDirty = false, liveTimer = null, liveDrawnAt = 0, pointerInHistory = false;
// A measure: a new point when the value changes, or every 5 minutes so a flat line reaches now.
function addPoint(points, at, value) {
  if (!Number.isFinite(value)) return false;
  const v = Math.round(value * 10) / 10, last = points.at(-1);
  if (last && (last[0] >= at || (last[1] === v && at - last[0] < LIVE_POINT_MS))) return false;
  points.push([at, v]);
  return true;
}
// A step (setpoint, heating): the last interval is stretched to now, or a new one starts where it ended.
function extendStep(intervals, at, value) {
  const last = intervals.at(-1);
  if (last && last.to > at) last.to = at;
  if (last && last.value === value && at - last.to <= LIVE_JOIN_MS) {
    if (at <= last.to) return false;
    last.to = at;
    return true;
  }
  intervals.push({ from: last && at - last.to <= LIVE_JOIN_MS ? last.to : at, to: at, value });
  return true;
}
function extendBand(bands, at, { min, max }) {
  const last = bands.at(-1);
  if (last && last.min === min && last.max === max && at - last.to <= LIVE_JOIN_MS) {
    if (at <= last.to) return false;
    last.to = at;
    return true;
  }
  bands.push({ from: at, to: at, min, max });
  return true;
}
function liveHistory(patches, at = Date.now()) {
  if (!historyData || historyDay !== isoDay(new Date(at))) return;
  let changed = false;
  for (const patch of patches) {
    const room = historyData.find(r => r.id === patch.id && !r.error);
    if (!room || !patch.online) continue;
    changed = addPoint(room.temperature, at, patch.current) || changed;
    changed = addPoint(room.humidity, at, patch.humidity) || changed;
    const target = patch.power === 'OFF' ? null : Number.isFinite(patch.target) ? patch.target : undefined;
    if (target !== undefined) changed = extendStep(room.target, at, target) || changed;
    // The range in force (renderer/app.js) carries on the recorded band, which the main process writes every 5 minutes.
    const held = heldRange({ id: patch.id });
    if (held && held.phase !== 'waiting') changed = extendBand(room.ranges ??= [], at, held) || changed;
    if (typeof patch.heating === 'boolean') {
      // HomeKit only says whether the room heats: an ongoing tado° level is kept, otherwise a middle one.
      const level = room.heat.at(-1)?.value;
      changed = extendStep(room.heat, at, patch.heating ? (level > 0 ? level : 2) : 0) || changed;
    }
  }
  if (changed) { liveDirty = true; scheduleLiveRedraw(); }
}
function scheduleLiveRedraw() {
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    if (!liveDirty || $('history').hidden || pointerInHistory) return;
    liveDirty = false; liveDrawnAt = Date.now();
    renderHistory();
  }, Math.max(0, liveDrawnAt + LIVE_REDRAW_MS - Date.now()));
}
$('history-rooms').addEventListener('pointerenter', () => { pointerInHistory = true; });
$('history-rooms').addEventListener('pointerleave', () => { pointerInHistory = false; if (liveDirty) scheduleLiveRedraw(); });
function syncHistoryCalendar() {
  const input = $('day'), now = new Date(), today = isoDay(now);
  if (input.max === today) return;
  const previousToday = input.max;
  now.setDate(now.getDate() - 366);
  input.min = isoDay(now);
  input.max = today;
  // Follow the current day across midnight when it was selected.
  if (input.value === previousToday) {
    input.value = today;
    historyRollover = !!previousToday;
  }
}

/* The thresholds come from Tado° Manager's own record, written by the pilot after the day was loaded (a range set
   since, or one the page could not see): today's chart reads them again, which costs no tado° request. So does the
   heating power, recorded at each cloud reading. One that cannot be read leaves the other. */
async function refreshRecords() {
  if (!activeHome || !historyData || historyDay !== isoDay(new Date())) return;
  const data = historyData, day = historyDay;
  const read = method => call(method, activeHome.id, day).catch(() => null);
  const [ranges, power] = await Promise.all([read('historyRanges'), read('historyPower')]);
  if (historyData !== data) return;
  let changed = false;
  for (const room of historyData) {
    if (room.error) continue;
    if (power && JSON.stringify(power[room.id] ?? []) !== JSON.stringify(room.power ?? [])) {
      room.power = power[room.id] ?? []; changed = true;
    }
    if (!ranges) continue;
    const recorded = ranges[room.id] ?? [], shown = room.ranges ?? [];
    // What the live feed added beyond the record stays; the record replaces the rest.
    const lastTo = recorded.at(-1)?.to ?? 0;
    const next = [...recorded];
    for (const band of shown) {
      if (band.to <= lastTo) continue;
      const last = next.at(-1), from = Math.max(band.from, lastTo);
      if (last && last.to === from && last.min === band.min && last.max === band.max) next[next.length - 1] = { ...last, to: band.to };
      else next.push({ ...band, from });
    }
    if (JSON.stringify(next) !== JSON.stringify(shown)) { room.ranges = next; changed = true; }
  }
  if (changed) { liveDirty = true; scheduleLiveRedraw(); }
}

/* Tado° Manager's own record could not be written, or the day shown not read: said above the views, until it works
   again. Without it, a hole in the curves or missing thresholds would have no explanation. */
let historyProblem = null;
async function checkHistoryProblem() {
  if (!activeHome) return;
  const day = historyDay ?? isoDay(new Date());
  let problem;
  try { problem = await call('historyProblem', day); } catch { return; }
  historyProblem = activeHome ? { ...problem, day } : null;
  showHistoryProblem();
}
function showHistoryProblem() {
  const cause = code => (code === 'ENOSPC' || code === 'EDQUOT' ? t('history.problem.full')
    : ['EACCES', 'EPERM', 'EROFS'].includes(code) ? t('history.problem.denied') : t('history.problem.other', { code }));
  const { write, read, day } = historyProblem ?? {};
  const text = [write && t('history.problem.write', { cause: cause(write) }),
    read && t('history.problem.read', { date: new Date(day + 'T12:00:00').toLocaleDateString(locale()), cause: cause(read) })].filter(Boolean).join(' ');
  // Written only when it changes: a screen reader would otherwise repeat it every minute.
  if ($('history-problem').textContent !== text) $('history-problem').textContent = text;
  $('history-problem').hidden = !text;
}

function refreshHistoryDay() {
  syncHistoryCalendar();
  void checkHistoryProblem();
  if ($('history').hidden || !activeHome) return;
  if (historyRollover && $('day').value === $('day').max) void run(loadHistory);
  // Without any change from the bridge, the curves still reach "now" every minute.
  else if (historyData && historyDay === $('day').max) { void pullLive(); void refreshRecords(); void loadWeather(); }
}

function shiftDay(delta) {
  syncHistoryCalendar();
  const d = new Date($('day').value + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  const value = isoDay(d);
  if (value > $('day').max || value < $('day').min) return;
  $('day').value = value;
  run(loadHistory);
}

// view: 'rooms', 'history' or 'devices' (true / false: history / rooms).
function showView(view) {
  const name = view === true ? 'history' : view === false ? 'rooms' : view;
  const history = name === 'history';
  for (const id of ['rooms', 'history', 'devices']) {
    $(id).hidden = id !== name;
    $('tab-' + id).setAttribute('aria-selected', String(id === name));
  }
  if (name === 'devices') renderDevices();
  if (history) syncHistoryCalendar();
  updateHistoryCost();
  if (history && (!historyData || (historyRollover && $('day').value === $('day').max))) run(loadHistory);
  else if (history && liveDirty) scheduleLiveRedraw();
}

function updateHistoryCost() { void updateCosts(); }

function resetHistory() {
  historyData = null; historyDay = null; historyWeather = null; historyProblem = null;
  showHistoryProblem();
  $('history-rooms').replaceChildren();
}

syncHistoryCalendar();
setInterval(refreshHistoryDay, 60000);
window.addEventListener('focus', refreshHistoryDay);
$('tab-rooms').addEventListener('click', () => showView(false));
$('tab-history').addEventListener('click', () => showView(true));
$('tab-devices').addEventListener('click', () => showView('devices'));
$('history-load').addEventListener('click', () => {
  syncHistoryCalendar();
  if ($('day').reportValidity()) run(loadHistory);
});
$('day-prev').addEventListener('click', () => shiftDay(-1));
$('day-next').addEventListener('click', () => shiftDay(1));
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (!$('history').hidden) renderHistory(); }, 150);
});
