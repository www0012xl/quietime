/**
 * Generates the curated screenshots in screenshots/ using a throwaway profile.
 * Run: node tests/showcase.mjs   (briefly toggles system mute, then restores it)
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
let dataDir = path.join(root, 'tests', '.tmp', 'showcase');
const shotsDir = path.join(root, 'screenshots');
function helper(...args) {
  const out = execFileSync(helperExe, args, { encoding: 'utf8' }).trim();
  return JSON.parse(out.split(/\r?\n/).pop());
}
const initial = helper('status');
try {
  fs.rmSync(dataDir, { recursive: true, force: true });
} catch (error) {
  // Sandbox bulk-delete guards can refuse old Electron profile folders.
  dataDir = path.join(root, 'tests', '.tmp', `showcase-${Date.now()}`);
}
const env = { ...process.env, QUIETIME_USER_DATA: dataDir };
delete env.ELECTRON_RUN_AS_NODE;
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

let app = null;
const close = async () => {
  if (!app) return;
  const current = app;
  app = null;
  try {
    await current.close();
  } catch (_) {
    /* ignore */
  }
};

try {
  app = await electron.launch({ args: ['.'], cwd: root, env, timeout: 30000 });
  let win = await app.firstWindow({ timeout: 20000 });
  await win.waitForTimeout(1400);

  // Pick a meeting time outside any currently active window (otherwise the
  // new catch-up rule would start it immediately while seeding).
  const meetingHour = (new Date().getHours() + 4) % 24;
  const seed = [
    { name: '会议静音', action: 'mute', volume: 30, hour: meetingHour, minute: 15, restore: true, durationMin: 45, repeat: { type: 'weekdays' }, enabled: true },
    { name: '午间小憩', action: 'mute', volume: 30, hour: 12, minute: 30, restore: true, durationMin: 45, repeat: { type: 'weekdays' }, enabled: true },
    { name: '夜间安眠', action: 'mute', volume: 30, hour: 22, minute: 30, restore: true, durationMin: 510, repeat: { type: 'daily' }, enabled: true },
    { name: '周末影院', action: 'volume', volume: 65, hour: 20, minute: 0, restore: true, durationMin: 120, repeat: { type: 'weekends' }, enabled: true },
  ];
  for (const payload of seed) {
    const res = await win.evaluate((p) => window.quietime.createSchedule(p), payload);
    assert.equal(res.ok, true, JSON.stringify(res));
    await win.waitForTimeout(180);
  }
  await close();

  // Relaunch for a clean state without toasts.
  app = await electron.launch({ args: ['.'], cwd: root, env, timeout: 30000 });
  win = await app.firstWindow({ timeout: 20000 });
  await win.waitForTimeout(1700);
  // Fresh launch opens the new home page (hero + quick timers only).
  assert.equal(await win.locator('.view.active').getAttribute('id'), 'view-home');
  assert.equal(await win.locator('#view-home.active #quickPanel').count(), 1);
  assert.equal(await win.locator('#view-home.active .schedule-card').count(), 0);
  await win.screenshot({ path: path.join(shotsDir, 'home.png') });

  // Toggle once and capture the opposite audio state, then toggle back.
  await win.click('.hero [data-action="hero-mute"]');
  await win.waitForTimeout(1000);
  const altName = initial.muted ? 'home-unmuted.png' : 'home-muted.png';
  await win.screenshot({ path: path.join(shotsDir, altName) });
  await win.click('.hero [data-action="hero-mute"]');
  await win.waitForTimeout(900);

  // Schedules live on their own page.
  await win.click('[data-action="nav"][data-tab="schedules"]');
  await win.waitForTimeout(500);
  assert.equal(await win.locator('.schedule-card').count(), 4);
  await win.screenshot({ path: path.join(shotsDir, 'schedules.png') });

  // Right-click menu on the first schedule card.
  const firstCard = win.locator('#view-schedules .schedule-card').first();
  await firstCard.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await win.waitForTimeout(220);
  const menuBox = await firstCard.boundingBox();
  await win.mouse.click(menuBox.x + 280, menuBox.y + menuBox.height / 2, { button: 'right' });
  await win.waitForSelector('.ctx-menu');
  await win.waitForTimeout(300);
  await win.screenshot({ path: path.join(shotsDir, 'context-menu.png') });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(350);

  await win.click('[data-action="nav"][data-tab="templates"]');
  await win.waitForTimeout(550);
  await win.screenshot({ path: path.join(shotsDir, 'templates.png') });

  await win.click('[data-action="nav"][data-tab="settings"]');
  await win.waitForTimeout(550);
  await win.screenshot({ path: path.join(shotsDir, 'settings.png') });
  await win.evaluate(() => {
    const main = document.querySelector('#main');
    const card = document.querySelector('#hotkeyCard');
    main.scrollTop = Math.max(0, card.offsetTop - 150);
  });
  await win.waitForTimeout(450);
  await win.screenshot({ path: path.join(shotsDir, 'hotkeys.png') });
  await win.evaluate(() => {
    const main = document.querySelector('#main');
    main.scrollTop = main.scrollHeight;
  });
  await win.waitForTimeout(450);
  await win.screenshot({ path: path.join(shotsDir, 'settings-about.png') });

  await win.click('[data-action="nav"][data-tab="schedules"]');
  await win.waitForTimeout(500);
  await win.click('#view-schedules .add-btn');
  await win.waitForSelector('.sheet-layer');
  await win.waitForTimeout(600);
  // "锁定屏幕" has no restore section, so the complete sheet fits the 800px window for the screenshot.
  await win.click('[data-action-key="lock"]');
  await win.waitForTimeout(450);
  await win.screenshot({ path: path.join(shotsDir, 'editor.png') });

  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  await close();

  const finalAudio = helper('status');
  console.log('initial audio:', JSON.stringify(initial));
  console.log('final audio  :', JSON.stringify(finalAudio));
  assert.equal(finalAudio.muted, initial.muted);
  assert.ok(Math.abs(finalAudio.volume - initial.volume) <= 1);
  console.log('SHOWCASE SCREENSHOTS DONE');
} finally {
  await close();
  helper('restore', String(initial.volume), initial.muted ? '1' : '0');
}
