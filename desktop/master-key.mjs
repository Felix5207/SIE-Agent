import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function loadOrCreateMasterKey(configDir, safeStorageAdapter) {
  fs.mkdirSync(configDir, {recursive: true});
  if (!safeStorageAdapter?.isEncryptionAvailable?.()) return {key: null, mode: 'file-0600', keyError: null};
  const filename = path.join(configDir, 'master.key.dpapi');
  if (fs.existsSync(filename)) {
    try {
      const raw = fs.readFileSync(filename, 'utf8').trim();
      if (!raw || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw)) throw new Error('invalid key');
      const encoded = safeStorageAdapter.decryptString(Buffer.from(raw, 'base64'));
      const key = Buffer.from(encoded, 'base64');
      if (key.length !== 32 || key.toString('base64') !== encoded) throw new Error('invalid key');
      return {key, mode: 'electron-dpapi', keyError: null};
    } catch {
      return {key: null, mode: 'electron-dpapi', keyError: '本机系统凭据无法解密主密钥（可能已更换系统账户或文件损坏）'};
    }
  }
  const key = crypto.randomBytes(32);
  const tmp = `${filename}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, safeStorageAdapter.encryptString(key.toString('base64')).toString('base64'), {mode: 0o600, flag: 'wx'});
    fs.renameSync(tmp, filename);
  } finally { fs.rmSync(tmp, {force: true}); }
  return {key, mode: 'electron-dpapi', keyError: null};
}
