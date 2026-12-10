import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import iconv from 'iconv-lite';

export function cellValue(value) {
  if (value == null) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if ('result' in value || 'formula' in value || 'sharedFormula' in value) return cellValue(value.result);
    if (value.richText) return value.richText.map(part => part.text ?? '').join('');
    if ('text' in value) return value.text;
    if ('error' in value) return value.error;
  }
  return value;
}
export const cellText = value => {
  const v = cellValue(value);
  return v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
};

// RFC 4180, retaining embedded newlines and escaped quotes.
export function parseCsv(input) {
  const rows = []; let row = [], field = '', quoted = false, started = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && !field) { quoted = true; started = true; }
    else if (c === ',') { row.push(field); field = ''; started = true; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = ''; started = false;
    } else { field += c; started = true; }
  }
  if (started || row.length || field) { row.push(field); rows.push(row); }
  return rows;
}
async function sheetsFrom(filePath, { maxRows = Infinity, rejectAbove } = {}) {
  if (path.extname(filePath).toLowerCase() === '.csv') {
    const buf = await fs.readFile(filePath); let data;
    try { data = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch { data = iconv.decode(buf, 'gb18030'); }
    const rows = parseCsv(data.replace(/^\uFEFF/, ''));
    if (rejectAbove != null && rows.length > rejectAbove) throw new Error('示范结果单工作表最多2000条数据，请拆分或精简示范案例');
    return [{ name: 'CSV', rowCount: rows.length, rows: rows.slice(0, maxRows) }];
  }
  const book = new ExcelJS.Workbook(); await book.xlsx.readFile(filePath);
  return book.worksheets.map(sheet => {
    if (rejectAbove != null && sheet.rowCount > rejectAbove) throw new Error('示范结果单工作表最多2000条数据，请拆分或精简示范案例');
    return { name: sheet.name, rowCount: sheet.rowCount, rows: Array.from({ length: Math.min(sheet.rowCount, maxRows) }, (_, i) => {
      const row = sheet.getRow(i + 1);
      return Array.from({ length: sheet.columnCount }, (_, j) => cellValue(row.getCell(j + 1).value));
    }) };
  });
}
const present = value => cellText(value).trim() !== '';
function headersOf(row) {
  const headers = row.map(value => cellText(value).trim());
  while (headers.length && !headers.at(-1)) headers.pop();
  return headers;
}
export async function template(filePath) {
  for (const sheet of await sheetsFrom(filePath, { maxRows: 20 })) {
    for (const row of sheet.rows.slice(0, 20)) {
      const headers = headersOf(row);
      if (!headers.some(Boolean)) continue;
      if (headers.length > 100) throw new Error('表头超过 100 列，请拆分提取任务');
      const filled = headers.map((h, i) => h || `未命名列${i + 1}`);
      if (new Set(filled).size !== filled.length) throw new Error('表头存在重复列名，请修改后上传');
      return { sheet: sheet.name, headers: filled };
    }
  }
  throw new Error('工作簿没有可用表头');
}
export async function exampleRows(filePath) {
  const sheets = await sheetsFrom(filePath, { rejectAbove: 2001 }), rows = [], warnings = []; let headers = null;
  for (const sheet of sheets) {
    if (sheet.rows.length > 2001) throw new Error('示范结果单工作表最多2000条数据，请拆分或精简示范案例');
    const headIndex = sheet.rows.slice(0, 20).findIndex(row => row.some(present));
    if (headIndex < 0) continue;
    const head = headersOf(sheet.rows[headIndex]);
    if (!head.length || head.length > 100 || head.some(h => !h) || new Set(head).size !== head.length) {
      if (headers) { warnings.push(`${sheet.name} 表头不同，未作为示范结果导入`); continue; }
      throw new Error('示范表头须唯一且非空，最多100列；请使用第一行作为表头');
    }
    if (!headers) headers = head;
    if (head.length !== headers.length || head.some((h, i) => h !== headers[i])) {
      warnings.push(`${sheet.name} 与首张结果表列名不同，未导入（例如证据、历史工作表）`); continue;
    }
    for (let i = headIndex + 1; i < sheet.rows.length; i++) {
      const row = sheet.rows[i]; if (!row.some(present)) continue;
      if (row.slice(headers.length).some(present)) throw new Error(`${sheet.name} 第${i + 1}行存在无表头的数据`);
      const values = Object.fromEntries(headers.map((header, j) => {
        let v = cellValue(row[j]);
        if (v === '') v = null;
        if (v != null && !['string', 'number', 'boolean'].includes(typeof v)) v = v instanceof Date ? v.toISOString() : String(v);
        return [header, v];
      }));
      rows.push({ sheet: sheet.name, row: i + 1, values });
    }
  }
  if (!rows.length) throw new Error('结果表没有已提取的数据行；只有表头请使用试提取流程');
  if (rows.length > 2000) throw new Error('示范案例最多2000行，请提供少量有代表性的已提取结果');
  return { headers, rows, warnings };
}
export function columnLetter(n) {
  let result = ''; n = Math.max(1, n);
  while (n > 0) { n--; result = String.fromCharCode(65 + n % 26) + result; n = Math.floor(n / 26); }
  return result;
}
export async function tableBlocks(filePath) {
  const sheets = await sheetsFrom(filePath, { maxRows: 5000 }), blocks = [], warnings = [];
  for (const sheet of sheets) {
    let rows = sheet.rows;
    if (sheet.rowCount > 5000) {
      warnings.push(sheet.name === 'CSV' ? `${sheet.name} 仅解析前 5000 行` : `${sheet.name} 超过 5000 行，仅解析前 5000 行；请拆分文件后重新提取`);
      rows = rows.slice(0, 5000);
    }
    const nonempty = rows.map((row, i) => ({ row, number: i + 1 })).filter(({row}) => row.some(v => cellText(v) !== ''));
    if (!nonempty.length) continue;
    const header = nonempty[0].row.map(cellText).join(' | ');
    for (let start = 0; start < nonempty.length; start += 12) {
      const batch = nonempty.slice(start, start + 12);
      const body = batch.map(({row, number}) => `行 ${number}: ${row.map(cellText).join(' | ')}`).join('\n');
      blocks.push({ type: 'table', text: `工作表 ${sheet.name}\n表头: ${header}\n${body}`, sheet: sheet.name, cell_range: `A${batch[0].number}:${columnLetter(Math.max(...batch.map(x => x.row.length)))}${batch.at(-1).number}`, page_idx: null, bbox: null });
    }
  }
  return { blocks, warnings, page_count: sheets.length };
}
