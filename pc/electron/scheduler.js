'use strict';

/**
 * Pure scheduling rules for 静刻 (Quietime): time arithmetic + input validation.
 * Kept free of Electron imports so it can be unit-tested with plain Node.
 */

const ACTIONS = {
  mute: { label: '系统静音', audio: true, restore: true, done: '已静音' },
  unmute: { label: '取消静音', audio: true, restore: false, done: '已取消静音' },
  volume: { label: '调节音量', audio: true, restore: true, done: '音量已调节' },
  lock: { label: '锁定屏幕', audio: false, restore: false, done: '已锁定屏幕' },
  displayOff: { label: '关闭显示器', audio: false, restore: false, done: '已关闭显示器' },
  awake: { label: '保持唤醒', audio: false, restore: false, timed: true, done: '保持唤醒中' },
  sleep: { label: '进入睡眠', audio: false, restore: false, done: '已进入睡眠' },
  noop: { label: '试运行', audio: false, restore: false, done: '已执行' },
};

const REPEAT_TYPES = [
  'once',
  'daily',
  'weekdays',
  'weekends',
  'custom',
  'biweekly',
  'bigsmall',
  'cycle',
  'monthlyNth',
  'monthlyWorkday',
];
const AFTER_ACTIONS = ['none', 'lock', 'displayOff', 'sleep'];
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'];
/**
 * Grace windows for occurrences whose start time has already passed:
 * - restore-type sound schedules (mute / volume + restore) stay effective for
 *   their whole [start, end) window, so booting in the middle of that window
 *   still catches up and ends at the original restore time; keep-awake has the
 *   same in-progress window semantics;
 * - non-restore sound actions catch up within 10 minutes (PC just booted late);
 * - disruptive instant actions (lock / display off / sleep) only fire when
 *   essentially on time, never minutes after boot.
 */
const AUDIO_GRACE_MS = 10 * 60 * 1000;
const INSTANT_GRACE_MS = 5 * 1000;
const START_GRACE_MS = AUDIO_GRACE_MS; // kept for UI countdown tolerance
const MIN_DURATION_MIN = 5;
const MAX_DURATION_MIN = 24 * 60;
const MIN_CYCLE_DAYS = 1;
const MAX_CYCLE_DAYS = 14;

const { isStatutoryWorkday } = require('./holidays');

// A long Spring Festival break plus its makeup days can leave a 10-day gap
// between two statutory workdays, so scan wide enough to cross it.
const MAX_SEARCH_DAYS = 40;
const DAY_MS = 86400000;

const pad2 = (n) => String(n).padStart(2, '0');

function formatClock(hour, minute) {
  return `${pad2(hour)}:${pad2(minute)}`;
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDateKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

/* ------------------------------------------------------------------ */
/* Workday calendar (statutory table + user company exceptions)       */
/* ------------------------------------------------------------------ */

let workdayOverrides = { off: new Set(), work: new Set() };

/** Install user-defined company holidays / makeup workdays (valid date keys). */
function setWorkdayOverrides(input) {
  const off = input && Array.isArray(input.off) ? input.off : [];
  const work = input && Array.isArray(input.work) ? input.work : [];
  const clean = (list) =>
    new Set(list.map(String).filter((key) => parseDateKey(key)).slice(0, 200));
  workdayOverrides = { off: clean(off), work: clean(work) };
}

/** Statutory workday with user exceptions layered on top. */
function isWorkdayDate(date) {
  const key = formatDateKey(date);
  if (workdayOverrides.work.has(key)) return true;
  if (workdayOverrides.off.has(key)) return false;
  return isStatutoryWorkday(date);
}

/* ------------------------------------------------------------------ */
/* Calendar helpers for the extra repeat modes                         */
/* ------------------------------------------------------------------ */

function dayNumber(date) {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

/** Monday-based index of the week containing `date` (days since epoch). */
function weekStartNumber(date) {
  const mondayOffset = (date.getDay() + 6) % 7;
  return dayNumber(date) - mondayOffset;
}

function anchorDate(repeat) {
  return parseDateKey(repeat && repeat.anchor) || new Date(1970, 0, 5);
}

function weekIndex(repeat, date) {
  return Math.floor((weekStartNumber(date) - weekStartNumber(anchorDate(repeat))) / 7);
}

function firstWorkdayOfMonth(year, month) {
  for (let d = 1; d <= 31; d += 1) {
    const date = new Date(year, month, d);
    if (date.getMonth() !== month) break;
    if (isWorkdayDate(date)) return date;
  }
  return null;
}

function lastWorkdayOfMonth(year, month) {
  const lastDay = new Date(year, month + 1, 0).getDate();
  for (let d = lastDay; d >= 1; d -= 1) {
    const date = new Date(year, month, d);
    if (isWorkdayDate(date)) return date;
  }
  return null;
}

function cycleConfig(repeat) {
  const work = Math.round(Number(repeat.workDays));
  const rest = Math.round(Number(repeat.restDays));
  if (!Number.isInteger(work) || !Number.isInteger(rest)) return null;
  if (work < MIN_CYCLE_DAYS || work > MAX_CYCLE_DAYS) return null;
  if (rest < MIN_CYCLE_DAYS || rest > MAX_CYCLE_DAYS) return null;
  return { work, rest };
}

/* ------------------------------------------------------------------ */
/* Repeat rules                                                        */
/* ------------------------------------------------------------------ */

function allowedWeekdays(repeat) {
  switch (repeat.type) {
    case 'daily':
      return [0, 1, 2, 3, 4, 5, 6];
    case 'weekdays':
    case 'bigsmall':
      // Statutory workdays are resolved by date (holidays + makeup weekends);
      // this weekday list is only the fallback / label shape.
      return [1, 2, 3, 4, 5];
    case 'weekends':
      return [0, 6];
    case 'custom':
    case 'biweekly':
      return Array.from(new Set(repeat.days || [])).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    default:
      return [];
  }
}

function hasAllowedDates(repeat) {
  switch (repeat.type) {
    case 'weekdays':
    case 'daily':
    case 'weekends':
    case 'bigsmall':
      return true;
    case 'custom':
    case 'biweekly':
      return allowedWeekdays(repeat).length > 0;
    case 'cycle':
      return Boolean(cycleConfig(repeat));
    case 'monthlyNth':
      return (
        (repeat.nth === -1 || (Number.isInteger(repeat.nth) && repeat.nth >= 1 && repeat.nth <= 4)) &&
        Number.isInteger(repeat.weekday) &&
        repeat.weekday >= 0 &&
        repeat.weekday <= 6
      );
    case 'monthlyWorkday':
      return repeat.which === 'first' || repeat.which === 'last';
    default:
      return false;
  }
}

/**
 * Whether a specific calendar day belongs to a repeat rule (no pause/skip).
 * - weekdays: statutory workdays with user exceptions (holidays skipped, makeup
 *   working weekends included; other years fall back to Mon–Fri).
 * - bigsmall: Mon–Fri plus Saturday in 大周 (alternating weeks from anchor);
 *   user calendar exceptions override.
 * - biweekly: selected weekdays in the anchor's week and every other week.
 * - cycle: work N days then rest M days starting from anchor.
 * - monthlyNth: Nth (or last) weekday of each month.
 * - monthlyWorkday: first / last workday of each month (statutory + exceptions).
 * - daily / weekends / custom: plain weekday matching.
 */
function isAllowedRepeatDate(repeat, date) {
  if (!repeat || !hasAllowedDates(repeat)) return false;
  const key = formatDateKey(date);
  switch (repeat.type) {
    case 'weekdays':
      return isWorkdayDate(date);
    case 'bigsmall': {
      if (workdayOverrides.work.has(key)) return true;
      if (workdayOverrides.off.has(key)) return false;
      const day = date.getDay();
      if (day >= 1 && day <= 5) return true;
      if (day === 6) return weekIndex(repeat, date) % 2 === 0;
      return false;
    }
    case 'biweekly': {
      if (!allowedWeekdays(repeat).includes(date.getDay())) return false;
      return ((weekIndex(repeat, date) % 2) + 2) % 2 === 0;
    }
    case 'cycle': {
      const cfg = cycleConfig(repeat);
      if (!cfg) return false;
      const total = cfg.work + cfg.rest;
      const diff = dayNumber(date) - dayNumber(anchorDate(repeat));
      const mod = ((diff % total) + total) % total;
      return mod < cfg.work;
    }
    case 'monthlyNth': {
      const { nth, weekday } = repeat;
      if (nth === -1) {
        const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0);
        const diff = (lastDay.getDay() - weekday + 7) % 7;
        return date.getDate() === lastDay.getDate() - diff;
      }
      const first = new Date(date.getFullYear(), date.getMonth(), 1);
      const firstMatch = 1 + ((weekday - first.getDay() + 7) % 7);
      return date.getDate() === firstMatch + (nth - 1) * 7;
    }
    case 'monthlyWorkday': {
      const target =
        repeat.which === 'last'
          ? lastWorkdayOfMonth(date.getFullYear(), date.getMonth())
          : firstWorkdayOfMonth(date.getFullYear(), date.getMonth());
      return Boolean(target) && target.getDate() === date.getDate();
    }
    default:
      return allowedWeekdays(repeat).includes(date.getDay());
  }
}

/* ------------------------------------------------------------------ */
/* Per-schedule pause / one-off skips                                  */
/* ------------------------------------------------------------------ */

function isPausedOn(schedule, date) {
  const until = schedule && schedule.pausedUntil;
  return Number.isFinite(until) && date.getTime() < until;
}

function isSkippedOn(schedule, date) {
  const list = schedule && Array.isArray(schedule.skipDates) ? schedule.skipDates : null;
  return Boolean(list && list.includes(formatDateKey(date)));
}

/** Date allowed for firing when per-schedule pause/skip state is considered. */
function isScheduleAllowedDate(schedule, date) {
  if (isPausedOn(schedule, date)) return false;
  if (isSkippedOn(schedule, date)) return false;
  return isAllowedRepeatDate(schedule.repeat || {}, date);
}

/**
 * Latest occurrence start at or before `now` (epoch ms), or null when the
 * schedule has never started yet (future one-time schedule / no valid days).
 * Paused and skipped dates are treated as non-occurrences.
 */
function findPreviousOccurrence(schedule, now = new Date()) {
  const base = now instanceof Date ? now : new Date(now);
  const hour = schedule.hour;
  const minute = schedule.minute;
  const repeat = schedule.repeat || {};
  const pauseUntil = Number.isFinite(schedule.pausedUntil) ? schedule.pausedUntil : 0;
  if (pauseUntil > base.getTime()) return null;

  if (repeat.type === 'once') {
    const date = parseDateKey(repeat.date);
    if (!date) return null;
    const candidate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
    if (candidate.getTime() > base.getTime()) return null;
    if (isSkippedOn(schedule, candidate)) return null;
    return candidate.getTime();
  }

  if (!hasAllowedDates(repeat)) return null;

  for (let offset = 0; offset <= MAX_SEARCH_DAYS; offset += 1) {
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset, hour, minute, 0, 0);
    if (candidate.getTime() < pauseUntil) return null;
    if (candidate.getTime() <= base.getTime() && isScheduleAllowedDate(schedule, candidate)) {
      return candidate.getTime();
    }
  }
  return null;
}

function isScheduledBlocked(schedule, candidate) {
  const pauseUntil = Number.isFinite(schedule.pausedUntil) ? schedule.pausedUntil : 0;
  if (candidate.getTime() < pauseUntil) return true;
  return isSkippedOn(schedule, candidate);
}

/**
 * Next moment this schedule should fire, strictly after `from`.
 * Returns epoch milliseconds, or null when there is no future occurrence
 * (past one-time schedule / custom repeat with no days / paused past the last
 * one-time date).
 */
function computeNextRun(schedule, from = new Date()) {
  const base = from instanceof Date ? from : new Date(from);
  const hour = schedule.hour;
  const minute = schedule.minute;
  const repeat = schedule.repeat || {};
  const pauseUntil = Number.isFinite(schedule.pausedUntil) ? schedule.pausedUntil : 0;

  if (repeat.type === 'once') {
    const date = parseDateKey(repeat.date);
    if (!date) return null;
    const candidate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
    if (candidate.getTime() <= base.getTime()) return null;
    if (isScheduledBlocked(schedule, candidate)) return null;
    return candidate.getTime();
  }

  if (!hasAllowedDates(repeat)) return null;

  // Jump the scan start to the pause end day so a long pause does not exhaust
  // the 40-day search window.
  let start = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  if (pauseUntil > start.getTime() && pauseUntil > base.getTime()) {
    const p = new Date(pauseUntil);
    start = new Date(p.getFullYear(), p.getMonth(), p.getDate());
  }

  for (let offset = 0; offset <= MAX_SEARCH_DAYS; offset += 1) {
    const candidate = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, hour, minute, 0, 0);
    if (candidate.getTime() > base.getTime() && isScheduleAllowedDate(schedule, candidate)) {
      return candidate.getTime();
    }
  }
  return null;
}

function weekdayList(days, sep = '、') {
  const order = [1, 2, 3, 4, 5, 6, 0];
  return order
    .filter((d) => days.includes(d))
    .map((d) => WEEKDAY_SHORT[d])
    .join(sep);
}

/** Human readable repeat label, e.g. 每天 / 法定工作日 / 隔周周一、三. */
function repeatLabel(schedule) {
  const repeat = schedule.repeat || {};
  switch (repeat.type) {
    case 'once': {
      const date = parseDateKey(repeat.date);
      if (!date) return '仅一次';
      return `仅一次 · ${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_NAMES[date.getDay()]}`;
    }
    case 'daily':
      return '每天';
    case 'weekdays':
      return '法定工作日';
    case 'weekends':
      return '周末';
    case 'custom': {
      const days = allowedWeekdays(repeat).slice().sort((a, b) => a - b);
      if (days.length === 0) return '自定义';
      if (days.length === 7) return '每天';
      const order = [1, 2, 3, 4, 5, 6, 0];
      return `每周${order.filter((d) => days.includes(d)).map((d) => WEEKDAY_SHORT[d]).join('、')}`;
    }
    case 'biweekly': {
      const days = allowedWeekdays(repeat);
      if (days.length === 0) return '隔周';
      return `隔周${weekdayList(days)}`;
    }
    case 'bigsmall':
      return '大小周（周六隔周）';
    case 'cycle': {
      const cfg = cycleConfig(repeat);
      return cfg ? `上 ${cfg.work} 天休 ${cfg.rest} 天` : '轮班';
    }
    case 'monthlyNth': {
      const wd = WEEKDAY_NAMES[repeat.weekday] || '周一';
      return repeat.nth === -1 ? `每月最后一个${wd}` : `每月第 ${repeat.nth} 个${wd}`;
    }
    case 'monthlyWorkday':
      return repeat.which === 'last' ? '每月最后一个工作日' : '每月第一个工作日';
    default:
      return '仅一次';
  }
}

/** Short label for compact UI: 每天 / 法定工作日 / 隔周周一、三 ... */
function shortRepeatLabel(schedule) {
  const repeat = schedule.repeat || {};
  switch (repeat.type) {
    case 'once':
      return '仅一次';
    case 'daily':
      return '每天';
    case 'weekdays':
      return '法定工作日';
    case 'weekends':
      return '周末';
    case 'biweekly': {
      const days = allowedWeekdays(repeat);
      if (days.length === 0) return '隔周';
      return `隔周${weekdayList(days)}`;
    }
    case 'bigsmall':
      return '大小周';
    case 'cycle': {
      const cfg = cycleConfig(repeat);
      return cfg ? `上${cfg.work}休${cfg.rest}` : '轮班';
    }
    case 'monthlyNth': {
      const wd = WEEKDAY_SHORT[repeat.weekday] || '一';
      return repeat.nth === -1 ? `每月末周${wd}` : `每月第${repeat.nth}个周${wd}`;
    }
    case 'monthlyWorkday':
      return repeat.which === 'last' ? '每月末工作日' : '每月首个工作日';
    default: {
      const days = allowedWeekdays(repeat);
      if (days.length === 7) return '每天';
      if (days.length === 0) return '自定义';
      return `每周${weekdayList(days)}`;
    }
  }
}

/**
 * Validate and normalize untrusted schedule input coming from the renderer.
 * Returns { ok: true, value } or { ok: false, error }.
 */
function normalizeScheduleInput(input, { allowPastDate = false } = {}) {
  if (!input || typeof input !== 'object') return { ok: false, error: '日程数据格式不正确。' };

  const name = String(input.name == null ? '' : input.name).replace(/\s+/g, ' ').trim().slice(0, 24) || '未命名日程';

  const action = String(input.action || '');
  const actionMeta = ACTIONS[action];
  if (!actionMeta || action === 'noop') return { ok: false, error: '请选择一个有效的操作。' };

  const hour = Number(input.hour);
  const minute = Number(input.minute);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { ok: false, error: '小时需在 00–23 之间。' };
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return { ok: false, error: '分钟需在 00–59 之间。' };

  let volume = Number(input.volume);
  if (action === 'volume') {
    if (!Number.isFinite(volume)) volume = 30;
    volume = Math.round(volume);
    if (volume < 0 || volume > 100) return { ok: false, error: '音量需在 0–100 之间。' };
  } else {
    volume = 30;
  }

  const repeatIn = input.repeat && typeof input.repeat === 'object' ? input.repeat : {};
  const type = String(repeatIn.type || 'daily');
  if (!REPEAT_TYPES.includes(type)) return { ok: false, error: '重复方式不正确。' };

  let repeat;
  if (type === 'once') {
    const date = parseDateKey(repeatIn.date);
    if (!date) return { ok: false, error: '请选择有效的日期。' };
    if (!allowPastDate) {
      // Keep the date within a sane window so a typo cannot schedule something decades away.
      const today = new Date();
      const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const max = new Date(todayStart.getTime() + 366 * 24 * 60 * 60 * 1000);
      if (date.getTime() < todayStart.getTime()) return { ok: false, error: '不能选择已经过去的日期。' };
      if (date.getTime() > max.getTime()) return { ok: false, error: '日期不能超过一年以后。' };
    }
    repeat = { type, date: formatDateKey(date) };
  } else if (type === 'custom' || type === 'biweekly') {
    const days = Array.from(new Set((Array.isArray(repeatIn.days) ? repeatIn.days : []).map(Number)))
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b);
    if (days.length === 0) {
      return { ok: false, error: type === 'biweekly' ? '隔周重复至少要选择一天。' : '自定义重复至少要选择一天。' };
    }
    if (type === 'biweekly') {
      const anchor = parseDateKey(repeatIn.anchor) || new Date();
      repeat = { type, days, anchor: formatDateKey(anchor) };
    } else {
      repeat = { type, days };
    }
  } else if (type === 'bigsmall') {
    const anchor = parseDateKey(repeatIn.anchor) || new Date();
    repeat = { type, anchor: formatDateKey(anchor) };
  } else if (type === 'cycle') {
    const workDays = Number(repeatIn.workDays);
    const restDays = Number(repeatIn.restDays);
    if (!Number.isInteger(workDays) || workDays < MIN_CYCLE_DAYS || workDays > MAX_CYCLE_DAYS) {
      return { ok: false, error: `连续工作天数需在 ${MIN_CYCLE_DAYS}–${MAX_CYCLE_DAYS} 天之间。` };
    }
    if (!Number.isInteger(restDays) || restDays < MIN_CYCLE_DAYS || restDays > MAX_CYCLE_DAYS) {
      return { ok: false, error: `连续休息天数需在 ${MIN_CYCLE_DAYS}–${MAX_CYCLE_DAYS} 天之间。` };
    }
    const anchor = parseDateKey(repeatIn.anchor) || new Date();
    repeat = { type, workDays, restDays, anchor: formatDateKey(anchor) };
  } else if (type === 'monthlyNth') {
    const nth = Number(repeatIn.nth);
    const weekday = Number(repeatIn.weekday);
    const nthOk = nth === -1 || (Number.isInteger(nth) && nth >= 1 && nth <= 4);
    if (!nthOk) return { ok: false, error: '请选择每月第几个周几（第 1–4 个或最后一个）。' };
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return { ok: false, error: '请选择有效的星期。' };
    repeat = { type, nth, weekday };
  } else if (type === 'monthlyWorkday') {
    const which = String(repeatIn.which || 'first');
    if (which !== 'first' && which !== 'last') return { ok: false, error: '请选择每月第一个或最后一个工作日。' };
    repeat = { type, which };
  } else {
    repeat = { type };
  }

  let restore = false;
  let durationMin = 30;
  let afterAction = 'none';
  if (actionMeta.restore) {
    restore = Boolean(input.restore);
    if (restore) {
      durationMin = Number(input.durationMin);
      if (!Number.isFinite(durationMin)) durationMin = 30;
      durationMin = Math.round(durationMin);
      if (durationMin < MIN_DURATION_MIN || durationMin > MAX_DURATION_MIN) {
        return { ok: false, error: `恢复时长需在 ${MIN_DURATION_MIN} 分钟到 24 小时之间。` };
      }
    }
  } else if (action === 'awake') {
    durationMin = Number(input.durationMin);
    if (!Number.isFinite(durationMin)) durationMin = 60;
    durationMin = Math.round(durationMin);
    if (durationMin < MIN_DURATION_MIN || durationMin > MAX_DURATION_MIN) {
      return { ok: false, error: `保持唤醒时长需在 ${MIN_DURATION_MIN} 分钟到 24 小时之间。` };
    }
    afterAction = String(input.afterAction || 'none');
    if (!AFTER_ACTIONS.includes(afterAction)) return { ok: false, error: '保持唤醒结束后的动作不正确。' };
  }

  return {
    ok: true,
    value: {
      name,
      action,
      volume,
      hour,
      minute,
      restore,
      durationMin,
      afterAction,
      repeat,
      enabled: input.enabled !== false,
    },
  };
}

/** Label used in notifications / tray for the end of a restoring session. */
function formatEndClock(ms, now = Date.now()) {
  const d = new Date(ms);
  const n = new Date(now);
  const time = formatClock(d.getHours(), d.getMinutes());
  const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(d) - startOfDay(n)) / 86400000);
  if (diffDays === 0) return `今天 ${time}`;
  if (diffDays === 1) return `明天 ${time}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

module.exports = {
  ACTIONS,
  AFTER_ACTIONS,
  REPEAT_TYPES,
  WEEKDAY_NAMES,
  WEEKDAY_SHORT,
  START_GRACE_MS,
  AUDIO_GRACE_MS,
  INSTANT_GRACE_MS,
  MIN_DURATION_MIN,
  MAX_DURATION_MIN,
  MIN_CYCLE_DAYS,
  MAX_CYCLE_DAYS,
  pad2,
  formatClock,
  formatDateKey,
  parseDateKey,
  setWorkdayOverrides,
  isWorkdayDate,
  isAllowedRepeatDate,
  isScheduleAllowedDate,
  findPreviousOccurrence,
  computeNextRun,
  repeatLabel,
  shortRepeatLabel,
  normalizeScheduleInput,
  formatEndClock,
};
