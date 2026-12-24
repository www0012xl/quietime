'use strict';

const { app, BrowserWindow, Tray, Menu, ipcMain, Notification, nativeImage, shell, screen, powerMonitor, powerSaveBlocker, dialog, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');

const {
  ACTIONS,
  START_GRACE_MS,
  AUDIO_GRACE_MS,
  INSTANT_GRACE_MS,
  findPreviousOccurrence,
  computeNextRun,
  normalizeScheduleInput,
  setWorkdayOverrides,
  parseDateKey,
  formatClock,
  formatDateKey,
  formatEndClock,
} = require('./scheduler');
const { Store, DEFAULT_SETTINGS, DEFAULT_HOTKEYS, defaultState, defaultStats } = require('./store');
const { parseIcs } = require('./ics');

const TRAY_ACTION_LABELS = { lock: '锁定屏幕', displayOff: '关闭显示器', sleep: '进入睡眠' };
const AWAKE_FOLLOW_TEXT = { none: '', lock: '，随后锁定屏幕', displayOff: '，随后关闭显示器', sleep: '，随后进入睡眠' };
const REMIND_LEAD_MS = 5 * 60 * 1000;

const APP_TITLE = '静刻';

// Test isolation: allows the E2E suite to run against a throwaway profile.
if (process.env.QUIETIME_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.QUIETIME_USER_DATA));
}

// Keep the footprint low: this UI is static cards and text, so software
// compositing avoids a busy GPU process, and background Chromium services
// (update checks, sync, translation, media router) are turned off.
app.disableHardwareAcceleration();
// The UI only renders local files and never touches the network: skip proxy
// auto-detection (no ProxyResolver helper) and fold the software GPU thread
// into the browser process (no separate GPU process), saving two helpers.
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('in-process-gpu');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-default-apps');
app.commandLine.appendSwitch('no-first-run');
app.commandLine.appendSwitch('disable-features', 'Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,BackForwardCache');

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
/** @type {Store | null} */
let store = null;
let state = null;
let isQuitting = false;
let tickTimer = null;
let countdownTimer = null;
let floatWindow = null;
let lastFloatPos = null;
let tickQueued = false;
let resizeSaveTimer = null;
let powerBlockerId = null;
let startupReport = null;
const remindedKeys = new Set();
const HOTKEY_KINDS = ['mute', 'unmute'];
const registeredHotkeys = { mute: null, unmute: null };
const hotkeyStatus = {
  mute: { registered: false, accelerator: '', error: null },
  unmute: { registered: false, accelerator: '', error: null },
};

let audio = { ok: false, muted: false, volume: 50, updatedAt: 0, error: null };

// Every state mutation (IPC or timer) runs through this promise chain, so audio
// actions, session expiry and schedule CRUD can never interleave.
let queue = Promise.resolve();

function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.catch((error) => {
    console.error('[queue]', error);
  });
  return run;
}

function assetPath(...parts) {
  return path.join(__dirname, '..', 'renderer', 'assets', ...parts);
}

function helperPath() {
  if (process.env.QUIETIME_HELPER) return process.env.QUIETIME_HELPER;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'quietime-helper.exe')
    : path.join(__dirname, '..', 'native', 'target', 'release', 'quietime-helper.exe');
}

function runHelper(args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(
      helperPath(),
      args,
      { windowsHide: true, timeout, encoding: 'utf8' },
      (error, stdout) => {
        const line = String(stdout || '')
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .pop();
        let parsed = null;
        try {
          parsed = JSON.parse(line || '');
        } catch (_) {
          parsed = null;
        }
        if (parsed && typeof parsed === 'object') {
          resolve(parsed);
          return;
        }
        const reason = error ? (error.killed ? '系统控制助手响应超时' : `系统控制助手调用失败：${error.message}`) : '系统控制助手返回了无法解析的结果';
        resolve({ ok: false, error: reason });
      }
    );
  });
}

/* ------------------------------------------------------------------ */
/* State helpers                                                       */
/* ------------------------------------------------------------------ */

function publicState() {
  return {
    ...state,
    audio,
    hotkeyStatus: {
      mute: { ...hotkeyStatus.mute },
      unmute: { ...hotkeyStatus.unmute },
    },
    version: app.getVersion(),
  };
}

function broadcast() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:state', publicState());
  }
  sendFloatState();
  refreshTray();
}

function commit() {
  store.save(state);
  broadcast();
  armScheduler();
  armCountdownTimer();
  updateFloatWindow();
}

/* ------------------------------------------------------------------ */
/* Stats (local, aggregated per day; no history log)                   */
/* ------------------------------------------------------------------ */

function recordStat(ts, patch = {}) {
  if (!state || !state.stats) return;
  const stats = state.stats;
  const key = formatDateKey(new Date(ts));
  if (!stats.days[key]) stats.days[key] = { done: 0, catchUps: 0, skipped: 0, missed: 0, mutedMin: 0, focusMin: 0 };
  const day = stats.days[key];
  const mins = (value) => Math.max(1, Math.round(Number(value) || 0));

  if (patch.done) {
    stats.runs += 1;
    day.done += 1;
  }
  if (patch.catchUp) {
    stats.catchUps += 1;
    day.catchUps += 1;
  }
  if (patch.skipped) {
    stats.skipped += 1;
    day.skipped += 1;
  }
  if (patch.missed) {
    stats.missed += 1;
    day.missed += 1;
  }
  let quietMinutes = 0;
  if (patch.mutedMin) {
    const m = mins(patch.mutedMin);
    stats.mutedMin += m;
    day.mutedMin += m;
    quietMinutes += m;
  }
  if (patch.focusMin) {
    const m = mins(patch.focusMin);
    stats.focusMin += m;
    day.focusMin += m;
    quietMinutes += m;
  }
  if (quietMinutes > 0) {
    const wd = new Date(ts).getDay();
    stats.byWeekday[wd] = (stats.byWeekday[wd] || 0) + quietMinutes;
  }
  if (patch.scheduleId) {
    const id = String(patch.scheduleId);
    if (!stats.bySchedule[id]) {
      stats.bySchedule[id] = {
        name: String(patch.scheduleName || '日程').slice(0, 24),
        done: 0,
        catchUps: 0,
        skipped: 0,
        missed: 0,
        mutedMin: 0,
      };
    }
    const item = stats.bySchedule[id];
    if (patch.scheduleName) item.name = String(patch.scheduleName).slice(0, 24);
    if (patch.done) item.done += 1;
    if (patch.catchUp) item.catchUps += 1;
    if (patch.skipped) item.skipped += 1;
    if (patch.missed) item.missed += 1;
    if (patch.mutedMin) item.mutedMin += mins(patch.mutedMin);
  }
  const dayKeys = Object.keys(stats.days).sort();
  while (dayKeys.length > 60) delete stats.days[dayKeys.shift()];
  const schedKeys = Object.keys(stats.bySchedule);
  while (schedKeys.length > 80) delete stats.bySchedule[schedKeys.shift()];
}

/* ------------------------------------------------------------------ */
/* Keep-awake blocker + audio helpers                                  */
/* ------------------------------------------------------------------ */

function stopPowerBlocker() {
  if (powerBlockerId === null) return;
  try {
    if (powerSaveBlocker.isStarted(powerBlockerId)) powerSaveBlocker.stop(powerBlockerId);
  } catch (_) {
    /* ignore */
  }
  powerBlockerId = null;
}

function startPowerBlocker() {
  stopPowerBlocker();
  try {
    powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    return powerSaveBlocker.isStarted(powerBlockerId);
  } catch (error) {
    console.error('[awake]', error);
    powerBlockerId = null;
    return false;
  }
}

async function restoreAudioTo(base) {
  const res = base
    ? await runHelper(['restore', String(base.volume), base.muted ? '1' : '0'])
    : await runHelper(['unmute']);
  if (res.ok) applyAudioResult(res);
  else await refreshAudio();
  return res;
}

/* ------------------------------------------------------------------ */
/* Pending baseline restore                                            */
/* ------------------------------------------------------------------ */
// A restore that fails (audio endpoint not ready right after boot/wake, driver
// hiccup, helper timeout) must never throw the baseline away. It is persisted
// as pendingRestore and retried with backoff, including after the next launch.

const PENDING_RETRY_STEPS_MS = [1500, 3000, 6000, 12000, 30000, 60000];

function pendingRetryDelay(attempts) {
  const index = Math.max(0, Math.min(PENDING_RETRY_STEPS_MS.length - 1, (Number(attempts) || 0)));
  return PENDING_RETRY_STEPS_MS[index];
}

function setPendingRestore(base, label, now = Date.now()) {
  if (!base || !Number.isFinite(Number(base.volume))) return null;
  state.pendingRestore = {
    volume: Math.max(0, Math.min(100, Math.round(Number(base.volume)))),
    muted: Boolean(base.muted),
    label: String(label || '声音会话').slice(0, 40),
    since: now,
    attempts: 0,
    nextRetryAt: now + PENDING_RETRY_STEPS_MS[0],
  };
  return state.pendingRestore;
}

async function tryRestoreBaseline(base) {
  const res = await runHelper(['restore', String(base.volume), base.muted ? '1' : '0']);
  if (res.ok) applyAudioResult(res);
  else await refreshAudio();
  return res;
}

async function retryPendingRestore(now) {
  const pending = state.pendingRestore;
  if (!pending) return false;
  if (Number.isFinite(pending.nextRetryAt) && pending.nextRetryAt > now) return false;
  const res = await tryRestoreBaseline(pending);
  if (res.ok) {
    state.pendingRestore = null;
    const tail = pending.muted ? `保持静音（音量 ${pending.volume}%）` : `系统音量已恢复为 ${pending.volume}%`;
    notify('已恢复原状', `「${pending.label}」的声音已恢复，${tail}。`, { force: false });
  } else {
    pending.attempts = Math.min(999, (Number(pending.attempts) || 0) + 1);
    pending.nextRetryAt = now + pendingRetryDelay(pending.attempts);
  }
  return true;
}

function clampMinutes(value, min, max) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/* ------------------------------------------------------------------ */
/* Quick timers: ad-hoc mute sessions, delayed actions, restore-all    */
/* ------------------------------------------------------------------ */

async function startQuickMute({ minutes, endAt, label } = {}) {
  const now = Date.now();
  let end;
  if (Number.isFinite(Number(endAt))) {
    end = Math.round(Number(endAt));
    if (end <= now + 5000 || end > now + 24 * 3600000) {
      return { ok: false, error: '结束时刻需在接下来 24 小时内。' };
    }
  } else {
    const m = clampMinutes(minutes, 1, 1440);
    if (m === null) return { ok: false, error: '临时静音时长需在 1 分钟到 24 小时之间。' };
    end = now + m * 60000;
  }
  const current = await runHelper(['status']);
  if (!current.ok) return { ok: false, error: current.error || '无法读取当前声音状态。' };
  applyAudioResult(current);
  const before = { muted: Boolean(current.muted), volume: Math.round(Number(current.volume) || 0) };
  const res = await runHelper(['mute']);
  if (!res.ok) return { ok: false, error: res.error || '静音失败。' };
  applyAudioResult(res);
  state.pendingRestore = null;
  if (state.sessions.length === 0) state.baseline = before;
  const session = {
    id: crypto.randomUUID(),
    scheduleId: null,
    origin: 'quick',
    label: String(label || '临时静音').slice(0, 24),
    action: 'mute',
    volume: 30,
    startedAt: now,
    endAt: end,
  };
  state.sessions.push(session);
  recordStat(now, { mutedMin: Math.max(1, Math.round((end - now) / 60000)) });
  return { ok: true, session, message: `已静音，将在${formatEndClock(end)}自动恢复。` };
}

async function extendLatestSession(minutes) {
  const m = clampMinutes(minutes, 1, 240);
  if (m === null) return { ok: false, error: '延长时长需在 1 分钟到 4 小时之间。' };
  if (state.sessions.length === 0) return { ok: false, error: '当前没有进行中的声音会话。' };
  const latest = state.sessions.slice().sort((a, b) => b.startedAt - a.startedAt)[0];
  latest.endAt += m * 60000;
  recordStat(Date.now(), { mutedMin: m });
  return { ok: true, session: latest, message: `已延长 ${m} 分钟，将在${formatEndClock(latest.endAt)}恢复。` };
}

async function restoreAllNow() {
  let acted = false;
  let failure = null;
  if (state.focus) {
    const f = state.focus;
    if (f.phase === 'focus') {
      const elapsed = Math.max(1, Math.round((Math.min(Date.now(), f.phaseEndAt) - f.phaseStartedAt) / 60000));
      recordStat(f.phaseStartedAt, { focusMin: elapsed });
    }
    const res = await restoreAudioTo(f.baseline);
    state.focus = null;
    acted = true;
    if (!res.ok) {
      setPendingRestore(f.baseline, f.label || '专注循环');
      failure = res.error || '未知错误';
    }
  }
  if (state.sessions.length > 0) {
    const base = state.baseline;
    const label = (state.sessions.slice().sort((a, b) => b.startedAt - a.startedAt)[0] || {}).label || '声音会话';
    const res = await tryRestoreBaseline(base);
    state.sessions = [];
    state.baseline = null;
    acted = true;
    if (res.ok) {
      if (state.pendingRestore && state.pendingRestore.label === label) state.pendingRestore = null;
    } else {
      setPendingRestore(base, label);
      failure = res.error || '未知错误';
    }
  }
  if (state.pendingRestore) {
    const pending = state.pendingRestore;
    if (!failure) {
      const res = await tryRestoreBaseline(pending);
      if (res.ok) {
        state.pendingRestore = null;
        acted = true;
      } else {
        failure = res.error || '未知错误';
      }
    }
    if (state.pendingRestore) {
      pending.attempts = Math.min(999, (Number(pending.attempts) || 0) + 1);
      pending.nextRetryAt = Date.now() + pendingRetryDelay(pending.attempts);
    }
  }
  if (!acted && audio.ok && audio.muted) {
    const res = await runHelper(['unmute']);
    if (res.ok) {
      applyAudioResult(res);
      acted = true;
    } else {
      failure = failure || res.error || '未知错误';
    }
  }
  if (failure) {
    notify('恢复声音失败', `恢复原状失败：${failure}。静刻会自动重试。`, { force: false });
    return { ok: false, error: `恢复原状失败：${failure}` };
  }
  return { ok: acted, message: acted ? '已结束进行中的声音状态并恢复。' : '当前没有需要恢复的声音状态。' };
}

function addQuickDelay({ action, minutes }) {
  if (!['lock', 'displayOff', 'sleep'].includes(action)) return { ok: false, error: '不支持的延迟操作。' };
  const m = clampMinutes(minutes, 1, 720);
  if (m === null) return { ok: false, error: '延迟时间需在 1 分钟到 12 小时之间。' };
  if (state.timers.length >= 20) return { ok: false, error: '待执行的快捷操作太多了，请先取消一些。' };
  const now = Date.now();
  const timer = {
    id: crypto.randomUUID(),
    action,
    runAt: now + m * 60000,
    label: `${m} 分钟后${TRAY_ACTION_LABELS[action]}`,
    createdAt: now,
  };
  state.timers.push(timer);
  return { ok: true, timer, message: `已安排：${timer.label}（${formatEndClock(timer.runAt)}）。` };
}

async function processDueTimers(now) {
  if (state.timers.length === 0) return false;
  const due = state.timers.filter((t) => t.runAt <= now).sort((a, b) => a.runAt - b.runAt);
  if (due.length === 0) return false;
  for (const timer of due) {
    state.timers = state.timers.filter((t) => t.id !== timer.id);
    if (now - timer.runAt <= INSTANT_GRACE_MS) {
      const res = await executeEffect(timer.action, 30);
      if (res.ok) {
        recordStat(now, { done: true });
        notify(`已执行 · ${timer.label}`, `快捷操作「${timer.label}」已到点执行。`, { force: false });
      } else {
        notify('快捷操作执行失败', `「${timer.label}」执行失败：${res.error || '未知错误'}`, { force: false });
      }
    } else {
      recordStat(now, { skipped: true });
      notify('已跳过过期快捷操作', `错过了「${timer.label}」（休眠或关闭期间到点），已跳过。`, { force: false });
    }
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Focus cycle (pomodoro-style mute/rest loop)                         */
/* ------------------------------------------------------------------ */

async function startFocus({ focusMin, breakMin, cycles } = {}) {
  if (state.focus) return { ok: false, error: '已有一个专注循环在进行，请先结束当前循环。' };
  const fm = clampMinutes(focusMin, 5, 180);
  const bm = clampMinutes(breakMin, 1, 60);
  const cy = clampMinutes(cycles, 1, 12);
  if (fm === null || bm === null || cy === null) return { ok: false, error: '专注循环参数不正确。' };
  const current = await runHelper(['status']);
  if (!current.ok) return { ok: false, error: current.error || '无法读取当前声音状态。' };
  applyAudioResult(current);
  const baseline = { muted: Boolean(current.muted), volume: Math.round(Number(current.volume) || 0) };
  const res = await runHelper(['mute']);
  if (!res.ok) return { ok: false, error: res.error || '静音失败。' };
  applyAudioResult(res);
  state.pendingRestore = null;
  const now = Date.now();
  state.focus = {
    id: crypto.randomUUID(),
    label: '专注循环',
    phase: 'focus',
    cycle: 1,
    cycles: cy,
    focusMin: fm,
    breakMin: bm,
    phaseStartedAt: now,
    phaseEndAt: now + fm * 60000,
    startedAt: now,
    baseline,
  };
  return { ok: true, focus: state.focus, message: `专注开始：静音 ${fm} 分钟，休息 ${bm} 分钟，共 ${cy} 轮。` };
}

async function advanceFocus(now) {
  let changed = false;
  let guard = 0;
  while (state.focus && state.focus.phaseEndAt <= now && guard < 50) {
    guard += 1;
    changed = true;
    const f = state.focus;
    if (f.phase === 'focus') {
      const mins = Math.max(1, Math.round((f.phaseEndAt - f.phaseStartedAt) / 60000));
      recordStat(f.phaseStartedAt, { focusMin: mins });
      if (f.cycle >= f.cycles) {
        await restoreAudioTo(f.baseline);
        state.focus = null;
        notify('专注循环完成', `已完成 ${f.cycles} 轮专注（每轮 ${f.focusMin} 分钟），声音已恢复原状。`, { force: false });
        break;
      }
      await restoreAudioTo(f.baseline);
      f.phase = 'break';
      f.phaseStartedAt = now;
      f.phaseEndAt = now + f.breakMin * 60000;
      notify('休息一下', `第 ${f.cycle}/${f.cycles} 轮专注结束，休息 ${f.breakMin} 分钟，将在${formatEndClock(f.phaseEndAt)}开始下一轮。`, { force: false });
    } else {
      if (f.cycle >= f.cycles) {
        await restoreAudioTo(f.baseline);
        state.focus = null;
        break;
      }
      f.cycle += 1;
      f.phase = 'focus';
      f.phaseStartedAt = now;
      f.phaseEndAt = now + f.focusMin * 60000;
      const res = await runHelper(['mute']);
      if (res.ok) applyAudioResult(res);
      notify(`专注开始 · 第 ${f.cycle}/${f.cycles} 轮`, `接下来 ${f.focusMin} 分钟保持静音，将在${formatEndClock(f.phaseEndAt)}进入休息。`, { force: false });
    }
  }
  return changed;
}

function extendFocus(minutes) {
  const m = clampMinutes(minutes, 1, 60);
  if (m === null) return { ok: false, error: '延长时间需在 1–60 分钟之间。' };
  if (!state.focus) return { ok: false, error: '当前没有进行中的专注循环。' };
  if (state.focus.phase !== 'focus') return { ok: false, error: '休息阶段不需要延长，下一轮会按时开始。' };
  state.focus.phaseEndAt += m * 60000;
  return { ok: true, focus: state.focus, message: `已延长 ${m} 分钟，本轮专注将持续到${formatEndClock(state.focus.phaseEndAt)}。` };
}

async function stopFocus() {
  if (!state.focus) return { ok: false, error: '当前没有进行中的专注循环。' };
  const f = state.focus;
  if (f.phase === 'focus') {
    const elapsed = Math.max(1, Math.round((Math.min(Date.now(), f.phaseEndAt) - f.phaseStartedAt) / 60000));
    recordStat(f.phaseStartedAt, { focusMin: elapsed });
  }
  await restoreAudioTo(f.baseline);
  state.focus = null;
  notify('专注循环已结束', '已结束专注循环并恢复之前的声音状态。', { force: false });
  return { ok: true, message: '已结束专注循环并恢复声音。' };
}

/* ------------------------------------------------------------------ */
/* Keep-awake schedules                                                */
/* ------------------------------------------------------------------ */

async function startAwakeForSchedule(schedule, { sessionEndAt = null } = {}) {
  const now = Date.now();
  const endAt = sessionEndAt && sessionEndAt > now ? sessionEndAt : now + schedule.durationMin * 60000;
  startPowerBlocker();
  state.awakeSession = {
    id: crypto.randomUUID(),
    scheduleId: schedule.id || null,
    label: schedule.name,
    startedAt: now,
    endAt,
    afterAction: AFTER_ACTIONS_SET.has(schedule.afterAction) ? schedule.afterAction : 'none',
  };
  return { ok: true, awakeEndAt: endAt };
}

async function expireAwakeSession(now) {
  const aw = state.awakeSession;
  if (!aw || aw.endAt > now) return false;
  state.awakeSession = null;
  stopPowerBlocker();
  const after = AFTER_ACTIONS_SET.has(aw.afterAction) ? aw.afterAction : 'none';
  if (after === 'lock') await runHelper(['lock']);
  else if (after === 'displayOff') await runHelper(['display-off']);
  else if (after === 'sleep') await runHelper(['sleep']);
  notify('保持唤醒结束', `「${aw.label}」的保持唤醒时段已结束${AWAKE_FOLLOW_TEXT[after] || ''}。`, { force: false });
  return true;
}

function resumeAwakeBlocker() {
  if (state.awakeSession && state.awakeSession.endAt > Date.now()) startPowerBlocker();
}

/* ------------------------------------------------------------------ */
/* Company workday overrides                                           */
/* ------------------------------------------------------------------ */

function applyWorkdayOverridesAndRecompute() {
  setWorkdayOverrides(state.workdayOverrides);
  const now = new Date();
  for (const schedule of state.schedules) {
    if (!schedule.enabled) {
      schedule.nextRunAt = null;
      continue;
    }
    const next = computeNextRun(schedule, now);
    if (next === null && schedule.repeat.type === 'once') {
      schedule.enabled = false;
      schedule.nextRunAt = null;
      schedule.lastStatus = 'skipped';
      schedule.lastError = null;
    } else {
      schedule.nextRunAt = next;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Reminders (5 minutes before start / restore / meeting)              */
/* ------------------------------------------------------------------ */

function checkReminders(now) {
  if (!state.settings.reminders) return;
  const leadEnd = now + REMIND_LEAD_MS;
  const once = (key, title, body) => {
    if (remindedKeys.has(key)) return;
    remindedKeys.add(key);
    notify(title, body, { force: false });
  };
  for (const s of state.schedules) {
    if (!s.enabled || typeof s.nextRunAt !== 'number') continue;
    if (s.nextRunAt > now && s.nextRunAt <= leadEnd) {
      once(
        `sched:${s.id}:${s.nextRunAt}`,
        `即将开始 · ${s.name}`,
        `「${s.name}」将在${formatEndClock(s.nextRunAt)}（约 ${Math.max(1, Math.ceil((s.nextRunAt - now) / 60000))} 分钟后）自动执行。`
      );
    }
  }
  for (const session of state.sessions) {
    if (typeof session.endAt === 'number' && session.endAt > now && session.endAt <= leadEnd) {
      once(
        `session:${session.id}:${session.endAt}`,
        `即将恢复 · ${session.label}`,
        `「${session.label}」将在${formatEndClock(session.endAt)}自动恢复声音，打开静刻可延长 10 分钟或立即恢复。`
      );
    }
  }
  const f = state.focus;
  if (f && f.phaseEndAt > now && f.phaseEndAt <= leadEnd) {
    once(
      `focus:${f.id}:${f.phaseEndAt}`,
      f.phase === 'focus' ? '专注即将结束' : '休息即将结束',
      f.phase === 'focus'
        ? `第 ${f.cycle}/${f.cycles} 轮专注将在${formatEndClock(f.phaseEndAt)}结束，随后休息 ${f.breakMin} 分钟。`
        : `休息将在${formatEndClock(f.phaseEndAt)}结束，随后开始第 ${f.cycle + 1}/${f.cycles} 轮专注。`
    );
  }
  for (const ev of state.ics.events || []) {
    if (ev.startAt > now && ev.startAt <= leadEnd) {
      once(
        `meeting:${ev.uid}:${ev.startAt}`,
        `会议即将开始 · ${ev.title}`,
        `将在${formatEndClock(ev.startAt)}开始（约 ${Math.max(1, Math.ceil((ev.startAt - now) / 60000))} 分钟后），打开静刻可一键静音至会议结束。`
      );
    }
  }
}

function normalizeLoadedSchedule(raw) {
  const normalized = normalizeScheduleInput(raw, { allowPastDate: true });
  if (!normalized.ok) return null;
  const lastRunAt = Number.isFinite(raw.lastRunAt) ? raw.lastRunAt : null;
  let lastStatus = typeof raw.lastStatus === 'string' ? raw.lastStatus : null;
  if (!['done', 'missed', 'skipped', 'error'].includes(lastStatus)) lastStatus = null;
  const schedule = {
    ...normalized.value,
    id: typeof raw.id === 'string' && raw.id ? raw.id : crypto.randomUUID(),
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    lastRunAt,
    lastStatus,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    nextRunAt: null,
  };
  let handled = Number.isFinite(raw.lastHandledOccurrence) ? raw.lastHandledOccurrence : null;
  if (handled === null && lastRunAt !== null) {
    // Migrate 1.0.0 data: infer which occurrence the last run belonged to, so
    // upgrading never re-applies an occurrence that already ran.
    handled = findPreviousOccurrence(schedule, new Date(lastRunAt));
  }
  schedule.lastHandledOccurrence = handled;
  schedule.afterAction = AFTER_ACTIONS_SET.has(raw.afterAction) ? raw.afterAction : 'none';
  schedule.skipDates = Array.isArray(raw.skipDates)
    ? Array.from(new Set(raw.skipDates.filter((key) => parseDateKey(key)))).sort().slice(-40)
    : [];
  schedule.pausedUntil = Number.isFinite(raw.pausedUntil) && raw.pausedUntil > 0 ? Math.round(raw.pausedUntil) : null;
  return schedule;
}

const AFTER_ACTIONS_SET = new Set(['none', 'lock', 'displayOff', 'sleep']);

function initState() {
  store = new Store(path.join(app.getPath('userData'), 'quietime-data.json'));
  const loaded = store.load();
  state = {
    ...defaultState(),
    ...loaded,
    settings: { ...DEFAULT_SETTINGS, ...loaded.settings },
    stats: { ...defaultStats(), ...loaded.stats },
    meta: { trayHintShown: false, ...loaded.meta },
  };
  state.sessions = Array.isArray(loaded.sessions) ? loaded.sessions : [];
  state.timers = Array.isArray(loaded.timers) ? loaded.timers : [];
  state.focus = loaded.focus || null;
  state.awakeSession = loaded.awakeSession || null;
  // If the keep-awake window already ended while the app was closed, drop it
  // without firing its follow-up action (never put the PC to sleep on boot).
  if (state.awakeSession && state.awakeSession.endAt <= Date.now()) state.awakeSession = null;
  state.stopwatch = loaded.stopwatch || { running: false, startedAt: 0, elapsedMs: 0 };
  state.countdown = loaded.countdown || { running: false, endAt: 0, remainingMs: 0, totalMs: 0, finishedAt: 0 };
  // A countdown that ran out while the app was closed finishes quietly on launch
  // and leaves its "time up" bubble until the user resets it.
  if (state.countdown.running && state.countdown.endAt && state.countdown.endAt <= Date.now()) {
    state.countdown.running = false;
    state.countdown.endAt = 0;
    state.countdown.remainingMs = 0;
    state.countdown.finishedAt = Date.now();
  }
  state.baseline = loaded.baseline || null;
  state.pendingRestore = loaded.pendingRestore || null;
  // A restore that was still pending when the app last exited gets an
  // immediate attempt on this launch (even if its backoff was in the future).
  if (state.pendingRestore) state.pendingRestore.nextRetryAt = 0;
  state.ics = loaded.ics || { fileName: null, importedAt: 0, events: [] };
  state.workdayOverrides = loaded.workdayOverrides || { off: [], work: [] };
  setWorkdayOverrides(state.workdayOverrides);
  if (state.sessions.length === 0) state.baseline = null;
  startupReport = null;

  const now = new Date();
  state.schedules = (loaded.schedules || []).map(normalizeLoadedSchedule).filter(Boolean);

  // nextRunAt is only the next *future* start (used by the countdown / timer).
  // Occurrences that already started are reconciled by tick()/syncScheduleOccurrence,
  // which also decides whether an in-progress restore window must be caught up.
  for (const s of state.schedules) {
    s.nextRunAt = s.enabled ? computeNextRun(s, now) : null;
  }
  store.save(state);
}

function nextUpcoming() {
  const now = Date.now();
  const upcoming = state.schedules
    .filter((s) => s.enabled && typeof s.nextRunAt === 'number' && s.nextRunAt > now - START_GRACE_MS)
    .sort((a, b) => a.nextRunAt - b.nextRunAt);
  return upcoming[0] || null;
}

/* ------------------------------------------------------------------ */
/* Audio + action execution                                            */
/* ------------------------------------------------------------------ */

function applyAudioResult(res) {
  if (res && res.ok && typeof res.muted === 'boolean') {
    const next = {
      ok: true,
      muted: Boolean(res.muted),
      volume: Math.max(0, Math.min(100, Math.round(Number(res.volume) || 0))),
      updatedAt: Date.now(),
      error: null,
    };
    const changed = next.muted !== audio.muted || next.volume !== audio.volume || !audio.ok;
    audio = next;
    return changed;
  }
  if (res && res.ok === false) {
    const next = { ...audio, ok: false, error: res.error || '音频服务暂时不可用', updatedAt: Date.now() };
    const changed = audio.ok !== false || audio.error !== next.error;
    audio = next;
    return changed;
  }
  return false;
}

async function refreshAudio() {
  const res = await runHelper(['status']);
  const changed = applyAudioResult(res);
  if (changed) broadcast();
  return audio;
}

async function executeEffect(action, volume) {
  let res;
  if (action === 'mute') res = await runHelper(['mute']);
  else if (action === 'unmute') res = await runHelper(['unmute']);
  else if (action === 'volume') res = await runHelper(['set', String(volume)]);
  else if (action === 'lock') res = await runHelper(['lock']);
  else if (action === 'displayOff') res = await runHelper(['display-off']);
  else if (action === 'sleep') res = await runHelper(['sleep']);
  else if (action === 'noop') res = { ok: true };
  else res = { ok: false, error: '不支持的操作。' };

  if (res.ok && action !== 'noop' && action !== 'unmute' && ACTIONS[action] && ACTIONS[action].audio) {
    applyAudioResult(res);
  }
  // `unmute` still returns audio fields, so handle it explicitly.
  if (res.ok && action === 'unmute') applyAudioResult(res);
  return res;
}

/**
 * Apply a schedule's effect. When the schedule asks for restoration, capture the
 * audio state before the first active session and queue an expiry entry.
 */
async function startEffectForSchedule(schedule, { sessionEndAt = null } = {}) {
  const meta = ACTIONS[schedule.action] || {};
  const usesRestore = Boolean(meta.restore && schedule.restore && schedule.durationMin);
  let before = null;

  if (usesRestore) {
    const current = await runHelper(['status']);
    if (!current.ok) return { ok: false, error: current.error || '无法读取当前的声音状态。' };
    applyAudioResult(current);
    before = { muted: Boolean(current.muted), volume: Math.round(Number(current.volume) || 0) };
  }

  const res = await executeEffect(schedule.action, schedule.volume);
  if (!res.ok) return res;
  if (schedule.action === 'mute' || schedule.action === 'unmute' || schedule.action === 'volume') {
    state.pendingRestore = null;
  }

  let endAt = null;
  if (usesRestore) {
    const now = Date.now();
    if (state.sessions.length === 0) state.baseline = before;
    endAt = sessionEndAt && sessionEndAt > now ? sessionEndAt : now + schedule.durationMin * 60000;
    state.sessions.push({
      id: crypto.randomUUID(),
      scheduleId: schedule.id || null,
      label: schedule.name,
      action: schedule.action,
      volume: schedule.volume,
      startedAt: now,
      endAt,
    });
  }
  return { ...res, sessionEndAt: endAt };
}

async function expireDueSessions(now) {
  let changed = false;
  let guard = 0;
  while (guard < 200) {
    guard += 1;
    const due = state.sessions.filter((s) => s.endAt <= now).sort((a, b) => a.endAt - b.endAt);
    if (due.length === 0) break;
    const session = due[0];
    state.sessions = state.sessions.filter((s) => s.id !== session.id);
    changed = true;

    if (state.sessions.length === 0) {
      // Last active session ended: restore the state captured before the first one.
      const base = state.baseline;
      state.baseline = null;
      let restored = false;
      if (base) {
        let res = await tryRestoreBaseline(base);
        if (!res.ok) {
          // One quick retry covers transient helper/device hiccups before we fall back to backoff.
          await new Promise((resolve) => setTimeout(resolve, 700));
          res = await tryRestoreBaseline(base);
        }
        if (res.ok) {
          restored = true;
          if (state.pendingRestore && state.pendingRestore.label === session.label) state.pendingRestore = null;
        } else {
          // Never drop the baseline: keep retrying (and across restarts) until the audio returns.
          setPendingRestore(base, session.label, now);
          notify(
            '恢复声音失败',
            `「${session.label}」已结束，但恢复原状失败：${res.error || '未知错误'}。静刻会自动重试，也可在首页点「立即恢复声音」。`,
            { force: false }
          );
        }
      }
      if (restored) {
        const tail = base.muted ? `保持静音（音量 ${base.volume}%）` : `系统音量已恢复为 ${base.volume}%`;
        notify('已恢复原状', `「${session.label}」已结束，${tail}。`, { force: false });
      }
    } else {
      // Other sessions are still active: the latest one defines the audible state.
      const latest = state.sessions.slice().sort((a, b) => b.startedAt - a.startedAt)[0];
      const res = await executeEffect(latest.action, latest.volume);
      if (!res.ok) {
        notify('保持日程状态失败', `「${latest.label}」仍在进行，但重新应用其设置失败：${res.error || '未知错误'}`, {
          force: false,
        });
      }
    }
  }
  return changed;
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

function notificationIcon() {
  try {
    return nativeImage.createFromPath(assetPath('icon.png'));
  } catch (_) {
    return undefined;
  }
}

function notify(title, body, { force = false } = {}) {
  if (!force && !(state && state.settings.notifications)) return { ok: true, skipped: true };
  try {
    // Windows: a tray balloon is rendered as a native toast tied to our own tray
    // icon, so it works without claiming an AppUserModelID (which made Explorer
    // fall back to the generic Electron icon for the taskbar button).
    if (process.platform === 'win32' && tray && !tray.isDestroyed()) {
      tray.displayBalloon({
        title,
        content: body,
        icon: notificationIcon(),
        noSound: true,
        respectQuietTime: true,
        timeoutType: 'default',
      });
      return { ok: true };
    }
    if (!Notification.isSupported()) return { ok: false, error: '当前系统不支持桌面通知。' };
    const notification = new Notification({ title, body, silent: true, icon: notificationIcon() });
    notification.on('click', () => showWindow());
    notification.show();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : '发送通知失败。' };
  }
}

function notifyScheduleDone(schedule, sessionEndAt, { catchUp = false, usesRestore = false } = {}) {
  const name = schedule.name;
  const endText = sessionEndAt ? formatEndClock(sessionEndAt) : '';
  const tail = endText ? `，将在${endText}自动恢复` : '';
  const after = AFTER_ACTIONS_SET.has(schedule.afterAction) ? schedule.afterAction : 'none';
  const awakeTail = endText ? `${formatEndClock(sessionEndAt)}结束${AWAKE_FOLLOW_TEXT[after]}` : '';

  if (schedule.action === 'awake') {
    return notify(
      catchUp ? `已补执行 · 保持唤醒 · ${name}` : `保持唤醒 · ${name}`,
      catchUp
        ? `「${name}」的保持唤醒时段仍在进行，电脑将保持唤醒到${awakeTail}。`
        : `电脑将保持唤醒到${awakeTail}。`,
      { force: false }
    );
  }

  if (catchUp) {
    // The occurrence had already started before we could act (boot / wake / late).
    switch (schedule.action) {
      case 'mute':
        return notify(
          `已补执行 · ${name}`,
          usesRestore
            ? `「${name}」的静音时段仍在进行，已立即静音${tail}。`
            : `「${name}」已补执行，系统声音已静音。`,
          { force: false }
        );
      case 'volume':
        return notify(
          `已补执行 · ${name}`,
          usesRestore
            ? `「${name}」的生效时段仍在进行，已立即把音量调至 ${schedule.volume}%${tail}。`
            : `「${name}」已补执行，系统音量已调至 ${schedule.volume}%。`,
          { force: false }
        );
      case 'unmute':
        return notify(`已补执行 · ${name}`, `「${name}」已补执行，系统声音已取消静音。`, { force: false });
      default:
        break;
    }
  }

  switch (schedule.action) {
    case 'mute':
      return notify(
        `已静音 · ${name}`,
        sessionEndAt ? `系统声音已静音，将在${endText}自动恢复。` : '系统声音已静音。',
        { force: false }
      );
    case 'unmute':
      return notify(`已取消静音 · ${name}`, '系统声音已经恢复。', { force: false });
    case 'volume':
      return notify(
        `音量已调至 ${schedule.volume}% · ${name}`,
        sessionEndAt ? `将在${endText}恢复为原来的音量。` : '系统音量已按日程调整。',
        { force: false }
      );
    case 'lock':
      return notify(`正在锁定屏幕 · ${name}`, '电脑即将进入锁屏状态。', { force: false });
    case 'displayOff':
      return notify(`正在关闭显示器 · ${name}`, '显示器即将关闭，移动鼠标即可唤醒。', { force: false });
    case 'sleep':
      return notify(`正在进入睡眠 · ${name}`, '电脑即将进入睡眠状态。', { force: false });
    default:
      return { ok: true };
  }
}

/* ------------------------------------------------------------------ */
/* Scheduler                                                           */
/* ------------------------------------------------------------------ */

function isDisruptiveAction(action) {
  return action === 'lock' || action === 'displayOff' || action === 'sleep';
}

/**
 * Reconcile one schedule against the real clock.
 *
 * For the latest occurrence that already started (prev):
 *  - restore-type (mute/volume + restore): if now is still before its original
 *    restore time, apply it now and let the session end at that original time.
 *    This is what makes "PC was off at 22:30, booted at 02:00" mute immediately
 *    and still restore at 07:00.
 *  - disruptive instant actions (lock / display off / sleep): only when on time
 *    (5 s tolerance), never minutes after boot.
 *  - other sound actions: within a 10-minute grace period.
 * Every occurrence is marked handled before acting, so it can never run twice.
 */
async function syncScheduleOccurrence(schedule, now) {
  let changed = false;

  if (!schedule.enabled) {
    if (schedule.nextRunAt !== null) {
      schedule.nextRunAt = null;
      changed = true;
    }
    return changed;
  }

  if (!Number.isFinite(schedule.lastHandledOccurrence)) schedule.lastHandledOccurrence = null;
  const meta = ACTIONS[schedule.action] || {};
  const isOnce = schedule.repeat.type === 'once';
  const isAwake = schedule.action === 'awake';
  const prev = findPreviousOccurrence(schedule, now);
  const next = computeNextRun(schedule, new Date(now));

  if (prev !== null && schedule.lastHandledOccurrence !== prev) {
    const lateBy = Math.max(0, now - prev);
    const usesRestore = Boolean(meta.restore && schedule.restore && schedule.durationMin);
    const timedWindow = usesRestore || isAwake;
    const windowEnd = timedWindow ? prev + schedule.durationMin * 60000 : null;

    let shouldRun = false;
    if (timedWindow) shouldRun = now < windowEnd;
    else if (isDisruptiveAction(schedule.action)) shouldRun = lateBy <= INSTANT_GRACE_MS;
    else shouldRun = lateBy <= AUDIO_GRACE_MS;

    schedule.lastHandledOccurrence = prev;
    changed = true;

    if (shouldRun) {
      schedule.lastRunAt = now;
      const res = isAwake
        ? await startAwakeForSchedule(schedule, { sessionEndAt: windowEnd })
        : await startEffectForSchedule(schedule, { sessionEndAt: windowEnd });
      if (res.ok) {
        const catchUp = lateBy > 1500;
        schedule.lastStatus = 'done';
        schedule.lastError = null;
        const mutedMin = usesRestore ? Math.max(1, Math.round((res.sessionEndAt - now) / 60000)) : 0;
        recordStat(now, { done: true, catchUp, mutedMin, scheduleId: schedule.id, scheduleName: schedule.name });
        if (catchUp && startupReport) startupReport.done.push(schedule.name);
        notifyScheduleDone(schedule, isAwake ? res.awakeEndAt : res.sessionEndAt, { catchUp, usesRestore });
      } else {
        schedule.lastStatus = 'error';
        schedule.lastError = res.error || '执行失败';
        notify('日程执行失败', `「${schedule.name}」没有执行成功：${schedule.lastError}`, { force: false });
      }
    } else {
      schedule.lastStatus = isOnce ? 'missed' : 'skipped';
      schedule.lastError = null;
      recordStat(now, { missed: isOnce, skipped: !isOnce, scheduleId: schedule.id, scheduleName: schedule.name });
      if (startupReport) startupReport.skipped.push(schedule.name);
    }

    if (isOnce) schedule.enabled = false;
  } else if (isOnce && prev !== null) {
    // Consistent data has enabled=false here; repair anything imported from old builds.
    schedule.enabled = false;
    if (!schedule.lastStatus) schedule.lastStatus = 'done';
    changed = true;
  }

  // Keep skip history bounded: recent month plus any future skips.
  if (Array.isArray(schedule.skipDates) && schedule.skipDates.length > 0) {
    const keepFrom = formatDateKey(new Date(now - 30 * 86400000));
    const pruned = schedule.skipDates.filter((key) => key >= keepFrom).slice(-40);
    if (pruned.length !== schedule.skipDates.length) {
      schedule.skipDates = pruned;
      changed = true;
    }
  }

  const desiredNext = schedule.enabled && !(isOnce && prev !== null) ? next : null;
  if (schedule.nextRunAt !== desiredNext) {
    schedule.nextRunAt = desiredNext;
    changed = true;
  }
  return changed;
}

/* ------------------------------------------------------------------ */
/* Stopwatch / countdown + floating bubble                             */
/* ------------------------------------------------------------------ */

function stopwatchElapsedNow(sw = state.stopwatch, now = Date.now()) {
  if (!sw) return 0;
  const stored = Math.max(0, Number(sw.elapsedMs) || 0);
  return stored + (sw.running && sw.startedAt ? Math.max(0, now - sw.startedAt) : 0);
}

function countdownRemainingNow(cd = state.countdown, now = Date.now()) {
  if (!cd) return 0;
  if (cd.running && cd.endAt) return Math.max(0, cd.endAt - now);
  if (cd.finishedAt) return 0;
  return Math.max(0, Number(cd.remainingMs) || 0);
}

function hasActiveTask() {
  if (!state) return false;
  const sw = state.stopwatch || {};
  const cd = state.countdown || {};
  return Boolean(
    (state.sessions && state.sessions.length) ||
      state.focus ||
      state.pendingRestore ||
      state.awakeSession ||
      (state.timers && state.timers.length) ||
      sw.running ||
      (Number(sw.elapsedMs) || 0) > 0 ||
      cd.running ||
      (!cd.finishedAt && (Number(cd.remainingMs) || 0) > 0)
  );
}

function floatVisible() {
  if (!state || state.floatHidden) return false;
  const sw = state.stopwatch || {};
  const cd = state.countdown || {};
  const swActive = Boolean(sw.running || (Number(sw.elapsedMs) || 0) > 0);
  const cdActive = Boolean(cd.running || (Number(cd.remainingMs) || 0) > 0 || cd.finishedAt);
  return swActive || cdActive;
}

function stopwatchToggle() {
  const sw = state.stopwatch;
  const now = Date.now();
  if (sw.running) {
    sw.elapsedMs = stopwatchElapsedNow(sw, now);
    sw.startedAt = 0;
    sw.running = false;
  } else {
    sw.running = true;
    sw.startedAt = now;
    state.floatHidden = false;
  }
  commit();
}

function stopwatchReset() {
  state.stopwatch = { running: false, startedAt: 0, elapsedMs: 0 };
  state.floatHidden = false;
  commit();
}

function startCountdown(totalMs) {
  const ms = Math.round(Number(totalMs));
  if (!Number.isFinite(ms) || ms < 1000) return { ok: false, error: '请先设置至少 1 秒的倒计时时长。' };
  if (ms > 24 * 3600 * 1000) return { ok: false, error: '倒计时最长 24 小时。' };
  const now = Date.now();
  state.countdown = { running: true, endAt: now + ms, remainingMs: ms, totalMs: ms, finishedAt: 0 };
  state.floatHidden = false;
  commit();
  return { ok: true };
}

function countdownToggle() {
  const cd = state.countdown;
  const now = Date.now();
  if (cd.running) {
    const remaining = Math.max(0, cd.endAt - now);
    if (remaining <= 0) {
      cd.running = false;
      cd.endAt = 0;
      cd.remainingMs = 0;
      cd.finishedAt = now;
    } else {
      cd.remainingMs = remaining;
      cd.endAt = 0;
      cd.running = false;
    }
    commit();
  } else if (!cd.finishedAt && cd.remainingMs > 0) {
    cd.running = true;
    cd.endAt = now + cd.remainingMs;
    state.floatHidden = false;
    commit();
  }
}

function countdownReset() {
  state.countdown = { running: false, endAt: 0, remainingMs: 0, totalMs: 0, finishedAt: 0 };
  state.floatHidden = false;
  commit();
}

function floatMenuTemplate() {
  if (!state) return [];
  const sw = state.stopwatch || {};
  const cd = state.countdown || {};
  const swMs = stopwatchElapsedNow(sw);
  const swActive = Boolean(sw.running || swMs > 0);
  const cdFinished = Boolean(cd.finishedAt) && !cd.running;
  const cdRemaining = countdownRemainingNow(cd);
  const cdActive = Boolean(cd.running || cdRemaining > 0 || cdFinished);
  const run = (fn) => () => {
    enqueue(async () => {
      const res = fn();
      if (res && res.ok === false) notify('操作未完成', res.error || '操作失败', { force: false });
    }).catch((error) => console.error('[float:menu]', error));
  };
  const items = [];
  if (swActive) {
    items.push({ label: sw.running ? '暂停计时' : '继续计时', click: run(stopwatchToggle) });
    items.push({ label: '计时归零', click: run(stopwatchReset) });
  }
  if (cdActive) {
    if (swActive) items.push({ type: 'separator' });
    if (cdFinished) {
      if (cd.totalMs >= 1000) items.push({ label: '再来一次', click: run(() => startCountdown(cd.totalMs)) });
      items.push({ label: '清除倒计时', click: run(countdownReset) });
    } else {
      items.push({ label: cd.running ? '暂停倒计时' : '继续倒计时', click: run(countdownToggle) });
      items.push({ label: '重置倒计时', click: run(countdownReset) });
    }
  }
  if (items.length > 0) items.push({ type: 'separator' });
  items.push({
    label: '隐藏悬浮球',
    click: run(() => {
      state.floatHidden = true;
      commit();
      return { ok: true };
    }),
  });
  items.push({ label: '打开静刻', click: () => showWindow() });
  return items;
}

let floatDragTimer = null;
let floatDragOffset = null;

function stopFloatDrag() {
  if (floatDragTimer) {
    clearInterval(floatDragTimer);
    floatDragTimer = null;
  }
  floatDragOffset = null;
}

function handleFloatDrag(phase) {
  if (!floatWindow || floatWindow.isDestroyed()) {
    stopFloatDrag();
    return;
  }
  if (phase === 'start') {
    stopFloatDrag();
    const cursor = screen.getCursorScreenPoint();
    const [wx, wy] = floatWindow.getPosition();
    floatDragOffset = { x: cursor.x - wx, y: cursor.y - wy, startedAt: Date.now() };
    floatDragTimer = setInterval(() => {
      if (!floatWindow || floatWindow.isDestroyed() || !floatDragOffset) {
        stopFloatDrag();
        return;
      }
      if (Date.now() - floatDragOffset.startedAt > 30000) {
        stopFloatDrag();
        return;
      }
      const p = screen.getCursorScreenPoint();
      floatWindow.setBounds({
        x: Math.round(p.x - floatDragOffset.x),
        y: Math.round(p.y - floatDragOffset.y),
        width: 104,
        height: 104,
      });
    }, 16);
  } else if (phase === 'end') {
    stopFloatDrag();
  }
}

function settleCountdown(now = Date.now()) {
  const cd = state && state.countdown;
  if (!cd || !cd.running || !cd.endAt || now < cd.endAt) return false;
  cd.running = false;
  cd.endAt = 0;
  cd.remainingMs = 0;
  cd.finishedAt = now;
  return true;
}

function notifyCountdownDone() {
  notify('静刻 · 定时器', '倒计时结束。', { force: false });
}

function armCountdownTimer() {
  if (countdownTimer) {
    clearTimeout(countdownTimer);
    countdownTimer = null;
  }
  if (!state || !state.countdown || !state.countdown.running || !state.countdown.endAt) return;
  const delay = Math.max(20, Math.min(state.countdown.endAt - Date.now() + 20, 0x7ffffffe));
  countdownTimer = setTimeout(() => {
    countdownTimer = null;
    enqueue(async () => {
      if (settleCountdown(Date.now())) {
        commit();
        notifyCountdownDone();
      } else {
        armCountdownTimer();
      }
    }).catch((error) => {
      console.error('[countdown]', error);
      armCountdownTimer();
    });
  }, delay);
}

function ensureFloatWindow() {
  if (floatWindow && !floatWindow.isDestroyed()) return floatWindow;
  const area = screen.getPrimaryDisplay().workArea;
  const clampToArea = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));
  const x = lastFloatPos ? clampToArea(lastFloatPos.x, area.x - 60, area.x + area.width - 44) : area.x + area.width - 124;
  const y = lastFloatPos ? clampToArea(lastFloatPos.y, area.y - 60, area.y + area.height - 44) : area.y + area.height - 172;
  floatWindow = new BrowserWindow({
    width: 104,
    height: 104,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    title: '静刻计时',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  floatWindow.setAlwaysOnTop(true, 'screen-saver');
  floatWindow.setMenuBarVisibility(false);
  floatWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  floatWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  floatWindow.webContents.once('did-finish-load', () => {
    if (!floatWindow || floatWindow.isDestroyed()) return;
    sendFloatState();
    if (floatVisible()) floatWindow.showInactive();
  });
  floatWindow.on('closed', () => {
    stopFloatDrag();
    floatWindow = null;
  });
  floatWindow.loadFile(path.join(__dirname, '..', 'renderer', 'float.html'));
  return floatWindow;
}

function sendFloatState() {
  if (!floatWindow || floatWindow.isDestroyed() || floatWindow.webContents.isDestroyed()) return;
  floatWindow.webContents.send('float:state', publicState());
}

function updateFloatWindow() {
  if (!state) return;
  if (!floatVisible()) {
    stopFloatDrag();
    if (floatWindow && !floatWindow.isDestroyed()) {
      // Destroy rather than hide: an idle hidden window would keep a second
      // renderer process (~70 MB working set) alive for the whole session.
      const [x, y] = floatWindow.getPosition();
      lastFloatPos = { x, y };
      floatWindow.destroy();
      floatWindow = null;
    }
    return;
  }
  const win = ensureFloatWindow();
  if (!win.webContents.isLoading()) {
    sendFloatState();
    if (!win.isVisible()) win.showInactive();
  }
}

async function tick() {
  const now = Date.now();
  let changed = false;
  let countdownDone = false;

  if (settleCountdown(now)) {
    changed = true;
    countdownDone = true;
  }

  // Focus cycle transitions first (they may restore or mute audio), then the
  // regular restore sessions, keep-awake expiry and delayed quick actions.
  if (await retryPendingRestore(now)) changed = true;
  if (await advanceFocus(now)) changed = true;
  if (await expireDueSessions(now)) changed = true;
  if (await expireAwakeSession(now)) changed = true;
  if (await processDueTimers(now)) changed = true;

  for (const schedule of state.schedules.slice()) {
    if (await syncScheduleOccurrence(schedule, Date.now())) changed = true;
  }

  checkReminders(Date.now());

  if (startupReport) {
    const { done, skipped } = startupReport;
    startupReport = null;
    if (done.length > 0 || skipped.length > 0) {
      const parts = [];
      if (done.length > 0) parts.push(`已补执行 ${done.length} 个日程（${done.slice(0, 3).join('、')}）`);
      if (skipped.length > 0) parts.push(`已跳过 ${skipped.length} 个过期日程（${skipped.slice(0, 3).join('、')}）`);
      notify('启动检查', `${parts.join('；')}。`, { force: false });
    }
  }

  if (changed) {
    commit();
    if (countdownDone) notifyCountdownDone();
  } else {
    armScheduler();
  }
}

function requestTick() {
  if (tickQueued) return;
  tickQueued = true;
  enqueue(async () => {
    tickQueued = false;
    await tick();
  }).catch((error) => {
    tickQueued = false;
    console.error('[tick]', error);
    armScheduler();
  });
}

/**
 * Event-driven scheduler: one timer aimed at the next start or restore time
 * (capped at 60 s to notice manual clock/timezone changes). No polling loop when
 * nothing is due, so idle CPU stays at zero.
 */
function armScheduler() {
  if (tickTimer) {
    clearTimeout(tickTimer);
    tickTimer = null;
  }
  if (!state) return;

  let next = Infinity;
  for (const schedule of state.schedules) {
    if (schedule.enabled && typeof schedule.nextRunAt === 'number') next = Math.min(next, schedule.nextRunAt);
  }
  for (const session of state.sessions) {
    if (typeof session.endAt === 'number') next = Math.min(next, session.endAt);
  }
  for (const timer of state.timers) {
    if (typeof timer.runAt === 'number') next = Math.min(next, timer.runAt);
  }
  if (state.focus && typeof state.focus.phaseEndAt === 'number') {
    next = Math.min(next, state.focus.phaseEndAt);
  }
  if (state.awakeSession && typeof state.awakeSession.endAt === 'number') {
    next = Math.min(next, state.awakeSession.endAt);
  }
  if (state.pendingRestore && Number.isFinite(state.pendingRestore.nextRetryAt)) {
    next = Math.min(next, state.pendingRestore.nextRetryAt);
  }

  const now = Date.now();
  const delay = Number.isFinite(next) ? Math.max(25, Math.min(next - now + 25, 60000)) : 60000;
  tickTimer = setTimeout(() => {
    tickTimer = null;
    requestTick();
  }, delay);
}

/* ------------------------------------------------------------------ */
/* App icon, tray, window                                              */
/* ------------------------------------------------------------------ */

function trayImage(gray) {
  const base = gray ? 'tray-muted' : 'tray';
  try {
    const image = nativeImage.createEmpty();
    image.addRepresentation({
      scaleFactor: 1,
      width: 16,
      height: 16,
      buffer: fs.readFileSync(assetPath(`${base}-16.png`)),
    });
    image.addRepresentation({
      scaleFactor: 2,
      width: 16,
      height: 16,
      buffer: fs.readFileSync(assetPath(`${base}-32.png`)),
    });
    return image;
  } catch (_) {
    return nativeImage.createFromPath(assetPath(`${base}-32.png`));
  }
}

function refreshTray() {
  if (!tray || tray.isDestroyed() || !state) return;
  const next = nextUpcoming();
  const active = state.sessions.slice().sort((a, b) => a.endAt - b.endAt)[0] || null;
  const latestSession = state.sessions.slice().sort((a, b) => b.startedAt - a.startedAt)[0] || null;
  const focus = state.focus;
  const awake = state.awakeSession;
  const clockOf = (ts) => formatClock(new Date(ts).getHours(), new Date(ts).getMinutes());

  // Tray icon reflects whether any task is running: coloured when a session,
  // focus cycle, keep-awake, delayed action, stopwatch or countdown is active;
  // grey when the app is idle.
  tray.setImage(trayImage(!hasActiveTask()));

  let tooltip = APP_TITLE;
  if (focus) {
    tooltip += ` · ${focus.phase === 'focus' ? '专注中' : '休息中'} ${focus.cycle}/${focus.cycles} · 至 ${clockOf(focus.phaseEndAt)}`;
  } else if (state.pendingRestore) {
    tooltip += ' · 正在恢复声音';
  } else if (active) {
    tooltip += ` · 自动恢复 ${clockOf(active.endAt)}`;
  } else if (awake) {
    tooltip += ` · 保持唤醒至 ${clockOf(awake.endAt)}`;
  } else if (state.countdown && state.countdown.running && state.countdown.endAt) {
    tooltip += ` · 倒计时至 ${clockOf(state.countdown.endAt)}`;
  } else if (state.stopwatch && (state.stopwatch.running || state.stopwatch.elapsedMs > 0)) {
    tooltip += ' · 计时中';
  } else if (next) {
    tooltip += ` · 下次 ${formatClock(next.hour, next.minute)} ${next.name}`;
  } else {
    tooltip += ' · 还没有日程';
  }
  tray.setToolTip(tooltip);

  // Tray actions mutate state through the same serialized queue as IPC.
  const act = (fn) => () => {
    enqueue(async () => {
      const res = await fn();
      if (res && res.ok === false) notify('操作未完成', res.error || '操作失败', { force: false });
      commit();
    }).catch((error) => console.error('[tray:action]', error));
  };

  const template = [
    { label: '打开静刻', click: () => showWindow() },
    {
      label: audio.ok ? (audio.muted ? '取消静音' : '立即静音') : '音频服务不可用',
      enabled: Boolean(audio.ok),
      click: () => {
        enqueue(toggleMuteInternal).catch((error) => console.error('[tray:mute]', error));
      },
    },
    { type: 'separator' },
  ];

  if (focus) {
    template.push({
      label: `${focus.phase === 'focus' ? '专注中' : '休息中'} · 第 ${focus.cycle}/${focus.cycles} 轮 · 至 ${clockOf(focus.phaseEndAt)}`,
      enabled: false,
    });
    if (focus.phase === 'focus') {
      template.push({ label: '延长专注 5 分钟', click: act(async () => extendFocus(5)) });
    }
    template.push({ label: '结束专注并恢复', click: act(stopFocus) });
  } else if (latestSession) {
    template.push(
      { label: `${latestSession.label} · 至 ${clockOf(latestSession.endAt)} 恢复`, enabled: false },
      { label: '延长 10 分钟', click: act(() => extendLatestSession(10)) },
      { label: '立即恢复声音', click: act(restoreAllNow) }
    );
  } else {
    if (audio.ok && audio.muted) {
      template.push({ label: '立即恢复声音', click: act(restoreAllNow) });
    }
    template.push({ label: '临时静音 30 分钟', click: act(() => startQuickMute({ minutes: 30 })) });
  }
  if (awake) {
    template.push({ label: `保持唤醒至 ${clockOf(awake.endAt)} · ${awake.label}`, enabled: false });
  }
  if (state.timers.length > 0) {
    const pending = state.timers.slice().sort((a, b) => a.runAt - b.runAt)[0];
    template.push({ label: `待执行：${clockOf(pending.runAt)} ${pending.label}`, enabled: false });
  }

  template.push({ type: 'separator' });
  template.push({
    label: next ? `下一次：${formatClock(next.hour, next.minute)} · ${next.name}` : '还没有启用的日程',
    enabled: false,
  });
  if (active) {
    template.push({
      label: `自动恢复：${clockOf(active.endAt)} · ${active.label}`,
      enabled: false,
    });
  }
  template.push({ type: 'separator' }, { label: '退出静刻', click: () => quitApp() });

  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  try {
    tray = new Tray(trayImage(!hasActiveTask()));
    tray.setToolTip(APP_TITLE);
    tray.on('click', () => showWindow());
    tray.on('double-click', () => showWindow());
    tray.on('balloon-click', () => showWindow());
    refreshTray();
  } catch (error) {
    console.error('[tray] failed to create tray icon', error);
    tray = null;
  }
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function sendMaximized() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('window:maximized', mainWindow.isMaximized());
  }
}

function windowIconPath() {
  // A real .ico is the most reliable window/taskbar icon source on Windows.
  if (app.isPackaged) {
    const ico = path.join(process.resourcesPath, 'icon.ico');
    if (fs.existsSync(ico)) return ico;
    const png = path.join(process.resourcesPath, 'icon.png');
    if (fs.existsSync(png)) return png;
  }
  return assetPath('icon.png');
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * First launch: a comfortable 1080×720-ish window that leaves margins on the
 * current display. Later launches: the size the user last dragged to, clamped
 * to the primary display's work area. Position is always centered.
 */
function resolveWindowSize() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const maxW = Math.max(880, Math.floor(area.width) - 48);
  const maxH = Math.max(560, Math.floor(area.height) - 48);
  const minW = Math.min(1000, maxW);
  const minH = Math.min(620, maxH);
  const saved = state && state.windowSize;

  let width;
  let height;
  if (saved && Number.isFinite(saved.width) && Number.isFinite(saved.height)) {
    width = saved.width;
    height = saved.height;
  } else {
    width = Math.min(1080, Math.round(area.width * 0.8));
    height = Math.min(720, Math.round(area.height * 0.88));
  }

  return {
    width: Math.round(clampNumber(width, minW, maxW)),
    height: Math.round(clampNumber(height, minH, maxH)),
    minWidth: minW,
    minHeight: minH,
  };
}

function rememberWindowSize() {
  if (!state || !store || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
  const [width, height] = mainWindow.getSize();
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 800 || height < 500) return;
  if (state.windowSize && state.windowSize.width === width && state.windowSize.height === height) return;
  state.windowSize = { width, height };
  store.save(state);
}

function createWindow() {
  const size = resolveWindowSize();
  mainWindow = new BrowserWindow({
    width: size.width,
    height: size.height,
    minWidth: size.minWidth,
    minHeight: size.minHeight,
    center: true,
    show: false,
    frame: false,
    backgroundColor: '#F2F2F7',
    title: APP_TITLE,
    icon: nativeImage.createFromPath(windowIconPath()),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) mainWindow.show();
  });

  mainWindow.on('maximize', sendMaximized);
  mainWindow.on('unmaximize', sendMaximized);

  mainWindow.on('resize', () => {
    clearTimeout(resizeSaveTimer);
    resizeSaveTimer = setTimeout(rememberWindowSize, 400);
  });

  mainWindow.on('close', (event) => {
    clearTimeout(resizeSaveTimer);
    rememberWindowSize();
    if (isQuitting) return;
    if (state.settings.closeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
      if (!state.meta.trayHintShown) {
        state.meta.trayHintShown = true;
        store.save(state);
        notify('静刻仍在后台运行', '定时任务会继续执行。可以从任务栏右下角的托盘图标重新打开静刻。', {
          force: false,
        });
      }
    }
  });

  mainWindow.on('closed', () => {
    clearTimeout(resizeSaveTimer);
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

function applyAutoLaunch(enabled) {
  if (!app.isPackaged && process.env.QUIETIME_TEST_LOGIN !== '1') return;
  try {
    const args = app.isPackaged ? ['--hidden'] : [path.join(__dirname, '..'), '--hidden'];
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: process.execPath, args });
  } catch (error) {
    console.error('[auto-launch]', error);
  }
}

/* ------------------------------------------------------------------ */
/* Global hotkeys (custom mute / unmute)                               */
/* ------------------------------------------------------------------ */

const HOTKEY_MODIFIERS = new Map([
  ['ctrl', 'Ctrl'],
  ['control', 'Ctrl'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['shift', 'Shift'],
]);

function normalizeHotkey(input) {
  if (typeof input !== 'string') return { ok: false, error: '快捷键格式不正确。' };
  const raw = input.trim();
  if (!raw) return { ok: true, accelerator: '' };
  if (raw.length > 40) return { ok: false, error: '快捷键太长了。' };
  const parts = raw.split('+').map((part) => part.trim()).filter(Boolean);
  const mods = new Set();
  let key = '';
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (HOTKEY_MODIFIERS.has(lower)) {
      mods.add(HOTKEY_MODIFIERS.get(lower));
      continue;
    }
    let canonical = '';
    if (/^[a-z]$/i.test(part)) canonical = part.toUpperCase();
    else if (/^[0-9]$/.test(part)) canonical = part;
    else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) canonical = part.toUpperCase();
    else if (lower === 'space') canonical = 'Space';
    if (!canonical || key) return { ok: false, error: '快捷键只能包含 Ctrl / Alt / Shift 与一个字母、数字或 F1–F24。' };
    key = canonical;
  }
  if (!key) return { ok: false, error: '快捷键需要包含一个按键。' };
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
  if (!isFunctionKey && !mods.has('Ctrl') && !mods.has('Alt')) {
    return { ok: false, error: '快捷键至少需要包含 Ctrl 或 Alt（或单独使用 F1–F24）。' };
  }
  const ordered = ['Ctrl', 'Alt', 'Shift'].filter((mod) => mods.has(mod));
  return { ok: true, accelerator: [...ordered, key].join('+') };
}

function unregisterHotkeyKind(kind) {
  const current = registeredHotkeys[kind];
  if (current) {
    try {
      globalShortcut.unregister(current);
    } catch (_) {
      /* ignore */
    }
  }
  registeredHotkeys[kind] = null;
}

function tryRegisterHotkey(kind, accelerator) {
  if (!accelerator) {
    hotkeyStatus[kind] = { registered: false, accelerator: '', error: null };
    return { ok: true };
  }
  let registered = false;
  let failure = null;
  try {
    registered = globalShortcut.register(accelerator, () => {
      enqueue(() => applyHotkeyAction(kind)).catch((error) => console.error('[hotkey]', error));
    });
  } catch (error) {
    failure = error && error.message ? error.message : null;
  }
  if (!registered) {
    return { ok: false, error: failure || '快捷键已被其他程序占用，或系统不允许。' };
  }
  registeredHotkeys[kind] = accelerator;
  hotkeyStatus[kind] = { registered: true, accelerator, error: null };
  return { ok: true };
}

function applyConfiguredHotkeys() {
  const configured = { ...DEFAULT_HOTKEYS, ...(state.settings.hotkeys || {}) };
  state.settings.hotkeys = configured;
  for (const kind of HOTKEY_KINDS) unregisterHotkeyKind(kind);
  for (const kind of HOTKEY_KINDS) {
    const normalized = normalizeHotkey(configured[kind] || '');
    if (!normalized.ok) {
      hotkeyStatus[kind] = { registered: false, accelerator: configured[kind] || '', error: normalized.error };
      continue;
    }
    const accelerator = normalized.accelerator;
    if (!accelerator) {
      hotkeyStatus[kind] = { registered: false, accelerator: '', error: null };
      continue;
    }
    const other = kind === 'mute' ? 'unmute' : 'mute';
    const otherNormalized = normalizeHotkey(configured[other] || '');
    if (otherNormalized.ok && otherNormalized.accelerator === accelerator) {
      hotkeyStatus[kind] = { registered: false, accelerator, error: '与另一项快捷键重复' };
      continue;
    }
    const attempt = tryRegisterHotkey(kind, accelerator);
    if (!attempt.ok) {
      hotkeyStatus[kind] = { registered: false, accelerator, error: attempt.error };
    }
  }
}

function applyHotkeyChange(kind, accelerator) {
  const previous = state.settings.hotkeys[kind] || '';
  const previousStatus = { ...hotkeyStatus[kind] };
  unregisterHotkeyKind(kind);
  const attempt = tryRegisterHotkey(kind, accelerator);
  if (attempt.ok) return { ok: true };
  // Roll back to the previously working shortcut when the new one is unavailable.
  if (previous && previous !== accelerator) {
    const restored = tryRegisterHotkey(kind, previous);
    if (!restored.ok) hotkeyStatus[kind] = { registered: false, accelerator: previous, error: previousStatus.error || restored.error };
  } else {
    hotkeyStatus[kind] = previousStatus;
  }
  return { ok: false, error: attempt.error };
}

async function applyHotkeyAction(kind) {
  const res = await runHelper([kind === 'mute' ? 'mute' : 'unmute']);
  if (res.ok) {
    applyAudioResult(res);
  } else {
    audio = { ...audio, ok: false, error: res.error || '音频服务暂时不可用', updatedAt: Date.now() };
  }
  commit();
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

function registerIpc() {
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        return { ok: false, error: '未授权的调用来源。' };
      }
      try {
        return await fn(...args);
      } catch (error) {
        console.error(`[ipc:${channel}]`, error);
        return { ok: false, error: error && error.message ? error.message : '操作失败，请稍后再试。' };
      }
    });
  };

  handle('app:bootstrap', () => ({ ok: true, state: publicState(), version: app.getVersion() }));

  handle('app:test-notification', () => {
    const res = notify('静刻 · 测试通知', '到点提醒就是这个样子。你的日程会在后台准时执行。', { force: true });
    return res.ok ? { ok: true } : { ok: false, error: res.error || '发送通知失败。' };
  });

  handle('app:open-data-folder', async () => {
    const error = await shell.openPath(app.getPath('userData'));
    return error ? { ok: false, error } : { ok: true };
  });

  handle('schedule:create', (payload) =>
    enqueue(async () => {
      const normalized = normalizeScheduleInput(payload);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const now = new Date();
      const schedule = {
        ...normalized.value,
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        lastRunAt: null,
        lastStatus: null,
        lastError: null,
        lastHandledOccurrence: null,
        skipDates: [],
        pausedUntil: null,
        nextRunAt: null,
      };
      if (schedule.enabled) {
        schedule.nextRunAt = computeNextRun(schedule, now);
        if (schedule.nextRunAt === null) return { ok: false, error: '这个时间已经过去，请调整时间或日期。' };
      }
      // Occurrences before creation are history, not missed runs.
      schedule.lastHandledOccurrence = findPreviousOccurrence(schedule, now);
      state.schedules.push(schedule);
      commit();
      requestTick();
      return { ok: true, state: publicState(), schedule };
    })
  );

  handle('schedule:update', (id, payload) =>
    enqueue(async () => {
      const index = state.schedules.findIndex((s) => s.id === id);
      if (index === -1) return { ok: false, error: '这条日程已经不存在了。' };
      const normalized = normalizeScheduleInput(payload);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const previous = state.schedules[index];
      const updated = {
        ...previous,
        ...normalized.value,
        lastError: null,
        lastStatus: normalized.value.enabled ? null : previous.lastStatus,
        nextRunAt: null,
      };
      const now = new Date();
      if (updated.enabled) {
        updated.nextRunAt = computeNextRun(updated, now);
        if (updated.nextRunAt === null) return { ok: false, error: '这个时间已经过去，请调整时间或日期。' };
      }
      // Editing defines the schedule from now on; earlier occurrences must not
      // be reported as skipped or executed retroactively.
      updated.lastHandledOccurrence = findPreviousOccurrence(updated, now);
      state.schedules[index] = updated;
      commit();
      requestTick();
      return { ok: true, state: publicState(), schedule: updated };
    })
  );

  handle('schedule:delete', (id) =>
    enqueue(async () => {
      const before = state.schedules.length;
      state.schedules = state.schedules.filter((s) => s.id !== id);
      if (state.schedules.length === before) return { ok: false, error: '这条日程已经不存在了。' };
      commit();
      return { ok: true, state: publicState() };
    })
  );

  handle('schedule:toggle', (id, enabled) =>
    enqueue(async () => {
      const schedule = state.schedules.find((s) => s.id === id);
      if (!schedule) return { ok: false, error: '这条日程已经不存在了。' };
      if (enabled) {
        const next = computeNextRun(schedule, new Date());
        if (next === null) {
          return { ok: false, error: '这个时间已经过去，请先编辑时间或日期后再启用。' };
        }
        schedule.enabled = true;
        schedule.nextRunAt = next;
        schedule.lastHandledOccurrence = findPreviousOccurrence(schedule, new Date());
        if (['done', 'missed', 'skipped', 'error'].includes(schedule.lastStatus)) {
          schedule.lastStatus = null;
        }
        schedule.lastError = null;
      } else {
        schedule.enabled = false;
        schedule.nextRunAt = null;
      }
      commit();
      requestTick();
      return { ok: true, state: publicState(), schedule };
    })
  );

  handle('schedule:run-now', (id) =>
    enqueue(async () => {
      const schedule = state.schedules.find((s) => s.id === id);
      if (!schedule) return { ok: false, error: '这条日程已经不存在了。' };
      const meta = ACTIONS[schedule.action];
      if (!meta || !meta.audio) return { ok: false, error: '为了安全，仅支持试运行与声音有关的操作。' };
      const res = await startEffectForSchedule(schedule, { sessionEndAt: null });
      if (!res.ok) return { ok: false, error: res.error || '试运行失败。' };
      commit();
      let message;
      if (schedule.action === 'mute') {
        message = res.sessionEndAt ? `已静音，将在${formatEndClock(res.sessionEndAt)}恢复原状。` : '已静音。';
      } else if (schedule.action === 'volume') {
        message = res.sessionEndAt
          ? `音量已调至 ${schedule.volume}%，将在${formatEndClock(res.sessionEndAt)}恢复原状。`
          : `音量已调至 ${schedule.volume}%。`;
      } else {
        message = '已取消静音。';
      }
      return { ok: true, state: publicState(), message };
    })
  );

  handle('schedule:skip', (id, mode) =>
    enqueue(async () => {
      const schedule = state.schedules.find((s) => s.id === id);
      if (!schedule) return { ok: false, error: '这条日程已经不存在了。' };
      if (mode !== 'next' && mode !== 'today') return { ok: false, error: '跳过方式不正确。' };
      const now = Date.now();
      const next = computeNextRun(schedule, new Date(now));
      if (next === null) return { ok: false, error: '这条日程已经没有可跳过的下一次了。' };
      const nextKey = formatDateKey(new Date(next));
      const todayKey = formatDateKey(new Date(now));
      if (mode === 'today' && nextKey !== todayKey) {
        return { ok: false, error: '今天没有待执行的这一次日程。' };
      }
      const skipKey = mode === 'today' ? todayKey : nextKey;
      const previousSkips = Array.isArray(schedule.skipDates) ? schedule.skipDates.slice() : [];
      schedule.skipDates = Array.from(new Set([...previousSkips, skipKey])).sort().slice(-40);
      if (schedule.repeat.type === 'once') {
        schedule.enabled = false;
        schedule.nextRunAt = null;
        schedule.lastStatus = 'skipped';
        schedule.lastError = null;
      } else {
        const after = computeNextRun(schedule, new Date(now));
        if (schedule.enabled && after === null) {
          schedule.skipDates = previousSkips;
          return { ok: false, error: '跳过这次后没有可执行的下一次了。' };
        }
        schedule.nextRunAt = schedule.enabled ? after : null;
      }
      commit();
      requestTick();
      const [y, m, d] = skipKey.split('-').map(Number);
      return { ok: true, state: publicState(), schedule, message: `已跳过 ${m}月${d}日 的这一次` };
    })
  );

  handle('schedule:pause', (id, until) =>
    enqueue(async () => {
      const schedule = state.schedules.find((s) => s.id === id);
      if (!schedule) return { ok: false, error: '这条日程已经不存在了。' };
      const now = Date.now();
      const previousPause = schedule.pausedUntil;
      const previousNext = schedule.nextRunAt;
      const resume = until === null || until === 0 || until === undefined;
      if (resume) {
        schedule.pausedUntil = null;
      } else {
        const u = Number(until);
        if (!Number.isFinite(u) || u <= now + 60000) return { ok: false, error: '暂停截止时间需要晚于现在。' };
        if (u > now + 366 * 86400000) return { ok: false, error: '暂停时间不能超过一年。' };
        schedule.pausedUntil = Math.round(u);
      }
      if (schedule.enabled) {
        const next = computeNextRun(schedule, new Date(now));
        if (schedule.pausedUntil && next === null) {
          schedule.pausedUntil = previousPause;
          schedule.nextRunAt = previousNext;
          return { ok: false, error: '暂停到该日期会错过这条日程之后的执行时间。' };
        }
        schedule.nextRunAt = next;
      }
      // Resuming after a pause must not retroactively handle occurrences that
      // fell inside the paused window.
      const nowDate = new Date(now);
      const prevAfter = findPreviousOccurrence(schedule, nowDate);
      if (prevAfter !== null && (!Number.isFinite(schedule.lastHandledOccurrence) || prevAfter > schedule.lastHandledOccurrence)) {
        schedule.lastHandledOccurrence = prevAfter;
      }
      commit();
      requestTick();
      let message;
      if (resume) {
        message = `已恢复「${schedule.name}」的日程`;
      } else {
        const d = new Date(schedule.pausedUntil);
        message = `已暂停「${schedule.name}」到 ${d.getMonth() + 1}月${d.getDate()}日（含当天）`;
      }
      return { ok: true, state: publicState(), schedule, message };
    })
  );

  handle('calendar:set-exception', (payload) =>
    enqueue(async () => {
      if (!payload || typeof payload !== 'object') return { ok: false, error: '参数不正确。' };
      const date = String(payload.date || '');
      const kind = String(payload.kind || '');
      if (!parseDateKey(date)) return { ok: false, error: '请选择有效的日期。' };
      if (kind !== 'off' && kind !== 'work' && kind !== '') return { ok: false, error: '例外类型不正确。' };
      const off = (state.workdayOverrides.off || []).filter((k) => k !== date);
      const work = (state.workdayOverrides.work || []).filter((k) => k !== date);
      if (kind === 'off') off.push(date);
      if (kind === 'work') work.push(date);
      state.workdayOverrides = { off: off.sort().slice(-200), work: work.sort().slice(-200) };
      applyWorkdayOverridesAndRecompute();
      commit();
      requestTick();
      const label = kind === 'off' ? '放假' : kind === 'work' ? '补班' : '移除例外';
      return { ok: true, state: publicState(), message: kind ? `已把 ${date} 标记为${label}` : `已移除 ${date} 的例外` };
    })
  );

  handle('quick:mute', (payload) =>
    enqueue(async () => {
      const input = payload && typeof payload === 'object' ? payload : {};
      const res = await startQuickMute(input);
      if (!res.ok) return res;
      commit();
      return { ok: true, state: publicState(), message: res.message };
    })
  );

  handle('quick:delay', (payload) =>
    enqueue(async () => {
      const input = payload && typeof payload === 'object' ? payload : {};
      const res = addQuickDelay(input);
      if (!res.ok) return res;
      commit();
      return { ok: true, state: publicState(), message: res.message };
    })
  );

  handle('quick:cancel-timers', () =>
    enqueue(async () => {
      const count = state.timers.length;
      state.timers = [];
      commit();
      return { ok: true, state: publicState(), message: count ? `已取消 ${count} 个待执行的快捷操作` : '没有待执行的快捷操作' };
    })
  );

  handle('quick:restore-all', () =>
    enqueue(async () => {
      const res = await restoreAllNow();
      commit();
      if (res && res.error) return { ok: false, error: res.error, state: publicState() };
      return { ok: true, state: publicState(), message: res.message };
    })
  );

  handle('session:extend', (minutes) =>
    enqueue(async () => {
      const res = await extendLatestSession(minutes);
      if (!res.ok) return res;
      commit();
      return { ok: true, state: publicState(), message: res.message };
    })
  );

  handle('focus:start', (payload) =>
    enqueue(async () => {
      const input = payload && typeof payload === 'object' ? payload : {};
      const res = await startFocus(input);
      if (!res.ok) return res;
      commit();
      return { ok: true, state: publicState(), message: res.message };
    })
  );

  handle('focus:extend', (minutes) =>
    enqueue(async () => {
      const res = extendFocus(minutes);
      if (!res.ok) return res;
      commit();
      return { ok: true, state: publicState(), message: res.message };
    })
  );

  handle('focus:stop', () =>
    enqueue(async () => {
      const res = await stopFocus();
      if (!res.ok) return res;
      commit();
      return { ok: true, state: publicState(), message: res.message };
    })
  );

  handle('meeting:import', (filePath) =>
    enqueue(async () => {
      let target = typeof filePath === 'string' && filePath.trim() ? filePath.trim() : null;
      if (!target) {
        const picked = await dialog.showOpenDialog(mainWindow, {
          title: '选择本地日历文件',
          filters: [{ name: 'iCalendar 日历 (*.ics)', extensions: ['ics'] }],
          properties: ['openFile'],
        });
        if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) {
          return { ok: false, cancelled: true, error: '已取消导入。' };
        }
        target = picked.filePaths[0];
      }
      if (path.extname(target).toLowerCase() !== '.ics') return { ok: false, error: '请选择 .ics 格式的日历文件。' };
      let stat;
      try {
        stat = fs.statSync(target);
      } catch (_) {
        return { ok: false, error: '找不到所选的日历文件。' };
      }
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return { ok: false, error: '日历文件需小于 2 MB。' };
      let text;
      try {
        text = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, '');
      } catch (_) {
        return { ok: false, error: '读取日历文件失败。' };
      }
      const parsed = parseIcs(text, { now: Date.now(), horizonDays: 14 });
      state.ics = { fileName: path.basename(target).slice(0, 120), importedAt: Date.now(), events: parsed.events };
      for (const key of Array.from(remindedKeys)) if (key.startsWith('meeting:')) remindedKeys.delete(key);
      commit();
      return {
        ok: true,
        state: publicState(),
        count: parsed.events.length,
        message: parsed.events.length ? `已导入 ${parsed.events.length} 个近期会议` : '文件中没有未来 14 天内的会议',
      };
    })
  );

  handle('meeting:clear', () =>
    enqueue(async () => {
      state.ics = { fileName: null, importedAt: 0, events: [] };
      for (const key of Array.from(remindedKeys)) if (key.startsWith('meeting:')) remindedKeys.delete(key);
      commit();
      return { ok: true, state: publicState(), message: '已清除导入的会议' };
    })
  );

  handle('audio:toggle-mute', () => enqueue(toggleMuteInternal));

  handle('audio:refresh', () =>
    enqueue(async () => {
      await refreshAudio();
      return { ok: true, state: publicState() };
    })
  );

  handle('settings:update', (patch) =>
    enqueue(async () => {
      if (!patch || typeof patch !== 'object') return { ok: false, error: '设置数据不正确。' };
      let changed = false;
      for (const key of ['launchAtLogin', 'closeToTray', 'notifications', 'reminders']) {
        if (typeof patch[key] === 'boolean' && state.settings[key] !== patch[key]) {
          state.settings[key] = patch[key];
          changed = true;
          if (key === 'launchAtLogin') applyAutoLaunch(patch[key]);
        }
      }
      if (changed) commit();
      return { ok: true, state: publicState() };
    })
  );

  handle('hotkeys:set', (payload) =>
    enqueue(async () => {
      const input = payload && typeof payload === 'object' ? payload : {};
      const kind = HOTKEY_KINDS.includes(input.kind) ? input.kind : null;
      if (!kind) return { ok: false, error: '快捷键类型不正确。' };
      const normalized = normalizeHotkey(input.accelerator);
      if (!normalized.ok) return normalized;
      const accelerator = normalized.accelerator;
      const other = kind === 'mute' ? 'unmute' : 'mute';
      const otherNormalized = normalizeHotkey(state.settings.hotkeys[other] || '');
      if (accelerator && otherNormalized.ok && otherNormalized.accelerator === accelerator) {
        return { ok: false, error: '这个快捷键已经分配给另一项操作，请换一个。' };
      }
      const previous = state.settings.hotkeys[kind] || '';
      if (previous === accelerator && hotkeyStatus[kind].registered === Boolean(accelerator)) {
        return {
          ok: true,
          state: publicState(),
          message: accelerator ? '快捷键没有变化。' : '快捷键已清除。',
        };
      }
      const result = applyHotkeyChange(kind, accelerator);
      if (!result.ok) {
        broadcast();
        return { ok: false, error: `${result.error}请换一个组合。`, state: publicState() };
      }
      state.settings.hotkeys[kind] = accelerator;
      commit();
      return {
        ok: true,
        state: publicState(),
        message: accelerator ? '快捷键已更新。' : '快捷键已清除。',
      };
    })
  );

  handle('timer:stopwatch', (payload) =>
    enqueue(async () => {
      const action = payload && payload.action;
      const sw = state.stopwatch;
      const now = Date.now();
      if (action === 'start' || action === 'resume') {
        if (!sw.running) {
          sw.running = true;
          sw.startedAt = now;
          state.floatHidden = false;
          commit();
        }
        return { ok: true, state: publicState() };
      }
      if (action === 'pause') {
        if (sw.running) {
          sw.elapsedMs = stopwatchElapsedNow(sw, now);
          sw.startedAt = 0;
          sw.running = false;
          commit();
        }
        return { ok: true, state: publicState() };
      }
      if (action === 'reset') {
        state.stopwatch = { running: false, startedAt: 0, elapsedMs: 0 };
        state.floatHidden = false;
        commit();
        return { ok: true, state: publicState() };
      }
      return { ok: false, error: '计时器操作不支持。' };
    })
  );

  handle('timer:countdown', (payload) =>
    enqueue(async () => {
      const action = payload && payload.action;
      const cd = state.countdown;
      const now = Date.now();
      if (action === 'start') {
        const started = startCountdown(payload && payload.totalMs);
        if (!started.ok) return started;
        return { ok: true, state: publicState() };
      }
      if (action === 'pause') {
        if (cd.running) {
          const remaining = Math.max(0, cd.endAt - now);
          if (remaining <= 0) {
            cd.running = false;
            cd.endAt = 0;
            cd.remainingMs = 0;
            cd.finishedAt = now;
          } else {
            cd.remainingMs = remaining;
            cd.endAt = 0;
            cd.running = false;
          }
          commit();
        }
        return { ok: true, state: publicState() };
      }
      if (action === 'resume') {
        if (!cd.running && !cd.finishedAt && cd.remainingMs > 0) {
          cd.running = true;
          cd.endAt = now + cd.remainingMs;
          state.floatHidden = false;
          commit();
        }
        return { ok: true, state: publicState() };
      }
      if (action === 'reset') {
        state.countdown = { running: false, endAt: 0, remainingMs: 0, totalMs: 0, finishedAt: 0 };
        state.floatHidden = false;
        commit();
        return { ok: true, state: publicState() };
      }
      return { ok: false, error: '定时器操作不支持。' };
    })
  );

  handle('float:set-hidden', (hidden) => {
    state.floatHidden = Boolean(hidden);
    commit();
    return { ok: true, state: publicState() };
  });

  ipcMain.handle('float:menu', (event) => {
    if (!floatWindow || floatWindow.isDestroyed() || event.sender !== floatWindow.webContents) {
      return { ok: false, error: '未授权的调用来源。' };
    }
    const menu = Menu.buildFromTemplate(floatMenuTemplate());
    menu.popup({ window: floatWindow });
    return { ok: true };
  });

  ipcMain.on('float:drag', (event, phase) => {
    if (!floatWindow || floatWindow.isDestroyed() || event.sender !== floatWindow.webContents) return;
    handleFloatDrag(phase === 'end' ? 'end' : 'start');
  });

  handle('window:minimize', () => {
    if (mainWindow) mainWindow.minimize();
    return { ok: true };
  });

  handle('window:toggle-maximize', () => {
    if (!mainWindow) return { ok: false, error: '窗口不可用。' };
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return { ok: true, maximized: mainWindow.isMaximized() };
  });

  handle('window:close', () => {
    if (mainWindow) mainWindow.close();
    return { ok: true };
  });

  handle('window:is-maximized', () => ({
    ok: true,
    maximized: Boolean(mainWindow && mainWindow.isMaximized()),
  }));
}

async function toggleMuteInternal() {
  const res = await runHelper(['toggle']);
  if (res.ok) {
    applyAudioResult(res);
    // A manual mute/unmute takes over from any pending automatic restoration.
    if (state.pendingRestore) state.pendingRestore = null;
  } else {
    audio = { ...audio, ok: false, error: res.error || '音频服务暂时不可用', updatedAt: Date.now() };
  }
  commit();
  return {
    ok: Boolean(res.ok),
    state: publicState(),
    error: res.ok ? undefined : res.error || '切换静音失败。',
  };
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(async () => {
    initState();
    applyAutoLaunch(state.settings.launchAtLogin);
    resumeAwakeBlocker();
    applyConfiguredHotkeys();
    registerIpc();
    createWindow();
    createTray();
    armCountdownTimer();
    updateFloatWindow();

    await enqueue(async () => {
      await refreshAudio();
    });
    refreshTray();
    updateFloatWindow();

    // Catch up anything that became due while the PC was off, then arm one
    // event-driven timer for the next boundary (no polling loop). The first
    // tick reports what was caught up or skipped at startup.
    startupReport = { done: [], skipped: [] };
    requestTick();

    powerMonitor.on('resume', () => {
      // After wake the audio endpoint is usually back: retry a pending restore now.
      if (state && state.pendingRestore) state.pendingRestore.nextRetryAt = 0;
      requestTick();
    });
    powerMonitor.on('unlock-screen', () => requestTick());
    powerMonitor.on('suspend', () => {
      try {
        rememberWindowSize();
        if (state) store.save(state);
      } catch (error) {
        console.error('[suspend]', error);
      }
    });
  }).catch((error) => {
    console.error('[startup]', error);
  });

  app.on('activate', () => showWindow());

  app.on('before-quit', () => {
    isQuitting = true;
    try {
      globalShortcut.unregisterAll();
    } catch (_) {
      /* ignore */
    }
    stopPowerBlocker();
    clearTimeout(resizeSaveTimer);
    rememberWindowSize();
    if (tickTimer) {
      clearTimeout(tickTimer);
      tickTimer = null;
    }
    if (countdownTimer) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
    stopFloatDrag();
    if (floatWindow && !floatWindow.isDestroyed()) {
      floatWindow.destroy();
      floatWindow = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !(state && state.settings.closeToTray && tray)) {
      app.quit();
    }
  });
}
