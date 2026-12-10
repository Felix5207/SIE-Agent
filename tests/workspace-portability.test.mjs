import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'sie-portable-'));
const a=path.join(root,'workspace-a'),b=path.join(root,'.custom-data','workspace-b');
const moduleURL=name=>pathToFileURL(path.resolve('server',name)).href;
function child(code,data){
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:process.cwd(),env:{...process.env,SIE_DATA_DIR:data,SIE_CONFIG_DIR:path.join(root,'config'),SIE_PYTHON:'/nonexistent/python'},encoding:'utf8',timeout:90000});
  assert.equal(result.status,0,`${result.stdout}\n${result.stderr}`);return result.stdout;
}
test('workspace originals, pages and visuals survive relocation and legacy paths',()=>{
  const setup=`
    import assert from 'node:assert/strict';
    import {createProject,getProject,db,toStoredPath,resolveStoredPath} from ${JSON.stringify(moduleURL('core.mjs'))};
    import {addFile} from ${JSON.stringify(moduleURL('documents.mjs'))};
    import path from 'node:path';
    const p=createProject('portable');const f=await addFile(p.id,path.resolve('examples/synthetic-study.pdf'),'study.pdf');
    assert.equal(getProject(p.id).files[0].path,'projects/'+p.id+'/originals/'+f.id+'.pdf');
    assert.throws(()=>resolveStoredPath('../escape'),/工作区/);assert.throws(()=>resolveStoredPath('..\\\\escape'),/工作区/);
    console.log(JSON.stringify({pid:p.id,fid:f.id}));db.close();`;
  const {pid,fid}=JSON.parse(child(setup,a).trim().split('\n').at(-1));
  fs.cpSync(a,b,{recursive:true});fs.rmSync(a,{recursive:true,force:true});
  const verify=`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import {startServer} from ${JSON.stringify(moduleURL('app.mjs'))};
    import path from 'node:path';
    import {getProject,saveProject,directory} from ${JSON.stringify(moduleURL('core.mjs'))};
    import {addFile} from ${JSON.stringify(moduleURL('documents.mjs'))};
    import {readVisual} from ${JSON.stringify(moduleURL('visuals.mjs'))};
    const pid=${JSON.stringify(pid)},fid=${JSON.stringify(fid)},token='test-token-123';
    const webRoot=path.join(process.env.SIE_DATA_DIR,'.install');fs.mkdirSync(path.join(webRoot,'dist'),{recursive:true});fs.writeFileSync(path.join(webRoot,'dist','index.html'),'portable index');fs.writeFileSync(path.join(webRoot,'dist','.hidden'),'private');
    const app=await startServer({port:0,desktopToken:token,production:true,rootDir:webRoot,resumePendingFeedback:false});
    try {
      const get=(route,t)=>fetch(app.url+route,{headers:t?{'X-SIE-Desktop-Token':t}:{}});
      assert.equal((await get('/api/projects')).status,403);assert.equal((await get('/api/projects','wrong')).status,403);assert.equal((await get('/api/projects',token)).status,200);
      assert.equal((await fetch(app.url+'/api/projects',{method:'POST',headers:{'content-type':'application/json'},body:'{bad'})).status,403);
      const health=await (await get('/api/health',token)).json();assert.deepEqual(health.configured,{model:false,mineru:false});assert.equal(health.secret_storage_mode,'file-0600');
      const original='/api/projects/'+pid+'/files/'+fid+'/original',page='/api/projects/'+pid+'/files/'+fid+'/page/0';
      let r=await get(original,token);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/pdf/);assert.ok((await r.arrayBuffer()).byteLength>100);
      r=await get(page,token);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/image/);
      const visual=await readVisual(pid,'unused',{file_id:fid,page_idx:0});assert.equal(visual.content[1].mimeType,'image/png');
      const evidence='/api/projects/'+pid+'/evidence/'+encodeURIComponent(visual.block.id)+'/image';
      r=await get(evidence,token);assert.equal(r.status,200);assert.ok(r.headers.get('content-type').startsWith('image/png'));
      const imageSource=path.join(process.env.SIE_DATA_DIR,'test.png');fs.writeFileSync(imageSource,Buffer.from(visual.content[1].data,'base64'));
      const image=await addFile(pid,imageSource,'test.png');
      r=await get('/api/projects/'+pid+'/files/'+image.id+'/original',token);assert.equal(r.status,200);assert.match(r.headers.get('content-disposition'),/attachment/);
      r=await get('/api/projects/'+pid+'/files/'+image.id+'/page/0',token);assert.equal(r.status,200);assert.ok(r.headers.get('content-type').startsWith('image/png'));
      const project=getProject(pid);project.fields=[{id:'f1',name:'Result'}];project.records=[{id:'r1',label:'Study',cells:{Result:{value:'ok',status:'reported',evidence_ids:[visual.block.id]}}}];project.runs.push({id:'run_test'});saveProject(project);
      const runDir=path.join(directory(pid),'runs','run_test');fs.mkdirSync(runDir,{recursive:true});fs.writeFileSync(path.join(runDir,'pi-messages.json'),'[]');
      r=await get('/api/projects/'+pid+'/export',token);assert.equal(r.status,200);assert.ok((await r.arrayBuffer()).byteLength>100);
      r=await get('/api/projects/'+pid+'/runs/run_test/transcript',token);assert.equal(r.status,200);assert.equal(await r.text(),'[]');
      r=await get('/any-spa-route');assert.equal(r.status,200);assert.equal(await r.text(),'portable index');
      r=await get('/.hidden');assert.notEqual(await r.text(),'private');
      const p=getProject(pid);p.files[0].path='/nonexistent/old-dir/originals/'+fid+'.pdf';saveProject(p);
      fs.rmSync(process.env.SIE_DATA_DIR+'/projects/'+pid+'/previews',{recursive:true,force:true});fs.rmSync(process.env.SIE_DATA_DIR+'/projects/'+pid+'/visuals',{recursive:true,force:true});
      assert.equal((await get(original,token)).status,200);assert.equal((await get(page,token)).status,200);assert.equal((await readVisual(pid,'unused',{file_id:fid,page_idx:0})).content[1].mimeType,'image/png');
    } finally {await app.close();await app.close();}
    assert.throws(()=>getProject(pid),/database|closed/i);
  `;
  child(verify,b);
});
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
