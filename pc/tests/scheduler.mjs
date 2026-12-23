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

/* ---------------- v1.1 repeat rules ---------------- */
const atTime = (s, base) => scheduler.computeNextRun(s, base);
const prevOf = (s, base) => scheduler.findPreviousOccurrence(s, base);

// biweekly: on the anchor week and every other week
const biweekly = { hour: 9, minute: 0, repeat: { type: 'biweekly', days: [1, 3], anchor: '2026-12-21' } };
assert.equal(atTime(biweekly, dt(2026, 12, 22, 10)), at(dt(2026, 12, 23, 9)), 'biweekly next Wednesday in on-week');
assert.equal(atTime(biweekly, dt(2026, 12, 23, 10)), at(dt(2027, 1, 4, 9)), 'biweekly skips the off-week to next on-week Monday');
assert.equal(atTime(biweekly, dt(2027, 1, 4, 10)), at(dt(2027, 1, 6, 9)), 'biweekly Wednesday of next on-week');
assert.equal(prevOf(biweekly, dt(2026, 12, 29, 10)), at(dt(2026, 12, 23, 9)), 'biweekly looks back across off-week');

// bigsmall: Mon–Fri weekly, Saturday only in 大周
const bigsmall = { hour: 9, minute: 0, repeat: { type: 'bigsmall', anchor: '2026-12-21' } };
assert.equal(atTime(bigsmall, dt(2026, 12, 25, 10)), at(dt(2026, 12, 26, 9)), 'bigsmall works Saturday in 大周');
assert.equal(atTime(bigsmall, dt(2026, 12, 26, 10)), at(dt(2026, 12, 28, 9)), 'after 大周 Saturday comes Monday');
assert.equal(atTime(bigsmall, dt(2026, 12, 31, 10)), at(dt(2027, 1, 1, 9)), 'bigsmall weekday follows plain weekday (no statutory skip)');
assert.equal(atTime(bigsmall, dt(2027, 1, 1, 10)), at(dt(2027, 1, 4, 9)), 'small-week Saturday off, then Monday Jan 4');
assert.equal(scheduler.isAllowedRepeatDate({ type: 'bigsmall', anchor: '2026-12-28' }, dt(2026, 12, 26)), false, 'shifted anchor flips 大周/小周');
assert.equal(scheduler.isAllowedRepeatDate({ type: 'bigsmall', anchor: '2026-12-28' }, dt(2027, 1, 2)), true, 'shifted anchor makes Jan 2 a 大周 Saturday');

// custom workday exceptions: company holiday / makeup day
scheduler.setWorkdayOverrides({ off: ['2026-12-26', '2026-10-08'], work: ['2027-01-02', '2026-10-01'] });
assert.equal(atTime(bigsmall, dt(2026, 12, 25, 10)), at(dt(2026, 12, 28, 9)), 'company holiday turns 大周 Saturday off');
assert.equal(atTime(bigsmall, dt(2027, 1, 1, 10)), at(dt(2027, 1, 2, 9)), 'company makeup Saturday works even in 小周');
assert.equal(scheduler.isAllowedRepeatDate({ type: 'weekdays' }, dt(2026, 10, 8)), false, 'company holiday skips statutory workday');
assert.equal(scheduler.isAllowedRepeatDate({ type: 'weekdays' }, dt(2026, 10, 1)), true, 'company makeup day works on statutory holiday');
scheduler.setWorkdayOverrides(null);
assert.equal(scheduler.isAllowedRepeatDate({ type: 'weekdays' }, dt(2026, 10, 8)), true, 'reset overrides restores statutory calendar');

// cycle: work N days then rest M days from anchor
const cycle = { hour: 9, minute: 0, repeat: { type: 'cycle', workDays: 2, restDays: 3, anchor: '2026-12-21' } };
assert.equal(atTime(cycle, dt(2026, 12, 22, 10)), at(dt(2026, 12, 26, 9)), 'cycle skips 3 rest days to next work block');
assert.equal(atTime(cycle, dt(2026, 12, 23, 8)), at(dt(2026, 12, 26, 9)), 'cycle rest day rolls forward');
assert.equal(atTime(cycle, dt(2026, 12, 26, 10)), at(dt(2026, 12, 27, 9)), 'cycle second work day');
assert.equal(atTime(cycle, dt(2026, 12, 27, 10)), at(dt(2026, 12, 31, 9)), 'cycle wraps to next work block');
assert.equal(prevOf(cycle, dt(2026, 12, 25, 10)), at(dt(2026, 12, 22, 9)), 'cycle previous looks back across rest days');

// monthlyNth: second Monday / last Friday
const secondMon = { hour: 9, minute: 0, repeat: { type: 'monthlyNth', nth: 2, weekday: 1 } };
assert.equal(atTime(secondMon, dt(2027, 1, 1, 10)), at(dt(2027, 1, 11, 9)), 'second Monday of Jan 2027');
assert.equal(atTime(secondMon, dt(2027, 1, 11, 10)), at(dt(2027, 2, 8, 9)), 'second Monday of Feb 2027');
const lastFri = { hour: 9, minute: 0, repeat: { type: 'monthlyNth', nth: -1, weekday: 5 } };
assert.equal(scheduler.isAllowedRepeatDate(lastFri.repeat, dt(2027, 1, 29)), true, 'last Friday Jan 29 2027');
assert.equal(scheduler.isAllowedRepeatDate(lastFri.repeat, dt(2027, 1, 22)), false, 'earlier Friday is not the last');
assert.equal(atTime(lastFri, dt(2027, 1, 29, 10)), at(dt(2027, 2, 26, 9)), 'last Friday of Feb 2027');

// monthlyWorkday: first / last workday of each month
const firstWd = { hour: 9, minute: 0, repeat: { type: 'monthlyWorkday', which: 'first' } };
const lastWd = { hour: 9, minute: 0, repeat: { type: 'monthlyWorkday', which: 'last' } };
assert.equal(scheduler.isAllowedRepeatDate(firstWd.repeat, dt(2026, 10, 8)), true, 'first workday after National Day is Oct 8');
assert.equal(scheduler.isAllowedRepeatDate(firstWd.repeat, dt(2026, 10, 1)), false, 'Oct 1 holiday is not a workday');
assert.equal(scheduler.isAllowedRepeatDate(lastWd.repeat, dt(2026, 10, 30)), true, 'last workday of Oct 2026 is Oct 30');
assert.equal(scheduler.isAllowedRepeatDate(lastWd.repeat, dt(2026, 10, 31)), false, 'Oct 31 Saturday is not a workday');
assert.equal(atTime(firstWd, dt(2027, 1, 1, 10)), at(dt(2027, 1, 4, 9)), 'first workday of Jan 2027 after Jan 1–3 holiday');
assert.equal(atTime(lastWd, dt(2027, 1, 29, 10)), at(dt(2027, 1, 31, 9)), 'last workday of Jan 2027 is the Sunday Jan 31 makeup day');
assert.equal(atTime(lastWd, dt(2027, 1, 31, 10)), at(dt(2027, 2, 26, 9)), 'after Jan 31 makeup comes last workday of Feb 2027 after Spring Festival');
scheduler.setWorkdayOverrides({ off: ['2026-10-08'], work: ['2026-10-01'] });
assert.equal(scheduler.isAllowedRepeatDate(firstWd.repeat, dt(2026, 10, 1)), true, 'company override can make Oct 1 first workday');
assert.equal(scheduler.isAllowedRepeatDate(firstWd.repeat, dt(2026, 10, 8)), false, 'company holiday removes Oct 8 from first workday');
scheduler.setWorkdayOverrides(null);

// skipDates & pausedUntil
const dailyAt9 = { hour: 9, minute: 0, repeat: { type: 'daily' } };
const skipped = { ...dailyAt9, skipDates: ['2026-12-23'] };
assert.equal(atTime(skipped, dt(2026, 12, 23, 8)), at(dt(2026, 12, 24, 9)), 'skipped date is not the next run');
assert.equal(prevOf(skipped, dt(2026, 12, 23, 10)), at(dt(2026, 12, 22, 9)), 'previous occurrence ignores skipped date');
const paused = { ...dailyAt9, pausedUntil: at(dt(2026, 12, 26, 0)) };
assert.equal(atTime(paused, dt(2026, 12, 23, 8)), at(dt(2026, 12, 26, 9)), 'pause blocks occurrences before pausedUntil');
assert.equal(prevOf(paused, dt(2026, 12, 23, 10)), null, 'nothing handled while paused');
assert.equal(prevOf(paused, dt(2026, 12, 26, 10)), at(dt(2026, 12, 26, 9)), 'after pause the normal occurrence applies');
const longPause = { ...dailyAt9, pausedUntil: at(dt(2027, 2, 20, 0)) };
assert.equal(atTime(longPause, dt(2026, 12, 23, 8)), at(dt(2027, 2, 20, 9)), '60-day pause jumps beyond the normal search horizon');
const oncePaused = { hour: 9, minute: 0, repeat: { type: 'once', date: '2026-12-23' }, pausedUntil: at(dt(2026, 12, 24, 0)) };
assert.equal(atTime(oncePaused, dt(2026, 12, 23, 8)), null, 'pausing past a one-time date leaves no future run');

// labels for new repeat types
assert.equal(scheduler.shortRepeatLabel({ repeat: biweekly.repeat }), '隔周一、三');
assert.equal(scheduler.shortRepeatLabel({ repeat: { type: 'bigsmall' } }), '大小周');
assert.equal(scheduler.shortRepeatLabel({ repeat: { type: 'cycle', workDays: 2, restDays: 3 } }), '上2休3');
assert.equal(scheduler.shortRepeatLabel({ repeat: { type: 'monthlyNth', nth: 2, weekday: 1 } }), '每月第2个周一');
assert.equal(scheduler.shortRepeatLabel({ repeat: { type: 'monthlyNth', nth: -1, weekday: 5 } }), '每月末周五');
assert.equal(scheduler.shortRepeatLabel({ repeat: { type: 'monthlyWorkday', which: 'last' } }), '每月末工作日');

// normalize new repeat inputs + awake action
const normBi = scheduler.normalizeScheduleInput({ name: '隔周', action: 'mute', hour: 9, minute: 0, restore: true, durationMin: 30, repeat: { type: 'biweekly', days: [1, 3], anchor: '2026-12-21' } });
assert.equal(normBi.ok, true);
assert.deepEqual(normBi.value.repeat, { type: 'biweekly', days: [1, 3], anchor: '2026-12-21' });
const normCycleBad = scheduler.normalizeScheduleInput({ name: '轮班', action: 'mute', hour: 9, minute: 0, repeat: { type: 'cycle', workDays: 0, restDays: 3 } });
assert.equal(normCycleBad.ok, false, 'cycle rejects 0 work days');
const normAwake = scheduler.normalizeScheduleInput({ name: '夜间下载', action: 'awake', hour: 23, minute: 0, durationMin: 180, afterAction: 'sleep', repeat: { type: 'daily' } });
assert.equal(normAwake.ok, true, JSON.stringify(normAwake));
assert.equal(normAwake.value.afterAction, 'sleep');
assert.equal(normAwake.value.durationMin, 180);
assert.equal(normAwake.value.restore, false);
const normAwakeBad = scheduler.normalizeScheduleInput({ name: 'x', action: 'awake', hour: 23, minute: 0, durationMin: 180, afterAction: 'shutdown', repeat: { type: 'daily' } });
assert.equal(normAwakeBad.ok, false, 'rejects unsupported follow-up action');
assert.equal(scheduler.ACTIONS.awake.timed, true);

console.log('PASS scheduler unit checks (statutory workdays 2026 & 2027, next/previous, other repeat modes, v1.1 repeats, skip/pause, awake)');
