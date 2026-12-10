import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sizes = [16, 32, 48, 64, 128, 256];

export async function buildIcons({source = path.join(root, 'public/sie-agent-icon-v2.png'), outputDir = path.join(root, 'build')} = {}) {
  const frames = await Promise.all(sizes.map(size => sharp(source).resize(size, size).png().toBuffer()));
  const header = Buffer.alloc(6 + frames.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach((frame, index) => {
    const pos = 6 + index * 16, size = sizes[index];
    header[pos] = size === 256 ? 0 : size;
    header[pos + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(frame.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += frame.length;
  });
  await fs.mkdir(outputDir, {recursive: true});
  await Promise.all([
    fs.writeFile(path.join(outputDir, 'icon.png'), frames.at(-1)),
    fs.writeFile(path.join(outputDir, 'icon.ico'), Buffer.concat([header, ...frames])),
  ]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildIcons();
