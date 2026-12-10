import {app,BrowserWindow,dialog,safeStorage,session,shell,utilityProcess} from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {loadOrCreateMasterKey} from './master-key.mjs';
import {initDesktopConfig,getWorkspaceState,saveWindowBounds} from './workspace-manager.mjs';
import {registerDesktopIpc} from './ipc.mjs';

const appRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
app.setName('SIE-Agent');
app.setPath('userData',path.join(app.getPath('appData'),'SIE-Agent'));
const executableDir=path.dirname(app.getPath('exe'));
const portableBase=process.env.PORTABLE_EXECUTABLE_DIR || (fs.existsSync(path.join(executableDir,'portable.flag'))?executableDir:null);
const portable=!!portableBase,configDir=portable?path.join(portableBase,'portable-data'):app.getPath('userData');
let mainWindow,backend,quitting=false,saveDir;

class BackendController {
  constructor(keyInfo){this.keyInfo=keyInfo;this.pending=new Map();}
  async start(dataDir){
    if(this.child)throw new Error('后端已在运行');
    this.token=crypto.randomBytes(32).toString('hex');
    const env={...process.env,SIE_DATA_DIR:dataDir,SIE_CONFIG_DIR:configDir,NODE_ENV:app.isPackaged||process.argv.includes('--production')?'production':process.env.NODE_ENV||'development'};
    delete env.SIE_DESKTOP_TOKEN;delete env.SIE_MASTER_KEY;
    const child=utilityProcess.fork(path.join(appRoot,'server/desktop-entry.mjs'),[],{env,serviceName:'SIE local backend'});this.child=child;
    child.on('message',message=>{if(message.type==='reply'){const pending=this.pending.get(message.reqId);if(pending){this.pending.delete(message.reqId);clearTimeout(pending.timer);message.ok?pending.resolve(message.data):pending.reject(new Error(message.error||'后端操作失败'));}}});
    child.on('exit',()=>{if(this.child===child)this.child=null;for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(new Error('本地后端已退出'));}this.pending.clear();});
    const ready=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cleanup();reject(new Error('后端启动超时'));},30000);const cleanup=()=>{clearTimeout(timer);child.off('message',onMessage);child.off('exit',onExit);};const onMessage=message=>{if(message.type==='ready'){cleanup();resolve(message);}else if(message.type==='error'){cleanup();reject(new Error(message.message));}};const onExit=()=>{cleanup();reject(new Error('后端启动时退出'));};child.on('message',onMessage);child.on('exit',onExit);});
    child.postMessage({type:'init',desktopToken:this.token,masterKeyBase64:this.keyInfo.key?.toString('base64'),secretStoreMode:this.keyInfo.mode,production:env.NODE_ENV==='production',rootDir:appRoot});
    try {const info=await ready;this.url=info.url;this.port=info.port;}catch(error){child.kill();throw error;}
  }
  request(type,data={}){if(!this.child)return Promise.reject(new Error('后端未运行'));const reqId=crypto.randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(reqId);reject(new Error('后端操作超时'));},30000);this.pending.set(reqId,{resolve,reject,timer});this.child.postMessage({type,reqId,...data});});}
  async stop(){const child=this.child;if(!child)return;const exited=new Promise(resolve=>child.once('exit',resolve));try{await this.request('shutdown');}catch{}await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,5000))]);if(this.child===child){child.kill();await Promise.race([exited,new Promise((_,reject)=>setTimeout(()=>reject(new Error('后端未能退出')),5000))]);}}
}

if(!app.requestSingleInstanceLock())app.quit();
else {
  app.on('second-instance',()=>{if(mainWindow){if(mainWindow.isMinimized())mainWindow.restore();mainWindow.show();mainWindow.focus();}});
  app.whenReady().then(async()=>{
    initDesktopConfig(configDir,path.join(configDir,'workspaces','default'));
    const keyInfo=loadOrCreateMasterKey(configDir,safeStorage);
    backend=new BackendController(keyInfo);await backend.start(getWorkspaceState(configDir).activeWorkspace.path);
    const bounds=getWorkspaceState(configDir).windowBounds||{width:1380,height:880};
    const icon=path.join(appRoot,process.platform==='win32'?'build/icon.ico':'build/icon.png');
    mainWindow=new BrowserWindow({...bounds,minWidth:850,minHeight:600,...(fs.existsSync(icon)?{icon}:{}),webPreferences:{preload:path.join(appRoot,'desktop/preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
    const current=url=>{try{return new URL(url).origin===backend.url;}catch{return false;}};
    const openExternal=url=>{try{if(['http:','https:'].includes(new URL(url).protocol))shell.openExternal(url);}catch{}};
    mainWindow.webContents.setWindowOpenHandler(({url})=>{
      if(current(url)) {
        const match=new URL(url).pathname.match(/^\/api\/projects\/([^/]+)\/files\/([^/]+)\/original$/);
        if(match)Promise.resolve().then(()=>backend.request('resolve-file',{projectId:decodeURIComponent(match[1]),fileId:decodeURIComponent(match[2])})).then(async file=>{const error=await shell.openPath(file.path);if(error)throw new Error(error);}).catch(error=>dialog.showErrorBox('无法打开原始文件',error.message));
      } else openExternal(url);
      return {action:'deny'};
    });
    mainWindow.webContents.on('will-navigate',(event,url)=>{if(!current(url)){event.preventDefault();openExternal(url);}});
    session.defaultSession.webRequest.onBeforeSendHeaders((details,callback)=>{
      if(details.webContentsId===mainWindow?.webContents.id && current(details.url))details.requestHeaders['X-SIE-Desktop-Token']=backend.token;
      callback({requestHeaders:details.requestHeaders});
    });
    session.defaultSession.on('will-download',(event,item,contents)=>{
      if(contents!==mainWindow?.webContents){event.preventDefault();return;}
      const filename=item.getFilename();
      item.setSaveDialogOptions({title:'保存导出文件',defaultPath:path.join(saveDir||app.getPath('downloads'),filename)});
      item.once('done',(_event,status)=>{if(status==='completed'&&!mainWindow.isDestroyed()){const savedPath=item.getSavePath();saveDir=path.dirname(savedPath);mainWindow.webContents.send('sie:export-saved',{path:savedPath,filename:path.basename(savedPath)});}});
    });
    registerDesktopIpc({window:mainWindow,configDir,portable,backend,keyInfo});
    mainWindow.on('close',()=>{if(!mainWindow.isMaximized()&&!mainWindow.isMinimized())saveWindowBounds(configDir,mainWindow.getBounds());});
    await mainWindow.loadURL(backend.url);
    if(keyInfo.keyError)dialog.showMessageBox({type:'warning',title:'本机密钥无法解密',message:keyInfo.keyError,detail:'文献和提取结果仍可使用。请前往 API 配置重新填写密钥；在此期间新密钥以本地文件方式保存。'}).catch(()=>{});
  }).catch(error=>{dialog.showErrorBox('SIE-Agent 启动失败',error.message);app.quit();});
  app.on('window-all-closed',()=>app.quit());
  app.on('before-quit',event=>{if(quitting)return;event.preventDefault();quitting=true;Promise.resolve(backend?.stop()).finally(()=>app.quit());});
}
