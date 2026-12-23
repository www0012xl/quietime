'use strict';

const { app, BrowserWindow, Tray, Menu, ipcMain, Notification, nativeImage, shell, screen, powerMonitor } = require('electron');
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
  formatClock,
  formatEndClock,
} = require('./scheduler');
const { Store, DEFAULT_SETTINGS, defaultState } = require('./store');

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
let tickQueued = false;
let resizeSaveTimer = null;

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
    version: app.getVersion(),
  };
}

function broadcast() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:state', publicState());
  }
  refreshTray();
}

function commit() {
  store.save(state);
  broadcast();
  armScheduler();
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
  return schedule;
}

function initState() {
  store = new Store(path.join(app.getPath('userData'), 'quietime-data.json'));
  const loaded = store.load();
  state = {
    ...defaultState(),
    ...loaded,
    settings: { ...DEFAULT_SETTINGS, ...loaded.settings },
    stats: { runs: 0, ...loaded.stats },
    meta: { trayHintShown: false, ...loaded.meta },
  };
  state.sessions = Array.isArray(loaded.sessions) ? loaded.sessions : [];
  state.baseline = loaded.baseline || null;
  if (state.sessions.length === 0) state.baseline = null;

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
        const res = await runHelper(['restore', String(base.volume), base.muted ? '1' : '0']);
        if (res.ok) {
          applyAudioResult(res);
          restored = true;
        } else {
          await refreshAudio();
          notify('恢复声音失败', `「${session.label}」已结束，但恢复原状失败：${res.error || '未知错误'}`, {
            force: false,
          });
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
  const prev = findPreviousOccurrence(schedule, now);
  const next = computeNextRun(schedule, new Date(now));

  if (prev !== null && schedule.lastHandledOccurrence !== prev) {
    const lateBy = Math.max(0, now - prev);
    const usesRestore = Boolean(meta.restore && schedule.restore && schedule.durationMin);
    const windowEnd = usesRestore ? prev + schedule.durationMin * 60000 : null;

    let shouldRun = false;
    if (usesRestore) shouldRun = now < windowEnd;
    else if (isDisruptiveAction(schedule.action)) shouldRun = lateBy <= INSTANT_GRACE_MS;
    else shouldRun = lateBy <= AUDIO_GRACE_MS;

    schedule.lastHandledOccurrence = prev;
    changed = true;

    if (shouldRun) {
      schedule.lastRunAt = now;
      const res = await startEffectForSchedule(schedule, { sessionEndAt: windowEnd });
      if (res.ok) {
        schedule.lastStatus = 'done';
        schedule.lastError = null;
        state.stats.runs = (state.stats.runs || 0) + 1;
        notifyScheduleDone(schedule, res.sessionEndAt, { catchUp: lateBy > 1500, usesRestore });
      } else {
        schedule.lastStatus = 'error';
        schedule.lastError = res.error || '执行失败';
        notify('日程执行失败', `「${schedule.name}」没有执行成功：${schedule.lastError}`, { force: false });
      }
    } else {
      schedule.lastStatus = isOnce ? 'missed' : 'skipped';
      schedule.lastError = null;
    }

    if (isOnce) schedule.enabled = false;
  } else if (isOnce && prev !== null) {
    // Consistent data has enabled=false here; repair anything imported from old builds.
    schedule.enabled = false;
    if (!schedule.lastStatus) schedule.lastStatus = 'done';
    changed = true;
  }

  const desiredNext = schedule.enabled && !(isOnce && prev !== null) ? next : null;
  if (schedule.nextRunAt !== desiredNext) {
    schedule.nextRunAt = desiredNext;
    changed = true;
  }
  return changed;
}

async function tick() {
  const now = Date.now();
  let changed = false;

  // Restore expired sessions first, so a new occurrence starting at the same
  // minute captures the restored state as its baseline.
  if (await expireDueSessions(now)) changed = true;

  for (const schedule of state.schedules.slice()) {
    if (await syncScheduleOccurrence(schedule, Date.now())) changed = true;
  }

  if (changed) commit();
  else armScheduler();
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

function trayImage(muted) {
  const base = muted ? 'tray-muted' : 'tray';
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

  tray.setImage(trayImage(audio.muted));

  let tooltip = APP_TITLE;
  if (active) {
    tooltip += ` · 自动恢复 ${formatClock(new Date(active.endAt).getHours(), new Date(active.endAt).getMinutes())}`;
  } else if (next) {
    tooltip += ` · 下次 ${formatClock(next.hour, next.minute)} ${next.name}`;
  } else {
    tooltip += ' · 还没有日程';
  }
  tray.setToolTip(tooltip);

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
    {
      label: next ? `下一次：${formatClock(next.hour, next.minute)} · ${next.name}` : '还没有启用的日程',
      enabled: false,
    },
  ];
  if (active) {
    template.push({
      label: `自动恢复：${formatClock(new Date(active.endAt).getHours(), new Date(active.endAt).getMinutes())} · ${active.label}`,
      enabled: false,
    });
  }
  template.push({ type: 'separator' }, { label: '退出静刻', click: () => quitApp() });

  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  try {
    tray = new Tray(trayImage(false));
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
        nextRunAt: null,
      };
      if (schedule.enabled) {
        schedule.nextRunAt = computeNextRun(schedule, now);
        if (schedule.nextRunAt === null) return { ok: false, error: '这个时间已经过去，请调整时间或日期。' };
      }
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
      if (updated.enabled) {
        updated.nextRunAt = computeNextRun(updated, new Date());
        if (updated.nextRunAt === null) return { ok: false, error: '这个时间已经过去，请调整时间或日期。' };
      }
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
      for (const key of ['launchAtLogin', 'closeToTray', 'notifications']) {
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
    registerIpc();
    createWindow();
    createTray();

    await enqueue(async () => {
      await refreshAudio();
    });
    refreshTray();

    // Catch up anything that became due while the PC was off, then arm one
    // event-driven timer for the next boundary (no polling loop).
    requestTick();

    powerMonitor.on('resume', () => requestTick());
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
    clearTimeout(resizeSaveTimer);
    rememberWindowSize();
    if (tickTimer) {
      clearTimeout(tickTimer);
      tickTimer = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !(state && state.settings.closeToTray && tray)) {
      app.quit();
    }
  });
}
