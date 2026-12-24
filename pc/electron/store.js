'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_HOTKEYS = Object.freeze({
  mute: 'Ctrl+Alt+M',
  unmute: 'Ctrl+Alt+U',
});

const DEFAULT_SETTINGS = Object.freeze({
  launchAtLogin: false,
  closeToTray: true,
  notifications: true,
  reminders: true,
  hotkeys: DEFAULT_HOTKEYS,
});

const EMPTY_WEEKDAYS = () => [0, 0, 0, 0, 0, 0, 0];

function emptyDay() {
  return { done: 0, catchUps: 0, skipped: 0, missed: 0, mutedMin: 0, focusMin: 0 };
}

function defaultStats() {
  return {
    runs: 0,
    catchUps: 0,
    skipped: 0,
    missed: 0,
    mutedMin: 0,
    focusMin: 0,
    days: {},
    bySchedule: {},
    byWeekday: EMPTY_WEEKDAYS(),
  };
}

function defaultStopwatch() {
  return { running: false, startedAt: 0, elapsedMs: 0 };
}

function defaultCountdown() {
  return { running: false, endAt: 0, remainingMs: 0, totalMs: 0, finishedAt: 0 };
}

function defaultState() {
  return {
    version: 1,
    schedules: [],
    sessions: [],
    timers: [],
    focus: null,
    awakeSession: null,
    baseline: null,
    pendingRestore: null,
    stopwatch: defaultStopwatch(),
    countdown: defaultCountdown(),
    floatHidden: false,
    windowSize: null,
    settings: { ...DEFAULT_SETTINGS, hotkeys: { ...DEFAULT_HOTKEYS } },
    stats: defaultStats(),
    workdayOverrides: { off: [], work: [] },
    ics: { fileName: null, importedAt: 0, events: [] },
    meta: { trayHintShown: false },
    updatedAt: Date.now(),
  };
}

const num = (value, fallback = 0) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : fallback);
const dateKeyOk = (key) => /^\d{4}-\d{2}-\d{2}$/.test(String(key || ''));

function sanitizeStopwatch(raw) {
  const base = defaultStopwatch();
  if (!raw || typeof raw !== 'object') return base;
  const elapsedMs = Math.max(0, Math.min(7 * 24 * 3600 * 1000, Math.round(Number(raw.elapsedMs) || 0)));
  const startedAt = Number.isFinite(raw.startedAt) && raw.startedAt > 0 ? Math.round(raw.startedAt) : 0;
  const running = Boolean(raw.running && startedAt);
  return { running, startedAt: running ? startedAt : 0, elapsedMs };
}

function sanitizeCountdown(raw) {
  const base = defaultCountdown();
  if (!raw || typeof raw !== 'object') return base;
  const totalMs = Math.max(0, Math.min(24 * 3600 * 1000, Math.round(Number(raw.totalMs) || 0)));
  const remainingMs = Math.max(0, Math.min(24 * 3600 * 1000, Math.round(Number(raw.remainingMs) || 0)));
  const endAt = Number.isFinite(raw.endAt) && raw.endAt > 0 ? Math.round(raw.endAt) : 0;
  const running = Boolean(raw.running && endAt);
  const finishedAt = Number.isFinite(raw.finishedAt) && raw.finishedAt > 0 ? Math.round(raw.finishedAt) : 0;
  return {
    running,
    endAt: running ? endAt : 0,
    remainingMs: running ? remainingMs : finishedAt ? 0 : remainingMs,
    totalMs,
    finishedAt: running ? 0 : finishedAt,
  };
}

function sanitizeHotkeys(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const clean = (value, fallback) => {
    if (typeof value !== 'string') return fallback;
    return value.trim().slice(0, 40);
  };
  return {
    mute: clean(input.mute, DEFAULT_HOTKEYS.mute),
    unmute: clean(input.unmute, DEFAULT_HOTKEYS.unmute),
  };
}

function sanitizeStats(raw) {
  const base = defaultStats();
  if (!raw || typeof raw !== 'object') return base;
  for (const key of ['runs', 'catchUps', 'skipped', 'missed', 'mutedMin', 'focusMin']) {
    base[key] = num(raw[key], 0);
  }
  if (Array.isArray(raw.byWeekday)) {
    base.byWeekday = base.byWeekday.map((_, i) => num(raw.byWeekday[i], 0));
  }
  if (raw.days && typeof raw.days === 'object') {
    const keys = Object.keys(raw.days).filter(dateKeyOk).sort().slice(-60);
    for (const key of keys) {
      const day = raw.days[key];
      if (!day || typeof day !== 'object') continue;
      base.days[key] = {
        done: num(day.done, 0),
        catchUps: num(day.catchUps, 0),
        skipped: num(day.skipped, 0),
        missed: num(day.missed, 0),
        mutedMin: num(day.mutedMin, 0),
        focusMin: num(day.focusMin, 0),
      };
    }
  }
  if (raw.bySchedule && typeof raw.bySchedule === 'object') {
    for (const id of Object.keys(raw.bySchedule).slice(0, 80)) {
      const item = raw.bySchedule[id];
      if (!item || typeof item !== 'object') continue;
      base.bySchedule[id] = {
        name: String(item.name || '未命名日程').slice(0, 24),
        done: num(item.done, 0),
        catchUps: num(item.catchUps, 0),
        skipped: num(item.skipped, 0),
        missed: num(item.missed, 0),
        mutedMin: num(item.mutedMin, 0),
      };
    }
  }
  return base;
}

function sanitizeIcs(raw) {
  const base = { fileName: null, importedAt: 0, events: [] };
  if (!raw || typeof raw !== 'object') return base;
  base.fileName = typeof raw.fileName === 'string' ? raw.fileName.slice(0, 120) : null;
  base.importedAt = num(raw.importedAt, 0);
  if (Array.isArray(raw.events)) {
    base.events = raw.events
      .filter((ev) => ev && typeof ev === 'object' && Number.isFinite(ev.startAt) && Number.isFinite(ev.endAt))
      .slice(0, 60)
      .map((ev) => ({
        uid: String(ev.uid || '').slice(0, 120),
        title: String(ev.title || '未命名会议').slice(0, 80),
        location: String(ev.location || '').slice(0, 80),
        startAt: Math.round(ev.startAt),
        endAt: Math.round(ev.endAt),
      }));
  }
  return base;
}

function sanitizeFocus(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.phase !== 'focus' && raw.phase !== 'break') return null;
  if (!Number.isFinite(raw.phaseEndAt) || !Number.isFinite(raw.phaseStartedAt)) return null;
  if (!raw.baseline || !Number.isFinite(raw.baseline.volume)) return null;
  const cycles = Math.max(1, Math.min(12, num(raw.cycles, 1)));
  const cycle = Math.max(1, Math.min(cycles, num(raw.cycle, 1)));
  return {
    id: String(raw.id || 'focus'),
    label: String(raw.label || '专注循环').slice(0, 24),
    phase: raw.phase,
    cycle,
    cycles,
    focusMin: Math.max(5, Math.min(180, num(raw.focusMin, 25))),
    breakMin: Math.max(1, Math.min(60, num(raw.breakMin, 5))),
    phaseStartedAt: Math.round(raw.phaseStartedAt),
    phaseEndAt: Math.round(raw.phaseEndAt),
    startedAt: Math.round(Number.isFinite(raw.startedAt) ? raw.startedAt : raw.phaseStartedAt),
    baseline: {
      muted: Boolean(raw.baseline.muted),
      volume: Math.max(0, Math.min(100, Math.round(raw.baseline.volume))),
    },
  };
}

/** Small JSON-file store with atomic writes (write temp file, then rename). */
class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.tmpPath = `${filePath}.tmp`;
  }

  load() {
    try {
      if (!fs.existsSync(this.filePath)) return defaultState();
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return this.sanitize(parsed);
    } catch (error) {
      // Keep a copy of a corrupt file instead of silently overwriting it forever.
      try {
        if (fs.existsSync(this.filePath)) {
          fs.copyFileSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
        }
      } catch (_) {
        /* ignore backup failure */
      }
      return defaultState();
    }
  }

  sanitize(raw) {
    const base = defaultState();
    if (!raw || typeof raw !== 'object') return base;
    const settingsIn = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    const overridesIn = raw.workdayOverrides && typeof raw.workdayOverrides === 'object' ? raw.workdayOverrides : {};
    return {
      ...base,
      version: 1,
      schedules: Array.isArray(raw.schedules) ? raw.schedules.filter((s) => s && typeof s === 'object') : [],
      sessions: Array.isArray(raw.sessions)
        ? raw.sessions.filter(
            (s) =>
              s &&
              typeof s === 'object' &&
              typeof s.id === 'string' &&
              typeof s.endAt === 'number' &&
              Number.isFinite(s.endAt)
          )
        : [],
      timers: Array.isArray(raw.timers)
        ? raw.timers
            .filter(
              (t) =>
                t &&
                typeof t === 'object' &&
                typeof t.id === 'string' &&
                ['lock', 'displayOff', 'sleep'].includes(t.action) &&
                Number.isFinite(t.runAt)
            )
            .slice(0, 20)
            .map((t) => ({
              id: t.id,
              action: t.action,
              runAt: Math.round(t.runAt),
              label: String(t.label || '延迟执行').slice(0, 24),
              createdAt: Number.isFinite(t.createdAt) ? t.createdAt : Date.now(),
            }))
        : [],
      focus: sanitizeFocus(raw.focus),
      awakeSession:
        raw.awakeSession &&
        typeof raw.awakeSession === 'object' &&
        Number.isFinite(raw.awakeSession.endAt) &&
        Number.isFinite(raw.awakeSession.startedAt)
          ? {
              id: String(raw.awakeSession.id || 'awake'),
              scheduleId: typeof raw.awakeSession.scheduleId === 'string' ? raw.awakeSession.scheduleId : null,
              label: String(raw.awakeSession.label || '保持唤醒').slice(0, 24),
              startedAt: Math.round(raw.awakeSession.startedAt),
              endAt: Math.round(raw.awakeSession.endAt),
              afterAction: ['none', 'lock', 'displayOff', 'sleep'].includes(raw.awakeSession.afterAction)
                ? raw.awakeSession.afterAction
                : 'none',
            }
          : null,
      baseline:
        raw.baseline && typeof raw.baseline === 'object' && Number.isFinite(raw.baseline.volume)
          ? { muted: Boolean(raw.baseline.muted), volume: Math.max(0, Math.min(100, Math.round(raw.baseline.volume))) }
          : null,
      pendingRestore:
        raw.pendingRestore &&
        typeof raw.pendingRestore === 'object' &&
        Number.isFinite(raw.pendingRestore.volume)
          ? {
              volume: Math.max(0, Math.min(100, Math.round(raw.pendingRestore.volume))),
              muted: Boolean(raw.pendingRestore.muted),
              label: String(raw.pendingRestore.label || '声音会话').slice(0, 40),
              since: Number.isFinite(raw.pendingRestore.since) ? Math.round(raw.pendingRestore.since) : Date.now(),
              attempts: Math.max(0, Math.min(999, Math.round(Number(raw.pendingRestore.attempts) || 0))),
              nextRetryAt: Number.isFinite(raw.pendingRestore.nextRetryAt) ? Math.round(raw.pendingRestore.nextRetryAt) : 0,
            }
          : null,
      stopwatch: sanitizeStopwatch(raw.stopwatch),
      countdown: sanitizeCountdown(raw.countdown),
      floatHidden: Boolean(raw.floatHidden),
      windowSize:
        raw.windowSize &&
        typeof raw.windowSize === 'object' &&
        Number.isFinite(raw.windowSize.width) &&
        Number.isFinite(raw.windowSize.height)
          ? {
              width: Math.max(880, Math.min(3840, Math.round(raw.windowSize.width))),
              height: Math.max(560, Math.min(2160, Math.round(raw.windowSize.height))),
            }
          : null,
      settings: {
        launchAtLogin: Boolean(settingsIn.launchAtLogin),
        closeToTray: typeof settingsIn.closeToTray === 'boolean' ? settingsIn.closeToTray : true,
        notifications: typeof settingsIn.notifications === 'boolean' ? settingsIn.notifications : true,
        reminders: typeof settingsIn.reminders === 'boolean' ? settingsIn.reminders : true,
        hotkeys: sanitizeHotkeys(settingsIn.hotkeys),
      },
      stats: sanitizeStats(raw.stats),
      workdayOverrides: {
        off: Array.isArray(overridesIn.off) ? overridesIn.off.filter(dateKeyOk).slice(0, 200) : [],
        work: Array.isArray(overridesIn.work) ? overridesIn.work.filter(dateKeyOk).slice(0, 200) : [],
      },
      ics: sanitizeIcs(raw.ics),
      meta: { trayHintShown: Boolean(raw.meta && raw.meta.trayHintShown) },
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    };
  }

  save(state) {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    state.updatedAt = Date.now();
    const payload = JSON.stringify(state, null, 2);
    fs.writeFileSync(this.tmpPath, payload, 'utf8');
    fs.renameSync(this.tmpPath, this.filePath);
  }
}

module.exports = { Store, DEFAULT_SETTINGS, DEFAULT_HOTKEYS, defaultState, defaultStats };
