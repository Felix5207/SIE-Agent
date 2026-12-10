import {configureSecretStore,createAesGcmSecretStore,getSecretStore} from './secret-store.mjs';

const port=process.parentPort;
const send=message=>port ? port.postMessage(message) : process.send?.(message);
const subscribe=handler=>port ? port.on('message',event=>handler(event.data)) : process.on('message',handler);
let running, core, isBusy, initializing=false;
subscribe(async message=>{
  if(!message || typeof message!=='object')return;
  const {type,reqId}=message;
  try {
    if(type==='init') {
      if(initializing)throw new Error('后端已经启动');
      initializing=true;
      if(message.masterKeyBase64){configureSecretStore(createAesGcmSecretStore(Buffer.from(message.masterKeyBase64,'base64'),message.secretStoreMode||'electron-dpapi'));const {migrateStoredSecrets}=await import('./connections.mjs');migrateStoredSecrets();}
      core=await import('./core.mjs');({isBusy}=await import('./agent.mjs'));
      const {startServer}=await import('./app.mjs');
      running=await startServer({host:'127.0.0.1',port:0,desktopToken:message.desktopToken,production:message.production,rootDir:message.rootDir});
      send({type:'ready',url:running.url,port:running.port,host:running.host,secretStorageMode:getSecretStore().mode});
    } else if(type==='check-busy') {
      if(!running)throw new Error('后端尚未启动');
      const busyProjects=core.listProjects().filter(isBusy).map(({id,name,status})=>({id,name,status}));
      send({type:'reply',reqId,ok:true,data:{busy:busyProjects.length>0,busyProjects}});
    } else if(type==='resolve-file') {
      if(!running)throw new Error('后端尚未启动');
      const project=core.getProject(message.projectId),file=project.files.find(f=>f.id===message.fileId);
      if(!file)throw new Error('文件不存在');
      const filename=core.resolveProjectFilePath(message.projectId,file);
      const fs=await import('node:fs');if(!fs.existsSync(filename))throw new Error('文件不存在');
      send({type:'reply',reqId,ok:true,data:{path:filename,name:file.name}});
    } else if(type==='shutdown') {
      if(running)await running.close();send({type:'reply',reqId,ok:true});process.exit(0);
    }
  } catch(error) {
    // Do not forward exception text from initialization, which can contain sensitive input.
    if(type==='init'){send({type:'error',message:'本地后端启动失败，请检查配置及数据目录。'});}
    else send({type:'reply',reqId,ok:false,error:error.message||'操作失败'});
  }
});
process.on('uncaughtException',()=>send({type:'error',message:'本地后端发生错误'}));
process.on('unhandledRejection',()=>send({type:'error',message:'本地后端发生错误'}));
