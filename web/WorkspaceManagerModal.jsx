import React,{useState} from 'react';
import {getDesktop} from './desktop-bridge.js';
import './desktop.css';

export function WorkspaceManagerModal({Modal,info,onRefresh,onClose}) {
  const desktop=getDesktop(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState(null),[edit,setEdit]=useState(null),[name,setName]=useState('');
  const run=async action=>{setBusy(true);setError('');try{await action();await onRefresh();}catch(e){setError(e.message);}finally{setBusy(false);}};
  const add=attach=>run(async()=>{const dirPath=await desktop.chooseDirectory();if(!dirPath)return;setName(attach?'关联的工作区':'新工作区');setEdit({type:attach?'attach':'create',dirPath});});
  const active=info.activeWorkspace;
  return <Modal title="工作区与数据" wide onClose={()=>!busy&&onClose()}><div className="desktop-manager modal-content">
    {error&&<p role="alert" className="dialog-error">{error}</p>}
    <h3>当前工作区：{active?.name}</h3><p className="desktop-path">{active?.path}</p>
    <div className="desktop-actions"><button className="button" disabled={busy} onClick={()=>run(()=>desktop.openPathInExplorer(active.path))}>在文件夹中打开</button><button className="button" disabled={busy} onClick={()=>run(async()=>{const target=await desktop.chooseDirectory();if(target&&window.confirm('迁移后将重新启动本地服务，原目录会保留。继续吗？'))await desktop.migrateActiveWorkspace(target);})}>迁移数据到其他目录</button><button className="button" disabled={busy} onClick={()=>run(async()=>setResult(await desktop.backupActiveWorkspace()))}>打包备份（.zip）</button></div>
    <p>工作区备份包含全部论文、提取结果、规则记忆与模板，不包含 API 密钥。</p>
    {result&&<p role="status">备份已保存：{result.outputZipPath} <button className="text-button" onClick={()=>run(()=>desktop.openPathInExplorer(result.outputZipPath,true))}>打开所在文件夹</button></p>}
    <h3>全部工作区</h3><div className="desktop-workspaces">{info.workspaces.map(ws=><article key={ws.id}><div><strong>{ws.name} {ws.id===active?.id?'（当前）':''}</strong><small>{ws.path}{!ws.exists?' · 目录不存在':''}</small></div><div className="desktop-actions">{ws.id!==active?.id&&<button className="button small" disabled={busy||!ws.exists} onClick={()=>run(async()=>{if(window.confirm(`切换到“${ws.name}”？本地服务将重新启动。`))await desktop.switchWorkspace(ws.id);})}>切换</button>}<button className="button small" disabled={busy} onClick={()=>{setName(ws.name);setEdit({type:'rename',id:ws.id});}}>重命名</button>{ws.id!==active?.id&&<button className="button small" disabled={busy} onClick={()=>run(async()=>{if(window.confirm('从列表移除？本地文件将保留。'))await desktop.removeWorkspace(ws.id);})}>移除</button>}</div></article>)}</div>
    {edit&&<form onSubmit={event=>{event.preventDefault();run(async()=>{if(edit.type==='rename')await desktop.renameWorkspace(edit.id,name);else if(edit.type==='attach')await desktop.attachWorkspace({name,dirPath:edit.dirPath});else await desktop.createWorkspace({name,dirPath:edit.dirPath});setEdit(null);});}}><label>工作区名称<input autoFocus required maxLength={200} value={name} onChange={event=>setName(event.target.value)}/></label>{edit.dirPath&&<p className="desktop-path">{edit.dirPath}</p>}<div className="desktop-actions"><button type="button" className="button" onClick={()=>setEdit(null)}>取消</button><button className="button primary" disabled={busy||!name.trim()}>保存</button></div></form>}
    <footer className="desktop-actions"><button className="button" disabled={busy} onClick={()=>add(false)}>新建工作区</button><button className="button" disabled={busy} onClick={()=>add(true)}>关联已有工作区文件夹</button><button className="button" disabled={busy} onClick={()=>run(async()=>{const restored=await desktop.restoreWorkspaceBackup();if(restored&&window.confirm(`已恢复“${restored.name}”。现在切换到此工作区？`))await desktop.switchWorkspace(restored.id);})}>从备份文件恢复</button></footer>
  </div></Modal>;
}
