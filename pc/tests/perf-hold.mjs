/**
 * Resource-measurement helper: launches an app build, optionally runs a short UI
 * scenario, prints display/first-screen facts, then holds idle for N seconds so
 * an external process monitor can sample CPU / GPU / memory.
 *
 * Usage:
 *   node tests/perf-hold.mjs <exeOrDot> <idleSeconds> [profileName]
 */
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const target = process.argv[2] || '.';
const idleSeconds = Number(process.argv[3] || 30);
const profile = process.argv[4] || 'perf';
const dataDir = path.join(root, 'tests', '.tmp', profile);
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const env = { ...process.env, QUIETIME_USER_DATA: dataDir };
delete env.ELECTRON_RUN_AS_NODE;

const useExe = target !== '.';
const app = await electron.launch({
  ...(useExe ? { executablePath: path.resolve(root, target) } : {}),
  args: useExe ? [] : ['.'],
  cwd: root,
  env,
  timeout: 40000,
});
const win = await app.firstWindow({ timeout: 25000 });
win.on('pageerror', (error) => console.log('[pageerror]', error.message));
await win.waitForTimeout(1800);

const info = await app.evaluate(({ app: electronApp, BrowserWindow, screen }) => {
  const d = screen.getPrimaryDisplay();
  const w = BrowserWindow.getAllWindows()[0];
  return {
    exe: process.execPath,
    pid: process.pid,
    isPackaged: electronApp.isPackaged,
    display: { size: d.size, workArea: d.workArea, scaleFactor: d.scaleFactor },
    windowBounds: w.getBounds(),
    windowVisible: w.isVisible(),
  };
});
const dom = await win.evaluate(() => {
  const main = document.querySelector('#main');
  return {
    viewport: [innerWidth, innerHeight],
    dpr: devicePixelRatio,
    emptyPage: { scrollHeight: main.scrollHeight, clientHeight: main.clientHeight },
    sheetOpen: Boolean(document.querySelector('.sheet-layer')),
    activeView: document.querySelector('.view.active')?.id,
  };
});
console.log('INFO', JSON.stringify({ ...info, dom }, null, 2));
console.log(`HOLDING ${idleSeconds}s for external sampling...`);
await new Promise((resolve) => setTimeout(resolve, idleSeconds * 1000));
await app.close();
console.log('DONE');
