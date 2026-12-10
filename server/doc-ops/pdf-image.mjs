import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { PDFiumLibrary } from '@hyzyla/pdfium';

// BI_RGB stores BGR(A), padded to a four-byte row boundary; positive heights are bottom-up.
function decodeBmp(buf) {
  if (buf.length < 54 || buf.toString('ascii', 0, 2) !== 'BM' || buf.readUInt32LE(14) < 40) throw new Error('不支持的 BMP 图像');
  const offset = buf.readUInt32LE(10), width = buf.readInt32LE(18), signedHeight = buf.readInt32LE(22), bits = buf.readUInt16LE(28), compression = buf.readUInt32LE(30);
  const height = Math.abs(signedHeight), stride = Math.ceil(width * bits / 32) * 4;
  if (width <= 0 || !height || ![24, 32].includes(bits) || compression !== 0 || buf.readUInt16LE(26) !== 1 || !Number.isSafeInteger(stride * height) || offset + stride * height > buf.length) throw new Error('不支持的 BMP 图像');
  const pixels = Buffer.alloc(width * height * 3), bytes = bits / 8;
  for (let y = 0; y < height; y++) {
    const sourceRow = offset + (signedHeight > 0 ? height - y - 1 : y) * stride;
    for (let x = 0; x < width; x++) {
      const from = sourceRow + x * bytes, to = (y * width + x) * 3;
      pixels[to] = buf[from + 2]; pixels[to + 1] = buf[from + 1]; pixels[to + 2] = buf[from];
    }
  }
  return { data: pixels, width, height, channels: 3 };
}
async function imageSource(filePath) {
  const data = await fs.readFile(filePath);
  if (path.extname(filePath).toLowerCase() === '.bmp') return decodeBmp(data);
  return { data };
}
function image(source) { return source.width ? sharp(source.data, { raw: { width: source.width, height: source.height, channels: source.channels } }) : sharp(source.data); }
async function pdfImage(filePath, pageIdx, scale, error) {
  const library = await PDFiumLibrary.init(); let doc, page;
  try {
    doc = await library.loadDocument(await fs.readFile(filePath));
    const pages = doc.getPageCount();
    if (!Number.isInteger(pageIdx) || pageIdx < 0 || pageIdx >= pages) throw new Error(error);
    page = doc.getPage(pageIdx);
    const rendered = await page.render({ scale, colorSpace: 'RGBA' });
    return { data: Buffer.from(rendered.data), width: rendered.width, height: rendered.height, channels: 4, pages, originalWidth: rendered.originalWidth, originalHeight: rendered.originalHeight };
  } finally { try { page?.close(); } finally { try { doc?.destroy(); } finally { library.destroy(); } } }
}
export async function renderPage(filePath, pageIdx, outputPath) {
  const source = await pdfImage(filePath, pageIdx, 1.7, '页码超出范围');
  await fs.mkdir(path.dirname(outputPath), { recursive: true }); await image(source).png().toFile(outputPath);
  return { pages: source.pages, width: source.originalWidth, height: source.originalHeight };
}
export async function cropVisual(filePath, pageIdx, bbox, outputPath) {
  const source = path.extname(filePath).toLowerCase() === '.pdf' ? await pdfImage(filePath, pageIdx, 2.3, '图像页码超出范围') : await imageSource(filePath);
  const meta = await image(source).metadata(), width = meta.width, height = meta.height;
  if (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some(v => !Number.isFinite(v))) throw new Error('无效的图像裁剪范围');
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const left = clamp(Math.round(bbox[0] * width / 1000), 0, width - 1), top = clamp(Math.round(bbox[1] * height / 1000), 0, height - 1);
  const right = clamp(Math.round(bbox[2] * width / 1000), left + 1, width), bottom = clamp(Math.round(bbox[3] * height / 1000), top + 1, height);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const info = await image(source).extract({ left, top, width: right - left, height: bottom - top }).resize({ width: 1600, height: 1800, fit: 'inside', withoutEnlargement: true }).png().toFile(outputPath);
  return { width: info.width, height: info.height };
}
export async function gridLines(filePath) {
  const { data, info } = await image(await imageSource(filePath)).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info, cols = new Uint32Array(width), rows = new Uint32Array(height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3, r = data[i], g = data[i + 1], b = data[i + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) < 22 && (r + g + b) / 3 < 170) { cols[x]++; rows[y]++; }
  }
  function lines(scores, divisor) {
    const groups = []; let group;
    for (let i = 0; i < scores.length; i++) if (scores[i] / divisor > 0.47) {
      if (!group || i > group.last + 2) { group = { sum: 0, count: 0, last: i }; groups.push(group); }
      group.sum += i; group.count++; group.last = i;
    }
    return groups.map(g => Math.round(g.sum / g.count / scores.length * 10000) / 10);
  }
  return { width, height, vertical_lines: lines(cols, height), horizontal_lines: lines(rows, width), note: '原图像素检测的长直线位置（图片0–1000坐标），可能包含外框，须与可见经纬度标签对应；不是自动识别出的坐标值。' };
}
