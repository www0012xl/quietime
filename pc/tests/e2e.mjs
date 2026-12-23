/**
 * End-to-end regression suite for 静刻 (Quietime) — drives the real Electron app,
 * the real Windows audio helper, the real JSON store and the real clock.
 *
 * Run:  node tests/e2e.mjs
 * Requires: built helper (native/target/release/quietime-helper.exe) + installed npm deps.
 * The user's original mute/volume state is captured first and restored in `finally`.
 */
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

const initial = helper('status');
if (!initial.ok) {
  console.error('Audio helper is not usable, cannot run E2E:', initial);
  process.exit(1);
}
console.log('Initial audio state:', JSON.stringify(initial));

let profileDir = null;
let dataFile = null;
let app = null;
let win = null;
let pageErrors = [];

function freshProfile(name) {
  const dir = path.join(profilesRoot, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  profileDir = dir;
  dataFile = path.join(dir, 'quietime-data.json');
  return dir;
}
function readData() {
  return JSON.parse(fs.readFileSync(dataFile, 'utf8'));
}
function envFor(dir) {
  const env = { ...process.env, QUIETIME_USER_DATA: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

async function launch() {
  app = await electron.launch({ args: ['.'], cwd: root, env: envFor(profileDir), timeout: 30000 });
  win = await app.firstWindow({ timeout: 20000 });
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
async function setWheel(id, value) {
  await win.evaluate(
    ({ id: elId, value: v }) => {
      const el = document.getElementById(elId);
      el.scrollTop = v * 44;
      el.dispatchEvent(new Event('scroll'));
    },
    { id, value }
  );
  await win.waitForTimeout(280);
}
async function waitAudio(predicate, timeout = 7000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    last = helper('status');
    if (last.ok && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Audio state did not reach expectation. Last: ${JSON.stringify(last)}`);
}

function baseSchedule(overrides) {
  return {
    id: `seed-${Math.random().toString(36).slice(2)}`,
    name: '种子日程',
    action: 'volume',
    volume: 30,
    hour: 10,
    minute: 0,
    restore: true,
    durationMin: 5,
    repeat: { type: 'daily' },
    enabled: true,
    createdAt: Date.now() - 3600000,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    lastHandledOccurrence: null,
    ...overrides,
  };
}
function seedProfile(name, schedules) {
  const dir = freshProfile(name);
  fs.writeFileSync(
    dataFile,
    JSON.stringify(
      {
        version: 1,
        schedules,
        sessions: [],
        baseline: null,
        windowSize: null,
        settings: { launchAtLogin: false, closeToTray: true, notifications: false },
        stats: { runs: 0 },
        meta: { trayHintShown: false },
        updatedAt: Date.now(),
      },
      null,
      2
    )
  );
  return dir;
}

let passed = 0;
async function test(name, fn) {
  // Every test starts from a clean audio baseline so failures never cascade.
  const current = helper('status');
  if (current.ok && (current.muted !== initial.muted || Math.abs(current.volume - initial.volume) > 1)) {
    restoreBaseline(initial);
  }
  await fn();
  passed += 1;
  console.log(`PASS ${String(passed).padStart(2, '0')} — ${name}`);
}

try {
  /* ---------------- profile: main ---------------- */
  freshProfile('main');
  await launch();

  await test('fresh launch opens the home page only, with a comfortable centered window', async () => {
    const facts = await app.evaluate(({ app: electronApp, BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows()[0];
      const d = screen.getPrimaryDisplay();
      return {
        bounds: w.getBounds(),
        workArea: d.workArea,
        version: electronApp.getVersion(),
      };
    });
    const dom = await win.evaluate(() => {
      const main = document.querySelector('#main');
      return {
        title: document.title,
        activeView: document.querySelector('.view.active')?.id,
        sheetOpen: Boolean(document.querySelector('.sheet-layer')),
        emptyVisible: Boolean(document.querySelector('.empty')),
        heroTitle: document.querySelector('.hero-title')?.textContent,
        scrollHeight: main.scrollHeight,
        clientHeight: main.clientHeight,
        viewport: [innerWidth, innerHeight],
      };
    });
    console.log('  window:', JSON.stringify(facts.bounds), 'workArea:', JSON.stringify(facts.workArea), 'viewport:', dom.viewport);
    assert.equal(dom.title, '静刻');
    assert.equal(dom.activeView, 'view-schedules');
    assert.equal(dom.sheetOpen, false, 'no editor/new-schedule sheet may open on launch');
    assert.equal(dom.emptyVisible, true);
    assert.equal(dom.heroTitle, initial.muted ? '此刻，万籁俱寂' : '声音已开启');
    assert.equal(facts.version, '1.0.1');
    // Default size must be clearly smaller than the full work area: 1080×720-ish with visible margins.
    const { bounds, workArea } = facts;
    assert.ok(bounds.width <= 1088 && bounds.width >= 1060, `unexpected default width ${bounds.width}`);
    assert.ok(bounds.height <= 736 && bounds.height >= 696, `unexpected default height ${bounds.height}`);
    assert.ok(workArea.width - bounds.width >= 200, 'window should leave a healthy horizontal margin');
    assert.ok(workArea.height - bounds.height >= 60, 'window should leave a healthy vertical margin');
    const cx = workArea.x + (workArea.width - bounds.width) / 2;
    const cy = workArea.y + (workArea.height - bounds.height) / 2;
    assert.ok(Math.abs(bounds.x - cx) <= 5, `window not horizontally centered: x=${bounds.x}, expected≈${cx}`);
    assert.ok(Math.abs(bounds.y - cy) <= 5, `window not vertically centered: y=${bounds.y}, expected≈${cy}`);
    assert.ok(dom.scrollHeight <= dom.clientHeight + 1, `empty page overflows: ${dom.scrollHeight}/${dom.clientHeight}`);
    logStep(`home only (no sheet), window ${bounds.width}×${bounds.height} centered at (${bounds.x}, ${bounds.y}), empty page ${dom.scrollHeight}/${dom.clientHeight}`);
  });

  await test('hero mute button controls real Windows audio and back', async () => {
    await win.click('.hero [data-action="hero-mute"]');
    const toggled = await waitAudio((s) => s.muted === !initial.muted);
    await win.waitForFunction(
      (expected) => document.querySelector('.hero')?.classList.contains('is-muted') === expected,
      !initial.muted,
      { timeout: 5000 }
    );
    assert.equal(toggled.muted, !initial.muted);
    await win.click('.hero [data-action="hero-mute"]');
    await waitAudio((s) => s.muted === initial.muted);
    await win.waitForFunction(
      (expected) => document.querySelector('.hero')?.classList.contains('is-muted') === expected,
      initial.muted,
      { timeout: 5000 }
    );
    logStep('muted → unmuted → muted through the hero button, verified with quietime-helper.exe');
  });
  await close();

  /* ---------------- profile: templates ---------------- */
  freshProfile('templates');
  await launch();
  await test('templates can be discovered and added', async () => {
    await win.click('[data-action="nav"][data-tab="templates"]');
    await win.waitForTimeout(350);
    assert.equal(await win.locator('.template-card').count(), 4, '4 grid template cards');
    assert.equal(await win.locator('.feature-card').count(), 1, '1 featured template card');
    for (const key of ['night', 'lunch', 'cinema']) {
      await win.click(`[data-action="use-template"][data-template="${key}"]`);
      await win.waitForTimeout(560);
    }
    const data = readData();
    assert.deepEqual(data.schedules.map((s) => s.name).sort(), ['午间小憩', '周末影院', '夜间安眠'].sort());
    const night = data.schedules.find((s) => s.name === '夜间安眠');
    assert.equal(night.hour, 22);
    assert.equal(night.minute, 30);
    assert.equal(night.durationMin, 510);
    assert.equal(night.repeat.type, 'daily');
    const cinema = data.schedules.find((s) => s.name === '周末影院');
    assert.equal(cinema.action, 'volume');
    assert.equal(cinema.volume, 65);
    assert.equal(cinema.repeat.type, 'weekends');
    await win.click('[data-action="nav"][data-tab="schedules"]');
    await win.waitForTimeout(400);
    assert.equal(await win.locator('.schedule-card').count(), 3);
    assert.match(await win.locator('.section-title').innerText(), /我的日程\s*3/);
    logStep('added 夜间安眠 / 午间小憩 / 周末影院 and confirmed normalized schedules');
  });
  await close();
  restoreBaseline(initial);

  /* ---------------- profile: flow ---------------- */
  const baseNow = new Date();
  const meetingHour = (baseNow.getHours() + 4) % 24; // always outside its 5 min–2 h active window
  const meetingMinute = 15;
  const meetingTime = `${String(meetingHour).padStart(2, '0')}:${meetingMinute}`;
  freshProfile('flow');
  await launch();

  await test('new schedule editor validates, saves custom repeat and duration', async () => {
    await win.click('#view-schedules .add-btn');
    await win.waitForSelector('.sheet-layer');
    await win.waitForTimeout(400);
    await win.fill('#nameInput', '会议静音');
    await win.click('[data-repeat="custom"]');
    await win.click('[data-day="2"]'); // Tue off
    await win.click('[data-day="4"]'); // Thu off → Mon/Wed/Fri
    await setWheel('wheelHour', meetingHour);
    await setWheel('wheelMinute', meetingMinute);
    await win.click('#durationChips [data-preset="custom"]');
    for (let i = 0; i < 5; i += 1) await win.click('#customRow [data-step="minute"][data-delta="-5"]');
    assert.equal(await win.textContent('#stepMinute'), '5 分钟');
    await win.click('#sheetDone');
    await win.waitForTimeout(700);

    const data = readData();
    assert.equal(data.schedules.length, 1);
    const created = data.schedules.find((s) => s.name === '会议静音');
    assert.ok(created, 'new schedule persisted');
    assert.equal(created.action, 'mute');
    assert.equal(created.hour, meetingHour);
    assert.equal(created.minute, meetingMinute);
    assert.equal(created.durationMin, 5);
    assert.equal(created.restore, true);
    assert.deepEqual(created.repeat, { type: 'custom', days: [1, 3, 5] });
    assert.equal(created.enabled, true);
    assert.ok(created.nextRunAt > Date.now());
    assert.equal(data.sessions.length, 0, 'a schedule four hours ahead must not run now');
    const cardText = (await win.locator('.schedule-card', { hasText: '会议静音' }).innerText()).replace(/\s+/g, ' ');
    assert.match(cardText, /每周一、三、五/);
    assert.ok(cardText.includes(meetingTime), `card should show ${meetingTime}: ${cardText}`);
    logStep(`created 会议静音 (Mon/Wed/Fri ${meetingTime}, mute 5 min) via wheel, chips and stepper`);

    // Invalid: custom repeat with no days selected must be rejected in the sheet.
    await win.locator('.schedule-card', { hasText: '会议静音' }).click();
    await win.waitForSelector('.sheet-layer');
    await win.waitForTimeout(400);
    for (const day of [1, 3, 5]) await win.click(`#weekdayRow [data-day="${day}"]`);
    await win.click('#sheetDone');
    await win.waitForSelector('.toast-error .toast-msg');
    assert.equal(await win.textContent('.toast-error .toast-msg'), '自定义重复至少要选择一天。');
    assert.ok(await win.locator('.sheet-layer').count(), 'sheet stays open after validation error');
    assert.equal(readData().schedules.length, 1, 'nothing saved on validation error');
    logStep('rejected empty custom repeat without closing the sheet');

    // Main-process IPC validation (bypassing the sheet).
    const past = await win.evaluate(() =>
      window.quietime.createSchedule({
        name: '过去',
        action: 'mute',
        hour: 8,
        minute: 0,
        restore: false,
        durationMin: 30,
        repeat: { type: 'once', date: '2020-01-01' },
      })
    );
    assert.equal(past.ok, false);
    const badVolume = await win.evaluate(() =>
      window.quietime.createSchedule({
        name: '越界',
        action: 'volume',
        volume: 150,
        hour: 8,
        minute: 0,
        restore: false,
        durationMin: 30,
        repeat: { type: 'daily' },
      })
    );
    assert.equal(badVolume.ok, false);
    logStep(`IPC validation rejects past dates and out-of-range volume (${past.error} / ${badVolume.error})`);

    // Re-select a day and cancel so the edited draft is discarded.
    await win.click('#weekdayRow [data-day="1"]');
    await win.click('.sheet-cancel');
    await win.waitForTimeout(320);
    assert.equal(await win.locator('.sheet-layer').count(), 0);
    assert.deepEqual(readData().schedules.find((s) => s.name === '会议静音').repeat, { type: 'custom', days: [1, 3, 5] });
  });

  await test('editing switches action to volume, updates slider, restore and duration', async () => {
    await win.locator('.schedule-card', { hasText: '会议静音' }).click();
    await win.waitForSelector('.sheet-layer');
    await win.waitForTimeout(400);
    await win.click('[data-action-key="volume"]');
    assert.equal(await win.locator('#volumeCard').evaluate((el) => el.classList.contains('is-hidden')), false);
    await win.evaluate(() => {
      const slider = document.getElementById('volumeSlider');
      slider.value = '35';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await win.textContent('#volumeVal'), '35');
    await win.click('#restoreSwitch');
    assert.equal(await win.locator('#durationBlock').evaluate((el) => el.classList.contains('is-hidden')), true);
    await win.click('#restoreSwitch');
    assert.equal(await win.locator('#durationBlock').evaluate((el) => el.classList.contains('is-hidden')), false);
    await win.click('#durationChips [data-preset="120"]');
    assert.equal(await win.locator('#durationChips .chip.is-selected').innerText(), '2 小时');
    await win.click('#sheetDone');
    await win.waitForTimeout(700);

    const edited = readData().schedules.find((s) => s.name === '会议静音');
    assert.equal(edited.action, 'volume');
    assert.equal(edited.volume, 35);
    assert.equal(edited.restore, true);
    assert.equal(edited.durationMin, 120);
    assert.deepEqual(edited.repeat, { type: 'custom', days: [1, 3, 5] });
    const cardText = (await win.locator('.schedule-card', { hasText: '会议静音' }).innerText()).replace(/\s+/g, ' ');
    assert.match(cardText, /音量 35% 2 小时后恢复/);
    logStep('updated 会议静音 to volume 35% / 2h restore and verified card copy');
  });

  await test('schedule switch disables and re-enables with recomputed next run', async () => {
    const card = win.locator('.schedule-card', { hasText: '会议静音' });
    const before = readData().schedules.find((s) => s.name === '会议静音');
    await card.locator('.switch').click();
    await win.waitForTimeout(600);
    let after = readData().schedules.find((s) => s.name === '会议静音');
    assert.equal(after.enabled, false);
    assert.equal(after.nextRunAt, null);
    assert.equal(await card.locator('.switch').getAttribute('aria-checked'), 'false');
    await card.locator('.switch').click();
    await win.waitForTimeout(600);
    after = readData().schedules.find((s) => s.name === '会议静音');
    assert.equal(after.enabled, true);
    assert.ok(after.nextRunAt >= before.nextRunAt, 'nextRunAt should be recomputed forward');
    assert.equal(readData().sessions.length, 0);
    logStep('toggle off cleared nextRunAt; toggle on recomputed a future run without firing now');
  });

  await test('run-now applies real volume via session, and an expired session restores after relaunch', async () => {
    const created = await win.evaluate(
      (h) =>
        window.quietime.createSchedule({
          name: '音量试跑',
          action: 'volume',
          volume: 65,
          hour: h,
          minute: 0,
          restore: true,
          durationMin: 120,
          repeat: { type: 'daily' },
          enabled: true,
        }),
      meetingHour
    );
    assert.equal(created.ok, true, JSON.stringify(created));
    await win.waitForTimeout(500);
    assert.equal(readData().sessions.length, 0, 'inactive schedule must not catch up');

    await win.locator('.schedule-card', { hasText: '音量试跑' }).click();
    await win.waitForSelector('#runNowBtn');
    await win.waitForTimeout(400);
    const beforeRun = Date.now();
    await win.click('#runNowBtn');
    const during = await waitAudio((s) => s.muted === false && Math.abs(s.volume - 65) <= 1);
    assert.equal(during.muted, false);
    await win.waitForFunction(() => document.querySelector('.hero-desc')?.textContent.includes('音量试跑'), null, { timeout: 4000 });

    let data = readData();
    assert.equal(data.sessions.length, 1);
    assert.equal(data.sessions[0].label, '音量试跑');
    assert.equal(data.baseline.muted, initial.muted);
    assert.equal(data.baseline.volume, initial.volume);
    const expectedEnd = beforeRun + 120 * 60000;
    assert.ok(Math.abs(data.sessions[0].endAt - expectedEnd) < 8000, 'run-now session should last 120 minutes');
    assert.match(await win.locator('.hero-desc').innerText(), /「音量试跑」进行中/);
    assert.match(await win.locator('.schedule-card', { hasText: '音量试跑' }).innerText(), /进行中/);
    logStep('run-now set Windows audio to 65% (unmuted) and created a 120-minute restore session');

    await win.keyboard.press('Escape');
    await win.waitForTimeout(450);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-session.png') });

    await close();
    data = readData();
    assert.equal(data.sessions.length, 1, 'session persisted across quit');
    data.sessions[0].endAt = Date.now() - 4000;
    fs.writeFileSync(dataFile, JSON.stringify(data, null, 2));

    await launch();
    await waitAudio((s) => s.muted === initial.muted && Math.abs(s.volume - initial.volume) <= 1);
    data = readData();
    assert.equal(data.sessions.length, 0);
    assert.equal(data.baseline, null);
    const heroState = await win.evaluate(() => ({
      mutedClass: document.querySelector('.hero').classList.contains('is-muted'),
      title: document.querySelector('.hero-title').textContent,
    }));
    assert.equal(heroState.mutedClass, initial.muted);
    assert.equal(heroState.title, initial.muted ? '此刻，万籁俱寂' : '声音已开启');
    assert.equal(await win.locator('.pill-active').count(), 0);
    logStep(`after relaunch the overdue session restored the original state (muted=${initial.muted}, volume=${initial.volume}%)`);
  });

  await test('settings switches persist and test notification reports a result', async () => {
    await win.click('[data-action="nav"][data-tab="settings"]');
    await win.waitForTimeout(350);
    const notifications = win.locator('[data-action="toggle-setting"][data-key="notifications"]');
    await notifications.click();
    await win.waitForTimeout(500);
    assert.equal(readData().settings.notifications, false);
    await notifications.click();
    await win.waitForTimeout(500);
    assert.equal(readData().settings.notifications, true);

    const launchSwitch = win.locator('[data-action="toggle-setting"][data-key="launchAtLogin"]');
    await launchSwitch.click();
    await win.waitForTimeout(500);
    assert.equal(readData().settings.launchAtLogin, true);
    await launchSwitch.click();
    await win.waitForTimeout(500);
    assert.equal(readData().settings.launchAtLogin, false);

    await win.click('[data-action="test-notification"]');
    await win.waitForTimeout(550);
    const toast = await win.locator('.toast').last().innerText();
    assert.match(toast, /测试通知已发送|无法发送通知/);
    logStep(`notification / launchAtLogin switches persisted; test notification toast: "${toast.replace(/\s+/g, ' ')}"`);
  });

  await test('closing the window hides to tray while keeping the app alive', async () => {
    await win.click('#winClose');
    await win.waitForTimeout(700);
    const hidden = await app.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows();
      return { count: windows.length, visible: windows[0] ? windows[0].isVisible() : null };
    });
    assert.equal(hidden.count, 1);
    assert.equal(hidden.visible, false);
    assert.equal(readData().meta.trayHintShown, true);

    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.show();
      w.focus();
    });
    await win.waitForTimeout(700);
    const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible());
    assert.equal(visible, true);
    logStep('close button hid the window to tray; app stayed alive and window was shown again');
  });

  await test('delete requires a second confirming click and removes the schedule', async () => {
    await win.click('[data-action="nav"][data-tab="schedules"]');
    await win.waitForTimeout(400);
    const countBefore = readData().schedules.length;
    await win.locator('.schedule-card', { hasText: '会议静音' }).click();
    await win.waitForSelector('.sheet-layer');
    await win.waitForTimeout(400);
    await win.click('#deleteBtn');
    assert.equal(await win.textContent('#deleteLabel'), '再点一次，确认删除');
    assert.equal(readData().schedules.length, countBefore, 'first click only arms the delete');
    await win.click('#deleteBtn');
    await win.waitForTimeout(750);
    assert.equal(readData().schedules.length, countBefore - 1);
    assert.equal(await win.locator('.schedule-card', { hasText: '会议静音' }).count(), 0);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-schedules.png') });
    logStep('first click armed, second click deleted the schedule and refreshed the list');
  });

  await test('window size is remembered after a resize and the relaunched window is centered', async () => {
    const target = { width: 1130, height: 660 };
    const actual = await app.evaluate(({ BrowserWindow }, size) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.setSize(size.width, size.height);
      return w.getSize();
    }, target);
    await win.waitForTimeout(950); // debounce is 400 ms
    const saved = readData().windowSize;
    assert.ok(saved, 'windowSize should be persisted after resizing');
    assert.ok(
      Math.abs(saved.width - actual[0]) <= 1 && Math.abs(saved.height - actual[1]) <= 1,
      `saved ${JSON.stringify(saved)} vs actual ${actual}`
    );

    await close();
    await launch();
    const facts = await app.evaluate(({ BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return { bounds: w.getBounds(), workArea: screen.getPrimaryDisplay().workArea };
    });
    const { bounds, workArea } = facts;
    console.log('  restored window:', JSON.stringify(bounds), 'saved:', JSON.stringify(saved));
    assert.ok(Math.abs(bounds.width - actual[0]) <= 3, `width not restored: ${bounds.width} vs ${actual[0]}`);
    assert.ok(Math.abs(bounds.height - actual[1]) <= 3, `height not restored: ${bounds.height} vs ${actual[1]}`);
    const cx = workArea.x + (workArea.width - bounds.width) / 2;
    const cy = workArea.y + (workArea.height - bounds.height) / 2;
    assert.ok(Math.abs(bounds.x - cx) <= 5, 'restored window should be horizontally centered');
    assert.ok(Math.abs(bounds.y - cy) <= 5, 'restored window should be vertically centered');
    await win.screenshot({ path: path.join(shotsDir, 'e2e-window-resized.png') });
    logStep(`remembered ${saved.width}×${saved.height}, relaunched centered at (${bounds.x}, ${bounds.y})`);
  });
  await close();

  /* ---------------- profile: catchup (boot inside an active restore window) ---------------- */
  const catchStartMs = Math.floor((Date.now() - 2 * 60000) / 60000) * 60000;
  const catchStart = new Date(catchStartMs);
  seedProfile('catchup', [
    baseSchedule({
      id: 'catchup-volume',
      name: '开机补执行校验',
      action: 'volume',
      volume: 42,
      hour: catchStart.getHours(),
      minute: catchStart.getMinutes(),
      restore: true,
      durationMin: 5,
      repeat: { type: 'daily' },
    }),
  ]);
  await test('booting inside an active restore window catches up immediately and restores at the original end time', async () => {
    await launch();
    const during = await waitAudio((s) => s.muted === false && Math.abs(s.volume - 42) <= 1, 7000);
    assert.equal(during.muted, false);
    let data = readData();
    assert.equal(data.schedules.length, 1);
    const schedule = data.schedules[0];
    assert.equal(schedule.lastStatus, 'done');
    assert.equal(schedule.lastHandledOccurrence, catchStartMs);
    assert.ok(schedule.lastRunAt >= catchStartMs + 60000, 'should be executed at catch-up time, not at the original start');
    assert.equal(data.sessions.length, 1);
    assert.equal(data.sessions[0].endAt, catchStartMs + 5 * 60000, 'restore must keep the original end time');
    assert.equal(data.baseline.muted, initial.muted);
    assert.equal(data.baseline.volume, initial.volume);
    await win.waitForFunction(() => document.querySelector('.hero-desc')?.textContent.includes('开机补执行校验'), null, { timeout: 4000 });
    assert.match(await win.locator('.hero-desc').innerText(), /进行中/);
    assert.match(await win.locator('.schedule-card').first().innerText(), /进行中/);
    await win.screenshot({ path: path.join(shotsDir, 'e2e-catchup.png') });
    logStep(`booted ${Math.round((Date.now() - catchStartMs) / 1000)}s into a 5-minute window: applied 42% immediately, restore stays at original start+5min`);

    // Relaunching again inside the same window must NOT apply the occurrence twice.
    await close();
    await launch();
    await win.waitForTimeout(700);
    data = readData();
    assert.equal(data.sessions.length, 1, 'occurrence must be handled exactly once');
    assert.equal(data.schedules[0].lastHandledOccurrence, catchStartMs);
    assert.ok(Math.abs(helper('status').volume - 42) <= 1);
    logStep('relaunching inside the same window did not create a duplicate session');

    // Fast-forward the session end into the past, relaunch, and confirm baseline restoration.
    await close();
    data = readData();
    data.sessions[0].endAt = Date.now() - 3000;
    fs.writeFileSync(dataFile, JSON.stringify(data, null, 2));
    await launch();
    await waitAudio((s) => s.muted === initial.muted && Math.abs(s.volume - initial.volume) <= 1, 7000);
    data = readData();
    assert.equal(data.sessions.length, 0);
    assert.equal(data.baseline, null);
    const heroMuted = await win.evaluate(() => document.querySelector('.hero').classList.contains('is-muted'));
    assert.equal(heroMuted, initial.muted);
    logStep(`overdue catch-up session restored the original audio (muted=${initial.muted}, volume=${initial.volume}%)`);
  });
  await close();

  /* ---------------- profile: expired window must not fire late ---------------- */
  const expiredStartMs = Math.floor((Date.now() - 20 * 60000) / 60000) * 60000;
  const expiredStart = new Date(expiredStartMs);
  seedProfile('expired', [
    baseSchedule({
      id: 'expired-volume',
      name: '过期时段校验',
      action: 'volume',
      volume: 42,
      hour: expiredStart.getHours(),
      minute: expiredStart.getMinutes(),
      restore: true,
      durationMin: 5,
      repeat: { type: 'daily' },
    }),
  ]);
  await test('an occurrence whose restore time already passed while the PC was off is skipped, not applied late', async () => {
    const before = helper('status');
    await launch();
    await win.waitForTimeout(900);
    const after = helper('status');
    assert.equal(after.muted, before.muted);
    assert.ok(Math.abs(after.volume - before.volume) <= 1, 'audio must be untouched');
    const data = readData();
    const schedule = data.schedules[0];
    assert.equal(schedule.lastStatus, 'skipped');
    assert.equal(schedule.lastHandledOccurrence, expiredStartMs);
    assert.equal(data.sessions.length, 0);
    assert.equal(data.baseline, null);
    logStep('expired window (started 20 min ago, 5 min long) was marked skipped without touching audio');
  });
  await close();

  /* ---------------- profile: non-restore sound catch-up within 10 minutes ---------------- */
  const recentStartMs = Math.floor((Date.now() - 1 * 60000) / 60000) * 60000;
  const recentStart = new Date(recentStartMs);
  seedProfile('nonaudio', [
    baseSchedule({
      id: 'recent-volume',
      name: '十分钟内补执行',
      action: 'volume',
      volume: 27,
      hour: recentStart.getHours(),
      minute: recentStart.getMinutes(),
      restore: false,
      durationMin: 30,
      repeat: { type: 'daily' },
    }),
  ]);
  await test('a non-restore sound action still catches up when it is only a minute late', async () => {
    await launch();
    const during = await waitAudio((s) => s.muted === false && Math.abs(s.volume - 27) <= 1, 7000);
    assert.equal(during.muted, false);
    const data = readData();
    assert.equal(data.schedules[0].lastStatus, 'done');
    assert.equal(data.schedules[0].lastHandledOccurrence, recentStartMs);
    assert.equal(data.sessions.length, 0, 'no restore was requested, so no session is created');
    logStep('volume 27% (without restore) was caught up 1 minute late');
  });
  await close();

  await test('pages rendered without runtime errors', async () => {
    assert.deepEqual(pageErrors, [], `Unexpected renderer errors: ${pageErrors.join(' | ')}`);
    logStep('no pageerror / console.error during the whole run');
  });
} catch (error) {
  console.error('\nE2E FAILED:', error);
  process.exitCode = 1;
} finally {
  await close();
  const restored = restoreBaseline(initial);
  console.log('Restored original audio state:', JSON.stringify(restored));
  if (passed > 0) console.log(`\n${passed} test group(s) passed.`);
}
