import crypto from 'node:crypto';

export const fileSecretStore={mode:'file-0600',isEncrypted:false,encrypt:value=>value,decrypt:value=>value};
export const isEncryptedValue=value=>typeof value==='string' && value.startsWith('enc:v1:');
export function createAesGcmSecretStore(keyBuffer,mode='electron-dpapi') {
  if(!Buffer.isBuffer(keyBuffer)||keyBuffer.length!==32)throw new Error('密钥必须是 32 字节 Buffer');
  const key=Buffer.from(keyBuffer);
  return {mode,isEncrypted:true,
    encrypt(plaintext){
      if(plaintext==='')return '';
      const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
      const ciphertext=Buffer.concat([cipher.update(plaintext,'utf8'),cipher.final()]);
      return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ciphertext.toString('base64')}`;
    },
    decrypt(stored){
      if(!isEncryptedValue(stored))return stored;
      try {
        const parts=stored.split(':');
        if(parts.length!==5)throw new Error('格式无效');
        const decode=s=>{if(!s||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s))throw new Error('Base64 格式无效');const b=Buffer.from(s,'base64');if(b.toString('base64')!==s)throw new Error('Base64 格式无效');return b;};
        const iv=decode(parts[2]),tag=decode(parts[3]),ct=decode(parts[4]);
        if(iv.length!==12||tag.length!==16)throw new Error('参数长度无效');
        const decipher=crypto.createDecipheriv('aes-256-gcm',key,iv);decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ct),decipher.final()]).toString('utf8');
      }catch(e){throw new Error('无法解密本机凭据：'+e.message);}
    }};
}
let current=fileSecretStore;
export function configureSecretStore(store){if(!store||typeof store.encrypt!=='function'||typeof store.decrypt!=='function')throw new Error('密钥存储无效');current=store;}
export function getSecretStore(){return current;}
