import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'sie-secrets-'));
process.env.SIE_DATA_DIR=path.join(root,'data');process.env.SIE_CONFIG_DIR=path.join(root,'config');
const {db,CONFIG_DIR}=await import('../server/core.mjs');
const {configureSecretStore,createAesGcmSecretStore,fileSecretStore}=await import('../server/secret-store.mjs');
const {saveConnection,readConnections,connectionView,selectedConnections,migrateStoredSecrets,selectConnections}=await import('../server/connections.mjs');
const file=path.join(CONFIG_DIR,'connections.json');
const payload={name:'Test',api:'openai-completions',base_url:'https://example.com/v1',model:'model',api_key:'very-secret-value'};
test('encrypted store persists no plaintext and decrypts selected credentials',()=>{
  configureSecretStore(createAesGcmSecretStore(Buffer.alloc(32,1)));
  saveConnection('models',payload);
  const disk=fs.readFileSync(file,'utf8');assert.match(disk,/enc:v1:/);assert.doesNotMatch(disk,/very-secret-value/);
  assert.equal(selectedConnections().model.api_key,payload.api_key);assert.equal(connectionView().secret_storage_mode,'electron-dpapi');
  assert.equal(fs.existsSync(path.join(root,'data','connections.json')),false);
});
test('old plaintext migrates on write and malformed ciphertext is contained',()=>{
  configureSecretStore(fileSecretStore);fs.rmSync(file);
  saveConnection('models',payload);assert.match(fs.readFileSync(file,'utf8'),/very-secret-value/);
  configureSecretStore(createAesGcmSecretStore(Buffer.alloc(32,2)));migrateStoredSecrets();
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/very-secret-value/);
  configureSecretStore(createAesGcmSecretStore(Buffer.alloc(32,3)));
  assert.equal(connectionView().models[0].credential_unreadable,true);assert.equal(selectedConnections().model.api_key,'');
  assert.throws(()=>saveConnection('models',{base_url:'https://other.example/v1'},readConnections().active_model_id),/重新填写密钥/);
  const before=JSON.parse(fs.readFileSync(file));selectConnections({active_model_id:before.active_model_id});
  assert.equal(JSON.parse(fs.readFileSync(file)).models[0].api_key_encrypted,before.models[0].api_key_encrypted);
  configureSecretStore(fileSecretStore);assert.equal(connectionView().models[0].credential_unreadable,true);
  const store=createAesGcmSecretStore(Buffer.alloc(32,2));assert.throws(()=>store.decrypt('enc:v1:bad:bad:bad'),/无法解密/);
  const damaged=JSON.parse(fs.readFileSync(file));const parts=damaged.models[0].api_key_encrypted.split(':');const tag=Buffer.from(parts[3],'base64');tag[0]^=1;parts[3]=tag.toString('base64');damaged.models[0].api_key_encrypted=parts.join(':');fs.writeFileSync(file,JSON.stringify(damaged));
  configureSecretStore(store);assert.equal(connectionView().models[0].credential_unreadable,true);
  assert.throws(()=>createAesGcmSecretStore(crypto.randomBytes(31)),/32/);
  assert.equal(readConnections().models[0].api_key,'');
});
test.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
