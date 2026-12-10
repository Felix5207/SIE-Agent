import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

const unsafe = '压缩包包含不安全路径或符号链接';
const limit = '压缩包超出限制：最多 500 个文件、解压后 500 MB';
const fileLimit = '压缩包中单文件超过 100 MB';
const MAX_FILE = 100 * 1024 * 1024, MAX_TOTAL = 500 * 1024 * 1024;
function openZip(file) {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: false }, (err, zip) => err ? reject(err) : resolve(zip)));
}
function zipEntries(zip) {
  return new Promise((resolve, reject) => {
    const entries = [];
    zip.on('error', err => reject(/invalid relative path|absolute path|invalid characters/i.test(err.message) ? new Error(unsafe) : err));
    zip.on('entry', entry => { entries.push(entry); zip.readEntry(); });
    zip.once('end', () => resolve(entries));
    zip.readEntry();
  });
}
async function checkNoSymlinks(dest, target) {
  let current = dest;
  for (const component of path.relative(dest, target).split(path.sep)) {
    current = path.join(current, component);
    try { if ((await fsp.lstat(current)).isSymbolicLink()) throw new Error(unsafe); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
}
export async function unpack(zipPath, outputDir) {
  const dest = path.resolve(outputDir); await fsp.mkdir(dest, { recursive: true });
  const zip = await openZip(zipPath);
  try {
    const entries = (await zipEntries(zip)).filter(e => !e.fileName.replaceAll('\\', '/').endsWith('/'));
    if (entries.length > 500 || entries.reduce((sum, e) => sum + e.uncompressedSize, 0) > MAX_TOTAL) throw new Error(limit);
    const validated = entries.map(entry => {
      const name = entry.fileName.replaceAll('\\', '/'), target = path.resolve(dest, name);
      if (name.includes('\0') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || !target.startsWith(dest + path.sep) || ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) throw new Error(unsafe);
      if (entry.uncompressedSize > MAX_FILE) throw new Error(fileLimit);
      return { entry, name, target };
    });
    const result = []; let total = 0;
    for (const {entry, name, target} of validated) {
      if (name.includes('__MACOSX') || path.posix.basename(name).startsWith('.')) continue;
      await checkNoSymlinks(dest, target);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await checkNoSymlinks(dest, target);
      const source = await new Promise((resolve, reject) => zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream)));
      let written = 0;
      const guard = new Transform({ transform(chunk, encoding, callback) {
        written += chunk.length; total += chunk.length;
        callback(written > MAX_FILE ? new Error(fileLimit) : total > MAX_TOTAL ? new Error(limit) : null, chunk);
      } });
      const temporary = path.join(path.dirname(target), `.sie-unpack-${randomUUID()}`);
      try {
        await pipeline(source, guard, fs.createWriteStream(temporary, { flags: 'wx' }));
        await checkNoSymlinks(dest, target);
        await fsp.rename(temporary, target);
      } catch (err) { await fsp.rm(temporary, { force: true }); throw err; }
      result.push({ path: target, name, size: written });
    }
    return result;
  } finally { zip.close(); }
}
