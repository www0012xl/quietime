/**
 * Unit checks for the offline .ics meeting reader. Run: node tests/ics.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseIcs, parseDuration } = require('../electron/ics.js');

const now = new Date(2026, 11, 23, 14, 0, 0).getTime();
const ics = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:meeting-1@example.com',
  'DTSTART;TZID=Asia/Shanghai:20261223T150000',
  'DTEND;TZID=Asia/Shanghai:20261223T160000',
  'SUMMARY:周会\\, 产品评审',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:meeting-2@example.com',
  'DTSTART:20261224T020000Z',
  'DURATION:PT1H30M',
  'SUMMARY:跨时区',
  ' 同步会议',
  'LOCATION:线上',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:old@example.com',
  'DTSTART:20261220T090000',
  'DTEND:20261220T100000',
  'SUMMARY:已经过去',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:far@example.com',
  'DTSTART:20270120T090000',
  'DTEND:20270120T100000',
  'SUMMARY:太远',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const { events, total } = parseIcs(ics, { now, horizonDays: 14 });
assert.equal(total, 4, 'all four VEVENTs were seen');
assert.equal(events.length, 2, 'past and far-future events are filtered out');
assert.equal(events[0].title, '周会, 产品评审');
assert.equal(events[0].startAt, new Date(2026, 11, 23, 15, 0, 0).getTime());
assert.equal(events[0].endAt, new Date(2026, 11, 23, 16, 0, 0).getTime());
assert.equal(events[1].title, '跨时区同步会议', 'folded SUMMARY line is unfolded');
assert.equal(events[1].startAt, Date.UTC(2026, 11, 24, 2, 0, 0));
assert.equal(events[1].endAt, Date.UTC(2026, 11, 24, 3, 30, 0));
assert.equal(events[1].location, '线上');
assert.equal(parseDuration('PT1H30M'), 90 * 60000);
assert.equal(parseDuration('P1D'), 86400000);

console.log('PASS ics unit checks (timezones, duration, folding, filtering)');
