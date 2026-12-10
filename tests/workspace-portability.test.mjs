import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'sie-portable-'));
const a=path.join(root,'workspace-a'),b=path.join(root,'workspace-b');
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
    import {getProject,saveProject} from ${JSON.stringify(moduleURL('core.mjs'))};
    import {readVisual} from ${JSON.stringify(moduleURL('visuals.mjs'))};
    const pid=${JSON.stringify(pid)},fid=${JSON.stringify(fid)},token='test-token-123';
    const app=await startServer({port:0,desktopToken:token,production:true,resumePendingFeedback:false});
    try {
      const get=(route,t)=>fetch(app.url+route,{headers:t?{'X-SIE-Desktop-Token':t}:{}});
      assert.equal((await get('/api/projects')).status,403);assert.equal((await get('/api/projects','wrong')).status,403);assert.equal((await get('/api/projects',token)).status,200);
      assert.equal((await fetch(app.url+'/api/projects',{method:'POST',headers:{'content-type':'application/json'},body:'{bad'})).status,403);
      const health=await (await get('/api/health',token)).json();assert.deepEqual(health.configured,{model:false,mineru:false});assert.equal(health.secret_storage_mode,'file-0600');
      const original='/api/projects/'+pid+'/files/'+fid+'/original',page='/api/projects/'+pid+'/files/'+fid+'/page/0';
      let r=await get(original,token);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/pdf/);assert.ok((await r.arrayBuffer()).byteLength>100);
      r=await get(page,token);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/image/);
      const visual=await readVisual(pid,'unused',{file_id:fid,page_idx:0});assert.equal(visual.content[1].mimeType,'image/png');
      const p=getProject(pid);p.files[0].path='/nonexistent/old-dir/originals/'+fid+'.pdf';saveProject(p);
      fs.rmSync(process.env.SIE_DATA_DIR+'/projects/'+pid+'/previews',{recursive:true,force:true});fs.rmSync(process.env.SIE_DATA_DIR+'/projects/'+pid+'/visuals',{recursive:true,force:true});
      assert.equal((await get(original,token)).status,200);assert.equal((await get(page,token)).status,200);assert.equal((await readVisual(pid,'unused',{file_id:fid,page_idx:0})).content[1].mimeType,'image/png');
    } finally {await app.close();await app.close();}
    assert.throws(()=>getProject(pid),/database|closed/i);
  `;
  child(verify,b);
});
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
