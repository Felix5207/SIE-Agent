import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';

const safe = value => typeof value === 'string' && /^[=+@-]/.test(value) ? `'${value}` : value;
const text = value => value == null ? '' : String(value);
const list = value => `[${(value || []).map(v => typeof v === 'string' ? `'${v}'` : String(v)).join(', ')}]`;
const json = value => JSON.stringify(value ?? null);

export async function exportBook(project, outputPath, baseUrl) {
  const book = new ExcelJS.Workbook();
  function sheet(name, headers) { const s = book.addWorksheet(name); s.addRow(headers.map(safe)); return s; }
  const add = (s, values) => s.addRow(values.map(safe));
  const fields = project.fields, paper = project.experience === 'extract';
  const result = sheet('提取结果', [...(paper ? ['Paper'] : []), ...fields.map(f => f.name)]);
  const evidence = sheet('证据与复核', ['记录','字段','提取值','状态','说明','文件','PDF页序 / 位置','证据ID','原文摘录','复核链接','人工复核']);
  const missing = sheet('待复核与缺失', ['记录','字段','状态','说明']);
  const estimates = sheet('图片估算依据', ['记录','字段','估算值','位置含义','定位说明','方法','参照依据','纬度不确定范围','经度不确定范围','不确定性说明（非置信区间）','图像证据ID','原页定位（0–1000）','图像哈希','运行ID','允许估算的用户要求','地名配准信息（GeoNames CC BY 4.0）']);
  const blocks = new Map((project.blocks || []).map(b => [b.id, b])), files = new Map((project.files || []).map(f => [f.id, f]));
  let readouts;
  for (const record of project.records || []) {
    const row = add(result, [...(paper ? [record.label] : []), ...fields.map(f => record.cells?.[f.name]?.value ?? null)]);
    for (const [j, field] of fields.entries()) {
      const c = record.cells?.[field.name] || {}, note = c.note || '', refs = c.evidence_ids || [], cell = row.getCell(j + (paper ? 2 : 1));
      cell.note = `记录: ${record.label}\n状态: ${c.status || 'not_found'}\n${note}\n证据: ${refs.join(', ')}`;
      if (c.status === 'estimated') {
        const e = c.estimate;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF0CD' } }; cell.numFmt = '"≈ "0.##';
        if (e.kind === 'visual_readout') {
          if (!readouts) readouts = sheet('图像数值估读', ['记录','字段','对象 / 分组','估读值','单位','读图范围下限','读图范围上限','读图依据','误差说明（非统计区间）','图像证据ID','图像哈希','运行ID']);
          for (const item of e.items) add(readouts, [record.label,field.name,item.label,item.value,item.unit,...item.range,item.basis,item.uncertainty_note,item.evidence_id,blocks.get(item.evidence_id)?.image_hash || '',e.run_id]);
          const ranges = e.items.map(item => `${item.label}: ${list(item.range)} ${item.unit}`).join('\n');
          cell.note = `图片估算，非原文报告。\n${note}\n读图范围（非统计区间）:\n${ranges}\n图像证据: ${refs.join(', ')}`;
        } else {
          add(estimates, [record.label,field.name,c.value,e.scope,e.scope_note,e.method,e.basis,json(e.latitude_range),json(e.longitude_range),e.uncertainty_note,e.evidence_id,json(e.image_point),e.source_image_hash || '',e.run_id,e.authorization || '',json(e.calibration)]);
          cell.note = `图片估算，非原文报告。\n${note}\n纬度范围: ${list(e.latitude_range)}\n经度范围: ${list(e.longitude_range)}\n${e.uncertainty_note}\n图像证据: ${e.evidence_id}`;
        }
      }
      if (c.review !== 'accepted' && ['conflict','needs_review','not_found','estimated'].includes(c.status)) add(missing, [record.label, field.name, c.status, note]);
      for (const ref of refs.length ? refs : ['']) {
        const b = blocks.get(ref) || {}, f = files.get(b.file_id) || {};
        const location = b.page_idx != null ? b.page_idx + 1 : b.cell_range || b.anchor || '';
        const url = `${baseUrl}/?project=${project.id}&record=${record.id}&field=${field.id}`;
        const erow = add(evidence, [record.label,field.name,c.value,c.status,note,f.name || '',location,ref,(b.text || '').slice(0,32000),null,c.review || 'pending']);
        erow.getCell(10).value = { text: url, hyperlink: url };
      }
    }
  }
  const history = sheet('修订历史', ['时间','记录','字段','修改前','修改后','原因','运行ID']);
  for (const h of project.history || []) add(history, [h.at,h.record_label || '',h.field || '',text(h.before?.value),text(h.after?.value),h.reason || '',h.run_id || '']);
  const meta = sheet('提取说明', ['项目',project.name]);
  add(meta, ['行粒度',project.granularity]);
  add(meta, ['提取方式','按列名和可选列说明自主识别正文、表格及图片证据']);
  const models = [...new Set((project.runs || []).map(r => r.model).filter(Boolean))];
  add(meta, ['模型', models.join('、') || '未记录']);
  add(meta, ['导出说明','空白代表未获得可提交的值；请同时查看证据与复核、待复核与缺失工作表。生成ID不代表论文原始编号。']);
  add(meta, ['经验版本',json(project.applied_memories || [])]);
  add(meta, ['已启用提取规则',json(project.runs?.findLast?.(r => Array.isArray(r.applied_rules))?.applied_rules || project.applied_rules || (project.extraction_rules || []).filter(r => r.enabled).map(r => ({ id:r.id, title:r.title, field:r.field, version:r.version })))]);
  add(meta, ['当前坐标估算约定',json(project.coordinate_policy || {})]);
  const workflow = project.workflow;
  if (workflow) {
    add(meta, ['提取流程',workflow.mode === 'examples' ? '案例学习' : '试提取校准']);
    add(meta, ['当前已确认规范',workflow.active_version]);
    const protocols = sheet('项目提取规范', ['版本','状态','字段','规则','依据类型','案例行ID','原文证据ID','保存时间']);
    for (const version of workflow.protocols || []) for (const rule of version.rules || []) add(protocols, [version.version,version.status,rule.field,rule.instruction,rule.basis,(rule.example_ids || []).join(', '),(rule.evidence_ids || []).join(', '),version.created_at]);
    const runs = sheet('提取运行与规范版本', ['运行ID','操作','状态','所用规范版本','文件ID','开始时间']);
    for (const run of project.runs || []) add(runs, [run.id,run.workflow_action || run.mode,run.status,run.protocol_version,(run.input_file_ids || []).join(', '),run.started_at]);
  }
  for (const s of book.worksheets) {
    s.views = [{ state: 'frozen', ySplit: 1 }];
    if (s.rowCount > 1) s.autoFilter = { from: { row: 1, column: 1 }, to: { row: s.rowCount, column: s.columnCount } };
    s.getRow(1).eachCell({ includeEmpty: true }, cell => { cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173D41' } }; });
    for (let i = 2; i <= s.rowCount; i++) s.getRow(i).eachCell({ includeEmpty: true }, cell => { cell.alignment = { vertical: 'top', wrapText: true }; });
    for (let i = 1; i <= s.columnCount; i++) s.getColumn(i).width = Math.min(48, Math.max(15, text(s.getRow(1).getCell(i).value).length * 1.4));
  }
  await fs.mkdir(path.dirname(outputPath), { recursive: true }); await book.xlsx.writeFile(outputPath);
  return { path: outputPath, records: (project.records || []).length };
}
