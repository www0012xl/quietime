'use strict';

/**
 * Statutory workday overrides for 静刻 (Quietime) — mainland China.
 *
 * Embedded offline copies of the State Council holiday arrangements so the
 * "法定工作日" repeat can skip public holidays and still run on makeup workdays
 * (weekend days that are officially working days). No network access is used.
 *
 * Sources:
 * - 2026: 国务院办公厅关于2026年部分节假日安排的通知（2025-11-04）
 *   https://politics.people.com.cn/n1/2025/1104/c1001-40596715.html
 * - 2027: 国务院办公厅关于2027年部分节假日安排的通知（2026-11-05）
 *   https://www.gov.cn/zhengce/jiedu/tujie/202611/content_7085136.htm
 *   https://politics.people.com.cn/n1/2026/1106/c1001-40828559.html
 *
 * Dates outside these years fall back to Monday–Friday. When the State Council
 * publishes the next year's arrangement, add its ranges below and bump the
 * app version; the calculation logic does not need to change.
 */

const HOLIDAY_YEARS = [2026, 2027];

/** [name, startDate, endDate] — all dates in the inclusive range are days off. */
const HOLIDAY_RANGES = [
  // 2026
  ['2026 元旦', '2026-01-01', '2026-01-03'],
  ['2026 春节', '2026-02-15', '2026-02-23'],
  ['2026 清明节', '2026-04-04', '2026-04-06'],
  ['2026 劳动节', '2026-05-01', '2026-05-05'],
  ['2026 端午节', '2026-06-19', '2026-06-21'],
  ['2026 中秋节', '2026-09-25', '2026-09-27'],
  ['2026 国庆节', '2026-10-01', '2026-10-07'],
  // 2027
  ['2027 元旦', '2027-01-01', '2027-01-03'],
  ['2027 春节', '2027-02-05', '2027-02-13'],
  ['2027 清明节', '2027-04-03', '2027-04-05'],
  ['2027 劳动节', '2027-05-01', '2027-05-05'],
  ['2027 端午节', '2027-06-09', '2027-06-09'],
  ['2027 中秋节', '2027-09-15', '2027-09-15'],
  ['2027 国庆节', '2027-10-01', '2027-10-07'],
];

/** [date, label] — weekend dates that are officially working days (调休上班). */
const MAKEUP_WORKDAYS = [
  // 2026
  ['2026-01-04', '2026 元旦调休上班'],
  ['2026-02-14', '2026 春节调休上班'],
  ['2026-02-28', '2026 春节调休上班'],
  ['2026-05-09', '2026 劳动节调休上班'],
  ['2026-09-20', '2026 国庆节调休上班'],
  ['2026-10-10', '2026 国庆节调休上班'],
  // 2027
  ['2027-01-31', '2027 春节调休上班'],
  ['2027-02-14', '2027 春节调休上班'],
  ['2027-05-08', '2027 劳动节调休上班'],
  ['2027-09-26', '2027 国庆节调休上班'],
  ['2027-10-09', '2027 国庆节调休上班'],
];

const pad2 = (n) => String(n).padStart(2, '0');

function dateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDateKey(key) {
  const [year, month, day] = String(key).split('-').map(Number);
  return new Date(year, month - 1, day);
}

const HOLIDAYS = new Map();
for (const [name, startKey, endKey] of HOLIDAY_RANGES) {
  const cursor = parseDateKey(startKey);
  const end = parseDateKey(endKey);
  while (cursor.getTime() <= end.getTime()) {
    HOLIDAYS.set(dateKey(cursor), name);
    cursor.setDate(cursor.getDate() + 1);
  }
}

const MAKEUP = new Map(MAKEUP_WORKDAYS);

/**
 * Whether `date` is a statutory working day in mainland China:
 * makeup workday (weekend working day) → true; public holiday → false;
 * otherwise Monday–Friday → true.
 */
function isStatutoryWorkday(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  const key = dateKey(d);
  if (MAKEUP.has(key)) return true;
  if (HOLIDAYS.has(key)) return false;
  const weekday = d.getDay();
  return weekday >= 1 && weekday <= 5;
}

/** Optional explanation for UI / debugging: { type: 'holiday' | 'workday', name }. */
function statutoryDayInfo(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const key = dateKey(d);
  if (MAKEUP.has(key)) return { type: 'workday', name: MAKEUP.get(key) };
  if (HOLIDAYS.has(key)) return { type: 'holiday', name: HOLIDAYS.get(key) };
  return null;
}

module.exports = {
  HOLIDAY_YEARS,
  isStatutoryWorkday,
  statutoryDayInfo,
  isHoliday: (date) => Boolean(HOLIDAYS.has(dateKey(date))),
  isMakeupWorkday: (date) => Boolean(MAKEUP.has(dateKey(date))),
};
