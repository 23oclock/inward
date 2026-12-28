import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const apkSrc = path.join(
  __dirname,
  'gen',
  'android',
  'app',
  'build',
  'outputs',
  'apk',
  'universal',
  'release',
  'Inward-android-arm64.apk',
);
const distDir = path.join(clientDir, 'dist');
const apkDest = path.join(distDir, 'inward-lan.apk');

if (!fs.existsSync(apkSrc)) {
  console.error(`APK not found: ${apkSrc}`);
  process.exit(1);
}

fs.mkdirSync(distDir, { recursive: true });
fs.copyFileSync(apkSrc, apkDest);
const sizeMb = (fs.statSync(apkDest).size / (1024 * 1024)).toFixed(1);
console.log(`Published LAN APK (${sizeMb} MB): ${apkDest}`);
