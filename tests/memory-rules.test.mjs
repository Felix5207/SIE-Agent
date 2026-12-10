import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import ExcelJS from 'exceljs';

process.env.SIE_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'sie-rules-'));
const {db,createProject,getProject,saveProject,runDocumentOp}=await import('../server/core.mjs');
const {normalizeColumn,registerExtractionRoutes}=await import('../server/extraction.mjs');
const {listProjectRules,activeProjectRules,ruleSnapshot,addProjectRule,updateProjectRule,deleteProjectRule,saveTemplate,getTemplate,listTemplates,deleteTemplate,applyTemplateToProject,registerMemoryRuleRoutes}=await import('../server/memory-rules.mjs');
const {composeSystem}=await import('../server/prompts.mjs');
const app=express();app.use(express.json());
const editable=pid=>{const p=getProject(pid);if(p.status==='extracting')throw Object.assign(new Error('运行中'),{status:409});return p;};
registerExtractionRoutes(app,{editable,enqueue:()=>{throw new Error('unexpected run');}});registerMemoryRuleRoutes(app,{editable});
app.use((err,req,res,next)=>res.status(err.status||400).json({error:err.message}));
const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
const base=`http://127.0.0.1:${server.address().port}`;
const request=async(url,body,method=body===undefined?'GET':'POST')=>{const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
const fixture=()=>({fields:[normalizeColumn({name:'样本量'})],records:[],history:[],extraction_rules:[]});
const input=(overrides={})=>({title:'区分受试者数',field:'样本量',content:'优先报告纳入分析人数',...overrides});

test('rule CRUD validates inputs, filters source metadata and enforces optimistic versions',()=>{
  const p=fixture(),r=addProjectRule(p,input({source:{kind:'history',record_id:'r',history_id:'h',unknown:'private'}}));
  assert.match(r.id,/^rule_[0-9a-f]{12}$/);assert.deepEqual(r.source,{kind:'history',record_id:'r',history_id:'h'});assert.equal(r.version,1);assert.equal(r.enabled,true);
  for(const bad of [{title:''},{title:'x'.repeat(121)},{field:''},{field:'x'.repeat(121)},{content:'x'.repeat(1001)},{content:' '},{enabled:'true'},{source:{kind:'other'}}])assert.throws(()=>addProjectRule(p,input(bad)));
  const changed=updateProjectRule(p,r.id,{title:'新标题',version:1});assert.equal(changed.version,2);assert.equal(changed.content,r.content);
  assert.throws(()=>updateProjectRule(p,r.id,{version:1}),e=>e.status===409&&/规则已更新/.test(e.message));
  assert.throws(()=>updateProjectRule(p,'missing',{}),e=>e.status===404);assert.throws(()=>deleteProjectRule(p,'missing'),e=>e.status===404);
  deleteProjectRule(p,r.id);assert.deepEqual(listProjectRules(p),[]);
});
test('rule count, character limits and active column filtering are enforced atomically',()=>{
  const p=fixture();for(let i=0;i<30;i++)addProjectRule(p,input({title:`规则${i}`,enabled:false}));assert.throws(()=>addProjectRule(p,input()),/最多保存 30/);assert.equal(p.extraction_rules.length,30);
  const q=fixture();for(let i=0;i<7;i++)addProjectRule(q,input({title:'t'.repeat(100),content:'x'.repeat(1000)}));
  const disabled=addProjectRule(q,input({title:'t'.repeat(100),content:'x'.repeat(1000),enabled:false}));
  assert.throws(()=>updateProjectRule(q,disabled.id,{enabled:true}),/总字数不能超过 8000/);assert.equal(q.extraction_rules.at(-1).enabled,false);
  addProjectRule(q,input({field:'已移除',title:'失效规则',content:'内容'}));addProjectRule(q,input({field:'*',title:'通用',content:'内容'}));
  assert.equal(activeProjectRules(q).length,8);assert.ok(!activeProjectRules(q).some(r=>r.field==='已移除'));
});
test('prompts inject only the task active rules, preserving evidence and reviewed-answer protections',()=>{
  const a=fixture(),b=fixture();a.granularity=b.granularity='paper';addProjectRule(a,input({title:'独有规则',content:'独有口径'}));addProjectRule(a,input({title:'停用口径',enabled:false}));
  const compose=p=>composeSystem({start:p,mode:'extract',scopeFiles:[],rules:activeProjectRules(p)});
  assert.match(compose(a),/\[样本量\] 独有规则：独有口径/);assert.match(compose(a),/不得突破原文证据要求与已审核答案保护/);assert.match(compose(a),/本轮用户新指令冲突时以本轮指令为准/);
  assert.doesNotMatch(compose(a),/停用口径/);assert.doesNotMatch(compose(b),/独有口径|用户显式启用的任务提取规则/);
  assert.equal(composeSystem({start:b,mode:'extract',scopeFiles:[]}),compose(b));
});
test('template lifecycle through HTTP preserves isolation, reviewed values and JSON round trip',async()=>{
  const a=createProject('原任务');a.experience='extract';a.fields=[normalizeColumn({name:'样本量'}),normalizeColumn({name:'地点'})];a.fields[1].hidden=true;
  const original=addProjectRule(a,input({source:{kind:'correction',record_id:'private-record',history_id:'private-history'}}));saveProject(a);
  let response=await request('/api/workspace/templates',{from_project_id:a.id,name:'研究模板',description:'口径'});assert.equal(response.status,201);const template=response.body;
  assert.match(template.id,/^tpl_[0-9a-f]{12}$/);assert.ok(!JSON.stringify(template).includes('private-record'));assert.equal(template.rules.length,1);
  response=await request('/api/extractions',{name:'新任务',template_id:template.id});assert.equal(response.status,201);const b=response.body;
  assert.notEqual(b.extraction_rules[0].id,original.id);assert.deepEqual(b.extraction_rules[0].source,{kind:'template',template_id:template.id});assert.equal(b.fields[1].hidden,true);
  response=await request(`/api/projects/${b.id}/rules/${b.extraction_rules[0].id}`,{content:'不同规则',version:1},'PATCH');assert.equal(response.status,200);assert.equal(getProject(a.id).extraction_rules[0].content,original.content);assert.equal(getTemplate(template.id).rules[0].content,original.content);
  const c=createProject('已有结果');c.experience='extract';c.fields=[normalizeColumn({name:'样本量'})];c.records=[{id:'r1',label:'论文',cells:{样本量:{value:42,review:'accepted',status:'reported',evidence_ids:[]}}}];saveProject(c);
  response=await request(`/api/extractions/${c.id}/apply-template`,{template_id:template.id,mode:'replace'});assert.equal(response.status,400);assert.match(response.body.error,/不能覆盖列定义/);
  response=await request(`/api/extractions/${c.id}/apply-template`,{template_id:template.id,mode:'rules_only'});assert.equal(response.status,200);assert.equal(response.body.project.fields.length,1);assert.equal(response.body.project.extraction_rules.length,1);
  response=await request(`/api/extractions/${c.id}/apply-template`,{template_id:template.id,mode:'merge'});assert.equal(response.status,200);assert.equal(response.body.project.extraction_rules.length,1);assert.equal(response.body.project.records[0].cells.样本量.review,'accepted');assert.equal(response.body.project.records[0].cells.样本量.value,42);assert.equal(response.body.project.records[0].cells.地点.needs_extraction,true);assert.equal(response.body.project.fields[1].hidden,true);
  response=await request('/api/workspace/templates',JSON.parse(JSON.stringify(template)));assert.equal(response.status,201);assert.notEqual(response.body.id,template.id);assert.deepEqual(response.body.rules.map(({title,content})=>({title,content})),template.rules.map(({title,content})=>({title,content})));
  const imported=response.body;response=await request(`/api/workspace/templates/${imported.id}`,{name:'已编辑'},'PATCH');assert.equal(response.body.name,'已编辑');
  assert.ok((await request('/api/workspace/templates')).body.some(t=>t.id===imported.id));assert.equal((await request(`/api/workspace/templates/${imported.id}`,{},'DELETE')).status,200);assert.equal((await request(`/api/workspace/templates/${imported.id}`,{},'DELETE')).status,404);
});
test('rule routes expose latest immutable run snapshot and export it instead of current rules',async()=>{
  const p=createProject('溯源');p.experience='extract';p.fields=[normalizeColumn({name:'样本量'})];p.records=[{id:'r',label:'论文',cells:{样本量:{value:3,status:'reported',evidence_ids:[],review:'accepted'}}}];saveProject(p);
  let response=await request(`/api/projects/${p.id}/rules`,input());assert.equal(response.status,201);const r=response.body.rule;
  const saved=getProject(p.id),snapshot=ruleSnapshot(activeProjectRules(saved));saved.runs=[{id:'one',applied_rules:structuredClone(snapshot)},{id:'later'}];saved.applied_rules=structuredClone(snapshot);saveProject(saved);
  response=await request(`/api/projects/${p.id}/rules/${r.id}`,{content:'新口径',version:1},'PATCH');assert.equal(response.status,200);
  response=await request(`/api/projects/${p.id}/rules`);assert.equal(response.body.active_count,1);assert.deepEqual(response.body.last_applied_rules,snapshot);
  const output=path.join(process.env.SIE_DATA_DIR,'rules.xlsx');await runDocumentOp({op:'export',project:getProject(p.id),output,base_url:base});const book=new ExcelJS.Workbook();await book.xlsx.readFile(output);
  const rows=book.getWorksheet('提取说明').getRows(1,book.getWorksheet('提取说明').rowCount);const row=rows.find(r=>r.getCell(1).value==='已启用提取规则');assert.deepEqual(JSON.parse(row.getCell(2).value),snapshot);
  assert.equal((await request(`/api/projects/${p.id}/rules/${r.id}`,{version:1},'PATCH')).status,409);assert.equal((await request(`/api/projects/${p.id}/rules/${r.id}`,{},'DELETE')).status,200);
});
test('real agent sessions persist and send the correct task-specific prompt and run snapshots',async()=>{
  const requests=[];const modelServer=http.createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;requests.push(JSON.parse(raw));res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'test rejection',type:'authentication_error'}}));});
  await new Promise(resolve=>modelServer.listen(0,'127.0.0.1',resolve));
  try{
    const {saveConnection}=await import('../server/connections.mjs');
    saveConnection('models',{name:'本地测试模型',api:'openai-completions',base_url:`http://127.0.0.1:${modelServer.address().port}/v1`,model:'test-model',vision:false,context_window:64000,max_tokens:4096});
    const {enqueue,jobs,stopJobs}=await import('../server/agent.mjs');
    const make=title=>{const p=createProject(title);p.experience='extract';p.fields=[normalizeColumn({name:'样本量'})];p.files=[{id:'f1',name:'paper.txt',role:'document',status:'parsed'}];p.blocks=[{id:'b1',file_id:'f1',type:'text',text:'Evidence'}];return p;};
    const a=make('规则任务'),b=make('隔离任务');const rule=addProjectRule(a,input({content:'只属于甲任务的独特口径'}));saveProject(a);saveProject(b);
    const runA=enqueue(a.id),runB=enqueue(b.id);const deadline=Date.now()+15000;while((jobs.has(a.id)||jobs.has(b.id))&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,30));
    assert.ok(!jobs.has(a.id)&&!jobs.has(b.id),'agent sessions did not finish');await stopJobs();
    const savedA=getProject(a.id),savedB=getProject(b.id),snapshot=ruleSnapshot([rule]);assert.deepEqual(savedA.runs.find(r=>r.id===runA.run_id).applied_rules,snapshot);assert.deepEqual(savedA.applied_rules,snapshot);assert.deepEqual(savedB.runs.find(r=>r.id===runB.run_id).applied_rules,[]);
    const promptA=fs.readFileSync(path.join(process.env.SIE_DATA_DIR,'projects',a.id,'runs',runA.run_id,'system-prompt.txt'),'utf8');const promptB=fs.readFileSync(path.join(process.env.SIE_DATA_DIR,'projects',b.id,'runs',runB.run_id,'system-prompt.txt'),'utf8');
    assert.match(promptA,/只属于甲任务的独特口径/);assert.doesNotMatch(promptB,/只属于甲任务的独特口径/);assert.equal(requests.length,2);
    assert.match(JSON.stringify(requests[0]),/只属于甲任务的独特口径/);assert.doesNotMatch(JSON.stringify(requests[1]),/只属于甲任务的独特口径/);
    updateProjectRule(savedA,rule.id,{content:'事后修改'});saveProject(savedA);assert.deepEqual(getProject(a.id).runs[0].applied_rules,snapshot);
  }finally{modelServer.closeAllConnections();await new Promise(resolve=>modelServer.close(resolve));}
});
test('templates reject invalid and oversized inputs, and failed merges do not mutate a project',()=>{
  assert.throws(()=>saveTemplate({name:'无列',fields:[],rules:[]}),/1–60/);assert.throws(()=>saveTemplate({name:'重复',fields:[{name:'A'},{name:'A'}]}),/列名已存在/);
  const p=fixture();for(let i=0;i<30;i++)addProjectRule(p,input({title:`R${i}`,enabled:false}));const before=structuredClone(p);
  const t=saveTemplate({name:'多一条',fields:[{name:'新列'}],rules:[input()]});assert.throws(()=>applyTemplateToProject(p,t,{mode:'merge'}),/最多保存 30/);assert.deepEqual(p,before);deleteTemplate(t.id);
  const ids=[];while(listTemplates().length<50)ids.push(saveTemplate({name:'模板',fields:[{name:'A'}]}).id);assert.throws(()=>saveTemplate({name:'超限',fields:[{name:'A'}]}),/最多保存 50/);ids.forEach(deleteTemplate);
});
test.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();fs.rmSync(process.env.SIE_DATA_DIR,{recursive:true,force:true});});
