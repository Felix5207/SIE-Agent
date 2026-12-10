import crypto from 'node:crypto';
import {db,now,getProject,saveProject,publicProject} from './core.mjs';
import {normalizeColumn,updateColumn} from './extraction.mjs';

db.exec('CREATE TABLE IF NOT EXISTS workspace_templates (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
const missing=(message)=>Object.assign(new Error(message),{status:404});
const newId=prefix=>prefix+crypto.randomBytes(6).toString('hex');
const templateColumn=input=>({...normalizeColumn(input),hidden:input.hidden===true});
const text=(value,label,max,allowEmpty=false)=>{
  if(typeof value!=='string')throw new Error(`${label}须为${allowEmpty?' 0':' 1'}–${max} 个字符`);
  const result=value.trim();if((!allowEmpty&&!result)||result.length>max)throw new Error(`${label}须为${allowEmpty?' 0':' 1'}–${max} 个字符`);return result;
};
function sourceOf(source={kind:'manual'}){
  if(!source||typeof source!=='object'||!['manual','correction','history','chat','template'].includes(source.kind))throw new Error('规则来源无效');
  const result={kind:source.kind};
  for(const key of ['record_id','history_id','message_id','template_id'])if(source[key]!==undefined){if(typeof source[key]!=='string'||source[key].length>200)throw new Error('规则来源无效');result[key]=source[key];}
  return result;
}
function checkedRule(input,previous=null){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('规则内容无效');
  const enabled=input.enabled??previous?.enabled??true;if(typeof enabled!=='boolean')throw new Error('规则启用状态无效');
  const timestamp=now();
  return {id:previous?.id||newId('rule_'),title:text(input.title??previous?.title,'规则标题',120),field:text(input.field??previous?.field??'*','作用范围',120),content:text(input.content??previous?.content,'规则内容',1000),enabled,version:previous?previous.version+1:1,source:sourceOf(input.source??previous?.source),created_at:previous?.created_at||timestamp,updated_at:timestamp};
}
function validateLimits(rules){
  if(rules.length>30)throw new Error('单任务最多保存 30 条提取规则');
  if(rules.filter(r=>r.enabled===true).reduce((sum,r)=>sum+r.title.length+r.content.length,0)>8000)throw new Error('已启用规则总字数不能超过 8000 字，请精简或停用部分规则');
}
export const listProjectRules=p=>p.extraction_rules||[];
export const activeProjectRules=p=>listProjectRules(p).filter(r=>r.enabled===true&&(r.field==='*'||(p.fields||[]).some(f=>f.name===r.field)));
export const ruleSnapshot=rules=>rules.map(({id,title,field,content,version})=>({id,title,field,content,version}));
export function addProjectRule(p,input){const rule=checkedRule(input),rules=[...listProjectRules(p),rule];validateLimits(rules);p.extraction_rules=rules;return rule;}
export function updateProjectRule(p,rid,input){
  const rules=listProjectRules(p),index=rules.findIndex(r=>r.id===rid);if(index<0)throw missing('规则不存在');
  if(input.version!==undefined&&input.version!==rules[index].version)throw Object.assign(new Error('规则已更新，请刷新后再保存'),{status:409});
  const rule=checkedRule(input,rules[index]),next=rules.slice();next[index]=rule;validateLimits(next);p.extraction_rules=next;return rule;
}
export function deleteProjectRule(p,rid){const rules=listProjectRules(p);if(!rules.some(r=>r.id===rid))throw missing('规则不存在');p.extraction_rules=rules.filter(r=>r.id!==rid);}

export function listTemplates(){return db.prepare('SELECT body FROM workspace_templates').all().map(x=>JSON.parse(x.body)).sort((a,b)=>b.updated_at.localeCompare(a.updated_at));}
export function getTemplate(tid){const row=db.prepare('SELECT body FROM workspace_templates WHERE id=?').get(tid);if(!row)throw missing('模板不存在');return JSON.parse(row.body);}
export function saveTemplate(input,tid=null){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('模板内容无效');
  const previous=tid?getTemplate(tid):null;
  if(!previous&&db.prepare('SELECT COUNT(*) AS count FROM workspace_templates').get().count>=50)throw new Error('工作区最多保存 50 个模板');
  const project=input.from_project_id?getProject(input.from_project_id):null;
  const fields=project?project.fields:(input.fields??previous?.fields),rules=project?listProjectRules(project):(input.rules??previous?.rules??[]);
  if(!Array.isArray(fields)||fields.length<1||fields.length>60)throw new Error('模板须包含 1–60 列');
  const normalized=fields.map(templateColumn);if(new Set(normalized.map(f=>f.name)).size!==normalized.length)throw new Error('列名已存在');
  if(!Array.isArray(rules))throw new Error('模板规则无效');
  const cleanRules=rules.map(r=>{const rule=checkedRule(r);return {id:rule.id,title:rule.title,field:rule.field,content:rule.content,enabled:rule.enabled};});validateLimits(cleanRules);
  const timestamp=now(),template={id:previous?.id||newId('tpl_'),name:text(input.name??previous?.name,'模板名称',120),description:text(input.description??previous?.description??'','模板简介',500,true),fields:normalized,rules:cleanRules,created_at:previous?.created_at||timestamp,updated_at:timestamp};
  db.prepare('INSERT INTO workspace_templates VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(template.id,JSON.stringify(template));return template;
}
export function deleteTemplate(tid){if(!db.prepare('DELETE FROM workspace_templates WHERE id=?').run(tid).changes)throw missing('模板不存在');}
export function applyTemplateToProject(p,template,{mode='replace'}={}){
  if(!['replace','rules_only','merge'].includes(mode))throw new Error('未知模板应用方式');
  if(mode==='replace'&&p.records.length)throw new Error('已有提取结果的任务不能覆盖列定义，请选择仅追加规则或新建任务');
  // Work on a copy so limits and column validation cannot leave a partial change.
  const next=structuredClone(p);
  if(mode==='replace'){
    if(!Array.isArray(template.fields)||!template.fields.length||template.fields.length>60)throw new Error('模板须包含 1–60 列');
    next.fields=template.fields.map(templateColumn);if(new Set(next.fields.map(f=>f.name)).size!==next.fields.length)throw new Error('列名已存在');next.extraction_rules=[];
  }else if(mode==='merge'){
    for(const field of template.fields)if(!next.fields.some(f=>f.name===field.name)){const column=updateColumn(next,field);column.hidden=field.hidden===true;}
  }
  for(const rule of template.rules){
    if(mode!=='replace'&&listProjectRules(next).some(r=>r.field===rule.field&&r.title===rule.title&&r.content===rule.content))continue;
    addProjectRule(next,{...rule,source:{kind:'template',template_id:template.id}});
  }
  p.fields=next.fields;p.extraction_rules=next.extraction_rules||[];if(mode==='merge'){p.records=next.records;p.history=next.history;}return p;
}
export function registerMemoryRuleRoutes(app,{editable}){
  app.get('/api/projects/:pid/rules',(req,res)=>{const p=getProject(req.params.pid),active=activeProjectRules(p);res.json({rules:listProjectRules(p),active_count:active.length,active_chars:active.reduce((n,r)=>n+r.title.length+r.content.length,0),last_applied_rules:p.runs?.findLast(r=>Array.isArray(r.applied_rules))?.applied_rules??null});});
  app.post('/api/projects/:pid/rules',(req,res)=>{const p=editable(req.params.pid),rule=addProjectRule(p,req.body);saveProject(p);res.status(201).json({rule,project:publicProject(p)});});
  app.patch('/api/projects/:pid/rules/:rid',(req,res)=>{const p=editable(req.params.pid),rule=updateProjectRule(p,req.params.rid,req.body);saveProject(p);res.json({rule,project:publicProject(p)});});
  app.delete('/api/projects/:pid/rules/:rid',(req,res)=>{const p=editable(req.params.pid);deleteProjectRule(p,req.params.rid);saveProject(p);res.json({project:publicProject(p)});});
  app.get('/api/workspace/templates',(req,res)=>res.json(listTemplates()));
  app.post('/api/workspace/templates',(req,res)=>res.status(201).json(saveTemplate(req.body)));
  app.patch('/api/workspace/templates/:tid',(req,res)=>res.json(saveTemplate(req.body,req.params.tid)));
  app.delete('/api/workspace/templates/:tid',(req,res)=>{deleteTemplate(req.params.tid);res.json({ok:true});});
  app.post('/api/extractions/:pid/apply-template',(req,res)=>{const p=editable(req.params.pid),template=getTemplate(req.body.template_id);applyTemplateToProject(p,template,{mode:req.body.mode??(p.records.length?'rules_only':'replace')});saveProject(p);res.json({project:publicProject(p),template_id:template.id});});
}
