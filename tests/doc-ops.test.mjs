import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import iconv from 'iconv-lite';
import sharp from 'sharp';
import { runDocumentOp as run } from '../server/doc-ops/index.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sie-doc-ops-'));
const file = name => path.join(dir, name);
const op = (name, filePath, extra = {}) => run({ op: name, path: filePath, ...extra });
const noteText = note => typeof note === 'string' ? note : note.texts.map(t => t.text).join('');
async function writeZip(name, zip, options = {}) { const dest = file(name); await fs.writeFile(dest, await zip.generateAsync({ type: 'nodebuffer', ...options })); return dest; }
async function writeBook(name, rows) { const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('Sheet'); for (const row of rows) sheet.addRow(row); const dest = file(name); await book.xlsx.writeFile(dest); return dest; }
function bmp(width, height, bits = 24) {
  const stride = Math.ceil(width * bits / 32) * 4, offset = 54, data = Buffer.alloc(offset + stride * height, 255);
  data.write('BM'); data.writeUInt32LE(data.length, 2); data.writeUInt32LE(offset, 10); data.writeUInt32LE(40, 14); data.writeInt32LE(width, 18); data.writeInt32LE(height, 22); data.writeUInt16LE(1, 26); data.writeUInt16LE(bits, 28); data.writeUInt32LE(0, 30); data.writeUInt32LE(stride * height, 34);
  return data;
}
test('unpack validates all paths, filters hidden files, and preserves nested files', async () => {
  const zip = new JSZip(); zip.file('a.txt', 'abc'); zip.file('nested/b.txt', 'def'); zip.file('nested/.hidden', 'hidden'); zip.file('__MACOSX/foo', 'hidden');
  const items = await op('unpack', await writeZip('ok.zip', zip), { output: file('unpacked') });
  assert.deepEqual(items.map(x => x.name).sort(), ['a.txt','nested/b.txt']); assert.equal(await fs.readFile(file('unpacked/nested/b.txt'), 'utf8'), 'def');
  const slip = new JSZip(); slip.file('../escape.txt', 'bad');
  await assert.rejects(op('unpack', await writeZip('slip.zip', slip), { output: file('slip') }), /不安全路径/);
  const link = new JSZip(); link.file('link', '../outside', { unixPermissions: 0o120777 });
  await assert.rejects(op('unpack', await writeZip('link.zip', link, { platform: 'UNIX' }), { output: file('link') }), /符号链接/);
  if (process.platform !== 'win32') {
    await fs.mkdir(file('existing'), { recursive: true }); await fs.symlink(dir, file('existing/nested'));
    await assert.rejects(op('unpack', file('ok.zip'), { output: file('existing') }), /符号链接/);
  }
});
test('unpack enforces file count and declared uncompressed sizes before extracting', async () => {
  const many = new JSZip(); for (let i = 0; i < 501; i++) many.file(`f${i}`, 'x');
  await assert.rejects(op('unpack', await writeZip('many.zip', many), { output: file('many') }), /最多 500 个文件/);
  const big = new JSZip(); big.file('large', 'x', { compression: 'DEFLATE' });
  const buffer = await big.generateAsync({ type:'nodebuffer' });
  const central = buffer.indexOf(Buffer.from([0x50,0x4b,0x01,0x02])); buffer.writeUInt32LE(100 * 1024 * 1024 + 1, central + 24);
  const bigPath = file('big.zip'); await fs.writeFile(bigPath, buffer);
  await assert.rejects(op('unpack', bigPath, { output:file('big') }), /单文件超过 100 MB/);
});
test('template and examples validate headers, formats, row limits and quoted CSV', async () => {
  const result = await op('template', path.resolve('examples/extraction-template.xlsx')); assert.equal(result.headers.length, 17);
  const duplicate = await writeBook('duplicate.xlsx', [['a','a']]); await assert.rejects(op('template', duplicate), /重复列名/);
  const xlsx = await writeBook('rows.xlsx', [[], ['name','value'], ['first',42], ['second', null]]);
  const imported = await op('examples', xlsx); assert.deepEqual(imported.rows[0], { sheet: 'Sheet', row: 3, values: { name: 'first', value: 42 } });
  const csv = file('rows.csv'); await fs.writeFile(csv, '\uFEFFname,value\r\n"a, b","line 1\nline ""2"""\r\n');
  assert.deepEqual((await op('examples', csv)).rows[0].values, { name: 'a, b', value: 'line 1\nline "2"' });
  const gb = file('gb.csv'); await fs.writeFile(gb, iconv.encode('名称,单位\n示例,毫克\n', 'gb18030'));
  assert.equal((await op('examples', gb)).rows[0].values['名称'], '示例');
  await fs.writeFile(csv, 'name,value\n'); await assert.rejects(op('examples', csv), /没有已提取的数据行/);
  await fs.writeFile(csv, 'name,value\nA,1,unexpected\n'); await assert.rejects(op('examples', csv), /第2行存在无表头/);
  await fs.writeFile(csv, 'name\n' + 'A\n'.repeat(2001)); await assert.rejects(op('examples', csv), /单工作表最多2000条数据/);
});
test('table blocks retain row numbers and ranges across CSV and XLSX', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => [`row${i}`, i, 'x']);
  const csv = file('table.csv'); await fs.writeFile(csv, rows.map(r => r.join(',')).join('\n'));
  for (const input of [csv, await writeBook('table.xlsx', rows)]) {
    const { blocks, page_count } = await op('table', input); assert.equal(page_count, 1);
    assert.deepEqual(blocks.map(b => b.cell_range), ['A1:C12','A13:C24','A25:C25']); assert.match(blocks[1].text, /行 13:/);
  }
  await fs.writeFile(csv, 'header\n' + 'x\n'.repeat(5000)); const truncated = await op('table', csv); assert.equal(truncated.warnings.length, 1); assert.match(truncated.blocks.at(-1).cell_range, /5000$/);
});
test('plain DOCX interleaves paragraphs and tables and long text keeps anchors', async () => {
  const zip = new JSZip(); zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>First</w:t><w:tab/><w:t>part</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Left</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Right</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Last</w:t><w:br/><w:t>end</w:t></w:r></w:p></w:body></w:document>');
  const result = await op('plain', await writeZip('doc.docx', zip));
  assert.deepEqual(result.blocks.map(b => [b.type,b.text]), [['text','First\tpart'],['table','Left\nNext | Right'],['text','Last\nend']]);
  const content = '汉😀'.repeat(7000); const txt = file('long.txt'); await fs.writeFile(txt, content);
  const blocks = (await op('plain', txt)).blocks; assert.equal(blocks.map(b => b.text).join(''), content); assert.equal(blocks[0].anchor, '段落 1 · 字符 1–12000'); assert.equal(blocks[1].anchor, '段落 1 · 字符 12001–14000');
});
test('PDF render, PDF and image crops, BMP and image size limits', async () => {
  const pdf = path.resolve('examples/synthetic-study.pdf'), png = file('page.png');
  const page = await op('render', pdf, { page: 0, output: png }); assert.ok(page.pages > 0 && page.width > 0 && page.height > 0); assert.equal((await sharp(png).metadata()).format, 'png');
  await assert.rejects(op('render', pdf, { page: -1, output: png }), /页码超出范围/);
  await assert.rejects(op('render', pdf, { page: 0.5, output: png }), /页码超出范围/);
  const crop = { page: 0, bbox: [100,100,900,900], output: file('crop.png') };
  assert.ok((await op('visual', pdf, crop)).width > 0); await assert.rejects(op('visual', pdf, { ...crop, page: 999 }), /图像页码超出范围/);
  const large = file('large.png'); await sharp({ create: { width: 2000, height: 2500, channels: 3, background: 'white' } }).png().toFile(large);
  const resized = await op('visual', large, { ...crop, bbox: [0,0,1000,1000] }); assert.ok(resized.width <= 1600 && resized.height <= 1800);
  for (const bits of [24,32]) { const image = file(`image${bits}.bmp`); await fs.writeFile(image, bmp(16, 10, bits)); const result = await op('visual', image, { ...crop, bbox: [0,0,500,500] }); assert.deepEqual(result, { width: 8, height: 5 }); }
});
test('grid detection maps grayscale line centers to normalized coordinates', async () => {
  const width = 100, height = 80, pixels = Buffer.alloc(width * height * 3, 255);
  for (let y = 0; y < height; y++) for (const x of [19,20,21]) pixels.fill(0, (y * width + x) * 3, (y * width + x) * 3 + 3);
  for (const y of [39,40,41]) pixels.fill(0, y * width * 3, (y + 1) * width * 3);
  const image = file('grid.png'); await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toFile(image);
  const result = await op('grid_lines', image); assert.deepEqual(result.vertical_lines, [200]); assert.deepEqual(result.horizontal_lines, [500]);
});
test('export writes styled evidence, safe values, estimates, notes, links and workflow', async () => {
  const project = { id:'p', name:'Test', experience:'extract', fields:[{id:'f1',name:'Ordinary'},{id:'f2',name:'Visual'},{id:'f3',name:'Coordinates'}],
    files:[{id:'file',name:'input.pdf'}], blocks:[{id:'b',file_id:'file',page_idx:0,text:'evidence',image_hash:'hash'}],
    records:[{id:'r',label:'Paper',cells:{
      Ordinary:{value:'=SUM(A1)',status:'reported',evidence_ids:['b']},
      Visual:{value:42,status:'estimated',note:'readout',evidence_ids:['b'],estimate:{kind:'visual_readout',run_id:'run',items:[{label:'Group',value:42,unit:'kg',range:[40,44],basis:'chart',uncertainty_note:'approximate',evidence_id:'b'}]}},
      Coordinates:{value:12,status:'estimated',evidence_ids:['b'],estimate:{scope:'point',scope_note:'site',method:'grid',basis:'labels',latitude_range:[11,13],longitude_range:[19,21],uncertainty_note:'approximate',evidence_id:'b',image_point:[100,200],run_id:'run'}}
    }}], history:[{field:'Ordinary',before:{value:'x'},after:{value:'y'}}], runs:[{id:'run',mode:'extract',status:'done',started_at:'today'}], workflow:{mode:'examples',active_version:1,protocols:[{version:1,status:'active',created_at:'today',rules:[{field:'Ordinary',instruction:'rule',basis:'example'}]}]} };
  const output = file('export.xlsx'); assert.deepEqual(await run({ op:'export', project, output, base_url:'http://localhost' }), { path:output, records:1 });
  const book = new ExcelJS.Workbook(); await book.xlsx.readFile(output);
  for (const name of ['提取结果','证据与复核','待复核与缺失','图片估算依据','图像数值估读','修订历史','提取说明','项目提取规范','提取运行与规范版本']) assert.ok(book.getWorksheet(name), name);
  const sheet = book.getWorksheet('提取结果'); assert.equal(sheet.getCell('B2').value, "'=SUM(A1)"); assert.match(noteText(sheet.getCell('C2').note), /图片估算/); assert.match(noteText(sheet.getCell('D2').note), /纬度范围/);
  assert.equal(sheet.getCell('C2').fill.fgColor.argb, 'FFFFF0CD'); assert.equal(sheet.getCell('C2').numFmt, '"≈ "0.##'); assert.equal(book.getWorksheet('证据与复核').getCell('J2').value.hyperlink, 'http://localhost/?project=p&record=r&field=f1');
  assert.equal(book.getWorksheet('图像数值估读').getCell('D2').value, 42); assert.equal(book.getWorksheet('图片估算依据').getCell('C2').value, 12); assert.equal(sheet.views[0].ySplit, 1); assert.ok(sheet.autoFilter);
});
test('unknown operations reject', async () => { await assert.rejects(run({ op:'unknown' }), /Unknown operation/); });
test.after(async () => { await fs.rm(dir, { recursive:true, force:true }); });
