import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sie-providers-'));
process.env.SIE_DATA_DIR=dir;process.env.QWEN_BASE_URL='https://injected.invalid';process.env.QWEN_API_KEY='injected';process.env.MINERU_URL='https://injected.invalid';
process.env.PI_MODELS_PATH=path.join(dir,'models.json');fs.writeFileSync(process.env.PI_MODELS_PATH,JSON.stringify({providers:{'qwen-local':{models:[{id:'injected'}]}}}));
process.env.AZURE_OPENAI_BASE_URL='http://127.0.0.1:1/wrong';process.env.AZURE_OPENAI_API_VERSION='wrong-version';process.env.AZURE_OPENAI_DEPLOYMENT_NAME_MAP='test-model=wrong-deployment';process.env.GEMINI_API_KEY='wrong-key';
const {readConnections,normalizeConnection,connectionSnapshot}=await import('../server/connections.mjs');
const {db}=await import('../server/core.mjs');
const {testModel,listRemoteModels,modelClient,loadPi}=await import('../server/model-client.mjs');
const requests=[];
const server=http.createServer(async(req,res)=>{
  let raw='';for await(const c of req)raw+=c;
  const body=raw?JSON.parse(raw):null;requests.push({url:req.url,headers:req.headers,body});
  if(req.url.startsWith('/missing/')){res.statusCode=404;res.end();return;}
  if(req.url.startsWith('/invalid/')){res.end('not JSON');return;}
  if(req.url.includes('/models')&&req.method==='GET') {res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url.startsWith('/google')?{models:[{name:'models/z'},{name:'models/a'}]}:{data:[{id:'azure-model'}]}));return;}
  res.setHeader('content-type','text/event-stream');
  const send=(event,data)=>res.write(`${event?'event: '+event+'\n':''}data: ${JSON.stringify(data)}\n\n`);
  if(req.url.includes('streamGenerateContent')) {
    send(null,{candidates:[{content:{role:'model',parts:[{functionCall:{name:'sie_connection_test',args:{ok:true}}}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:2,candidatesTokenCount:1,totalTokenCount:3}});res.end();return;
  }
  if(!body.tools?.length){
    const item={id:'msg_1',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'OK',annotations:[]}]};
    send('response.created',{type:'response.created',response:{id:'resp_1',status:'in_progress',output:[]}});
    send('response.output_item.added',{type:'response.output_item.added',output_index:0,item:{...item,content:[],status:'in_progress'}});
    send('response.content_part.added',{type:'response.content_part.added',item_id:item.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
    send('response.output_text.delta',{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'OK'});
    send('response.content_part.done',{type:'response.content_part.done',item_id:item.id,output_index:0,content_index:0,part:item.content[0]});
    send('response.output_item.done',{type:'response.output_item.done',output_index:0,item});
    send('response.completed',{type:'response.completed',response:{id:'resp_1',status:'completed',output:[item],usage:{input_tokens:2,output_tokens:1,total_tokens:3}}});res.end();return;
  }
  const item={id:'fc_1',type:'function_call',call_id:'call_1',name:'sie_connection_test',arguments:'{"ok":true}',status:'completed'};
  send('response.created',{type:'response.created',response:{id:'resp_1',status:'in_progress',output:[]}});
  send('response.output_item.added',{type:'response.output_item.added',output_index:0,item:{...item,arguments:'',status:'in_progress'}});
  send('response.function_call_arguments.delta',{type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments});
  send('response.function_call_arguments.done',{type:'response.function_call_arguments.done',item_id:item.id,output_index:0,arguments:item.arguments});
  send('response.output_item.done',{type:'response.output_item.done',output_index:0,item});
  send('response.completed',{type:'response.completed',response:{id:'resp_1',status:'completed',output:[item],usage:{input_tokens:2,output_tokens:1,total_tokens:3}}});res.end();
});
server.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base=`http://127.0.0.1:${server.address().port}`;
const payload=api=>({name:'Test',api,base_url:base+(api==='google-generative-ai'?'/google/v1beta':'/azure/openai/v1'),api_key:'literal-key',model:'test-model',vision:true,context_window:128000,max_tokens:8192});
test('environment never initializes connections',()=>assert.deepEqual(readConnections(),{version:1,models:[],mineru:[],active_model_id:null,active_mineru_id:null}));
test('provider URLs and Azure metadata are normalized and validated',()=>{
  const google=normalizeConnection('models',{...payload('google-generative-ai'),base_url:'https://generativelanguage.googleapis.com/'});
  assert.equal(google.base_url,'https://generativelanguage.googleapis.com/v1beta');
  const azure=normalizeConnection('models',{...payload('azure-openai-responses'),base_url:'https://resource.openai.azure.com/openai',api_version:'2025-04-01-preview',deployment_name:' custom '});
  assert.equal(azure.base_url,'https://resource.openai.azure.com/openai/v1');assert.equal(azure.deployment_name,'custom');assert.equal(connectionSnapshot({model:azure}).model.api_version,'2025-04-01-preview');
  assert.throws(()=>normalizeConnection('models',{...azure,api_version:'?bad'}),/Azure API 版本格式无效/);
  assert.throws(()=>normalizeConnection('models',{...google,base_url:base+'/generateContent'}),/基础地址/);
});
test('Google discovers and calls the configured API without query credentials',async()=>{
  const c=payload('google-generative-ai');assert.deepEqual(await listRemoteModels(c),['a','z']);let r=requests.at(-1);assert.equal(r.headers['x-goog-api-key'],c.api_key);assert.ok(!r.url.includes(c.api_key));
  assert.equal((await testModel(c)).ok,true);r=requests.at(-1);assert.match(r.url,/streamGenerateContent/);assert.equal(r.headers['x-goog-api-key'],c.api_key);assert.ok(!r.url.includes(c.api_key));
});
test('Azure uses configured endpoint, version and deployment despite environment',async()=>{
  const c={...payload('azure-openai-responses'),api_version:'2025-04-01-preview',deployment_name:'my-deployment'};
  await assert.rejects(listRemoteModels({...c,base_url:base+'/missing'}),/手动填写部署名称或模型 ID/);
  await assert.rejects(listRemoteModels({...c,base_url:base+'/invalid'}),/手动填写部署名称或模型 ID/);
  assert.deepEqual(await listRemoteModels(c),['azure-model']);let r=requests.at(-1);assert.match(r.url,/api-version=2025-04-01-preview/);assert.equal(r.headers['api-key'],c.api_key);
  assert.equal((await testModel(c)).ok,true);r=requests.at(-1);assert.match(r.url,/\/azure\/openai\/v1\/responses/);assert.match(r.url,/api-version=2025-04-01-preview/);assert.equal(r.body.model,'my-deployment');assert.equal(r.headers['api-key'],c.api_key);
  const {runtime,model}=await modelClient(c);const {createAgentSession,SessionManager,SettingsManager,DefaultResourceLoader}=await loadPi();
  const settings=SettingsManager.inMemory(),loader=new DefaultResourceLoader({cwd:dir,agentDir:dir,settingsManager:settings});await loader.reload();
  const {session}=await createAgentSession({cwd:dir,agentDir:dir,modelRuntime:runtime,model,settingsManager:settings,resourceLoader:loader,sessionManager:SessionManager.inMemory(),tools:[]});
  try{const count=requests.length;await session.prompt('Hello');assert.equal(requests.length,count+1);r=requests.at(-1);assert.equal(r.body.model,'my-deployment');assert.match(r.url,/api-version=2025-04-01-preview/);}finally{session.dispose();}
});
test.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));db.close();fs.rmSync(dir,{recursive:true,force:true});});
