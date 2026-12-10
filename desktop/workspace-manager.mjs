import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {DatabaseSync} from 'node:sqlite';
import archiver from 'archiver';
import yauzl from 'yauzl';

const configFile = dir => path.join(dir, 'desktop-config.json');
const now = () => new Date().toISOString();
const id = () => `ws_${crypto.randomUUID()}`;
function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(value, null, 2), {mode:0o600, flag:'wx'}); fs.renameSync(tmp, file); }
  finally {fs.rmSync(tmp, {force:true});}
}
const readConfig = dir => JSON.parse(fs.readFileSync(configFile(dir), 'utf8'));
const writeConfig = (dir, config) => atomicJson(configFile(dir), config);
const metaOf = ws => ({version:1, id:ws.id, name:ws.name, createdAt:ws.createdAt});
const writeMeta = ws => atomicJson(path.join(ws.path, 'workspace-meta.json'), metaOf(ws));
function normalized(input) {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new Error('目录路径无效');
  let result = path.resolve(input), missing = [];
  while (!fs.existsSync(result)) {const parent = path.dirname(result); if (parent === result) break; missing.unshift(path.basename(result)); result = parent;}
  result = path.join(fs.realpathSync(result), ...missing);
  return result.toLowerCase();
}
function overlap(a,b) {a=normalized(a); b=normalized(b); const inside=(x,y)=>x===y || x.startsWith(y.endsWith(path.sep)?y:y+path.sep); return inside(a,b)||inside(b,a);}
function validatePath(configDir, dirPath, workspaces, {excludeId}={}) {
  const within=(child,parent)=>child.startsWith(parent.endsWith(path.sep)?parent:parent+path.sep);
  const check=(target,config,workspaceRoot)=>{
    if(target===config || within(config,target) || (within(target,config) && !within(target,workspaceRoot))) throw new Error('工作区目录不能与客户端配置目录重叠');
  };
  // Check both the selected spelling and resolved paths so symlinks cannot bypass the boundary.
  const lexical=p=>path.resolve(p).toLowerCase();
  check(lexical(dirPath),lexical(configDir),lexical(path.join(configDir,'workspaces')));
  const realConfig=normalized(configDir);
  check(normalized(dirPath),realConfig,path.join(realConfig,'workspaces'));
  if (workspaces.some(w=>w.id!==excludeId && overlap(w.path,dirPath))) throw new Error('工作区目录不能与已有工作区相同或嵌套');
  return path.resolve(dirPath);
}
function ensureEmpty(dir) {
  if (fs.existsSync(dir)) {if (!fs.statSync(dir).isDirectory() || fs.readdirSync(dir).length) throw new Error('目标目录必须为空或不存在');}
}
function validName(name) {if (typeof name!=='string' || !name.trim() || name.trim().length>200) throw new Error('请输入工作区名称'); return name.trim();}
function workspace(config, workspaceId) {const ws=config.workspaces.find(w=>w.id===workspaceId); if(!ws) throw new Error('工作区不存在'); return ws;}
export function initDesktopConfig(configDir, defaultWorkspaceDir) {
  fs.mkdirSync(configDir,{recursive:true}); let config;
  if(fs.existsSync(configFile(configDir))) config=readConfig(configDir);
  else {const date=now(), ws={id:'ws_default',name:'默认工作区',path:path.resolve(defaultWorkspaceDir),createdAt:date,lastOpenedAt:date}; validatePath(configDir,ws.path,[]); config={version:1,activeWorkspaceId:ws.id,workspaces:[ws],onboardingDismissed:false,windowBounds:{width:1380,height:880}}; writeConfig(configDir,config);}
  if (!Array.isArray(config.workspaces) || !config.workspaces.length) throw new Error('工作区配置无效');
  let active=config.workspaces.find(w=>w.id===config.activeWorkspaceId);
  if (!active) {active=config.workspaces[0];config.activeWorkspaceId=active.id;writeConfig(configDir,config);}
  validatePath(configDir,active.path,config.workspaces,{excludeId:active.id});
  fs.mkdirSync(active.path,{recursive:true});
  if (!fs.existsSync(path.join(active.path,'workspace-meta.json'))) writeMeta(active);
  return config;
}
export function getWorkspaceState(configDir,{portable=false}={}) {
  const config=readConfig(configDir), workspaces=config.workspaces.map(w=>({...w,exists:fs.existsSync(w.path),hasDatabase:fs.existsSync(path.join(w.path,'sie.sqlite'))}));
  return {configDir:path.resolve(configDir),portable,activeWorkspace:workspaces.find(w=>w.id===config.activeWorkspaceId),workspaces,onboardingDismissed:!!config.onboardingDismissed,windowBounds:config.windowBounds};
}
function register(configDir,{name,dirPath},attach) {
  const config=readConfig(configDir), target=validatePath(configDir,dirPath,config.workspaces);
  if (attach && fs.existsSync(target)) {if(!fs.statSync(target).isDirectory()) throw new Error('目录无效'); const contents=fs.readdirSync(target); if(contents.length && !contents.includes('sie.sqlite') && !contents.includes('workspace-meta.json')) throw new Error('目录不是 SIE 工作区');}
  else ensureEmpty(target);
  const date=now(), ws={id:id(),name:validName(name),path:target,createdAt:date,lastOpenedAt:date};
  fs.mkdirSync(target,{recursive:true}); writeMeta(ws); config.workspaces.push(ws); writeConfig(configDir,config); return ws;
}
export const createWorkspace=(configDir,options)=>register(configDir,options,false);
export const attachWorkspace=(configDir,options)=>register(configDir,options,true);
export function renameWorkspace(configDir,workspaceId,name) {const config=readConfig(configDir), ws=workspace(config,workspaceId); ws.name=validName(name); writeMeta(ws);writeConfig(configDir,config);return ws;}
export function removeWorkspace(configDir,workspaceId) {const config=readConfig(configDir);workspace(config,workspaceId);if(config.activeWorkspaceId===workspaceId)throw new Error('不能移除当前工作区');config.workspaces=config.workspaces.filter(w=>w.id!==workspaceId);writeConfig(configDir,config);}
export function setActiveWorkspace(configDir,workspaceId) {const config=readConfig(configDir),ws=workspace(config,workspaceId);if(!fs.existsSync(ws.path))throw new Error('工作区目录不存在');config.activeWorkspaceId=ws.id;ws.lastOpenedAt=now();writeConfig(configDir,config);return ws;}
export function setOnboardingDismissed(configDir,dismissed) {const config=readConfig(configDir);config.onboardingDismissed=!!dismissed;writeConfig(configDir,config);}
export function saveWindowBounds(configDir,bounds) {const config=readConfig(configDir);config.windowBounds=bounds;writeConfig(configDir,config);}
const excluded = rel => rel.split('/').some(part=>/^(previews|uploads|connections\.json|master\.key.*|\.env.*)$/i.test(part) || /\.sqlite-(wal|shm)$/i.test(part));
function snapshot(source,destination) {
  if (!fs.existsSync(source)) return false;
  const db=new DatabaseSync(source);
  try { db.exec('PRAGMA busy_timeout=5000');db.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`); } finally {db.close();}
  integrity(destination);return true;
}
function integrity(filename) {const db=new DatabaseSync(filename,{readOnly:true});try {const result=db.prepare('PRAGMA integrity_check').all();if(result.length!==1 || Object.values(result[0])[0]!=='ok')throw new Error('数据库完整性校验失败');}finally{db.close();}}
async function copyTree(source,target,relative='') {
  if (!fs.existsSync(source)) return;
  const stat=await fsp.lstat(source); if(stat.isSymbolicLink()) throw new Error('工作区包含符号链接');
  if(stat.isDirectory()) {await fsp.mkdir(target,{recursive:true});for(const name of await fsp.readdir(source)){const rel=relative?`${relative}/${name}`:name;if(!excluded(rel))await copyTree(path.join(source,name),path.join(target,name),rel);}}
  else if(stat.isFile()) {await fsp.mkdir(path.dirname(target),{recursive:true});await fsp.copyFile(source,target);}
}
export async function migrateWorkspaceData(configDir,workspaceId,targetDir) {
  const config=readConfig(configDir),ws=workspace(config,workspaceId),target=validatePath(configDir,targetDir,config.workspaces);
  if(overlap(ws.path,target))throw new Error('目标目录不能与源目录重叠');ensureEmpty(target);const existed=fs.existsSync(target);await fsp.mkdir(target,{recursive:true});
  try {snapshot(path.join(ws.path,'sie.sqlite'),path.join(target,'sie.sqlite'));for(const part of ['workspace-meta.json','projects','pi'])await copyTree(path.join(ws.path,part),path.join(target,part),part);ws.path=target;writeConfig(configDir,config);return ws;}
  catch(error){await fsp.rm(target,{recursive:true,force:true});if(existed)await fsp.mkdir(target,{recursive:true});throw error;}
}
async function collect(source,rel='',out=[]) {
  if(!fs.existsSync(source)) return out;const stat=await fsp.lstat(source);if(stat.isSymbolicLink())throw new Error('工作区包含符号链接');
  if(stat.isDirectory()) {for(const name of (await fsp.readdir(source)).sort()){const child=rel?`${rel}/${name}`:name;if(!excluded(child))await collect(path.join(source,name),child,out);}}
  else if(stat.isFile())out.push({source,rel});return out;
}
export async function backupWorkspace(sourceDir,outputZipPath) {
  if(!fs.existsSync(sourceDir)||!fs.statSync(sourceDir).isDirectory())throw new Error('工作区目录不存在');
  if(overlap(sourceDir,outputZipPath))throw new Error('备份文件不能位于工作区中');
  const temp=await fsp.mkdtemp(path.join(os.tmpdir(),'sie-backup-')),tmp=`${outputZipPath}.tmp`,createdAt=now();let createdTmp=false;
  try {
    const files=[];for(const part of ['workspace-meta.json','projects'])await collect(path.join(sourceDir,part),part,files);
    if(snapshot(path.join(sourceDir,'sie.sqlite'),path.join(temp,'sie.sqlite')))files.push({source:path.join(temp,'sie.sqlite'),rel:'sie.sqlite'});
    const workspaceMeta=fs.existsSync(path.join(sourceDir,'workspace-meta.json'))?JSON.parse(await fsp.readFile(path.join(sourceDir,'workspace-meta.json'),'utf8')):null;
    const manifest={format:'sie-workspace-backup',version:1,createdAt,workspaceMeta,includesCredentials:false,filesCount:files.length+1};
    await new Promise((resolve,reject)=>{const output=fs.createWriteStream(tmp,{flags:'wx',mode:0o600}), archive=archiver('zip',{zlib:{level:6}});output.on('open',()=>{createdTmp=true;});output.on('close',resolve);output.on('error',reject);archive.on('error',reject);archive.on('warning',reject);archive.pipe(output);archive.append(JSON.stringify(manifest,null,2),{name:'manifest.json'});for(const file of files)archive.file(file.source,{name:file.rel});archive.finalize().catch(reject);});
    await fsp.rename(tmp,outputZipPath);const {size}=await fsp.stat(outputZipPath);return {outputZipPath,size,filesCount:manifest.filesCount,createdAt,includesCredentials:false};
  } finally {await fsp.rm(temp,{recursive:true,force:true});if(createdTmp)await fsp.rm(tmp,{force:true});}
}
const openZip = file => new Promise((resolve,reject)=>yauzl.open(file,{lazyEntries:true,decodeStrings:true,validateEntrySizes:true,strictFileNames:true},(err,zip)=>err?reject(err):resolve(zip)));
const zipStream = (zip,entry) => new Promise((resolve,reject)=>zip.openReadStream(entry,(err,stream)=>err?reject(err):resolve(stream)));
async function extractZip(file,stage) {
  const zip=await openZip(file);let count=0,total=0,manifestSeen=false;const seen=new Set();
  try {
    await new Promise((resolve,reject)=>{
      let failed=false;const fail=e=>{if(!failed){failed=true;reject(e);}};
      zip.on('error',fail);zip.on('end',resolve);
      zip.on('entry',entry=>{(async()=>{
        const name=entry.fileName, parts=name.split('/'), mode=(entry.externalFileAttributes>>>16)&0xffff;
        if(!name || /[\x00-\x1f<>:"|?*\\]/.test(name) || name.startsWith('/') || parts.some((p,i)=>p==='..'||p==='.'||(!p&&i!==parts.length-1)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)) || (mode&0xf000)===0xa000)throw new Error('备份包含不安全路径或符号链接');
        const key=name.replace(/\/$/,'').toLowerCase();if(seen.has(key))throw new Error('备份包含重复路径');seen.add(key);
        if(++count>10000 || entry.uncompressedSize>500*1024*1024 || (total+=entry.uncompressedSize)>10*1024*1024*1024)throw new Error('备份超出解压限制');
        if(name==='manifest.json')manifestSeen=true;
        if(!excluded(name)) {const dest=path.join(stage,...parts);if(name.endsWith('/'))await fsp.mkdir(dest,{recursive:true});else {await fsp.mkdir(path.dirname(dest),{recursive:true});const stream=await zipStream(zip,entry);await pipeline(stream,fs.createWriteStream(dest,{flags:'wx',mode:0o600}));}}
        if(!failed)zip.readEntry();
      })().catch(fail);});zip.readEntry();
    });
    if(!manifestSeen)throw new Error('备份缺少清单');
  } finally {zip.close();}
}
export async function restoreWorkspaceBackup(configDir,backupZipPath,targetDir,{name}={}) {
  const config=readConfig(configDir),target=validatePath(configDir,targetDir,config.workspaces);ensureEmpty(target);const existed=fs.existsSync(target);
  const parent=path.dirname(target);await fsp.mkdir(parent,{recursive:true});const stage=await fsp.mkdtemp(path.join(parent,'.sie-restore-'));let moved=false;
  try {
    await extractZip(backupZipPath,stage);let manifest;try{manifest=JSON.parse(await fsp.readFile(path.join(stage,'manifest.json'),'utf8'));}catch{throw new Error('备份清单无效');}
    if(manifest.format!=='sie-workspace-backup'||manifest.version!==1)throw new Error('备份清单无效');
    if(fs.existsSync(path.join(stage,'sie.sqlite')))integrity(path.join(stage,'sie.sqlite'));
    await fsp.rm(path.join(stage,'manifest.json'),{force:true});const date=now(),ws={id:id(),name:validName(name||manifest.workspaceMeta?.name||'恢复的工作区'),path:target,createdAt:date,lastOpenedAt:date};writeMeta({...ws,path:stage});
    if(fs.existsSync(target))await fsp.rmdir(target);await fsp.rename(stage,target);moved=true;config.workspaces.push(ws);writeConfig(configDir,config);return ws;
  } catch(error){if(moved)await fsp.rm(target,{recursive:true,force:true});if(existed&&!fs.existsSync(target))await fsp.mkdir(target,{recursive:true});throw error;} finally {await fsp.rm(stage,{recursive:true,force:true});}
}
