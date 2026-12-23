/**
 * Pure unit checks for statutory workdays (2026 & 2027 State Council
 * arrangements) and the scheduler's next/previous occurrence rules.
 * Run: node tests/scheduler.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scheduler = require('../electron/scheduler.js');
const holidays = require('../electron/holidays.js');

const dt = (y, m, d, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi, 0, 0);
const at = (date) => date.getTime();

/* ---------------- holiday table (official notices) ---------------- */
assert.deepEqual(holidays.HOLIDAY_YEARS, [2026, 2027]);

// 2026
const h26 = [
  // [date, expected workday?, label fragment]
  [dt(2026, 1, 1), false, '元旦'], // Thu holiday
  [dt(2026, 1, 3), false, '元旦'], // Sat holiday
  [dt(2026, 1, 4), true, '元旦调休'], // Sun makeup workday
  [dt(2026, 2, 14), true, '春节调休'], // Sat makeup
  [dt(2026, 2, 15), false, '春节'], // Sun first day of 9-day break
  [dt(2026, 2, 23), false, '春节'], // Mon last day
  [dt(2026, 2, 24), true, null], // Tue back to work
  [dt(2026, 2, 28), true, '春节调休'], // Sat makeup
  [dt(2026, 4, 4), false, '清明'],
  [dt(2026, 4, 6), false, '清明'],
  [dt(2026, 4, 7), true, null],
  [dt(2026, 5, 1), false, '劳动节'],
  [dt(2026, 5, 5), false, '劳动节'],
  [dt(2026, 5, 9), true, '劳动节调休'],
  [dt(2026, 6, 19), false, '端午'],
  [dt(2026, 6, 21), false, '端午'],
  [dt(2026, 9, 20), true, '国庆节调休'],
  [dt(2026, 9, 25), false, '中秋'],
  [dt(2026, 9, 27), false, '中秋'],
  [dt(2026, 10, 1), false, '国庆'],
  [dt(2026, 10, 7), false, '国庆'],
  [dt(2026, 10, 8), true, null],
  [dt(2026, 10, 10), true, '国庆节调休'],
  [dt(2026, 10, 11), false, null], // ordinary Sunday
];
for (const [date, expected, labelPart] of h26) {
  assert.equal(holidays.isStatutoryWorkday(date), expected, `2026 ${scheduler.formatDateKey(date)} workday`);
  const info = holidays.statutoryDayInfo(date);
  if (labelPart) {
    assert.ok(info && info.name.includes(labelPart), `2026 ${scheduler.formatDateKey(date)} label should include ${labelPart}: ${JSON.stringify(info)}`);
  } else if (date.getDay() === 0 || date.getDay() === 6) {
    assert.equal(info, null);
  }
}

// 2027
const h27 = [
  [dt(2027, 1, 1), false, '元旦'],
  [dt(2027, 1, 3), false, '元旦'],
  [dt(2027, 1, 31), true, '春节调休'], // Sun makeup
  [dt(2027, 2, 5), false, '春节'], // Fri first day
  [dt(2027, 2, 13), false, '春节'], // Sat last day
  [dt(2027, 2, 14), true, '春节调休'], // Sun makeup
  [dt(2027, 2, 15), true, null],
  [dt(2027, 4, 3), false, '清明'],
  [dt(2027, 4, 5), false, '清明'],
  [dt(2027, 5, 1), false, '劳动节'],
  [dt(2027, 5, 5), false, '劳动节'],
  [dt(2027, 5, 8), true, '劳动节调休'],
  [dt(2027, 6, 9), false, '端午'], // Wed single day
  [dt(2027, 6, 10), true, null],
  [dt(2027, 9, 15), false, '中秋'], // Wed single day
  [dt(2027, 9, 16), true, null],
  [dt(2027, 9, 26), true, '国庆节调休'], // Sun makeup
  [dt(2027, 10, 1), false, '国庆'],
  [dt(2027, 10, 7), false, '国庆'],
  [dt(2027, 10, 9), true, '国庆节调休'], // Sat makeup
];
for (const [date, expected, labelPart] of h27) {
  assert.equal(holidays.isStatutoryWorkday(date), expected, `2027 ${scheduler.formatDateKey(date)} workday`);
  const info = holidays.statutoryDayInfo(date);
  if (labelPart) {
    assert.ok(info && info.name.includes(labelPart), `2027 ${scheduler.formatDateKey(date)} label should include ${labelPart}: ${JSON.stringify(info)}`);
  }
}

// Years without embedded data fall back to Monday–Friday.
assert.equal(holidays.isStatutoryWorkday(dt(2028, 1, 3)), true); // Monday
assert.equal(holidays.isStatutoryWorkday(dt(2028, 1, 1)), false); // Saturday
assert.equal(holidays.isStatutoryWorkday(dt(2028, 1, 2)), false); // Sunday
assert.equal(holidays.statutoryDayInfo(dt(2028, 1, 3)), null);

/* ---------------- next occurrence ---------------- */
const weekdaySchedule = { hour: 9, minute: 0, repeat: { type: 'weekdays' } };
const next = (base) => scheduler.computeNextRun(weekdaySchedule, base);

assert.equal(next(dt(2026, 9, 30, 8)), at(dt(2026, 9, 30, 9)), 'normal workday same morning');
assert.equal(next(dt(2026, 9, 30, 10)), at(dt(2026, 10, 8, 9)), 'skips Oct 1–7 National Day break');
assert.equal(next(dt(2026, 10, 9, 10)), at(dt(2026, 10, 10, 9)), 'fires on Saturday makeup workday');
assert.equal(next(dt(2026, 10, 10, 10)), at(dt(2026, 10, 12, 9)), 'after makeup Saturday comes Monday');
assert.equal(next(dt(2026, 2, 13, 10)), at(dt(2026, 2, 14, 9)), 'before Spring Festival, Saturday Feb 14 works');
assert.equal(next(dt(2026, 2, 14, 10)), at(dt(2026, 2, 24, 9)), 'crosses 9-day Spring Festival to Feb 24');
assert.equal(next(dt(2027, 1, 30, 10)), at(dt(2027, 1, 31, 9)), 'fires on Sunday Jan 31 makeup day');
assert.equal(next(dt(2027, 2, 4, 10)), at(dt(2027, 2, 14, 9)), 'crosses 2027 Spring Festival to Feb 14 makeup Sunday');
assert.equal(next(dt(2027, 2, 14, 10)), at(dt(2027, 2, 15, 9)), 'Monday after makeup Sunday');
assert.equal(next(dt(2027, 6, 8, 10)), at(dt(2027, 6, 10, 9)), 'skips Wednesday Dragon Boat single day');
assert.equal(next(dt(2027, 9, 14, 10)), at(dt(2027, 9, 16, 9)), 'skips Wednesday Mid-Autumn single day');
assert.equal(next(dt(2027, 9, 25, 10)), at(dt(2027, 9, 26, 9)), 'Sunday Sep 26 makeup works');
assert.equal(next(dt(2027, 9, 30, 10)), at(dt(2027, 10, 8, 9)), 'skips 2027 National Day, then Friday Oct 8');
assert.equal(next(dt(2027, 10, 8, 10)), at(dt(2027, 10, 9, 9)), 'Saturday Oct 9 makeup works');

/* ---------------- previous occurrence ---------------- */
const prev = (base) => scheduler.findPreviousOccurrence(weekdaySchedule, base);

assert.equal(prev(dt(2026, 2, 24, 8)), at(dt(2026, 2, 14, 9)), 'looks back across 9-day Spring Festival to makeup Saturday');
assert.equal(prev(dt(2026, 10, 1, 12)), at(dt(2026, 9, 30, 9)), 'holiday itself has previous workday Sep 30');
assert.equal(prev(dt(2026, 10, 8, 8)), at(dt(2026, 9, 30, 9)), 'before Oct 8 start, previous is Sep 30');
assert.equal(prev(dt(2026, 10, 10, 10)), at(dt(2026, 10, 10, 9)), 'makeup Saturday counts as previous workday');
assert.equal(prev(dt(2026, 10, 11, 12)), at(dt(2026, 10, 10, 9)), 'Sunday after makeup looks back to Saturday');
assert.equal(prev(dt(2027, 2, 15, 8)), at(dt(2027, 2, 14, 9)), 'before 9:00 on Feb 15, previous is makeup Sunday');
assert.equal(prev(dt(2027, 2, 4, 10)), at(dt(2027, 2, 4, 9)), 'normal Thursday morning');
assert.equal(prev(dt(2027, 2, 5, 12)), at(dt(2027, 2, 4, 9)), 'during Spring Festival looks back to Feb 4');

/* ---------------- other repeat modes stay plain weekdays ---------------- */
const daily = { hour: 9, minute: 0, repeat: { type: 'daily' } };
assert.equal(scheduler.computeNextRun(daily, dt(2026, 10, 1, 10)), at(dt(2026, 10, 2, 9)), 'daily still fires on holidays');

const weekends = { hour: 9, minute: 0, repeat: { type: 'weekends' } };
assert.equal(scheduler.computeNextRun(weekends, dt(2026, 9, 30, 10)), at(dt(2026, 10, 3, 9)), 'weekends still plain Sat/Sun');
assert.equal(scheduler.computeNextRun(weekends, dt(2026, 10, 10, 10)), at(dt(2026, 10, 11, 9)), 'weekends ignores makeup Saturday as a special workday');

const customMonFri = { hour: 9, minute: 0, repeat: { type: 'custom', days: [1, 2, 3, 4, 5] } };
assert.equal(
  scheduler.computeNextRun(customMonFri, dt(2026, 9, 30, 10)),
  at(dt(2026, 10, 1, 9)),
  'custom weekdays remain raw weekday selection (no holiday rule)'
);
assert.equal(
  scheduler.findPreviousOccurrence(customMonFri, dt(2026, 10, 1, 10)),
  at(dt(2026, 10, 1, 9)),
  'custom weekday scheduling still fires on Thursday holiday'
);

/* ---------------- labels + validation ---------------- */
assert.equal(scheduler.repeatLabel({ repeat: { type: 'weekdays' } }), '法定工作日');
assert.equal(scheduler.shortRepeatLabel({ repeat: { type: 'weekdays' } }), '法定工作日');

const normalized = scheduler.normalizeScheduleInput({
  name: '法定工作日测试',
  action: 'mute',
  hour: 9,
  minute: 0,
  restore: false,
  durationMin: 30,
  repeat: { type: 'weekdays' },
});
assert.equal(normalized.ok, true);
assert.deepEqual(normalized.value.repeat, { type: 'weekdays' });

console.log('PASS scheduler unit checks (statutory workdays 2026 & 2027, next/previous, other repeat modes)');
