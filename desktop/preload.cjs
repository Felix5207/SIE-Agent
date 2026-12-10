const {contextBridge,ipcRenderer}=require('electron');
const invoke=channel=>(...args)=>ipcRenderer.invoke(`sie:${channel}`,...args);
contextBridge.exposeInMainWorld('sieDesktop',{
  isDesktop:true,
  getInfo:invoke('info'),dismissOnboarding:invoke('dismiss-onboarding'),chooseDirectory:invoke('choose-directory'),
  openPathInExplorer:invoke('open-path'),openProjectFile:invoke('open-project-file'),openExternal:invoke('open-external'),
  createWorkspace:invoke('create-workspace'),attachWorkspace:invoke('attach-workspace'),renameWorkspace:invoke('rename-workspace'),
  removeWorkspace:invoke('remove-workspace'),switchWorkspace:invoke('switch-workspace'),migrateActiveWorkspace:invoke('migrate-workspace'),
  backupActiveWorkspace:invoke('backup-workspace'),restoreWorkspaceBackup:invoke('restore-workspace'),
  onExportSaved:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('sie:export-saved',listener);return ()=>ipcRenderer.removeListener('sie:export-saved',listener);}
});
