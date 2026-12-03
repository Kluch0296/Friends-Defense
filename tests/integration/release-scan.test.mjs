import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {scanBundle,scanFiles,scanText,trackedRepoFiles,repoStrict} from '../../scripts/release-scan.mjs';
import {pruneTypeDeclarations} from '../../scripts/package-release.mjs';
import {fixture,root} from '../helpers.mjs';

// Samples are assembled at runtime so this source file never contains a matching literal.
const token=['M'+'x'.repeat(24),'Abcdef','y'.repeat(30)].join('.');
const privateKey='-----BEGIN '+'RSA '+'PRIVATE KEY-----';
const privateIp=['10','1','2','3'].join('.');
const publicIp=['8','8','4','4'].join('.');
const host='https://'+'secret-host.test/path';
const windowsPath='C:'+'\\'+'Users'+'\\'+'alice';
const linuxPath='/'+'home'+'/alice/build';

test('each rule detects its synthetic sample without returning the matched text', () => {
 const cases=[
  [scanText('src/a.ts','const t = "'+token+'";'),'DISCORD_TOKEN_SHAPE',token],
  [scanText('src/a.ts',privateKey),'PRIVATE_KEY',privateKey],
  [scanText('src/a.ts','host '+privateIp),'PRIVATE_IPV4',privateIp],
  [scanText('deploy/x.env.example','ADMIN_TOKEN='+'secretvalue'),'ENV_SECRET_VALUE','secretvalue'],
  [scanText('src/a.ts','ip '+publicIp,{strict:true}),'PUBLIC_IPV4',publicIp],
  [scanText('src/a.ts',host,{strict:true}),'URL_HOST','secret-host.test'],
  [scanText('dist/main.js',windowsPath,{bundleDist:true}),'DEV_PATH','alice'],
  [scanText('dist/main.js',linuxPath,{bundleDist:true}),'DEV_PATH','alice'],
 ];
 for(const [findings,rule,value] of cases){
  assert.equal(findings.length,1,rule);
  assert.equal(findings[0].rule,rule);
  assert.equal(findings[0].line,1);
  assert.equal(JSON.stringify(findings).includes(value),false,rule);
 }
});

test('the env-value rule applies only to .env.example and .service files', () => {
 assert.equal(scanText('README.md','ADMIN_TOKEN='+'secretvalue').some(f=>f.rule==='ENV_SECRET_VALUE'),false);
 assert.equal(scanText('deploy/systemd/friends-defense.env.example','ADMIN_TOKEN=').length,0);
 assert.equal(scanText('deploy/systemd/friends-defense.service','ADMIN_TOKEN='+'x').some(f=>f.rule==='ENV_SECRET_VALUE'),true);
});

test('allowlisted hosts and addresses are not flagged in strict scope', () => {
 const text=['127.0.0.1','0.0.0.0','192.0.2.7','198.51.100.9','203.0.113.5'].join(' ')+'\n'+
  ['http://localhost:3000/x','https://example.com/a','https://docs.example.org/b','https://discord.com/api','https://cdn.discordapp.com/x','https://gateway.discord.gg','https://nodejs.org/en','https://www.w3.org/2000/svg','http://127.0.0.1:18084.'].join(' ');
 assert.deepEqual(scanText('src/a.ts',text,{strict:true}),[]);
 assert.deepEqual(scanText('scripts/x.mjs',text,{strict:false}),[]);
});

test('tracked repository files contain no tokens, private keys, private addresses or non-allowlisted hosts', () => {
 const files=trackedRepoFiles(root);
 assert.ok(files.length>100);
 assert.equal(files.some(file=>file.split('/').pop().startsWith('.env')&&!file.endsWith('.env.example')),false);
 assert.equal(files.some(file=>file.startsWith('data/')||file.startsWith('tests/fixtures/')),false);
 const result=scanFiles(root,files,{isStrict:repoStrict});
 assert.deepEqual(result.findings.map(f=>f.rule+' '+f.path+':'+f.line),[]);
});

const rulesOf=findings=>findings.map(f=>f.rule);
const ipLiteral=['10.','1.2.3'].join('');

test('template placeholders are not hosts; a literal prefix is still checked; wss is covered', () => {
 assert.deepEqual(scanText('scripts/x.mjs','const u = `http://${host}:${port}`;',{strict:true}),[]);
 assert.deepEqual(rulesOf(scanText('src/a.ts','fetch(`https://evil.invalid${p}`)',{strict:true})),['URL_HOST']);
 assert.deepEqual(rulesOf(scanText('src/a.ts',"'wss"+"://evil.invalid/x'",{strict:true})),['URL_HOST']);
 assert.deepEqual(scanText('src/a.ts',"'wss"+"://localhost:3000'",{strict:true}),[]);
 assert.deepEqual(rulesOf(scanText('src/a.ts','const u = `http://${host}/'+ipLiteral+'`;')),['PRIVATE_IPV4']);
});

test('package-lock resolved values must use the public registry; funding URLs are not checked', () => {
 const dir=fixture();
 writeFileSync(join(dir,'package-lock.json'),'{\n "funding": {"url": "https'+'://github.com/sponsor"},\n "resolved": "https://registry.npmjs.org/ws/-/ws-8.tgz"\n}\n');
 assert.deepEqual(scanBundle(dir).findings,[]);
 for(const value of ['https://npm.private.example.test/x.tgz','git+ssh://git@example.test/x.git','file:../local/x.tgz','http://'+ipLiteral+'/x.tgz']){
  assert.ok(scanText('package-lock.json','      "resolved": "'+value+'"').some(f=>f.rule==='LOCK_RESOLVED_HOST'),value.split(':')[0]);
 }
 assert.deepEqual(rulesOf(scanText('package-lock.json','"integrity": "'+token+'"')),['DISCORD_TOKEN_SHAPE']);
 assert.deepEqual(rulesOf(scanText('package-lock.json','"resolved": "http://'+ipLiteral+'/x.tgz"')).sort(),['LOCK_RESOLVED_HOST','PRIVATE_IPV4']);
});

test('lockfile resolved values are matched by parsed host, not by prefix', () => {
 for(const value of ['https://registry.npmjs.org.evil.invalid/x.tgz','https://user@registry.npmjs.org/x.tgz','http://registry.npmjs.org/x.tgz','https://registry.npmjs.org:8443/x.tgz']){
  assert.deepEqual(rulesOf(scanText('package-lock.json','"resolved": "'+value+'"')),['LOCK_RESOLVED_HOST'],value);
 }
 assert.deepEqual(scanText('package-lock.json','"resolved": "https://registry.npmjs.org/ws/-/ws-8.tgz"'),[]);
});

test('a github URL in the bundle README is still a finding', () => {
 const dir=fixture();
 writeFileSync(join(dir,'README.md'),'Source: https'+'://github.com/friends-defense\n');
 assert.deepEqual(rulesOf(scanBundle(dir).findings),['URL_HOST']);
});

test('node_modules in a bundle gets only the always-rules', () => {
 const bundleWith=text=>{const dir=fixture();mkdirSync(join(dir,'node_modules','pkg'),{recursive:true});writeFileSync(join(dir,'node_modules','pkg','index.js'),text);return dir;};
 assert.deepEqual(scanBundle(bundleWith('const u="https'+'://github.com/x"; const ip="'+['8','8','4','4'].join('.')+'";')).findings,[]);
 assert.deepEqual(rulesOf(scanBundle(bundleWith('const t="'+token+'";')).findings),['DISCORD_TOKEN_SHAPE']);
 assert.deepEqual(rulesOf(scanBundle(bundleWith(privateKey)).findings),['PRIVATE_KEY']);
 assert.deepEqual(rulesOf(scanBundle(bundleWith('const ip="'+ipLiteral+'";')).findings),['PRIVATE_IPV4']);
});

test('type declarations under node_modules are pruned; the same address in a .js file is still a finding', () => {
 const bundle=(files)=>{const dir=fixture();mkdirSync(join(dir,'node_modules','x'),{recursive:true});for(const [name,text] of Object.entries(files))writeFileSync(join(dir,name),text);return dir;};
 const address='const ip = "'+ipLiteral+'";\n';
 const dts=bundle({'node_modules/x/index.d.ts':address,'node_modules/x/index.d.ts.map':'{}','README.md':'# Readme\n'});
 assert.equal(pruneTypeDeclarations(dts),1);
 assert.equal(existsSync(join(dts,'node_modules','x','index.d.ts')),false);
 assert.equal(existsSync(join(dts,'node_modules','x','index.d.ts.map')),true);
 assert.equal(existsSync(join(dts,'README.md')),true);
 assert.deepEqual(scanBundle(dts).findings,[]);
 const js=bundle({'node_modules/x/index.js':address});
 assert.equal(pruneTypeDeclarations(js),0);
 assert.equal(existsSync(join(js,'node_modules','x','index.js')),true);
 assert.deepEqual(rulesOf(scanBundle(js).findings),['PRIVATE_IPV4']);
 assert.equal(pruneTypeDeclarations(fixture()),0);
});
