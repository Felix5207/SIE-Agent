import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import yauzl from 'yauzl';
import {buildIcons} from '../scripts/build-icons.mjs';
import {packPortableZip} from '../scripts/pack-portable-zip.mjs';

const root = path.resolve(import.meta.dirname, '..');

async function readZip(filename) {
  const zip = await new Promise((resolve, reject) => yauzl.open(filename, {lazyEntries: true}, (error, value) => error ? reject(error) : resolve(value)));
  return new Promise((resolve, reject) => {
    const entries = new Map();
    zip.on('error', reject);
    zip.on('entry', entry => zip.openReadStream(entry, (error, stream) => {
      if (error) return reject(error);
      const chunks = [];
      stream.on('data', chunk => chunks.push(chunk));
      stream.on('error', reject);
      stream.on('end', () => {
        if (entries.has(entry.fileName)) {zip.close(); reject(new Error(`Duplicate entry: ${entry.fileName}`)); return;}
        entries.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry();
      });
    }));
    zip.on('end', () => resolve(entries));
    zip.readEntry();
  });
}

test('generated PNG and ICO contain all expected frames and are reproducible', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sie-icons-'));
  try {
    await buildIcons({outputDir: dir});
    const png = await fs.readFile(path.join(root, 'build/icon.png'));
    const ico = await fs.readFile(path.join(root, 'build/icon.ico'));
    assert.deepEqual(await fs.readFile(path.join(dir, 'icon.png')), png);
    assert.deepEqual(await fs.readFile(path.join(dir, 'icon.ico')), ico);
    const meta = await sharp(png).metadata();
    assert.equal(meta.format, 'png'); assert.equal(meta.width, 256); assert.equal(meta.height, 256);
    assert.deepEqual(ico.subarray(0, 4), Buffer.from([0, 0, 1, 0]));
    assert.equal(ico.readUInt16LE(4), 6);
    for (const [index, size] of [16, 32, 48, 64, 128, 256].entries()) {
      const pos = 6 + index * 16, width = ico[pos] || 256, height = ico[pos + 1] || 256;
      const length = ico.readUInt32LE(pos + 8), offset = ico.readUInt32LE(pos + 12);
      assert.equal(width, size); assert.equal(height, size); assert.ok(offset + length <= ico.length);
      const frame = await sharp(ico.subarray(offset, offset + length)).metadata();
      assert.equal(frame.format, 'png'); assert.equal(frame.width, size); assert.equal(frame.height, size);
    }
  } finally {await fs.rm(dir, {recursive: true, force: true});}
});

test('builder includes runtime assets and safe NSIS settings', async () => {
  const config = await fs.readFile(path.join(root, 'electron-builder.yml'), 'utf8');
  for (const pattern of [/appId: io\.github\.felix5207\.sie-agent/, /asar: true/, /node_modules\/sharp\/\*\*\/\*/, /node_modules\/@img\/\*\*\/\*/, /node_modules\/@hyzyla\/pdfium\/\*\*\/\*/, /examples\/\*\*\/\*/, /resources\/\*\*\/\*/, /target: nsis/, /arch: \[x64\]/, /oneClick: false/, /allowToChangeInstallationDirectory: true/, /perMachine: false/, /deleteAppDataOnUninstall: false/, /artifactName: SIE-Agent-Setup-\$\{version\}-\$\{arch\}\.\$\{ext\}/]) assert.match(config, pattern);
});

test('portable archive contains application files and exactly one root marker', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sie-zip-'));
  try {
    const unpackedDir = path.join(dir, 'unpacked'), outputZipPath = path.join(dir, 'portable.zip');
    await fs.mkdir(path.join(unpackedDir, 'resources'), {recursive: true});
    await fs.writeFile(path.join(unpackedDir, 'SIE-Agent.exe'), 'application');
    await fs.writeFile(path.join(unpackedDir, 'resources/app.asar'), 'archive');
    await fs.writeFile(path.join(unpackedDir, 'portable.flag'), 'old marker');
    await packPortableZip({unpackedDir, outputZipPath, version: '1.2.3'});
    const entries = await readZip(outputZipPath);
    assert.equal(entries.get('SIE-Agent.exe').toString(), 'application');
    assert.equal(entries.get('resources/app.asar').toString(), 'archive');
    assert.match(entries.get('portable.flag').toString(), /portable-data\//);
    assert.equal([...entries.keys()].filter(name => name === 'portable.flag').length, 1);
    await assert.rejects(packPortableZip({unpackedDir: path.join(dir, 'missing'), outputZipPath, version: '1.2.3'}));
    await fs.writeFile(`${outputZipPath}.tmp`, 'preserve');
    await assert.rejects(packPortableZip({unpackedDir, outputZipPath, version: '1.2.3'}));
    assert.equal(await fs.readFile(`${outputZipPath}.tmp`, 'utf8'), 'preserve');
  } finally {await fs.rm(dir, {recursive: true, force: true});}
});

test('Windows workflow tests and verifies packaged artifacts', async () => {
  const workflow = await fs.readFile(path.join(root, '.github/workflows/build-windows.yml'), 'utf8');
  for (const pattern of [/test-linux:/, /build-windows:/, /smoke-packaged-backend\.mjs/, /actions\/upload-artifact@v4/, /if-no-files-found: error/, /softprops\/action-gh-release@v2/]) assert.match(workflow, pattern);
});
