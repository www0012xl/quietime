'use strict';

const fs = require('fs');
const path = require('path');

// Electron 45 ships GPU/WebGPU shader compilers and a Vulkan fallback that this
// app never loads (hardware acceleration is disabled and rendering runs through
// the in-process software compositor). Pruning them keeps the installer and
// portable zip noticeably smaller. Keep ffmpeg.dll: Chromium loads it at boot.
const PRUNE_FILES = [
  'dxcompiler.dll',
  'd3dcompiler_47.dll',
  'vk_swiftshader.dll',
  'vk_swiftshader_icd.json',
  'vulkan-1.dll',
];

// Only Chinese and English UI locale packs are useful for this app.
const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);

// Files are moved out of the package into a stash folder rather than deleted,
// which keeps the hook compatible with guarded delete policies.
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const outDir = context.appOutDir;
  const projectDir = context.packager && context.packager.projectDir
    ? context.packager.projectDir
    : path.join(__dirname, '..');
  const stashDir = path.join(projectDir, 'tests', '.tmp', `electron-pruned-${Date.now()}`);

  const moveOut = (src, relName) => {
    if (!fs.existsSync(src)) return;
    const dest = path.join(stashDir, relName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(src, dest);
  };

  for (const name of PRUNE_FILES) {
    moveOut(path.join(outDir, name), name);
  }

  const localesDir = path.join(outDir, 'locales');
  if (fs.existsSync(localesDir)) {
    for (const name of fs.readdirSync(localesDir)) {
      if (name.endsWith('.pak') && !KEEP_LOCALES.has(name)) {
        moveOut(path.join(localesDir, name), path.join('locales', name));
      }
    }
  }
};
