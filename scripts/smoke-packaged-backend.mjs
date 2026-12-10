import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fork, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Run inside the packaged Electron runtime so module resolution and asar behavior are real.
if (process.argv[2] === '--render-check') {
  const [asar, output] = process.argv.slice(3);
  const {runDocumentOp} = await import(pathToFileURL(path.join(asar, 'server/doc-ops/index.mjs')).href);
  await runDocumentOp({op: 'render', path: path.join(asar, 'examples/synthetic-study.pdf'), page: 0, output});
  assert.deepEqual(fs.readFileSync(output).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
} else {
  const yauzl = (await import('yauzl')).default;
  const unpacked = path.resolve(process.argv[2] || path.join(root, 'release/win-unpacked'));
  const executable = path.join(unpacked, 'SIE-Agent.exe');
  const asar = path.join(unpacked, 'resources/app.asar');
  const expanded = `${asar}.unpacked`;
  const {version} = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const setup = path.join(root, `release/SIE-Agent-Setup-${version}-x64.exe`);
  const zipPath = path.join(root, `release/SIE-Agent-Portable-${version}-x64.zip`);
  for (const file of [executable, asar, setup, zipPath, path.join(expanded, 'examples/synthetic-study.pdf'), path.join(expanded, 'resources/places.json'), path.join(expanded, 'node_modules/sharp'), path.join(expanded, 'node_modules/@img'), path.join(expanded, 'node_modules/@hyzyla/pdfium')]) assert.ok(fs.existsSync(file), `Missing packaged file: ${file}`);

  const names = await new Promise((resolve, reject) => yauzl.open(zipPath, {lazyEntries: true}, (error, zip) => {
    if (error) return reject(error);
    const entries = [];
    zip.on('entry', entry => {entries.push(entry.fileName); zip.readEntry();});
    zip.on('error', reject);
    zip.on('end', () => resolve(entries));
    zip.readEntry();
  }));
  assert.equal(names.filter(name => name === 'portable.flag').length, 1);
  assert.ok(names.includes('SIE-Agent.exe'));

  const env = {...process.env, ELECTRON_RUN_AS_NODE: '1', SIE_PYTHON: 'nonexistent-python'};
  const runtime = spawnSync(executable, ['-p', 'process.versions.node'], {env, encoding: 'utf8', timeout: 30000});
  assert.equal(runtime.status, 0, runtime.stderr || runtime.error?.message);
  const nodeVersion = runtime.stdout.trim();
  const [major, minor, patch] = nodeVersion.split('.').map(Number);
  assert.ok(major > 22 || (major === 22 && (minor > 19 || (minor === 19 && patch >= 0))), `Node ${nodeVersion} is older than 22.19.0`);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sie-packaged-smoke-'));
  let child;
  try {
    const render = spawnSync(executable, [fileURLToPath(import.meta.url), '--render-check', asar, path.join(temp, 'page.png')], {env, encoding: 'utf8', timeout: 60000});
    assert.equal(render.status, 0, render.stderr || render.error?.message);
    const config = path.join(temp, 'config'), data = path.join(temp, 'data');
    child = fork(path.join(asar, 'server/desktop-entry.mjs'), [], {execPath: executable, env: {...env, SIE_DATA_DIR: data, SIE_CONFIG_DIR: config}, stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
    let output = '';
    child.stdout.on('data', chunk => output += chunk);
    child.stderr.on('data', chunk => output += chunk);
    const waitMessage = predicate => new Promise((resolve, reject) => {
      const timer = setTimeout(() => {cleanup(); reject(new Error(`Backend timed out: ${output}`));}, 45000);
      const onMessage = message => {if (predicate(message)) {cleanup(); resolve(message);}};
      const onExit = (code, signal) => {cleanup(); reject(new Error(`Backend exited early (${code}, ${signal}): ${output}`));};
      const onError = error => {cleanup(); reject(error);};
      const cleanup = () => {clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit); child.off('error', onError);};
      child.on('message', onMessage); child.on('exit', onExit); child.on('error', onError);
    });
    const token = crypto.randomBytes(32).toString('hex');
    const ready = waitMessage(message => message.type === 'ready' || message.type === 'error');
    child.send({type: 'init', desktopToken: token, masterKeyBase64: crypto.randomBytes(32).toString('base64'), secretStoreMode: 'electron-dpapi', production: true, rootDir: asar});
    const info = await ready;
    assert.equal(info.type, 'ready', `${JSON.stringify(info)} ${output}`);
    assert.equal(info.secretStorageMode, 'electron-dpapi');
    assert.equal((await fetch(`${info.url}/api/health`)).status, 403);
    const headers = {'X-SIE-Desktop-Token': token, 'Content-Type': 'application/json'};
    let response = await fetch(`${info.url}/api/health`, {headers});
    assert.equal(response.status, 200);
    assert.equal((await response.json()).secret_storage_mode, 'electron-dpapi');
    response = await fetch(`${info.url}/api/connections/models`, {method: 'POST', headers, body: JSON.stringify({name: 'Smoke', api: 'openai-completions', base_url: 'https://example.com/v1', model: 'example', api_key: 'smoke-secret'})});
    assert.equal(response.status, 201, await response.text());
    const stored = fs.readFileSync(path.join(config, 'connections.json'), 'utf8');
    assert.match(stored, /enc:v1:/);
    assert.doesNotMatch(stored, /smoke-secret/);
    response = await fetch(`${info.url}/api/examples`, {method: 'POST', headers});
    assert.equal(response.status, 201, await response.text());
    assert.ok(fs.existsSync(path.join(data, 'sie.sqlite')));
    const reqId = crypto.randomUUID();
    const reply = waitMessage(message => message.type === 'reply' && message.reqId === reqId);
    const exit = once(child, 'exit');
    child.send({type: 'shutdown', reqId});
    assert.equal((await reply).ok, true);
    assert.deepEqual(await exit, [0, null]);
    console.log(`Packaged backend smoke passed with Node ${nodeVersion}; PDF rendered, encrypted credentials and portable flag verified.`);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {const exited = once(child, 'exit'); child.kill(); await exited;}
    fs.rmSync(temp, {recursive: true, force: true});
  }
}
