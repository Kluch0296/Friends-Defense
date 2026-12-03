import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {scanFiles,scanText,trackedRepoFiles,repoStrict} from '../../scripts/release-scan.mjs';
import {fixture,root} from '../helpers.mjs';

// Samples are assembled at runtime so this source file never contains a matching literal.
const privateV6=['fd12','3456','','1'].join(':');
const linkLocalZoned=['fe80','','1'].join(':')+'%eth0';
const mappedPrivateV6=['::ffff',['10','1','2','3'].join('.')].join(':');
const publicV6=['2a00','1450','','1'].join(':');
const bareEvil=['srv','evil','com'].join('.');
const rules=findings=>findings.map(f=>f.rule);

test('private IPv6 ranges are flagged in both strict and non-strict scope', () => {
 for(const address of [privateV6,linkLocalZoned,mappedPrivateV6]){
  assert.ok(rules(scanText('src/a.ts','host '+address,{strict:true})).includes('PRIVATE_IPV6'));
  assert.ok(rules(scanText('notes/x.md','host '+address)).includes('PRIVATE_IPV6'));
 }
});

test('public IPv6 is flagged only in strict scope', () => {
 assert.ok(rules(scanText('src/a.ts','ip '+publicV6,{strict:true})).includes('PUBLIC_IPV6'));
 assert.equal(rules(scanText('notes/x.md','ip '+publicV6)).includes('PUBLIC_IPV6'),false);
});

test('loopback, unspecified, documentation and non-address colon text are not flagged', () => {
 const text=['::1','::','2001:db8::5','a::before','12:30:45','aa:bb:cc:dd:ee:ff','std::vector'].join(' ');
 assert.deepEqual(scanText('src/a.ts',text,{strict:true}),[]);
});

test('range notation with zero host bits is not a finding; non-zero host bits are', () => {
 assert.deepEqual(scanText('docs/ops/x.md','prefix '+'fe80'+'::/10',{strict:true}),[]);
 assert.ok(rules(scanText('docs/ops/x.md','host '+'fd12'+':3456::10/64',{strict:true})).includes('PRIVATE_IPV6'));
});

test('bare hostnames are flagged in strict docs for the listed TLDs only', () => {
 const router=['game','my-router'].join('.')+'.pro';
 const lan=['pmos','local'].join('.');
 const mail=['mail','@','evil','.com'].join('');
 const text=[router,lan,mail].join('\n');
 assert.deepEqual(scanText('docs/ops/x.md',text,{strict:true}).map(f=>[f.rule,f.line]),[['BARE_HOST',1],['BARE_HOST',2],['BARE_HOST',3]]);
 assert.deepEqual(scanText('notes/x.md',text),[]);
});

test('in code only string literals are checked for bare hostnames', () => {
 const code=[
  'const n = player.name; const t = rect.top;',
  'console.info(x);',
  "const u='srv.evil"+".com';",
  'const s = `${t.name}`;',
 ].join('\n');
 assert.deepEqual(scanText('src/x.ts',code,{strict:true}).map(f=>[f.rule,f.line]),[['BARE_HOST',3]]);
});

test('example, npm registry, localhost, test and repository file names are not bare-host findings', () => {
 const text=['game.example.com','registry.npmjs.org','api.localhost','x.test','world.sqlite','dist/main.js','friends-defense.env','friends-defense.service'].join(' ');
 assert.deepEqual(scanText('docs/ops/x.md',text,{strict:true}),[]);
});

test('findings never include the matched text', () => {
 const findings=scanText('src/x.ts',"const u='"+bareEvil+"'; ip "+publicV6,{strict:true});
 assert.deepEqual(rules(findings).sort(),['BARE_HOST','PUBLIC_IPV6']);
 const json=JSON.stringify(findings);
 assert.equal(json.includes(bareEvil),false);
 assert.equal(json.includes(publicV6),false);
});

test('tools/ is a strict prefix', () => {
 assert.equal(repoStrict('tools/x.mjs'),true);
});

test('--paths scans every regular file of a directory in strict mode', () => {
 const script=join(root,'scripts','release-scan.mjs');
 const withFinding=fixture();
 writeFileSync(join(withFinding,'notes.txt'),'peer '+privateV6+'\n');
 const empty=fixture();
 const run=dir=>spawnSync(process.execPath,[script,'--paths='+dir],{encoding:'utf8',windowsHide:true});
 const bad=run(withFinding);
 assert.equal(bad.status,1);
 assert.deepEqual(JSON.parse(bad.stdout).findings.map(f=>f.rule),['PRIVATE_IPV6']);
 const good=run(empty);
 assert.equal(good.status,0);
 assert.equal(JSON.parse(good.stdout).ok,true);
});

test('tracked repository files remain clean under IPv6 and bare-host rules', () => {
 const result=scanFiles(root,trackedRepoFiles(root),{isStrict:repoStrict});
 assert.deepEqual(result.findings.map(f=>f.rule+' '+f.path+':'+f.line),[]);
});

test('RFC 5737 documentation addresses in URLs are allowed; other dotted-quad hosts are not', () => {
 const documentation='http://192.0.2.10:8083\nhttp://203.0.113.5/\nhttp://198.51.100.7:8083';
 assert.deepEqual(scanText('docs/ops/x.md',documentation,{strict:true}),[]);
 const neighbour='http://'+['192','0','3','10'].join('.')+'/';
 assert.ok(rules(scanText('docs/ops/x.md',neighbour,{strict:true})).includes('URL_HOST'));
});

test('a URL host ends at a semicolon or comma, so directive lines are not false findings', () => {
 assert.deepEqual(scanText('deploy/nginx/x.conf.example','proxy_pass http://127.0.0.1:8083;',{strict:true}),[]);
 const evil=['http://evil','.com;'].join('');
 assert.deepEqual(rules(scanText('deploy/nginx/x.conf.example',evil,{strict:true})),['URL_HOST']);
});

test('a private IPv6 address ends a sentence or follows a colon and is still found', () => {
 assert.deepEqual(rules(scanText('notes/x.md','Адрес '+privateV6+'.')),['PRIVATE_IPV6']);
 assert.deepEqual(rules(scanText('notes/x.md','addr:'+privateV6)),['PRIVATE_IPV6']);
});

test('a ULA /48 range is an address with host bits, and listed range notations are not findings', () => {
 const ula48=['fd12','3456','789a','',''].join(':')+'/48';
 assert.deepEqual(rules(scanText('docs/ops/x.md','prefix '+ula48,{strict:true})),['PRIVATE_IPV6']);
 assert.deepEqual(scanText('docs/ops/x.md','prefix '+'fe80'+'::/10',{strict:true}),[]);
 assert.deepEqual(scanText('docs/ops/x.md','prefix '+'fc00'+'::/7',{strict:true}),[]);
});

test('the loopback IPv6 literal in a URL is not a finding, and C-style and English colon text stays clean', () => {
 assert.deepEqual(scanText('docs/ops/x.md','http://[::1]:8083',{strict:true}),[]);
 assert.deepEqual(scanText('src/a.ts','12:30:45 std::vector a::before',{strict:true}),[]);
});

test('JSON lines are scanned whole for bare hostnames', () => {
 assert.deepEqual(scanText('docs/ops/samples.jsonl','name '+bareEvil,{strict:true}).map(f=>f.rule),['BARE_HOST']);
});

test('only the audio credits files can cite Freesound and Creative Commons',()=>{
 const links='https://freesound.org/s/427592/ https://creativecommons.org/publicdomain/zero/1.0/';
 for(const path of ['public/sounds/credits.txt','dist/public/sounds/credits.txt']){
  assert.deepEqual(scanText(path,links,{strict:true}),[]);
  assert.ok(scanText(path,'https://freesound.org.invalid/s/427592/',{strict:true}).some(finding=>finding.rule==='URL_HOST'));
 }
 assert.ok(scanText('public/other.txt',links,{strict:true}).some(finding=>finding.rule==='URL_HOST'));
});
test('only the font licence files can cite SIL and the font repositories',()=>{
 const links='http://scripts.sil.org/OFL https://github.com/googlefonts/golos-text';
 for(const path of ['public/fonts/OFL-Alegreya.txt','public/fonts/OFL-Golos-Text.txt','dist/public/fonts/OFL-Alegreya.txt','dist/public/fonts/OFL-Golos-Text.txt']){
  assert.deepEqual(scanText(path,links,{strict:true}),[]);
  assert.ok(scanText(path,'https://github.com.invalid/x',{strict:true}).some(finding=>finding.rule==='URL_HOST'));
 }
 assert.ok(scanText('public/other.txt',links,{strict:true}).some(finding=>finding.rule==='URL_HOST'));
});
