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
  sleep: { label: '进入睡眠', audio: false, restore: false, done: '已进入睡眠' },
  noop: { label: '试运行', audio: false, restore: false, done: '已执行' },
};

const REPEAT_TYPES = ['once', 'daily', 'weekdays', 'weekends', 'custom'];
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'];
/**
 * Grace windows for occurrences whose start time has already passed:
 * - restore-type sound schedules (mute / volume + restore) stay effective for
 *   their whole [start, end) window, so booting in the middle of that window
 *   still catches up and ends at the original restore time;
 * - non-restore sound actions catch up within 10 minutes (PC just booted late);
 * - disruptive instant actions (lock / display off / sleep) only fire when
 *   essentially on time, never minutes after boot.
 */
const AUDIO_GRACE_MS = 10 * 60 * 1000;
const INSTANT_GRACE_MS = 5 * 1000;
const START_GRACE_MS = AUDIO_GRACE_MS; // kept for UI countdown tolerance
const MIN_DURATION_MIN = 5;
const MAX_DURATION_MIN = 24 * 60;

const { isStatutoryWorkday } = require('./holidays');

// A long Spring Festival break plus its makeup days can leave a 10-day gap
// between two statutory workdays, so scan wide enough to cross it.
const MAX_SEARCH_DAYS = 40;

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

function allowedWeekdays(repeat) {
  switch (repeat.type) {
    case 'daily':
      return [0, 1, 2, 3, 4, 5, 6];
    case 'weekdays':
      // Statutory workdays are resolved by date (holidays + makeup weekends);
      // this weekday list is only the fallback / label shape.
      return [1, 2, 3, 4, 5];
    case 'weekends':
      return [0, 6];
    case 'custom':
      return Array.from(new Set(repeat.days || [])).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    default:
      return [];
  }
}

/**
 * Whether a specific calendar day belongs to a repeat rule.
 * - weekdays: officially announced statutory workdays (holidays skipped,
 *   makeup working weekends included; other years fall back to Mon–Fri).
 * - daily / weekends / custom: plain weekday matching.
 */
function isAllowedRepeatDate(repeat, date) {
  if (repeat.type === 'weekdays') return isStatutoryWorkday(date);
  return allowedWeekdays(repeat).includes(date.getDay());
}

function hasAllowedDates(repeat) {
  if (repeat.type === 'weekdays') return true;
  return allowedWeekdays(repeat).length > 0;
}

/**
 * Latest occurrence start at or before `now` (epoch ms), or null when the
 * schedule has never started yet (future one-time schedule / no valid days).
 */
function findPreviousOccurrence(schedule, now = new Date()) {
  const base = now instanceof Date ? now : new Date(now);
  const hour = schedule.hour;
  const minute = schedule.minute;
  const repeat = schedule.repeat || {};

  if (repeat.type === 'once') {
    const date = parseDateKey(repeat.date);
    if (!date) return null;
    const candidate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
    return candidate.getTime() <= base.getTime() ? candidate.getTime() : null;
  }

  if (!hasAllowedDates(repeat)) return null;

  for (let offset = 0; offset <= MAX_SEARCH_DAYS; offset += 1) {
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset, hour, minute, 0, 0);
    if (candidate.getTime() <= base.getTime() && isAllowedRepeatDate(repeat, candidate)) {
      return candidate.getTime();
    }
  }
  return null;
}

/**
 * Next moment this schedule should fire, strictly after `from`.
 * Returns epoch milliseconds, or null when there is no future occurrence
 * (past one-time schedule / custom repeat with no days).
 */
function computeNextRun(schedule, from = new Date()) {
  const base = from instanceof Date ? from : new Date(from);
  const hour = schedule.hour;
  const minute = schedule.minute;
  const repeat = schedule.repeat || {};

  if (repeat.type === 'once') {
    const date = parseDateKey(repeat.date);
    if (!date) return null;
    const candidate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
    return candidate.getTime() > base.getTime() ? candidate.getTime() : null;
  }

  if (!hasAllowedDates(repeat)) return null;

  for (let offset = 0; offset <= MAX_SEARCH_DAYS; offset += 1) {
    const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hour, minute, 0, 0);
    if (candidate.getTime() > base.getTime() && isAllowedRepeatDate(repeat, candidate)) {
      return candidate.getTime();
    }
  }
  return null;
}

/** Human readable repeat label, e.g. 每天 / 法定工作日 / 仅一次. */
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
    default:
      return '仅一次';
  }
}

/** Short label for compact UI: 每天 / 法定工作日 / 仅一次 ... */
function shortRepeatLabel(schedule) {
  const repeat = schedule.repeat || {};
  if (repeat.type === 'once') return '仅一次';
  if (repeat.type === 'daily') return '每天';
  if (repeat.type === 'weekdays') return '法定工作日';
  if (repeat.type === 'weekends') return '周末';
  const days = allowedWeekdays(repeat);
  if (days.length === 7) return '每天';
  if (days.length === 0) return '自定义';
  const order = [1, 2, 3, 4, 5, 6, 0];
  return `每周${order.filter((d) => days.includes(d)).map((d) => WEEKDAY_SHORT[d]).join('、')}`;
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
  } else if (type === 'custom') {
    const days = Array.from(new Set((Array.isArray(repeatIn.days) ? repeatIn.days : []).map(Number)))
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b);
    if (days.length === 0) return { ok: false, error: '自定义重复至少要选择一天。' };
    repeat = { type, days };
  } else {
    repeat = { type };
  }

  let restore = false;
  let durationMin = 30;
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
  REPEAT_TYPES,
  WEEKDAY_NAMES,
  WEEKDAY_SHORT,
  START_GRACE_MS,
  AUDIO_GRACE_MS,
  INSTANT_GRACE_MS,
  MIN_DURATION_MIN,
  MAX_DURATION_MIN,
  pad2,
  formatClock,
  formatDateKey,
  parseDateKey,
  findPreviousOccurrence,
  computeNextRun,
  isAllowedRepeatDate,
  repeatLabel,
  shortRepeatLabel,
  normalizeScheduleInput,
  formatEndClock,
};
