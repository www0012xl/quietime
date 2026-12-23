'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = Object.freeze({
  launchAtLogin: false,
  closeToTray: true,
  notifications: true,
});

function defaultState() {
  return {
    version: 1,
    schedules: [],
    sessions: [],
    baseline: null,
    windowSize: null,
    settings: { ...DEFAULT_SETTINGS },
    stats: { runs: 0 },
    meta: { trayHintShown: false },
    updatedAt: Date.now(),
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
      baseline:
        raw.baseline && typeof raw.baseline === 'object' && Number.isFinite(raw.baseline.volume)
          ? { muted: Boolean(raw.baseline.muted), volume: Math.max(0, Math.min(100, Math.round(raw.baseline.volume))) }
          : null,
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
        launchAtLogin: Boolean(raw.settings && raw.settings.launchAtLogin),
        closeToTray: raw.settings && typeof raw.settings.closeToTray === 'boolean' ? raw.settings.closeToTray : true,
        notifications: raw.settings && typeof raw.settings.notifications === 'boolean' ? raw.settings.notifications : true,
      },
      stats: { runs: raw.stats && Number.isFinite(raw.stats.runs) ? Math.max(0, Math.floor(raw.stats.runs)) : 0 },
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

module.exports = { Store, DEFAULT_SETTINGS, defaultState };
