/**
 * Real-clock integration test: schedules a one-time "set volume 33%" for the next
 * minute boundary, waits for the real timer to fire, then waits for the 5-minute
 * restore session to expire and verifies Windows audio returned to its original state.
 *
 * Run:  node tests/realtime.mjs   (takes ~5.5–6.5 minutes; keep the app untouched)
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
const dataDir = path.join(root, 'tests', '.tmp', 'realtime');
const dataFile = path.join(dataDir, 'quietime-data.json');
const shotsDir = path.join(root, 'screenshots');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pad2 = (n) => String(n).padStart(2, '0');
const clock = (ms) => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

function helper(...args) {
  const out = execFileSync(helperExe, args, { encoding: 'utf8' }).trim();
  return JSON.parse(out.split(/\r?\n/).pop());
}
function readData() {
  return JSON.parse(fs.readFileSync(dataFile, 'utf8'));
}

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(shotsDir, { recursive: true });

const initial = helper('status');
console.log(`[${clock(Date.now())}] initial audio:`, JSON.stringify(initial));
const env = { ...process.env, QUIETIME_USER_DATA: dataDir };
delete env.ELECTRON_RUN_AS_NODE;

let app = null;
let exitCode = 0;

try {
  const target = Math.ceil((Date.now() + 18000) / 60000) * 60000;
  const t = new Date(target);
  const date = `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
  console.log(`[${clock(Date.now())}] target fire time: ${date} ${clock(target)} (${Math.round((target - Date.now()) / 1000)}s from now)`);

  app = await electron.launch({ args: ['.'], cwd: root, env, timeout: 30000 });
  const win = await app.firstWindow({ timeout: 20000 });
  win.on('pageerror', (error) => console.error('[pageerror]', error.message));
  await win.waitForTimeout(1300);

  const created = await win.evaluate(
    ({ date: d, hour, minute }) =>
      window.quietime.createSchedule({
        name: '实时触发校验',
        action: 'volume',
        volume: 33,
        hour,
        minute,
        restore: true,
        durationMin: 5,
        repeat: { type: 'once', date: d },
        enabled: true,
      }),
    { date, hour: t.getHours(), minute: t.getMinutes() }
  );
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.schedule.nextRunAt, target, 'nextRunAt must equal the chosen minute boundary');

  // -------- wait for the real timer to fire --------
  while (Date.now() < target + 2500) await sleep(250);
  const audioAtStart = helper('status');
  console.log(`[${clock(Date.now())}] audio ${Math.round((Date.now() - target) / 1000)}s after target:`, JSON.stringify(audioAtStart));
  assert.equal(audioAtStart.muted, false, 'scheduled volume action should unmute');
  assert.ok(Math.abs(audioAtStart.volume - 33) <= 1, `expected volume ~33, got ${audioAtStart.volume}`);

  let data = readData();
  const schedule = data.schedules.find((s) => s.name === '实时触发校验');
  assert.ok(schedule);
  assert.equal(schedule.enabled, false, 'one-time schedule disables itself after firing');
  assert.equal(schedule.lastStatus, 'done');
  assert.ok(schedule.lastRunAt >= target, 'lastRunAt should be at/after the target minute');
  assert.equal(data.sessions.length, 1);
  assert.equal(data.baseline.muted, initial.muted);
  assert.equal(data.baseline.volume, initial.volume);
  assert.equal(data.sessions[0].endAt, target + 5 * 60000, 'restore endAt should be target + 5 minutes');
  await win.waitForFunction(() => document.querySelector('.hero-desc')?.textContent.includes('实时触发校验'), null, { timeout: 4000 });
  await win.screenshot({ path: path.join(shotsDir, 'realtime-active.png') });
  console.log(`  ✓ schedule fired on the real clock; session active until ${clock(data.sessions[0].endAt)}`);

  // -------- wait for the restore timer (5 minutes) --------
  const endAt = data.sessions[0].endAt;
  while (Date.now() < endAt + 1800) await sleep(300);
  const audioAtEnd = helper('status');
  console.log(`[${clock(Date.now())}] audio ${Math.round((Date.now() - endAt) / 1000)}s after session end:`, JSON.stringify(audioAtEnd));
  assert.equal(audioAtEnd.muted, initial.muted, 'mute state must be restored');
  assert.ok(Math.abs(audioAtEnd.volume - initial.volume) <= 1, `volume must be restored to ${initial.volume}, got ${audioAtEnd.volume}`);
  data = readData();
  assert.equal(data.sessions.length, 0, 'session should be cleared after restore');
  assert.equal(data.baseline, null);
  await win.waitForFunction(() => !document.querySelector('.hero-desc')?.textContent.includes('进行中'), null, { timeout: 4000 });
  await win.screenshot({ path: path.join(shotsDir, 'realtime-restored.png') });
  console.log(`  ✓ restore timer fired ${Math.round((Date.now() - endAt) / 1000)}s after endAt; original audio state restored`);

  await app.close();
  app = null;
  console.log('REALTIME TEST PASSED');
} catch (error) {
  console.error('REALTIME TEST FAILED:', error);
  exitCode = 1;
} finally {
  if (app) {
    try {
      await app.close();
    } catch (_) {
      /* ignore */
    }
  }
  const restored = helper('restore', String(initial.volume), initial.muted ? '1' : '0');
  console.log('Final audio restore:', JSON.stringify(restored));
}
process.exit(exitCode);
