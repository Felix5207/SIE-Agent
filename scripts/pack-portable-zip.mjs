import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream/promises';
import archiver from 'archiver';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function packPortableZip({unpackedDir, outputZipPath, version}) {
  if (!(await fsp.stat(unpackedDir).catch(() => null))?.isDirectory()) throw new Error(`Unpacked directory does not exist: ${unpackedDir}`);
  const tempPath = `${outputZipPath}.tmp`;
  await fsp.mkdir(path.dirname(outputZipPath), {recursive: true});
  let created = false;
  try {
    const file = await fsp.open(tempPath, 'wx');
    created = true;
    const output = file.createWriteStream();
    const archive = archiver('zip', {zlib: {level: 6}});
    archive.on('warning', error => archive.destroy(error));
    const writing = pipeline(archive, output);
    archive.directory(unpackedDir, false, entry => entry.name.replace(/\\/g, '/') === 'portable.flag' ? false : entry);
    archive.append(`SIE-Agent ${version}: portable mode stores data in the adjacent portable-data/ directory.\n`, {name: 'portable.flag'});
    const results = await Promise.allSettled([archive.finalize(), writing]);
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    await fsp.rename(tempPath, outputZipPath);
  } finally {
    if (created) await fsp.rm(tempPath, {force: true});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {version} = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  await packPortableZip({unpackedDir: path.join(root, 'release/win-unpacked'), outputZipPath: path.join(root, `release/SIE-Agent-Portable-${version}-x64.zip`), version});
}
