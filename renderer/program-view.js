/* The week as it really runs for a room with a Tado° Manager schedule: its slots first, the tado° programme in the gaps.
   Pure functions, shared with app.js (the page's scripts share one global scope). Minutes count from midnight. */
const WEEK = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const DAY_MINUTES = 1440;
const dayMinutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
function todayType(timetable, day) {
  if (timetable === 0) return 'MONDAY_TO_SUNDAY';
  if (timetable === 2) return day;
  return day === 'SATURDAY' || day === 'SUNDAY' ? day : 'MONDAY_TO_FRIDAY';
}
// The slots that cover a day (0: Sunday). One that runs past midnight ends on the following day.
function programDay(slots, day) {
  const parts = [];
  for (const { days, start, end, celsius, delta } of slots) {
    const from = dayMinutes(start), to = dayMinutes(end), overnight = to <= from;
    if (days.includes(day)) parts.push({ from, to: overnight ? DAY_MINUTES : to, celsius, delta });
    if (overnight && to > 0 && days.includes((day + 6) % 7)) parts.push({ from: 0, to, celsius, delta });
  }
  return parts.sort((a, b) => a.from - b.from);
}
function cloudDay(schedule, day) {
  if (!schedule) return [];
  const type = todayType(schedule.timetable, WEEK[day]);
  return schedule.blocks.filter(b => b.dayType === type)
    .map(b => ({ from: dayMinutes(b.start), to: b.end === '00:00' ? DAY_MINUTES : dayMinutes(b.end), celsius: b.power === 'OFF' ? null : b.celsius }))
    .sort((a, b) => a.from - b.from);
}
// What applies through the day: the slots, and what they leave of the tado° blocks.
function appliedDay(program, cloud) {
  const parts = program.map(p => ({ ...p, source: 'program' }));
  for (const block of cloud) {
    let from = block.from;
    for (const slot of program) {
      if (slot.to <= from || slot.from >= block.to) continue;
      if (slot.from > from) parts.push({ ...block, from, to: slot.from, source: 'cloud' });
      from = slot.to;
    }
    if (from < block.to) parts.push({ ...block, from, source: 'cloud' });
  }
  return parts.sort((a, b) => a.from - b.from);
}
// Monday first; the days that run exactly alike are shown once.
function programWeek(slots, schedule) {
  const groups = new Map();
  for (const day of [1, 2, 3, 4, 5, 6, 0]) {
    const program = programDay(slots, day), cloud = cloudDay(schedule, day);
    const key = JSON.stringify([program, cloud]);
    if (groups.has(key)) groups.get(key).days.push(day);
    else groups.set(key, { days: [day], program, cloud, applied: appliedDay(program, cloud) });
  }
  return [...groups.values()];
}
/* What keeps the slots being edited from being saved: the rows concerned and why, or null. Minutes of the week, so that
   overnight slots count on the next day too. */
const SLOT_MINUTES = 5;
function programProblem(slots) {
  const covered = [];
  for (const [row, { days, start, end }] of slots.entries()) {
    if (!days.length) return { rows: [row], reason: 'days' };
    if (start === end && start !== '00:00') return { rows: [row], reason: 'sameTime' };
    const from = dayMinutes(start), to = dayMinutes(end), length = to - from + (to <= from ? DAY_MINUTES : 0);
    if (length < SLOT_MINUTES) return { rows: [row], reason: 'short' };
    for (const day of days) for (const { from: a, to: b } of [programDay([{ days: [day], start, end }], day), programDay([{ days: [day], start, end }], (day + 1) % 7)]
      .flatMap((parts, next) => parts.map(p => ({ from: p.from + ((day + next) % 7) * DAY_MINUTES, to: p.to + ((day + next) % 7) * DAY_MINUTES })))) {
      const other = covered.find(c => a < c.to && c.from < b);
      if (other) return { rows: [other.row, row], reason: 'overlap' };
      covered.push({ row, from: a, to: b });
    }
  }
  return null;
}
