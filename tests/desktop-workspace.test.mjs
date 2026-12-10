import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import JSZip from 'jszip';
import yauzl from 'yauzl';
import {loadOrCreateMasterKey} from '../desktop/master-key.mjs';
import * as manager from '../desktop/workspace-manager.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'sie-desktop-test-'));
const config=path.join(root,'config'),source=path.join(config,'workspaces','default');
const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(`wrapped:${s}`),decryptString:b=>{const s=b.toString();if(!s.startsWith('wrapped:'))throw Error('bad');return s.slice(8);}};
test('master key is wrapped, stable, and never overwritten on corruption',()=>{
  const dir=path.join(root,'keys'),first=loadOrCreateMasterKey(dir,storage),file=path.join(dir,'master.key.dpapi');
  assert.equal(first.key.length,32);assert.equal(first.mode,'electron-dpapi');assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.deepEqual(loadOrCreateMasterKey(dir,storage).key,first.key);
  fs.writeFileSync(file,'corrupt');const broken=loadOrCreateMasterKey(dir,storage);assert.equal(broken.key,null);assert.match(broken.keyError,/无法解密/);assert.equal(fs.readFileSync(file,'utf8'),'corrupt');
  assert.deepEqual(loadOrCreateMasterKey(path.join(root,'fallback'),null),{key:null,mode:'file-0600',keyError:null});
});
test('workspace registration protects paths and keeps removed data',()=>{
  manager.initDesktopConfig(config,source);assert.equal(manager.getWorkspaceState(config).activeWorkspace.id,'ws_default');
  assert.throws(()=>manager.createWorkspace(config,{name:'bad',dirPath:config}),/配置目录/);
  assert.throws(()=>manager.createWorkspace(config,{name:'nested',dirPath:path.join(source,'nested')}),/嵌套/);
  const second=manager.createWorkspace(config,{name:'二',dirPath:path.join(root,'second')});
  fs.writeFileSync(path.join(second.path,'keep'),'data');
  assert.throws(()=>manager.createWorkspace(config,{name:'bad',dirPath:path.join(second.path,'child')}),/嵌套/);
  const unrelated=path.join(root,'unrelated');fs.mkdirSync(unrelated);fs.writeFileSync(path.join(unrelated,'file'),'x');assert.throws(()=>manager.attachWorkspace(config,{name:'x',dirPath:unrelated}),/不是 SIE/);
  const existing=path.join(root,'existing');fs.mkdirSync(existing);fs.writeFileSync(path.join(existing,'workspace-meta.json'),'{}');
  const attached=manager.attachWorkspace(config,{name:'关联',dirPath:existing});manager.renameWorkspace(config,attached.id,'新名称');assert.equal(JSON.parse(fs.readFileSync(path.join(existing,'workspace-meta.json'))).name,'新名称');
  assert.throws(()=>manager.removeWorkspace(config,'ws_default'),/当前/);manager.setActiveWorkspace(config,attached.id);manager.removeWorkspace(config,second.id);assert.ok(fs.existsSync(path.join(second.path,'keep')));manager.setActiveWorkspace(config,'ws_default');manager.removeWorkspace(config,attached.id);
  manager.setOnboardingDismissed(config,true);manager.saveWindowBounds(config,{width:900,height:800});const state=manager.getWorkspaceState(config,{portable:true});assert.equal(state.portable,true);assert.equal(state.onboardingDismissed,true);assert.equal(state.windowBounds.width,900);
});
function awaitMessage(child,predicate){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cleanup();reject(new Error('child message timed out'));},30000);const onMessage=m=>{if(predicate(m)){cleanup();resolve(m);}};const onExit=()=>{cleanup();reject(new Error('child exited early'));};const cleanup=()=>{clearTimeout(timer);child.off('message',onMessage);child.off('exit',onExit);};child.on('message',onMessage);child.on('exit',onExit);});}
async function entries(filename){const zip=await new Promise((resolve,reject)=>yauzl.open(filename,{lazyEntries:true},(e,z)=>e?reject(e):resolve(z)));return new Promise((resolve,reject)=>{const names=[];zip.on('entry',e=>{names.push(e.fileName);zip.readEntry();});zip.on('end',()=>resolve(names));zip.on('error',reject);zip.readEntry();});}
test('desktop backend, snapshots, migration, backup and restore preserve real project data',async()=>{
  const child=fork(path.resolve('server/desktop-entry.mjs'),[],{env:{...process.env,SIE_DATA_DIR:source,SIE_CONFIG_DIR:config,SIE_PYTHON:'/nonexistent/python'},stdio:['ignore','ignore','pipe','ipc']});
  let stderr='';child.stderr.on('data',c=>stderr+=c);const token=crypto.randomBytes(32).toString('hex');
  try {
    const ready=awaitMessage(child,m=>m.type==='ready'||m.type==='error');child.send({type:'init',desktopToken:token,masterKeyBase64:crypto.randomBytes(32).toString('base64'),secretStoreMode:'electron-dpapi',production:true});const info=await ready;assert.equal(info.type,'ready',stderr);assert.equal(info.secretStorageMode,'electron-dpapi');
    const req=async(route,{body,method='POST',raw=false}={})=>{const headers={'X-SIE-Desktop-Token':token};if(body&&!raw)headers['Content-Type']='application/json';return fetch(info.url+route,{method,headers,body:body?(raw?body:JSON.stringify(body)):undefined});};
    assert.equal((await fetch(info.url+'/api/health')).status,403);let response=await req('/api/health',{method:'GET'});assert.equal(response.status,200);assert.equal((await response.json()).secret_storage_mode,'electron-dpapi');
    response=await req('/api/connections/models',{body:{name:'Test',api:'openai-completions',base_url:'https://example.com/v1',model:'example',api_key:'secret-literal'}});assert.equal(response.status,201);const contents=fs.readFileSync(path.join(config,'connections.json'),'utf8');assert.match(contents,/enc:v1:/);assert.doesNotMatch(contents,/secret-literal/);
    response=await req('/api/extractions',{body:{name:'备份测试'}});assert.equal(response.status,201);const project=await response.json();
    const form=new FormData();form.append('files',new Blob([fs.readFileSync('examples/synthetic-study.pdf')],{type:'application/pdf'}),'study.pdf');response=await req(`/api/projects/${project.id}/files`,{body:form,raw:true});assert.equal(response.status,200);const upload=await response.json(),file=upload.files[0];
    response=await req(`/api/projects/${project.id}/rules`,{body:{title:'测试规则',field:'*',content:'保留原文',enabled:true}});assert.equal(response.status,201);
    response=await req('/api/workspace/templates',{body:{name:'测试模板',fields:[{name:'样本量'}],rules:[{title:'规则',field:'*',content:'原文'}]}});assert.equal(response.status,201);
    const request=async(type,data={})=>{const reqId=crypto.randomUUID(),reply=awaitMessage(child,m=>m.type==='reply'&&m.reqId===reqId);child.send({type,reqId,...data});return reply;};
    assert.equal((await request('check-busy')).data.busy,false);
    const liveDb=new DatabaseSync(path.join(source,'sie.sqlite'));try{const stored=JSON.parse(liveDb.prepare('SELECT body FROM projects WHERE id=?').get(project.id).body),originalStatus=stored.status;stored.status='extracting';liveDb.prepare('UPDATE projects SET body=? WHERE id=?').run(JSON.stringify(stored),project.id);const busy=await request('check-busy');assert.equal(busy.data.busy,true);assert.equal(busy.data.busyProjects[0].id,project.id);stored.status=originalStatus;liveDb.prepare('UPDATE projects SET body=? WHERE id=?').run(JSON.stringify(stored),project.id);}finally{liveDb.close();}
    const resolved=await request('resolve-file',{projectId:project.id,fileId:file.id});assert.equal(resolved.ok,true);assert.ok(path.isAbsolute(resolved.data.path)&&fs.existsSync(resolved.data.path));assert.equal((await request('resolve-file',{projectId:project.id,fileId:'missing'})).ok,false);
    fs.mkdirSync(path.join(source,'projects',project.id,'previews'),{recursive:true});fs.writeFileSync(path.join(source,'projects',project.id,'previews','x'),'excluded');fs.writeFileSync(path.join(source,'projects',project.id,'connections.json'),'secret');
    const backup=path.join(root,'backup.sie-backup.zip'),result=await manager.backupWorkspace(source,backup);assert.equal(result.includesCredentials,false);const names=await entries(backup);assert.ok(names.includes('manifest.json')&&names.includes('sie.sqlite')&&names.some(n=>n.includes('/originals/')));assert.ok(!names.some(n=>/connections\.json|master\.key|previews\//.test(n)));
    const exit=once(child,'exit');assert.equal((await request('shutdown')).ok,true);assert.equal((await exit)[0],0);
    const migrated=path.join(root,'migrated');await manager.migrateWorkspaceData(config,'ws_default',migrated);assert.ok(fs.existsSync(path.join(source,'sie.sqlite')));assert.ok(fs.existsSync(path.join(migrated,'projects',project.id,'originals',file.id+'.pdf')));assert.ok(!fs.existsSync(path.join(migrated,'projects',project.id,'connections.json')));
    const restored=await manager.restoreWorkspaceBackup(config,backup,path.join(root,'restored'));assert.notEqual(restored.id,'ws_default');
    for(const dir of [migrated,restored.path]){const db=new DatabaseSync(path.join(dir,'sie.sqlite'),{readOnly:true});try{assert.equal(Object.values(db.prepare('PRAGMA integrity_check').get())[0],'ok');const saved=JSON.parse(db.prepare('SELECT body FROM projects WHERE id=?').get(project.id).body);assert.equal(saved.extraction_rules[0].title,'测试规则');assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workspace_templates').get().n,1);assert.ok(fs.existsSync(path.join(dir,'projects',project.id,'originals',file.id+'.pdf')));}finally{db.close();}}
  } finally {if(child.exitCode===null)child.kill();}
});
test('restore rejects malicious archive paths, links and manifests',async()=>{
  const manifest=JSON.stringify({format:'sie-workspace-backup',version:1});
  for(const [kind,add] of [['slip',z=>z.file('../escape','bad')],['link',z=>z.file('projects/link','elsewhere',{unixPermissions:0o120777})],['manifest',z=>z.file('manifest.json','{}')]]){
    const z=new JSZip();if(kind!=='manifest')z.file('manifest.json',manifest);add(z);const archive=path.join(root,`${kind}.zip`);fs.writeFileSync(archive,await z.generateAsync({type:'nodebuffer',platform:'UNIX'}));await assert.rejects(manager.restoreWorkspaceBackup(config,archive,path.join(root,`out-${kind}`)));assert.ok(!fs.existsSync(path.join(root,`out-${kind}`)));
  }
});
test('restore ignores credentials injected into an otherwise valid backup',async()=>{
  const zip=new JSZip();zip.file('manifest.json',JSON.stringify({format:'sie-workspace-backup',version:1}));zip.file('connections.json','secret');zip.file('projects/p/.env.local','secret');zip.file('projects/p/master.key.dpapi','secret');zip.file('projects/p/keep.txt','ordinary');
  const archive=path.join(root,'credentials.zip');fs.writeFileSync(archive,await zip.generateAsync({type:'nodebuffer'}));const restored=await manager.restoreWorkspaceBackup(config,archive,path.join(root,'clean-restore'));
  assert.equal(fs.readFileSync(path.join(restored.path,'projects/p/keep.txt'),'utf8'),'ordinary');for(const name of ['connections.json','projects/p/.env.local','projects/p/master.key.dpapi'])assert.equal(fs.existsSync(path.join(restored.path,name)),false);
});
test('backup refuses to overwrite an existing temporary file',async()=>{
  const archive=path.join(root,'collision.zip'),temporary=archive+'.tmp';fs.writeFileSync(temporary,'do not overwrite');await assert.rejects(manager.backupWorkspace(path.join(root,'migrated'),archive));assert.equal(fs.readFileSync(temporary,'utf8'),'do not overwrite');
});
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
