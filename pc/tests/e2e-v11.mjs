/**
 * E2E regression for 静刻 v1.1 features: quick timers, focus cycle, local
 * meetings (.ics), new repeat rules, skip/pause, keep-awake, end-time editor
 * and the local time report. Real Electron + real Windows audio helper.
 * Run: node tests/e2e-v11.mjs
 */
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scheduler = require('../electron/scheduler.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const helperExe = path.join(root, 'native', 'target', 'release', 'quietime-helper.exe');
const profilesRoot = path.join(root, 'tests', '.tmp');
const shotsDir = path.join(root, 'screenshots');
fs.mkdirSync(profilesRoot, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

function helper(...args) {
  const out = execFileSync(helperExe, args, { encoding: 'utf8' }).trim();
  return JSON.parse(out.split(/\r?\n/).pop());
}
function restoreBaseline(audio) {
  return helper('restore', String(audio.volume), audio.muted ? '1' : '0');
}
function logStep(label) {
  console.log(`  ✓ ${label}`);
}
function sendKeys(sequence) {
  const res = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${sequence}')`],
    { encoding: 'utf8', windowsHide: true }
  );
  if (res.status !== 0) throw new Error(`SendKeys failed: ${res.stderr || res.status}`);
}
const pad2 = (n) => String(n).padStart(2, '0');
const dateKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const shiftKey = (key, days) => {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d + days));
};
function icsStamp(d) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}T${pad2(d.getHours())}${pad2(d.getMinutes())}00`;
}
function expectedNext(sched) {
  return scheduler.computeNextRun(
    {
      hour: sched.hour,
      minute: sched.minute,
      repeat: sched.repeat,
      skipDates: sched.skipDates || [],
      pausedUntil: sched.pausedUntil || null,
    },
    new Date()
  );
}

const initial = helper('status');
helper('unmute');
console.log('Initial audio restored to unmuted for visible mute/restore checks:', JSON.stringify(helper('status')));

let profileDir = null;
let dataFile = null;
let app = null;
let win = null;
let pageErrors = [];

function freshProfile(name) {
  let dir = path.join(profilesRoot, name);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    dir = path.join(profilesRoot, `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  }
  fs.mkdirSync(dir, { recursive: true });
  profileDir = dir;
  dataFile = path.join(dir, 'quietime-data.json');
  return dir;
}
function readData() {
  return JSON.parse(fs.readFileSync(dataFile, 'utf8'));
}
function writeData(obj) {
  fs.writeFileSync(dataFile, JSON.stringify(obj, null, 2));
}
function envFor(dir) {
  const env = { ...process.env, QUIETIME_USER_DATA: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
async function launch(extraEnv = {}) {
  app = await electron.launch({ args: ['.'], cwd: root, env: { ...envFor(profileDir), ...extraEnv }, timeout: 30000 });
  win = await app.firstWindow({ timeout: 20000 });
  pageErrors = [];
  win.on('pageerror', (error) => {
    pageErrors.push(error.message);
    console.log('  [pageerror]', error.message);
  });
  win.on('console', (message) => {
    if (message.type() === 'error') {
      pageErrors.push(message.text());
      console.log('  [console.error]', message.text());
    }
  });
  await win.waitForTimeout(1600);
}
async function close() {
  if (!app) return;
  const closing = app;
  app = null;
  win = null;
  try {
    await closing.close();
  } catch (error) {
    console.log('  (close warning)', error.message);
  }
}
async function waitAudio(predicate, timeout = 7000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    last = helper('status');
    if (last.ok && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error('Audio state did not reach expectation: ' + JSON.stringify(last));
}
async function waitForData(predicate, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const data = readData();
    if (predicate(data)) return data;
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error('Data did not reach expectation: ' + JSON.stringify(readData()).slice(0, 700));
}
function cardByName(name) {
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return win.locator('.schedule-card').filter({ has: win.locator('.s-name', { hasText: new RegExp(`^${escaped}$`) }) });
}
async function openCardMenu(name) {
  const card = cardByName(name);
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await win.waitForTimeout(180);
  const box = await card.boundingBox();
  assert.ok(box, `schedule card not found: ${name}`);
  await win.mouse.click(box.x + 260, box.y + box.height / 2, { button: 'right' });
  await win.waitForSelector('.ctx-menu', { timeout: 3000 });
  await win.waitForTimeout(180);
}
let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${String(passed).padStart(2, '0')} — ${name}`);
  } catch (error) {
    console.error(`\nFAIL — ${name}`);
    throw error;
  }
}

try {
  /* ================= profile 1: quick / focus / meetings / report ================= */
  freshProfile('v11-main');
  await launch();

  await test('quick mute starts a temporary session, can be extended and restored immediately', async () => {
    await win.click('#quickPanel [data-action="quick-mute"][data-minutes="15"]');
    await waitAudio((s) => s.muted === true);
    let data = await waitForData((d) => d.sessions.length === 1);
    assert.equal(data.sessions[0].origin, 'quick');
    assert.equal(data.sessions[0].label, '临时静音');
    const wantEnd = data.sessions[0].startedAt + 15 * 60000;
    assert.ok(Math.abs(data.sessions[0].endAt - wantEnd) < 1500, 'quick mute should last 15 minutes');
    await win.waitForSelector('#activeBox[data-kind="session"]');
    assert.match(await win.locator('#activeBox').innerText(), /临时静音/);
    await win.waitForTimeout(350);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-quick.png') });

    const before = data.sessions[0].endAt;
    await win.click('#activeBox [data-action="session-extend"]');
    data = await waitForData((d) => d.sessions.length === 1 && d.sessions[0].endAt > before);
    assert.ok(Math.abs(data.sessions[0].endAt - (before + 10 * 60000)) < 800, 'extend adds 10 minutes');
    assert.match(await win.locator('.toast').last().innerText(), /已延长 10 分钟/);

    await win.click('#activeBox [data-action="restore-all"]');
    await waitAudio((s) => s.muted === false && Math.abs(s.volume - 80) <= 1);
    data = await waitForData((d) => d.sessions.length === 0 && d.baseline === null);
    assert.equal(await win.locator('#activeBox').count(), 0);
    logStep('quick mute → extend 10 min → restore-all brought audio back to unmuted 80%');
  });

  await test('delayed quick actions are queued and can be cancelled', async () => {
    await win.click('[data-action="quick-delay"][data-delay="lock"]');
    let data = await waitForData((d) => d.timers.length === 1);
    assert.equal(data.timers[0].action, 'lock');
    assert.ok(data.timers[0].runAt > Date.now() + 29 * 60000, 'timer should be ~30 minutes ahead');
    await win.waitForSelector('.quick-pending');
    assert.match(await win.locator('.quick-pending').innerText(), /锁定屏幕/);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-delay.png') });
    await win.click('.quick-pending [data-action="cancel-timers"]');
    await waitForData((d) => d.timers.length === 0);
    assert.equal(await win.locator('.quick-pending').count(), 0);
    logStep('30-minute lock timer queued, visible as pending, cancelled cleanly');
  });

  await test('focus cycle starts, mutes, extends and stops restoring the baseline', async () => {
    await win.click('[data-action="focus-start"][data-focus="25"]');
    await waitAudio((s) => s.muted === true);
    let data = await waitForData((d) => d.focus && d.focus.phase === 'focus');
    assert.equal(data.focus.cycle, 1);
    assert.equal(data.focus.cycles, 3);
    assert.equal(data.focus.baseline.muted, false);
    assert.ok(Math.abs(data.focus.phaseEndAt - (data.focus.phaseStartedAt + 25 * 60000)) < 1200);
    await win.waitForSelector('#activeBox[data-kind="focus"]');
    assert.match(await win.locator('#activeBox').innerText(), /专注中 · 第 1\/3 轮/);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-focus.png') });

    const before = data.focus.phaseEndAt;
    await win.click('#activeBox [data-action="focus-extend"]');
    data = await waitForData((d) => d.focus && d.focus.phaseEndAt > before);
    assert.ok(Math.abs(data.focus.phaseEndAt - (before + 5 * 60000)) < 800, 'focus extend adds 5 minutes');
    await win.click('#activeBox [data-action="focus-stop"]');
    data = await waitForData((d) => d.focus === null);
    await waitAudio((s) => s.muted === false && Math.abs(s.volume - 80) <= 1);
    assert.equal(await win.locator('#activeBox').count(), 0);
    assert.equal(data.stats.focusMin >= 1, true, 'partial focus phase should be counted');
    logStep('focus started (25+5×3), muted, extended 5 min, stopped and restored unmuted 80%');
  });

  await test('local .ics meetings can be imported, muted until end, and cleared', async () => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes() + 5, 0, 0);
    const end = new Date(start.getTime() + 60 * 60000);
    const icsPath = path.join(profilesRoot, 'v11-meeting-test.ics');
    fs.writeFileSync(
      icsPath,
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:v11-review@example.com',
        `DTSTART:${icsStamp(start)}`,
        `DTEND:${icsStamp(end)}`,
        'SUMMARY:需求评审会',
        'LOCATION:线上',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
      'utf8'
    );
    const res = await win.evaluate((p) => window.quietime.importMeetings(p), icsPath);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.count, 1);
    await win.waitForSelector('.meeting-row');
    assert.match(await win.locator('.meeting-row').innerText(), /需求评审会/);
    let state = readData();
    assert.equal(state.ics.events.length, 1);
    assert.equal(state.ics.events[0].title, '需求评审会');
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-meeting.png') });

    await win.click('.meeting-row [data-action="meeting-join"]');
    await waitAudio((s) => s.muted === true);
    state = await waitForData((d) => d.sessions.length === 1);
    assert.equal(state.sessions[0].label, '会议静音');
    assert.equal(state.sessions[0].endAt, res.state.ics.events[0].endAt, 'session should end exactly when the meeting ends');
    await win.click('#activeBox [data-action="restore-all"]');
    await waitAudio((s) => s.muted === false);
    await waitForData((d) => d.sessions.length === 0);

    await win.click('[data-action="meeting-clear"]');
    await waitForData((d) => d.ics.events.length === 0);
    assert.equal(await win.locator('.meeting-row').count(), 0);
    logStep('imported .ics, muted until meeting end via session, restored and cleared');
  });

  await test('settings time report reflects quiet/focus stats and reminders toggle persists', async () => {
    await win.click('[data-action="nav"][data-tab="settings"]');
    await win.waitForTimeout(400);
    const report = await win.locator('#reportCard').innerText();
    assert.match(report, /安静时长/);
    assert.match(report, /专注时长/);
    assert.match(report, /日程执行排行/);
    const stats = readData().stats;
    assert.ok(stats.mutedMin >= 15, 'quick mute minutes counted');
    assert.ok(stats.focusMin >= 1, 'focus minutes counted');
    assert.equal(typeof stats.days[dateKey(new Date())].mutedMin, 'number');

    const sw = win.locator('[data-action="toggle-setting"][data-key="reminders"]');
    await sw.click();
    await win.waitForTimeout(450);
    assert.equal(readData().settings.reminders, false);
    await sw.click();
    await win.waitForTimeout(450);
    assert.equal(readData().settings.reminders, true);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-report.png') });
    logStep('report card rendered with accumulated quiet/focus stats; reminders setting persisted');
  });

  await test('global mute/unmute hotkeys can be recorded, triggered in background and cleared', async () => {
    // Settings page is active from the previous step.
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v111-hotkeys.png') });
    let boot = await win.evaluate(() => window.quietime.bootstrap());
    assert.equal(boot.state.settings.hotkeys.mute, 'Ctrl+Alt+M');
    assert.equal(boot.state.settings.hotkeys.unmute, 'Ctrl+Alt+U');
    // A running installed copy of 静刻 may already own the defaults during dev
    // tests, so only check the configured defaults here (recording below uses
    // unique combos and asserts real registration).
    assert.equal(typeof boot.state.hotkeyStatus.mute.registered, 'boolean');
    assert.equal(typeof boot.state.hotkeyStatus.unmute.registered, 'boolean');

    // Record a new shortcut through the UI capture flow.
    await win.click('[data-action="hotkey-record"][data-kind="mute"]');
    await win.waitForSelector('.hotkey-row.is-recording');
    await win.keyboard.press('a'); // invalid: no modifier
    await win.waitForTimeout(250);
    assert.match(await win.locator('.hotkey-row.is-recording .setting-desc').innerText(), /Ctrl 或 Alt/);
    await win.keyboard.press('Control+Alt+Shift+F9');
    await waitForData((d) => d.settings.hotkeys.mute === 'Ctrl+Alt+Shift+F9');
    await win.waitForTimeout(350);

    await win.click('[data-action="hotkey-record"][data-kind="unmute"]');
    await win.waitForSelector('.hotkey-row.is-recording');
    await win.keyboard.press('Control+Alt+Shift+F10');
    await waitForData((d) => d.settings.hotkeys.unmute === 'Ctrl+Alt+Shift+F10');
    await win.waitForTimeout(350);

    boot = await win.evaluate(() => window.quietime.bootstrap());
    assert.equal(boot.state.hotkeyStatus.mute.registered, true);
    assert.equal(boot.state.hotkeyStatus.mute.accelerator, 'Ctrl+Alt+Shift+F9');
    assert.equal(boot.state.hotkeyStatus.unmute.registered, true);

    // Duplicate and invalid accelerators are rejected.
    const dup = await win.evaluate(() => window.quietime.setHotkey('unmute', 'Ctrl+Alt+Shift+F9'));
    assert.equal(dup.ok, false);
    assert.match(dup.error, /另一项|重复|已/);
    const bad = await win.evaluate(() => window.quietime.setHotkey('mute', 'A'));
    assert.equal(bad.ok, false);

    // Global shortcuts must work while the window is in the background.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].blur());
    await win.waitForTimeout(250);
    sendKeys('^%+{F9}');
    await waitAudio((s) => s.muted === true);
    sendKeys('^%+{F10}');
    await waitAudio((s) => s.muted === false);
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.show();
      w.focus();
    });
    await win.waitForTimeout(450);

    // Clear both and confirm unregistering.
    await win.click('[data-action="hotkey-clear"][data-kind="mute"]');
    await waitForData((d) => d.settings.hotkeys.mute === '');
    await win.waitForTimeout(300);
    await win.click('[data-action="hotkey-clear"][data-kind="unmute"]');
    await waitForData((d) => d.settings.hotkeys.unmute === '');
    await win.waitForTimeout(300);
    boot = await win.evaluate(() => window.quietime.bootstrap());
    assert.equal(boot.state.hotkeyStatus.mute.registered, false);
    assert.equal(boot.state.hotkeyStatus.unmute.registered, false);
    assert.equal(await win.locator('#hotkeyCard .hotkey-unset').count(), 2);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v111-hotkeys-empty.png') });
    logStep('hotkeys recorded (Ctrl+Alt+Shift+F9/F10), fired while blurred, duplicates rejected, cleared');
  });

  await test('stopwatch and countdown float a desktop bubble, persist across restart and hide on reset', async () => {
    const floatInfo = () =>
      app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((item) => item.getTitle() === '静刻计时');
        if (!w) return { visible: false, alwaysOnTop: false, exists: false };
        return { visible: w.isVisible(), alwaysOnTop: w.isAlwaysOnTop(), exists: true };
      });

    await win.click('[data-action="nav"][data-tab="timer"]');
    await win.waitForTimeout(450);
    assert.equal(await win.locator('.view.active').getAttribute('id'), 'view-timer');
    assert.match(await win.locator('#stopwatchDisplay').innerText(), /^00:00:00$/);

    // Stopwatch: start → floating bubble appears and ticks.
    await win.click('[data-action="stopwatch-start"]');
    await win.waitForTimeout(1300);
    let data = readData();
    assert.equal(data.stopwatch.running, true);
    assert.match(await win.locator('#stopwatchDisplay').innerText(), /^00:00:0[1-2]$/);
    let float = await floatInfo();
    assert.ok(float && float.visible && float.alwaysOnTop, `floating bubble should be visible on top: ${JSON.stringify(float)}`);
    const floatPage = app.windows().find((page) => page !== win);
    assert.ok(floatPage, 'floating bubble page should exist');
    await floatPage.waitForTimeout(300);
    const bubble = await floatPage.evaluate(() => ({
      mode: document.getElementById('ball')?.dataset.mode,
      label: document.getElementById('singleLabel')?.textContent,
      time: document.getElementById('singleTime')?.textContent,
    }));
    assert.equal(bubble.mode, 'stopwatch');
    assert.equal(bubble.label, '计时');
    assert.match(bubble.time, /^00:0[1-2]$/);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v112-timer.png') });
    await floatPage.screenshot({ path: path.join(shotsDir, 'e2e-v112-bubble.png'), omitBackground: true });

    // Hide/show from the timer page (right-click menu is covered by the smoke
    // script because native popup menus are not reliably scriptable here).
    await win.click('[data-action="float-hide"]');
    await win.waitForTimeout(450);
    assert.equal(readData().floatHidden, true);
    assert.equal((await floatInfo()).visible, false, 'hide hides the floating bubble');
    await win.click('[data-action="float-show"]');
    await win.waitForTimeout(450);
    assert.equal(readData().floatHidden, false);
    assert.equal((await floatInfo()).visible, true, 'show brings the floating bubble back');

    // Pause keeps the elapsed time frozen; resume continues.
    await win.click('[data-action="stopwatch-pause"]');
    await win.waitForTimeout(350);
    data = readData();
    assert.equal(data.stopwatch.running, false);
    assert.ok(data.stopwatch.elapsedMs >= 1000);
    const pausedMs = data.stopwatch.elapsedMs;
    await win.waitForTimeout(550);
    assert.equal(readData().stopwatch.elapsedMs, pausedMs, 'paused stopwatch must not advance');
    const floatPageAgain = app.windows().find((page) => page !== win);
    assert.ok(floatPageAgain, 'recreated bubble page should exist after show');
    assert.equal((await floatPageAgain.evaluate(() => document.getElementById('ball')?.dataset.mode)), 'stopwatch-paused');
    await win.click('[data-action="stopwatch-start"]');
    await win.waitForTimeout(700);
    assert.equal(readData().stopwatch.running, true);
    await win.click('[data-action="stopwatch-reset"]');
    await win.waitForTimeout(450);
    data = readData();
    assert.equal(data.stopwatch.running, false);
    assert.equal(data.stopwatch.elapsedMs, 0);
    assert.equal((await floatInfo()).visible, false, 'bubble hides after stopwatch reset');

    // Countdown: set 2 seconds, bubble shows remaining time, finishes and announces time up.
    await win.fill('#cdHours', '0');
    await win.fill('#cdMinutes', '0');
    await win.fill('#cdSeconds', '2');
    await win.click('[data-action="countdown-start"]');
    await win.waitForTimeout(400);
    data = readData();
    assert.equal(data.countdown.running, true);
    assert.equal(data.countdown.remainingMs, 2000);
    assert.match(await win.locator('#countdownDisplay').innerText(), /^00:00:0[1-2]$/);
    await win.waitForTimeout(2200);
    data = await waitForData((d) => d.countdown.finishedAt > 0 && !d.countdown.running, 4000);
    assert.equal(data.countdown.remainingMs, 0);
    assert.match(await win.locator('#countdownCard').innerText(), /时间到/);
    assert.equal(await win.locator('#countdownDisplay').innerText(), '00:00:00');
    float = await floatInfo();
    assert.equal(float.visible, true, 'bubble stays visible with time-up state until reset');
    const floatPage2 = app.windows().find((page) => page !== win);
    await floatPage2.waitForTimeout(250);
    const finishedBubble = await floatPage2.evaluate(() => ({
      mode: document.getElementById('ball')?.dataset.mode,
      label: document.getElementById('singleLabel')?.textContent,
      time: document.getElementById('singleTime')?.textContent,
    }));
    assert.equal(finishedBubble.mode, 'finished');
    assert.equal(finishedBubble.label, '时间到');
    assert.equal(finishedBubble.time, '00:00');
    await floatPage2.screenshot({ path: path.join(shotsDir, 'e2e-v112-bubble-done.png'), omitBackground: true });
    await win.click('[data-action="countdown-reset"]');
    await win.waitForTimeout(400);
    assert.equal(readData().countdown.finishedAt, 0);
    assert.equal((await floatInfo()).visible, false);

    // A running stopwatch survives an app restart and re-shows its bubble on launch.
    await win.click('[data-action="stopwatch-start"]');
    await win.waitForTimeout(650);
    await close();
    await launch();
    await win.waitForTimeout(900);
    data = readData();
    assert.equal(data.stopwatch.running, true, 'stopwatch keeps running across restart');
    float = await floatInfo();
    assert.ok(float && float.visible, 'bubble should reappear on launch when a stopwatch is running');
    assert.equal(await win.locator('.view.active').getAttribute('id'), 'view-home');
    await win.evaluate(() => window.quietime.stopwatch('reset'));
    await win.waitForTimeout(500);
    data = readData();
    assert.equal(data.stopwatch.running, false);
    assert.equal(data.stopwatch.elapsedMs, 0);
    assert.equal((await floatInfo()).visible, false);
    logStep('stopwatch + 2s countdown drive the floating bubble; pause/reset/time-up work; running stopwatch restored after restart');
  });

  assert.deepEqual(pageErrors, [], 'no page errors in main v1.1 profile');
  await close();

  /* ================= profile 2: rules / overrides / skip / pause / awake editor ================= */
  freshProfile('v11-rules');
  await launch();

  await test('new repeat rules save from the editor and via API', async () => {
    await win.click('[data-action="nav"][data-tab="schedules"]');
    await win.waitForTimeout(400);
    const workday = await win.evaluate(() =>
      window.quietime.createSchedule({
        name: '工作日校准',
        action: 'mute',
        hour: 9,
        minute: 0,
        restore: true,
        durationMin: 30,
        repeat: { type: 'weekdays' },
        enabled: true,
      })
    );
    assert.equal(workday.ok, true, JSON.stringify(workday));
    const created = workday.schedule;
    assert.equal(created.nextRunAt, expectedNext(created));
    await win.waitForTimeout(400);

    // biweekly via the real editor UI
    await win.click('.add-btn');
    await win.waitForSelector('.sheet-layer');
    await win.waitForTimeout(250);
    await win.fill('#nameInput', '隔周例会');
    await win.click('[data-repeat="biweekly"]');
    for (const d of [2, 4, 5]) await win.click(`#weekdayRow [data-day="${d}"]`);
    await win.waitForTimeout(200);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-editor-biweekly.png') });
    await win.click('#sheetDone');
    await win.waitForSelector('.sheet-layer', { state: 'detached', timeout: 5000 }).catch(() => {});
    let data = await waitForData((d) => d.schedules.some((s) => s.name === '隔周例会'));
    let bi = data.schedules.find((s) => s.name === '隔周例会');
    assert.equal(bi.repeat.type, 'biweekly');
    assert.deepEqual(bi.repeat.days, [1, 3]);
    assert.equal(bi.repeat.anchor, scheduler.formatDateKey(scheduler.parseDateKey(bi.repeat.anchor)));
    assert.ok(bi.nextRunAt > Date.now());
    assert.equal(bi.nextRunAt, expectedNext(bi));
    assert.match(await cardByName('隔周例会').innerText(), /隔周一、三/);

    // cycle via the real editor UI
    await win.click('.add-btn');
    await win.waitForSelector('.sheet-layer');
    await win.waitForTimeout(250);
    await win.fill('#nameInput', '轮班测试');
    await win.click('[data-repeat="cycle"]');
    await win.click('[data-cycle="work"][data-delta="-1"]');
    await win.click('[data-cycle="work"][data-delta="-1"]');
    await win.click('[data-cycle="rest"][data-delta="1"]');
    await win.waitForTimeout(150);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-editor-cycle.png') });
    await win.click('#sheetDone');
    await win.waitForSelector('.sheet-layer', { state: 'detached', timeout: 5000 }).catch(() => {});
    data = await waitForData((d) => d.schedules.some((s) => s.name === '轮班测试'));
    const cycle = data.schedules.find((s) => s.name === '轮班测试');
    assert.equal(cycle.repeat.type, 'cycle');
    assert.equal(cycle.repeat.workDays, 2);
    assert.equal(cycle.repeat.restDays, 3);
    assert.equal(cycle.repeat.anchor, dateKey(new Date()));
    assert.ok(cycle.nextRunAt > Date.now());

    const extras = [
      ['大小周值班', { type: 'bigsmall', anchor: dateKey(new Date()) }],
      ['每月第二个周一', { type: 'monthlyNth', nth: 2, weekday: 1 }],
      ['每月最后工作日', { type: 'monthlyWorkday', which: 'last' }],
    ];
    for (const [name, repeat] of extras) {
      const r = await win.evaluate(
        (payload) => window.quietime.createSchedule(payload),
        { name, action: 'mute', hour: 10, minute: 0, restore: false, durationMin: 30, repeat, enabled: true }
      );
      assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`);
      assert.equal(r.schedule.nextRunAt, expectedNext(r.schedule), `${name} nextRunAt should follow the rule`);
      assert.ok(r.schedule.nextRunAt > Date.now());
    }
    logStep('biweekly & cycle saved from editor; bigsmall / monthlyNth / monthlyWorkday saved via API with valid next runs');
  });

  await test('company workday exceptions change statutory next run and can be removed', async () => {
    let data = readData();
    const sched = data.schedules.find((s) => s.name === '工作日校准');
    const oldNext = sched.nextRunAt;
    const nextKey = scheduler.formatDateKey(new Date(oldNext));
    assert.equal(oldNext, expectedNext(sched));

    await win.click('[data-action="nav"][data-tab="settings"]');
    await win.waitForTimeout(350);
    await win.fill('#overrideDate', nextKey);
    await win.click('[data-action="add-override"]');
    data = await waitForData((d) => d.workdayOverrides.off.includes(nextKey));
    const after = data.schedules.find((s) => s.name === '工作日校准');
    assert.notEqual(after.nextRunAt, oldNext, 'next run should move past the company holiday');
    scheduler.setWorkdayOverrides({ off: data.workdayOverrides.off, work: data.workdayOverrides.work });
    const expectedAfterHoliday = scheduler.computeNextRun(sched, new Date(oldNext + 60000));
    scheduler.setWorkdayOverrides({ off: [], work: [] });
    assert.equal(after.nextRunAt, expectedAfterHoliday, 'next run skips the company holiday and lands on the next workday');
    assert.match(await win.locator('#overrideCard').innerText(), /放假/);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-overrides.png') });

    await win.click(`#overrideCard [data-action="remove-override"][data-date="${nextKey}"]`);
    data = await waitForData((d) => d.workdayOverrides.off.length === 0);
    assert.equal(data.schedules.find((s) => s.name === '工作日校准').nextRunAt, oldNext);
    await win.click('[data-action="nav"][data-tab="schedules"]');
    await win.waitForTimeout(350);
    logStep(`company holiday ${nextKey} skipped and removed, next run returned to ${scheduler.formatDateKey(new Date(oldNext))}`);
  });

  await test('skip next / pause until date / resume work from the card menu', async () => {
    let data = readData();
    const sched0 = data.schedules.find((s) => s.name === '工作日校准');
    const firstNext = sched0.nextRunAt;
    const firstKey = scheduler.formatDateKey(new Date(firstNext));

    await openCardMenu('工作日校准');
    await win.click('.ctx-item[data-menu-action="skip-next"]');
    data = await waitForData((d) => {
      const s = d.schedules.find((x) => x.name === '工作日校准');
      return s.skipDates.includes(firstKey);
    });
    let sched = data.schedules.find((s) => s.name === '工作日校准');
    const afterSkip = sched.nextRunAt;
    assert.notEqual(afterSkip, firstNext);
    assert.equal(afterSkip, expectedNext(sched));
    assert.ok(afterSkip > firstNext);
    await win.waitForTimeout(350);
    assert.match(await cardByName('工作日校准').innerText(), /已跳过 1 次/);

    // Pause through the dialog until a date two days after the skipped occurrence.
    const base = new Date(afterSkip);
    const pauseKey = dateKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + 2));
    await openCardMenu('工作日校准');
    await win.click('.ctx-item[data-menu-action="pause"]');
    await win.waitForSelector('.mini-dialog');
    await win.waitForTimeout(220);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-pause.png') });
    await win.fill('#pauseDate', pauseKey);
    await win.click('#pauseConfirm');
    data = await waitForData((d) => d.schedules.find((x) => x.name === '工作日校准').pausedUntil !== null);
    sched = data.schedules.find((s) => s.name === '工作日校准');
    const expectedUntil = new Date(Number(pauseKey.slice(0, 4)), Number(pauseKey.slice(5, 7)) - 1, Number(pauseKey.slice(8, 10)) + 1).getTime() - 1;
    assert.equal(sched.pausedUntil, expectedUntil);
    assert.equal(sched.nextRunAt, expectedNext(sched));
    assert.ok(scheduler.formatDateKey(new Date(sched.nextRunAt)) > pauseKey, 'next run must be after the paused date');
    await win.waitForTimeout(350);
    assert.match(await cardByName('工作日校准').innerText(), /已暂停至/);

    await openCardMenu('工作日校准');
    await win.click('.ctx-item[data-menu-action="resume"]');
    data = await waitForData((d) => d.schedules.find((x) => x.name === '工作日校准').pausedUntil === null);
    sched = data.schedules.find((s) => s.name === '工作日校准');
    assert.equal(sched.nextRunAt, afterSkip, 'resume returns to the first non-skipped occurrence');
    assert.equal(await cardByName('工作日校准').locator('.pill-paused').count(), 0);
    logStep(`skipped ${firstKey}, paused through ${pauseKey}, resumed back to ${scheduler.formatDateKey(new Date(afterSkip))}`);
  });

  await test('keep-awake schedule supports end-time input and follow-up action in the editor', async () => {
    const create = await win.evaluate(() =>
      window.quietime.createSchedule({
        name: '夜间下载',
        action: 'awake',
        hour: 23,
        minute: 30,
        durationMin: 60,
        afterAction: 'sleep',
        repeat: { type: 'daily' },
        enabled: true,
      })
    );
    assert.equal(create.ok, true, JSON.stringify(create));
    await win.waitForTimeout(450);
    assert.match(await cardByName('夜间下载').innerText(), /保持唤醒 1 小时 → 睡眠/);

    await cardByName('夜间下载').click();
    await win.waitForSelector('.sheet-layer');
    await win.waitForTimeout(300);
    assert.equal(await win.locator('#restoreTitle').innerText(), '保持唤醒时长');
    await win.click('#durationModeSeg [data-duration-mode="end"]');
    await win.fill('#endTimeInput', '07:00');
    await win.waitForTimeout(250);
    const hint = await win.locator('#endTimeHint').innerText();
    assert.match(hint, /次日 07:00/);
    assert.match(hint, /共 7 小时 30 分/);
    await win.click('#afterActionSeg [data-after="displayOff"]');
    await win.waitForTimeout(150);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-editor-awake.png') });
    await win.click('#sheetDone');
    await win.waitForSelector('.sheet-layer', { state: 'detached', timeout: 5000 }).catch(() => {});
    const data = await waitForData((d) => {
      const s = d.schedules.find((x) => x.name === '夜间下载');
      return s && s.durationMin === 450;
    });
    const sched = data.schedules.find((s) => s.name === '夜间下载');
    assert.equal(sched.afterAction, 'displayOff');
    assert.equal(sched.durationMin, 450);
    assert.equal(sched.restore, false);
    await win.waitForTimeout(350);
    assert.match(await cardByName('夜间下载').innerText(), /保持唤醒 7 小时 30 分 → 关屏/);
    logStep('awake schedule edited to end-time mode: 23:30 → next-day 07:00 = 7h30m, follow-up changed to display-off');
  });

  assert.deepEqual(pageErrors, [], 'no page errors in v1.1 rules profile');
  await close();

  /* ================= profile 3: seeded engine checks (awake + focus transitions) ================= */
  freshProfile('v11-engine');
  {
    const start = new Date(Date.now() - 60 * 1000);
    writeData({
      version: 1,
      schedules: [
        {
          name: '夜间维护',
          action: 'awake',
          volume: 30,
          hour: start.getHours(),
          minute: start.getMinutes(),
          restore: false,
          durationMin: 10,
          afterAction: 'none',
          repeat: { type: 'daily' },
          enabled: true,
          id: 'seed-awake',
          createdAt: Date.now() - 3600000,
          lastRunAt: null,
          lastStatus: null,
          lastError: null,
          lastHandledOccurrence: null,
          skipDates: [],
          pausedUntil: null,
        },
      ],
      sessions: [],
      timers: [],
      focus: null,
      baseline: null,
      settings: { reminders: false, notifications: false },
      meta: {},
    });
  }
  await launch();

  await test('keep-awake occurrence inside its window catches up on boot and expires cleanly', async () => {
    let data = await waitForData((d) => d.awakeSession);
    const sched = data.schedules.find((s) => s.id === 'seed-awake');
    const occ = scheduler.findPreviousOccurrence(sched, new Date());
    assert.ok(occ, 'previous awake occurrence should exist');
    assert.equal(data.awakeSession.endAt, occ + 10 * 60000, 'awake end keeps original start + duration');
    assert.equal(data.awakeSession.afterAction, 'none');
    await win.waitForSelector('#activeBox[data-kind="awake"]', { timeout: 4000 });
    assert.match(await win.locator('#activeBox').innerText(), /保持唤醒 · 夜间维护/);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-awake.png') });
    assert.equal(data.schedules[0].lastStatus, 'done');
    logStep('seeded awake window caught up: blocker session ends at original start + 10 min');

    await close();
    data = readData();
    data.awakeSession.endAt = Date.now() + 900;
    writeData(data);
    await launch();
    data = await waitForData((d) => d.awakeSession === null, 5000);
    assert.equal(data.awakeSession, null);
    assert.equal(await win.locator('#activeBox').count(), 0, 2000);
    logStep('awake session expired at its end time, cleared without follow-up action');
  });

  await test('focus cycle advances focus → break → next cycle and stops restoring baseline', async () => {
    await close();
    let data = readData();
    data.schedules = [];
    const now = Date.now();
    data.focus = {
      id: 'seed-focus',
      label: '专注循环',
      phase: 'focus',
      cycle: 1,
      cycles: 2,
      focusMin: 25,
      breakMin: 5,
      phaseStartedAt: now - 2000,
      phaseEndAt: now - 500,
      startedAt: now - 2000,
      baseline: { muted: false, volume: 80 },
    };
    writeData(data);
    await launch();
    data = await waitForData((d) => d.focus && d.focus.phase === 'break', 5000);
    assert.equal(data.focus.cycle, 1, 'break still belongs to cycle 1');
    assert.ok(data.focus.phaseEndAt > Date.now() + 4 * 60000, 'break lasts ~5 minutes');
    await win.waitForSelector('#activeBox[data-kind="focus"]', { timeout: 4000 });
    assert.match(await win.locator('#activeBox').innerText(), /休息中 · 第 1\/2 轮/);
    await waitAudio((s) => s.muted === false);
    const afterBreakStart = data.stats.focusMin;
    assert.ok(afterBreakStart >= 1, 'completed focus phase minutes were recorded');

    await close();
    data = readData();
    data.focus.phase = 'break';
    data.focus.phaseStartedAt = Date.now() - 2000;
    data.focus.phaseEndAt = Date.now() - 300;
    writeData(data);
    helper('unmute');
    await launch();
    data = await waitForData((d) => d.focus && d.focus.cycle === 2 && d.focus.phase === 'focus', 5000);
    await waitAudio((s) => s.muted === true);
    await win.waitForSelector('#activeBox[data-kind="focus"]', { timeout: 4000 });
    assert.match(await win.locator('#activeBox').innerText(), /专注中 · 第 2\/2 轮/);
    assert.ok(data.focus.phaseEndAt > Date.now() + 24 * 60000, 'cycle 2 runs for ~25 minutes');
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-focus-cycle2.png') });

    await win.click('#activeBox [data-action="focus-stop"]');
    data = await waitForData((d) => d.focus === null, 5000);
    await waitAudio((s) => s.muted === false && Math.abs(s.volume - 80) <= 1);
    assert.equal(await win.locator('#activeBox').count(), 0);
    logStep('seeded focus moved focus→break, break→cycle 2 (muted again), manual stop restored unmuted 80%');
  });

  assert.deepEqual(pageErrors, [], 'no page errors in seeded engine profile');
  await close();

  /* ================= profile 4: failed restore is persisted & retried ================= */
  freshProfile('v11-pending-restore');
  helper('restore', '80', '1');
  {
    const now = Date.now();
    writeData({
      version: 1,
      schedules: [],
      sessions: [
        { id: 'due-session', scheduleId: null, label: '上班', action: 'mute', volume: 30, startedAt: now - 9 * 3600 * 1000, endAt: now - 60 * 1000 },
      ],
      baseline: { muted: false, volume: 80 },
      timers: [],
      focus: null,
      awakeSession: null,
      settings: { notifications: false, reminders: false },
      meta: {},
    });
  }
  await test('failed boot restore is kept as pendingRestore, shown on home, retried and recovered on next launch', async () => {
    // First launch: helper is unavailable -> restore fails but baseline must not be lost.
    await launch({ QUIETIME_HELPER: path.join(profileDir, 'missing-helper.exe') });
    let data = await waitForData((d) => d.pendingRestore, 7000);
    assert.equal(data.sessions.length, 0, 'expired session is retired');
    assert.equal(data.baseline, null);
    assert.equal(data.pendingRestore.volume, 80);
    assert.equal(data.pendingRestore.muted, false);
    assert.equal(data.pendingRestore.label, '上班');
    assert.equal(helper('status').muted, true, 'system stays muted while the helper is unavailable');
    await win.waitForSelector('#activeBox[data-kind="pending-restore"]', { timeout: 4000 });
    assert.match(await win.locator('#activeBox').innerText(), /恢复声音 · 自动重试中/);
    assert.match(await win.locator('#activeBox').innerText(), /立即恢复声音/);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v11-pending-restore.png') });
    data = await waitForData((d) => d.pendingRestore && d.pendingRestore.attempts >= 1, 7000);
    assert.ok(data.pendingRestore.nextRetryAt > Date.now() - 500, 'backoff schedules the next retry');
    logStep('failed restore after expiry kept baseline as pendingRestore, box shown, retry attempt counted');
    await close();

    // Second launch with a working helper: pending restore is retried immediately and succeeds.
    await launch();
    await waitAudio((s) => s.muted === false && Math.abs(s.volume - 80) <= 1, 7000);
    data = await waitForData((d) => d.pendingRestore === null, 4000);
    assert.equal(data.sessions.length, 0);
    assert.equal(data.baseline, null);
    await win.waitForFunction(() => !document.querySelector('#activeBox'), null, { timeout: 3000 });
    logStep('pendingRestore retried on the next launch, restored unmuted 80% and cleared');
  });
  assert.deepEqual(pageErrors, [], 'no page errors in pending restore profile');
  await close();

  /* ================= profile 5: schedule toggle motion ================= */
  freshProfile('v123-sched-motion');
  await launch();
  await win.evaluate(async () => {
    const mk = (p) => window.quietime.createSchedule(p);
    await mk({ name: '动效甲', action: 'mute', hour: 18, minute: 0, restore: false, durationMin: 30, repeat: { type: 'daily' }, enabled: true });
    await mk({ name: '动效乙', action: 'mute', hour: 8, minute: 0, restore: false, durationMin: 30, repeat: { type: 'daily' }, enabled: true });
    await mk({ name: '动效丙', action: 'mute', hour: 12, minute: 0, restore: false, durationMin: 30, repeat: { type: 'daily' }, enabled: true });
  });
  await win.waitForTimeout(500);
  await win.click('[data-action="nav"][data-tab="schedules"]');
  await win.waitForTimeout(500);

  await test('toggling a schedule plays bright↔dim fade, lifts the card and FLIPs the list both ways', async () => {
    const cards = win.locator('#view-schedules .schedule-card');
    assert.equal(await cards.count(), 3);
    const target = await cards.nth(1).locator('.s-name').innerText();
    const probe = (dir) =>
      win.evaluate(({ targetName, dir }) => {
        const list = [...document.querySelectorAll('#view-schedules .schedule-card')];
        const el = list.find((c) => c.querySelector('.s-name').textContent === targetName);
        if (!el) return { missing: true };
        const anims = document.getAnimations();
        const isCard = (a, node) => a.effect && a.effect.target === node;
        const isBody = (a) => a.effect && a.effect.target && a.effect.target.classList && a.effect.target.classList.contains('s-body');
        return {
          dir: el.dataset.motionDir || '',
          off: el.classList.contains('is-off'),
          lifted: el.classList.contains('is-reordering'),
          last: list[list.length - 1] === el,
          flips: anims.filter((a) => !isCard(a, el) && a.effect && a.effect.target && a.effect.target.classList && a.effect.target.classList.contains('schedule-card')).length,
          fade: anims.some((a) => isCard(a, el) && a.effect.getTiming().duration === 460),
          body: anims.some((a) => isBody(a) && a.effect.target.closest('.schedule-card') === el),
          knob: anims.some((a) => isCard(a, el.querySelector('.switch-knob'))),
        };
      }, { targetName: target, dir });

    await cards.nth(1).locator('.switch').click();
    await win.waitForFunction(() => Boolean(document.querySelector('.schedule-card[data-motion-dir="off"]')), null, { timeout: 2500 });
    const off = await probe('off');
    assert.equal(off.dir, 'off');
    assert.equal(off.off, true);
    assert.equal(off.lifted, true, 'toggled-off card lifts while gliding to the disabled section');
    assert.equal(off.last, true, 'toggled-off card lands at the end of the list');
    assert.ok(off.flips >= 1, 'other cards FLIP to their new positions');
    assert.equal(off.fade, true, 'card surface fades bright→dim');
    assert.equal(off.body, true, 'card content fades bright→dim');
    assert.equal(off.knob, true, 'switch knob slides off');
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v123-toggle-off.png') });
    await win.waitForTimeout(750);

    await win.locator('#view-schedules .schedule-card', { hasText: target }).locator('.switch').click();
    await win.waitForFunction(() => Boolean(document.querySelector('.schedule-card[data-motion-dir="on"]')), null, { timeout: 2500 });
    const on = await probe('on');
    assert.equal(on.dir, 'on');
    assert.equal(on.off, false);
    assert.equal(on.lifted, true, 're-enabled card lifts while gliding back to its slot');
    assert.equal(on.last, false, 're-enabled card leaves the disabled section');
    assert.ok(on.flips >= 1, 'other cards FLIP back');
    assert.equal(on.fade, true, 'card surface fades dim→bright');
    assert.equal(on.body, true, 'card content fades dim→bright');
    assert.equal(on.knob, true, 'switch knob slides on');
    await win.screenshot({ path: path.join(shotsDir, 'e2e-v123-toggle-on.png') });
    await win.waitForTimeout(750);
    const order = await win.evaluate(() => [...document.querySelectorAll('#view-schedules .schedule-card')].map((c) => c.querySelector('.s-name').textContent));
    assert.equal(order[1], target, 're-enabled card returns to its sorted slot');
    logStep('toggle off/on: card fades bright↔dim, lifts above rows and FLIP-reorders while other cards glide');
  });
  assert.deepEqual(pageErrors, [], 'no page errors in schedule motion profile');
  await close();

  /* ================= profile 6: overall motion polish ================= */
  freshProfile('v124-motion-polish');
  await launch();

  await test('tab transitions stagger content, slide the nav pill and stagger context-menu items', async () => {
    await win.evaluate(async () => {
      const mk = (p) => window.quietime.createSchedule(p);
      await mk({ name: '动效示例一', action: 'mute', hour: 18, minute: 0, restore: false, durationMin: 30, repeat: { type: 'daily' }, enabled: true });
      await mk({ name: '动效示例二', action: 'mute', hour: 8, minute: 0, restore: false, durationMin: 30, repeat: { type: 'daily' }, enabled: true });
    });
    await win.waitForTimeout(400);
    const pillBefore = await win.evaluate(() => {
      const pill = document.querySelector('.nav-pill');
      return { exists: Boolean(pill), transform: pill ? pill.style.transform : '' };
    });
    assert.equal(pillBefore.exists, true, 'sliding nav pill exists');
    assert.match(pillBefore.transform, /translate3d\(0px, 0px, 0px\)/);

    await win.click('[data-action="nav"][data-tab="schedules"]');
    const enter = await win.evaluate(() => {
      const view = document.querySelector('#view-schedules');
      const pill = document.querySelector('.nav-pill');
      const cards = [...view.querySelectorAll('.schedule-card')];
      const running = view.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
      return {
        running: running.length,
        cardStagger: cards.some((c) => c.getAnimations().some((a) => a.playState === 'running')),
        pillTransform: pill ? pill.style.transform : '',
        activeTab: document.querySelector('.nav-item.active')?.dataset.tab,
      };
    });
    assert.equal(enter.activeTab, 'schedules');
    assert.ok(enter.running >= 2, 'page-head / content stagger animations are running on tab enter');
    assert.notEqual(enter.pillTransform, pillBefore.transform, 'nav pill glides to the newly active item');
    await win.waitForTimeout(800);

    await win.locator('.schedule-card').first().click({ button: 'right' });
    await win.waitForSelector('.ctx-menu');
    const menu = await win.evaluate(() => {
      const items = [...document.querySelectorAll('.ctx-menu > .ctx-item')];
      return {
        items: items.length,
        itemAnims: items.filter((el) => el.getAnimations().some((a) => a.animationName === 'ctxItemIn')).length,
        menuAnim: document.querySelector('.ctx-menu').getAnimations().some((a) => a.animationName === 'ctxIn'),
      };
    });
    assert.ok(menu.items >= 5);
    assert.equal(menu.menuAnim, true, 'context menu uses the springy ctxIn entrance');
    assert.equal(menu.itemAnims, menu.items, 'every context-menu item fades/slides in stagger order');
    await win.keyboard.press('Escape');
    await win.waitForTimeout(300);
    logStep('tab enter staggers content with the sliding nav pill; context menu items stagger in');
  });

  await test('active session cards pop in, template hover micro-effects run and reduced motion opts out', async () => {
    await win.click('[data-action="nav"][data-tab="home"]');
    await win.waitForTimeout(750);
    await win.locator('#quickPanel .qchip').first().click();
    await win.waitForSelector('#activeBox', { timeout: 5000 });
    const box = await win.evaluate(() => {
      const el = document.querySelector('#activeBox');
      return {
        key: el.dataset.activeKey || '',
        anims: el.getAnimations().filter((a) => a.playState === 'running').map((a) => a.effect.getTiming().duration),
      };
    });
    assert.match(box.key, /^session:/);
    assert.ok(box.anims.includes(380), 'active box pops in with the 380ms spring entrance');
    await waitAudio((s) => s.muted === true);
    await win.click('#activeBox [data-action="restore-all"]');
    await waitAudio((s) => s.muted === false);
    await win.waitForTimeout(500);

    await win.click('[data-action="nav"][data-tab="templates"]');
    await win.waitForTimeout(800);
    const card = win.locator('.template-card').first();
    await card.hover();
    await win.waitForTimeout(380);
    const hover = await win.evaluate(() => {
      const c = document.querySelector('.template-card');
      return {
        card: getComputedStyle(c).transform,
        glyph: getComputedStyle(c.querySelector('.t-glyph')).transform,
        time: getComputedStyle(c.querySelector('.t-art-time')).transform,
      };
    });
    assert.notEqual(hover.card, 'none', 'template card lifts on hover');
    assert.notEqual(hover.glyph, 'none', 'template glyph tilts/scales on hover');
    assert.notEqual(hover.time, 'none', 'template time nudges on hover');

    await win.emulateMedia({ reducedMotion: 'reduce' });
    await win.click('[data-action="nav"][data-tab="home"]');
    await win.waitForTimeout(120);
    const reduced = await win.evaluate(() => ({
      media: matchMedia('(prefers-reduced-motion: reduce)').matches,
      running: document.querySelector('#view-home').getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length,
    }));
    assert.equal(reduced.media, true);
    assert.equal(reduced.running, 0, 'reduced-motion skips view/content entrance animations');
    await win.emulateMedia({ reducedMotion: 'no-preference' });
    await win.waitForTimeout(200);
    logStep('active box pops in, template hover micro-effects run and prefers-reduced-motion skips motion');
  });
  assert.deepEqual(pageErrors, [], 'no page errors in motion polish profile');
  await close();

  console.log(`\n${passed} v1.1 test group(s) passed.`);
} catch (error) {
  console.error('\nE2E v1.1 FAILED:', error);
  process.exitCode = 1;
} finally {
  await close();
  const restored = restoreBaseline(initial);
  console.log('Restored original audio state:', JSON.stringify(restored));
}
