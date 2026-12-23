import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, 'build');
const assets = path.join(root, 'renderer', 'assets');
fs.mkdirSync(assets, { recursive: true });

const iconSvg = fs.readFileSync(path.join(build, 'icon.svg'));
const traySvg = fs.readFileSync(path.join(build, 'tray.svg'));
const trayMutedSvg = fs.readFileSync(path.join(build, 'tray-muted.svg'));

async function render(svg, size, outFile) {
  await sharp(svg, { density: 384 }).resize(size, size, { fit: 'contain' }).png().toFile(outFile);
  console.log('wrote', path.relative(root, outFile));
}

await render(iconSvg, 1024, path.join(assets, 'icon-1024.png'));
await render(iconSvg, 512, path.join(assets, 'icon.png'));
await render(iconSvg, 256, path.join(assets, 'icon-256.png'));
await render(traySvg, 32, path.join(assets, 'tray-32.png'));
await render(traySvg, 16, path.join(assets, 'tray-16.png'));
await render(trayMutedSvg, 32, path.join(assets, 'tray-muted-32.png'));
await render(trayMutedSvg, 16, path.join(assets, 'tray-muted-16.png'));

const python = process.env.PYTHON || 'python';
execFileSync(python, [path.join(root, 'scripts', 'pack_ico.py')], { stdio: 'inherit' });
