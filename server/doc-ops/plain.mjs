import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';

function textFrom(nodes) {
  let result = '';
  for (const node of nodes || []) {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'w:t') result += (value || []).filter(child => '#text' in child).map(child => String(child['#text'])).join('');
      else if (key === 'w:tab') result += '\t';
      else if (key === 'w:br' || key === 'w:cr') result += '\n';
      else if (key !== ':@' && Array.isArray(value)) result += textFrom(value);
    }
  }
  return result;
}
function children(nodes, key) { return (nodes || []).filter(node => key in node).map(node => node[key]); }
export async function plainBlocks(filePath) {
  let parts;
  if (path.extname(filePath).toLowerCase() === '.docx') {
    const zip = await JSZip.loadAsync(await fs.readFile(filePath));
    const file = zip.file('word/document.xml');
    if (!file) throw new Error('DOCX 缺少 word/document.xml');
    const parsed = new XMLParser({ preserveOrder: true, ignoreAttributes: false, trimValues: false, parseTagValue: false }).parse(await file.async('string'));
    const doc = children(parsed, 'w:document')[0], body = children(doc, 'w:body')[0] || [];
    parts = [];
    for (const node of body) {
      if (node['w:p']) {
        const value = textFrom(node['w:p']); if (value.trim()) parts.push(['text', value]);
      } else if (node['w:tbl']) {
        const value = children(node['w:tbl'], 'w:tr').map(row => children(row, 'w:tc').map(cell => children(cell, 'w:p').map(textFrom).join('\n')).join(' | ')).join('\n');
        parts.push(['table', value]);
      }
    }
  } else {
    const content = (await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
    parts = content.split(/\r?\n\s*\r?\n/).filter(s => s.trim()).map(s => ['text', s]);
  }
  const blocks = [];
  for (const [i, [type, value]] of parts.entries()) {
    // Python indexes Unicode code points, rather than UTF-16 code units.
    const chars = Array.from(value);
    for (let offset = 0; offset < chars.length; offset += 12000) blocks.push({ type, text: chars.slice(offset, offset + 12000).join(''), anchor: `段落 ${i + 1} · 字符 ${offset + 1}–${Math.min(offset + 12000, chars.length)}`, page_idx: null, bbox: null });
  }
  return { blocks, warnings: [], page_count: 0 };
}
