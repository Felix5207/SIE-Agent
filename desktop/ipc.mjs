import {ipcMain,dialog,shell} from 'electron';
import path from 'node:path';
import * as workspaces from './workspace-manager.mjs';

export function registerDesktopIpc({window,configDir,portable,backend,keyInfo}) {
  let operation=false, lastSaveDir;
  const state=()=>workspaces.getWorkspaceState(configDir,{portable});
  const handle=(name,fn)=>ipcMain.handle(`sie:${name}`,async(event,...args)=>{
    if(event.sender!==window.webContents || event.senderFrame!==window.webContents.mainFrame)throw new Error('无权执行此操作');
    return fn(...args);
  });
  const exclusive=async fn=>{if(operation)throw new Error('工作区操作正在进行');operation=true;try{return await fn();}finally{operation=false;}};
  const choose=async()=>{const result=await dialog.showOpenDialog(window,{properties:['openDirectory','createDirectory']});return result.canceled?null:result.filePaths[0];};
  const ensureIdle=async()=>{const result=await backend.request('check-busy');if(result.busy)throw new Error('有任务正在运行，请等待完成或停止任务后再操作');};
  const restart=async action=>exclusive(async()=>{
    await ensureIdle();const previous=state().activeWorkspace;await backend.stop();
    try {const result=await action(previous);await backend.start(state().activeWorkspace.path);await window.loadURL(backend.url);return result;}
    catch(error){
      try {await backend.stop();if(state().activeWorkspace.id!==previous.id)workspaces.setActiveWorkspace(configDir,previous.id);await backend.start(state().activeWorkspace.path);await window.loadURL(backend.url);}catch(restartError){throw new Error(`${error.message}；后端恢复失败：${restartError.message}`);}
      throw error;
    }
  });
  handle('info',()=>({...state(),secretStorageMode:keyInfo.keyError?'file-0600':keyInfo.mode,keyError:keyInfo.keyError}));
  handle('dismiss-onboarding',dismissed=>workspaces.setOnboardingDismissed(configDir,dismissed));
  handle('choose-directory',choose);
  handle('open-path',async(target,reveal=false)=>{if(typeof target!=='string')throw new Error('路径无效');if(reveal){shell.showItemInFolder(target);return;}const result=await shell.openPath(target);if(result)throw new Error(result);});
  handle('open-project-file',async(projectId,fileId)=>{const file=await backend.request('resolve-file',{projectId,fileId});const result=await shell.openPath(file.path);if(result)throw new Error(result);});
  handle('open-external',url=>{const parsed=new URL(url);if(!['http:','https:'].includes(parsed.protocol))throw new Error('链接无效');return shell.openExternal(parsed.href);});
  handle('create-workspace',options=>workspaces.createWorkspace(configDir,options));
  handle('attach-workspace',options=>workspaces.attachWorkspace(configDir,options));
  handle('rename-workspace',(id,name)=>workspaces.renameWorkspace(configDir,id,name));
  handle('remove-workspace',id=>workspaces.removeWorkspace(configDir,id));
  handle('switch-workspace',id=>restart(()=>workspaces.setActiveWorkspace(configDir,id)));
  handle('migrate-workspace',target=>restart(previous=>workspaces.migrateWorkspaceData(configDir,previous.id,target)));
  handle('backup-workspace',()=>exclusive(async()=>{
    const date=new Date().toLocaleDateString('sv-SE').replaceAll('-','');
    const result=await dialog.showSaveDialog(window,{title:'备份工作区',defaultPath:path.join(lastSaveDir||'',`SIE-Agent-工作区备份-${date}.sie-backup.zip`),filters:[{name:'SIE 工作区备份',extensions:['zip']}]});
    if(result.canceled||!result.filePath)return null;lastSaveDir=path.dirname(result.filePath);await ensureIdle();return workspaces.backupWorkspace(state().activeWorkspace.path,result.filePath);
  }));
  handle('restore-workspace',async(backupPath,targetDir,options)=>{
    if(!backupPath){const result=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[{name:'SIE 工作区备份',extensions:['zip']}]});if(result.canceled)return null;backupPath=result.filePaths[0];}
    if(!targetDir)targetDir=await choose();if(!targetDir)return null;
    return exclusive(()=>workspaces.restoreWorkspaceBackup(configDir,backupPath,targetDir,options));
  });
}
